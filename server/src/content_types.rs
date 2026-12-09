//! 内容类型定义：把「有哪些类型、各有什么字段、列表显示哪些列」从代码搬进数据。
//!
//! 之前 `ZuobuEditor.tsx` 里 `if (kind === 'marker') … else if (kind === 'route') …`
//! 两套写死表单，加第 4 种内容类型就要写一个新组件 —— 与「文章表复用 +
//! flag 分类」的初衷自相矛盾。现在：
//!
//! - 代码只实现 `text / select / coords / routeMap / audio / …` 这些**控件类型**；
//! - `field_schema` 描述每种类型的字段清单、标签、控件、校验、落库位置；
//! - `list_columns` 描述列表页显示哪些列；
//! - `id_prefix` 让 `stable_id` 认识新类型的旧 id，不用改函数。
//!
//! 数据优先级：`content_types` 表（后台可改、即时生效） > `data/nl.types.json`
//! （随包种子，表为空时播种）。表存的是**合并后**的完整定义，前端不需要懂
//! 文件里的 baseFields / overrides 复用规则。

use axum::{
    extract::{Path, Query, State},
    Json,
};
use sea_orm::Value as SqlValue;
use serde_json::{json, Value};
use std::collections::HashMap;

use crate::{
    auth::{ensure, Auth},
    cmsdb::CmsDb,
    db::now_iso,
    error::{ok, ApiError, ApiResult},
    settings,
    state::AppState,
};

fn s(v: impl Into<String>) -> SqlValue {
    SqlValue::String(Some(v.into()))
}

