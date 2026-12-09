//! API Key（类似 GitHub Personal Access Token）—— CLI / MCP 的机器凭据。
//!
//! 设计要点（详见 docs/API-Key-开发计划.md）：
//! - 明文只在创建 / rotate 的响应里出现一次，库里只存 SHA-256 摘要。
//! - 复用 `Authorization: Bearer <key>`，不新增请求头，审计与现有工具链零改动。
//! - 校验通过后构造「合成 Claims」：身份沿用绑定用户真实值（保证既有 handler 不崩），
//!   权限只按 scopes 判定（`auth::ensure` 分流），绝不继承 role 的 `*`。
//! - key 不能创建 / 管理 key、不能改密、不能查审计（`auth::require_jwt`）。
//! - fail closed：DB 不可用、格式错误、过期、撤销、账号停用，一律 401。

use axum::{extract::{Path, State}, Json};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use chrono::{Duration as ChronoDuration, SecondsFormat, Utc};
use rand_core::{OsRng, RngCore};
use sea_orm::Value as SqlValue;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::{
    auth::{self, ensure, Auth, AuthKind, Claims},
    db::now_iso,
    error::{ok, ok_list, ApiError, ApiResult},
    perm,
    state::AppState,
};

pub const KEY_PREFIX: &str = "zbpat_";
pub const DEFAULT_DAYS: i64 = 30;
pub const MIN_DAYS: i64 = 1;
pub const MAX_DAYS: i64 = 365;
/// last_used_at 写放大节流：同一把 key 60 秒内最多更新一次。
const LAST_USED_THROTTLE_SECS: i64 = 60;

/// 按 key_id 的进程内固定窗口限流（计划 P6 的加固项）。
/// 高熵 key 使离线爆破不可行，这里防的是「凭据泄露后被脚本刷写接口」以及
/// 每请求查库带来的写放大。JWT 路径不受影响（已有登录限速）。
const RATE_WINDOW: Duration = Duration::from_secs(60);
const RATE_MAX: u32 = 300;
static KEY_BUCKET: OnceLock<Mutex<HashMap<String, (Instant, u32)>>> = OnceLock::new();

fn rate_allow(key_id: &str) -> bool {
    let Ok(mut m) = KEY_BUCKET.get_or_init(|| Mutex::new(HashMap::new())).lock() else {
        // 锁中毒只影响计数，不影响鉴权正确性；可用性优先。
        return true;
    };
    let now = Instant::now();
    if m.len() > 2048 {
        m.retain(|_, (start, _)| now.duration_since(*start) < RATE_WINDOW);
    }
    let e = m.entry(key_id.to_string()).or_insert((now, 0));
    if now.duration_since(e.0) >= RATE_WINDOW {
        *e = (now, 0);
    }
    e.1 += 1;
    e.1 <= RATE_MAX
}

fn s(v: impl Into<String>) -> SqlValue {
    SqlValue::String(Some(v.into()))
}
fn iv(v: i64) -> SqlValue {
    SqlValue::BigInt(Some(v))
}
fn iso(dt: chrono::DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Millis, true)
}

