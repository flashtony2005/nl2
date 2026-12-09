//! 通用活动/事项「报名与签到」模块（SQLite / Turso 单主实现）。
//!
//! 领域抽象：
//!   - 什么事（title / activityType / summary）
//!   - 什么时间（startAt / endAt / timeNote）
//!   - 什么地方（location）
//!   - 谁来报名（participantRoles：信众 / 居士 / 义工 / 护法 / 自定义）
//!   - 规则控制（signupDeadline 报名截止、displayUntil 展示截止自动隐藏、
//!     capacity 名额上限、waitlistEnabled / waitlistCapacity / autoPromote 候补与自动递补）
//!   - 嵌入文章（articleId + 正文内 `[[signup:<id>]]` 占位符，过期后自动隐藏）
//!   - 签到核销（按核销码 NLxxxx / 手机号 / 记录 ID 现场核销）
//!   - 撤销支持（cancel 返回 promoted，restore 支持原子回滚状态与递补人员）
//!
//! 路由挂载：
//!   - 管理端（`/zb/api/v2/signups*`）：挂载于 `nl::router`，读需后台登录（viewer_ok），写需管理员（admin_ok）。
//!   - 公开端（`/api/public/signups*` 与 `/api/public/articles/{kind}/{id}/signups`）：
//!     挂载于 `main::build_router`（静态前缀先于 `/api/{table}`），严格过滤 draft 与过期展示项，绝不暴露他人手机号等敏感信息。

use std::collections::{HashMap, HashSet};

use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use chrono::{DateTime, NaiveDate, NaiveDateTime, Utc};
use rand_core::{OsRng, RngCore};
use sea_orm::Value as SqlValue;
use serde_json::{json, Value};

use super::{admin_ok, err, ok, viewer_ok};
use crate::cmsdb::{CmsDb, DbErr, Row};
use crate::db::now_iso;
use crate::nl::store::{article_key, row_i64, row_str};
use crate::state::AppState;

const TENANT: &str = "t_demo";

const VALID_ACTIVITY_TYPES: &[&str] = &[
    "fahui",
    "practice",
    "lecture",
    "pilgrimage",
    "volunteer",
    "other",
];
const VALID_ACTIVITY_STATUSES: &[&str] = &["open", "closed", "draft"];
const VALID_EMBED_POSITIONS: &[&str] = &["bottom", "inline", "both"];
const VALID_REG_STATUSES: &[&str] = &["confirmed", "waitlisted", "checked_in", "cancelled"];

// ── 数据结构 ───────────────────────────────────────────────────────────────

#[derive(Debug, Clone)]
pub struct SignupActivity {
    pub id: String,
    pub title: String,
    pub activity_type: String,
    pub summary: String,
    pub start_at: String,
    pub end_at: String,
    pub time_note: String,
    pub location: String,
    pub participant_roles: Vec<String>,
    pub signup_deadline: String,
    pub display_until: String,
    pub capacity: i64,
    pub waitlist_enabled: bool,
    pub waitlist_capacity: i64,
    pub auto_promote: bool,
    pub article_id: String,
    pub embed_position: String,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone)]
pub struct SignupRegistration {
    pub id: String,
    pub activity_id: String,
    pub name: String,
    pub phone: String,
    pub role_label: String,
    pub attendee_count: i64,
    pub note: String,
    pub status: String,
    pub checkin_code: String,
    pub checked_in_at: String,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActivityStats {
    pub confirmed_count: i64,
    pub waitlisted_count: i64,
    pub checked_in_count: i64,
    pub cancelled_count: i64,
    pub remaining_spots: Option<i64>,
    pub is_full: bool,
    pub is_waitlist_full: bool,
    pub is_visible: bool,
    pub is_expired_display: bool,
    pub is_deadline_passed: bool,
    pub can_register: bool,
}

#[derive(Debug, Clone, Default)]
struct ArticleRef {
    title: String,
    kind: String,
    legacy_id: String,
}

// ── 纯领域逻辑（无 DB 依赖，便于单元测试）───────────────────────────────────

fn arg(s: &str) -> SqlValue {
    SqlValue::String(Some(s.to_string()))
}

fn bigint(v: i64) -> SqlValue {
    SqlValue::BigInt(Some(v))
}

fn created(data: Value) -> Response {
    (StatusCode::CREATED, Json(json!({ "ok": true, "data": data }))).into_response()
}

fn has_auth_header(headers: &HeaderMap) -> bool {
    headers.contains_key(axum::http::header::AUTHORIZATION)
        || headers.contains_key("x-admin-token")
}

async fn check_jwt_user_active(db: &CmsDb, headers: &HeaderMap) -> Result<(), Response> {
    // 若通过 X-Admin-Token 放行则无用户行可查；仅对 Bearer JWT 回查 users 停用/改密状态。
    if let Ok(expected) = std::env::var("NL_ADMIN_TOKEN") {
        if !expected.trim().is_empty()
            && headers
                .get("x-admin-token")
                .and_then(|v| v.to_str().ok())
                .map(|got| got == expected)
                .unwrap_or(false)
        {
            return Ok(());
        }
    }
    let Some(claims) = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .and_then(crate::auth::verify)
    else {
        return Err(err(StatusCode::UNAUTHORIZED, "未登录或登录凭据已过期"));
    };

    let row = match db
        .query_one(
            "SELECT status, COALESCE(token_version, 1) AS token_version FROM users WHERE id = ? LIMIT 1",
            vec![arg(&claims.sub)],
        )
        .await
    {
        Ok(Some(r)) => r,
        Ok(None) => return Err(err(StatusCode::UNAUTHORIZED, "账号不存在或已删除")),
        Err(e) => return Err(err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string())),
    };
    if row_i64(&row, "status") != 1 {
        return Err(err(StatusCode::UNAUTHORIZED, "账号已被停用"));
    }
    if row_i64(&row, "token_version") > claims.tv {
        return Err(err(StatusCode::UNAUTHORIZED, "登录已失效，请重新登录"));
    }
    Ok(())
}

async fn require_viewer(db: &CmsDb, headers: &HeaderMap) -> Result<(), Response> {
    if !viewer_ok(headers) {
        return if has_auth_header(headers) {
            Err(err(
                StatusCode::FORBIDDEN,
                "查看报名后台需要有效后台账号凭据（owner / editor / viewer）",
            ))
        } else {
            Err(err(StatusCode::UNAUTHORIZED, "未登录或登录凭据已过期"))
        };
    }
    check_jwt_user_active(db, headers).await
}

async fn require_admin(db: &CmsDb, headers: &HeaderMap) -> Result<(), Response> {
    if !admin_ok(headers) {
        return if has_auth_header(headers) {
            Err(err(
                StatusCode::FORBIDDEN,
                "写操作需要管理员凭据：X-Admin-Token，或 owner/editor 登录令牌",
            ))
        } else {
            Err(err(StatusCode::UNAUTHORIZED, "未登录或登录凭据已过期"))
        };
    }
    check_jwt_user_active(db, headers).await
}

/// 去除控制字符并限制最大字符数（保留换行仅在 multiline=true 时）。
pub fn sanitize_text(raw: &str, max_chars: usize, multiline: bool) -> String {
    raw.chars()
        .filter(|c| !c.is_control() || (multiline && (*c == '\n' || *c == '\r')))
        .take(max_chars)
        .collect::<String>()
        .trim()
        .to_string()
}

