//! 附件服务 `/file/api/download/**`：v2 小程序与管理台共用的图片 / 音视频读取层。
//!
//! 2026-11-10：从原导览兼容层剥离。
//! 导览契约、模板站、会员、媒体库、stats 等旧 CMS 能力已整体退役，
//! 但这条附件路径仍是 v2 契约里唯一的图片来源（小程序 `config.js` 的
//! download / thumb 前缀、后台列表封面、富文本内嵌图），必须保留。

use axum::{
    extract::Path,
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use serde_json::Value;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex, OnceLock},
};

// ────────────────────── 附件服务（真实资源优先，占位兜底） ──────────────────────

/// 生产 `/files` 附件卷（本工作区为 `F:/project/zb/zbfiles`，约 2 GB / 1013 文件）。
/// 原目录直读、不复制；可用 NL_FILES 覆盖。cwd 约定为 server/，
/// 故默认候选 ../../zbfiles 正好指向工作区根。
fn files_root() -> PathBuf {
    if let Ok(p) = std::env::var("NL_FILES") { return PathBuf::from(p); }
    for p in ["../../zbfiles", "../zbfiles", "./zbfiles"] {
        let q = PathBuf::from(p);
        if q.is_dir() { return q; }
    }
    PathBuf::from("../../zbfiles")
}

/// 扩展名 → MIME。映射来自配置的 `media.extToMime`，与 upload.rs 的
/// `media.mimeToExt` 是同一份数据的两个方向（曾先后在两处各写一遍）。
fn content_type(path: &str) -> String {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    crate::settings::defaults()
        .get("media")
        .and_then(|m| m.get("extToMime"))
        .and_then(Value::as_object)
        .and_then(|m| m.get(&ext))
        .and_then(Value::as_str)
        .unwrap_or("application/octet-stream")
        .to_string()
}

/// 缩略图缓存：原图最大 36 MB，同一 (路径,尺寸) 只解码一次。
/// 上限 256 项 —— 此前是**无界** HashMap，匿名请求用随机路径 + thumb/256/
/// 就能不断插入新 key，撑爆进程内存。到顶整表轮换（缩略图可重算，非状态数据）。
static THUMB_CACHE: OnceLock<Mutex<HashMap<String, Arc<Vec<u8>>>>> = OnceLock::new();
const THUMB_CACHE_MAX: usize = 256;
fn thumb_cache() -> &'static Mutex<HashMap<String, Arc<Vec<u8>>>> {
    THUMB_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}
fn cache_thumb(key: String, bytes: Vec<u8>) -> Arc<Vec<u8>> {
    let arc = Arc::new(bytes);
    if let Ok(mut m) = thumb_cache().lock() {
        if m.len() >= THUMB_CACHE_MAX {
            m.clear();
        }
        m.insert(key, arc.clone());
    }
    arc
}

fn make_thumb(p: &std::path::Path, max: u32) -> Option<Vec<u8>> {
    let img = image::open(p).ok()?;
    let t = img.thumbnail(max, max);
    let mut cur = std::io::Cursor::new(Vec::new());
    t.write_to(&mut cur, image::ImageFormat::Jpeg).ok()?;
    Some(cur.into_inner())
}

/// 只读 PNG 头 26 字节判断「带透明通道的小图标」：
/// IHDR color type 4 = 灰度+alpha，6 = RGBA，3 = 索引色（可能带 tRNS）。
/// 再加 512 KB 体积上限，避免把几 MB 的 RGBA 扫描件/照片当成图标直返。
fn png_icon_has_alpha(p: &std::path::Path) -> bool {
    use std::io::Read;
    if std::fs::metadata(p).map(|m| m.len() > 512 * 1024).unwrap_or(true) {
        return false;
    }
    let Ok(mut f) = std::fs::File::open(p) else { return false };
    let mut head = [0u8; 26];
    if f.read_exact(&mut head).is_err() {
        return false;
    }
    if &head[..8] != b"\x89PNG\r\n\x1a\n" || &head[12..16] != b"IHDR" {
        return false;
    }
    matches!(head[25], 3 | 4 | 6)
}

/// 预生成缩略图的磁盘路径：`server/thumbs/{size}/<相对 zbfiles 的路径>.jpg`。
///
/// 与 `make_thumbs.py` 的输出保持同一规则（统一 .jpg，内容都是 JPEG）。
/// `rel` 已过 `safe_rel`，避免 `..` 或盘符把路径拼到目录外。
fn thumb_static_file(rel: &str, size: u32) -> Option<PathBuf> {
    if !safe_rel(rel) {
        return None;
    }
    let p = PathBuf::from("thumbs").join(size.to_string()).join(rel);
    Some(p.with_extension("jpg"))
}

