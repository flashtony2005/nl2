//! 审计与请求追踪（P2）：每个请求响应携带 X-Request-Id（优先沿用上游传入）；
//! /api/ 下全部写操作（POST/PUT/PATCH/DELETE）落 audit_log 留痕 ——
//! 覆盖登录/注册/下单/确认收款/微信回调等敏感操作，供安全审计与问题回溯。

use axum::{
    extract::{Query, Request, State},
    http::{header, HeaderName, HeaderValue, Method},
    middleware::Next,
    response::Response,
};
use sea_orm::Value as SqlValue;
use serde_json::{json, Value};

use crate::{
    api_keys,
    auth::{self, Auth}, cmsdb::CmsDb, db::now_iso,
    error::{ok_list, ApiError, ApiResult},
    state::AppState,
};

/// R4：领域写入的统一归因上下文。
/// 与请求级中间件的区别：这里记录的是「谁对哪条业务记录做了什么」，
/// 而不是「哪个 HTTP 请求返回了什么状态码」。两层审计共用 audit_log 表，
/// 由 `kind` 字段（写在 method 列前缀）区分。
#[derive(Clone, Debug, Default)]
pub struct WriteCtx {
    pub actor: String,
    pub role: String,
    pub tenant: String,
    /// 入口语义标记：v2 / gateway / ai
    pub source: &'static str,
    /// HTTP 方法或 AI capability 名
    pub action: String,
    /// 请求路径或领域操作名
    pub path: String,
    /// 上游 X-Request-Id（无则留空）
    pub request_id: String,
}

fn sval(s: String) -> SqlValue {
    SqlValue::String(Some(s))
}
fn ival(v: i64) -> SqlValue {
    SqlValue::BigInt(Some(v))
}

/// R4：构造领域写入的审计行（同一条 SQL 直接进入业务事务）。
/// `op_id` 即响应头 `X-Operation-Id`，也是 audit_log.id —— 不新增列、不改表结构。
pub fn operation_sql(
    op_id: &str,
    ctx: &WriteCtx,
    status: i64,
) -> (&'static str, Vec<SqlValue>) {
    let sql = "INSERT INTO audit_log \
        (id, tenant_id, user_id, username, method, path, status, duration_ms, request_id, created_at) \
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)";
    let vals = vec![
        sval(op_id.to_string()),
        sval(ctx.tenant.clone()),
        sval(ctx.actor.clone()),
        sval(if ctx.role.is_empty() {
            ctx.source.to_string()
        } else {
            format!("{} ({})", ctx.actor, ctx.role)
        }),
        sval(format!("DOMAIN.{}", ctx.action)),
        sval(ctx.path.clone()),
        ival(status),
        sval(ctx.request_id.clone()),
        sval(now_iso()),
    ];
    (sql, vals)
}

/// 事务失败时的尽力审计：业务写入已整体回滚，但「有一次失败尝试」仍须留痕。
/// 独立于事务执行，失败只打日志，不影响返回给调用方的错误。
pub async fn record_failure(db: &CmsDb, op_id: &str, ctx: &WriteCtx, err: &str) {
    let (sql, mut vals) = operation_sql(op_id, ctx, 500);
    // audit_log 没有 detail 列：把失败原因附在 username 之外唯一可写的短文本字段
    // path 上会破坏「按路径检索」，因此写入 request_id 的命名空间前缀，保持可查询。
    if vals.len() >= 9 {
        vals[8] = sval(format!("{} | failed: {}", ctx.request_id, err.chars().take(120).collect::<String>()));
    }
    if let Err(e) = db.execute(sql, vals).await {
        eprintln!("[audit] 领域写入失败审计写入失败：{e}");
    }
}

/// AI 决策审计：实库没有 `ai_audit_log` 表（C1），统一落到 audit_log。
pub async fn record_ai_decision(
    db: &CmsDb,
    actor: &str,
    role: &str,
    tenant: &str,
    capability: &str,
    decision: &str,
    target: &str,
    detail: &str,
) {
    let status = match decision {
        "denied" => 403,
        "escalated" => 202,
        _ => 200,
    };
    let sql = "INSERT INTO audit_log \
        (id, tenant_id, user_id, username, method, path, status, duration_ms, request_id, created_at) \
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)";
    let vals = vec![
        sval(uuid::Uuid::new_v4().to_string()),
        sval(tenant.to_string()),
        sval(actor.to_string()),
        sval(format!("{} ({})", actor, role)),
        sval(format!("AI.{decision}")),
        sval(capability.to_string()),
        ival(status),
        sval(format!("{target} | {detail}")),
        sval(now_iso()),
    ];
    if let Err(e) = db.execute(sql, vals).await {
        eprintln!("[audit] AI 决策审计写入失败：{e}");
    }
}

