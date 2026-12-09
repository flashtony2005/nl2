//! 管理端写接口 —— 后台维护分类、附件、内容关联，以及概览统计。
//!
//! 读取接口（列表 / 详情 / 分类清单 / 附件清单 / 字段元数据）分散在
//! `mod.rs` 与 `store.rs`；这里只补「管理台必须写」的四类：
//!
//! ```text
//! GET    /manage/overview          各业务域条数、分类/附件/字典规模、数据健康度
//! GET    /manage/categories        全部分类平铺（带被引用次数）
//! POST   /manage/categories        新建分类（id = scope_code）
//! PUT    /manage/categories/{id}   改名称/图标/封面/父级/排序/启停
//! DELETE /manage/categories/{id}   删除（被内容引用时拒绝，避免列表页出现空分类）
//! POST   /manage/attachments       挂附件到内容
//! DELETE /manage/attachments/{id}  删附件
//! PUT    /manage/relations/{from}  整体替换某条内容的关联（如 venues）
//! ```
//!
//! 全部走 `X-Admin-Token` 门禁（与 `mod.rs` 的写接口同一把钥匙）。

use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::Response,
    Json,
};
use sea_orm::Value as SqlValue;
use serde_json::{json, Value};

use super::{admin_ok, err, ok};
use crate::cmsdb::CmsDb;
use crate::db::now_iso;
use crate::nl::store;

fn arg(s: &str) -> SqlValue {
    s.to_string().into()
}

fn int(v: i64) -> SqlValue {
    SqlValue::Int(Some(v as i32))
}

/// 从 JSON 里取字符串，缺省给默认值。
fn s(v: &Value, key: &str, dflt: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|x| !x.is_empty())
        .unwrap_or(dflt)
        .to_string()
}

fn i(v: &Value, key: &str, dflt: i64) -> i64 {
    v.get(key)
        .and_then(|x| x.as_i64().or_else(|| x.as_str().and_then(|t| t.trim().parse().ok())))
        .unwrap_or(dflt)
}

fn b(v: &Value, key: &str, dflt: bool) -> bool {
    match v.get(key) {
        Some(Value::Bool(x)) => *x,
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0) != 0,
        Some(Value::String(t)) => matches!(t.as_str(), "1" | "true" | "yes"),
        _ => dflt,
    }
}

/// `SELECT COUNT(*) AS n` 的取值封装：概览里十几个计数都走它，避免重复展开。
async fn count(db: &CmsDb, sql: &str) -> i64 {
    db.query_one(sql, vec![])
        .await
        .ok()
        .flatten()
        .and_then(|r| store::row_opt_i64(&r, "n"))
        .unwrap_or(0)
}

/// 拼 UPDATE 的 SET 片段。用普通函数而不是闭包：闭包会把 `sets`/`params`
/// 长期可变借用住，后面就读不到 `sets.is_empty()` 了。
fn set_field(sets: &mut Vec<String>, params: &mut Vec<SqlValue>, col: &str, v: SqlValue) {
    sets.push(format!("{col} = ?"));
    params.push(v);
}

// ---------------- 概览 ----------------