// ── scope 码表 ────────────────────────────────────────────────────────────
// 后端是唯一真源；前端从 GET /api/api-keys/scopes 拉取，不再手写镜像。
// 权限码必须与真实 `ensure()` 调用及 resources.rs 的 perm_prefix 对齐。
const READ_PERMS: &[&str] = &[
    "content.articles.view", "content.pages.view", "content.tags.view",
    "content.products.view", "content.media.view", "content.sections.view",
    "content.seo.view", "content.members.view", "content.comments.view",
    "site.nav.view", "site.homePins.view",
    "nl.markers.view", "nl.channels.view", "nl.routes.view",
    "nl.categories.view", "nl.settings.view",
    "analytics.attribution.view", "team.users.view", "team.roles.view",
    "subscriptions.list.view", "i18n.view", "webhooks.view",
];
const WRITE_PERMS: &[&str] = &[
    "content.articles.create", "content.articles.update", "content.articles.delete",
    "content.pages.create", "content.pages.update", "content.pages.delete",
    "content.tags.create", "content.tags.update", "content.tags.delete",
    "content.products.create", "content.products.update", "content.products.delete",
    "content.sections.create", "content.sections.update", "content.sections.delete",
    "content.seo.create", "content.seo.update", "content.seo.delete",
    "site.nav.create", "site.nav.update", "site.nav.delete",
    "site.homePins.create", "site.homePins.update", "site.homePins.delete",
    "nl.markers.create", "nl.markers.update", "nl.markers.delete",
    "nl.routes.create", "nl.routes.update", "nl.routes.delete",
    // 栏目映射真源（article_category 的 perm_prefix 是 nl.categories）
    "nl.categories.create", "nl.categories.update", "nl.categories.delete",
    "content.comments.update", "content.comments.delete",
];
const MEDIA_PERMS: &[&str] = &["content.media.upload", "content.media.delete"];
const TAXONOMY_PERMS: &[&str] = &[
    "nl.channels.view", "nl.channels.create", "nl.channels.update", "nl.channels.delete",
    "nl.categories.view", "nl.categories.create", "nl.categories.update", "nl.categories.delete",
    "nl.routes.view", "nl.routes.create", "nl.routes.update", "nl.routes.delete",
];
const SETTINGS_READ_PERMS: &[&str] = &["nl.settings.view", "site.nav.view"];
const SETTINGS_WRITE_PERMS: &[&str] = &["nl.settings.update", "site.settings.update"];

pub struct ScopeDef {
    pub name: &'static str,
    pub label: &'static str,
    pub desc: &'static str,
    pub perms: &'static [&'static str],
    /// 后台创建表单默认是否勾选（settings.write 刻意不勾）。
    pub recommended: bool,
}

pub const SCOPES: &[ScopeDef] = &[
    ScopeDef {
        name: "content.read", label: "读取内容", desc: "读取文章、景点、频道、栏目与配置",
        perms: READ_PERMS, recommended: true,
    },
    ScopeDef {
        name: "content.write", label: "生成与编辑内容",
        desc: "新建/修改文章、景点、游线与栏目归属（含 H5 发布）",
        perms: WRITE_PERMS, recommended: true,
    },
    ScopeDef {
        name: "media.write", label: "上传媒体", desc: "上传封面、图集、音频与视频",
        perms: MEDIA_PERMS, recommended: false,
    },
    ScopeDef {
        name: "taxonomy.write", label: "维护频道与栏目", desc: "新增/修改频道、栏目、游线分类",
        perms: TAXONOMY_PERMS, recommended: false,
    },
    ScopeDef {
        name: "settings.read", label: "读取站点设定", desc: "读取景区配置与内容类型 schema",
        perms: SETTINGS_READ_PERMS, recommended: false,
    },
    ScopeDef {
        name: "settings.write", label: "修改站点设定",
        desc: "修改地图配准、上传限额、内容类型与站点设置（高敏感）",
        perms: SETTINGS_WRITE_PERMS, recommended: false,
    },
];

pub fn scope_names() -> Vec<&'static str> {
    SCOPES.iter().map(|d| d.name).collect()
}

/// scope 名 → 具体权限码（用于 `ensure()` 判定与创建时的 scope 提升校验）。
pub fn expand_scopes(scopes: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for s in scopes {
        if let Some(def) = SCOPES.iter().find(|d| d.name == s) {
            out.extend(def.perms.iter().map(|p| p.to_string()));
        }
    }
    out.sort();
    out.dedup();
    out
}