fn parse_roles_json(raw: &str) -> Vec<String> {
    if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(raw) {
        let roles: Vec<String> = arr
            .into_iter()
            .filter_map(|v| v.as_str().map(|s| sanitize_text(s, 40, false)))
            .filter(|s| !s.is_empty())
            .collect();
        if !roles.is_empty() {
            return roles;
        }
    }
    vec!["信众".into(), "居士".into(), "义工".into()]
}

fn parse_roles_from_body(body: &Value) -> Option<Vec<String>> {
    let arr = body.get("participantRoles")?.as_array()?;
    let mut roles: Vec<String> = Vec::new();
    for item in arr.iter().take(20) {
        if let Some(s) = item.as_str() {
            let clean = sanitize_text(s, 40, false);
            if !clean.is_empty() && !roles.contains(&clean) {
                roles.push(clean);
            }
        }
    }
    if roles.is_empty() {
        None
    } else {
        Some(roles)
    }
}

fn normalize_enum<'a>(raw: &str, allowed: &'a [&'a str], fallback: &'a str) -> String {
    let t = raw.trim();
    if allowed.contains(&t) {
        t.to_string()
    } else {
        fallback.to_string()
    }
}

fn json_str(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(|s| s.to_string())
}

fn json_i64(v: &Value, key: &str) -> Option<i64> {
    v.get(key).and_then(|x| {
        x.as_i64()
            .or_else(|| x.as_f64().map(|f| f as i64))
            .or_else(|| x.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
    })
}

fn json_bool(v: &Value, key: &str) -> Option<bool> {
    match v.get(key) {
        Some(Value::Bool(b)) => Some(*b),
        Some(Value::Number(n)) => Some(n.as_i64().unwrap_or(0) != 0),
        Some(Value::String(s)) => match s.trim().to_ascii_lowercase().as_str() {
            "1" | "true" | "yes" => Some(true),
            "0" | "false" | "no" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

/// 解析常见 ISO8601 / RFC3339 / SQLite 日期时间为毫秒时间戳。
pub fn parse_timestamp_ms(raw: &str) -> Option<i64> {
    let t = raw.trim();
    if t.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(t) {
        return Some(dt.timestamp_millis());
    }
    for fmt in [
        "%Y-%m-%dT%H:%M:%S%.f",
        "%Y-%m-%d %H:%M:%S%.f",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%dT%H:%M",
        "%Y-%m-%d %H:%M",
    ] {
        if let Ok(ndt) = NaiveDateTime::parse_from_str(t, fmt) {
            return Some(ndt.and_utc().timestamp_millis());
        }
    }
    if let Ok(d) = NaiveDate::parse_from_str(t, "%Y-%m-%d") {
        if let Some(ndt) = d.and_hms_opt(23, 59, 59) {
            return Some(ndt.and_utc().timestamp_millis());
        }
    }
    None
}

pub fn is_expired_display(activity: &SignupActivity, now_ms: i64) -> bool {
    parse_timestamp_ms(&activity.display_until)
        .map(|until| now_ms > until)
        .unwrap_or(false)
}

pub fn is_deadline_passed(activity: &SignupActivity, now_ms: i64) -> bool {
    parse_timestamp_ms(&activity.signup_deadline)
        .map(|dl| now_ms > dl)
        .unwrap_or(false)
}

pub fn is_publicly_visible(activity: &SignupActivity, now_ms: i64) -> bool {
    if activity.status == "draft" {
        return false;
    }
    if is_expired_display(activity, now_ms) {
        return false;
    }
    true
}

pub fn compute_stats(
    activity: &SignupActivity,
    regs: &[SignupRegistration],
    now_ms: i64,
) -> ActivityStats {
    let mut confirmed_count = 0i64;
    let mut waitlisted_count = 0i64;
    let mut checked_in_count = 0i64;
    let mut cancelled_count = 0i64;

    for r in regs {
        if r.activity_id != activity.id {
            continue;
        }
        let n = r.attendee_count.max(1);
        match r.status.as_str() {
            "confirmed" => confirmed_count += n,
            "checked_in" => {
                confirmed_count += n;
                checked_in_count += n;
            }
            "waitlisted" => waitlisted_count += n,
            "cancelled" => cancelled_count += 1,
            _ => {}
        }
    }

    let has_cap = activity.capacity > 0;
    let remaining_spots = if has_cap {
        Some((activity.capacity - confirmed_count).max(0))
    } else {
        None
    };
    let is_full = has_cap && confirmed_count >= activity.capacity;
    let is_waitlist_full = !activity.waitlist_enabled
        || (activity.waitlist_capacity > 0 && waitlisted_count >= activity.waitlist_capacity);

    let expired_display = is_expired_display(activity, now_ms);
    let deadline_passed = is_deadline_passed(activity, now_ms);
    let visible = is_publicly_visible(activity, now_ms);
    let can_register =
        visible && activity.status == "open" && !deadline_passed && (!is_full || !is_waitlist_full);

    ActivityStats {
        confirmed_count,
        waitlisted_count,
        checked_in_count,
        cancelled_count,
        remaining_spots,
        is_full,
        is_waitlist_full,
        is_visible: visible,
        is_expired_display: expired_display,
        is_deadline_passed: deadline_passed,
        can_register,
    }
}

/// 从文章正文里提取所有 `[[signup:<id>]]` 占位符 ID（去重保序，零 regex 依赖）。
pub fn extract_embed_ids(content: &str) -> Vec<String> {
    const PREFIX: &str = "[[signup:";
    let mut out = Vec::new();
    let mut rest = content;
    while let Some(start) = rest.find(PREFIX) {
        let after = &rest[start + PREFIX.len()..];
        let Some(end) = after.find("]]") else {
            break;
        };
        let candidate = &after[..end];
        let valid = !candidate.is_empty()
            && candidate.len() <= 64
            && candidate
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
        if valid && !out.iter().any(|x| x == candidate) {
            out.push(candidate.to_string());
        }
        rest = &after[end + 2..];
    }
    out
}

/// 取消一条正选/已签到记录后，在候补队列中按创建时间先后挑选第一位名额能容纳的候补者。
pub fn pick_auto_promote_candidate<'a>(
    activity: &SignupActivity,
    all_regs: &'a [SignupRegistration],
    cancelling_reg_id: &str,
) -> Option<&'a SignupRegistration> {
    if !activity.auto_promote {
        return None;
    }
    let confirmed_after_cancel: i64 = all_regs
        .iter()
        .filter(|r| {
            r.activity_id == activity.id
                && r.id != cancelling_reg_id
                && matches!(r.status.as_str(), "confirmed" | "checked_in")
        })
        .map(|r| r.attendee_count.max(1))
        .sum();

    let mut waitlisted: Vec<&SignupRegistration> = all_regs
        .iter()
        .filter(|r| r.activity_id == activity.id && r.status == "waitlisted")
        .collect();
    waitlisted.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));

    waitlisted.into_iter().find(|c| {
        activity.capacity == 0 || confirmed_after_cancel + c.attendee_count.max(1) <= activity.capacity
    })
}

fn generate_checkin_code() -> String {
    let n = 1000 + (OsRng.next_u32() % 9000);
    format!("NL{n:04}")
}

fn new_id(prefix: &str) -> String {
    let raw = uuid::Uuid::new_v4().simple().to_string();
    format!("{prefix}_{}", &raw[..12])
}

fn status_sort_rank(status: &str) -> u8 {
    match status {
        "confirmed" => 0,
        "checked_in" => 1,
        "waitlisted" => 2,
        "cancelled" => 3,
        _ => 4,
    }
}

// ── 行映射与 JSON 序列化 ────────────────────────────────────────────────────

