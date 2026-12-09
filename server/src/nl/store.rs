//! 统一内容模型存储层 —— Turso(libSQL) 单主，无 MySQL、无 Java。
//!
//! 设计（2026-11-09 17:45 用户定调，见 `SCHEMA_UNIFY_FEASIBILITY.md`）：
//! 11 个业务域全部收敛到 5 张表，不再一域一表：
//!
//! ```text
//! articles          内容主表：kind 决定类型，10 个跨域列承接筛选/搜索/排序
//! category          分类（承接原 dictionary 的 7 套业务分类，scope=kind）
//! article_category  内容↔分类，is_primary 保证每条内容恰好一个主分类
//! article_relation  内容↔内容（relation=venue 承接 5 张 *_zzah 场地引用）
//! attachment        内容附件（承接 MySQL file，legacy_table 保留 zzabImage 等原值）
//! dictionary        系统码表（籍贯等，与 category 分工见 SCHEMA_UNIFY_FEASIBILITY 2.2）
//! ```
//!
//! 核心规则（违反即退化成垃圾场）：
//! **参与列表过滤/搜索/排序的字段必须是列，只在详情展示的才进 `ext_json`。**
//!
//! `kind` 与 `category` 正交：kind 是内容类型（决定 field_schema / 详情模板），
//! category 是类型内的分类（决定列表页筛选项）。

use crate::cmsdb::{CmsDb, DbErr, DbVal, Row, RowData};
use sea_orm::Value as SqlValue;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

/// R3（ADR-0002）：业务域白名单不再硬编码。运行时真源是 `content_types` 表，
/// 由 `nl::registry` 在启动期载入；`SCHEMA_REGISTRY=off` 时回退到
/// `registry::LEGACY_KINDS`（即 R2 前的原值）。`is_kind` 仍是所有 v2 路由
/// 入口的防注入白名单，只是判定依据换成了数据库元数据。
///
/// R3 前 `SELECT_COLS` 也是硬编码的 27 列；现在由 `field_def.store='column'`
/// 的声明 + 框架列 + `PRAGMA table_info(articles)` 派生，见 registry 模块。

/// join 场景下的列前缀（`a.id, a.kind, ...`）。
/// 列名来自 registry，已逐个通过 `[a-z_]` 白名单 + 物理列存在性校验。
fn cols_prefixed() -> String {
    crate::nl::registry::select_cols()
        .iter()
        .map(|c| format!("a.{c}"))
        .collect::<Vec<_>>()
        .join(", ")
}

fn placeholders(n: usize) -> String {
    vec!["?"; n].join(", ")
}

/// `articles` 列名 → 语义字段名。接口对外只讲语义名，内部列名不外泄。
fn out_key(col: &str) -> &str {
    match col {
        "featured_image" => "cover",
        "id" => "_articleId",
        "ext_json" => "ext",
        other => other,
    }
}

pub fn is_kind(kind: &str) -> bool {
    crate::nl::registry::is_kind(kind)
}

fn arg(s: &str) -> SqlValue {
    s.to_string().into()
}

/// 读取单个 TEXT 列，兼容两种 Backend。字典模块也复用它。
pub(crate) fn row_str(r: &Row, col: &str) -> String {
    match &r.0 {
        RowData::Named(cols) => cols
            .iter()
            .find(|(k, _)| k == col)
            .map(|(_, v)| match v {
                DbVal::Text(s) => s.clone(),
                DbVal::Int(i) => i.to_string(),
                DbVal::Real(f) => f.to_string(),
                DbVal::Null => String::new(),
                _ => String::new(),
            })
            .unwrap_or_default(),
        RowData::Sea(_) => r
            .try_get::<Option<String>>("", col)
            .ok()
            .flatten()
            .unwrap_or_default(),
    }
}

/// 读取可空整数列。`row_str` 对 INTEGER 列在 Sea 后端会读取失败并退化为空串，
/// 所以 `id` / `state` / `count(*)` / `price` / `sort_order` 这类数值列必须走这里。
pub(crate) fn row_opt_i64(r: &Row, col: &str) -> Option<i64> {
    match &r.0 {
        RowData::Named(cols) => cols.iter().find(|(k, _)| k == col).and_then(|(_, v)| match v {
            DbVal::Int(i) => Some(*i),
            DbVal::Real(f) => Some(*f as i64),
            DbVal::Text(s) => s.trim().parse().ok(),
            DbVal::Null => None,
            _ => None,
        }),
        RowData::Sea(_) => r.try_get::<Option<i64>>("", col).ok().flatten(),
    }
}

/// 读取可空浮点列（lat / lng）。
pub(crate) fn row_f64(r: &Row, col: &str) -> Option<f64> {
    match &r.0 {
        RowData::Named(cols) => cols.iter().find(|(k, _)| k == col).and_then(|(_, v)| match v {
            DbVal::Real(f) => Some(*f),
            DbVal::Int(i) => Some(*i as f64),
            DbVal::Text(s) => s.trim().parse().ok(),
            DbVal::Null => None,
            _ => None,
        }),
        RowData::Sea(_) => r.try_get::<f64>("", col).ok(),
    }
}

/// 兼容旧调用点（`row_i64` 早前由本模块提供）。
pub(crate) fn row_i64(r: &Row, col: &str) -> i64 {
    row_opt_i64(r, col).unwrap_or(0)
}

/// 把 articles 一行展开成前端可直接消费的扁平 JSON。
///
/// 顺序：先铺 `ext_json`（不可查询的详情扩展字段），再用列值覆盖 —— **列是权威**，
/// 但空值不覆盖，避免抹掉 ext_json 的兜底值。
fn row_entity(r: &Row) -> Option<Value> {
    let mut out = Map::new();

    if let Ok(Value::Object(m)) = serde_json::from_str::<Value>(&row_str(r, "ext_json")) {
        for (k, v) in m {
            out.insert(k, v);
        }
    }

    for c in crate::nl::registry::select_cols() {
        match c.as_str() {
            "ext_json" => {}
            // 时间列统一按语义名输出（startAt/endAt）；各域原键名（startDate/
            // startTime/endDate）若还在 ext_json 里会一并保留，便于旧页面过渡。
            "start_at" => {
                let v = row_str(r, "start_at");
                if !v.is_empty() {
                    out.insert("startAt".into(), Value::String(v));
                }
            }
            "end_at" => {
                let v = row_str(r, "end_at");
                if !v.is_empty() {
                    out.insert("endAt".into(), Value::String(v));
                }
            }
            "id" => {
                out.insert("_articleId".into(), Value::String(row_str(r, "id")));
            }
            "gallery" => {
                let v = row_str(r, "gallery");
                out.insert(
                    "gallery".into(),
                    serde_json::from_str::<Value>(&v).unwrap_or(Value::Array(vec![])),
                );
            }
            // 封面为空时输出 null 而非空串，避免前端拿到 "" 去拼出坏 URL
            "featured_image" => {
                let v = row_str(r, "featured_image");
                out.insert(
                    "cover".into(),
                    if v.is_empty() { Value::Null } else { Value::String(v) },
                );
            }
            // price 存分（整数），对外输出元，保留两位避免浮点噪声
            "price" => {
                if let Some(cents) = row_opt_i64(r, "price") {
                    let yuan = (cents as f64) / 100.0;
                    out.insert("price".into(), json!((yuan * 100.0).round() / 100.0));
                }
            }
            "lat" | "lng" => {
                if let Some(f) = row_f64(r, &c) {
                    out.insert(c.clone(), json!(f));
                }
            }
            "legacy_id" => {
                let v = row_str(r, "legacy_id");
                if !v.is_empty() {
                    out.insert("legacyId".into(), Value::String(v));
                }
            }
            "legacy_table" => {
                let v = row_str(r, "legacy_table");
                if !v.is_empty() {
                    out.insert("legacyTable".into(), Value::String(v));
                }
            }
            "sort_order" => {
                if let Some(n) = row_opt_i64(r, "sort_order") {
                    out.insert("sortOrder".into(), json!(n));
                }
            }
            "schema_version" => {
                if let Some(n) = row_opt_i64(r, "schema_version") {
                    out.insert("schemaVersion".into(), json!(n));
                }
            }
            "schema_version_id" => {
                let v = row_str(r, "schema_version_id");
                if !v.is_empty() {
                    out.insert("schemaVersionId".into(), Value::String(v));
                }
            }
            "featured" => {
                out.insert(
                    "featured".into(),
                    Value::Bool(row_opt_i64(r, "featured").unwrap_or(0) != 0),
                );
            }
            _ => {
                let v = row_str(r, &c);
                if !v.is_empty() {
                    out.insert(out_key(&c).to_string(), Value::String(v));
                }
            }
        }
    }

    // 派生字段：`validCoord` 由 lat/lng 计算，不存库（元数据 store=derived）。
    // 原来它靠导入脚本写进 ext_json，清洗后被剔除，必须在读取时补回来，
    // 否则前端拿到 null 会把所有场地的「导航」按钮置灰。
    //
    // 判定沿用清洗脚本的口径：落在**中国境内经纬度框**内才算有效。
    // 不能只校验全球范围 —— 源数据里的占位值 (2, 2) 技术上合法，落在赤道几内亚，
    // 用它导航会把用户带到非洲。
    if out.contains_key("lat") || out.contains_key("lng") {
        let lat = out.get("lat").and_then(Value::as_f64);
        let lng = out.get("lng").and_then(Value::as_f64);
        let valid = match (lat, lng) {
            (Some(a), Some(b)) => (3.0..=54.0).contains(&a) && (73.0..=136.0).contains(&b),
            _ => false,
        };
        out.insert("validCoord".into(), Value::Bool(valid));
    }
    Some(Value::Object(out))
}

