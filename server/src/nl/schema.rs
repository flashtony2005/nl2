//! ext_json 字段元数据 —— 让 JSON 不再是黑盒。
//!
//! 背景（2026-11-09 19:43 用户要求）：`ext_json` 此前没有任何权威说明，
//! 实际写入 40+ 个键，`content_types.field_schema` 只声明 12~18 个，且
//! `title / summary / cover / sortOrder / lat / lng / price / address` 等键
//! 与 `articles` 列重复存了两份；`_v / legacyId / categoryName / validCoord`
//! 更是完全无解释。
//!
//! 本模块把「字段是什么」从代码里搬进 `field_def` 表，一行一个字段：
//!
//! ```text
//! kind        归属内容类型；`*` 表示所有类型共享（落 articles 列的通用字段）
//! field_key   对外字段名（ext_json 的键，或列的语义名）
//! label       中文标签        descr  这个字段到底是什么、从哪来
//! store       写入去向：column / ext / category / derived
//! column_name store=column 时的真实列名（如 featured_image）
//! value_type  值类型（string/int/number/bool/datetime/richtext/image/url/coords/json）
//! widget      后台控件（text/textarea/richtext/select/switch/image/coords/date）
//! options_ref 动态选项来源：`category:kcyylx` / `dict:xxx`
//! legacy_column  MySQL 原列名，迁移溯源
//! ```
//!
//! 真源是表，`data/nl.fields.json` 只在空库时自举；后台改标签/说明直接改表，
//! 重启不覆盖（`force=false`）。
//!
//! 写入侧由 [`plan_write`] 兜底：**不在元数据里的键一律拒绝进 ext_json**，
//! 派生字段拒绝写入，必填缺失直接报错 —— 这是防止 ext_json 退化成垃圾场的闸门。

use std::collections::HashMap;

use crate::cmsdb::{CmsDb, DbErr};
use sea_orm::Value as SqlValue;
use serde_json::{json, Map, Value};

/// 随包种子。编译期固化，部署不会因为漏拷 data 目录而丢定义。
const SEED: &str = include_str!("../../data/nl.fields.json");

/// 通用字段的 kind 占位符：`*` 对所有内容类型生效。
pub const COMMON_KIND: &str = "*";

use std::sync::{OnceLock, RwLock};

// ── 进程内 schema 缓存（审计 C5）──
// field_def 几乎只读，但此前 `full_schema` 会按 11 个 kind 各查一次库，
// `plan_write` / `category_fields` / 表单渲染又会重复查。这里按 kind 缓存，
// 任何写入（seed / update_field）后统一失效，避免后台改了标签却要重启才生效。
static DEF_CACHE: OnceLock<RwLock<HashMap<String, Vec<FieldDef>>>> = OnceLock::new();
static FULL_CACHE: OnceLock<RwLock<Option<Value>>> = OnceLock::new();

fn def_cache() -> &'static RwLock<HashMap<String, Vec<FieldDef>>> {
    DEF_CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}
fn full_cache() -> &'static RwLock<Option<Value>> {
    FULL_CACHE.get_or_init(|| RwLock::new(None))
}
/// 元数据写入后调用：`seed` / `update_field`（含 PUT /fields/{kind}/{key}）。
pub fn invalidate_schema_cache() {
    if let Ok(mut m) = def_cache().write() { m.clear(); }
    if let Ok(mut m) = full_cache().write() { *m = None; }
}

fn s(v: impl Into<String>) -> SqlValue {
    SqlValue::String(Some(v.into()))
}

/// 一行字段元数据。
#[derive(Debug, Clone)]
pub struct FieldDef {
    pub kind: String,
    pub key: String,
    pub label: String,
    pub descr: String,
    pub store: String,
    pub column: Option<String>,
    pub vtype: String,
    pub widget: String,
    pub group: String,
    pub required: bool,
    pub default: Option<Value>,
    pub placeholder: String,
    pub options: Value,
    pub options_ref: Option<String>,
    pub validate: Option<String>,
    pub legacy: Option<String>,
    pub sort: i64,
    pub enabled: bool,
}

