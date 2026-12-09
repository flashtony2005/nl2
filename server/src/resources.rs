//! 统一资源网关：固定白名单表上的 CRUD（Phase 1）。
//!
//! - 表白名单固定（TD-1 固定表结构，拒绝动态建模）；列以 `TableDef` 声明为准，
//!   启动时用 `PRAGMA table_info` 校验并**自动补齐漏登记的列**（见 hydrate_columns），
//!   避免「加了列但忘了登记 → 前端静默拿不到数据」；
//! - 每张表绑定权限前缀，动作 → 权限码：
//!   list/get → `{prefix}.view`、create → `.create`、update → `.update`、
//!   delete → `.delete`；可用 *_perm 覆盖（media 上传、automation 开关、
//!   approvals 裁决等特殊语义动作）；
//! - SQL 列 snake_case ↔ JSON camelCase 由 ColDef 映射；
//! - 数组/对象字段以 JSON 字符串落 TEXT 列，读出时还原。

use axum::{extract::{Path, Query, State}, http::{header::HeaderName, HeaderValue}, Json};
use sea_orm::{Statement, Value as SqlValue};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use uuid::Uuid;

use crate::{
    auth::{ensure, Auth},
    db::now_iso,
    error::{ok, ok_list, ApiError, ApiResult},
    state::AppState,
};

/// 列类型（对齐 DDL）
#[derive(Clone, Copy)]
#[allow(dead_code)]
pub enum Col {
    /// 非空 TEXT；数组/对象自动 JSON 序列化
    Text,
    /// 可空 TEXT（None → JSON null）
    TextNull,
    Real,
    Int,
    /// INTEGER 0/1 ↔ JSON bool
    Bool,
    /// 保密值（如 API Key）：可写，读出恒为 "configured" 占位
    Secret,
    /// 只读（可空 TEXT）：可读，不可写。
    ///
    /// 用于**审计型**列，比如 `members.first_touch_article_id` —— 归因结论
    /// 一旦能被后台随手改写，就失去了「当初真实发生了什么」的意义。
    /// 与 Secret 正好相反：Secret 是能写不能读，ReadOnly 是能读不能写。
    ReadOnly,
}

#[derive(Clone, Copy)]
pub struct ColDef {
    pub sql: &'static str,
    pub json: &'static str,
    pub kind: Col,
}

/// 启动时从真实表结构推导出的「漏登记列」，按表 key 缓存。
///
/// 为什么不直接拿 PRAGMA 结果取代 TableDef：声明还带着 camelCase 映射、
/// Secret / ReadOnly 这类**语义**，PRAGMA 只给得出列名和 SQLite 类型。
/// 所以静态声明依旧是真源，PRAGMA 只负责兜底：缺的列自动可读并告警。
static AUTO_COLS: OnceLock<HashMap<&'static str, Vec<ColDef>>> = OnceLock::new();

fn snake_to_camel(s: &str) -> String {
    let mut out = String::new();
    let mut upper = false;
    for ch in s.chars() {
        if ch == '_' {
            upper = true;
        } else if upper {
            out.extend(ch.to_uppercase());
            upper = false;
        } else {
            out.push(ch);
        }
    }
    out
}