/// 复用上游 request-id（便于网关串联追踪），否则生成 UUID；长度上限 64。
fn request_id(req: &Request) -> String {
    req.headers()
        .get("x-request-id")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s.chars().count() <= 64)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string())
}

/// 中间件：分配 request-id + 写操作审计留痕。
/// 身份仅做「尽力解析」（验签成功才归因，失败即为匿名），不影响请求本身。
pub async fn middleware(State(st): State<AppState>, req: Request, next: Next) -> Response {
    let rid = request_id(&req);
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    // 身份尽力解析：JWT 直接验签；API Key 查库拿 key_id 与归属用户。
    // 无论解析成功与否都不影响请求本身，只影响审计归因。
    let bearer = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|v| v.to_string());
    let (user_id, username, key_id) = match bearer.as_deref() {
        Some(t) if t.starts_with(api_keys::KEY_PREFIX) => api_keys::identity(&st, t).await,
        Some(t) => {
            let (u, n) = auth::verify(t)
                .map(|c| (c.sub, c.username))
                .unwrap_or_default();
            (u, n, String::new())
        }
        None => Default::default(),
    };

    let start = std::time::Instant::now();
    let mut resp = next.run(req).await;
    let duration_ms = start.elapsed().as_millis() as i64;

    if let Ok(hv) = HeaderValue::from_str(&rid) {
        resp.headers_mut().insert(HeaderName::from_static("x-request-id"), hv);
    }

    let is_mutation =
        matches!(method, Method::POST | Method::PUT | Method::PATCH | Method::DELETE);
    if is_mutation && path.starts_with("/api/") {
        let status = resp.status().as_u16() as i64;
        let r = st
            .db
            .execute(
                "INSERT INTO audit_log (id, tenant_id, user_id, username, key_id, method, path, status, duration_ms, request_id, created_at) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                vec![
                    sval(uuid::Uuid::new_v4().to_string()),
                    sval(st.tenant.clone()),
                    sval(user_id),
                    sval(username),
                    sval(key_id),
                    sval(method.to_string()),
                    sval(path),
                    ival(status),
                    ival(duration_ms),
                    sval(rid),
                    sval(now_iso()),
                ],
            )
            .await;
        if let Err(e) = r {
            eprintln!("[audit] 写入失败：{e}");
        }
    }
    resp
}

/// GET /api/admin/audit?page=&pageSize= —— 审计日志查询（team.users.update 权限，通常仅 Owner）
pub async fn list(
    State(st): State<AppState>,
    auth: Auth,
    Query(filters): Query<std::collections::HashMap<String, String>>,
) -> ApiResult {
    // 审计日志属于账号敏感面：API Key 不可查询（即便它绑定 Owner）。
    auth::require_jwt(&auth)?;
    auth::ensure(&auth, "team.users.update")?;
    let mut filters = filters;
    let page = filters
        .remove("page")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(1)
        .max(1) as i64;
    let page_size = filters
        .remove("pageSize")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(50)
        .clamp(1, 200) as i64;

    let total: i64 = st
        .db
        .query_one(
            "SELECT COUNT(*) AS n FROM audit_log WHERE tenant_id = ?",
            vec![sval(st.tenant.clone())],
        )
        .await
        .ok()
        .flatten()
        .and_then(|r| r.try_get::<i64>("", "n").ok())
        .unwrap_or(0);
    let rows = st
        .db
        .query_all(
            "SELECT user_id, username, key_id, method, path, status, duration_ms, request_id, created_at \
             FROM audit_log WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?",
            vec![
                sval(st.tenant.clone()),
                ival(page_size),
                ival((page - 1) * page_size),
            ],
        )
        .await
        .map_err(|e| ApiError::bad(format!("查询失败：{e}")))?;

    let items: Vec<Value> = rows
        .iter()
        .map(|r| {
            Ok(json!({
                "userId": r.try_get::<String>("", "user_id").unwrap_or_default(),
                "username": r.try_get::<String>("", "username").unwrap_or_default(),
                "keyId": r.try_get::<String>("", "key_id").unwrap_or_default(),
                "method": r.try_get::<String>("", "method").unwrap_or_default(),
                "path": r.try_get::<String>("", "path").unwrap_or_default(),
                "status": r.try_get::<i64>("", "status").unwrap_or(0),
                "durationMs": r.try_get::<i64>("", "duration_ms").unwrap_or(0),
                "requestId": r.try_get::<String>("", "request_id").unwrap_or_default(),
                "createdAt": r.try_get::<String>("", "created_at").unwrap_or_default(),
            }))
        })
        .collect::<Result<_, ApiError>>()?;
    ok_list(items, total as usize)
}