impl FieldDef {
    /// 运行期视图：管理台按这个渲染表单，小程序按这个取展示字段。
    pub fn to_json(&self) -> Value {
        json!({
            "kind": self.kind,
            "key": self.key,
            "label": self.label,
            "desc": self.descr,
            "store": self.store,
            "column": self.column,
            "type": self.vtype,
            "widget": self.widget,
            "group": self.group,
            "required": self.required,
            "default": self.default,
            "placeholder": self.placeholder,
            "options": self.options,
            "optionsRef": self.options_ref,
            "validate": self.validate,
            "legacyColumn": self.legacy,
            "sortOrder": self.sort,
            "enabled": self.enabled,
        })
    }
}

fn opt_str(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).map(str::to_string)
}

fn parse_one(kind: &str, f: &Value, idx: usize) -> Option<FieldDef> {
    let key = f.get("key")?.as_str()?.trim().to_string();
    if key.is_empty() {
        return None;
    }
    Some(FieldDef {
        kind: kind.to_string(),
        key,
        label: f.get("label").and_then(Value::as_str).unwrap_or("").to_string(),
        descr: f.get("desc").and_then(Value::as_str).unwrap_or("").to_string(),
        store: f.get("store").and_then(Value::as_str).unwrap_or("ext").to_string(),
        column: opt_str(f.get("column")),
        vtype: f.get("type").and_then(Value::as_str).unwrap_or("string").to_string(),
        widget: f.get("widget").and_then(Value::as_str).unwrap_or("text").to_string(),
        group: f.get("group").and_then(Value::as_str).unwrap_or("main").to_string(),
        required: f.get("required").and_then(Value::as_bool).unwrap_or(false),
        default: f.get("default").cloned(),
        placeholder: f.get("placeholder").and_then(Value::as_str).unwrap_or("").to_string(),
        options: f.get("options").cloned().unwrap_or_else(|| json!([])),
        // 种子里两种写法都接受：optionsRef 优先，dict:[..] 兼容旧映射格式。
        options_ref: opt_str(f.get("optionsRef")).or_else(|| {
            f.get("dict")
                .and_then(Value::as_array)
                .and_then(|a| a.first())
                .and_then(Value::as_str)
                .map(|c| format!("dict:{c}"))
        }),
        validate: opt_str(f.get("validate")),
        legacy: opt_str(f.get("legacy")),
        // 数组顺序即展示顺序，步长 10 留出手工插入空间。
        sort: ((idx as i64) + 1) * 10,
        enabled: true,
    })
}

/// 展平种子文件为「通用 + 各类型专属」的一维清单。
pub fn parse_seed() -> Vec<FieldDef> {
    let raw: Value = serde_json::from_str(SEED).unwrap_or_else(|_| json!({}));
    let mut out = Vec::new();
    if let Some(list) = raw.get("common").and_then(Value::as_array) {
        for (i, f) in list.iter().enumerate() {
            if let Some(d) = parse_one(COMMON_KIND, f, i) {
                out.push(d);
            }
        }
    }
    if let Some(kinds) = raw.get("kinds").and_then(Value::as_object) {
        for (kind, def) in kinds {
            if let Some(list) = def.get("fields").and_then(Value::as_array) {
                for (i, f) in list.iter().enumerate() {
                    if let Some(d) = parse_one(kind, f, i) {
                        out.push(d);
                    }
                }
            }
        }
    }
    out
}