/// 启动期列校验：用 `PRAGMA table_info` 与白名单声明对账。
///
/// - 表里有、声明里没有 → 自动补齐为可读列（TEXT 补成 ReadOnly，数值列按类型），
///   并打 WARN；前端不会再「保存成功但字段不见了」。
/// - 声明里有、表里没有 → 打 WARN（DDL 与迁移版本不一致，SQL 会报错）。
/// - PRAGMA 读不到（远端后端/权限限制）→ 静默跳过，退化为静态声明。
pub async fn hydrate_columns(db: &crate::cmsdb::CmsDb) {
    const IMPLICIT: &[&str] = &["id", "tenant_id", "created_at", "updated_at"];
    let mut map: HashMap<&'static str, Vec<ColDef>> = HashMap::new();
    for d in TABLES {
        // R3（ADR-0002）：物理列清单统一由 SchemaRegistry 读 PRAGMA 并缓存，
        // 不再在网关里另起一套表结构查询，避免两处对账逻辑分叉。
        let actual: Vec<(String, String)> =
            crate::nl::registry::pragma_columns(db, d.table).await;
        if actual.is_empty() {
            continue;
        }
        let declared: HashSet<&str> = d.columns.iter().map(|c| c.sql).collect();
        let actual_names: HashSet<&str> = actual.iter().map(|(n, _)| n.as_str()).collect();
        for c in d.columns {
            if !actual_names.contains(c.sql) {
                eprintln!(
                    "[resources] WARN {}.{} 已声明但表中不存在（迁移落后？）",
                    d.table, c.sql
                );
            }
        }
        let mut extra = Vec::new();
        for (name, ty) in actual {
            if IMPLICIT.contains(&name.as_str()) || declared.contains(name.as_str()) {
                continue;
            }
            let kind = if ty.contains("INT") {
                Col::Int
            } else if ty.contains("REAL") || ty.contains("FLOA") || ty.contains("NUM") || ty.contains("DOUB") {
                Col::Real
            } else {
                // 未知列默认只读：自动放行写入比漏读更危险
                Col::ReadOnly
            };
            let json = snake_to_camel(&name);
            eprintln!(
                "[resources] WARN {}.{} 未在 TableDef 登记，已自动补齐为可读列（{json}）；如需写入请显式声明",
                d.table, name
            );
            extra.push(ColDef {
                sql: Box::leak(name.into_boxed_str()),
                json: Box::leak(json.into_boxed_str()),
                kind,
            });
        }
        map.insert(d.key, extra);
    }
    let _ = AUTO_COLS.set(map);
}

/// 当前生效列 = 静态声明 ⊕ 自动补齐列。
fn cols(d: &TableDef) -> Vec<ColDef> {
    let mut out = d.columns.to_vec();
    if let Some(extra) = AUTO_COLS.get().and_then(|m| m.get(d.key)) {
        out.extend(extra.iter().copied());
    }
    out
}

macro_rules! cols {
    ($(($sql:expr, $json:expr, $kind:expr)),+ $(,)?) => {
        &[$(ColDef { sql: $sql, json: $json, kind: $kind }),+]
    };
}
pub struct TableDef {
    pub key: &'static str,
    pub table: &'static str,
    pub perm_prefix: &'static str,
    pub create_perm: Option<&'static str>,
    pub update_perm: Option<&'static str>,
    pub delete_perm: Option<&'static str>,
    pub columns: &'static [ColDef],
}