/// 创建时校验 scopes ⊆ 创建者自身权限，防止 Editor 签出 Owner 级 key。
pub fn validate_scopes(scopes: &[String], role: &perm::Role) -> Result<(), ApiError> {
    if scopes.is_empty() {
        return Err(ApiError::bad("至少选择一个 scope"));
    }
    let names = scope_names();
    if scopes.len() != scopes.iter().collect::<std::collections::HashSet<_>>().len() {
        return Err(ApiError::bad("scope 不能重复"));
    }
    let mine = role.perms();
    for name in scopes {
        if !names.contains(&name.as_str()) {
            return Err(ApiError::bad(format!("未知 scope：{name}")));
        }
        let def = SCOPES.iter().find(|d| d.name == name).unwrap();
        for p in def.perms {
            if !perm::perm_matches(&mine, p) {
                return Err(ApiError::forbidden(&format!(
                    "scope {name} 需要权限 {p}，超出当前账号权限"
                )));
            }
        }
    }
    Ok(())
}

// ── 凭据生成与哈希 ────────────────────────────────────────────────────────

fn random_bytes(n: usize) -> Vec<u8> {
    let mut b = vec![0u8; n];
    OsRng.fill_bytes(&mut b);
    b
}

pub fn hash_token(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

pub struct Generated {
    pub id: String,
    pub token: String,
    pub hash: String,
    pub prefix: String,
    pub last4: String,
}

/// `zbpat_<8位 id>_<40位 base64url>`，随机部分 30 字节 = 240 bit 熵。
pub fn generate() -> Generated {
    let id = hex::encode(random_bytes(4));
    let secret = URL_SAFE_NO_PAD.encode(random_bytes(30));
    let token = format!("{KEY_PREFIX}{id}_{secret}");
    Generated {
        hash: hash_token(&token),
        prefix: token.chars().take(16).collect(),
        last4: secret.chars().rev().take(4).collect::<String>().chars().rev().collect(),
        id,
        token,
    }
}

/// 解析出 (id, secret)；格式不合规一律拒绝，绝不把畸形串送进 SQL。
pub fn parse_token(token: &str) -> Option<(String, String)> {
    let rest = token.strip_prefix(KEY_PREFIX)?;
    let (id, secret) = rest.split_once('_')?;
    if id.len() != 8 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    if secret.len() != 40
        || !secret.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return None;
    }
    Some((id.to_string(), secret.to_string()))
}

/// Auth 提取器的 key 分支：查库 → 校验有效期/撤销/账号状态 → 合成 Claims。
pub async fn authenticate(st: &AppState, token: &str) -> Result<Claims, ApiError> {
    let Some((id, _)) = parse_token(token) else {
        return Err(ApiError::unauthorized("API Key 格式不正确"));
    };
    let hash = hash_token(token);
    // JOIN users 一次取全：避免「key 有效但账号已停用」的窗口。
    let row = st
        .db
        .query_one(
            "SELECT k.id, k.user_id, k.scopes, k.expires_at, k.revoked_at, k.last_used_at, \
             u.username, u.role, u.tenant_id, u.status \
             FROM api_keys k JOIN users u ON u.id = k.user_id \
             WHERE k.id = ? AND k.key_hash = ?",
            vec![s(id.clone()), s(hash)],
        )
        .await
        .map_err(|e| ApiError::unauthorized(format!("API Key 校验失败：{e}")))?;
    let Some(r) = row else {
        return Err(ApiError::unauthorized("API Key 无效或已撤销"));
    };
    let get = |k: &str| r.try_get::<String>("", k).unwrap_or_default();
    let revoked = get("revoked_at");
    if !revoked.is_empty() {
        return Err(ApiError::unauthorized("API Key 已被撤销"));
    }
    let expires = get("expires_at");
    // 两边都是 UTC RFC3339 millis，字典序即时间序。
    if expires <= now_iso() {
        return Err(ApiError::unauthorized("API Key 已过期"));
    }
    if r.try_get::<i64>("", "status").unwrap_or(0) != 1 {
        return Err(ApiError::unauthorized("绑定账号已被停用"));
    }
    // 格式/撤销/过期/账号状态都通过之后再限流，避免 429 掩盖 401 语义。
    if !rate_allow(&id) {
        return Err(ApiError::rate_limited("API Key 调用过于频繁，请稍后再试"));
    }
    let scopes: Vec<String> = serde_json::from_str(&get("scopes")).unwrap_or_default();
    let last_used = get("last_used_at");
    let boundary = iso(Utc::now() - ChronoDuration::seconds(LAST_USED_THROTTLE_SECS));
    if last_used.is_empty() || last_used < boundary {
        let _ = st
            .db
            .execute(
                "UPDATE api_keys SET last_used_at = ? WHERE id = ?",
                vec![s(now_iso()), s(id.clone())],
            )
            .await;
    }
    Ok(Claims {
        sub: get("user_id"),
        username: get("username"),
        role: get("role"),
        tenant: get("tenant_id"),
        tv: 0,
        // key 不走 JWT 验签，exp 只是占位；真实过期以上面的 expires_at 为准。
        exp: auth::now_secs() + 3600,
        scopes,
        key_id: Some(id),
        auth_kind: AuthKind::Key,
    })
}