/// 从随包种子写入 `field_def`。`force=false` 只补缺失行，不覆盖后台改过的标签与说明。
pub async fn seed(db: &CmsDb, force: bool) -> Result<usize, String> {
    let defs = parse_seed();
    if defs.is_empty() {
        return Err("nl.fields.json 里没有任何字段定义".into());
    }
    let now = crate::db::now_iso();
    let tail = if force {
        "ON CONFLICT(tenant_id, kind, field_key) DO UPDATE SET \
         label=excluded.label, descr=excluded.descr, store=excluded.store, \
         column_name=excluded.column_name, value_type=excluded.value_type, \
         widget=excluded.widget, field_group=excluded.field_group, required=excluded.required, \
         default_value=excluded.default_value, placeholder=excluded.placeholder, \
         options=excluded.options, options_ref=excluded.options_ref, validate=excluded.validate, \
         legacy_column=excluded.legacy_column, sort_order=excluded.sort_order, \
         updated_at=excluded.updated_at"
    } else {
        "ON CONFLICT(tenant_id, kind, field_key) DO NOTHING"
    };
    let sql = format!(
        "INSERT INTO field_def \
         (id, tenant_id, kind, field_key, label, descr, store, column_name, value_type, widget, \
          field_group, required, default_value, placeholder, options, options_ref, validate, \
          legacy_column, sort_order, enabled, created_at, updated_at) \
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) {tail}"
    );
    for d in &defs {
        db.execute(
            &sql,
            vec![
                s(format!("{}:{}", d.kind, d.key)),
                s("t_demo"),
                s(d.kind.clone()),
                s(d.key.clone()),
                s(d.label.clone()),
                s(d.descr.clone()),
                s(d.store.clone()),
                d.column.clone().map(s).unwrap_or(SqlValue::String(None)),
                s(d.vtype.clone()),
                s(d.widget.clone()),
                s(d.group.clone()),
                SqlValue::BigInt(Some(if d.required { 1 } else { 0 })),
                d.default.as_ref().map(|v| s(v.to_string())).unwrap_or(SqlValue::String(None)),
                s(d.placeholder.clone()),
                s(d.options.to_string()),
                d.options_ref.clone().map(s).unwrap_or(SqlValue::String(None)),
                d.validate.clone().map(s).unwrap_or(SqlValue::String(None)),
                d.legacy.clone().map(s).unwrap_or(SqlValue::String(None)),
                SqlValue::BigInt(Some(d.sort)),
                SqlValue::BigInt(Some(1)),
                s(now.clone()),
                s(now.clone()),
            ],
        )
        .await
        .map_err(|e| format!("写入 field_def 失败：{e}"))?;
    }
    invalidate_schema_cache();
    Ok(defs.len())
}

/// 启动期保证表里有元数据；已有数据则完全不碰。
pub async fn ensure_seeded(db: &CmsDb) {
    let n = db
        .query_one("SELECT COUNT(*) AS n FROM field_def", vec![])
        .await
        .ok()
        .flatten()
        .and_then(|r| r.try_get::<i64>("", "n").ok())
        .unwrap_or(0);
    if n > 0 {
        return;
    }
    match seed(db, false).await {
        Ok(n) => eprintln!("[field_def] seeded {n} fields"),
        Err(e) => eprintln!("[field_def] 播种失败（不阻断启动）：{e}"),
    }
}

fn row_to_def(r: &crate::cmsdb::Row) -> FieldDef {
    let gs = |c: &str| r.try_get::<String>("", c).ok();
    let gi = |c: &str| r.try_get::<i64>("", c).ok().unwrap_or(0);
    FieldDef {
        kind: gs("kind").unwrap_or_default(),
        key: gs("field_key").unwrap_or_default(),
        label: gs("label").unwrap_or_default(),
        descr: gs("descr").unwrap_or_default(),
        store: gs("store").unwrap_or_else(|| "ext".into()),
        column: gs("column_name"),
        vtype: gs("value_type").unwrap_or_else(|| "string".into()),
        widget: gs("widget").unwrap_or_else(|| "text".into()),
        group: gs("field_group").unwrap_or_else(|| "main".into()),
        required: gi("required") != 0,
        default: gs("default_value").and_then(|v| serde_json::from_str(&v).ok()),
        placeholder: gs("placeholder").unwrap_or_default(),
        options: gs("options")
            .and_then(|v| serde_json::from_str(&v).ok())
            .unwrap_or_else(|| json!([])),
        options_ref: gs("options_ref"),
        validate: gs("validate"),
        legacy: gs("legacy_column"),
        sort: gi("sort_order"),
        enabled: gi("enabled") != 0,
    }
}