/// 只接受「资源根之下的普通相对路径」。
///
/// 安全修复（2026-11-07）：原实现 `root.join(rel)` 直接拼接，Windows 下
/// `F:/...` 这类绝对路径会**替换掉 root**（PathBuf::join 的语义），实测能
/// 匿名读走 `cms.db`（1.6 MB，含口令哈希）和 `C:/Windows/win.ini`。
/// 字符串层先挡盘符/UNC/`..`，最终再用 canonicalize + starts_with 兜住
/// 符号链接与任何未预料的归一化逃逸。
fn safe_rel(rel: &str) -> bool {
    if rel.is_empty() || rel.len() > 512 || rel.contains('\0') {
        return false;
    }
    if rel.starts_with('/') || rel.starts_with('\\') {
        return false;
    }
    let b = rel.as_bytes();
    if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
        return false;
    }
    for seg in rel.split(|c| c == '/' || c == '\\') {
        if seg == ".." || seg.contains(':') {
            return false;
        }
    }
    true
}

/// 历史契约里有两套路径：`Upload/Picture/...` 与富文本里的短相对路径。两套都试。
fn resolve_file(rel: &str) -> Option<PathBuf> {
    if !safe_rel(rel) {
        return None;
    }
    let root = files_root().canonicalize().ok()?;
    let candidates = [
        root.join(rel),
        if !rel.starts_with("Upload/") {
            root.join("Upload/Picture").join(rel)
        } else {
            PathBuf::new()
        },
    ];
    for c in candidates {
        if c.as_os_str().is_empty() {
            continue;
        }
        let Ok(full) = c.canonicalize() else { continue };
        if full.is_file() && full.starts_with(&root) {
            return Some(full);
        }
    }
    None
}

async fn file_placeholder(Path(rest): Path<String>) -> Response {
    // 原图 read + image::open 解码是同步阻塞（单张最大 25MB / 数百 ms），
    // 整体丢到 blocking 线程池，避免占住 tokio worker 让 v2 接口一起变慢。
    match tokio::task::spawn_blocking(move || serve_file_sync(rest)).await {
        Ok(resp) => resp,
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("附件读取失败：{e}"),
        )
            .into_response(),
    }
}

/// 同步版附件读取（由 spawn_blocking 调用）。
fn serve_file_sync(rest: String) -> Response {
    let mut path = rest.clone();
    let mut thumb: Option<u32> = None;
    // 契约 thumb_sizes = [128,256,512,768,1024]；少一个档位前端就会拿到原图
    // （甚至占位图）而不是缩略图，所以这里要和 contracts/v2.yaml 对齐。
    for (prefix, size) in [
        ("thumb/128/", 128u32),
        ("thumb/256/", 256u32),
        ("thumb/512/", 512u32),
        ("thumb/768/", 768u32),
        ("thumb/1024/", 1024u32),
    ] {
        if let Some(r) = path.strip_prefix(prefix) {
            path = r.to_string();
            thumb = Some(size);
            break;
        }
    }
    // 目录穿越 / 绝对路径防护：正反斜杠、盘符、.. 段一律拒绝。
    if !safe_rel(&path) {
        return (StatusCode::BAD_REQUEST, "bad path").into_response();
    }

    if let Some(p) = resolve_file(&path) {
        if let Some(size) = thumb {
            // 带 alpha 的小 PNG 图标（首页 8 宫格等）：make_thumb 统一输出 JPEG
            // 会把透明背景压成黑色，表现为「黑色圆形底图标」。线上是透明底彩色
            // 图标，这里回原图保留 alpha，同时跳过已落盘的历史黑色 JPEG 档位。
            // 只放行真正透明且体积小的图标；几 MB 的 PNG 照片仍走缩略图，
            // 否则 thumb/256 请求会直接回传 5 MB 原图，拖慢列表页。
            if path.to_ascii_lowercase().ends_with(".png") && png_icon_has_alpha(&p) {
                return raw_file(&p, &path);
            }
            // 1) 离线预生成的静态缩略图（make_thumbs.py 产物）：直接读盘，几毫秒。
            //    素材 859MB / 166 张、单张最大 25MB，现场解码要 700ms 并阻塞 worker。
            let stat = thumb_static_file(&path, size);
            if let Some(sp) = &stat {
                if let Ok(b) = std::fs::read(sp) {
                    return (
                        StatusCode::OK,
                        [(axum::http::header::CONTENT_TYPE, "image/jpeg"),
                         (axum::http::header::CACHE_CONTROL, "public, max-age=604800")],
                        b,
                    ).into_response();
                }
            }
            // 2) 内存缓存；3) 现场生成，生成后顺手落盘，下次（含重启）走静态分支。
            let key = format!("{}@{}", path, size);
            let cached = thumb_cache().lock().ok().and_then(|m| m.get(&key).cloned());
            let bytes = match cached {
                Some(b) => b,
                None => match make_thumb(&p, size) {
                    Some(b) => {
                        if let Some(sp) = &stat {
                            if let Some(dir) = sp.parent() {
                                let _ = std::fs::create_dir_all(dir);
                            }
                            let _ = std::fs::write(sp, &b);
                        }
                        cache_thumb(key, b)
                    }
                    // webp/gif 等未启用解码格式：退回原图，不报错。
                    None => return raw_file(&p, &path),
                },
            };
            return (
                StatusCode::OK,
                [(axum::http::header::CONTENT_TYPE, "image/jpeg"),
                 (axum::http::header::CACHE_CONTROL, "public, max-age=86400")],
                (*bytes).clone(),
            ).into_response();
        }
        return raw_file(&p, &path);
    }

    // 未命中：音频不伪装成可播放内容，其余给确定性占位图。
    // 后缀白名单来自配置（media.audioExts），不在这里另抄一份。
    let lower = path.to_ascii_lowercase();
    let audio_exts = crate::settings::audio_exts_from(crate::settings::defaults());
    if audio_exts.iter().any(|e| lower.ends_with(e.as_str())) {
        return (StatusCode::NOT_FOUND, "audio not found").into_response();
    }
    svg_image(&path)
}