/// 审计归因：只做「尽力解析」，不更新 last_used，不参与权限判定。
/// 返回 (user_id, username, key_id)；失败即匿名，绝不影响请求本身。
pub async fn identity(st: &AppState, token: &str) -> (String, String, String) {
    let Some((id, _)) = parse_token(token) else {
        return Default::default();
    };
    let hash = hash_token(token);
    let row = st
        .db
        .query_one(
            "SELECT k.id, k.user_id, u.username FROM api_keys k \
             JOIN users u ON u.id = k.user_id WHERE k.id = ? AND k.key_hash = ?",
            vec![s(id), s(hash)],
        )
        .await
        .ok()
        .flatten();
    match row {
        Some(r) => (
            r.try_get::<String>("", "user_id").unwrap_or_default(),
            r.try_get::<String>("", "username").unwrap_or_default(),
            r.try_get::<String>("", "id").unwrap_or_default(),
        ),
        None => Default::default(),
    }
}

/// 改密 / 踢下线时撤销某用户的全部 key（决策 2：改密即撤销，更安全）。
pub async fn revoke_all_for_user(st: &AppState, user_id: &str) -> u64 {
    st.db
        .execute(
            "UPDATE api_keys SET revoked_at = ? WHERE user_id = ? AND revoked_at = ''",
            vec![s(now_iso()), s(user_id.to_string())],
        )
        .await
        .unwrap_or(0)
}

// ── HTTP handlers ─────────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateReq {
    pub name: String,
    #[serde(default)]
    pub scopes: Vec<String>,
    #[serde(default, alias = "expires_in_days")]
    pub expires_in_days: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RotateReq {
    #[serde(default, alias = "expires_in_days")]
    pub expires_in_days: Option<i64>,
}

fn days_or(req: Option<i64>) -> Result<i64, ApiError> {
    let d = req.unwrap_or(DEFAULT_DAYS);
    if !(MIN_DAYS..=MAX_DAYS).contains(&d) {
        return Err(ApiError::bad(format!(
            "有效期需为 {MIN_DAYS}–{MAX_DAYS} 天（不允许永不过期）"
        )));
    }
    Ok(d)
}

fn clean_name(name: &str) -> Result<String, ApiError> {
    let n = name.trim().to_string();
    if n.is_empty() || n.chars().count() > 64 || n.chars().any(|c| c.is_control()) {
        return Err(ApiError::bad("名称需为 1–64 个字符且不含控制字符"));
    }
    Ok(n)
}

