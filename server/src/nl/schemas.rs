//! 描述注册中心（JSON 描述管理）—— `/zb/api/v2/schemas` 系列。
//!
//! 数据真源：
//!   - `content_type_versions` 不可变快照（form / view / ui 三套 JSON）
//!   - `content_types` 的 current_version / draft_version 指针
//!   - `ui_components` 组件白名单（声明式 JSON 只能引用这里登记的类型）
//!
//! 生命周期：draft 可改 → publish 冻结为只读 → 老版本保留供历史内容读取。
//! 发布前跑 4 道门禁，任一不过就拒绝发布（宁可不发，不发半套协议）。

use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::Response,
    Json,
};
use sea_orm::Value as SqlValue;
use serde_json::{json, Map, Value};

use super::{admin_ok, err, ok};
use crate::cmsdb::CmsDb;
use crate::db::now_iso;

const TENANT: &str = "t_demo";

/// 归一化数据模型的根命名空间。`$bind` 路径的第一段必须落在这些里面。
const BIND_ROOTS: &[&str] = &[
    "id", "kind", "title", "summary", "content", "cover", "price", "priceYuan",
    "featured", "address", "lat", "lng", "validCoord", "startAt", "endAt",
    "contact", "tags", "categories", "media", "relations", "ext",
];

fn arg(s: &str) -> SqlValue {
    SqlValue::String(Some(s.to_string()))
}

fn s(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or("").to_string()
}

/// 把 JSON 列解析成对象；空串/坏数据回退到默认值。
fn parse_json(raw: &str, default: Value) -> Value {
    if raw.trim().is_empty() {
        return default;
    }
    serde_json::from_str(raw).unwrap_or(default)
}

/// 版本号比较：`1.2.10` > `1.2.9`（按数字段比，不能按字符串比）。
fn ver_key(v: &str) -> (u32, u32, u32) {
    let mut it = v.split('.').map(|x| x.trim().parse::<u32>().unwrap_or(0));
    (it.next().unwrap_or(0), it.next().unwrap_or(0), it.next().unwrap_or(0))
}

fn max_version(a: &str, b: &str) -> String {
    if ver_key(a) >= ver_key(b) { a.to_string() } else { b.to_string() }
}

