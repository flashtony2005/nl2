//! 文件上传：multipart 接收 → 保存到 uploads/ → 返回公开 URL。
//!
//! 设计要点：
//! - 字段名固定为 `file`（支持一次多文件：循环 next_field）
//! - 文件名用 UUID 重命名（防冲突 / 防路径注入），保留原扩展名
//! - 写入 cwd 下的 `uploads/`（可用环境变量 UPLOAD_DIR 覆盖）
//! - 需 `content.media.upload` 权限
//! - **按 MIME 分级限流**：阈值、媒体大类前缀、MIME→扩展名映射全部来自
//!   `settings`（`data/nl.config.json` + `site_settings.nl.*`），
//!   调限额不用改代码重新发版。全局 `DefaultBodyLimit` 只兜住最大可能值 ——
//!   放在 handler 里而不是中间件，是为了给出「你这段视频 61MB，超过 300MB」
//!   这类精确提示（各档阈值不同，全局拦一次说不清是哪档）。
//! - 栅格图（jpg/png/gif）自动生成缩略图(320)与大图(1280)变体，返回结构化 URL
//! - 音视频不生成变体（无 ffmpeg 依赖），只回原始 URL；视频封面由前端首帧截取
//! - 返回 URL 支持 PUBLIC_BASE_URL 前缀（CDN/反向代理就绪）；未设置则回退相对路径 /uploads/*

use axum::extract::{Multipart, State};
use image::{DynamicImage, ImageFormat, imageops::FilterType};
use serde_json::{json, Value};
use std::io::Cursor;
use std::path::PathBuf;

use crate::auth::{self, Auth};
use crate::error::{ok, ApiError, ApiResult};
use crate::settings;
use crate::state::AppState;

/// 上传目录：环境变量 UPLOAD_DIR 优先，缺省 cwd 下的 uploads/
pub fn uploads_dir() -> PathBuf {
    std::env::var("UPLOAD_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("uploads"))
}

/// 启动期确保上传目录存在（幂等）
pub fn ensure_uploads_dir() {
    let _ = std::fs::create_dir_all(uploads_dir());
}

/// 站点资源根：PUBLIC_BASE_URL（如 https://cdn.example.com）优先；缺省为空（相对路径）。
/// 设置后，所有返回的资源 URL 会带该前缀，便于前端 CDN / 反向代理直接命中。
fn asset_base() -> String {
    std::env::var("PUBLIC_BASE_URL")
        .unwrap_or_default()
        .trim_end_matches('/')
        .to_string()
}

/// 由文件名拼出可被浏览器/CDN 直接访问的资源 URL
fn asset_url(fname: &str) -> String {
    let base = asset_base();
    if base.is_empty() {
        format!("/uploads/{}", fname)
    } else {
        format!("{}/uploads/{}", base, fname)
    }
}

/// 由原文件名 / Content-Type 推导安全扩展名。
///
/// 文件名后缀优先（用户上传的文件通常有）；没有时查配置的 `media.mimeToExt`。
/// 配置里没登记的 MIME 落到 `media.defaultExt`（未知类型），不猜格式。
fn ext_of(name: &str, content_type: &str, cfg: &serde_json::Value) -> String {
    if let Some(ext) = name.rsplit('.').next() {
        let e = ext.to_ascii_lowercase();
        if !e.is_empty() && e.len() <= 5 && e.chars().all(|c| c.is_ascii_alphanumeric()) {
            return e;
        }
    }
    settings::mime_ext_from(cfg, content_type)
        .unwrap_or_else(|| settings::default_ext_from(cfg))
}

/// 上传扩展名安全闸门。
///
/// 安全修复（2026-11-07）：此前扩展名完全由客户端文件名决定，实测可上传
/// `evil.html` / `evil.svg` 后从同源 `/uploads/<uuid>.html` 取回 text/html，
/// 页面里的脚本能直接读走 localStorage 中的 JWT —— 存储型 XSS 直通后台。
/// 现在两层闸门：内置 DENY 是硬闸（配置写错也不能放行），配置白名单是业务面；
/// 配置缺字段时用内置媒体白名单兜底，绝不退化成「什么都能传」。
fn ext_allowed(ext: &str, cfg: &Value) -> bool {
    const DENY: &[&str] = &[
        "html", "htm", "xhtml", "shtml", "svg", "svgz", "xml", "xsl", "js", "mjs", "cjs",
        "jsx", "ts", "jsonp", "php", "php3", "php4", "php5", "phtml", "phar", "asp",
        "aspx", "ashx", "jsp", "jspx", "py", "pl", "rb", "sh", "bat", "cmd", "ps1",
        "vbs", "hta", "exe", "dll", "com", "scr", "msi", "jar", "war", "class",
        "cgi", "swf", "wasm", "env", "sql", "db", "sqlite",
    ];
    if DENY.contains(&ext) {
        return false;
    }
    const FALLBACK: &[&str] = &[
        "jpg", "jpeg", "png", "gif", "webp", "avif", "bmp", "heic",
        "mp3", "m4a", "wav", "aac", "ogg", "flac",
        "mp4", "webm", "mov", "pdf", "zip",
    ];
    settings::allowed_exts_from(cfg)
        .map(|list| list.iter().any(|e| e == ext))
        .unwrap_or_else(|| FALLBACK.contains(&ext))
}

/// 媒体大类：从配置的 `media.kindPrefixes` 判定。
/// 「按 MIME 前缀归类」是代码规则，「哪些前缀归哪一类」是数据。
fn kind_of<'a>(
    content_type: &str,
    prefixes: &'a [(String, String)],
) -> &'a str {
    let ct = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    for (kind, prefix) in prefixes {
        if ct.starts_with(prefix) {
            return kind.as_str();
        }
    }
    "file"
}