fn value_as_string(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        // 布尔对外用 "1"/"0"：前端 `?featured=1` / `?enabled=1` 才能命中，
        // 用 "true" 会让所有开关型过滤静默失效。
        Some(Value::Bool(b)) => if *b { "1".to_string() } else { "0".to_string() },
        Some(v) => v.to_string(),
        None => String::new(),
    }
}

/// 列表查询参数。所有可 SQL 化的条件都在这里，避免把过滤逻辑散在调用方。
#[derive(Default)]
pub struct ListQuery<'a> {
    /// 内容类型，空=全部（场地页要 `venue|study|teambuilding` 三类一起出）
    pub kinds: Vec<String>,
    /// 分类 code（同一个 code 在不同 scope 下可重复，故配合 kinds 使用）
    pub categories: Vec<String>,
    /// 标题模糊搜索
    pub keyword: Option<String>,
    /// 频道归属精确匹配
    pub channel: Option<String>,
    /// 其余等值过滤（ext_json 内的字段，应用层比对）
    pub filters: &'a [(String, String)],
    pub limit: i64,
}

/// 统一列表：`kind IN` + 分类过滤 + 标题搜索 + 频道 + 状态。
///
/// status 语义与原实现一致：`?status=draft|published` 精确匹配，
/// `?all=1` 回全部，都不传则只回 `published`。
pub async fn list(db: &CmsDb, q: &ListQuery<'_>) -> Result<Vec<Value>, DbErr> {
    let kinds = &q.kinds;
    let mut sql = format!("SELECT {} FROM articles a WHERE 1 = 1", cols_prefixed());
    let mut params: Vec<SqlValue> = Vec::new();

    if !kinds.is_empty() {
        sql.push_str(&format!(" AND a.kind IN ({})", placeholders(kinds.len())));
        for k in kinds {
            params.push(arg(k));
        }
    }

    if !q.categories.is_empty() {
        // 支持两种写法：`kcyylx:01`（精确到分类维度，推荐）和 `01`（任意维度）。
        let (scoped, plain): (Vec<&String>, Vec<&String>) =
            q.categories.iter().partition(|c| c.contains(':'));
        let mut conds: Vec<String> = Vec::new();
        if !scoped.is_empty() {
            conds.push(format!(
                "(c.scope || ':' || c.code) IN ({})",
                placeholders(scoped.len())
            ));
        }
        if !plain.is_empty() {
            conds.push(format!("c.code IN ({})", placeholders(plain.len())));
        }
        sql.push_str(&format!(
            " AND EXISTS (SELECT 1 FROM article_category ac JOIN category c ON c.id = ac.category_id \
             WHERE ac.article_id = a.id AND ({}))",
            conds.join(" OR ")
        ));
        for c in &scoped {
            params.push(arg(c));
        }
        for c in &plain {
            params.push(arg(c));
        }
    }

    // 分类型字段的等值过滤（`?slotType=02` / `?sportType=01` / `?classType=03`）。
    // 这些键已按元数据从 ext_json 移入 article_category，不能再按 JSON 匹配；
    // 维度（scope）从 field_def.options_ref 取，避免在代码里写死 kcyylx/zzah_zzah14。
    let mut cat_keys: Vec<(String, String)> = Vec::new();
    for k in kinds {
        for (key, scope) in crate::nl::schema::category_fields(db, k).await {
            if !cat_keys.iter().any(|(x, _)| *x == key) {
                cat_keys.push((key, scope));
            }
        }
    }
    let mut cat_filters: Vec<String> = Vec::new();
    for (k, v) in q.filters {
        // `category` 已由上方 categories 统一处理（同时支持 `kcyylx:01` 与裸 code），
        // 这里只翻译其余分类型字段（slotType / sportType / classType），避免重复过滤。
        if k == "category" || k == "categories" {
            continue;
        }
        if let Some((key, scope)) = cat_keys.iter().find(|(x, _)| x == k) {
            let _ = key;
            cat_filters.push(key.clone());
            sql.push_str(
                " AND EXISTS (SELECT 1 FROM article_category ac2 JOIN category c2 ON c2.id = ac2.category_id \
                 WHERE ac2.article_id = a.id AND c2.scope = ? AND c2.code = ?)",
            );
            params.push(arg(scope));
            params.push(arg(v));
        }
    }

    if let Some(kw) = q.keyword.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND a.title LIKE ?");
        params.push(arg(&format!("%{kw}%")));
    }

    if let Some(ch) = q.channel.as_deref().filter(|s| !s.is_empty()) {
        sql.push_str(" AND a.channel = ?");
        params.push(arg(ch));
    }

    let controls = [
        "limit", "page", "pageSize", "offset", "all", "kw", "q", "category", "channel",
        "kinds", "featured", "hot",
    ];
    // 热销位（原 zzab14）已提升为 `featured` 列，走 SQL 而不是应用层字符串比对。
    // `featured` 与旧参数 `hot`（原 zzab14）指向同一列；两者都走 SQL，
    // 不再落到应用层去比对不存在的键（此前 ?hot=1 恒返回空）。
    if let Some(f) = q
        .filters
        .iter()
        .find(|(k, _)| k == "featured" || k == "hot")
        .map(|(_, v)| v)
    {
        if matches!(f.as_str(), "1" | "true" | "yes") {
            sql.push_str(" AND a.featured <> 0");
        } else {
            sql.push_str(" AND (a.featured IS NULL OR a.featured = 0)");
        }
    }
    let want_status = q
        .filters
        .iter()
        .find(|(k, _)| k == "status")
        .map(|(_, v)| v.clone());
    // mod.rs 的 admin 列表接受 "1" | "true"，这里以前只认 "1" → all=true 失效。
    let want_all = q
        .filters
        .iter()
        .any(|(k, v)| k == "all" && matches!(v.as_str(), "1" | "true"));
    match &want_status {
        Some(s) if s == "draft" || s == "published" => {
            sql.push_str(" AND a.status = ?");
            params.push(arg(s));
        }
        _ => {
            if !want_all {
                sql.push_str(" AND a.status = 'published'");
            }
        }
    }

    sql.push_str(" ORDER BY a.sort_order ASC, a.updated_at DESC, a.id DESC");

    // 还有应用层要过滤的条件时不能提前 LIMIT，否则会截掉本该命中的行。
    let residual: Vec<&(String, String)> = q
        .filters
        .iter()
        .filter(|(k, _)| !controls.contains(&k.as_str()) && k != "status" && !cat_filters.contains(k))
        .collect();
    if residual.is_empty() {
        sql.push_str(" LIMIT ?");
        params.push(q.limit.clamp(1, 500).into());
    }

    let rows = db.query_all(&sql, params).await?;
    let mut out: Vec<Value> = rows
        .iter()
        .filter_map(row_entity)
        .filter(|e| {
            residual
                .iter()
                .all(|(k, v)| value_as_string(e.get(k.as_str())) == *v)
        })
        .collect();
    out.truncate(q.limit.clamp(1, 500) as usize);
    // 分类中文名不再存 ext_json（会与 category 表漂移），统一读时补。
    attach_category_names(db, &mut out, kinds).await?;
    Ok(out)
}