fn row_to_activity(r: &Row) -> SignupActivity {
    SignupActivity {
        id: row_str(r, "id"),
        title: row_str(r, "title"),
        activity_type: normalize_enum(&row_str(r, "activity_type"), VALID_ACTIVITY_TYPES, "fahui"),
        summary: row_str(r, "summary"),
        start_at: row_str(r, "start_at"),
        end_at: row_str(r, "end_at"),
        time_note: row_str(r, "time_note"),
        location: row_str(r, "location"),
        participant_roles: parse_roles_json(&row_str(r, "participant_roles_json")),
        signup_deadline: row_str(r, "signup_deadline"),
        display_until: row_str(r, "display_until"),
        capacity: row_i64(r, "capacity").max(0),
        waitlist_enabled: row_i64(r, "waitlist_enabled") != 0,
        waitlist_capacity: row_i64(r, "waitlist_capacity").max(0),
        auto_promote: row_i64(r, "auto_promote") != 0,
        article_id: row_str(r, "article_id"),
        embed_position: normalize_enum(&row_str(r, "embed_position"), VALID_EMBED_POSITIONS, "both"),
        status: normalize_enum(&row_str(r, "status"), VALID_ACTIVITY_STATUSES, "open"),
        created_at: row_str(r, "created_at"),
        updated_at: row_str(r, "updated_at"),
    }
}

fn row_to_registration(r: &Row) -> SignupRegistration {
    SignupRegistration {
        id: row_str(r, "id"),
        activity_id: row_str(r, "activity_id"),
        name: row_str(r, "name"),
        phone: row_str(r, "phone"),
        role_label: row_str(r, "role_label"),
        attendee_count: row_i64(r, "attendee_count").max(1),
        note: row_str(r, "note"),
        status: normalize_enum(&row_str(r, "status"), VALID_REG_STATUSES, "confirmed"),
        checkin_code: row_str(r, "checkin_code"),
        checked_in_at: row_str(r, "checked_in_at"),
        created_at: row_str(r, "created_at"),
    }
}

impl SignupRegistration {
    fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "activityId": self.activity_id,
            "name": self.name,
            "phone": self.phone,
            "roleLabel": self.role_label,
            "attendeeCount": self.attendee_count,
            "note": self.note,
            "status": self.status,
            "checkinCode": self.checkin_code,
            "checkedInAt": self.checked_in_at,
            "createdAt": self.created_at,
        })
    }
}

impl ActivityStats {
    fn to_json(&self) -> Value {
        json!({
            "confirmedCount": self.confirmed_count,
            "waitlistedCount": self.waitlisted_count,
            "checkedInCount": self.checked_in_count,
            "cancelledCount": self.cancelled_count,
            "remainingSpots": self.remaining_spots,
            "isFull": self.is_full,
            "isWaitlistFull": self.is_waitlist_full,
            "isVisible": self.is_visible,
            "isExpiredDisplay": self.is_expired_display,
            "isDeadlinePassed": self.is_deadline_passed,
            "canRegister": self.can_register,
        })
    }
}

fn decorate_activity_json(
    act: &SignupActivity,
    stats: &ActivityStats,
    article: Option<&ArticleRef>,
) -> Value {
    json!({
        "id": act.id,
        "title": act.title,
        "activityType": act.activity_type,
        "summary": act.summary,
        "startAt": act.start_at,
        "endAt": act.end_at,
        "timeNote": act.time_note,
        "location": act.location,
        "participantRoles": act.participant_roles,
        "signupDeadline": act.signup_deadline,
        "displayUntil": act.display_until,
        "capacity": act.capacity,
        "waitlistEnabled": act.waitlist_enabled,
        "waitlistCapacity": act.waitlist_capacity,
        "autoPromote": act.auto_promote,
        "articleId": act.article_id,
        "articleTitle": article.map(|a| a.title.as_str()).unwrap_or(""),
        "articleKind": article.map(|a| a.kind.as_str()).unwrap_or(""),
        "articleLegacyId": article.map(|a| a.legacy_id.as_str()).unwrap_or(""),
        "embedPosition": act.embed_position,
        "embedToken": format!("[[signup:{}]]", act.id),
        "status": act.status,
        "createdAt": act.created_at,
        "updatedAt": act.updated_at,
        "stats": stats.to_json(),
    })
}

// ── 数据库查询辅助 ──────────────────────────────────────────────────────────

const ACTIVITY_COLS: &str = "id, title, activity_type, summary, start_at, end_at, time_note, \
    location, participant_roles_json, signup_deadline, display_until, capacity, \
    waitlist_enabled, waitlist_capacity, auto_promote, article_id, embed_position, \
    status, created_at, updated_at";

const REG_COLS: &str = "id, activity_id, name, phone, role_label, attendee_count, note, \
    status, checkin_code, checked_in_at, created_at";

async fn fetch_all_activities(db: &CmsDb) -> Result<Vec<SignupActivity>, DbErr> {
    let sql = format!(
        "SELECT {ACTIVITY_COLS} FROM signup_activities WHERE tenant_id = ? \
         ORDER BY created_at DESC, id DESC"
    );
    let rows = db.query_all(&sql, vec![arg(TENANT)]).await?;
    Ok(rows.iter().map(row_to_activity).collect())
}

async fn fetch_activity(db: &CmsDb, id: &str) -> Result<Option<SignupActivity>, DbErr> {
    let sql = format!(
        "SELECT {ACTIVITY_COLS} FROM signup_activities WHERE tenant_id = ? AND id = ? LIMIT 1"
    );
    let row = db.query_one(&sql, vec![arg(TENANT), arg(id)]).await?;
    Ok(row.as_ref().map(row_to_activity))
}

async fn fetch_regs_for_activity(
    db: &CmsDb,
    activity_id: &str,
) -> Result<Vec<SignupRegistration>, DbErr> {
    let sql = format!(
        "SELECT {REG_COLS} FROM signup_registrations WHERE tenant_id = ? AND activity_id = ? \
         ORDER BY created_at ASC, id ASC"
    );
    let rows = db
        .query_all(&sql, vec![arg(TENANT), arg(activity_id)])
        .await?;
    Ok(rows.iter().map(row_to_registration).collect())
}

async fn fetch_regs_for_activities(
    db: &CmsDb,
    activity_ids: &[String],
) -> Result<Vec<SignupRegistration>, DbErr> {
    if activity_ids.is_empty() {
        return Ok(Vec::new());
    }
    let placeholders = vec!["?"; activity_ids.len()].join(", ");
    let sql = format!(
        "SELECT {REG_COLS} FROM signup_registrations \
         WHERE tenant_id = ? AND activity_id IN ({placeholders})"
    );
    let mut params = Vec::with_capacity(activity_ids.len() + 1);
    params.push(arg(TENANT));
    for id in activity_ids {
        params.push(arg(id));
    }
    let rows = db.query_all(&sql, params).await?;
    Ok(rows.iter().map(row_to_registration).collect())
}

async fn fetch_reg_by_id(db: &CmsDb, reg_id: &str) -> Result<Option<SignupRegistration>, DbErr> {
    let sql = format!(
        "SELECT {REG_COLS} FROM signup_registrations WHERE tenant_id = ? AND id = ? LIMIT 1"
    );
    let row = db.query_one(&sql, vec![arg(TENANT), arg(reg_id)]).await?;
    Ok(row.as_ref().map(row_to_registration))
}