/// 读字段定义。
///
/// - `kind = None`：全量（含 `*`），供管理台的「字段字典」页与导出。
/// - `kind = Some(k)`：`*` 与该类型专属字段合并，按 sort_order 排序 ——
///   这就是渲染一个表单所需的最小集合。
pub async fn all(db: &CmsDb, kind: Option<&str>) -> Vec<FieldDef> {
    match try_all(db, kind).await {
        Ok(v) => v,
        Err(e) => {
            // 读路径可以降级为空（表单少几个字段好过整页 500），
            // 但写路径必须走 try_all —— 见 plan_write。
            eprintln!("[schema] field_def 查询失败，本次返回空 schema（kind={kind:?}）：{e}");
            Vec::new()
        }
    }
}

/// 与 [`all`] 相同，但查询失败返回 `Err`。
///
/// 写路径必须用它：空 schema 会让 `plan_write` 把所有键判为「未声明」而丢弃，
/// 最终把 `ext_json` 覆盖成 `{}` —— 一次数据库抖动就能批量清空专属字段。
pub async fn try_all(db: &CmsDb, kind: Option<&str>) -> Result<Vec<FieldDef>, DbErr> {
    let ck = kind.unwrap_or("__all__").to_string();
    if let Some(hit) = def_cache().read().ok().and_then(|m| m.get(&ck).cloned()) {
        return Ok(hit);
    }
    let (sql, params) = match kind {
        Some(k) => (
            // 排序键：sort_order → 通用字段优先 → 键名。
            // 通用字段（kind='*'，title/summary/content）与专属字段共用 10/20/30 这类
            // 位次，同值时让通用字段在前 —— 否则表单第一眼看到的是「运动类型」，
            // 而运营要先填的是标题。
            "SELECT * FROM field_def WHERE tenant_id = 't_demo' AND enabled = 1 \
             AND (kind = ? OR kind = '*') ORDER BY sort_order, (kind = '*') DESC, field_key",
            vec![s(k)],
        ),
        None => (
            "SELECT * FROM field_def WHERE tenant_id = 't_demo' ORDER BY kind, sort_order, field_key",
            vec![],
        ),
    };
    let rows = db.query_all(sql, params).await?;
    let out: Vec<FieldDef> = rows.iter().map(row_to_def).collect();
    if let Ok(mut m) = def_cache().write() {
        m.insert(ck, out.clone());
    }
    Ok(out)
}

/// 当前描述版本号：取已发布快照的最大版本，空库回落到 1。
///
/// 取代此前散落三处的硬编码（health=3 / /schema=2 / 种子=1）。
pub async fn schema_version(db: &CmsDb) -> i64 {
    match db
        .query_one(
            "SELECT MAX(version) AS v FROM content_type_versions WHERE tenant_id = 't_demo'",
            vec![],
        )
        .await
    {
        Ok(Some(r)) => r.try_get::<i64>("", "v").unwrap_or(1),
        _ => 1,
    }
}

/// 单个 kind 的完整渲染视图：类型信息 + 合并后的字段清单。
pub async fn kind_view(db: &CmsDb, kind: &str) -> Value {
    let meta = db
        .query_one(
            "SELECT label, tab_label, hint, icon FROM content_types WHERE kind = ? LIMIT 1",
            vec![s(kind)],
        )
        .await
        .ok()
        .flatten();
    let label = meta
        .as_ref()
        .and_then(|r| r.try_get::<String>("", "label").ok())
        .unwrap_or_else(|| kind.to_string());
    // tab_label 是「短名/主页区块标题」的候选；缺省回退 label。
    // 三端主页区块标题都从这里取，改 content_types.label 即全端同变。
    let tab_label = meta
        .as_ref()
        .and_then(|r| r.try_get::<String>("", "tab_label").ok())
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| label.clone());
    let hint = meta
        .as_ref()
        .and_then(|r| r.try_get::<String>("", "hint").ok())
        .unwrap_or_default();
    let fields = all(db, Some(kind)).await;
    json!({
        "kind": kind,
        "label": label,
        "tabLabel": tab_label,
        "hint": hint,
        "fieldCount": fields.len(),
        "fields": fields.iter().map(FieldDef::to_json).collect::<Vec<_>>(),
    })
}