/// 分类型体积上限（字节）+ 可读提示。
///
/// 返回 None = 配置缺失/损坏，此时调用方**必须拒绝上传**：
/// 限额拿不到就放行，等于把无法预估大小的文件直接写进磁盘。
fn max_bytes_for(kind: &str, cfg: &serde_json::Value) -> Option<(u64, String)> {
    let n = settings::upload_limit_from(cfg, kind)?;
    Some((n, settings::human_mb(n)))
}

/// 缩略图最大长边（网格/列表用）
const THUMB_MAX: u32 = 320;
/// 大图最大长边（文章正文/灯箱用）
const LARGE_MAX: u32 = 1280;
/// 响应式宽度（srcset 用，命名与 public_api::build_srcset 对齐）
const SRCSET_WIDTHS: &[u32] = &[480, 960, 1600];

/// 等比缩放：长边不超过 max；原图已更小则原样返回（不放大）
fn fit(img: &DynamicImage, max: u32) -> DynamicImage {
    let (w, h) = (img.width(), img.height());
    if w == 0 || h == 0 || (w <= max && h <= max) {
        return img.clone();
    }
    let (nw, nh) = if w >= h {
        (max, (h * max / w).max(1))
    } else {
        ((w * max / h).max(1), max)
    };
    img.resize(nw, nh, FilterType::Lanczos3)
}

/// 编码为字节：jpg 用默认质量，png 保留透明通道
fn encode(im: &DynamicImage, vext: &str) -> Vec<u8> {
    let fmt = if vext == "jpg" {
        ImageFormat::Jpeg
    } else {
        ImageFormat::Png
    };
    let mut c = Cursor::new(Vec::new());
    let _ = im.write_to(&mut c, fmt);
    c.into_inner()
}

/// 对栅格图生成缩略图(320) + 大图(1280) + 响应式变体(480/960/1600)；
/// 非栅格（视频/pdf/svg 或解码失败）返回 None。
/// 返回 (缩略图URL, 大图URL, 宽, 高, srcset)。
async fn make_image_assets(
    bytes: &[u8],
    vext: &str,
    stem: &str,
    dir: &PathBuf,
) -> Option<(String, String, i64, i64, String)> {
    let img = image::load_from_memory(bytes).ok()?;
    let (w, h) = (img.width(), img.height());
    // 缩略图 / 大图
    let thumb = encode(&fit(&img, THUMB_MAX), vext);
    let large = encode(&fit(&img, LARGE_MAX), vext);
    let tn = format!("{}_thumb.{}", stem, vext);
    let ln = format!("{}_lg.{}", stem, vext);
    let _ = tokio::fs::write(dir.join(&tn), thumb).await;
    let _ = tokio::fs::write(dir.join(&ln), large).await;
    // 响应式变体（srcset）
    let mut parts: Vec<String> = Vec::new();
    for wd in SRCSET_WIDTHS {
        let v = encode(&fit(&img, *wd), vext);
        let sn = format!("{}_{}.{}", stem, wd, vext);
        let _ = tokio::fs::write(dir.join(&sn), v).await;
        parts.push(format!("{} {}w", asset_url(&sn), wd));
    }
    Some((asset_url(&tn), asset_url(&ln), w as i64, h as i64, parts.join(", ")))
}