async fn fetch_article_refs(
    db: &CmsDb,
    activities: &[SignupActivity],
) -> HashMap<String, ArticleRef> {
    let mut ids: Vec<String> = Vec::new();
    for a in activities {
        if !a.article_id.is_empty() && !ids.contains(&a.article_id) {
            ids.push(a.article_id.clone());
        }
    }
    if ids.is_empty() {
        return HashMap::new();
    }
    let placeholders = vec!["?"; ids.len()].join(", ");
    let sql = format!(
        "SELECT id, title, kind, legacy_id FROM articles WHERE id IN ({placeholders})"
    );
    let params: Vec<SqlValue> = ids.iter().map(|i| arg(i)).collect();
    let mut map = HashMap::new();
    if let Ok(rows) = db.query_all(&sql, params).await {
        for r in &rows {
            let id = row_str(r, "id");
            map.insert(
                id,
                ArticleRef {
                    title: row_str(r, "title"),
                    kind: row_str(r, "kind"),
                    legacy_id: row_str(r, "legacy_id"),
                },
            );
        }
    }
    map
}

async fn decorate_activities(db: &CmsDb, activities: &[SignupActivity]) -> Result<Vec<Value>, DbErr> {
    if activities.is_empty() {
        return Ok(Vec::new());
    }
    let ids: Vec<String> = activities.iter().map(|a| a.id.clone()).collect();
    let regs = fetch_regs_for_activities(db, &ids).await?;
    let article_refs = fetch_article_refs(db, activities).await;
    let now_ms = Utc::now().timestamp_millis();

    Ok(activities
        .iter()
        .map(|act| {
            let stats = compute_stats(act, &regs, now_ms);
            let aref = article_refs.get(&act.article_id);
            decorate_activity_json(act, &stats, aref)
        })
        .collect())
}

async fn decorate_single(db: &CmsDb, act: &SignupActivity) -> Result<Value, DbErr> {
    let regs = fetch_regs_for_activity(db, &act.id).await?;
    let article_refs = fetch_article_refs(db, std::slice::from_ref(act)).await;
    let now_ms = Utc::now().timestamp_millis();
    let stats = compute_stats(act, &regs, now_ms);
    Ok(decorate_activity_json(
        act,
        &stats,
        article_refs.get(&act.article_id),
    ))
}

async fn do_checkin(
    db: &CmsDb,
    activity_id: &str,
    raw_key: &str,
) -> Result<SignupRegistration, (StatusCode, String)> {
    let trimmed = sanitize_text(raw_key, 80, false);
    if trimmed.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "请输入核销码、手机号或记录 ID".into()));
    }
    let upper = trimmed.to_ascii_uppercase();
    let sql = format!(
        "SELECT {REG_COLS} FROM signup_registrations \
         WHERE tenant_id = ? AND activity_id = ? \
           AND (id = ? OR UPPER(checkin_code) = ? OR phone = ?) \
         ORDER BY CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END ASC, created_at ASC \
         LIMIT 1"
    );
    let row = db
        .query_one(
            &sql,
            vec![
                arg(TENANT),
                arg(activity_id),
                arg(&trimmed),
                arg(&upper),
                arg(&trimmed),
            ],
        )
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let Some(mut reg) = row.as_ref().map(row_to_registration) else {
        return Err((StatusCode::BAD_REQUEST, "未找到匹配的报名记录或核销码".into()));
    };
    if reg.status == "cancelled" {
        return Err((StatusCode::BAD_REQUEST, "该报名已取消，无法签到".into()));
    }
    if reg.status == "waitlisted" {
        return Err((
            StatusCode::BAD_REQUEST,
            "该人员尚在候补名单，请先转正再签到".into(),
        ));
    }
    if reg.status == "checked_in" {
        return Ok(reg);
    }

    let now = now_iso();
    db.execute(
        "UPDATE signup_registrations \
         SET status = 'checked_in', checked_in_at = ?, updated_at = ? \
         WHERE tenant_id = ? AND id = ? AND status = 'confirmed'",
        vec![arg(&now), arg(&now), arg(TENANT), arg(&reg.id)],
    )
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    reg.status = "checked_in".into();
    reg.checked_in_at = now;
    Ok(reg)
}

// ── 公开接口（挂在 main.rs，使用 AppState）─────────────────────────────────

