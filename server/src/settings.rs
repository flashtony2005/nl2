//! 站点运行配置：一处定义，多端共读。
//!
//! 存在的理由：景区范围、底图配准、上传限额这些都是**会变**的东西。
//! 一旦写成代码常量，改一次要同时动前端常量、后端常量、H5 脚本三处，
//! 再重新编译发布。所以它们全部外置为数据：
//!
//! 优先级（后者覆盖前者）：
//!   1. `data/nl.config.json`（随包发布的默认值，改文件重启即生效）
//!   2. `site_settings` 里的 `nl.*` 键（后台可改，立即生效，不需要重启）
//!
//! 读取路径支持 `NL_CONFIG` 环境变量覆盖，便于多景区部署时指向不同文件。

use std::path::PathBuf;
use std::sync::OnceLock;

use axum::{extract::State, Json};
use sea_orm::Value as SqlValue;
use serde_json::{json, Value};

use crate::{
    auth::{ensure, Auth},
    db::now_iso,
    error::{ok, ApiError, ApiResult},
    state::AppState,
};

/// 配置在 site_settings 里的键前缀。
const PREFIX: &str = "nl.";

/// 允许从后台写入的段（白名单）。
///
/// 不在这里的段一律拒绝：配置接口如果能写任意 site_settings 键，
/// 那么改 `llm_api_key` 或 `pay_*` 就只需要一次 PUT —— 等于开个后门。
const WRITABLE_SEGMENTS: &[&str] = &["map", "upload", "media", "content"];

// ── 文件定位与解析 ──────────────────────────────────────────

/// 随包数据文件的候选位置（配置、类型定义、种子都走这里）。
///
/// 顺序：`$ENV` 指定路径 → cwd/data → exe 同级 data → 编译期清单目录。
/// 发布包只要把 `data/` 拷到 exe 旁边即可，不需要重新编译路径。
pub fn data_candidates(name: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    // 环境变量按文件名派生：nl.config.json → NL_CONFIG，
    // nl.types.json → NL_TYPES。
    if let Some(var) = match name {
        "nl.config.json" => Some("NL_CONFIG"),
        "nl.types.json" => Some("NL_TYPES"),
        _ => None,
    } {
        if let Ok(p) = std::env::var(var) {
            out.push(PathBuf::from(p));
        }
    }
    out.push(PathBuf::from("data").join(name));
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            out.push(dir.join("data").join(name));
            out.push(dir.join("../data").join(name));
        }
    }
    out.push(PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/data/")).join(name));
    out
}

/// 读取随包数据文件文本；找不到返回 None（由调用方决定是否用内置兜底）。
pub fn read_data_file(name: &str) -> Option<(PathBuf, String)> {
    for p in data_candidates(name) {
        if let Ok(text) = std::fs::read_to_string(&p) {
            return Some((p, text));
        }
    }
    None
}

/// 读默认配置文件。
///
/// 读不到时返回 `{}` 而不是 panic：配置缺失不应该让服务起不来，
/// 后续 `get()` 会逐键回退到调用方给的兜底值。
fn load_file() -> Value {
    for p in data_candidates("nl.config.json") {
        match std::fs::read_to_string(&p) {
            Ok(text) => match serde_json::from_str::<Value>(&text) {
                Ok(v) => {
                    eprintln!("[config] loaded: {}", p.display());
                    return v;
                }
                Err(e) => eprintln!("[config] parse failed ({}): {e}", p.display()),
            },
            Err(_) => continue,
        }
    }
    eprintln!("[config] WARN 未找到 data/nl.config.json，全部走代码兜底值");
    Value::Object(Default::default())
}

/// 文件默认值（进程内缓存；改文件需重启，运行期改动走 site_settings）。
pub fn defaults() -> &'static Value {
    static V: OnceLock<Value> = OnceLock::new();
    V.get_or_init(load_file)
}

// ── 合并 ───────────────────────────────────────────────────