/// 给列表行补分类的 code / 中文名（主分类 + 次要分类）。
///
/// 写入侧把 `slotType / category / sportType / classType` 存进 `article_category`，
/// 展示侧的 `categoryName / slotTypeName / …Name` 就只能在读时拼 —— 这样改一次分类名，
/// 全站立刻一致，不会出现「JSON 快照还是旧名」的幽灵数据。
///
/// 早期这里只查 `is_primary = 1`，导致 `course.classType`（次要分类）在**列表**里
/// 永远是 null —— 筛选 `?classType=02` 能命中，读回字段却是空，前端会以为没数据。
/// 现在一次把该内容的分类全取回，按 scope 归位。
///
/// 字段名映射来自 `field_def.options_ref`，不在这儿写死 scope 与字段的对应关系。
async fn attach_category_names(
    db: &CmsDb,
    rows: &mut [Value],
    kinds: &[String],
) -> Result<(), DbErr> {
    if rows.is_empty() {
        return Ok(());
    }
    let ids: Vec<String> = rows
        .iter()
        .map(|e| value_as_string(e.get("_articleId")))
        .collect();
    let sql = format!(
        "SELECT ac.article_id, ac.is_primary, c.scope, c.code, c.name \
         FROM article_category ac JOIN category c ON c.id = ac.category_id \
         WHERE ac.article_id IN ({}) \
         ORDER BY ac.is_primary DESC, ac.sort_order ASC, c.sort_order ASC",
        placeholders(ids.len())
    );
    let params: Vec<SqlValue> = ids.iter().map(|i| arg(i)).collect();
    let found = db.query_all(&sql, params).await?;
    if found.is_empty() {
        return Ok(());
    }
    // article_id → [(是否主分类, scope, code, name)]，主分类排在前面
    let mut by_article: HashMap<String, Vec<(bool, String, String, String)>> = HashMap::new();
    for r in &found {
        by_article
            .entry(row_str(r, "article_id"))
            .or_default()
            .push((
                row_i64(r, "is_primary") != 0,
                row_str(r, "scope"),
                row_str(r, "code"),
                row_str(r, "name"),
            ));
    }
    // scope → 语义字段名（zzah_zzah14 → category，sytpsplx → slotType …）
    let mut scope_key: HashMap<String, String> = HashMap::new();
    for k in kinds {
        for (key, scope) in crate::nl::schema::category_fields(db, k).await {
            scope_key.entry(scope).or_insert(key);
        }
    }
    for e in rows.iter_mut() {
        let aid = value_as_string(e.get("_articleId"));
        let Some(cats) = by_article.get(&aid) else {
            continue;
        };
        let Value::Object(m) = e else { continue };
        for (primary, scope, code, name) in cats {
            if *primary {
                m.insert("categoryName".into(), Value::String(name.clone()));
                m.insert("categoryCode".into(), Value::String(code.clone()));
            }
            if let Some(key) = scope_key.get(scope) {
                // 除了 `{key}Name`（中文名）还要把 code 也吐出来。
                // 只给中文名的话，前端拿到「轮播图」却拿不到 `01`，没法把值
                // 回传给 `?slotType=01` 做二次筛选 / 分组。
                // 主分类优先写，次要分类只补空缺。
                if *primary || !m.contains_key(key) {
                    m.insert(key.clone(), Value::String(code.clone()));
                    m.insert(format!("{key}Name"), Value::String(name.clone()));
                }
            }
        }
    }
    Ok(())
}

/// 单条：按 `legacy_id` 或 `{kind}_{id}` 匹配，并挂上分类与关联。
pub async fn one(db: &CmsDb, kind: &str, id: &str) -> Result<Option<Value>, DbErr> {
    let sql = format!(
        "SELECT {} FROM articles a WHERE a.kind = ? AND (a.legacy_id = ? OR a.id = ?) LIMIT 1",
        cols_prefixed()
    );
    let rows = db
        .query_all(
            &sql,
            vec![arg(kind), arg(id), arg(&article_key(kind, id))],
        )
        .await?;
    let mut entity = match rows.first().and_then(row_entity) {
        Some(e) => e,
        None => return Ok(None),
    };

    let article_id = value_as_string(entity.get("_articleId"));
    // 规格按用户决策存 `ext_json.relations.specs`（3 行、只详情整取、不筛选），
    // 只有 article_relation 里确实有 spec 记录时才覆盖，否则保留 ext_json 快照。
    let spec_rows = relations(db, &article_id, "spec").await?;
    let specs = if spec_rows.is_empty() {
        entity
            .get("relations")
            .and_then(|r| r.get("specs"))
            .cloned()
            .unwrap_or_else(|| Value::Array(vec![]))
    } else {
        Value::Array(spec_rows)
    };
    if let Value::Object(ref mut m) = entity {
        let cats = categories_of(db, &article_id).await?;
        let cat_fields = crate::nl::schema::category_fields(db, kind).await;
        // 主分类中文名回填到顶层，保持旧接口 `res.zzab.categoryName` 的读取方式可用；
        // 次要分类同理（course 的 classTypeName），否则列表页只能看到主分类。
        for c in &cats {
            let name = c.get("name").and_then(Value::as_str).unwrap_or("");
            let code = c.get("code").and_then(Value::as_str).unwrap_or("");
            let scope = c.get("scope").and_then(Value::as_str).unwrap_or("");
            let primary = c.get("isPrimary").and_then(Value::as_bool).unwrap_or(false);
            if primary {
                m.insert("categoryName".into(), Value::String(name.into()));
                m.insert("categoryCode".into(), Value::String(code.into()));
            }
            for (key, sc) in &cat_fields {
                if sc == scope {
                    // 主分类覆盖写，保证 `{key}Name` 指向主分类而不是最后一个
                    if primary || !m.contains_key(&format!("{key}Name")) {
                        m.insert(key.clone(), Value::String(code.into()));
                        m.insert(format!("{key}Name"), Value::String(name.into()));
                    }
                }
            }
        }
        m.insert("categories".into(), Value::Array(cats));
        m.insert(
            "relations".into(),
            json!({
                "venues": relations(db, &article_id, "venue").await?,
                "specs":  specs,
            }),
        );
    }
    Ok(Some(entity))
}