// ── GET /schemas ─────────────────────────────────────────────────────────
pub async fn list(State(db): State<CmsDb>) -> Response {
    let sql = "SELECT ct.kind, ct.label, ct.current_version, ct.current_version_id, \
                      ct.draft_version_id, \
                      (SELECT COUNT(*) FROM articles a WHERE a.kind = ct.kind) AS total, \
                      (SELECT COUNT(*) FROM articles a WHERE a.kind = ct.kind \
                         AND a.schema_version < ct.current_version) AS pending \
               FROM content_types ct \
               WHERE ct.tenant_id = ? AND ct.enabled = 1 \
               ORDER BY ct.sort_order, ct.kind";
    let rows = match db.query_all(sql, vec![arg(TENANT)]).await {
        Ok(r) => r,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    let mut out = Vec::new();
    for r in &rows {
        let draft_id = r.try_get::<String>("", "draft_version_id").unwrap_or_default();
        out.push(json!({
            "kind": r.try_get::<String>("", "kind").unwrap_or_default(),
            "label": r.try_get::<String>("", "label").unwrap_or_default(),
            "currentVersion": r.try_get::<i64>("", "current_version").unwrap_or(1),
            "currentVersionId": r.try_get::<String>("", "current_version_id").unwrap_or_default(),
            "draftVersionId": draft_id,
            "hasDraft": !draft_id.is_empty(),
            "contentCount": r.try_get::<i64>("", "total").unwrap_or(0),
            "pendingUpgrade": r.try_get::<i64>("", "pending").unwrap_or(0),
        }));
    }
    // 首页布局存在版本表里但不在 content_types（它不是业务域），单独补一行
    let home = super::home_layout::summary(&db).await;
    out.insert(0, home);
    ok(json!({ "items": out, "total": out.len() }))
}

// ── GET /schemas/{kind}/versions ─────────────────────────────────────────
pub async fn versions(
    State(db): State<CmsDb>,
    Path(kind): Path<String>,
) -> Response {
    let sql = "SELECT id, version, status, is_breaking, min_client_version, changelog, \
                      created_by, published_by, published_at, created_at, updated_at \
               FROM content_type_versions WHERE tenant_id = ? AND kind = ? \
               ORDER BY version DESC";
    let rows = match db.query_all(sql, vec![arg(TENANT), arg(&kind)]).await {
        Ok(r) => r,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    let items: Vec<Value> = rows
        .iter()
        .map(|r| {
            json!({
                "id": r.try_get::<String>("", "id").unwrap_or_default(),
                "version": r.try_get::<i64>("", "version").unwrap_or(0),
                "status": r.try_get::<String>("", "status").unwrap_or_default(),
                "isBreaking": r.try_get::<i64>("", "is_breaking").unwrap_or(0) != 0,
                "minClientVersion": r.try_get::<String>("", "min_client_version").unwrap_or_default(),
                "changelog": r.try_get::<String>("", "changelog").unwrap_or_default(),
                "createdBy": r.try_get::<String>("", "created_by").unwrap_or_default(),
                "publishedBy": r.try_get::<String>("", "published_by").unwrap_or_default(),
                "publishedAt": r.try_get::<String>("", "published_at").unwrap_or_default(),
                "createdAt": r.try_get::<String>("", "created_at").unwrap_or_default(),
                "updatedAt": r.try_get::<String>("", "updated_at").unwrap_or_default(),
            })
        })
        .collect();
    ok(json!({ "kind": kind, "items": items }))
}

// ── GET /schemas/version/{id} ────────────────────────────────────────────
pub async fn version_detail(
    State(db): State<CmsDb>,
    Path(id): Path<String>,
) -> Response {
    let row = match db
        .query_one(
            "SELECT * FROM content_type_versions WHERE id = ? LIMIT 1",
            vec![arg(&id)],
        )
        .await
    {
        Ok(Some(r)) => r,
        Ok(None) => return err(StatusCode::NOT_FOUND, "版本不存在"),
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    let g = |k: &str| row.try_get::<String>("", k).unwrap_or_default();
    ok(json!({
        "id": g("id"),
        "kind": g("kind"),
        "version": row.try_get::<i64>("", "version").unwrap_or(0),
        "status": g("status"),
        "isBreaking": row.try_get::<i64>("", "is_breaking").unwrap_or(0) != 0,
        "formSchema": parse_json(&g("form_schema_json"), json!({})),
        "viewSchema": parse_json(&g("view_schema_json"), json!({})),
        "uiSchema": parse_json(&g("ui_schema_json"), json!({})),
        "listColumns": parse_json(&g("list_columns_json"), json!([])),
        "defaultExt": parse_json(&g("default_ext_json"), json!({})),
        "minClientVersion": g("min_client_version"),
        "changelog": g("changelog"),
        "publishedBy": g("published_by"),
        "publishedAt": g("published_at"),
    }))
}

// ── POST /schemas/{kind}/draft ───────────────────────────────────────────
pub async fn create_draft(
    State(db): State<CmsDb>,
    headers: HeaderMap,
    Path(kind): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    if !admin_ok(&headers) {
        return err(StatusCode::FORBIDDEN, "描述管理需要管理员凭据");
    }
    // home_layout 是当前指针由版本表推导的虚拟域，没有 content_types 行。
    // 通用草稿/发布链改的是 content_types 指针，对首页不生效 ——
    // 让用户看到「发布成功」但首页没变，比直接拒绝糟糕得多。
    if kind == super::home_layout::KIND {
        return err(
            StatusCode::BAD_REQUEST,
            "首页布局请在「设置 → 官网模板」编辑；本页只提供版本历史与回滚",
        );
    }
    let who = s(&body, "by");
    let who = if who.is_empty() { "admin".to_string() } else { who };

    // 已有草稿直接返回（幂等），避免重复点「编辑草稿」堆出多条
    let existing = db
        .query_one(
            "SELECT id, version FROM content_type_versions \
             WHERE tenant_id = ? AND kind = ? AND status = 'draft' \
             ORDER BY version DESC LIMIT 1",
            vec![arg(TENANT), arg(&kind)],
        )
        .await
        .ok()
        .flatten();
    if let Some(r) = existing {
        return ok(json!({
            "id": r.try_get::<String>("", "id").unwrap_or_default(),
            "version": r.try_get::<i64>("", "version").unwrap_or(0),
            "created": false,
        }));
    }

    // 以当前已发布版本为底稿
    let base = db
        .query_one(
            "SELECT * FROM content_type_versions \
             WHERE tenant_id = ? AND kind = ? AND status = 'published' \
             ORDER BY version DESC LIMIT 1",
            vec![arg(TENANT), arg(&kind)],
        )
        .await
        .ok()
        .flatten();
    let g = |k: &str, d: &str| {
        base.as_ref()
            .and_then(|r| r.try_get::<String>("", k).ok())
            .filter(|x| !x.is_empty())
            .unwrap_or_else(|| d.to_string())
    };
    let (form, view, ui, list, defext) = if base.is_some() {
        (
            g("form_schema_json", "{}"),
            g("view_schema_json", "{}"),
            g("ui_schema_json", "{}"),
            g("list_columns_json", "[]"),
            g("default_ext_json", "{}"),
        )
    } else {
        ("{}".into(), "{}".into(), "{}".into(), "[]".into(), "{}".into())
    };

    let next: i64 = db
        .query_one(
            "SELECT COALESCE(MAX(version), 0) + 1 AS v FROM content_type_versions \
             WHERE tenant_id = ? AND kind = ?",
            vec![arg(TENANT), arg(&kind)],
        )
        .await
        .ok()
        .flatten()
        .and_then(|r| r.try_get::<i64>("", "v").ok())
        .unwrap_or(1);
    let id = format!("ctv_{TENANT}_{kind}_v{next}");
    let now = now_iso();
    let sql = "INSERT INTO content_type_versions \
        (id, tenant_id, kind, version, status, is_breaking, form_schema_json, view_schema_json, \
         ui_schema_json, list_columns_json, default_ext_json, min_client_version, changelog, \
         created_by, published_by, published_at, created_at, updated_at) \
        VALUES (?,?,?,?,'draft',0,?,?,?,?,?,'1.0.0','',?, '', '', ?, ?)";
    if let Err(e) = db
        .execute(
            sql,
            vec![
                arg(&id), arg(TENANT), arg(&kind),
                SqlValue::BigInt(Some(next)),
                arg(&form), arg(&view), arg(&ui), arg(&list), arg(&defext),
                arg(&who), arg(&now), arg(&now),
            ],
        )
        .await
    {
        // 并发下两个请求可能同时算出同一个 version，主键冲突。
        // 再查一次：如果别人已经建好了，直接返回那条，仍然幂等。
        if let Ok(Some(r)) = db
            .query_one(
                "SELECT id, version FROM content_type_versions \
                 WHERE tenant_id = ? AND kind = ? AND status = 'draft' LIMIT 1",
                vec![arg(TENANT), arg(&kind)],
            )
            .await
        {
            return ok(json!({
                "id": r.try_get::<String>("", "id").unwrap_or_default(),
                "version": r.try_get::<i64>("", "version").unwrap_or(0),
                "created": false,
            }));
        }
        return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string());
    }
    let _ = db
        .execute(
            "UPDATE content_types SET draft_version_id = ? WHERE tenant_id = ? AND kind = ?",
            vec![arg(&id), arg(TENANT), arg(&kind)],
        )
        .await;
    ok(json!({ "id": id, "version": next, "created": true }))
}

// ── PUT /schemas/{kind}/draft ────────────────────────────────────────────
pub async fn save_draft(
    State(db): State<CmsDb>,
    headers: HeaderMap,
    Path(kind): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    if !admin_ok(&headers) {
        return err(StatusCode::FORBIDDEN, "描述管理需要管理员凭据");
    }
    let draft = match db
        .query_one(
            "SELECT id FROM content_type_versions \
             WHERE tenant_id = ? AND kind = ? AND status = 'draft' LIMIT 1",
            vec![arg(TENANT), arg(&kind)],
        )
        .await
    {
        Ok(Some(r)) => r.try_get::<String>("", "id").unwrap_or_default(),
        Ok(None) => return err(StatusCode::NOT_FOUND, "没有草稿，请先创建"),
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };

    // 只更新传入的字段，未传的保持原值
    let pairs = [
        ("formSchema", "form_schema_json"),
        ("viewSchema", "view_schema_json"),
        ("uiSchema", "ui_schema_json"),
        ("listColumns", "list_columns_json"),
        ("defaultExt", "default_ext_json"),
    ];
    let mut sets: Vec<String> = Vec::new();
    let mut args: Vec<SqlValue> = Vec::new();
    for (js_key, col) in pairs {
        if let Some(v) = body.get(js_key) {
            let text = if let Some(t) = v.as_str() {
                t.to_string()
            } else {
                serde_json::to_string(v).unwrap_or_else(|_| "{}".into())
            };
            // 先校验是合法 JSON，避免把坏数据存进快照
            if serde_json::from_str::<Value>(&text).is_err() {
                return err(StatusCode::BAD_REQUEST, &format!("{js_key} 不是合法 JSON"));
            }
            sets.push(format!("{col} = ?"));
            args.push(arg(&text));
        }
    }
    if let Some(c) = body.get("changelog").and_then(Value::as_str) {
        sets.push("changelog = ?".into());
        args.push(arg(c));
    }
    if let Some(b) = body.get("isBreaking").and_then(Value::as_bool) {
        sets.push("is_breaking = ?".into());
        args.push(SqlValue::BigInt(Some(if b { 1 } else { 0 })));
    }
    if sets.is_empty() {
        return err(StatusCode::BAD_REQUEST, "没有可保存的字段");
    }
    sets.push("updated_at = ?".into());
    args.push(arg(&now_iso()));
    args.push(arg(&draft));

    let sql = format!(
        "UPDATE content_type_versions SET {} WHERE id = ?",
        sets.join(", ")
    );
    match db.execute(&sql, args).await {
        Ok(_) => ok(json!({ "saved": true, "id": draft })),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

// ── POST /schemas/{kind}/publish ─────────────────────────────────────────
/// 递归收集 `$bind` 路径（支持 props / visibleIf / actions 任意层级）。
fn collect_binds(v: &Value, out: &mut Vec<String>) {
    match v {
        Value::Object(m) => {
            for (k, x) in m {
                if k == "$bind" {
                    if let Some(p) = x.as_str() {
                        out.push(p.to_string());
                    }
                } else {
                    collect_binds(x, out);
                }
            }
        }
        Value::Array(a) => a.iter().for_each(|x| collect_binds(x, out)),
        _ => {}
    }
}

/// 4 道发布门禁。返回 (错误列表, 推导出的最低端版本)。
fn gate(ui: &Value, view: &Value, comps: &[(String, String)]) -> (Vec<String>, String) {
    let mut errs: Vec<String> = Vec::new();
    let known: std::collections::HashMap<&str, &str> =
        comps.iter().map(|(t, v)| (t.as_str(), v.as_str())).collect();
    let mut min_client = "1.0.0".to_string();

    // 门禁 0：嵌套深度。小程序 template 递归到 7~8 层就不稳，编译产物本该只有两层。
    let depth = super::compile::max_depth(ui);
    if depth > super::compile::MAX_DEPTH {
        errs.push(format!(
            "组件嵌套 {depth} 层，超过上限 {}（小程序递归渲染会失败）",
            super::compile::MAX_DEPTH
        ));
    }

    // 门禁 1+2：组件白名单 + 节点完整性
    if let Some(list) = ui.get("components").and_then(Value::as_array) {
        let mut ids = std::collections::HashSet::new();
        for c in list {
            let ty = c.get("type").and_then(Value::as_str).unwrap_or("");
            let id = c.get("id").and_then(Value::as_str).unwrap_or("");
            if ty.is_empty() || id.is_empty() {
                errs.push("组件缺少 id 或 type".into());
                continue;
            }
            if !ids.insert(id.to_string()) {
                errs.push(format!("组件 id 重复：{id}"));
            }
            match known.get(ty) {
                None => errs.push(format!("组件未在 ui_components 登记：{ty}")),
                Some(v) => min_client = max_version(&min_client, v),
            }
        }
        for c in list {
            if let Some(children) = c.get("children").and_then(Value::as_array) {
                for ch in children {
                    let ch = ch.as_str().unwrap_or("");
                    if !ids.contains(ch) {
                        errs.push(format!(
                            "组件 {} 的 children 引用了不存在的 id：{ch}",
                            c.get("id").and_then(Value::as_str).unwrap_or("?")
                        ));
                    }
                }
            }
        }
        if let Some(root) = ui.get("rootId").and_then(Value::as_str) {
            if !ids.contains(root) {
                errs.push(format!("rootId 指向不存在的组件：{root}"));
            }
        }
    }

    // 门禁 3：$bind 路径必须落在归一化命名空间内
    let mut binds = Vec::new();
    collect_binds(ui, &mut binds);
    collect_binds(view, &mut binds);
    for b in binds {
        let root = b.trim_start_matches('/').split('/').next().unwrap_or("");
        if root.is_empty() || !BIND_ROOTS.contains(&root) {
            errs.push(format!("$bind 路径不在命名空间内：{b}"));
        }
    }
    (errs, min_client)
}

pub async fn publish(
    State(db): State<CmsDb>,
    headers: HeaderMap,
    Path(kind): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    if !admin_ok(&headers) {
        return err(StatusCode::FORBIDDEN, "发布描述需要管理员凭据");
    }
    let who = s(&body, "by");
    let who = if who.is_empty() { "admin".to_string() } else { who };

    let row = match db
        .query_one(
            "SELECT * FROM content_type_versions \
             WHERE tenant_id = ? AND kind = ? AND status = 'draft' LIMIT 1",
            vec![arg(TENANT), arg(&kind)],
        )
        .await
    {
        Ok(Some(r)) => r,
        Ok(None) => return err(StatusCode::NOT_FOUND, "没有待发布的草稿"),
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    let id = row.try_get::<String>("", "id").unwrap_or_default();
    let version = row.try_get::<i64>("", "version").unwrap_or(0);
    let ui = parse_json(&row.try_get::<String>("", "ui_schema_json").unwrap_or_default(), json!({}));
    let view = parse_json(&row.try_get::<String>("", "view_schema_json").unwrap_or_default(), json!({}));

    // 组件白名单：type → min_client_version
    let comps: Vec<(String, String)> = db
        .query_all(
            "SELECT type, min_client_version FROM ui_components WHERE status = 'active'",
            vec![],
        )
        .await
        .unwrap_or_default()
        .iter()
        .map(|r| {
            (
                r.try_get::<String>("", "type").unwrap_or_default(),
                r.try_get::<String>("", "min_client_version").unwrap_or_else(|_| "1.0.0".into()),
            )
        })
        .collect();

    let (errs, min_client) = gate(&ui, &view, &comps);
    if !errs.is_empty() {
        return err(
            StatusCode::UNPROCESSABLE_ENTITY,
            &format!("发布门禁未通过：{}", errs.join("；")),
        );
    }

    let now = now_iso();
    // 两条 UPDATE 必须同生共死：只发版本不动指针，内容就会一直绑旧版；
    // 只动指针不发版本，内容会指向一个 draft。统一走 content_write 的事务。
    let sqls = vec![
        (
            "UPDATE content_type_versions SET status='published', published_by=?, \
             published_at=?, min_client_version=?, updated_at=? WHERE id=?"
                .to_string(),
            vec![arg(&who), arg(&now), arg(&min_client), arg(&now), arg(&id)],
        ),
        (
            "UPDATE content_types SET current_version=?, current_version_id=?, \
             draft_version_id='', updated_at=? WHERE tenant_id=? AND kind=?"
                .to_string(),
            vec![
                SqlValue::BigInt(Some(version)), arg(&id), arg(&now), arg(TENANT), arg(&kind),
            ],
        ),
    ];
    let ctx = super::write_ctx(
        &headers,
        "SCHEMA_PUBLISH",
        format!("/zb/api/v2/schemas/{kind}/publish"),
    );
    match crate::content_write::execute(&db, &ctx, sqls).await {
        Ok(receipt) => {
            // 版本变了，/schema 的 version 字段要跟着变（编译缓存按 updated_at 自动失效）
            super::schema::invalidate_schema_cache();
            super::with_operation_id(
                ok(json!({
                    "published": true, "kind": kind, "version": version,
                    "id": id, "minClientVersion": min_client,
                })),
                &receipt.operation_id,
            )
        }
        Err(e) => super::with_operation_id(
            err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
            &e.operation_id,
        ),
    }
}

// ── GET /ui-components ───────────────────────────────────────────────────
pub async fn components(State(db): State<CmsDb>) -> Response {
    let rows = db
        .query_all(
            "SELECT type, name, category, props_schema_json, supported_actions_json, \
                    min_client_version, status FROM ui_components ORDER BY category, type",
            vec![],
        )
        .await
        .unwrap_or_default();
    let items: Vec<Value> = rows
        .iter()
        .map(|r| {
            json!({
                "type": r.try_get::<String>("", "type").unwrap_or_default(),
                "name": r.try_get::<String>("", "name").unwrap_or_default(),
                "category": r.try_get::<String>("", "category").unwrap_or_default(),
                "propsSchema": parse_json(
                    &r.try_get::<String>("", "props_schema_json").unwrap_or_default(), json!({})),
                "actions": parse_json(
                    &r.try_get::<String>("", "supported_actions_json").unwrap_or_default(), json!([])),
                "minClientVersion": r.try_get::<String>("", "min_client_version").unwrap_or_default(),
                "status": r.try_get::<String>("", "status").unwrap_or_default(),
            })
        })
        .collect();
    ok(json!({ "items": items, "total": items.len() }))
}

/// 编译 field_def → form_schema 的只读视图（后台「查看当前契约」用，不落库）。
pub async fn compiled(State(db): State<CmsDb>, Path(kind): Path<String>) -> Response {
    let defs = match super::schema::try_all(&db, Some(&kind)).await {
        Ok(d) => d,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    let mut fields = Vec::new();
    for d in defs {
        let mut f = Map::new();
        f.insert("key".into(), json!(d.key));
        f.insert("label".into(), json!(d.label));
        f.insert("store".into(), json!(d.store));
        f.insert("widget".into(), json!(d.widget));
        f.insert("group".into(), json!(d.group));
        f.insert("required".into(), json!(d.required));
        if let Some(c) = d.column.as_deref() {
            if !c.is_empty() {
                f.insert("column".into(), json!(c));
            }
        }
        if let Some(r) = d.options_ref.as_deref() {
            if !r.is_empty() {
                f.insert("optionsRef".into(), json!(r));
            }
        }
        fields.push(Value::Object(f));
    }
    ok(json!({ "kind": kind, "fieldCount": fields.len(), "fields": fields }))
}

/// POST /schemas/compile-view —— 把 view_schema 编译成 ui_schema（纯计算，不落库）。
///
/// 后台编辑器用它做「改块 → 立刻看到组件树」，也方便联调时不写草稿就验证。
pub async fn compile_view(Json(body): Json<Value>) -> Response {
    let view = body.get("viewSchema").cloned().unwrap_or(body);
    let (ui, warnings) = super::compile::view_to_ui(&view);
    ok(json!({
        "uiSchema": ui,
        "warnings": warnings,
        "maxDepth": super::compile::max_depth(&ui),
    }))
}

/// POST /schemas/{kind}/rollback —— 回滚到指定版本。
///
/// 做法不是「把指针指回去」，而是**把旧内容克隆成新版本再发布**：
/// 历史版本永远只读，回滚本身也是一次可追溯的变更。
pub async fn rollback(
    State(db): State<CmsDb>,
    headers: HeaderMap,
    Path(kind): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    if !admin_ok(&headers) {
        return err(StatusCode::FORBIDDEN, "回滚需要管理员凭据");
    }
    let to_id = s(&body, "toVersionId");
    if to_id.is_empty() {
        return err(StatusCode::BAD_REQUEST, "toVersionId 必填");
    }
    let who = s(&body, "by");
    let who = if who.is_empty() { "admin".to_string() } else { who };

    let target = match db
        .query_one(
            "SELECT * FROM content_type_versions WHERE id = ? AND tenant_id = ? AND kind = ? \
             AND status = 'published' LIMIT 1",
            vec![arg(&to_id), arg(TENANT), arg(&kind)],
        )
        .await
    {
        Ok(Some(r)) => r,
        Ok(None) => return err(StatusCode::NOT_FOUND, "目标版本不存在或不属于该业务域"),
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    let from_version = target.try_get::<i64>("", "version").unwrap_or(0);

    let next = db
        .query_one(
            "SELECT COALESCE(MAX(version), 0) + 1 AS v FROM content_type_versions \
             WHERE tenant_id = ? AND kind = ?",
            vec![arg(TENANT), arg(&kind)],
        )
        .await
        .ok()
        .flatten()
        .and_then(|r| r.try_get::<i64>("", "v").ok())
        .unwrap_or(1);

    let id = format!("ctv_{TENANT}_{kind}_v{next}");
    let now = now_iso();
    let g = |k: &str, d: &str| {
        target
            .try_get::<String>("", k)
            .ok()
            .filter(|x| !x.is_empty())
            .unwrap_or_else(|| d.to_string())
    };
    let sql = "INSERT INTO content_type_versions \
        (id,tenant_id,kind,version,status,is_breaking,form_schema_json,view_schema_json, \
         ui_schema_json,list_columns_json,default_ext_json,min_client_version,changelog, \
         created_by,published_by,published_at,created_at,updated_at) \
        VALUES (?,?,?,?,'published',0,?,?,?,?,?,?,?,?,?,?,?,?)";
    let sqls = vec![
        (
            sql.to_string(),
            vec![
                arg(&id), arg(TENANT), arg(&kind), SqlValue::BigInt(Some(next)),
                arg(&g("form_schema_json", "{}")),
                arg(&g("view_schema_json", "{}")),
                arg(&g("ui_schema_json", "{}")),
                arg(&g("list_columns_json", "[]")),
                arg(&g("default_ext_json", "{}")),
                // 不能重置成 1.0.0：历史版本若声明了更高的客户端门槛，
                // 回滚后必须保留，否则老客户端会拿到自己渲染不了的组件树。
                arg(&g("min_client_version", "1.0.0")),
                arg(&format!("回滚到 v{from_version}")),
                arg(&who), arg(&who), arg(&now), arg(&now), arg(&now),
            ],
        ),
        (
            "UPDATE content_types SET current_version=?, current_version_id=?, \
             draft_version_id='', updated_at=? WHERE tenant_id=? AND kind=?"
                .to_string(),
            vec![
                SqlValue::BigInt(Some(next)), arg(&id), arg(&now), arg(TENANT), arg(&kind),
            ],
        ),
    ];
    let ctx = super::write_ctx(
        &headers,
        "SCHEMA_ROLLBACK",
        format!("/zb/api/v2/schemas/{kind}/rollback"),
    );
    match crate::content_write::execute(&db, &ctx, sqls).await {
        Ok(receipt) => {
            super::schema::invalidate_schema_cache();
            super::with_operation_id(
                ok(json!({
                    "rolledBack": true, "kind": kind,
                    "fromVersion": from_version, "version": next, "id": id,
                })),
                &receipt.operation_id,
            )
        }
        Err(e) => super::with_operation_id(
            err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
            &e.operation_id,
        ),
    }
}