pub static TABLES: &[TableDef] = &[
    // ── Content ──
    TableDef {
        key: "articles", table: "articles", perm_prefix: "content.articles",
        create_perm: None, update_perm: None, delete_perm: None,
        columns: cols![
            ("title","title",Col::Text),("slug","slug",Col::Text),
            ("summary","summary",Col::Text),
            ("content","content",Col::Text),("status","status",Col::Text),
            ("author","author",Col::Text),("tags","tags",Col::Text),
            ("featured_image","featuredImage",Col::TextNull),
            ("published_at","publishedAt",Col::TextNull),
            ("meta_title","metaTitle",Col::TextNull),
            ("meta_description","metaDescription",Col::TextNull),
            ("featured","featured",Col::Bool),
            ("scheduled_at","scheduledAt",Col::TextNull),
            ("canonical_url","canonicalUrl",Col::TextNull),
            // 付费墙/可见性（回归修复：曾在此重构中丢失，致后台无法设置售卖分级）
            ("visibility","visibility",Col::Text),
            ("locale","locale",Col::Text),
            ("paid_level","paidLevel",Col::Int),
            ("price_points","pricePoints",Col::Int),
            // 内容类型（迁移 0011）：post = 文章，problem = 问题页。
            // 必须登记进 TableDef —— 历史教训：漏列会让通用网关**静默丢弃**
            // 该字段（articles 的 visibility/paid_level 就这么丢过一次），
            // 表现为「后台保存成功但字段不变」，极难排查。
            ("kind","kind",Col::Text),
            // 统一内容模型（迁移 0020）：marker / route 的专属属性放 ext_json，
            // 图集放 gallery，首页露出与排序放 is_home / home_slot / sort_order。
            // 这几列必须登记，否则通用网关会静默丢弃 —— 与上面 kind 同一个坑。
            ("ext_json","extJson",Col::Text),
            ("gallery","gallery",Col::Text),
            ("sort_order","sortOrder",Col::Int),
            ("is_home","isHome",Col::Bool),
            ("home_slot","homeSlot",Col::Text),
        ],
    },
    // 独立 Tag 管理：描述/封面/SEO 字段，供内容组织专业化（P3 中优先级）
    TableDef {
        key: "media", table: "media_items", perm_prefix: "content.media",
        create_perm: Some("content.media.upload"), update_perm: None,
        delete_perm: Some("content.media.delete"),
        columns: cols![
            ("name","name",Col::Text),
            ("url","url",Col::Text),
            ("size","sizeKb",Col::Int),
            ("kind","type",Col::Text),
            ("thumbnail","thumbnail",Col::TextNull),
            ("large","large",Col::TextNull),
            ("width","width",Col::Int),
            ("height","height",Col::Int),
            ("srcset","srcset",Col::TextNull),
        ],
    },
    // ── Business ──
    // ── AI ──
    // ── Automation ──
    // ── P4 商业层资源（Admin CRUD 网关）──
    // 邀请码：额度制（used 由注册核销自动 +1，后台只配 code/quota/有效期/启停）
    // 兑换码：一次性核销（kind: points=充积分 / plan_days=会员天数）；
    // used_by/used_at 由会员兑换时后端写入，后台只管 code/kind/value。
    // 订单：人工确认收款的管理视图（列表/备注改写走网关；真正的「确认收款」
    // 发货走专用路由 /api/admin/orders/{id}/confirm，含原子防重与邀请奖励）。
    // 积分流水：审计只读面（发放/扣减一律走后端逻辑或 Owner 手工调账）
    // 订阅实例（阶段 1）：Stripe 订阅在本地的事实源。
    // **只读面** —— 写入只由 webhook 状态机与调度器完成。后台改这里没有意义：
    // 下次 Stripe 事件一到就会被覆盖，而在两次事件之间，被改过的本地状态会
    // 让「谁在第几天到期」这件事看起来是对的、实际是错的。要改订阅请去 Stripe。
    // ── 首页区块：独立 CMS 资源（关于 / 组织 / 实验 / Web3）──
    // 由后台「设置 → 站点外观 → 首页区块」维护；公开站点经 /api/public/sections 消费。
    // body 为 JSON 文本列（数组/对象自动序列化还原）。
    // ── 导航与页脚链接（site 域）：后台列表/增删改/启停走通用网关。
    //    公开站点经 /api/public/nav 消费（仅 enabled，按 sort，已分组）。
    //    注意：通用 list 按 updated_at DESC 返回，管理页前端按 sort 重排。
    // ── 主页置顶文章（site 域）：指定「哪几篇上主页、顺序、置顶」。
    //    公开站点经 /api/public/home-pins?slot=writing 消费（JOIN articles）。
    // ── SEO（P0-1：重定向 + 404 监控，对标 Rank Math）──
    // perm_prefix 用新码 content.seo：它不属于内容生产（文章/标签）也不属于商业层，
    // 而是站点的**入口资产治理**。放进 content.* 会让「内容运营」与「URL 资产」混在一个权限口上。
    // ── Smart Links（P0-4：点链接自动打标签）──
    // 与 redirects 同属 content.seo：两者都是「站点的入口资产」而非内容本身。
    // 放在这里而不是新开 perm_prefix，是因为能用它的人本来就是同一批
    // （做 SEO / 增长的人），多开一个权限码只会让矩阵变长而不增加控制力。

    // ── P3：旧导览领域表（已下线，仅保留分类与映射写口） ─────────────────────────────────────────────
    // 注意：景点与线路**不再**有独立白名单 —— 它们统一存 articles，
    // 由 `kind=marker / kind=route` 过滤（见 articles 的 TableDef）。
    // 曾经的 nl-markers / nl-routes 入口已删除：留着会出现两条写入路径，
    // 而 H5 只读 articles，等于让后台改动能「保存成功但不生效」。
    // 频道与栏目是真正的分类维度（tree / 排序 / 图标），保留独立表。
    TableDef {
        key: "nl-categories", table: "category", perm_prefix: "nl.categories",
        create_perm: None, update_perm: None, delete_perm: None,
        columns: cols![
            ("title","title",Col::Text), ("pid","pid",Col::Int),
            ("order_number","orderNumber",Col::Int), ("icon","icon",Col::Text),
        ],
    },
    // ── P3.3：文章 ↔ 栏目映射 ────────────────────────────────────
    // H5 的资讯分组读的就是这张表（/zb/api/web/articleCategoryMapping/{cid}）。
    // 以前没有网关条目，后台「文章选栏目」只能直连数据库 —— 现在把写口补齐。
    TableDef {
        key: "nl-article-category", table: "article_category",
        perm_prefix: "nl.categories",
        create_perm: None, update_perm: None, delete_perm: None,
        columns: cols![
            // 列在 DDL 里是 INTEGER（历史文章 id 是数字），但统一内容模型下
            // 新文章 id 是 uuid 字符串。SQLite 的列亲和性允许两者共存，
            // 所以这里按 TEXT 登记，读出时旧值也能以字符串形式拿回来。
            ("article_id","articleId",Col::Text),
            ("category_id","categoryId",Col::Text),
            ("order_num","orderNum",Col::Int),
        ],
    },
];