/// 所有类型的 schema 快照（管理台一次拉全，小程序按需拉单个）。
///
/// R3（ADR-0002）：业务域清单来自 `content_types` 表经 `SchemaRegistry` 载入，
/// 内部域 `asset` 以 `enabled=0` 表达，不再靠这里的 `.filter(k != "asset")`；
/// 后台菜单（content.tsx）本来就从本端点取 kinds，新增域因此自动出现。
pub async fn full_schema(db: &CmsDb) -> Value {
    if let Some(hit) = full_cache().read().ok().and_then(|g| g.as_ref().cloned()) {
        return hit;
    }
    let kinds = crate::nl::registry::visible_kinds();
    let mut out = Vec::new();
    for k in kinds {
        out.push(kind_view(db, &k).await);
    }
    let ver = schema_version(db).await;
    let value = json!({
        "version": ver,
        "commonKind": COMMON_KIND,
        "kinds": out,
    });
    if let Ok(mut m) = full_cache().write() {
        *m = Some(value.clone());
    }
    value
}

/// 写入计划：清洗后的 ext_json + 被剔除的键 + 缺失的必填字段。
pub struct WritePlan {
    pub ext: Map<String, Value>,
    pub dropped: Vec<String>,
    pub missing: Vec<String>,
    /// `store = attachment` 的字段：整组替换 attachment 表（kind, url, name）
    pub attachments: Vec<(String, String, String)>,
    /// 本次是否显式传了附件字段。false 时**不动** attachment 表 ——
    /// 否则后台只改标题的整对象保存会把图集清空。
    pub touch_attachments: bool,
    /// `store = relation` 的字段：按 relation 分组整组替换 article_relation
    pub relations: Vec<(String, Vec<String>)>,
    /// 本次是否显式传了分类字段（store=category，或 `categories` 数组）。
    /// false 时**不动** article_category —— 分类表是「整组替换」语义，
    /// 保存时不带分类会把已有分类全删掉（改个标题就丢分类）。
    pub touch_categories: bool,
    /// 元数据读取失败等致命错误：非空时一律拒绝落库。
    /// 此前查询失败被降级为空 schema，导致所有键判为「未声明」而把 ext_json 写成 `{}`。
    pub error: Option<String>,
}

impl WritePlan {
    pub fn is_ok(&self) -> bool {
        self.error.is_none() && self.missing.is_empty()
    }

    /// 缺失必填时的可读报错。
    pub fn err_text(&self) -> String {
        if let Some(e) = &self.error {
            return e.clone();
        }
        format!("缺少必填字段：{}", self.missing.join("、"))
    }
}