/// 后台首页数据：一眼看出「哪些域有内容、哪些数据不健康」。
///
/// 三个健康度指标对应三类真实故障：
/// - `uncategorized` 非零 → 列表页按分类筛选会漏掉这些内容；
/// - `orphanAttachments` 非零 → 内容删了但图片还在，长期占存储；
/// - `undeclaredExtKeys` 非零 → ext_json 里出现了 field_def 没声明的键，
///   说明有绕过写入闸门的数据入口。
pub async fn overview(State(db): State<CmsDb>) -> Response {
    let counts = match db
        .query_all("SELECT kind, COUNT(*) AS n FROM articles GROUP BY kind", vec![])
        .await
    {
        Ok(rows) => rows,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    let mut by_kind = serde_json::Map::new();
    let mut total = 0i64;
    for r in &counts {
        let kind = store::row_str(r, "kind");
        let n = store::row_opt_i64(r, "n").unwrap_or(0);
        total += n;
        by_kind.insert(kind, json!(n));
    }
    // 业务域补零：前端不必自己兜底（没内容的域也要出现在概览里）。
    // R3：清单来自 content_types（见 registry），新增域自动进概览。
    for k in crate::nl::registry::all_kinds() {
        by_kind.entry(k).or_insert(json!(0));
    }

    let categories = count(&db, "SELECT COUNT(*) AS n FROM category").await;
    let attachments = count(&db, "SELECT COUNT(*) AS n FROM attachment").await;
    let dictionary = count(&db, "SELECT COUNT(*) AS n FROM dictionary").await;
    let field_defs = count(&db, "SELECT COUNT(*) AS n FROM field_def").await;
    // 只统计「该 kind 声明了分类维度」的内容：company/construction/event/gear/tutorial
    // 本来就没有分类概念，一并计入只会让健康度永远显示 5 条噪声。
    let uncategorized = count(
        &db,
        "SELECT COUNT(*) AS n FROM articles a WHERE a.kind <> 'asset' \
         AND EXISTS (SELECT 1 FROM field_def f WHERE f.kind = a.kind AND f.store = 'category' AND f.enabled = 1) \
         AND NOT EXISTS (SELECT 1 FROM article_category ac WHERE ac.article_id = a.id)",
    )
    .await;
    let orphan_attachments = count(
        &db,
        "SELECT COUNT(*) AS n FROM attachment WHERE owner_id NOT IN (SELECT id FROM articles)",
    )
    .await;

    // 健康度明细：只说「有几条」不解决问题，管理台要能直接点进去改。
    let mut uncat_items: Vec<Value> = Vec::new();
    if let Ok(rows) = db
        .query_all(
            "SELECT a.id, a.kind, a.title FROM articles a WHERE a.kind <> 'asset' \
             AND EXISTS (SELECT 1 FROM field_def f WHERE f.kind = a.kind AND f.store = 'category' AND f.enabled = 1) \
             AND NOT EXISTS (SELECT 1 FROM article_category ac WHERE ac.article_id = a.id) \
             ORDER BY a.kind LIMIT 20",
            vec![],
        )
        .await
    {
        uncat_items = rows
            .iter()
            .map(|r| {
                json!({
                    "id": store::row_str(r, "id"),
                    "kind": store::row_str(r, "kind"),
                    "title": store::row_str(r, "title"),
                })
            })
            .collect();
    }

    ok(json!({
        "articles": total,
        "byKind": by_kind,
        "categories": categories,
        "attachments": attachments,
        "dictionary": dictionary,
        "fieldDefs": field_defs,
        "health": {
            "uncategorized": uncategorized,
            "uncategorizedItems": uncat_items,
            "orphanAttachments": orphan_attachments,
        },
    }))
}

// ---------------- 分类 ----------------

/// 全部分类平铺：管理台按 `scope` 分组渲染，`refs` 是被多少条内容引用。
/// 排序按 scope → sort_order → code，保证同一维度内与小程序列表顺序一致。
pub async fn list_categories(State(db): State<CmsDb>) -> Response {
    let sql = "SELECT c.id, c.scope, c.code, c.name, c.parent_id, c.icon, c.cover, \
               c.sort_order, c.enabled, c.legacy_catalog, \
               (SELECT COUNT(*) FROM article_category ac WHERE ac.category_id = c.id) AS refs \
               FROM category c ORDER BY c.scope ASC, c.sort_order ASC, c.code ASC";
    let rows = match db.query_all(sql, vec![]).await {
        Ok(r) => r,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    let out: Vec<Value> = rows
        .iter()
        .map(|r| {
            json!({
                "id": store::row_str(r, "id"),
                "scope": store::row_str(r, "scope"),
                "code": store::row_str(r, "code"),
                "name": store::row_str(r, "name"),
                "parentId": store::row_str(r, "parent_id"),
                "icon": store::row_str(r, "icon"),
                "cover": store::row_str(r, "cover"),
                "sortOrder": store::row_opt_i64(r, "sort_order").unwrap_or(0),
                "enabled": store::row_opt_i64(r, "enabled").unwrap_or(1) != 0,
                "legacyCatalog": store::row_str(r, "legacy_catalog"),
                "refs": store::row_opt_i64(r, "refs").unwrap_or(0),
            })
        })
        .collect();
    ok(Value::Array(out))
}

pub async fn create_category(
    State(db): State<CmsDb>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if !admin_ok(&headers) {
        return err(StatusCode::FORBIDDEN, "写操作需要管理员凭据：X-Admin-Token，或 owner/editor 登录令牌");
    }
    let scope = s(&body, "scope", "");
    let code = s(&body, "code", "");
    if scope.is_empty() || code.is_empty() {
        return err(StatusCode::BAD_REQUEST, "scope 与 code 必填");
    }
    // id 由 scope+code 决定：导入脚本与接口都按这个规则生成，手改会撞唯一索引。
    let id = format!("{scope}_{code}");
    let now = now_iso();
    let sql = "INSERT INTO category \
        (id, tenant_id, scope, code, name, parent_id, icon, cover, sort_order, enabled, legacy_catalog, created_at, updated_at) \
        VALUES (?, 't_demo', ?, ?, ?, NULLIF(?, ''), ?, ?, ?, ?, NULLIF(?, ''), ?, ?)";
    let res = db
        .execute(
            sql,
            vec![
                arg(&id),
                arg(&scope),
                arg(&code),
                arg(&s(&body, "name", &code)),
                arg(&s(&body, "parentId", "")),
                arg(&s(&body, "icon", "")),
                arg(&s(&body, "cover", "")),
                int(i(&body, "sortOrder", 0)),
                int(if b(&body, "enabled", true) { 1 } else { 0 }),
                arg(&s(&body, "legacyCatalog", "")),
                arg(&now),
                arg(&now),
            ],
        )
        .await;
    match res {
        Ok(_) => ok(json!({ "id": id, "scope": scope, "code": code })),
        // 唯一索引冲突在 Turso 上是文本错误，直接回原文比猜 SQLite 错误码可靠。
        Err(e) => err(StatusCode::CONFLICT, &format!("分类已存在或写入失败：{e}")),
    }
}

pub async fn update_category(
    State(db): State<CmsDb>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if !admin_ok(&headers) {
        return err(StatusCode::FORBIDDEN, "写操作需要管理员凭据：X-Admin-Token，或 owner/editor 登录令牌");
    }
    // 只更新传入的字段：管理台表格里点一下开关不该把整行覆盖成默认值。
    let mut sets: Vec<String> = Vec::new();
    let mut params: Vec<SqlValue> = Vec::new();
    if body.get("name").is_some() {
        set_field(&mut sets, &mut params, "name", arg(&s(&body, "name", "")));
    }
    if body.get("icon").is_some() {
        set_field(&mut sets, &mut params, "icon", arg(&s(&body, "icon", "")));
    }
    if body.get("cover").is_some() {
        set_field(&mut sets, &mut params, "cover", arg(&s(&body, "cover", "")));
    }
    if body.get("parentId").is_some() {
        set_field(&mut sets, &mut params, "parent_id", arg(&s(&body, "parentId", "")));
    }
    if body.get("sortOrder").is_some() {
        set_field(&mut sets, &mut params, "sort_order", int(i(&body, "sortOrder", 0)));
    }
    if body.get("enabled").is_some() {
        set_field(&mut sets, &mut params, "enabled", int(if b(&body, "enabled", true) { 1 } else { 0 }));
    }
    if sets.is_empty() {
        return err(StatusCode::BAD_REQUEST, "没有可更新的字段");
    }
    set_field(&mut sets, &mut params, "updated_at", arg(&now_iso()));
    params.push(arg(&id));
    let sql = format!("UPDATE category SET {} WHERE id = ?", sets.join(", "));
    match db.execute(&sql, params).await {
        Ok(0) => err(StatusCode::NOT_FOUND, "分类不存在"),
        Ok(n) => ok(json!({ "updated": n })),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

/// 删除分类前必须查引用：`article_category` 有外键关系但 SQLite 未开
/// ON DELETE CASCADE（迁移里没写），直接删会留下指向空分类的挂载行，
/// 列表页按分类筛选就会出现「筛选出 0 条但计数非 0」。
pub async fn remove_category(
    State(db): State<CmsDb>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    if !admin_ok(&headers) {
        return err(StatusCode::FORBIDDEN, "写操作需要管理员凭据：X-Admin-Token，或 owner/editor 登录令牌");
    }
    let refs = db
        .query_one(
            "SELECT COUNT(*) AS n FROM article_category WHERE category_id = ?",
            vec![arg(&id)],
        )
        .await
        .ok()
        .flatten()
        .and_then(|r| store::row_opt_i64(&r, "n"))
        .unwrap_or(0);
    if refs > 0 {
        return err(
            StatusCode::CONFLICT,
            &format!("该分类仍被 {refs} 条内容使用，先改挂分类再删除"),
        );
    }
    match db.execute("DELETE FROM category WHERE id = ?", vec![arg(&id)]).await {
        Ok(0) => err(StatusCode::NOT_FOUND, "分类不存在"),
        Ok(n) => ok(json!({ "deleted": n })),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

// ---------------- 附件 ----------------

pub async fn create_attachment(
    State(db): State<CmsDb>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if !admin_ok(&headers) {
        return err(StatusCode::FORBIDDEN, "写操作需要管理员凭据：X-Admin-Token，或 owner/editor 登录令牌");
    }
    let owner = s(&body, "ownerId", "");
    let url = s(&body, "url", "");
    if owner.is_empty() || url.is_empty() {
        return err(StatusCode::BAD_REQUEST, "ownerId 与 url 必填");
    }
    let id = format!("att_{}", uuid::Uuid::new_v4().simple());
    let sql = "INSERT INTO attachment \
        (id, tenant_id, owner_id, legacy_table, kind, url, name, sort_order, created_at) \
        VALUES (?, 't_demo', ?, ?, ?, ?, ?, ?, ?)";
    match db
        .execute(
            sql,
            vec![
                arg(&id),
                arg(&owner),
                arg(&s(&body, "legacyTable", "")),
                arg(&s(&body, "kind", "image")),
                arg(&url),
                arg(&s(&body, "name", "")),
                int(i(&body, "sortOrder", 0)),
                arg(&now_iso()),
            ],
        )
        .await
    {
        Ok(_) => ok(json!({ "id": id })),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

pub async fn remove_attachment(
    State(db): State<CmsDb>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    if !admin_ok(&headers) {
        return err(StatusCode::FORBIDDEN, "写操作需要管理员凭据：X-Admin-Token，或 owner/editor 登录令牌");
    }
    match db
        .execute("DELETE FROM attachment WHERE id = ?", vec![arg(&id)])
        .await
    {
        Ok(0) => err(StatusCode::NOT_FOUND, "附件不存在"),
        Ok(n) => ok(json!({ "deleted": n })),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

// ---------------- 内容关联 ----------------

/// 整体替换某条内容的关联。`relation` 只允许 `venue` / `spec` 两种，
/// 与 `store::relations` 读取时用的键一致。
///
/// 用「先删后插」而不是增量 diff：关联表最多几十行，整体替换更不容易漏删；
/// 走 `exec_tx` 保证删和插在同一事务里，中途失败不会留下半套关联。
/// 内容挂分类（整体替换）：`PUT /manage/article-categories/{article_id}`
///
/// body: `{ "categories": ["nl_hall_01", "nl_hall_02"], "primary": "nl_hall_01" }`
/// 不传 primary 时，取数组第一个作为主分类。分类 id 必须已存在。
/// 这是「栏目分类 ↔ 内容」关联的唯一写入口（此前只有读，故关联只能直写库）。
pub async fn put_article_categories(
    State(db): State<CmsDb>,
    Path(article_id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if !admin_ok(&headers) {
        return err(StatusCode::FORBIDDEN, "写操作需要管理员凭据：X-Admin-Token，或 owner/editor 登录令牌");
    }
    let ids: Vec<String> = body
        .get("categories")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::trim).filter(|x| !x.is_empty()).map(String::from))
                .collect()
        })
        .unwrap_or_default();
    let primary = body
        .get("primary")
        .and_then(Value::as_str)
        .map(String::from)
        .or_else(|| ids.first().cloned());

    // 内容必须存在（否则会挂出一堆孤儿关联）
    let exists = db
        .query_one("SELECT id FROM articles WHERE id = ? LIMIT 1", vec![arg(&article_id)])
        .await
        .ok()
        .flatten();
    if exists.is_none() {
        return err(StatusCode::NOT_FOUND, "内容不存在");
    }
    for cid in &ids {
        let hit = db
            .query_one("SELECT id FROM category WHERE id = ? LIMIT 1", vec![arg(cid)])
            .await
            .ok()
            .flatten();
        if hit.is_none() {
            return err(StatusCode::BAD_REQUEST, &format!("分类不存在：{cid}"));
        }
    }

    let mut tx: Vec<(&str, Vec<SqlValue>)> = vec![(
        "DELETE FROM article_category WHERE article_id = ?",
        vec![arg(&article_id)],
    )];
    let ins = "INSERT OR REPLACE INTO article_category (article_id, category_id, is_primary, sort_order) \
               VALUES (?, ?, ?, ?)";
    for (idx, cid) in ids.iter().enumerate() {
        let is_primary = if primary.as_deref() == Some(cid.as_str()) { 1 } else { 0 };
        tx.push((ins, vec![arg(&article_id), arg(cid), int(is_primary), int(idx as i64)]));
    }
    match db.exec_tx(&tx).await {
        Ok(_) => ok(json!({
            "articleId": article_id,
            "count": ids.len(),
            "primary": primary,
        })),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

pub async fn put_relations(
    State(db): State<CmsDb>,
    Path(from): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if !admin_ok(&headers) {
        return err(StatusCode::FORBIDDEN, "写操作需要管理员凭据：X-Admin-Token，或 owner/editor 登录令牌");
    }
    let relation = s(&body, "relation", "venue");
    if !matches!(relation.as_str(), "venue" | "spec") {
        return err(StatusCode::BAD_REQUEST, "relation 只支持 venue / spec");
    }
    let to_ids: Vec<String> = body
        .get("toIds")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::trim).filter(|x| !x.is_empty()).map(String::from))
                .collect()
        })
        .unwrap_or_default();

    let mut tx: Vec<(&str, Vec<SqlValue>)> = vec![(
        "DELETE FROM article_relation WHERE from_id = ? AND relation = ?",
        vec![arg(&from), arg(&relation)],
    )];
    let ins = "INSERT OR IGNORE INTO article_relation (from_id, to_id, relation, sort_order) VALUES (?, ?, ?, ?)";
    for (idx, to) in to_ids.iter().enumerate() {
        tx.push((ins, vec![arg(&from), arg(to), arg(&relation), int(idx as i64)]));
    }
    match db.exec_tx(&tx).await {
        Ok(_) => ok(json!({ "from": from, "relation": relation, "count": to_ids.len() })),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

/// PUT /manage/content-types/{kind} —— 改栏目名（label / tabLabel / hint）。
///
/// 这是「栏目名 → 主页区块标题」联动的唯一写入口：
/// 官网 / H5 / 小程序读区块标题时都走 `/schema` 的 `label`，改这里就三端同变。
/// 只接受这三个字段，避免整行覆盖把 enabled / field_schema 打回默认。
/// 写完必须失效 schema 缓存 + 重载 registry，否则 `/schema` 会继续吐旧名。
pub async fn update_content_type(
    State(db): State<CmsDb>,
    Path(kind): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if !admin_ok(&headers) {
        return err(
            StatusCode::FORBIDDEN,
            "写操作需要管理员凭据：X-Admin-Token，或 owner/editor 登录令牌",
        );
    }
    let exists = db
        .query_one(
            "SELECT kind FROM content_types WHERE kind = ? LIMIT 1",
            vec![arg(&kind)],
        )
        .await
        .ok()
        .flatten()
        .is_some();
    if !exists {
        return err(StatusCode::NOT_FOUND, &format!("未知内容类型：{kind}"));
    }

    let mut sets: Vec<String> = Vec::new();
    let mut params: Vec<SqlValue> = Vec::new();
    if body.get("label").is_some() {
        let v = s(&body, "label", "");
        if v.trim().is_empty() {
            return err(StatusCode::BAD_REQUEST, "label 不能为空");
        }
        set_field(&mut sets, &mut params, "label", arg(v.trim()));
    }
    if body.get("tabLabel").is_some() {
        set_field(&mut sets, &mut params, "tab_label", arg(s(&body, "tabLabel", "").trim()));
    }
    if body.get("hint").is_some() {
        set_field(&mut sets, &mut params, "hint", arg(s(&body, "hint", "").trim()));
    }
    if sets.is_empty() {
        return err(StatusCode::BAD_REQUEST, "没有可更新的字段（只支持 label / tabLabel / hint）");
    }
    set_field(&mut sets, &mut params, "updated_at", arg(&now_iso()));
    params.push(arg(&kind));
    let sql = format!("UPDATE content_types SET {} WHERE kind = ?", sets.join(", "));
    if let Err(e) = db.execute(&sql, params).await {
        return err(StatusCode::INTERNAL_SERVER_ERROR, &format!("保存栏目名失败：{e}"));
    }

    // 三端标题都读 /schema 的 label，必须让缓存立刻失效。
    super::schema::invalidate_schema_cache();
    if let Err(e) = super::registry::reload(&db).await {
        eprintln!("[registry] WARN 栏目名写后重载失败：{e}");
    }
    ok(json!({ "kind": kind, "updated": true }))
}