/// 深合并：`src` 覆盖 `dst`，对象逐层递归，标量直接替换。
fn merge(dst: &mut Value, src: &Value) {
    match (dst, src) {
        (Value::Object(d), Value::Object(s)) => {
            for (k, v) in s {
                match d.get_mut(k) {
                    Some(slot) => merge(slot, v),
                    None => {
                        d.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        (d, s) => *d = s.clone(),
    }
}

/// 把 `nl.a.b.c` 这样的键写成嵌套路径赋值。
fn set_path(root: &mut Value, path: &[&str], val: Value) {
    if path.is_empty() {
        return;
    }
    let mut cur = root;
    for seg in &path[..path.len() - 1] {
        if !cur.is_object() {
            *cur = Value::Object(Default::default());
        }
        cur = cur
            .as_object_mut()
            .expect("just ensured object")
            .entry((*seg).to_string())
            .or_insert_with(|| Value::Object(Default::default()));
    }
    if !cur.is_object() {
        *cur = Value::Object(Default::default());
    }
    cur.as_object_mut()
        .expect("just ensured object")
        .insert(path[path.len() - 1].to_string(), val);
}

/// 读运行时覆盖：`site_settings` 里所有 `nl.*` 键。
///
/// 键按段数从少到多排序后应用，保证 `nl.map` 整段替换先发生、
/// `nl.map.bounds` 这类细粒度覆盖后发生 —— 顺序反了会被整段冲掉。
async fn db_overrides(db: &crate::cmsdb::CmsDb, tenant: &str) -> Vec<(String, Value)> {
    let rows = db
        .query_all(
            "SELECT key, value FROM site_settings WHERE tenant_id = ? AND key LIKE 'nl.%'",
            vec![SqlValue::String(Some(tenant.to_string()))],
        )
        .await
        .unwrap_or_default();

    let mut out: Vec<(String, Value)> = rows
        .into_iter()
        .filter_map(|r| {
            let k = r.try_get::<String>("", "key").ok()?;
            let raw = r.try_get::<String>("", "value").ok()?;
            let v = serde_json::from_str::<Value>(raw.trim())
                .unwrap_or_else(|_| Value::String(raw.trim().to_string()));
            Some((k, v))
        })
        .collect();
    out.sort_by_key(|(k, _)| k.matches('.').count());
    out
}

/// 有效配置 = 文件默认值 ⊕ 数据库覆盖。
///
/// 只依赖 `CmsDb` + tenant，方便非 HTTP 上下文（如兼容层投影）复用。
pub async fn load(db: &crate::cmsdb::CmsDb, tenant: &str) -> Value {
    let mut out = defaults().clone();
    for (k, v) in db_overrides(db, tenant).await {
        let path: Vec<&str> = k
            .strip_prefix(PREFIX)
            .unwrap_or(&k)
            .split('.')
            .filter(|s| !s.is_empty())
            .collect();
        set_path(&mut out, &path, v);
    }
    out
}

/// HTTP 上下文版本。
pub async fn effective(st: &AppState) -> Value {
    load(&st.db, &st.tenant).await
}

/// 取某个点路径的值，缺失时给调用方兜底。
///
/// 后端校验逻辑用它，避免「配置里没有就 panic」。
pub async fn get_or(st: &AppState, path: &str, fallback: Value) -> Value {
    let cfg = effective(st).await;
    let mut cur = &cfg;
    for seg in path.split('.').filter(|s| !s.is_empty()) {
        match cur.get(seg) {
            Some(v) => cur = v,
            None => return fallback,
        }
    }
    if cur.is_null() {
        fallback
    } else {
        cur.clone()
    }
}

// ── 首次初始化：从已有景区数据派生 ──────────────────────────

/// 把 `scenic_config.scenic_area` 里的范围写进 `nl.map.bounds`。
///
/// 为什么需要这一步：景区范围本来就存在数据库的 ETL 结果里，
/// 前端却在代码里另抄了一份常量。这里把「库里的真值」提升为配置的真源，
/// 之后后台改范围只改一处，三端一起生效。
///
/// 幂等：键已存在就跳过，不覆盖后台手工改过的值。
pub async fn ensure_from_scenic(st: &AppState) -> Result<(), String> {
    let exists = st
        .db
        .query_one(
            "SELECT value FROM site_settings WHERE tenant_id = ? AND key = 'nl.map.bounds' LIMIT 1",
            vec![SqlValue::String(Some(st.tenant.clone()))],
        )
        .await
        .map_err(|e| e.to_string())?
        .is_some();
    if exists {
        return Ok(());
    }

    let row = st
        .db
        .query_one(
            "SELECT config_value FROM scenic_config WHERE tenant_id = ? AND config_key = 'scenic' LIMIT 1",
            vec![SqlValue::String(Some(st.tenant.clone()))],
        )
        .await
        .map_err(|e| e.to_string())?;

    let Some(row) = row else { return Ok(()) };
    let raw = row.try_get::<String>("", "config_value").map_err(|e| e.to_string())?;
    let scenic: Value = serde_json::from_str(raw.trim()).unwrap_or(Value::Null);
    let bounds = scenic.get("bounds").cloned().unwrap_or(Value::Null);
    if bounds.is_null() {
        return Ok(());
    }

    // 中心点与底图也一并落库 —— 它们和 bounds 同源，不该只搬一半
    let mut pairs: Vec<(&str, Value)> = vec![("nl.map.bounds", bounds)];
    if let Some(c) = scenic.get("center") {
        if !c.is_null() {
            pairs.push(("nl.map.center", c.clone()));
        }
    }
    if let Some(f) = scenic.get("ground_overlay_url") {
        if let Some(s) = f.as_str() {
            if !s.is_empty() {
                pairs.push(("nl.map.sourceImage", Value::String(s.to_string())));
            }
        }
    }

    let now = now_iso();
    for (k, v) in pairs {
        let _ = st
            .db
            .execute(
                "INSERT INTO site_settings (key, value, tenant_id, created_at, updated_at) \
                 VALUES (?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                vec![
                    SqlValue::String(Some(k.to_string())),
                    SqlValue::String(Some(v.to_string())),
                    SqlValue::String(Some(st.tenant.clone())),
                    SqlValue::String(Some(now.clone())),
                    SqlValue::String(Some(now.clone())),
                ],
            )
            .await;
    }
    Ok(())
}

// ── HTTP ──────────────────────────────────────────────────

/// GET /api/nl/config
///
/// 公开读：H5 与后台都要用它做坐标投影，不含敏感信息
/// （范围、配准参数、限额、后缀都是客户端本来就能反推出来的东西）。
pub async fn get_config(State(st): State<AppState>) -> ApiResult {
    ok(effective(&st).await)
}

fn reject_unknown(cfg: &Value) -> Result<(), ApiError> {
    if let Some(obj) = cfg.as_object() {
        for k in obj.keys() {
            if !WRITABLE_SEGMENTS.contains(&k.as_str()) {
                return Err(ApiError::bad(format!(
                    "不支持的配置段：{k}（允许：{}）",
                    WRITABLE_SEGMENTS.join(" / ")
                )));
            }
        }
    }
    Ok(())
}

/// PUT /api/nl/config
///
/// 按段整段写入（`{"map": {...}}` 覆盖 map 段）。要改单个字段就传整段，
/// 因为前端本来就从 `GET` 拿到了完整对象，回传时天然是整段。
pub async fn put_config(
    State(st): State<AppState>,
    auth: Auth,
    Json(body): Json<Value>,
) -> ApiResult {
    ensure(&auth, "nl.settings.update")?;
    reject_unknown(&body)?;

    let now = now_iso();
    let mut written = Vec::new();
    if let Some(obj) = body.as_object() {
        for (seg, val) in obj {
            let key = format!("{PREFIX}{seg}");
            st.db
                .execute(
                    "INSERT INTO site_settings (key, value, tenant_id, created_at, updated_at) \
                     VALUES (?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                    vec![
                        SqlValue::String(Some(key.clone())),
                        SqlValue::String(Some(val.to_string())),
                        SqlValue::String(Some(st.tenant.clone())),
                        SqlValue::String(Some(now.clone())),
                        SqlValue::String(Some(now.clone())),
                    ],
                )
                .await
                .map_err(|e| ApiError::bad(format!("写入配置失败：{e}")))?;
            written.push(key);
        }
    }

    ok(json!({ "written": written, "config": effective(&st).await }))
}

/// DELETE /api/nl/config/{segment} —— 恢复该段默认值。
///
/// 没有这个出口的话，「后台改坏了」只能进数据库删行，等于把运维门槛
/// 抬到了 DBA 级别。
pub async fn reset_segment(
    State(st): State<AppState>,
    auth: Auth,
    axum::extract::Path(seg): axum::extract::Path<String>,
) -> ApiResult {
    ensure(&auth, "nl.settings.update")?;
    if !WRITABLE_SEGMENTS.contains(&seg.as_str()) {
        return Err(ApiError::bad(format!("不支持的配置段：{seg}")));
    }
    st.db
        .execute(
            "DELETE FROM site_settings WHERE tenant_id = ? AND (key = ? OR key LIKE ?)",
            vec![
                SqlValue::String(Some(st.tenant.clone())),
                SqlValue::String(Some(format!("{PREFIX}{seg}"))),
                SqlValue::String(Some(format!("{PREFIX}{seg}.%"))),
            ],
        )
        .await
        .map_err(|e| ApiError::bad(format!("重置配置失败：{e}")))?;
    ok(json!({ "reset": seg, "config": effective(&st).await }))
}

// ── 强类型读取：后端校验/限额用它，避免字符串取值散落各处 ──────

/// 有效坐标框。
///
/// 刻意**没有内置默认值**：范围是每个景区自己的事实，代码里编一个
/// 「大概在中山」的框，只会让脏数据看起来合法。配置缺失时返回 `None`，
/// 调用方降级为「有坐标就算有效」并在日志里告警 —— 宁可少拦，
/// 也不能凭空造一个范围出来。
#[derive(Clone, Copy, Debug)]
pub struct ValidBox {
    pub min_lat: f64,
    pub max_lat: f64,
    pub min_lng: f64,
    pub max_lng: f64,
}

impl ValidBox {
    pub fn contains(&self, lat: f64, lng: f64) -> bool {
        lat >= self.min_lat && lat <= self.max_lat && lng >= self.min_lng && lng <= self.max_lng
    }
}

fn f64_at(cfg: &Value, path: &[&str]) -> Option<f64> {
    let mut cur = cfg;
    for seg in path {
        cur = cur.get(*seg)?;
    }
    cur.as_f64()
}

/// 从有效配置里取出坐标框；字段不全就返回 None。
pub fn valid_box_from(cfg: &Value) -> Option<ValidBox> {
    Some(ValidBox {
        min_lat: f64_at(cfg, &["map", "validBox", "minLat"])?,
        max_lat: f64_at(cfg, &["map", "validBox", "maxLat"])?,
        min_lng: f64_at(cfg, &["map", "validBox", "minLng"])?,
        max_lng: f64_at(cfg, &["map", "validBox", "maxLng"])?,
    })
}

/// 上传限额（字节）。`kind` 取 `image` / `audio` / `video`，其余回退 `default`。
///
/// 返回 None 时调用方必须**拒绝**上传，而不是放行 —— 限额拿不到说明
/// 配置坏了，此时宁可让上传失败也不要把 300MB 视频塞进磁盘。
pub fn upload_limit_from(cfg: &Value, kind: &str) -> Option<u64> {
    f64_at(cfg, &["upload", "limits", kind])
        .or_else(|| f64_at(cfg, &["upload", "limits", "default"]))
        .map(|n| n as u64)
        .filter(|n| *n > 0)
}

/// 音频后缀白名单（含前导点）。配置缺失时返回空列表 ——
/// 空列表意味着「不认为是音频」，走 MIME 判定即可，不会误判正文。
pub fn audio_exts_from(cfg: &Value) -> Vec<String> {
    cfg.get("media")
        .and_then(|m| m.get("audioExts"))
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str())
                .map(|s| s.to_ascii_lowercase())
                .collect()
        })
        .unwrap_or_default()
}