/// POST /api/upload —— 需 content.media.upload 权限；字段名 `file`
pub async fn upload(
    State(st): State<AppState>,
    auth: Auth,
    mut mp: Multipart,
) -> ApiResult {
    auth::ensure(&auth, "content.media.upload")?;

    // 一次请求读一次有效配置：文件默认值 ⊕ site_settings 覆盖。
    // 后台改限额即时生效，不需要重新编译或重启。
    let cfg = settings::effective(&st).await;
    let prefixes = settings::kind_prefixes_from(&cfg);
    // 全局层是启动期从默认文件算出来的同步常量；运行期把限额调到它之上
    // 会被 axum 在解析阶段以 413 拦掉，且没有可读的报错，所以这里提前点名。
    let global_max = settings::body_limit_from(settings::defaults()) as u64;

    let mut items = Vec::new();
    while let Some(field) = mp
        .next_field()
        .await
        .map_err(|e| ApiError::bad(format!("解析上传失败：{e}")))?
    {
        // 仅处理名为 file 的字段（忽略其它表单字段）
        if field.name() != Some("file") {
            continue;
        }
        let orig = field.file_name().unwrap_or("file").to_string();
        let content_type = field
            .content_type()
            .unwrap_or("application/octet-stream")
            .to_string();
        let bytes = field
            .bytes()
            .await
            .map_err(|e| ApiError::bad(format!("读取文件失败：{e}")))?;
        let len = bytes.len();
        if len == 0 {
            return Err(ApiError::bad("文件为空"));
        }
        // 分级限流：阈值、大类、扩展名全部来自配置
        let kind = kind_of(&content_type, &prefixes);
        let (limit, label) = max_bytes_for(kind, &cfg).ok_or_else(|| {
            ApiError::bad(format!(
                "缺少 {kind} 类的上传限额配置（upload.limits.{kind} / upload.limits.default），已拒绝上传"
            ))
        })?;
        if limit > global_max {
            return Err(ApiError::bad(format!(
                "配置的 {kind} 类限额 {} 超过启动期请求体上限 {}；请修改 data/nl.config.json 的 upload.maxBody 并重启服务",
                label,
                settings::human_mb(global_max)
            )));
        }
        if len as u64 > limit {
            return Err(ApiError::bad(format!(
                "{kind} 类文件超过 {label} 上限（本次 {}）",
                settings::human_mb(len as u64)
            )));
        }
        let ext = ext_of(&orig, &content_type, &cfg);
        if !ext_allowed(&ext, &cfg) {
            return Err(ApiError::bad(format!(
                "不允许上传 .{ext} 文件（可执行/含脚本类型）；如确需新增，请评估风险后改 upload.allowedExts"
            )));
        }
        // 变体编码格式：jpg/jpeg → jpg；png/gif → png；其它类型不生成变体
        let (vext, can_variant) = match ext.as_str() {
            "jpg" | "jpeg" => ("jpg", true),
            "png" | "gif" => ("png", true),
            _ => ("png", false),
        };

        let fname = format!("{}.{}", uuid::Uuid::new_v4(), ext);
        let dir = uploads_dir();
        tokio::fs::write(dir.join(&fname), &bytes)
            .await
            .map_err(|e| ApiError::bad(format!("写入失败：{e}")))?;

        // 生成缩略图 / 大图 / 响应式变体（栅格图）
        let (thumb_url, large_url, width, height, srcset) = if can_variant {
            let stem = fname.strip_suffix(&format!(".{}", ext)).unwrap_or(&fname);
            match make_image_assets(&bytes, vext, stem, &dir).await {
                Some((t, l, w, h, ss)) => (t, l, w, h, ss),
                None => (asset_url(&fname), asset_url(&fname), 0, 0, String::new()),
            }
        } else {
            (asset_url(&fname), asset_url(&fname), 0, 0, String::new())
        };

        items.push(json!({
            "url": asset_url(&fname),
            "thumbnail": thumb_url,
            "large": large_url,
            "srcset": srcset,
            "name": orig,
            "type": kind,
            "sizeKb": (len + 1023) / 1024,
            "width": width,
            "height": height,
            "mime": content_type,
        }));
    }

    if items.is_empty() {
        return Err(ApiError::bad("未收到文件（请使用字段名 file）"));
    }
    ok(json!({ "items": items }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upload_ext_whitelist_blocks_executable_types() {
        let cfg = settings::defaults().clone();
        for e in ["html", "htm", "svg", "js", "php", "exe", "xml", "bin", "env"] {
            assert!(!ext_allowed(e, &cfg), "应拒绝 .{e}");
        }
        for e in ["jpg", "jpeg", "png", "webp", "mp3", "mp4", "pdf", "zip"] {
            assert!(ext_allowed(e, &cfg), "应放行 .{e}");
        }
        // 配置缺字段时走内置兜底，同样不能放开危险类型
        let empty = json!({});
        assert!(!ext_allowed("html", &empty));
        assert!(ext_allowed("jpg", &empty));
    }
}