fn def(key: &str) -> Result<&'static TableDef, ApiError> {
    TABLES
        .iter()
        .find(|t| t.key == key)
        .ok_or_else(|| ApiError::not_found(format!("未知资源：{key}")))
}

/// R4：通用网关写 articles 时使用的归因上下文（与 v2 / ai 共用同一审计表）。
fn write_ctx(auth: &Auth, action: &str, path: String) -> crate::audit::WriteCtx {
    crate::audit::WriteCtx {
        actor: auth.0.username.clone(),
        role: auth.0.role.clone(),
        tenant: auth.0.tenant.clone(),
        source: "gateway",
        action: action.into(),
        path,
        request_id: String::new(),
    }
}

/// R4：operationId 只走响应头，不碰 JSON 信封（12 端点基线保持 0 差异）。
fn with_operation_id(mut resp: axum::response::Response, op_id: &str) -> axum::response::Response {
    if let Ok(v) = HeaderValue::from_str(op_id) {
        resp.headers_mut()
            .insert(HeaderName::from_static("x-operation-id"), v);
    }
    resp
}


fn sval(s: String) -> SqlValue {
    SqlValue::String(Some(s))
}

/// JSON 值 → SQL 参数（数组/对象序列化为 JSON 字符串）
fn to_param(v: &Value, col: Col) -> SqlValue {
    match (v, col) {
        (Value::Null, _) => SqlValue::String(None),
        (_, Col::Real) => SqlValue::Double(Some(v.as_f64().unwrap_or(0.0))),
        (_, Col::Int) => SqlValue::BigInt(Some(v.as_i64().unwrap_or(0))),
        (_, Col::Bool) => SqlValue::BigInt(Some(i64::from(v.as_bool().unwrap_or(false)))),
        (Value::String(s), _) => sval(s.clone()),
        (Value::Bool(b), _) => SqlValue::BigInt(Some(if *b { 1 } else { 0 })),
        (Value::Number(n), _) => SqlValue::Double(Some(n.as_f64().unwrap_or(0.0))),
        (other, _) => sval(other.to_string()),
    }
}