/// GET /api/public/signups —— 公开列表（严格过滤草稿和已过展示期的事项）
pub async fn public_list(State(st): State<AppState>) -> Response {
    let activities = match fetch_all_activities(&st.db).await {
        Ok(list) => list,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    let now_ms = Utc::now().timestamp_millis();
    let visible: Vec<SignupActivity> = activities
        .into_iter()
        .filter(|a| is_publicly_visible(a, now_ms))
        .collect();
    match decorate_activities(&st.db, &visible).await {
        Ok(out) => ok(Value::Array(out)),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

/// GET /api/public/signups/{id} —— 公开详情（草稿或超展示截止时间返回 404）
pub async fn public_one(State(st): State<AppState>, Path(id): Path<String>) -> Response {
    let act = match fetch_activity(&st.db, &id).await {
        Ok(Some(a)) => a,
        Ok(None) => return err(StatusCode::NOT_FOUND, "该报名事项已过期或未开放"),
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    let now_ms = Utc::now().timestamp_millis();
    if !is_publicly_visible(&act, now_ms) {
        return err(StatusCode::NOT_FOUND, "该报名事项已过期或未开放");
    }
    match decorate_single(&st.db, &act).await {
        Ok(v) => ok(v),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

/// GET /api/public/articles/{kind}/{id}/signups —— 查询某篇文章关联/内嵌且未过期的报名卡片
pub async fn public_article_signups(
    State(st): State<AppState>,
    Path((kind, id)): Path<(String, String)>,
) -> Response {
    let full_id = article_key(&kind, &id);
    let art_row = match st
        .db
        .query_one(
            "SELECT id, content FROM articles \
             WHERE kind = ? AND (id = ? OR legacy_id = ? OR id = ?) LIMIT 1",
            vec![arg(&kind), arg(&id), arg(&id), arg(&full_id)],
        )
        .await
    {
        Ok(Some(r)) => r,
        Ok(None) => return ok(Value::Array(vec![])),
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };

    let art_id = row_str(&art_row, "id");
    let content = row_str(&art_row, "content");
    let token_ids: HashSet<String> = extract_embed_ids(&content).into_iter().collect();

    let all = match fetch_all_activities(&st.db).await {
        Ok(v) => v,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    let now_ms = Utc::now().timestamp_millis();
    let matched: Vec<SignupActivity> = all
        .into_iter()
        .filter(|a| {
            (a.article_id == art_id || token_ids.contains(&a.id)) && is_publicly_visible(a, now_ms)
        })
        .collect();

    match decorate_activities(&st.db, &matched).await {
        Ok(out) => ok(Value::Array(out)),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

/// POST /api/public/signups/{id}/register —— C 端在线报名（支持正选与自动候补）
pub async fn public_register(
    State(st): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    let act = match fetch_activity(&st.db, &id).await {
        Ok(Some(a)) => a,
        Ok(None) => return err(StatusCode::BAD_REQUEST, "报名事项不存在"),
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    let now_ms = Utc::now().timestamp_millis();
    if !is_publicly_visible(&act, now_ms) {
        return err(StatusCode::BAD_REQUEST, "该事项已超过展示期限或未开放");
    }
    if act.status != "open" {
        return err(StatusCode::BAD_REQUEST, "该事项已停止报名");
    }
    if is_deadline_passed(&act, now_ms) {
        return err(StatusCode::BAD_REQUEST, "已超过报名截止时间");
    }

    let name = sanitize_text(&json_str(&body, "name").unwrap_or_default(), 80, false);
    let phone = sanitize_text(&json_str(&body, "phone").unwrap_or_default(), 32, false);
    if name.is_empty() {
        return err(StatusCode::BAD_REQUEST, "请填写姓名或法名");
    }
    if phone.is_empty() {
        return err(StatusCode::BAD_REQUEST, "请填写联系电话");
    }

    let regs = match fetch_regs_for_activity(&st.db, &act.id).await {
        Ok(r) => r,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    if let Some(dup) = regs
        .iter()
        .find(|r| r.phone == phone && r.status != "cancelled")
    {
        return err(
            StatusCode::BAD_REQUEST,
            &format!("手机号 {} 已报名过本事项（核销码 {}）", phone, dup.checkin_code),
        );
    }

    let count = json_i64(&body, "attendeeCount").unwrap_or(1).clamp(1, 20);
    let stats = compute_stats(&act, &regs, now_ms);

    let next_status = if act.capacity > 0 && stats.confirmed_count + count > act.capacity {
        if !act.waitlist_enabled {
            return err(StatusCode::BAD_REQUEST, "名额已满，当前未开放候补名单");
        }
        if act.waitlist_capacity > 0 && stats.waitlisted_count + count > act.waitlist_capacity {
            return err(StatusCode::BAD_REQUEST, "正选及候补名额均已满");
        }
        "waitlisted"
    } else {
        "confirmed"
    };

    let role_raw = sanitize_text(&json_str(&body, "roleLabel").unwrap_or_default(), 40, false);
    let role_label = if !role_raw.is_empty() {
        role_raw
    } else {
        act.participant_roles
            .first()
            .cloned()
            .unwrap_or_else(|| "信众".into())
    };
    let note = sanitize_text(&json_str(&body, "note").unwrap_or_default(), 500, true);

    let now = now_iso();
    let reg_id = new_id("reg");
    let checkin_code = generate_checkin_code();

    let ins = st
        .db
        .execute(
            "INSERT INTO signup_registrations \
             (id, tenant_id, activity_id, name, phone, role_label, attendee_count, note, \
              status, checkin_code, checked_in_at, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)",
            vec![
                arg(&reg_id),
                arg(TENANT),
                arg(&act.id),
                arg(&name),
                arg(&phone),
                arg(&role_label),
                bigint(count),
                arg(&note),
                arg(next_status),
                arg(&checkin_code),
                arg(&now),
                arg(&now),
            ],
        )
        .await;

    if let Err(e) = ins {
        let msg = e.to_string();
        if msg.contains("UNIQUE") || msg.contains("constraint") {
            return err(StatusCode::BAD_REQUEST, "该手机号已报名过本事项，请勿重复提交");
        }
        return err(StatusCode::INTERNAL_SERVER_ERROR, &msg);
    }

    let reg = SignupRegistration {
        id: reg_id.clone(),
        activity_id: act.id.clone(),
        name,
        phone,
        role_label,
        attendee_count: count,
        note,
        status: next_status.to_string(),
        checkin_code,
        checked_in_at: String::new(),
        created_at: now,
    };

    let waitlist_rank: Option<usize> = if next_status == "waitlisted" {
        let updated_regs = fetch_regs_for_activity(&st.db, &act.id)
            .await
            .unwrap_or_default();
        let queue: Vec<&SignupRegistration> = updated_regs
            .iter()
            .filter(|r| r.status == "waitlisted")
            .collect();
        queue
            .iter()
            .position(|r| r.id == reg_id)
            .map(|idx| idx + 1)
    } else {
        None
    };

    created(json!({
        "registration": reg.to_json(),
        "waitlistRank": waitlist_rank,
    }))
}

/// POST /api/public/signups/{id}/checkin —— 公开端自助签到核销
pub async fn public_checkin(
    State(st): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    let key = json_str(&body, "code")
        .or_else(|| json_str(&body, "id"))
        .unwrap_or_default();
    if key.trim().is_empty() {
        return err(StatusCode::BAD_REQUEST, "请输入核销码或报名手机号");
    }
    match do_checkin(&st.db, &id, &key).await {
        Ok(reg) => ok(reg.to_json()),
        Err((code, msg)) => err(code, &msg),
    }
}

// ── 管理端接口（挂在 nl/mod.rs，使用 CmsDb）────────────────────────────────

/// GET /zb/api/v2/signups —— 后台列表（含草稿与过期项）
pub async fn admin_list(State(db): State<CmsDb>, headers: HeaderMap) -> Response {
    if let Err(r) = require_viewer(&db, &headers).await {
        return r;
    }
    let activities = match fetch_all_activities(&db).await {
        Ok(list) => list,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    match decorate_activities(&db, &activities).await {
        Ok(out) => ok(Value::Array(out)),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

/// POST /zb/api/v2/signups —— 新建报名事项
pub async fn admin_create(
    State(db): State<CmsDb>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if let Err(r) = require_admin(&db, &headers).await {
        return r;
    }
    let title = sanitize_text(&json_str(&body, "title").unwrap_or_default(), 160, false);
    if title.is_empty() {
        return err(StatusCode::BAD_REQUEST, "请填写报名事项名称（什么事）");
    }

    let now = now_iso();
    let roles = parse_roles_from_body(&body)
        .unwrap_or_else(|| vec!["信众".into(), "居士".into(), "义工".into()]);
    let roles_json = serde_json::to_string(&roles).unwrap_or_else(|_| "[\"信众\",\"居士\",\"义工\"]".into());
    let location = {
        let raw = sanitize_text(&json_str(&body, "location").unwrap_or_default(), 160, false);
        if raw.is_empty() { "南岭禅寺".into() } else { raw }
    };

    let act = SignupActivity {
        id: new_id("act"),
        title,
        activity_type: normalize_enum(
            &json_str(&body, "activityType").unwrap_or_default(),
            VALID_ACTIVITY_TYPES,
            "fahui",
        ),
        summary: sanitize_text(&json_str(&body, "summary").unwrap_or_default(), 2000, true),
        start_at: sanitize_text(&json_str(&body, "startAt").unwrap_or_default(), 64, false),
        end_at: sanitize_text(&json_str(&body, "endAt").unwrap_or_default(), 64, false),
        time_note: sanitize_text(&json_str(&body, "timeNote").unwrap_or_default(), 160, false),
        location,
        participant_roles: roles,
        signup_deadline: sanitize_text(&json_str(&body, "signupDeadline").unwrap_or_default(), 64, false),
        display_until: sanitize_text(&json_str(&body, "displayUntil").unwrap_or_default(), 64, false),
        capacity: json_i64(&body, "capacity").unwrap_or(0).max(0),
        waitlist_enabled: json_bool(&body, "waitlistEnabled").unwrap_or(true),
        waitlist_capacity: json_i64(&body, "waitlistCapacity").unwrap_or(0).max(0),
        auto_promote: json_bool(&body, "autoPromote").unwrap_or(true),
        article_id: sanitize_text(&json_str(&body, "articleId").unwrap_or_default(), 120, false),
        embed_position: normalize_enum(
            &json_str(&body, "embedPosition").unwrap_or_default(),
            VALID_EMBED_POSITIONS,
            "both",
        ),
        status: normalize_enum(
            &json_str(&body, "status").unwrap_or_default(),
            VALID_ACTIVITY_STATUSES,
            "open",
        ),
        created_at: now.clone(),
        updated_at: now,
    };

    let res = db
        .execute(
            "INSERT INTO signup_activities \
             (id, tenant_id, title, activity_type, summary, start_at, end_at, time_note, \
              location, participant_roles_json, signup_deadline, display_until, capacity, \
              waitlist_enabled, waitlist_capacity, auto_promote, article_id, embed_position, \
              status, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            vec![
                arg(&act.id),
                arg(TENANT),
                arg(&act.title),
                arg(&act.activity_type),
                arg(&act.summary),
                arg(&act.start_at),
                arg(&act.end_at),
                arg(&act.time_note),
                arg(&act.location),
                arg(&roles_json),
                arg(&act.signup_deadline),
                arg(&act.display_until),
                bigint(act.capacity),
                bigint(if act.waitlist_enabled { 1 } else { 0 }),
                bigint(act.waitlist_capacity),
                bigint(if act.auto_promote { 1 } else { 0 }),
                arg(&act.article_id),
                arg(&act.embed_position),
                arg(&act.status),
                arg(&act.created_at),
                arg(&act.updated_at),
            ],
        )
        .await;

    if let Err(e) = res {
        return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string());
    }
    match decorate_single(&db, &act).await {
        Ok(v) => created(v),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

/// PUT /zb/api/v2/signups/{id} —— 局部/全量更新报名事项
pub async fn admin_update(
    State(db): State<CmsDb>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if let Err(r) = require_admin(&db, &headers).await {
        return r;
    }
    let mut act = match fetch_activity(&db, &id).await {
        Ok(Some(a)) => a,
        Ok(None) => return err(StatusCode::NOT_FOUND, "报名事项不存在"),
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };

    if let Some(t) = json_str(&body, "title") {
        let clean = sanitize_text(&t, 160, false);
        if !clean.is_empty() {
            act.title = clean;
        }
    }
    if let Some(at) = json_str(&body, "activityType") {
        if VALID_ACTIVITY_TYPES.contains(&at.trim()) {
            act.activity_type = at.trim().to_string();
        }
    }
    if let Some(v) = json_str(&body, "summary") {
        act.summary = sanitize_text(&v, 2000, true);
    }
    if let Some(v) = json_str(&body, "startAt") {
        act.start_at = sanitize_text(&v, 64, false);
    }
    if let Some(v) = json_str(&body, "endAt") {
        act.end_at = sanitize_text(&v, 64, false);
    }
    if let Some(v) = json_str(&body, "timeNote") {
        act.time_note = sanitize_text(&v, 160, false);
    }
    if let Some(v) = json_str(&body, "location") {
        act.location = sanitize_text(&v, 160, false);
    }
    if let Some(roles) = parse_roles_from_body(&body) {
        act.participant_roles = roles;
    }
    if let Some(v) = json_str(&body, "signupDeadline") {
        act.signup_deadline = sanitize_text(&v, 64, false);
    }
    if let Some(v) = json_str(&body, "displayUntil") {
        act.display_until = sanitize_text(&v, 64, false);
    }
    if let Some(n) = json_i64(&body, "capacity") {
        act.capacity = n.max(0);
    }
    if let Some(v) = json_bool(&body, "waitlistEnabled") {
        act.waitlist_enabled = v;
    }
    if let Some(n) = json_i64(&body, "waitlistCapacity") {
        act.waitlist_capacity = n.max(0);
    }
    if let Some(v) = json_bool(&body, "autoPromote") {
        act.auto_promote = v;
    }
    if let Some(v) = json_str(&body, "articleId") {
        act.article_id = sanitize_text(&v, 120, false);
    }
    if let Some(ep) = json_str(&body, "embedPosition") {
        if VALID_EMBED_POSITIONS.contains(&ep.trim()) {
            act.embed_position = ep.trim().to_string();
        }
    }
    if let Some(st) = json_str(&body, "status") {
        if VALID_ACTIVITY_STATUSES.contains(&st.trim()) {
            act.status = st.trim().to_string();
        }
    }
    act.updated_at = now_iso();

    let roles_json =
        serde_json::to_string(&act.participant_roles).unwrap_or_else(|_| "[\"信众\",\"居士\",\"义工\"]".into());

    let res = db
        .execute(
            "UPDATE signup_activities SET \
               title = ?, activity_type = ?, summary = ?, start_at = ?, end_at = ?, \
               time_note = ?, location = ?, participant_roles_json = ?, signup_deadline = ?, \
               display_until = ?, capacity = ?, waitlist_enabled = ?, waitlist_capacity = ?, \
               auto_promote = ?, article_id = ?, embed_position = ?, status = ?, updated_at = ? \
             WHERE tenant_id = ? AND id = ?",
            vec![
                arg(&act.title),
                arg(&act.activity_type),
                arg(&act.summary),
                arg(&act.start_at),
                arg(&act.end_at),
                arg(&act.time_note),
                arg(&act.location),
                arg(&roles_json),
                arg(&act.signup_deadline),
                arg(&act.display_until),
                bigint(act.capacity),
                bigint(if act.waitlist_enabled { 1 } else { 0 }),
                bigint(act.waitlist_capacity),
                bigint(if act.auto_promote { 1 } else { 0 }),
                arg(&act.article_id),
                arg(&act.embed_position),
                arg(&act.status),
                arg(&act.updated_at),
                arg(TENANT),
                arg(&act.id),
            ],
        )
        .await;

    if let Err(e) = res {
        return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string());
    }
    match decorate_single(&db, &act).await {
        Ok(v) => ok(v),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

/// DELETE /zb/api/v2/signups/{id} —— 原子删除事项及其名下报名记录
pub async fn admin_delete(
    State(db): State<CmsDb>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    if let Err(r) = require_admin(&db, &headers).await {
        return r;
    }
    let tx: Vec<(&str, Vec<SqlValue>)> = vec![
        (
            "DELETE FROM signup_registrations WHERE tenant_id = ? AND activity_id = ?",
            vec![arg(TENANT), arg(&id)],
        ),
        (
            "DELETE FROM signup_activities WHERE tenant_id = ? AND id = ?",
            vec![arg(TENANT), arg(&id)],
        ),
    ];
    match db.exec_tx(&tx).await {
        Ok(affected) => {
            let deleted = affected.get(1).copied().unwrap_or(0);
            if deleted == 0 {
                ok(json!({ "deleted": 0 }))
            } else {
                ok(json!({ "deleted": deleted, "id": id }))
            }
        }
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

/// GET /zb/api/v2/signups/{id}/registrations —— 获取某事项的报名名单（含核销码与状态排序）
pub async fn admin_registrations(
    State(db): State<CmsDb>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    if let Err(r) = require_viewer(&db, &headers).await {
        return r;
    }
    let act = match fetch_activity(&db, &id).await {
        Ok(Some(a)) => a,
        Ok(None) => return err(StatusCode::NOT_FOUND, "报名事项不存在"),
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    let mut regs = match fetch_regs_for_activity(&db, &act.id).await {
        Ok(list) => list,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    regs.sort_by(|a, b| {
        status_sort_rank(&a.status)
            .cmp(&status_sort_rank(&b.status))
            .then_with(|| a.created_at.cmp(&b.created_at))
            .then_with(|| a.id.cmp(&b.id))
    });
    let article_refs = fetch_article_refs(&db, std::slice::from_ref(&act)).await;
    let stats = compute_stats(&act, &regs, Utc::now().timestamp_millis());
    let act_json = decorate_activity_json(&act, &stats, article_refs.get(&act.article_id));
    let list_json: Vec<Value> = regs.iter().map(SignupRegistration::to_json).collect();
    ok(json!({
        "activity": act_json,
        "registrations": list_json,
    }))
}

/// POST /zb/api/v2/signups/{id}/checkin —— 后台现场签到核销
pub async fn admin_checkin(
    State(db): State<CmsDb>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if let Err(r) = require_admin(&db, &headers).await {
        return r;
    }
    let key = json_str(&body, "id")
        .or_else(|| json_str(&body, "code"))
        .unwrap_or_default();
    match do_checkin(&db, &id, &key).await {
        Ok(reg) => ok(reg.to_json()),
        Err((code, msg)) => err(code, &msg),
    }
}

/// POST /zb/api/v2/signups/registrations/{reg_id}/promote —— 手动将候补转正
pub async fn admin_promote(
    State(db): State<CmsDb>,
    Path(reg_id): Path<String>,
    headers: HeaderMap,
) -> Response {
    if let Err(r) = require_admin(&db, &headers).await {
        return r;
    }
    let Some(mut reg) = (match fetch_reg_by_id(&db, &reg_id).await {
        Ok(r) => r,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }) else {
        return err(StatusCode::BAD_REQUEST, "报名记录不存在");
    };
    if reg.status != "waitlisted" {
        return err(StatusCode::BAD_REQUEST, "仅候补名单记录可转正");
    }
    let now = now_iso();
    if let Err(e) = db
        .execute(
            "UPDATE signup_registrations SET status = 'confirmed', updated_at = ? \
             WHERE tenant_id = ? AND id = ? AND status = 'waitlisted'",
            vec![arg(&now), arg(TENANT), arg(&reg.id)],
        )
        .await
    {
        return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string());
    }
    reg.status = "confirmed".into();
    ok(reg.to_json())
}

/// POST /zb/api/v2/signups/registrations/{reg_id}/cancel —— 取消报名（正选取消时按配置原子自动递补候补者）
pub async fn admin_cancel(
    State(db): State<CmsDb>,
    Path(reg_id): Path<String>,
    headers: HeaderMap,
) -> Response {
    if let Err(r) = require_admin(&db, &headers).await {
        return r;
    }
    let Some(mut reg) = (match fetch_reg_by_id(&db, &reg_id).await {
        Ok(r) => r,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }) else {
        return err(StatusCode::BAD_REQUEST, "报名记录不存在");
    };

    let was_confirmed = matches!(reg.status.as_str(), "confirmed" | "checked_in");
    let mut promoted: Option<SignupRegistration> = None;

    if was_confirmed {
        if let Ok(Some(act)) = fetch_activity(&db, &reg.activity_id).await {
            if act.auto_promote {
                if let Ok(all_regs) = fetch_regs_for_activity(&db, &act.id).await {
                    if let Some(cand) = pick_auto_promote_candidate(&act, &all_regs, &reg.id) {
                        promoted = Some(cand.clone());
                    }
                }
            }
        }
    }

    let now = now_iso();
    let mut tx: Vec<(&str, Vec<SqlValue>)> = vec![(
        "UPDATE signup_registrations SET status = 'cancelled', updated_at = ? \
         WHERE tenant_id = ? AND id = ?",
        vec![arg(&now), arg(TENANT), arg(&reg.id)],
    )];
    if let Some(ref p) = promoted {
        tx.push((
            "UPDATE signup_registrations SET status = 'confirmed', updated_at = ? \
             WHERE tenant_id = ? AND id = ? AND status = 'waitlisted'",
            vec![arg(&now), arg(TENANT), arg(&p.id)],
        ));
    }

    if let Err(e) = db.exec_tx(&tx).await {
        return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string());
    }

    reg.status = "cancelled".into();
    if let Some(ref mut p) = promoted {
        p.status = "confirmed".into();
    }

    ok(json!({
        "registration": reg.to_json(),
        "promoted": promoted.as_ref().map(SignupRegistration::to_json),
    }))
}

/// POST /zb/api/v2/signups/registrations/{reg_id}/restore —— 撤销取消（支持原子回退状态及被自动递补者）
pub async fn admin_restore(
    State(db): State<CmsDb>,
    Path(reg_id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if let Err(r) = require_admin(&db, &headers).await {
        return r;
    }
    let Some(mut reg) = (match fetch_reg_by_id(&db, &reg_id).await {
        Ok(r) => r,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }) else {
        return err(StatusCode::BAD_REQUEST, "报名记录不存在");
    };

    let prev = normalize_enum(
        &json_str(&body, "previousStatus").unwrap_or_else(|| "confirmed".into()),
        VALID_REG_STATUSES,
        "confirmed",
    );
    let demote_id = json_str(&body, "demoteRegistrationId")
        .map(|s| sanitize_text(&s, 80, false))
        .filter(|s| !s.is_empty());

    let now = now_iso();
    let mut tx: Vec<(&str, Vec<SqlValue>)> = vec![(
        "UPDATE signup_registrations SET status = ?, updated_at = ? \
         WHERE tenant_id = ? AND id = ?",
        vec![arg(&prev), arg(&now), arg(TENANT), arg(&reg.id)],
    )];
    if let Some(ref did) = demote_id {
        // 限定同一 activity_id，防止跨事项误降级。
        tx.push((
            "UPDATE signup_registrations SET status = 'waitlisted', updated_at = ? \
             WHERE tenant_id = ? AND activity_id = ? AND id = ? AND status = 'confirmed'",
            vec![arg(&now), arg(TENANT), arg(&reg.activity_id), arg(did)],
        ));
    }

    if let Err(e) = db.exec_tx(&tx).await {
        let msg = e.to_string();
        if msg.contains("UNIQUE") || msg.contains("constraint") {
            return err(
                StatusCode::BAD_REQUEST,
                "该手机号已有新的有效报名记录，无法恢复此记录",
            );
        }
        return err(StatusCode::INTERNAL_SERVER_ERROR, &msg);
    }

    reg.status = prev;
    ok(reg.to_json())
}

/// POST /zb/api/v2/signups/{id}/embed-article —— 将报名事项绑定至文章，并可选追加 `[[signup:id]]` 占位符
pub async fn admin_embed_article(
    State(db): State<CmsDb>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if let Err(r) = require_admin(&db, &headers).await {
        return r;
    }
    let mut act = match fetch_activity(&db, &id).await {
        Ok(Some(a)) => a,
        Ok(None) => return err(StatusCode::NOT_FOUND, "报名事项不存在"),
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };

    let article_id = sanitize_text(&json_str(&body, "articleId").unwrap_or_default(), 120, false);
    if article_id.is_empty() {
        return err(StatusCode::BAD_REQUEST, "请指定目标文章 ID");
    }
    let append_token = json_bool(&body, "appendToken").unwrap_or(false);

    let art_row = match db
        .query_one(
            "SELECT id, content FROM articles WHERE id = ? LIMIT 1",
            vec![arg(&article_id)],
        )
        .await
    {
        Ok(Some(r)) => r,
        Ok(None) => return err(StatusCode::NOT_FOUND, "目标文章不存在"),
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };

    let real_art_id = row_str(&art_row, "id");
    let content = row_str(&art_row, "content");
    let token = format!("[[signup:{}]]", act.id);
    let now = now_iso();

    let mut tx: Vec<(&str, Vec<SqlValue>)> = vec![(
        "UPDATE signup_activities SET article_id = ?, updated_at = ? \
         WHERE tenant_id = ? AND id = ?",
        vec![arg(&real_art_id), arg(&now), arg(TENANT), arg(&act.id)],
    )];
    if append_token && !content.contains(&token) {
        let next_content = format!("{}\n\n{}\n", content.trim_end(), token);
        tx.push((
            "UPDATE articles SET content = ?, updated_at = ? WHERE id = ?",
            vec![arg(&next_content), arg(&now), arg(&real_art_id)],
        ));
    }

    if let Err(e) = db.exec_tx(&tx).await {
        return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string());
    }

    act.article_id = real_art_id.clone();
    act.updated_at = now;
    match decorate_single(&db, &act).await {
        Ok(v) => ok(json!({
            "activity": v,
            "articleId": real_art_id,
            "token": token,
        })),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

// ── 单元测试 ───────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use sea_orm::{ConnectOptions, ConnectionTrait, Database};

    fn sample_activity(capacity: i64, display_until: &str, status: &str) -> SignupActivity {
        SignupActivity {
            id: "act_test".into(),
            title: "浴佛节法会".into(),
            activity_type: "fahui".into(),
            summary: String::new(),
            start_at: String::new(),
            end_at: String::new(),
            time_note: String::new(),
            location: "大雄宝殿".into(),
            participant_roles: vec!["信众".into(), "义工".into()],
            signup_deadline: String::new(),
            display_until: display_until.into(),
            capacity,
            waitlist_enabled: true,
            waitlist_capacity: 10,
            auto_promote: true,
            article_id: String::new(),
            embed_position: "both".into(),
            status: status.into(),
            created_at: "2026-12-01T00:00:00Z".into(),
            updated_at: "2026-12-01T00:00:00Z".into(),
        }
    }

    fn sample_reg(id: &str, status: &str, count: i64, created_at: &str) -> SignupRegistration {
        SignupRegistration {
            id: id.into(),
            activity_id: "act_test".into(),
            name: id.into(),
            phone: format!("1380000{id}"),
            role_label: "信众".into(),
            attendee_count: count,
            note: String::new(),
            status: status.into(),
            checkin_code: "NL1234".into(),
            checked_in_at: String::new(),
            created_at: created_at.into(),
        }
    }

    #[test]
    fn extract_embed_ids_dedups_and_validates() {
        let content = "正文 [[signup:act_1]] 中段 [[signup:act_2-a]] 重复 [[signup:act_1]] 非法 [[signup:bad space]]";
        assert_eq!(extract_embed_ids(content), vec!["act_1", "act_2-a"]);
    }

    #[test]
    fn visibility_hides_draft_and_expired_display() {
        let now_ms = parse_timestamp_ms("2026-12-09T12:00:00Z").unwrap();
        let active = sample_activity(10, "2026-12-10T00:00:00Z", "open");
        let expired = sample_activity(10, "2026-12-08T23:59:59Z", "open");
        let draft = sample_activity(10, "2026-12-10T00:00:00Z", "draft");

        assert!(is_publicly_visible(&active, now_ms));
        assert!(!is_publicly_visible(&expired, now_ms));
        assert!(is_expired_display(&expired, now_ms));
        assert!(!is_publicly_visible(&draft, now_ms));
    }

    #[test]
    fn stats_and_auto_promote_pick_first_fitting_waitlist() {
        let act = sample_activity(2, "2099-01-01T00:00:00Z", "open");
        let regs = vec![
            sample_reg("r1", "checked_in", 1, "2026-12-01T01:00:00Z"),
            sample_reg("r2", "confirmed", 1, "2026-12-01T02:00:00Z"),
            sample_reg("w_big", "waitlisted", 2, "2026-12-01T03:00:00Z"),
            sample_reg("w_fit", "waitlisted", 1, "2026-12-01T04:00:00Z"),
        ];
        let now_ms = parse_timestamp_ms("2026-12-09T12:00:00Z").unwrap();
        let st = compute_stats(&act, &regs, now_ms);
        assert_eq!(st.confirmed_count, 2);
        assert_eq!(st.checked_in_count, 1);
        assert_eq!(st.waitlisted_count, 3);
        assert_eq!(st.remaining_spots, Some(0));
        assert!(st.is_full);
        assert!(!st.is_waitlist_full);
        assert!(st.can_register);

        // 取消 r2（空出 1 位）→ 跳过 2 人组 w_big，递补 1 人组 w_fit
        let cand = pick_auto_promote_candidate(&act, &regs, "r2");
        assert_eq!(cand.map(|r| r.id.as_str()), Some("w_fit"));
    }

    #[tokio::test]
    async fn sqlite_migration_and_checkin_flow() {
        let mut opt = ConnectOptions::new("sqlite::memory:");
        opt.max_connections(1);
        let conn = Database::connect(opt).await.expect("memory sqlite");
        for ddl in [
            "CREATE TABLE IF NOT EXISTS signup_activities (
                id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 't_demo',
                title TEXT NOT NULL, activity_type TEXT NOT NULL DEFAULT 'fahui',
                summary TEXT NOT NULL DEFAULT '', start_at TEXT NOT NULL DEFAULT '',
                end_at TEXT NOT NULL DEFAULT '', time_note TEXT NOT NULL DEFAULT '',
                location TEXT NOT NULL DEFAULT '南岭禅寺',
                participant_roles_json TEXT NOT NULL DEFAULT '[\"信众\"]',
                signup_deadline TEXT NOT NULL DEFAULT '', display_until TEXT NOT NULL DEFAULT '',
                capacity INTEGER NOT NULL DEFAULT 0, waitlist_enabled INTEGER NOT NULL DEFAULT 1,
                waitlist_capacity INTEGER NOT NULL DEFAULT 0, auto_promote INTEGER NOT NULL DEFAULT 1,
                article_id TEXT NOT NULL DEFAULT '', embed_position TEXT NOT NULL DEFAULT 'both',
                status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
            "CREATE TABLE IF NOT EXISTS signup_registrations (
                id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 't_demo',
                activity_id TEXT NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL,
                role_label TEXT NOT NULL DEFAULT '信众', attendee_count INTEGER NOT NULL DEFAULT 1,
                note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'confirmed',
                checkin_code TEXT NOT NULL, checked_in_at TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_signup_regs_active_phone
                ON signup_registrations(tenant_id, activity_id, phone) WHERE status <> 'cancelled'",
        ] {
            conn.execute_unprepared(ddl).await.expect("ddl");
        }

        let db = CmsDb::local(conn);
        let now = now_iso();
        db.execute(
            "INSERT INTO signup_activities (id, tenant_id, title, capacity, created_at, updated_at) \
             VALUES ('act_1', 't_demo', '春季佛七', 1, ?, ?)",
            vec![arg(&now), arg(&now)],
        )
        .await
        .expect("insert activity");
        db.execute(
            "INSERT INTO signup_registrations \
             (id, tenant_id, activity_id, name, phone, role_label, attendee_count, note, status, checkin_code, checked_in_at, created_at, updated_at) \
             VALUES ('reg_1', 't_demo', 'act_1', '林居士', '13800138000', '居士', 1, '', 'confirmed', 'NL8899', '', ?, ?)",
            vec![arg(&now), arg(&now)],
        )
        .await
        .expect("insert reg");

        let checked = do_checkin(&db, "act_1", "nl8899").await.expect("checkin ok");
        assert_eq!(checked.status, "checked_in");
        assert!(!checked.checked_in_at.is_empty());

        // 幂等重复签到仍返回成功
        let again = do_checkin(&db, "act_1", "13800138000").await.expect("idempotent checkin");
        assert_eq!(again.id, "reg_1");
        assert_eq!(again.status, "checked_in");
    }
}