fn arr(v: &Value, key: &str) -> Vec<Value> {
    v.get(key)
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn as_obj(v: &Value, key: &str) -> Value {
    v.get(key).cloned().unwrap_or_else(|| json!({}))
}

/// 浅合并对象：patch 的键覆盖 base 的同名键（用于字段级 override）。
fn merge_obj(base: &Value, patch: &Value) -> Value {
    let mut out = base.as_object().cloned().unwrap_or_default();
    if let Some(p) = patch.as_object() {
        for (k, v) in p {
            out.insert(k.clone(), v.clone());
        }
    }
    Value::Object(out)
}

/// 把种子文件里的「骨架 + 覆盖 + 专属字段」展开成完整类型定义。
///
/// 之所以在**后端**展开：前端拿到的就是最终形态，不必知道文件里怎么复用；
/// 后台把某一行改坏时，重新播种仍能还原出同一份完整定义。
fn build_defs(text: &str) -> Result<Vec<Value>, String> {
    let raw: Value = serde_json::from_str(text).map_err(|e| format!("解析 nl.types.json 失败：{e}"))?;
    let base_fields = arr(&raw, "baseFields");
    let base_columns = arr(&raw, "baseColumns");
    let home_slots = raw.get("homeSlots").cloned().unwrap_or_else(|| json!([]));
    let status_options = raw.get("statusOptions").cloned().unwrap_or_else(|| json!([]));
    let extra_columns = as_obj(&raw, "extraColumns");
    let overrides = as_obj(&raw, "fieldOverridesGlobal");

    let mut defs = Vec::new();
    for t in arr(&raw, "types") {
        let kind = t
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if kind.is_empty() {
            continue;
        }
        let field_overrides = as_obj(&t, "fieldOverrides");
        let column_overrides = as_obj(&t, "listColumnOverrides");

        // 公共字段：逐个套用类型级 override，并给 status 注入选项
        let mut fields: Vec<Value> = base_fields
            .iter()
            .map(|f| {
                let key = f.get("key").and_then(Value::as_str).unwrap_or("");
                let mut out = merge_obj(f, &overrides.get(key).cloned().unwrap_or(json!({})));
                out = merge_obj(&out, &field_overrides.get(key).cloned().unwrap_or(json!({})));
                if key == "status" {
                    if let Some(o) = out.as_object_mut() {
                        o.insert("options".into(), status_options.clone());
                    }
                }
                out
            })
            .collect();
        fields.extend(arr(&t, "fields"));

        // 列表列：公共列套 override，再按 extraColumns[kind].after 插入专属列
        let mut columns: Vec<Value> = base_columns
            .iter()
            .map(|c| {
                let key = c.get("key").and_then(Value::as_str).unwrap_or("");
                merge_obj(c, &column_overrides.get(key).cloned().unwrap_or(json!({})))
            })
            .collect();
        let extra = extra_columns.get(&kind).cloned().unwrap_or(json!({}));
        let after = extra.get("after").and_then(Value::as_str).unwrap_or("");
        let extras = arr(&extra, "columns");
        if !extras.is_empty() {
            let pos = columns
                .iter()
                .position(|c| c.get("key").and_then(Value::as_str) == Some(after))
                .map(|i| i + 1)
                .unwrap_or(columns.len());
            for (i, c) in extras.into_iter().enumerate() {
                columns.insert((pos + i).min(columns.len()), c);
            }
        }

        defs.push(json!({
            "kind": kind,
            "label": t.get("label").and_then(Value::as_str).unwrap_or(&kind),
            "tabLabel": t.get("tabLabel").and_then(Value::as_str).unwrap_or(""),
            "hint": t.get("hint").and_then(Value::as_str).unwrap_or(""),
            "icon": t.get("icon").and_then(Value::as_str).unwrap_or(""),
            "idPrefix": t.get("idPrefix").and_then(Value::as_str).unwrap_or(""),
            "fieldSchema": fields,
            "listColumns": columns,
            "homeSlots": t.get("homeSlots").cloned().unwrap_or_else(|| home_slots.clone()),
            "sortDefault": t.get("sortDefault").and_then(Value::as_i64).unwrap_or(0),
            "sortOrder": t.get("sortOrder").and_then(Value::as_i64).unwrap_or(0),
            "isDefault": t.get("isDefault").and_then(Value::as_bool).unwrap_or(false),
            "enabled": t.get("enabled").and_then(Value::as_bool).unwrap_or(true),
        }));
    }
    if defs.is_empty() {
        return Err("nl.types.json 里没有任何类型定义".into());
    }
    Ok(defs)
}

fn js(v: &Value) -> String {
    v.to_string()
}

/// 从随包文件播种。`force=false` 时只补缺失的 kind，不覆盖后台改过的行。
pub async fn seed_from_file(db: &CmsDb, force: bool) -> Result<usize, String> {
    let Some((path, text)) = settings::read_data_file("nl.types.json") else {
        return Err("未找到 data/nl.types.json（可用 NL_TYPES 指定路径）".into());
    };
    let defs = build_defs(&text).map_err(|e| format!("{e}（{path:?}）"))?;
    let now = now_iso();
    let tail = if force {
        "ON CONFLICT(kind) DO UPDATE SET \
         label=excluded.label, tab_label=excluded.tab_label, hint=excluded.hint, \
         icon=excluded.icon, id_prefix=excluded.id_prefix, field_schema=excluded.field_schema, \
         list_columns=excluded.list_columns, home_slots=excluded.home_slots, \
         sort_default=excluded.sort_default, sort_order=excluded.sort_order, \
         is_default=excluded.is_default, enabled=excluded.enabled, updated_at=excluded.updated_at"
    } else {
        "ON CONFLICT(kind) DO NOTHING"
    };
    let sql = format!(
        "INSERT INTO content_types \
         (kind, tenant_id, label, tab_label, hint, icon, id_prefix, field_schema, \
          list_columns, home_slots, sort_default, sort_order, is_default, enabled, created_at, updated_at) \
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) {tail}"
    );
    for d in &defs {
        db.execute(
            &sql,
            vec![
                s(d.get("kind").and_then(Value::as_str).unwrap_or("")),
                s("t_demo"),
                s(d.get("label").and_then(Value::as_str).unwrap_or("")),
                s(d.get("tabLabel").and_then(Value::as_str).unwrap_or("")),
                s(d.get("hint").and_then(Value::as_str).unwrap_or("")),
                s(d.get("icon").and_then(Value::as_str).unwrap_or("")),
                s(d.get("idPrefix").and_then(Value::as_str).unwrap_or("")),
                s(js(&d["fieldSchema"])),
                s(js(&d["listColumns"])),
                s(js(&d["homeSlots"])),
                SqlValue::BigInt(Some(d.get("sortDefault").and_then(Value::as_i64).unwrap_or(0))),
                SqlValue::BigInt(Some(d.get("sortOrder").and_then(Value::as_i64).unwrap_or(0))),
                SqlValue::BigInt(Some(if d.get("isDefault").and_then(Value::as_bool).unwrap_or(false) { 1 } else { 0 })),
                SqlValue::BigInt(Some(if d.get("enabled").and_then(Value::as_bool).unwrap_or(true) { 1 } else { 0 })),
                s(now.clone()),
                s(now.clone()),
            ],
        )
        .await
        .map_err(|e| format!("写入 content_types 失败：{e}"))?;
    }
    eprintln!("[content_types] seeded {} types from {}", defs.len(), path.display());
    Ok(defs.len())
}

/// 启动期保证表里有定义；表已有数据则完全不碰（后台改过的值优先）。
/// 名字刻意不叫 `ensure`，避免与 `auth::ensure` 在本模块里撞名。
pub async fn ensure_seeded(db: &CmsDb) {
    let n = db
        .query_one("SELECT COUNT(*) AS n FROM content_types", vec![])
        .await
        .ok()
        .flatten()
        .and_then(|r| r.try_get::<i64>("", "n").ok())
        .unwrap_or(0);
    if n > 0 {
        return;
    }
    if let Err(e) = seed_from_file(db, false).await {
        eprintln!("[content_types] 播种失败（不阻断启动）：{e}");
    }
}

/// ADR-0002 决策 3：把只存在于 `store.rs::KINDS` 常量里的内部域 `asset`
/// 显式建模为 `content_types` 的一行（`enabled=0`，由元数据决定可见性）。
///
/// - `INSERT OR IGNORE` 只补不覆盖：后台若改过这一行，保持原值；
/// - 不写 `_migrations`（这是数据行补齐，不是 schema 变更），
///   因此 `capture_baseline` 的 DDL / 迁移摘要与 R0 完全一致；
/// - 普通业务域仍完全由 DB 决定，这里不复活后台删掉的域。
pub async fn ensure_internal_types(db: &CmsDb) {
    let now = now_iso();
    let sql = "INSERT OR IGNORE INTO content_types \
        (kind, tenant_id, label, tab_label, hint, icon, id_prefix, field_schema, \
         list_columns, home_slots, sort_default, sort_order, is_default, enabled, \
         created_at, updated_at) \
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)";
    let args = vec![
        s("asset"),
        s("t_demo"),
        s("素材资产（内部域）"),
        s("素材"),
        s("内部资源域：附件与素材索引，不作为内容类型出现在前台与后台表单"),
        s("🗂"),
        s("asset_"),
        s("[]"),
        s("[]"),
        s("[]"),
        SqlValue::BigInt(Some(0)),
        SqlValue::BigInt(Some(99)),
        SqlValue::BigInt(Some(0)),
        SqlValue::BigInt(Some(0)),
        s(now.clone()),
        s(now),
    ];
    match db.execute(sql, args).await {
        Ok(n) if n > 0 => eprintln!("[content_types] 补齐内部域 asset（enabled=0）"),
        Ok(_) => {}
        Err(e) => eprintln!("[content_types] WARN 内部域 asset 补齐失败：{e}"),
    }
}

fn parse_json_col(raw: &str) -> Value {
    serde_json::from_str(raw.trim()).unwrap_or_else(|_| json!([]))
}

fn row_to_def(r: &crate::cmsdb::Row) -> Value {
    let gs = |c: &str| r.try_get::<String>("", c).unwrap_or_default();
    let gi = |c: &str| r.try_get::<i64>("", c).unwrap_or(0);
    json!({
        "kind": gs("kind"),
        "label": gs("label"),
        "tabLabel": gs("tab_label"),
        "hint": gs("hint"),
        "icon": gs("icon"),
        "idPrefix": gs("id_prefix"),
        "fieldSchema": parse_json_col(&gs("field_schema")),
        "listColumns": parse_json_col(&gs("list_columns")),
        "homeSlots": parse_json_col(&gs("home_slots")),
        "sortDefault": gi("sort_default"),
        "sortOrder": gi("sort_order"),
        "isDefault": gi("is_default") != 0,
        "enabled": gi("enabled") != 0,
    })
}

/// 供 `/api/agent/v1/schema` 复用：Agent 拿到的是同一份后台渲染用的 schema，
/// 不另建一套字段定义，避免两边漂移。
pub async fn all_defs(db: &CmsDb, include_disabled: bool) -> Vec<Value> {
    let sql = if include_disabled {
        "SELECT * FROM content_types ORDER BY sort_order, kind"
    } else {
        "SELECT * FROM content_types WHERE enabled = 1 ORDER BY sort_order, kind"
    };
    db.query_all(sql, vec![])
        .await
        .unwrap_or_default()
        .iter()
        .map(row_to_def)
        .collect()
}

/// GET /api/nl/content-types —— 公开读，后台与 H5 都靠它渲染。
pub async fn list_types(State(st): State<AppState>) -> ApiResult {
    ok(Value::Array(all_defs(&st.db, false).await))
}

/// PUT /api/nl/content-types/{kind} —— 后台改某个类型的定义（需配置写权限）。
///
/// 整段覆盖语义与 /api/nl/config 一致：前端先 GET 拿到完整对象再回传，
/// 缺的键保留原值，避免「只传 label 就把 fieldSchema 清空」这种事故。
pub async fn put_type(
    State(st): State<AppState>,
    auth: Auth,
    Path(kind): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    ensure(&auth, "nl.settings.update")?;
    let cur = st
        .db
        .query_one(
            "SELECT * FROM content_types WHERE kind = ? LIMIT 1",
            vec![s(kind.clone())],
        )
        .await
        .map_err(|e| ApiError::bad(format!("查询类型失败：{e}")))?
        .ok_or_else(|| ApiError::bad(format!("未知内容类型：{kind}")))?;
    let mut d = row_to_def(&cur);
    if let (Some(dst), Some(patch)) = (d.as_object_mut(), body.as_object()) {
        for (k, v) in patch {
            dst.insert(k.clone(), v.clone());
        }
    }
    let now = now_iso();
    st.db
        .execute(
            "UPDATE content_types SET label=?, tab_label=?, hint=?, icon=?, id_prefix=?, \
             field_schema=?, list_columns=?, home_slots=?, sort_default=?, sort_order=?, \
             is_default=?, enabled=?, updated_at=? WHERE kind=?",
            vec![
                s(d["label"].as_str().unwrap_or("")),
                s(d["tabLabel"].as_str().unwrap_or("")),
                s(d["hint"].as_str().unwrap_or("")),
                s(d["icon"].as_str().unwrap_or("")),
                s(d["idPrefix"].as_str().unwrap_or("")),
                s(js(&d["fieldSchema"])),
                s(js(&d["listColumns"])),
                s(js(&d["homeSlots"])),
                SqlValue::BigInt(Some(d["sortDefault"].as_i64().unwrap_or(0))),
                SqlValue::BigInt(Some(d["sortOrder"].as_i64().unwrap_or(0))),
                SqlValue::BigInt(Some(if d["isDefault"].as_bool().unwrap_or(false) { 1 } else { 0 })),
                SqlValue::BigInt(Some(if d["enabled"].as_bool().unwrap_or(true) { 1 } else { 0 })),
                s(now),
                s(kind),
            ],
        )
        .await
        .map_err(|e| ApiError::bad(format!("保存类型定义失败：{e}")))?;
    // ADR-0002：enabled / sort_order 变更会改变业务域清单，写后显式 bump。
    bump_registry(&st.db).await;
    ok(d)
}

/// 元数据写入后重载 SchemaRegistry（不轮询）；失败只告警，保留上一版快照。
async fn bump_registry(db: &CmsDb) {
    // 类型定义改了 label/hint，/schema 的整包缓存也要一起失效。
    crate::nl::schema::invalidate_schema_cache();
    if let Err(e) = crate::nl::registry::reload(db).await {
        eprintln!("[registry] WARN 类型定义写后重载失败：{e}");
    }
}

/// POST /api/nl/content-types/seed?force=1 —— 从文件重新播种。
pub async fn reseed(
    State(st): State<AppState>,
    auth: Auth,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult {
    ensure(&auth, "nl.settings.update")?;
    let force = q.get("force").map(|v| v == "1" || v == "true").unwrap_or(false);
    let n = seed_from_file(&st.db, force)
        .await
        .map_err(|e| ApiError::bad(e))?;
    bump_registry(&st.db).await;
    ok(json!({ "seeded": n, "force": force, "types": all_defs(&st.db, true).await }))
}

/// 取某个类型的旧 id 前缀（表优先，配置兜底）。播种与 stable_id 共用它，
/// 避免「前缀在函数和 ETL 里各写一遍」。
pub async fn prefix_for(db: &CmsDb, kind: &str) -> String {
    let hit = db
        .query_one(
            "SELECT id_prefix FROM content_types WHERE kind = ? AND enabled = 1 LIMIT 1",
            vec![s(kind)],
        )
        .await
        .ok()
        .flatten()
        .and_then(|r| r.try_get::<String>("", "id_prefix").ok());
    if let Some(p) = hit {
        return p;
    }
    crate::settings::id_prefix_from(crate::settings::defaults(), kind).unwrap_or_default()
}

/// 已登记类型的 id 前缀（供 `stable_id` 剥前缀用）。
///
/// 表空或全被禁用时回退到配置文件，保证换景区/空库时旧数据仍能投影。
pub async fn id_prefixes(db: &CmsDb) -> Vec<String> {
    let mut out: Vec<String> = db
        .query_all(
            "SELECT id_prefix FROM content_types WHERE enabled = 1 AND id_prefix <> ''",
            vec![],
        )
        .await
        .unwrap_or_default()
        .iter()
        .filter_map(|r| r.try_get::<String>("", "id_prefix").ok())
        .filter(|p| !p.is_empty())
        .collect();
    if out.is_empty() {
        let cfg = settings::defaults();
        if let Some(m) = cfg
            .get("content")
            .and_then(|c| c.get("idPrefixes"))
            .and_then(Value::as_object)
        {
            out = m.values().filter_map(|v| v.as_str().map(str::to_string)).collect();
        }
    }
    out
}