/// 收集 body 里出现的**只读列**（用于写入前拒绝，而不是静默忽略）。
///
/// 为什么不静默跳过：本项目已经因为「静默忽略」栽过 —— 手写 DTO 缺
/// `rename_all` 时前端传的键被无声丢弃，调用方以为写成功了。

/// 「审计只读面」哨兵：`*_perm` 以 `.never` 结尾表示该动作**对所有角色**关闭，
/// 包括 Owner。
///
/// 为什么不能只靠一个"不存在的权限码"：Owner 的权限是通配 `"*"`，而
/// `perm_matches` 里 `g == "*"` 会命中任何权限码 —— 也就是说，
/// 用「授一个永不存在的码」来表达"禁止写入"**对 Owner 完全无效**。
/// 这个假的安全感此前一直存在于 `orders` / `points_ledger` 上：
/// 定义写着 `.never`，实际上 Owner 仍可 POST 进去。
/// 所以判定必须**放在权限校验之前**，与权限体系无关。
///
/// 这些表由后端流程写入（webhook 状态机、发货链路、调账）。从后台直接改，
/// 本地状态就与真相源（Stripe / 账目）不一致了 —— 而在下一次事件把它覆盖
/// 之前，被改过的值看起来完全正常。
fn deny_if_audit_only(perm: Option<&str>) -> Result<(), ApiError> {
    match perm {
        Some(p) if p.ends_with(".never") => Err(ApiError::locked(
            "该资源是审计只读面（由后端流程写入），不支持从后台修改",
        )),
        _ => Ok(()),
    }
}

/// 对只读列必须**显式报错并点名**，否则「改了没生效」会变成排查不出来的悬案。
fn readonly_hits(d: &TableDef, body: &Value) -> Vec<&'static str> {
    cols(d)
        .iter()
        .filter(|c| matches!(c.kind, Col::ReadOnly))
        .filter(|c| body.get(c.json).map(|v| !v.is_null()).unwrap_or(false))
        .map(|c| c.json)
        .collect()
}

/// TEXT 列值 → JSON（尝试还原数组/对象，失败则原样字符串）
fn from_text(s: String) -> Value {
    let t = s.trim();
    if (t.starts_with('[') && t.ends_with(']')) || (t.starts_with('{') && t.ends_with('}')) {
        if let Ok(v) = serde_json::from_str::<Value>(t) {
            return v;
        }
    }
    Value::String(s)
}

async fn fetch_row(
    st: &AppState,
    d: &TableDef,
    id: &str,
) -> Result<Option<Map<String, Value>>, ApiError> {
    let col_sql = cols(d).iter().map(|c| c.sql.to_string()).collect::<Vec<_>>().join(", ");
    let sql = format!(
        "SELECT id, tenant_id, {}, created_at, updated_at FROM {} WHERE id = ? AND tenant_id = ? LIMIT 1",
        col_sql, d.table
    );
    let res = st
        .db
        .query_one_statement(Statement::from_sql_and_values(
            sea_orm::DatabaseBackend::Sqlite,
            sql,
            vec![sval(id.into()), sval(st.tenant.clone())],
        ))
        .await
        .map_err(|e| ApiError::bad(format!("查询失败：{e}")))?;
    match res {
        None => Ok(None),
        Some(r) => {
            let v = row_to_json(d, &r)?;
            Ok(v.as_object().cloned())
        }
    }
}