/// 某条内容挂了哪些分类（含 is_primary）。
pub async fn categories_of(db: &CmsDb, article_id: &str) -> Result<Vec<Value>, DbErr> {
    let sql = "SELECT c.id, c.scope, c.code, c.name, c.parent_id, c.icon, c.cover, \
               c.sort_order, c.enabled, ac.is_primary \
               FROM article_category ac JOIN category c ON c.id = ac.category_id \
               WHERE ac.article_id = ? ORDER BY ac.is_primary DESC, ac.sort_order ASC, c.sort_order ASC";
    let rows = db.query_all(sql, vec![arg(article_id)]).await?;
    Ok(rows
        .iter()
        .map(|r| {
            json!({
                "id": row_str(r, "id"),
                "scope": row_str(r, "scope"),
                "code": row_str(r, "code"),
                "name": row_str(r, "name"),
                "parentId": row_str(r, "parent_id"),
                "icon": row_str(r, "icon"),
                "cover": row_str(r, "cover"),
                "sortOrder": row_i64(r, "sort_order"),
                "enabled": row_i64(r, "enabled") != 0,
                "isPrimary": row_i64(r, "is_primary") != 0,
            })
        })
        .collect())
}

/// 某条内容引用了哪些内容（`relation=venue` 即原 `zzahMapList`）。
pub async fn relations(db: &CmsDb, from_id: &str, relation: &str) -> Result<Vec<Value>, DbErr> {
    let sql = format!(
        "SELECT {} FROM article_relation r JOIN articles a ON a.id = r.to_id \
         WHERE r.from_id = ? AND r.relation = ? ORDER BY r.sort_order ASC, a.sort_order ASC, a.id ASC",
        cols_prefixed()
    );
    let rows = db.query_all(&sql, vec![arg(from_id), arg(relation)]).await?;
    Ok(rows.iter().filter_map(row_entity).collect())
}

/// 某条内容的附件，`legacy_table` 保留 `zzabImage` / `zzabVideo` / `zzah` 等原值。
pub async fn attachments(
    db: &CmsDb,
    owner_id: &str,
    legacy_table: Option<&str>,
) -> Result<Vec<Value>, DbErr> {
    let (sql, params) = match legacy_table.filter(|s| !s.is_empty()) {
        Some(t) => (
            "SELECT id, owner_id, legacy_table, kind, url, name, sort_order FROM attachment \
             WHERE owner_id = ? AND legacy_table = ? ORDER BY sort_order ASC, id ASC",
            vec![arg(owner_id), arg(t)],
        ),
        None => (
            "SELECT id, owner_id, legacy_table, kind, url, name, sort_order FROM attachment \
             WHERE owner_id = ? ORDER BY sort_order ASC, id ASC",
            vec![arg(owner_id)],
        ),
    };
    let rows = db.query_all(sql, params).await?;
    Ok(rows
        .iter()
        .map(|r| {
            json!({
                "id": row_str(r, "id"),
                "ownerId": row_str(r, "owner_id"),
                "legacyTable": row_str(r, "legacy_table"),
                "kind": row_str(r, "kind"),
                "url": row_str(r, "url"),
                "name": row_str(r, "name"),
                "sortOrder": row_i64(r, "sort_order"),
            })
        })
        .collect())
}

/// 分类清单：`scope` 即 kind；`all=true` 时连停用的也返回（管理端）。
pub async fn categories(db: &CmsDb, scope: &str, all: bool) -> Result<Vec<Value>, DbErr> {
    let sql = if all {
        "SELECT id, scope, code, name, parent_id, icon, cover, sort_order, enabled, legacy_catalog \
         FROM category WHERE scope = ? ORDER BY sort_order ASC, code ASC"
    } else {
        "SELECT id, scope, code, name, parent_id, icon, cover, sort_order, enabled, legacy_catalog \
         FROM category WHERE scope = ? AND enabled = 1 ORDER BY sort_order ASC, code ASC"
    };
    let rows = db.query_all(sql, vec![arg(scope)]).await?;
    Ok(rows
        .iter()
        .map(|r| {
            json!({
                "id": row_str(r, "id"),
                "scope": row_str(r, "scope"),
                "code": row_str(r, "code"),
                "name": row_str(r, "name"),
                "parentId": row_str(r, "parent_id"),
                "icon": row_str(r, "icon"),
                "cover": row_str(r, "cover"),
                "sortOrder": row_i64(r, "sort_order"),
                "enabled": row_i64(r, "enabled") != 0,
                "legacyCatalog": row_str(r, "legacy_catalog"),
            })
        })
        .collect())
}

/// price 输入既可能是"元"（数字/字符串），也可能已经是分。统一按元转分。
fn price_to_cents(v: Option<&Value>) -> Option<i64> {
    match v {
        Some(Value::Number(n)) => n.as_f64().map(|f| (f * 100.0).round() as i64),
        Some(Value::String(s)) => s.trim().parse::<f64>().ok().map(|f| (f * 100.0).round() as i64),
        _ => None,
    }
}

/// 规范化文章主键：`/course/1` 与 `/course/course_1` 指向同一条记录。
///
/// 此前写路径直接 `format!("{kind}_{id}")`，传完整 id 时会拼成 `course_course_1`，
/// 静默写出一条重复记录（附件/关联都挂到新 id 上，原记录看起来"丢了图集"）。
pub(crate) fn article_key(kind: &str, id: &str) -> String {
    let prefix = format!("{kind}_");
    let bare = id.strip_prefix(&prefix).unwrap_or(id);
    format!("{kind}_{bare}")
}