fn raw_file(p: &std::path::Path, rel: &str) -> Response {
    match std::fs::read(p) {
        Ok(b) => (
            StatusCode::OK,
            [(axum::http::header::CONTENT_TYPE, content_type(rel)),
             (axum::http::header::CACHE_CONTROL, String::from("public, max-age=86400"))],
            b,
        ).into_response(),
        Err(_) => svg_image(rel),
    }
}

fn svg_image(seed: &str) -> Response {
    let h: u32 = seed.bytes().fold(0u32, |a, b| a.wrapping_mul(31).wrapping_add(b as u32));
    let palette = [
        ("#dcebd8", "#8fb98a", "#4a7a52"), ("#e9e2d0", "#c9b184", "#8a7350"),
        ("#dce8ef", "#8fb3c9", "#4a718a"), ("#f0e0d8", "#d0a08c", "#945c48"),
        ("#e5e3ef", "#aaa3c9", "#6a6291"), ("#e6ecd6", "#b3c184", "#6c7c3e"),
    ];
    let (bg, mid, fg) = palette[(h as usize) % palette.len()];
    let label = "素材";
    // 用占位符替换而非 format!：SVG 里的 `#fff` / `sans-serif` 会被
    // format! 当成格式说明符（"prefix xxx is unknown"）。
    let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360" viewBox="0 0 480 360">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="@@BG@@"/><stop offset="1" stop-color="@@MID@@"/></linearGradient></defs>
<rect width="480" height="360" fill="url(#g)"/>
<path d="M0 268 Q80 222 160 250 T320 236 T480 258 L480 360 L0 360Z" fill="@@FG@@" opacity=".22"/>
<path d="M0 300 Q120 262 240 292 T480 284 L480 360 L0 360Z" fill="@@FG@@" opacity=".28"/>
<circle cx="372" cy="86" r="34" fill="#fff" opacity=".38"/>
<g fill="@@FG@@" opacity=".55"><rect x="104" y="196" width="52" height="66" rx="3"/><rect x="164" y="174" width="40" height="88" rx="3"/><rect x="212" y="208" width="58" height="54" rx="3"/></g>
<text x="24" y="52" font-size="26" font-family="sans-serif" fill="@@FG@@" opacity=".82">@@LABEL@@</text>
<text x="24" y="336" font-size="13" font-family="sans-serif" fill="#fff" opacity=".75">素材待迁入</text>
</svg>"##
        .replace("@@BG@@", bg)
        .replace("@@MID@@", mid)
        .replace("@@FG@@", fg)
        .replace("@@LABEL@@", label);
    (
        StatusCode::OK,
        [(axum::http::header::CONTENT_TYPE, "image/svg+xml; charset=utf-8"),
         (axum::http::header::CACHE_CONTROL, "public, max-age=3600")],
        svg,
    ).into_response()
}

/// 附件卷读取：`/file/api/download/**` 与 `thumb/{128,256,512,768,1024}/**`。
/// 返回 `Router<()>`，可直接 nest 进主 `Router<AppState>`。
pub fn file_router() -> Router {
    Router::new().route("/{*path}", get(file_placeholder))
}