// ── 上传 / 内容类型的强类型读取 ──────────────────────────────

fn str_at<'a>(cfg: &'a Value, path: &[&str]) -> Option<&'a str> {
    let mut cur = cfg;
    for seg in path {
        cur = cur.get(*seg)?;
    }
    cur.as_str()
}

/// 媒体大类前缀（`image/` `audio/` `video/` …）。
///
/// 判决规则属于代码（「按 MIME 前缀分类」），但「哪些前缀算哪一类」是数据：
/// 加 `model/gltf-binary` 之类只改配置，不改这里。
pub fn kind_prefixes_from(cfg: &Value) -> Vec<(String, String)> {
    cfg.get("media")
        .and_then(|m| m.get("kindPrefixes"))
        .and_then(Value::as_object)
        .map(|m| {
            m.iter()
                .filter_map(|(kind, prefix)| {
                    prefix.as_str().map(|p| (kind.clone(), p.to_ascii_lowercase()))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// MIME → 扩展名。未登记的 MIME 返回 None，由调用方决定兜底。
/// 注意先剥掉 `; charset=...` 之类的参数并转小写，否则浏览器上传
/// `audio/mpeg; charset=binary` 会静默落到 `.bin`。
pub fn mime_ext_from(cfg: &Value, content_type: &str) -> Option<String> {
    let mime = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    cfg.get("media")
        .and_then(|m| m.get("mimeToExt"))
        .and_then(Value::as_object)
        .and_then(|m| m.get(&mime))
        .and_then(Value::as_str)
        .map(|s| s.trim_start_matches('.').to_ascii_lowercase())
        .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric()))
}

/// 上传扩展名白名单（配置 `upload.allowedExts`）。
/// 返回 None = 配置里没声明该字段，由调用方用内置安全白名单兜底
/// （配置损坏时绝不能退化成「什么都能传」）。
pub fn allowed_exts_from(cfg: &Value) -> Option<Vec<String>> {
    let arr = cfg
        .get("upload")
        .and_then(|u| u.get("allowedExts"))
        .and_then(Value::as_array)?;
    let list: Vec<String> = arr
        .iter()
        .filter_map(Value::as_str)
        .map(|s| s.trim_start_matches('.').to_ascii_lowercase())
        .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric()))
        .collect();
    (!list.is_empty()).then_some(list)
}

/// 兜底扩展名（配置 `media.defaultExt`）。
/// 这是唯一允许留在代码里的字符串：它表达「未知类型」而非某种业务格式。
pub fn default_ext_from(cfg: &Value) -> String {
    str_at(cfg, &["media", "defaultExt"])
        .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric()))
        .unwrap_or("bin")
        .to_string()
}