/// GET /api/api-keys/scopes —— scope 目录与有效期约束（后台表单数据源）
pub async fn scope_catalog(auth: Auth) -> ApiResult {
    auth::require_jwt(&auth)?;
    let items: Vec<Value> = SCOPES
        .iter()
        .map(|d| {
            json!({
                "name": d.name, "label": d.label, "desc": d.desc,
                "recommended": d.recommended, "perms": d.perms,
            })
        })
        .collect();
    ok(json!({
        "scopes": items,
        "minDays": MIN_DAYS, "maxDays": MAX_DAYS, "defaultDays": DEFAULT_DAYS,
        "note": "key 明文仅在创建时返回一次；scope 不得超过创建者自身权限",
    }))
}

/// GET /api/api-keys —— 列表（**永不返回明文或摘要**）
pub async fn list(State(st): State<AppState>, auth: Auth) -> ApiResult {
    auth::require_jwt(&auth)?;
    ensure(&auth, "api.keys.manage")?;
    let rows = st
        .db
        .query_all(
            "SELECT id, user_id, name, key_prefix, last4, scopes, expires_at, \
             revoked_at, last_used_at, created_at, created_by \
             FROM api_keys WHERE tenant_id = ? ORDER BY created_at DESC",
            vec![s(st.tenant.clone())],
        )
        .await
        .map_err(|e| ApiError::bad(format!("查询失败：{e}")))?;
    let now = now_iso();
    let items: Vec<Value> = rows
        .iter()
        .map(|r| {
            let get = |k: &str| r.try_get::<String>("", k).unwrap_or_default();
            let revoked = get("revoked_at");
            let expires = get("expires_at");
            let status = if !revoked.is_empty() {
                "revoked"
            } else if expires <= now {
                "expired"
            } else {
                "active"
            };
            let scopes: Vec<String> = serde_json::from_str(&get("scopes")).unwrap_or_default();
            let days_left = chrono::DateTime::parse_from_rfc3339(&expires)
                .map(|dt| ((dt.with_timezone(&Utc) - Utc::now()).num_days()).max(0))
                .unwrap_or(0);
            json!({
                "id": get("id"), "userId": get("user_id"), "name": get("name"),
                "keyPrefix": get("key_prefix"), "last4": get("last4"),
                "scopes": scopes, "expiresAt": expires, "daysLeft": days_left,
                "revokedAt": revoked, "lastUsedAt": get("last_used_at"),
                "createdAt": get("created_at"), "createdBy": get("created_by"),
                "status": status,
            })
        })
        .collect();
    let total = items.len();
    ok_list(items, total)
}

/// POST /api/api-keys —— 创建；`token` 是明文唯一一次出现。
pub async fn create(
    State(st): State<AppState>,
    auth: Auth,
    Json(req): Json<CreateReq>,
) -> ApiResult {
    auth::require_jwt(&auth)?;
    ensure(&auth, "api.keys.manage")?;
    let name = clean_name(&req.name)?;
    let days = days_or(req.expires_in_days)?;
    let role = perm::Role::from_str(&auth.0.role)
        .ok_or_else(|| ApiError::unauthorized("未知角色"))?;
    validate_scopes(&req.scopes, &role)?;

    let g = generate();
    let now = now_iso();
    let expires_at = iso(Utc::now() + ChronoDuration::days(days));
    let scopes_json = serde_json::to_string(&req.scopes).unwrap_or_else(|_| "[]".into());
    st.db
        .execute(
            "INSERT INTO api_keys (id, tenant_id, user_id, name, key_prefix, last4, \
             key_hash, scopes, expires_at, created_at, created_by) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            vec![
                s(g.id.clone()), s(st.tenant.clone()), s(auth.0.sub.clone()),
                s(name.clone()), s(g.prefix.clone()), s(g.last4.clone()),
                s(g.hash), s(scopes_json), s(expires_at.clone()),
                s(now.clone()), s(auth.0.username.clone()),
            ],
        )
        .await
        .map_err(|e| ApiError::bad(format!("创建失败：{e}")))?;
    ok(json!({
        "id": g.id, "name": name, "token": g.token,
        "keyPrefix": g.prefix, "last4": g.last4,
        "scopes": req.scopes, "expiresAt": expires_at,
        "createdAt": now, "status": "active",
        "note": "请立即复制保存，关闭后无法再次查看完整 key",
    }))
}