/// 写入 / 更新：语义列投影到 articles（可查询），ext_json 只存元数据声明的专属字段。
///
/// `plan` 由 [`crate::nl::schema::plan_write`] 生成：它按 `field_def` 过滤掉
/// 未知键与派生字段，并校验必填。**不再把整个请求体灌进 ext_json** ——
/// 那是此前 title/cover/price 等列字段在 JSON 里重复存一份的根源。
///
/// 主分类走 `data.category`（分类 code），写 `article_category` 并置 `is_primary=1`；
/// 其余分类走 `data.categories`（code 数组），置 `is_primary=0`。
/// 一条写语句：编译期字面量 SQL + 绑定参数（SQL 不做运行期拼接）。
pub(crate) type WriteSql = (&'static str, Vec<SqlValue>);

/// ADR-0003 的回滚开关解析。生产路径已迁到 `content_write`，
/// 这里保留是因为「回滚策略」需要被测试覆盖（见本文件 tests）。
#[cfg(test)]
fn atomic_writes_from(raw: Option<&str>) -> bool {
    !matches!(raw, Some(v) if v.eq_ignore_ascii_case("off"))
}

/// 同一批 SQL 的两种执行策略（§2.10：业务规则只写一份，不复制 SQL）。
/// 仅测试使用：验证「原子 vs 逐条」两种策略的差异。
#[cfg(test)]
async fn run_writes(
    db: &CmsDb,
    sqls: &[(&str, Vec<SqlValue>)],
    atomic: bool,
) -> Result<Vec<u64>, DbErr> {
    if atomic {
        return db.exec_tx(sqls).await;
    }
    let mut out = Vec::with_capacity(sqls.len());
    for (sql, args) in sqls {
        out.push(db.execute(*sql, args.clone()).await?);
    }
    Ok(out)
}

const UPSERT_ARTICLE_SQL: &str = "INSERT INTO articles
        (id, tenant_id, title, summary, content, status, featured_image, gallery,
         kind, ext_json, sort_order, featured, price, address, lat, lng,
         start_at, end_at, contact, channel, legacy_table, legacy_id,
         schema_version, schema_version_id,
         created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title, summary = excluded.summary, content = excluded.content,
          status = excluded.status, featured_image = excluded.featured_image,
          gallery = excluded.gallery, ext_json = excluded.ext_json,
          sort_order = excluded.sort_order, featured = excluded.featured,
          price = excluded.price, address = excluded.address,
          lat = excluded.lat, lng = excluded.lng,
          start_at = excluded.start_at, end_at = excluded.end_at,
          contact = excluded.contact, channel = excluded.channel,
          legacy_table = excluded.legacy_table, legacy_id = excluded.legacy_id,
          schema_version = excluded.schema_version,
          schema_version_id = excluded.schema_version_id,
          updated_at = excluded.updated_at";
const DEL_ARTICLE_CATEGORY_SQL: &str = "DELETE FROM article_category WHERE article_id = ?";
const INS_ARTICLE_CATEGORY_SQL: &str = "INSERT OR IGNORE INTO article_category (article_id, category_id, is_primary, sort_order) SELECT ?, id, ?, ? FROM category WHERE scope = ? AND code = ?";
const INS_ARTICLE_CATEGORY_EXTRA_SQL: &str = "INSERT OR IGNORE INTO article_category (article_id, category_id, is_primary, sort_order) SELECT ?, id, 0, ? FROM category WHERE scope = ? AND code = ?";
const INS_ATTACHMENT_SQL: &str = "INSERT INTO attachment \
    (id, tenant_id, owner_id, legacy_table, kind, url, name, sort_order, created_at) \
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)";
const DEL_RELATION_SQL: &str = "DELETE FROM article_relation WHERE from_id = ? AND relation = ?";
const INS_RELATION_SQL: &str = "INSERT INTO article_relation (from_id, to_id, relation, sort_order) \
    VALUES (?, ?, ?, ?)";

/// 纯函数：把一次 upsert 展开成有序 SQL 列表，不触碰数据库。
///
/// 把「构造」与「执行策略」分开，是为了让注入失败测试能直接针对同一批 SQL
/// 对比 atomic=true / false，而不必依赖 field_def 元数据缓存或 HTTP 层。
/// `cat_fields` 由调用方在事务外读取 —— 它是字段配置，不是业务状态。
fn build_upsert_sqls(
    kind: &str,
    id: &str,
    data: &Value,
    plan: &crate::nl::schema::WritePlan,
    cat_fields: &[(String, String)],
    now: &str,
    schema_version: i64,
    schema_version_id: &str,
) -> Vec<WriteSql> {
    let article_id = article_key(kind, id);
    let get = |k: &str| value_as_string(data.get(k));
    let gallery = data
        .get("gallery")
        .map(|v| v.to_string())
        .unwrap_or_else(|| "[]".into());
    let status = {
        let s = get("status");
        if s.is_empty() { "published".to_string() } else { s }
    };
    let sort_order = row_opt_from(data, "sortOrder")
        .or_else(|| row_opt_from(data, "sort_order"))
        .unwrap_or(0);
    let featured = data
        .get("featured")
        .and_then(|v| v.as_bool())
        .or_else(|| data.get("hot").and_then(|v| v.as_bool()))
        .unwrap_or(false) as i64;

    let lat = data.get("lat").and_then(|v| v.as_f64());
    let lng = data.get("lng").and_then(|v| v.as_f64());
    let price = price_to_cents(data.get("price"));
    // 各域原始键名不一：event 用 startDate/endDate，buddy 用 startTime，
    // 统一落到 start_at/end_at 列供排序与过期判断，ext_json 保留原键不动。
    let start_at = first_nonempty(data, &["startAt", "startTime", "startDate"]);
    let end_at = first_nonempty(data, &["endAt", "endDate"]);

    let mut sqls: Vec<WriteSql> = Vec::new();
    sqls.push((
        UPSERT_ARTICLE_SQL,
        vec![
            arg(&article_id),
            arg("t_demo"),
            arg(&get("title")),
            arg(&get("summary")),
            arg(&get("content")),
            arg(&status),
            arg(&get("cover")),
            arg(&gallery),
            arg(kind),
            arg(&Value::Object(plan.ext.clone()).to_string()),
            sort_order.into(),
            featured.into(),
            SqlValue::BigInt(price),
            arg(&get("address")),
            SqlValue::Double(lat),
            SqlValue::Double(lng),
            arg(&start_at),
            arg(&end_at),
            arg(&first_nonempty(data, &["contact", "phone"])),
            arg(&get("channel")),
            arg(&get("legacyTable")),
            {
                let l = get("legacyId");
                // 兜底用「去掉域前缀」的裸 id：传 /course/course_1 时 legacy_id 应该是 1，
                // 否则下一次按裸 id 反查就查不到这条记录。
                let bare = id.strip_prefix(&format!("{kind}_")).unwrap_or(id);
                arg(&if l.is_empty() { bare.to_string() } else { l })
            },
            SqlValue::BigInt(Some(schema_version)),
            arg(schema_version_id),
            arg(now),
            arg(now),
        ],
    ));

    // 分类：按 field_def 声明逐个字段落库，维度（scope）来自 options_ref。
    // 此前这里用 `scope = kind` 匹配，而 category 表的 scope 是分类维度
    // （kcyylx / zzah_zzah14 / sytpsplx…），导致 upsert 写的分类永远关联不上。
    //
    // 与附件同构：只有本次显式传了分类字段才整组替换。
    // 否则「只改标题」的整对象保存会把已有分类全删掉（分类表是替换语义，
    // 不带分类字段 ≠ 分类为空）。
    if plan.touch_categories {
        sqls.push((DEL_ARTICLE_CATEGORY_SQL, vec![arg(&article_id)]));
    }

    let mut order: i32 = 0;
    for (key, scope) in cat_fields {
        let code = get(key);
        if code.is_empty() {
            continue;
        }
        sqls.push((
            INS_ARTICLE_CATEGORY_SQL,
            vec![
                arg(&article_id),
                SqlValue::Int(Some(if order == 0 { 1 } else { 0 })),
                SqlValue::Int(Some(order)),
                arg(scope),
                arg(&code),
            ],
        ));
        order += 1;
    }
    // `categories` 数组补充分类（不参与主分类竞争）
    if let Some(Value::Array(arr)) = data.get("categories") {
        let scope = cat_fields
            .iter()
            .find(|(k, _)| k == "category")
            .map(|(_, s)| s.clone())
            .or_else(|| cat_fields.first().map(|(_, s)| s.clone()));
        if let Some(scope) = scope {
            for v in arr {
                let code = value_as_string(Some(v));
                if code.is_empty() {
                    continue;
                }
                sqls.push((
                    INS_ARTICLE_CATEGORY_EXTRA_SQL,
                    vec![
                        arg(&article_id),
                        SqlValue::Int(Some(order)),
                        arg(&scope),
                        arg(&code),
                    ],
                ));
                order += 1;
            }
        }
    }

    // 附件：只有本次显式传了附件字段才整组替换。
    // 后台「只改标题」的整对象保存不会带 media，此时必须原样保留，否则图集被清空。
    if plan.touch_attachments {
        sqls.push((DEL_ATTACHMENT_SQL, vec![arg(&article_id)]));
        for (i, (akind, url, name)) in plan.attachments.iter().enumerate() {
            sqls.push((
                INS_ATTACHMENT_SQL,
                vec![
                    arg(&format!("att_{}", uuid::Uuid::new_v4().simple())),
                    arg("t_demo"),
                    arg(&article_id),
                    arg(""),
                    arg(akind),
                    arg(url),
                    arg(name),
                    SqlValue::Int(Some(i as i32)),
                    arg(now),
                ],
            ));
        }
    }

    // 关联：按 relation 分组整组替换。to_id 统一补目标域前缀（venue_1 / course_2）。
    for (rel, ids) in &plan.relations {
        sqls.push((DEL_RELATION_SQL, vec![arg(&article_id), arg(rel)]));
        for (i, to) in ids.iter().enumerate() {
            let prefix = format!("{rel}_");
            let to_id = if to.starts_with(&prefix) {
                to.clone()
            } else {
                format!("{prefix}{to}")
            };
            sqls.push((
                INS_RELATION_SQL,
                vec![
                    arg(&article_id),
                    arg(&to_id),
                    arg(rel),
                    SqlValue::Int(Some(i as i32)),
                ],
            ));
        }
    }
    sqls
}

/// 写入 / 更新：语义列投影到 articles（可查询），ext_json 只存元数据声明的专属字段。
///
/// `plan` 由 [`crate::nl::schema::plan_write`] 生成：它按 `field_def` 过滤掉
/// 未知键与派生字段，并校验必填。**不再把整个请求体灌进 ext_json** ——
/// 那是此前 title/cover/price 等列字段在 JSON 里重复存一份的根源。
///
/// 主分类走 `data.category`（分类 code），写 `article_category` 并置 `is_primary=1`；
/// 其余分类走 `data.categories`（code 数组），置 `is_primary=0`。
///
/// R2（ADR-0003）：全部语句在一个 SQLite 事务内提交；任一步失败整体回滚，
/// 不再留下「内容在、分类被清空」的半成品。API 响应与字段语义不变。
pub async fn upsert(
    db: &CmsDb,
    kind: &str,
    id: &str,
    data: &Value,
    plan: &crate::nl::schema::WritePlan,
    ctx: &crate::audit::WriteCtx,
) -> Result<crate::content_write::WriteReceipt, crate::content_write::WriteFailure> {
    // field_def 是配置读，放在事务外：它只决定「生成哪些 SQL」，不是业务状态。
    let cat_fields = crate::nl::schema::category_fields(db, kind).await;
    let (sv, svid) = resolve_schema_version(db, kind, data).await;
    let now = chrono::Utc::now().to_rfc3339();
    let sqls = build_upsert_sqls(kind, id, data, plan, &cat_fields, &now, sv, &svid)
        .into_iter()
        .map(|(sql, args)| (sql.to_string(), args))
        .collect();
    crate::content_write::execute(db, ctx, sqls).await
}

/// 解析本次写入应绑定的描述版本。
///
/// 优先级：调用方显式传入 → `content_types` 的当前指针 → v1 基线兜底。
/// 保证「每条内容都有版本烙印」，而不是等前端记得传。
async fn resolve_schema_version(db: &CmsDb, kind: &str, data: &Value) -> (i64, String) {
    let explicit_v = data
        .get("schemaVersion")
        .and_then(|v| v.as_i64())
        .or_else(|| data.get("schema_version").and_then(|v| v.as_i64()));
    let explicit_id = data
        .get("schemaVersionId")
        .and_then(|v| v.as_str())
        .or_else(|| data.get("schema_version_id").and_then(|v| v.as_str()))
        .unwrap_or("");

    // 显式给全了就直接用（供内容升级到指定版本时使用）
    if let (Some(v), false) = (explicit_v, explicit_id.is_empty()) {
        return (v, explicit_id.to_string());
    }

    let row = db
        .query_one(
            "SELECT current_version, current_version_id FROM content_types \
             WHERE tenant_id = 't_demo' AND kind = ? LIMIT 1",
            vec![arg(kind)],
        )
        .await
        .ok()
        .flatten();
    if let Some(r) = row {
        let v = r.try_get::<i64>("", "current_version").unwrap_or(1);
        let id = r.try_get::<String>("", "current_version_id").unwrap_or_default();
        if !id.is_empty() {
            return (v, id);
        }
    }
    if let Some(v) = explicit_v {
        return (v, explicit_id.to_string());
    }
    (1, format!("ctv_t_demo_{kind}_v1"))
}

/// 局部更新（PATCH）：只改传入的字段，其余保持原值。
///
/// 与 [`upsert`] 的整对象覆盖不同：先读现有行，把传入键覆盖到顶层，
/// `ext_json` 按键合并（未在本次出现的专属字段保留），再复用同一套
/// `build_upsert_sqls` 落库 —— 分类由 `one()` 回填到顶层，因此先删后插
/// 不会丢失未提及的分类。
///
/// 返回 `None` 表示记录不存在（调用方据此 404），不创建新记录。
pub async fn patch(
    db: &CmsDb,
    kind: &str,
    id: &str,
    changes: &Value,
    ctx: &crate::audit::WriteCtx,
) -> Result<Option<crate::content_write::WriteReceipt>, crate::content_write::WriteFailure> {
    let current = match one(db, kind, id).await {
        Ok(Some(v)) => v,
        Ok(None) => return Ok(None),
        Err(e) => {
            return Err(crate::content_write::WriteFailure {
                operation_id: uuid::Uuid::new_v4().simple().to_string(),
                error: e,
            })
        }
    };

    // 顶层字段：传入的覆盖，未传的保留（one() 已把 ext / 分类摊平到顶层）
    let mut merged = match current.as_object() {
        Some(m) => m.clone(),
        None => serde_json::Map::new(),
    };
    if let Some(obj) = changes.as_object() {
        for (k, v) in obj {
            if v.is_null() {
                continue; // null 视为"不改"，避免误删
            }
            merged.insert(k.clone(), v.clone());
        }
    }

    // 真正按 field_def 清洗：合并后的整体过 plan_write，
    // ext 键自然来自顶层已有的专属字段（one() 已摊平），无需额外读 ext_json。
    let merged_value = Value::Object(merged);
    let mut plan = crate::nl::schema::plan_write(db, kind, &merged_value).await;
    if !plan.is_ok() {
        return Err(crate::content_write::WriteFailure {
            operation_id: uuid::Uuid::new_v4().simple().to_string(),
            error: DbErr(plan.err_text()),
        });
    }

    // 保留历史 ext 键：field_def 里没有声明的键，不能因为一次 PATCH 就消失。
    // 只从「原本就在 ext_json 里」的键中挑，避免把 one() 摊平出的 id/kind 等元字段灌进去。
    let article_id = article_key(kind, id);
    let defs = crate::nl::schema::all(db, Some(kind)).await;
    let declared: HashSet<&str> = defs.iter().map(|d| d.key.as_str()).collect();

    // 保留历史 ext 键：field_def 里没有声明的键，不能因为一次 PATCH 就消失。
    // 只从「原本就在 ext_json 里」的键中挑，避免把 one() 摊平出的 id/kind 等元字段灌进去。
    let raw_ext: Map<String, Value> = db
        .query_one(
            "SELECT ext_json FROM articles WHERE id = ? LIMIT 1",
            vec![arg(&article_id)],
        )
        .await
        .ok()
        .flatten()
        .and_then(|r| r.try_get::<String>("", "ext_json").ok())
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    if !raw_ext.is_empty() {
        let mut kept = 0usize;
        for (k, v) in &raw_ext {
            if !declared.contains(k.as_str()) && !plan.ext.contains_key(k) {
                plan.ext.insert(k.clone(), v.clone());
                kept += 1;
            }
        }
        if kept > 0 {
            eprintln!(
                "[store] patch 保留 {kept} 个未在 field_def 声明的 ext 键（kind={kind} id={id}）"
            );
        }
    }

    // 附件与关联不需要在这里搬现有值：plan_write 只在字段被显式传入时才置
    // touch_attachments / 收集 relations，没传就完全不产生 DELETE，天然保留。

    let cat_fields = crate::nl::schema::category_fields(db, kind).await;
    // 分类保护：`build_upsert_sqls` 会先 DELETE 本内容的 article_category 再按
    // 「分类字段」重插。若本次 PATCH 没有触碰任何分类字段，重插就是空的，
    // 分类会被静默清空（2026-12-08 实测：换一张封面就丢了分类）。
    // 故先记住原有分类，未触碰时原样写回。
    let cat_touched = changes
        .as_object()
        .map(|o| {
            o.contains_key("categories")
                || cat_fields.iter().any(|(k, _)| o.contains_key(k.as_str()))
        })
        .unwrap_or(false);
    let kept_cats: Vec<(String, i64, i64)> = if cat_touched {
        Vec::new()
    } else {
        categories_of(db, &article_id)
            .await
            .unwrap_or_default()
            .iter()
            .map(|c| {
                (
                    c.get("id").and_then(Value::as_str).unwrap_or("").to_string(),
                    if c.get("isPrimary").and_then(Value::as_bool).unwrap_or(false) { 1 } else { 0 },
                    c.get("sortOrder").and_then(Value::as_i64).unwrap_or(0),
                )
            })
            .filter(|(cid, _, _)| !cid.is_empty())
            .collect()
    };

    let (sv, svid) = resolve_schema_version(db, kind, &merged_value).await;
    let now = chrono::Utc::now().to_rfc3339();
    let mut sqls: Vec<(String, Vec<SqlValue>)> =
        build_upsert_sqls(kind, id, &merged_value, &plan, &cat_fields, &now, sv, &svid)
            .into_iter()
            .map(|(sql, args)| (sql.to_string(), args))
            .collect();
    for (cid, primary, order) in kept_cats {
        sqls.push((
            "INSERT OR REPLACE INTO article_category (article_id, category_id, is_primary, sort_order) \
             VALUES (?, ?, ?, ?)"
                .to_string(),
            vec![
                arg(&article_id),
                arg(cid.as_str()),
                SqlValue::Int(Some(primary as i32)),
                SqlValue::Int(Some(order as i32)),
            ],
        ));
    }
    let receipt = crate::content_write::execute(db, ctx, sqls).await?;
    Ok(Some(receipt))
}

fn row_opt_from(data: &Value, key: &str) -> Option<i64> {
    match data.get(key) {
        Some(Value::Number(n)) => n.as_i64(),
        Some(Value::String(s)) => s.trim().parse().ok(),
        _ => None,
    }
}

/// 按优先级取第一个非空字符串值（各业务域时间字段命名不一致）。
fn first_nonempty(data: &Value, keys: &[&str]) -> String {
    for k in keys {
        let v = value_as_string(data.get(*k));
        if !v.is_empty() {
            return v;
        }
    }
    String::new()
}

const DEL_ARTICLE_RELATION_SQL: &str =
    "DELETE FROM article_relation WHERE from_id = ? OR to_id = ?";
const DEL_ATTACHMENT_SQL: &str = "DELETE FROM attachment WHERE owner_id = ?";
const DEL_ARTICLE_SQL: &str =
    "DELETE FROM articles WHERE kind = ? AND (id = ? OR legacy_id = ?)";

/// 纯函数：一次删除展开成 4 条有序 DELETE，供事务/回滚两种策略共用。
fn build_remove_sqls(kind: &str, id: &str) -> Vec<WriteSql> {
    let article_id = article_key(kind, id);
    vec![
        (DEL_ARTICLE_CATEGORY_SQL, vec![arg(&article_id)]),
        (
            DEL_ARTICLE_RELATION_SQL,
            vec![arg(&article_id), arg(&article_id)],
        ),
        (DEL_ATTACHMENT_SQL, vec![arg(&article_id)]),
        (DEL_ARTICLE_SQL, vec![arg(kind), arg(&article_id), arg(id)]),
    ]
}

/// R2（ADR-0003）：4 条 DELETE 在同一事务内；任一条失败整体回滚，
/// 不再出现「分类/关系/附件已删、内容主记录还在」的半成品。
/// 删除仍为物理删除（ADR-0003 决策 6：P4 不擅自改业务语义）。
pub async fn remove(
    db: &CmsDb,
    kind: &str,
    id: &str,
    ctx: &crate::audit::WriteCtx,
) -> Result<crate::content_write::WriteReceipt, crate::content_write::WriteFailure> {
    let sqls = build_remove_sqls(kind, id)
        .into_iter()
        .map(|(sql, args)| (sql.to_string(), args))
        .collect();
    crate::content_write::execute(db, ctx, sqls).await
}

// ── R2 事务集成测试（ADR-0003 验收） ──────────────────────────────
//
// 用「内存 SQLite + max_connections(1)」建最小表结构：所有连接看到同一套表，
// 不产生临时文件，也不触碰生产 cms.db。DDL 刻意与真实库的关键约束一致
// （article_category / article_relation 的复合主键），否则 INSERT OR IGNORE
// 的幂等性会与生产行为不符。
#[cfg(test)]
mod tests {
    use super::*;
    use sea_orm::{ConnectOptions, ConnectionTrait, Database, DatabaseConnection};

    const DDL: &[&str] = &[
        "CREATE TABLE articles (
            id TEXT PRIMARY KEY, tenant_id TEXT, title TEXT, summary TEXT, content TEXT,
            status TEXT, featured_image TEXT, gallery TEXT, kind TEXT, ext_json TEXT,
            sort_order INTEGER, featured INTEGER, price INTEGER, address TEXT,
            lat REAL, lng REAL, start_at TEXT, end_at TEXT, contact TEXT, channel TEXT,
            legacy_table TEXT, legacy_id TEXT, created_at TEXT, updated_at TEXT,
            schema_version INTEGER DEFAULT 1, schema_version_id TEXT DEFAULT '')",
        "CREATE TABLE category (
            id TEXT PRIMARY KEY, tenant_id TEXT, scope TEXT NOT NULL,
            code TEXT NOT NULL, name TEXT NOT NULL DEFAULT '')",
        "CREATE TABLE article_category (
            article_id TEXT NOT NULL, category_id TEXT NOT NULL,
            is_primary INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (article_id, category_id))",
        "CREATE TABLE attachment (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL)",
        "CREATE TABLE article_relation (
            from_id TEXT NOT NULL, to_id TEXT NOT NULL, relation TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (from_id, to_id, relation))",
        // store::upsert 会读 field_def 决定分类字段；空表即「无分类字段」，
        // row_to_def 对缺列是容错的，故这里只建 all() 的 SQL 真正引用的列。
        "CREATE TABLE field_def (
            tenant_id TEXT, kind TEXT, field_key TEXT, enabled INTEGER, sort_order INTEGER)",
        // R4：公开 upsert/remove 现在与业务 SQL 同事务写这条审计表。
        "CREATE TABLE audit_log (
            id TEXT PRIMARY KEY, tenant_id TEXT, user_id TEXT, username TEXT,
            method TEXT, path TEXT, status INTEGER, duration_ms INTEGER,
            request_id TEXT, created_at TEXT)",
    ];

    const ABORT_INSERT_TRIGGER: &str =
        "CREATE TRIGGER r2_abort_ins BEFORE INSERT ON article_category \
         BEGIN SELECT RAISE(ABORT, 'injected failure'); END;";
    const ABORT_DELETE_TRIGGER: &str =
        "CREATE TRIGGER r2_abort_del BEFORE DELETE ON attachment \
         BEGIN SELECT RAISE(ABORT, 'injected failure'); END;";

    async fn fixture() -> (CmsDb, DatabaseConnection) {
        let mut opt = ConnectOptions::new("sqlite::memory:");
        opt.max_connections(1);
        let conn = Database::connect(opt).await.expect("打开内存 SQLite");
        for ddl in DDL {
            conn.execute_unprepared(ddl).await.expect("建最小表结构");
        }
        conn.execute_unprepared(
            "INSERT INTO category (id, tenant_id, scope, code, name) \
             VALUES ('c1','t_demo','r2scope','A','A')",
        )
        .await
        .expect("插入可匹配分类");
        (CmsDb::local(conn.clone()), conn)
    }

    fn plan() -> crate::nl::schema::WritePlan {
        crate::nl::schema::WritePlan {
            ext: Map::new(),
            dropped: Vec::new(),
            missing: Vec::new(),
            attachments: Vec::new(),
            touch_attachments: false,
            relations: Vec::new(),
            touch_categories: false,
            error: None,
        }
    }

    fn cat_fields() -> Vec<(String, String)> {
        vec![("category".into(), "r2scope".into())]
    }

    fn payload(title: &str) -> Value {
        json!({ "title": title, "category": "A", "categories": ["A"] })
    }

    fn sqls_for(title: &str, id: &str) -> Vec<WriteSql> {
        build_upsert_sqls(
            "course",
            id,
            &payload(title),
            &plan(),
            &cat_fields(),
            "2026-11-12T00:00:00Z",
            1,
            "ctv_t_demo_course_v1",
        )
    }

    async fn count(db: &CmsDb, sql: &str) -> i64 {
        db.query_one(sql, vec![])
            .await
            .expect("count 查询")
            .expect("count 必有一行")
            .try_get::<i64>("", "n")
            .expect("count 读为 i64")
    }

    fn n(sql: &str) -> String {
        format!("SELECT count(*) AS n FROM {sql}")
    }

    #[tokio::test]
    async fn flag_parsing_is_case_insensitive() {
        assert!(atomic_writes_from(None), "未设置时默认开启事务");
        assert!(atomic_writes_from(Some("on")));
        assert!(!atomic_writes_from(Some("off")));
        assert!(!atomic_writes_from(Some("OFF")));
    }

    /// ADR-0003 验收 1：第 3 类语句注入失败 → 主记录与分类全部回滚。
    #[tokio::test]
    async fn atomic_upsert_rolls_back_on_injected_failure() {
        let (db, conn) = fixture().await;
        run_writes(&db, &sqls_for("baseline", "base"), true)
            .await
            .expect("基线写入");
        let before = (
            count(&db, &n("articles")).await,
            count(&db, &n("article_category")).await,
        );

        conn.execute_unprepared(ABORT_INSERT_TRIGGER).await.unwrap();
        let err = run_writes(&db, &sqls_for("doomed", "doom"), true).await;
        assert!(err.is_err(), "事务路径必须把注入失败冒泡为 Err（handler 会转 500）");

        let after = (
            count(&db, &n("articles")).await,
            count(&db, &n("article_category")).await,
        );
        assert_eq!(after, before, "事务失败后两张表必须与写前完全一致");
        assert_eq!(
            count(&db, &n("articles WHERE id='course_doom'")).await,
            0,
            "失败写入的主记录必须被 ROLLBACK"
        );
    }

    /// 对照实验（§2.11 行为对比）：关掉事务开关会重现重构前的半成品状态，
    /// 证明「事务」确实是修复项，而不是测试碰巧通过。
    #[tokio::test]
    async fn legacy_path_leaves_partial_state_on_failure() {
        let (db, conn) = fixture().await;
        conn.execute_unprepared(ABORT_INSERT_TRIGGER).await.unwrap();
        let err = run_writes(&db, &sqls_for("doomed", "doom"), false).await;
        assert!(err.is_err());
        assert_eq!(
            count(&db, &n("articles WHERE id='course_doom'")).await,
            1,
            "逐条提交下第一条 INSERT 已落盘，正是 R2 要消除的半成品"
        );
        assert_eq!(
            count(&db, &n("article_category")).await,
            0,
            "且分类已被 DELETE 清空"
        );
    }

    /// ADR-0003 验收 2：同一 (kind,id) 连续 upsert 两次不产生重复行。
    #[tokio::test]
    async fn upsert_is_idempotent() {
        let (db, _conn) = fixture().await;
        for _ in 0..2 {
            run_writes(&db, &sqls_for("T", "same"), true)
                .await
                .expect("幂等写入");
        }
        assert_eq!(count(&db, &n("articles WHERE id='course_same'")).await, 1);
        assert_eq!(
            count(&db, &n("article_category WHERE article_id='course_same'")).await,
            1,
            "整组替换 + 复合主键保证分类不翻倍"
        );
    }

    /// ADR-0003 验收 3：remove 的 4 条 DELETE 同事务，注入失败整体回滚。
    #[tokio::test]
    async fn remove_is_atomic() {
        let (db, conn) = fixture().await;
        run_writes(&db, &sqls_for("T", "gone"), true).await.unwrap();
        for sql in [
            "INSERT INTO article_relation (from_id,to_id,relation,sort_order) \
             VALUES ('course_gone','x','venue',0)",
            "INSERT INTO attachment (id, owner_id) VALUES ('a1','course_gone')",
            ABORT_DELETE_TRIGGER,
        ] {
            conn.execute_unprepared(sql).await.unwrap();
        }
        let err = run_writes(&db, &build_remove_sqls("course", "gone"), true).await;
        assert!(err.is_err(), "第 3 条 DELETE 被触发器中断");
        for (label, sql) in [
            ("主记录", "articles WHERE id='course_gone'"),
            ("分类", "article_category WHERE article_id='course_gone'"),
            ("关联", "article_relation WHERE from_id='course_gone'"),
            ("附件", "attachment WHERE owner_id='course_gone'"),
        ] {
            assert_eq!(count(&db, &n(sql)).await, 1, "{label} 在删除失败后必须完好");
        }
    }

    /// 公开入口端到端：store::upsert 走完「配置读 → 构造 SQL → 事务提交」。
    #[tokio::test]
    async fn public_upsert_commits_and_is_readable() {
        let (db, _conn) = fixture().await;
        crate::nl::schema::invalidate_schema_cache();
        let receipt = upsert(
            &db,
            "r2kind",
            "p1",
            &json!({ "title": "P" }),
            &plan(),
            &crate::audit::WriteCtx {
                tenant: "t_demo".into(),
                action: "UPSERT".into(),
                path: "/zb/api/v2/r2kind/p1".into(),
                source: "v2",
                ..Default::default()
            },
        )
        .await
        .expect("公开 upsert 成功");
        assert_eq!(receipt.affected.first().copied().unwrap_or(0), 1,
            "与重构前一致，返回 articles UPSERT 的影响行数");
        assert!(!receipt.operation_id.is_empty(), "R4：必须返回 operationId");
        assert_eq!(count(&db, &n("articles WHERE id='r2kind_p1'")).await, 1);
        assert_eq!(count(&db, &n("audit_log")).await, 1,
            "R4：领域审计与业务写入必须同事务落库");

        // AI 直写 adapter 用同一执行器：归因来源与 operationId 规则一致
        // （AI 路由当前未注册，故用执行器层测试覆盖这一支，而非伪造 HTTP 入口）。
        let ai_ctx = crate::audit::WriteCtx {
            tenant: "t_demo".into(),
            source: "ai",
            action: "AI.DRAFT".into(),
            path: "ai:AI.DRAFT".into(),
            actor: "AI 助手".into(),
            ..Default::default()
        };
        let ai = crate::content_write::execute(
            &db,
            &ai_ctx,
            vec![(
                "INSERT INTO articles (id, tenant_id, title, created_at, updated_at) \
                 VALUES ('ai_r4_1','t_demo','AI draft','t','t')".to_string(),
                vec![],
            )],
        )
        .await
        .expect("AI adapter 写入成功");
        let rows = db
            .query_all(
                "SELECT id, path FROM audit_log WHERE id = ?",
                vec![arg(&ai.operation_id)],
            )
            .await
            .expect("查审计行");
        assert_eq!(rows.len(), 1, "AI 写入也必须留一条领域审计");
    }
}