fn row_to_json(d: &TableDef, r: &crate::cmsdb::Row) -> Result<Value, ApiError> {
    fn internal(e: impl std::fmt::Display) -> ApiError {
        ApiError::bad(format!("行解析失败：{e}"))
    }
    let mut m = Map::new();
    m.insert("id".into(), Value::String(r.try_get("", "id").map_err(internal)?));
    for c in cols(d) {
        let v = match c.kind {
            Col::Text => from_text(r.try_get::<String>("", c.sql).unwrap_or_default()),
            // NULL → 键省略（与前端 optional 字段语义一致）
            Col::TextNull => match r.try_get::<Option<String>>("", c.sql) {
                Ok(Some(raw)) => from_text(raw),
                _ => continue,
            },
            // 只读列 = 「可空 TEXT」的读出语义，差别只在写入侧被拒
            Col::ReadOnly => match r.try_get::<Option<String>>("", c.sql) {
                Ok(Some(raw)) if !raw.is_empty() => from_text(raw),
                _ => continue,
            },
            Col::Real => Value::from(r.try_get::<f64>("", c.sql).unwrap_or(0.0)),
            Col::Int => Value::from(r.try_get::<i64>("", c.sql).unwrap_or(0)),
            Col::Bool => Value::Bool(r.try_get::<i64>("", c.sql).unwrap_or(0) != 0),
            // 保密列不回显明文
            Col::Secret => match r.try_get::<Option<String>>("", c.sql) {
                Ok(Some(raw)) if !raw.is_empty() => Value::String("configured".into()),
                _ => continue,
            },
        };
        m.insert(c.json.to_string(), v);
    }
    m.insert(
        "createdAt".into(),
        Value::String(r.try_get("", "created_at").map_err(internal)?),
    );
    m.insert(
        "updatedAt".into(),
        Value::String(r.try_get("", "updated_at").map_err(internal)?),
    );
    Ok(Value::Object(m))
}

// ── Handlers ──

/// GET /api/{table}?col=value（白名单列等值过滤，供徽标/页签使用）
pub async fn list(
    State(st): State<AppState>,
    auth: Auth,
    Path(key): Path<String>,
    Query(filters): Query<std::collections::HashMap<String, String>>,
) -> ApiResult {
    let d = def(&key)?;
    ensure(&auth, &format!("{}.view", d.perm_prefix))?;
    // 分页参数从过滤字典剥离（page 1 起；pageSize 上限 200）
    let mut filters = filters;
    let page = filters.remove("page").and_then(|v| v.parse::<u64>().ok());
    let page_size = filters.remove("pageSize").and_then(|v| v.parse::<u64>().ok());

    let mut where_clauses = vec!["tenant_id = ?".to_string()];
    let mut vals: Vec<SqlValue> = vec![sval(st.tenant.clone())];
    let effective = cols(d);
    for (k, v) in &filters {
        if let Some(c) = effective.iter().find(|c| c.json == *k) {
            where_clauses.push(format!("{} = ?", c.sql));
            vals.push(to_param(&Value::String(v.clone()), c.kind));
        }
    }
    let col_sql = effective.iter().map(|c| c.sql.to_string()).collect::<Vec<_>>().join(", ");
    let where_sql = where_clauses.join(" AND ");

    // 真实总数（与过滤条件一致）；未分页时 total == items.len()，向后兼容
    let count_sql = format!("SELECT COUNT(*) AS cnt FROM {} WHERE {}", d.table, where_sql);
    let cnt_row = st
        .db
        .query_one_statement(Statement::from_sql_and_values(
            sea_orm::DatabaseBackend::Sqlite,
            count_sql,
            vals.clone(),
        ))
        .await
        .map_err(|e| ApiError::bad(format!("查询失败：{e}")))?;
    let total: i64 = cnt_row
        .and_then(|r| r.try_get::<i64>("", "cnt").ok())
        .unwrap_or(0);

    // 未传分页参数时保持全量返回（兼容客户端搜索/过滤模式）
    let (limit_sql, extra_vals) = match (page, page_size) {
        (Some(p), Some(sz)) => {
            let sz = sz.clamp(1, 200).max(1) as i64;
            let p = p.max(1) as i64;
            (
                " LIMIT ? OFFSET ?".to_string(),
                vec![
                    to_param(&Value::from(sz), Col::Int),
                    to_param(&Value::from((p - 1) * sz), Col::Int),
                ],
            )
        }
        _ => (String::new(), Vec::new()),
    };

    let sql = format!(
        "SELECT id, tenant_id, {}, created_at, updated_at FROM {} WHERE {} ORDER BY updated_at DESC{}",
        col_sql, d.table, where_sql, limit_sql
    );
    vals.extend(extra_vals);
    let rows = st
        .db
        .query_all_statement(Statement::from_sql_and_values(
            sea_orm::DatabaseBackend::Sqlite,
            sql,
            vals,
        ))
        .await
        .map_err(|e| ApiError::bad(format!("查询失败：{e}")))?;
    let items: Vec<Value> = rows.iter().map(|r| row_to_json(d, r)).collect::<Result<_, _>>()?;
    ok_list(items, total as usize)
}