/// 按元数据清洗一次写入。
///
/// 三条规则（顺序执行，任一不满足都不会让脏键落库）：
/// 1. `store = ext` 的键才进 ext_json，其余（column/category）只写列或分类表；
/// 2. `store = derived` 一律剔除，避免 `categoryName` 这类快照被手改后与分类表不一致；
/// 3. 元数据里没有的键直接丢弃并回传，调用方可据此发现「前端写了没人认识的字段」。
pub async fn plan_write(db: &CmsDb, kind: &str, data: &Value) -> WritePlan {
    // 写路径必须 fail-closed：元数据读不到就拒绝写，绝不降级成「空契约」。
    let defs = match try_all(db, Some(kind)).await {
        Ok(d) => d,
        Err(e) => {
            return WritePlan {
                ext: Map::new(),
                dropped: Vec::new(),
                missing: Vec::new(),
                attachments: Vec::new(),
                touch_attachments: false,
                relations: Vec::new(),
                touch_categories: false,
                error: Some(format!("字段元数据读取失败，拒绝写入：{e}")),
            }
        }
    };
    let by_key: HashMap<&str, &FieldDef> = defs.iter().map(|d| (d.key.as_str(), d)).collect();

    let mut ext = Map::new();
    let mut dropped = Vec::new();
    let mut attachments: Vec<(String, String, String)> = Vec::new();
    let mut touch_attachments = false;
    let mut relations: Vec<(String, Vec<String>)> = Vec::new();
    let mut touch_categories = false;
    if let Some(obj) = data.as_object() {
        for (k, v) in obj {
            match by_key.get(k.as_str()) {
                Some(d) if d.store == "ext" => {
                    ext.insert(k.clone(), v.clone());
                }
                Some(d) if d.store == "attachment" => {
                    touch_attachments = true;
                    collect_attachments(v, &mut attachments);
                }
                Some(d) if d.store == "relation" => {
                    let rel = d
                        .options_ref
                        .as_deref()
                        .unwrap_or("")
                        .strip_prefix("relation:")
                        .unwrap_or(d.key.as_str())
                        .to_string();
                    relations.push((rel, collect_ids(v)));
                }
                // 分类字段：写 article_category，不进 ext_json。
                // 记下「这次确实传了」，只有 true 才允许整组替换分类。
                Some(d) if d.store == "category" => {
                    touch_categories = true;
                }
                // 其余列字段：走各自的写入路径，不重复存 JSON
                Some(_) => {}
                None => dropped.push(k.clone()),
            }
        }
    }
    // `categories` 数组是分类的另一种传法（整体替换），同样视为显式意图
    if data.get("categories").map(|v| v.is_array()).unwrap_or(false) {
        touch_categories = true;
    }

    let mut missing = Vec::new();
    for d in &defs {
        if !d.required {
            continue;
        }
        let empty = match data.get(&d.key) {
            None | Some(Value::Null) => true,
            Some(Value::String(x)) => x.trim().is_empty(),
            Some(Value::Array(a)) => a.is_empty(),
            _ => false,
        };
        if empty {
            missing.push(d.key.clone());
        }
    }

    WritePlan {
        ext, dropped, missing, attachments, touch_attachments, relations, touch_categories, error: None,
    }
}

/// 附件字段的值：字符串数组、对象数组（{url,kind,name}）或单个字符串都接受。
fn collect_attachments(v: &Value, out: &mut Vec<(String, String, String)>) {
    fn one(x: &Value, out: &mut Vec<(String, String, String)>) {
        if let Some(s) = x.as_str() {
            if !s.trim().is_empty() {
                out.push(("image".into(), s.to_string(), String::new()));
            }
            return;
        }
        if let Some(o) = x.as_object() {
            let url = o.get("url").and_then(Value::as_str).unwrap_or("");
            if !url.trim().is_empty() {
                out.push((
                    o.get("kind").and_then(Value::as_str).unwrap_or("image").to_string(),
                    url.to_string(),
                    o.get("name").and_then(Value::as_str).unwrap_or("").to_string(),
                ));
            }
        }
    }
    match v {
        Value::Array(a) => a.iter().for_each(|x| one(x, out)),
        _ => one(v, out),
    }
}

/// 关联字段的值：id 数组、{id} 对象数组或单个 id。
fn collect_ids(v: &Value) -> Vec<String> {
    fn one(x: &Value, out: &mut Vec<String>) {
        let id = x
            .as_str()
            .map(|s| s.to_string())
            .or_else(|| {
                x.as_object()
                    .and_then(|o| o.get("id").or_else(|| o.get("articleId")))
                    .and_then(Value::as_str)
                    .map(|s| s.to_string())
            })
            .unwrap_or_default();
        let id = id.trim();
        if !id.is_empty() {
            out.push(id.to_string());
        }
    }
    let mut out = Vec::new();
    match v {
        Value::Array(a) => a.iter().for_each(|x| one(x, &mut out)),
        _ => one(v, &mut out),
    }
    out
}