/// 全局请求体上限（字节）。
///
/// 业务闸门在 `upload.rs`（按类型分别限额），这一层只是**兜住最大可能值**——
/// axum 的 `DefaultBodyLimit` 必须在路由构造时同步给定，读不到运行期 DB 覆盖，
/// 所以从随包发布的默认配置文件派生。后台若把限额调到超过这个值，
/// `upload.rs` 会明确报错要求改配置文件并重启，不会静默 413。
pub fn body_limit_from(cfg: &Value) -> usize {
    if let Some(n) = f64_at(cfg, &["upload", "maxBody"]) {
        if n > 0.0 {
            return n as usize;
        }
    }
    let max = cfg
        .get("upload")
        .and_then(|u| u.get("limits"))
        .and_then(Value::as_object)
        .map(|m| {
            m.values()
                .filter_map(Value::as_f64)
                .fold(0.0f64, f64::max)
        })
        .unwrap_or(0.0);
    // multipart 的边界/字段头开销按 10% 计；这是协议开销，不是业务阈值。
    ((max * 1.1) as u64).max(2 * 1024 * 1024) as usize
}

/// 上传错误提示里的可读体积。
///
/// 小于 1MB 时改用 KB —— 后台把限额调到 1KB 做验证时，
/// 「超过 0.0MB 上限（本次 0.0MB）」这种提示等于什么都没说。
pub fn human_mb(n: u64) -> String {
    if n >= 1024 * 1024 {
        format!("{:.1}MB", n as f64 / 1024.0 / 1024.0)
    } else {
        format!("{:.1}KB", n as f64 / 1024.0)
    }
}

/// 内容类型的 id 前缀（`content.idPrefixes`）。
/// 新类型只要配置/表里有一行，播种与投影就能认，不必改 `stable_id`。
pub fn id_prefix_from(cfg: &Value, kind: &str) -> Option<String> {
    cfg.get("content")
        .and_then(|c| c.get("idPrefixes"))
        .and_then(|v| v.as_object())
        .and_then(|m| m.get(kind))
        .and_then(Value::as_str)
        .map(str::to_string)
}