/// GET /api/{table}/{id}
pub async fn get_one(
    State(st): State<AppState>,
    auth: Auth,
    Path((key, id)): Path<(String, String)>,
) -> ApiResult {
    let d = def(&key)?;
    ensure(&auth, &format!("{}.view", d.perm_prefix))?;
    let row = fetch_row(&st, d, &id).await?;
    match row {
        Some(m) => ok(Value::Object(m)),
        None => Err(ApiError::not_found("记录不存在")),
    }
}

/// POST /api/{table}
pub async fn create(
    State(st): State<AppState>,
    auth: Auth,
    Path(key): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    let d = def(&key)?;
    deny_if_audit_only(d.create_perm)?;
    ensure(&auth, d.create_perm.unwrap_or(&format!("{}.create", d.perm_prefix)))?;
    let ro = readonly_hits(d, &body);
    if !ro.is_empty() {
        return Err(ApiError::bad(format!("{} 为只读字段，不可写入", ro.join("、"))));
    }
    let id = Uuid::new_v4().to_string();
    let now = now_iso();

    let mut ins_cols: Vec<&str> = vec!["id", "tenant_id"];
    let mut vals: Vec<SqlValue> = vec![
        sval(id.clone()),
        sval(auth.0.tenant.clone()),
    ];
    for c in cols(d) {
        if let Some(v) = body.get(c.json) {
            if !v.is_null() {
                ins_cols.push(c.sql);
                vals.push(to_param(v, c.kind));
            }
        }
    }
    ins_cols.push("created_at");
    vals.push(sval(now.clone()));
    ins_cols.push("updated_at");
    vals.push(sval(now));

    let placeholders = vec!["?"; ins_cols.len()].join(", ");
    let sql = format!(
        "INSERT INTO {} ({}) VALUES ({})",
        d.table,
        ins_cols.join(", "),
        placeholders
    );
    if d.key == "articles" {
        // R4：articles 的写入统一走 ContentService（同一事务 + 领域审计 + operationId）。
        // SQL 仍由本入口构造，保持网关的列白名单/类型转换语义不变。
        let ctx = write_ctx(&auth, "CREATE", format!("/api/{key}"));
        let receipt = crate::content_write::execute(&st.db, &ctx, vec![(sql, vals)])
            .await
            .map_err(|e| ApiError::bad(format!("创建失败：{e}")))?;
        return match fetch_row(&st, d, &id).await? {
            Some(m) => Ok(with_operation_id(ok(Value::Object(m))?, &receipt.operation_id)),
            None => Err(ApiError::bad("创建后读取失败")),
        };
    }
    st.db
        .execute_statement(Statement::from_sql_and_values(sea_orm::DatabaseBackend::Sqlite, sql, vals))
        .await
        .map_err(|e| ApiError::bad(format!("创建失败：{e}")))?;

    match fetch_row(&st, d, &id).await? {
        Some(m) => ok(Value::Object(m)),
        None => Err(ApiError::bad("创建后读取失败")),
    }
}