/// 某类型的「分类型字段」：字段名 → 分类维度（`options_ref` 去掉 `category:` 前缀）。
///
/// 用于把旧参数（`?slotType=02` / `?sportType=01` / `?classType=03`）翻译成
/// `article_category` 查询 —— 这些键已经从 ext_json 移入分类表，不能再按 JSON 等值匹配。
///
/// 返回顺序即字段声明顺序，第一个通常就是主分类（如 course.category）。
pub async fn category_fields(db: &CmsDb, kind: &str) -> Vec<(String, String)> {
    all(db, Some(kind))
        .await
        .into_iter()
        .filter(|d| d.store == "category")
        .filter_map(|d| {
            let scope = d
                .options_ref
                .as_deref()
                .and_then(|r| r.strip_prefix("category:"))
                .map(str::to_string)?;
            Some((d.key, scope))
        })
        .collect()
}

/// 后台改单个字段的元数据（标签 / 说明 / 必填 / 排序）。
///
/// 只允许改「描述性」属性，不允许改 `store` 与 `field_key` —— 那会让已有数据的
/// 落库位置与 JSON 键名瞬间失配，属于结构性变更，必须走迁移。
pub async fn update_field(
    db: &CmsDb,
    kind: &str,
    key: &str,
    patch: &Value,
) -> Result<Value, String> {
    let cur = db
        .query_one(
            "SELECT * FROM field_def WHERE tenant_id = 't_demo' AND kind = ? AND field_key = ? LIMIT 1",
            vec![s(kind), s(key)],
        )
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("未定义的字段：{kind}.{key}"))?;
    let mut d = row_to_def(&cur);

    if let Some(p) = patch.as_object() {
        if let Some(v) = p.get("label").and_then(Value::as_str) {
            d.label = v.to_string();
        }
        if let Some(v) = p.get("desc").and_then(Value::as_str) {
            d.descr = v.to_string();
        }
        if let Some(v) = p.get("placeholder").and_then(Value::as_str) {
            d.placeholder = v.to_string();
        }
        if let Some(v) = p.get("required").and_then(Value::as_bool) {
            d.required = v;
        }
        if let Some(v) = p.get("group").and_then(Value::as_str) {
            d.group = v.to_string();
        }
        if let Some(v) = p.get("widget").and_then(Value::as_str) {
            d.widget = v.to_string();
        }
        if let Some(v) = p.get("sortOrder").and_then(Value::as_i64) {
            d.sort = v;
        }
        if let Some(v) = p.get("enabled").and_then(Value::as_bool) {
            d.enabled = v;
        }
        if let Some(v) = p.get("options") {
            d.options = v.clone();
        }
    }

    db.execute(
        "UPDATE field_def SET label=?, descr=?, placeholder=?, required=?, field_group=?, \
         widget=?, sort_order=?, enabled=?, options=?, updated_at=? \
         WHERE tenant_id = 't_demo' AND kind = ? AND field_key = ?",
        vec![
            s(d.label.clone()),
            s(d.descr.clone()),
            s(d.placeholder.clone()),
            SqlValue::BigInt(Some(if d.required { 1 } else { 0 })),
            s(d.group.clone()),
            s(d.widget.clone()),
            SqlValue::BigInt(Some(d.sort)),
            SqlValue::BigInt(Some(if d.enabled { 1 } else { 0 })),
            s(d.options.to_string()),
            s(crate::db::now_iso()),
            s(kind),
            s(key),
        ],
    )
    .await
    .map_err(|e| e.to_string())?;
    invalidate_schema_cache();
    Ok(d.to_json())
}