/// POST /api/api-keys/{id}/revoke —— 撤销即时生效（下一请求即 401）
pub async fn revoke(
    State(st): State<AppState>,
    auth: Auth,
    Path(id): Path<String>,
) -> ApiResult {
    auth::require_jwt(&auth)?;
    ensure(&auth, "api.keys.manage")?;
    let n = st
        .db
        .execute(
            "UPDATE api_keys SET revoked_at = ? WHERE id = ? AND tenant_id = ? AND revoked_at = ''",
            vec![s(now_iso()), s(id), s(st.tenant.clone())],
        )
        .await
        .map_err(|e| ApiError::bad(format!("撤销失败：{e}")))?;
    if n == 0 {
        return Err(ApiError::not_found("key 不存在或已撤销"));
    }
    ok(json!({ "revoked": true }))
}

/// POST /api/api-keys/revoke-all —— 撤销当前账号名下的全部 key
pub async fn revoke_all(State(st): State<AppState>, auth: Auth) -> ApiResult {
    auth::require_jwt(&auth)?;
    let n = revoke_all_for_user(&st, &auth.0.sub).await;
    ok(json!({ "revoked": n }))
}

/// POST /api/api-keys/{id}/rotate —— 撤销旧 key 并签发新 key（同 name/scopes）
pub async fn rotate(
    State(st): State<AppState>,
    auth: Auth,
    Path(id): Path<String>,
    Json(req): Json<RotateReq>,
) -> ApiResult {
    auth::require_jwt(&auth)?;
    ensure(&auth, "api.keys.manage")?;
    let days = days_or(req.expires_in_days)?;
    let row = st
        .db
        .query_one(
            "SELECT name, scopes FROM api_keys WHERE id = ? AND tenant_id = ? AND revoked_at = ''",
            vec![s(id.clone()), s(st.tenant.clone())],
        )
        .await
        .map_err(|e| ApiError::bad(format!("查询失败：{e}")))?;
    let Some(r) = row else {
        return Err(ApiError::not_found("key 不存在或已撤销"));
    };
    let name = r.try_get::<String>("", "name").unwrap_or_default();
    let scopes_json = r.try_get::<String>("", "scopes").unwrap_or_else(|_| "[]".into());
    let scopes: Vec<String> = serde_json::from_str(&scopes_json).unwrap_or_default();
    validate_scopes(&scopes, &perm::Role::from_str(&auth.0.role).unwrap_or(perm::Role::Viewer))?;

    // 先撤旧再插新：INSERT 失败时旧 key 已失效（fail closed），
    // 不会出现「两把同时有效」的窗口。
    let n = st
        .db
        .execute(
            "UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at = ''",
            vec![s(now_iso()), s(id.clone())],
        )
        .await
        .map_err(|e| ApiError::bad(format!("撤销旧 key 失败：{e}")))?;
    if n == 0 {
        return Err(ApiError::not_found("key 不存在或已撤销"));
    }
    let g = generate();
    let expires_at = iso(Utc::now() + ChronoDuration::days(days));
    let now = now_iso();
    st.db
        .execute(
            "INSERT INTO api_keys (id, tenant_id, user_id, name, key_prefix, last4, \
             key_hash, scopes, expires_at, created_at, created_by) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            vec![
                s(g.id.clone()), s(st.tenant.clone()), s(auth.0.sub.clone()),
                s(name.clone()), s(g.prefix.clone()), s(g.last4.clone()),
                s(g.hash), s(scopes_json), s(expires_at.clone()),
                s(now.clone()), s(auth.0.username.clone()),
            ],
        )
        .await
        .map_err(|e| ApiError::bad(format!("签发新 key 失败：{e}")))?;
    ok(json!({
        "id": g.id, "name": name, "token": g.token,
        "keyPrefix": g.prefix, "last4": g.last4,
        "scopes": scopes, "expiresAt": expires_at, "createdAt": now,
        "rotatedFrom": id, "status": "active",
        "note": "旧 key 已立即失效，请更新所有 CLI / MCP 配置",
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_key_format_is_stable() {
        let g = generate();
        assert!(g.token.starts_with(KEY_PREFIX));
        assert_eq!(parse_token(&g.token).map(|(id, _)| id), Some(g.id.clone()));
        assert_eq!(g.token.len(), KEY_PREFIX.len() + 8 + 1 + 40);
        assert_eq!(g.hash.len(), 64);
        assert_eq!(g.hash, hash_token(&g.token));
        assert_ne!(g.token, generate().token);
    }

    #[test]
    fn malformed_tokens_are_rejected() {
        for t in [
            "zbpat_", "zbpat_zzzzzzzz_x", "zbpat_12345678_short",
            "ZBpat_12345678_abcdefghijklmnopqrstuvwxyz0123456789abcd",
            "eyJhbGciOiJIUzI1NiJ9.fake.sig", "",
        ] {
            assert!(parse_token(t).is_none(), "应该拒绝：{t}");
        }
    }

    #[test]
    fn scopes_are_least_privilege() {
        let read = expand_scopes(&["content.read".into()]);
        assert!(perm::perm_matches(&read, "content.articles.view"));
        assert!(!perm::perm_matches(&read, "content.articles.create"));
        assert!(!perm::perm_matches(&read, "nl.settings.update"));

        let all = expand_scopes(&[
            "content.read".into(), "content.write".into(), "media.write".into(),
            "taxonomy.write".into(), "settings.read".into(),
        ]);
        assert!(perm::perm_matches(&all, "content.articles.create"));
        assert!(perm::perm_matches(&all, "nl.categories.create"));
        assert!(!perm::perm_matches(&all, "site.settings.update"));
        assert!(!perm::perm_matches(&all, "team.users.update"));
        assert!(!perm::perm_matches(&all, "*"));
    }

    #[test]
    fn scope_escalation_is_blocked() {
        assert!(validate_scopes(&["unknown.scope".into()], &perm::Role::Owner).is_err());
        assert!(validate_scopes(&[], &perm::Role::Owner).is_err());
        assert!(validate_scopes(&["content.read".into(), "content.read".into()], &perm::Role::Owner).is_err());
        // Editor 无权签 settings.write（nl.settings.update 只有 Owner 有）
        assert!(validate_scopes(&["settings.write".into()], &perm::Role::Editor).is_err());
        // Owner 通配全放行；Editor 可签内容写 scope
        assert!(validate_scopes(&["settings.write".into()], &perm::Role::Owner).is_ok());
        assert!(validate_scopes(&["content.write".into()], &perm::Role::Editor).is_ok());
    }

    #[test]
    fn per_key_rate_limit_caps_burst() {
        let id = format!("ratetest{}", std::process::id());
        for _ in 0..RATE_MAX {
            assert!(rate_allow(&id));
        }
        assert!(!rate_allow(&id), "超过窗口上限后应返回 429");
        assert!(rate_allow("another-key"), "限流按 key_id 隔离，不能连坐其它 key");
    }

    #[test]
    fn expiry_window_is_bounded() {
        assert!(days_or(None).is_ok());
        assert_eq!(days_or(None).unwrap(), DEFAULT_DAYS);
        assert!(days_or(Some(0)).is_err());
        assert!(days_or(Some(366)).is_err());
        assert!(days_or(Some(-1)).is_err());
        assert!(days_or(Some(365)).is_ok());
    }
}