/// PUT /api/{table}/{id}
pub async fn update(
    State(st): State<AppState>,
    auth: Auth,
    Path((key, id)): Path<(String, String)>,
    Json(body): Json<Value>,
) -> ApiResult {
    let d = def(&key)?;
    deny_if_audit_only(d.update_perm)?;
    ensure(&auth, d.update_perm.unwrap_or(&format!("{}.update", d.perm_prefix)))?;
    let ro = readonly_hits(d, &body);
    if !ro.is_empty() {
        return Err(ApiError::bad(format!("{} 为只读字段，不可修改", ro.join("、"))));
    }

    let mut sets: Vec<String> = Vec::new();
    let mut vals: Vec<SqlValue> = Vec::new();
    for c in cols(d) {
        if let Some(v) = body.get(c.json) {
            // F3 修复：Secret 列读出时恒为 "configured" 占位（不泄露真实密钥），
            // 若原样回写，后台编辑 integrations / webhooks 等记录保存后，
            // 真实密钥会被覆盖成字符串 "configured" —— 集成静默失效且不可逆
            // （原密钥已无法读回，只能重新录入）。此处跳过未改动的占位值。
            if matches!(c.kind, Col::Secret) && v.as_str() == Some("configured") {
                continue;
            }
            if !v.is_null() || matches!(c.kind, Col::TextNull) {
                sets.push(format!("{} = ?", c.sql));
                vals.push(to_param(v, c.kind));
            }
        }
    }
    if sets.is_empty() {
        return Err(ApiError::bad("没有可更新的字段"));
    }
    sets.push("updated_at = ?".to_string());
    vals.push(sval(now_iso()));
    vals.push(sval(id.clone()));
    vals.push(sval(auth.0.tenant.clone()));

    let sql = format!(
        "UPDATE {} SET {} WHERE id = ? AND tenant_id = ?",
        d.table,
        sets.join(", ")
    );
    if d.key == "articles" {
        let ctx = write_ctx(&auth, "UPDATE", format!("/api/{key}/{id}"));
        let receipt = crate::content_write::execute(&st.db, &ctx, vec![(sql, vals)])
            .await
            .map_err(|e| ApiError::bad(format!("更新失败：{e}")))?;
        return match fetch_row(&st, d, &id).await? {
            Some(m) => Ok(with_operation_id(ok(Value::Object(m))?, &receipt.operation_id)),
            None => Err(ApiError::not_found("记录不存在")),
        };
    }
    st.db
        .execute_statement(Statement::from_sql_and_values(sea_orm::DatabaseBackend::Sqlite, sql, vals))
        .await
        .map_err(|e| ApiError::bad(format!("更新失败：{e}")))?;

    match fetch_row(&st, d, &id).await? {
        Some(m) => ok(Value::Object(m)),
        None => Err(ApiError::not_found("记录不存在")),
    }
}

/// DELETE /api/{table}/{id}
pub async fn remove(
    State(st): State<AppState>,
    auth: Auth,
    Path((key, id)): Path<(String, String)>,
) -> ApiResult {
    let d = def(&key)?;
    deny_if_audit_only(d.delete_perm)?;
    ensure(&auth, d.delete_perm.unwrap_or(&format!("{}.delete", d.perm_prefix)))?;
    let sql = format!("DELETE FROM {} WHERE id = ? AND tenant_id = ?", d.table);
    let vals = vec![sval(id.clone()), sval(auth.0.tenant.clone())];
    if d.key == "articles" {
        let ctx = write_ctx(&auth, "DELETE", format!("/api/{key}/{id}"));
        let receipt = crate::content_write::execute(&st.db, &ctx, vec![(sql, vals)])
            .await
            .map_err(|e| ApiError::bad(format!("删除失败：{e}")))?;
        return Ok(with_operation_id(
            ok(json!({ "deleted": id }))?,
            &receipt.operation_id,
        ));
    }
    st.db
        .execute_statement(Statement::from_sql_and_values(
            sea_orm::DatabaseBackend::Sqlite,
            sql,
            vals,
        ))
        .await
        .map_err(|e| ApiError::bad(format!("删除失败：{e}")))?;
    ok(json!({ "deleted": id }))
}

// R4（C1 死链清理）：原 `POST /api/approvals/{id}/decide` 已删除。
// 事实依据：`approvals` 与 `ai_audit_log` 在实库均不存在；该 handler 也从未注册到
// 路由表（main.rs 无 `resources::decide`），是纯死代码。删除后不减少任何可达能力。
