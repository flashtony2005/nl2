//! 内容业务域 v2 API —— 纯 Rust + Turso 单主，无 MySQL / 无 Java。
//!
//! 数据模型两条腿：
//!   - `articles(kind + ext_json)` —— 11 个业务域 + zzab_spec + 关联表 + 附件；
//!   - `dictionary` —— 独立扁平表，参照 MySQL 原设计（见 `nl::dict`）。
//!
//! 挂到 `/zb/api/v2`，返回统一 `{ok, data}`（契约见 `contracts/v2.yaml`）。
//! 旧小程序仍走 `/zb/api/web/**`（`nl.rs`），两套并存到 v1 下线。
//!
//! `Router<()>`，用 `nest_service` 挂进主路由，与旧兼容层同一模式。

pub mod admin;
pub mod compile;
pub mod dict;
pub mod home_layout;
pub mod merit;
pub mod pipeline;
pub mod registry;
pub mod render;
pub mod schema;
pub mod schemas;
pub mod signups;
pub mod store;

use axum::{
    extract::{Path, Query, State},
    http::{header::HeaderName, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, patch, post, put},
    Json, Router,
};
use crate::cmsdb::{Backend, CmsDb};
use sea_orm::Value as SqlValue;
use serde_json::{json, Value};
use std::collections::HashMap;

const ADMIN_TOKEN_ENV: &str = "NL_ADMIN_TOKEN";

/// 官网主页模板配置的存储键。与 site_settings 里既有的 theme / template / home
/// 并列，互不影响；官网 /site 公开读、管理台带 JWT 写。
const SITE_TPL_KEY: &str = "web_home_template";
const SITE_TPL_TENANT: &str = "t_demo";

/// 官网首页区块目录：key → 中文名。
///
/// 与 `webdist/index.html` 里每个 `<section>` 的 id 一一对应，是官网首页
/// 「有哪些区块、叫什么」的唯一真源。后台面板据此渲染开关与排序。
///
/// 2026-12-08 彻底去体育化：旧 `search/menu/venue/ad03/course/...` 已全部移除。
/// 2026-12-08 新增 `yaowen`：重点文章大卡位（取 nl_article 中 featured=true 者）。
/// H5 / 小程序仍读 `surfaces.h5|mini`，但缺失时各自回退本端默认（全显示），
/// 所以这里只保留官网区块不会让它们变空。
const SECTION_CATALOG: &[(&str, &str)] = &[
    ("hero", "首屏大图"),
    ("ticker", "法讯快讯条"),
    ("yaowen", "要闻 · 重点文章"),
    ("shanmen", "山门 · 寺院概况"),
    ("fahui", "法讯通启"),
    ("chashan", "殿堂与胜迹"),
    ("jiaoguan", "教观 · 行门 · 法脉"),
    ("canon", "经论荐读"),
    ("futian", "福田功德"),
    ("ketang", "来寺与客堂"),
    ("footer", "页脚"),
];

/// 官网默认区块顺序 —— 同时是「官网支持哪些区块」的唯一真源。
/// 只声明 `site`：H5 / 小程序的分面不再由本接口承担，各自有渲染逻辑与默认值。
const SURFACE_DEFAULTS: &[(&str, &[&str])] = &[(
    "site",
    &[
        "hero", "ticker", "yaowen", "shanmen", "fahui", "chashan", "jiaoguan", "canon",
        "futian", "ketang", "footer",
    ],
)];

/// 允许的首页版式。`classic` 为默认（西园寺式宣纸多栏）；
/// `zen` 玄色禅意（黑金竖排）；`palace` 唐风宫式（朱墙中轴）。
/// 未知值一律回退 classic —— 配置写错不该让官网变成无样式裸页。
const LAYOUTS: &[&str] = &["classic", "zen", "palace"];
const DEFAULT_LAYOUT: &str = "classic";

/// 站点信息与合规资质的默认值（南岭口径）。
///
/// 这些是随包默认值：数据库里没有对应键时，读接口返回它们，
/// 后台面板也以它们为初值。寺名/标语/资质以寺方最终口径为准。
const SITE_DEFAULTS: &[(&str, &str)] = &[
    ("title", "南岭禅寺"),
    ("tagline", "教宗天台 · 行归净土"),
    ("sub", "耒阳 · 鹿岐峰"),
    ("license", ""),
    ("icp", ""),
    (
        "legalNote",
        "本站仅作寺院信息展示，不开展线上宗教活动，不设线上功德箱与网络募捐；法会、祈福、福田登记一律经客堂办理。",
    ),
];

fn is_section_key(k: &str) -> bool {
    SECTION_CATALOG.iter().any(|(c, _)| *c == k)
}

/// 补齐模板结构：sections 缺省为 1、surfaces 缺失用默认、附带 catalog。
///
/// 这样前端拿到的永远是「完整且自洽」的配置，不必各自维护 key 数组。
fn normalize_template(raw: Value) -> Value {
    let mut v = if raw.is_object() { raw } else { json!({}) };
    let m = v.as_object_mut().expect("已是对象");

    let mut sections = m
        .get("sections")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    for (k, _) in SECTION_CATALOG {
        sections.entry((*k).to_string()).or_insert(json!(1));
    }
    // 只保留目录里的键，防止历史脏键被前端当成有效开关
    sections.retain(|k, _| is_section_key(k));
    m.insert("sections".into(), Value::Object(sections));

    let stored = m.get("surfaces").and_then(Value::as_object).cloned();
    let mut surfaces = serde_json::Map::new();
    for (name, def) in SURFACE_DEFAULTS {
        let mut list: Vec<String> = stored
            .as_ref()
            .and_then(|s| s.get(*name))
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str())
                    .filter(|k| is_section_key(k))
                    .map(|k| k.to_string())
                    .collect()
            })
            .filter(|v: &Vec<String>| !v.is_empty())
            .unwrap_or_else(|| def.iter().map(|s| (*s).to_string()).collect());
        list.dedup();
        surfaces.insert((*name).to_string(), json!(list));
    }
    m.insert("surfaces".into(), Value::Object(surfaces));

    // 站点信息：缺失字段用南岭默认值补齐；空字符串一律按「未配置」处理，
    // 让前端能据 license/icp 是否为空决定要不要渲染资质行。
    let stored_site = m.get("site").and_then(Value::as_object).cloned();
    let mut site = serde_json::Map::new();
    for (k, def) in SITE_DEFAULTS {
        let v = stored_site
            .as_ref()
            .and_then(|s| s.get(*k))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| (*def).to_string());
        site.insert((*k).to_string(), json!(v));
    }
    m.insert("site".into(), Value::Object(site));

    // 版式：只认白名单，未知值回退 classic。
    // 三套版式共用同一 HTML 骨架与同一份数据，仅 CSS 不同，
    // 因此这里只做取值校验，不参与前端渲染逻辑。
    let layout = m
        .get("layout")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| LAYOUTS.contains(&s.as_str()))
        .unwrap_or_else(|| DEFAULT_LAYOUT.to_string());
    m.insert("layout".into(), json!(layout));

    m.insert(
        "catalog".into(),
        json!(SECTION_CATALOG
            .iter()
            .map(|(k, l)| json!({ "key": k, "label": l }))
            .collect::<Vec<_>>()),
    );
    m.insert(
        "layouts".into(),
        json!(LAYOUTS
            .iter()
            .map(|k| json!({ "key": k }))
            .collect::<Vec<_>>()),
    );
    v
}

fn ok(data: Value) -> Response {
    Json(json!({ "ok": true, "data": data })).into_response()
}

/// R4：把 operationId 放进响应头（JSON 信封保持原样，12 端点基线不受影响）。
fn with_operation_id(mut resp: Response, op_id: &str) -> Response {
    if let Ok(v) = HeaderValue::from_str(op_id) {
        resp.headers_mut()
            .insert(HeaderName::from_static("x-operation-id"), v);
    }
    resp
}

/// R4：从请求里取写入归因。JWT 优先（有真实 username/role/tenant），
/// 其次服务间 X-Admin-Token（记为 service/admin），最后留空由审计行标记 source。
fn write_ctx(headers: &HeaderMap, action: &str, path: String) -> crate::audit::WriteCtx {
    let jwt = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .and_then(crate::auth::verify);
    let (actor, role, tenant) = match jwt {
        Some(c) => (c.username, c.role, c.tenant),
        None => (
            "service".into(),
            "admin".into(),
            "t_demo".into(),
        ),
    };
    let request_id = headers
        .get("x-request-id")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    crate::audit::WriteCtx {
        actor,
        role,
        tenant,
        source: "v2",
        action: action.into(),
        path,
        request_id,
    }
}

fn err(status: StatusCode, msg: &str) -> Response {
    (status, Json(json!({ "ok": false, "error": msg }))).into_response()
}

/// 写操作门禁。两条通路：
///
/// 1. `X-Admin-Token` —— 脚本 / 服务间调用，令牌来自 `NL_ADMIN_TOKEN`；
/// 2. `Authorization: Bearer <JWT>` —— 管理台登录后直接带用户令牌，
///    角色限 owner / editor（viewer 只读）。
///
/// 早期只有第一条，导致管理台要么把管理令牌塞进前端、要么绕过接口直改库。
/// 两条都不可接受，所以让 JWT 也能过闸；`NL_ADMIN_TOKEN` 未配置时第 1 条禁用，
/// 不会因此把第 2 条也关掉（否则本地开发必须设环境变量才能用后台）。
fn admin_ok(headers: &HeaderMap) -> bool {
    if let Ok(expected) = std::env::var(ADMIN_TOKEN_ENV) {
        if !expected.trim().is_empty() {
            let hit = headers
                .get("x-admin-token")
                .and_then(|v| v.to_str().ok())
                .map(|got| got == expected)
                .unwrap_or(false);
            if hit {
                return true;
            }
        }
    }
    headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .and_then(crate::auth::verify)
        .map(|c| matches!(c.role.as_str(), "owner" | "editor"))
        .unwrap_or(false)
}

/// 后台只读门禁（保护含手机号等个人信息的后台只读接口）：
/// 放行 X-Admin-Token，或后台角色（owner / editor / viewer）JWT；拒绝未登录与 C 端 member。
pub(crate) fn viewer_ok(headers: &HeaderMap) -> bool {
    if admin_ok(headers) {
        return true;
    }
    headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .and_then(crate::auth::verify)
        .map(|c| matches!(c.role.as_str(), "owner" | "editor" | "viewer"))
        .unwrap_or(false)
}

pub fn router(db: CmsDb) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/kinds", get(kinds))
        // R3 自检：`SchemaRegistry` 真源状态（新增端点，不在 12 端点基线内）。
        .route("/registry", get(registry_status))
        // 官网主页模板：公开读 + 后台写。静态段必须排在 `/{kind}` 之前，
        // 否则会被当成业务域 kind 走 list/one。
        .route("/site_template", get(site_template_get).post(site_template_put))
        // 字典：静态段优先于 `/{kind}`，不会被当成业务域。
        .route("/dict", get(dict_catalogs))
        .route("/dict/{code}", get(dict_items))
        .route("/dict/{code}/{item}", get(dict_item))
        // 分类与附件（同样是静态段，必须排在 `/{kind}` 之前）
        .route("/categories/{scope}", get(categories))
        .route("/attachments/{owner}", get(attachments))
        // 管理端：概览统计、分类维护、附件挂载、内容关联整体替换。
        // `/manage/*` 全是静态段前缀，不会被 `/{kind}` 抢走。
        .route("/manage/overview", get(admin::overview))
        .route(
            "/manage/categories",
            get(admin::list_categories).post(admin::create_category),
        )
        .route(
            "/manage/categories/{id}",
            put(admin::update_category).delete(admin::remove_category),
        )
        .route("/manage/attachments", post(admin::create_attachment))
        .route("/manage/attachments/{id}", delete(admin::remove_attachment))
        .route("/manage/relations/{from}", put(admin::put_relations))
        // 内容↔分类：整体替换（栏目分类与主页关联的写入口）
        .route(
            "/manage/article-categories/{id}",
            put(admin::put_article_categories),
        )
        // 栏目名（content_types.label/tab_label）：改这里，三端主页区块标题同变。
        .route(
            "/manage/content-types/{kind}",
            put(admin::update_content_type),
        )
        // 字段元数据：ext_json 里每个键都必须在 field_def 有一行说明。
        // `/schema` 供管理台一次拉全，`/schema/{kind}` 供表单渲染，`/fields/*` 供改标签与说明。
        .route("/schema", get(schema_all))
        .route("/schema/{kind}", get(schema_one))
        .route("/fields/seed", post(seed_fields))
        .route("/fields/{kind}", get(fields_of))
        .route("/fields/{kind}/{key}", put(patch_field))
        // 描述注册中心：JSON 描述管理（版本 / 草稿 / 发布门禁 / 组件目录）。
        // 同样是静态段前缀，必须排在 `/{kind}` 之前。
        .route("/schemas", get(schemas::list))
        .route("/schemas/version/{id}", get(schemas::version_detail))
        .route("/schemas/{kind}/versions", get(schemas::versions))
        .route("/schemas/{kind}/compiled", get(schemas::compiled))
        .route(
            "/schemas/{kind}/draft",
            post(schemas::create_draft).put(schemas::save_draft),
        )
        .route("/schemas/{kind}/publish", post(schemas::publish))
        .route("/schemas/compile-view", post(schemas::compile_view))
        .route("/schemas/{kind}/rollback", post(schemas::rollback))
        .route("/ui-components", get(schemas::components))
        // 内容发布流水线：素材 → 字段候选。静态段，必须排在 /{kind} 之前。
        .route("/pipeline/extract", post(pipeline::extract))
        // 端侧统一渲染：按内容绑定的描述版本下发 ui + 归一化数据。
        .route("/render/{kind}/{id}", get(render::render))
        // 通用报名与签到管理端：静态段前缀必须排在 /{kind} 之前。
        .route(
            "/signups",
            get(signups::admin_list).post(signups::admin_create),
        )
        .route(
            "/signups/registrations/{reg_id}/promote",
            post(signups::admin_promote),
        )
        .route(
            "/signups/registrations/{reg_id}/cancel",
            post(signups::admin_cancel),
        )
        .route(
            "/signups/registrations/{reg_id}/restore",
            post(signups::admin_restore),
        )
        .route(
            "/signups/{id}",
            put(signups::admin_update).delete(signups::admin_delete),
        )
        .route(
            "/signups/{id}/registrations",
            get(signups::admin_registrations),
        )
        .route("/signups/{id}/checkin", post(signups::admin_checkin))
        .route(
            "/signups/{id}/embed-article",
            post(signups::admin_embed_article),
        )
        // 弘法利生 / 点灯祈福管理端：静态段前缀必须排在 /{kind} 之前。
        .route("/merit/projects", get(merit::admin_projects))
        .route("/merit/projects/{code}", put(merit::admin_update_project))
        .route("/merit/orders", get(merit::admin_orders))
        .route(
            "/merit/orders/{order_no}/refund",
            post(merit::admin_refund_order),
        )
        .route("/{kind}", get(list))
        .route(
            "/{kind}/{id}",
            get(one).post(upsert).patch(patch_article).delete(remove),
        )
        .with_state(db)
}

async fn health(State(db): State<CmsDb>) -> Response {
    let backend = match db.backend() {
        Backend::Turso { .. } => "turso",
        Backend::Local(_) => "local-sqlite",
    };
    let sv = schema::schema_version(&db).await;
    ok(json!({
        "status": "up",
        "backend": backend,
        "primary": backend == "turso",
        "model": "articles(kind+cross-domain cols) + category + article_category + article_relation + attachment",
        "schema_version": sv,
        "field_naming": "semantic",
        "kinds": registry::all_kinds(),
        // 前端据此判断 /site_template 是否已部署：老二进制没有这个键，
        // 官网会静默回退到 webdist/template.json，不会打出一条 400 探测错误。
        "site_template": true,
        "tables_created": 0,
        "mysql": false,
        "java": false
    }))
}

/// GET /zb/api/v2/site_template —— 公开读官网主页模板配置。
/// 未配置时返回 `{}`，前端据此静默回退到 webdist/template.json。
async fn site_template_get(State(db): State<CmsDb>) -> Response {
    // 真源已迁到 content_type_versions(kind=home_layout)，首页布局因此获得版本与回滚。
    // site_settings 只在迁移未完成时兜底，保证任何时刻都能读到配置。
    if let Some(v) = home_layout::current(&db).await {
        return ok(normalize_template(v));
    }
    let args: Vec<SqlValue> = vec![
        SqlValue::String(Some(SITE_TPL_TENANT.to_string())),
        SqlValue::String(Some(SITE_TPL_KEY.to_string())),
    ];
    match db
        .query_one(
            "SELECT value FROM site_settings WHERE tenant_id = ? AND key = ? LIMIT 1",
            args,
        )
        .await
    {
        Ok(Some(row)) => {
            let raw = store::row_str(&row, "value");
            let parsed = serde_json::from_str::<Value>(&raw).unwrap_or(json!({}));
            ok(normalize_template(parsed))
        }
        _ => ok(normalize_template(json!({}))),
    }
}

/// POST /zb/api/v2/site_template —— 管理台写官网主页模板（全站生效）。
/// 与 v2 其它写操作共用 admin_ok 门禁：X-Admin-Token 或 owner/editor JWT。
async fn site_template_put(
    State(db): State<CmsDb>,
    headers: HeaderMap,
    Json(data): Json<Value>,
) -> Response {
    if !admin_ok(&headers) {
        return err(
            StatusCode::FORBIDDEN,
            "保存官网模板需要管理员凭据：X-Admin-Token，或 owner/editor 登录令牌",
        );
    }
    if !data.is_object() {
        return err(StatusCode::BAD_REQUEST, "模板配置必须是 JSON 对象");
    }
    // 校验原始输入：显式传空分面视为错误。
    // 必须在归一化之前判断 —— 归一化会用默认值填补空数组，之后就看不出来了。
    if let Some(surfaces) = data.get("surfaces").and_then(Value::as_object) {
        for (name, list) in surfaces {
            if list.as_array().map(|a| a.is_empty()).unwrap_or(true) {
                return err(
                    StatusCode::BAD_REQUEST,
                    &format!("surfaces.{name} 不能为空（至少保留一个区块）"),
                );
            }
        }
    }
    // 存之前归一化：过滤未知区块键、补齐 surfaces，保证读出来的永远自洽
    let mut normalized = normalize_template(data);
    // `catalog` 是读接口派生的展示数据，不属于用户配置 —— 存进去会让
    // 「原样保存」永远判定为有变化，白白堆版本。
    if let Some(m) = normalized.as_object_mut() {
        m.remove("catalog");
    }
    let who = write_ctx(&headers, "SITE_TEMPLATE_PUT", "/zb/api/v2/site_template".into())
        .actor;
    match home_layout::publish(&db, normalized, &who).await {
        // 内容与当前版本一致时不堆版本，但仍回 success（前端语义是「已生效」）
        Ok(v) => ok(json!({
            "saved": true,
            "key": SITE_TPL_KEY,
            "version": v,
            "unchanged": v.is_none(),
        })),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e),
    }
}

async fn kinds() -> Response {
    ok(json!({ "kinds": registry::all_kinds() }))
}

/// GET /registry —— R3 单一真源自检：模式 / 版本 / 全部域 / 可见域 / 派生列。
async fn registry_status() -> Response {
    ok(registry::status())
}

/// 列表查询。路径 `{kind}` 是入口，另有四个可 SQL 化的参数：
///
/// - `?kinds=venue,study,teambuilding` 跨域列表（场地预约页 tab00/04/05 就靠它，
///   单表 `kind IN` 直接取代旧 Java 的三表 UNION）；
/// - `?category=01` 分类 code（走 article_category JOIN）；
/// - `?kw=网球` 标题模糊搜索；
/// - `?channel=venue` 频道归属精确匹配。
///
/// 其余 query 参数按展开后的字段做等值过滤（如 `?slotType=02`），控制参数除外。
async fn list(
    State(db): State<CmsDb>,
    Path(kind): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if !store::is_kind(&kind) {
        return err(StatusCode::BAD_REQUEST, "未知业务域");
    }
    let limit = q
        .get("limit")
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(20);

    let mut kinds = vec![kind.clone()];
    if let Some(extra) = q.get("kinds") {
        for k in extra.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            if store::is_kind(k) && !kinds.iter().any(|x| x == k) {
                kinds.push(k.to_string());
            }
        }
    }

    let categories: Vec<String> = q
        .get("category")
        .map(|v| {
            v.split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();

    let filters: Vec<(String, String)> = q.into_iter().collect();
    let query = store::ListQuery {
        kinds,
        categories,
        keyword: filters
            .iter()
            .find(|(k, _)| k == "kw" || k == "q")
            .map(|(_, v)| v.clone()),
        channel: filters
            .iter()
            .find(|(k, _)| k == "channel")
            .map(|(_, v)| v.clone()),
        filters: &filters,
        limit,
    };
    match store::list(&db, &query).await {
        Ok(rows) => ok(Value::Array(rows)),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

/// 分类清单：`{scope}` 是分类维度（= 原字典 catalog_code，如 kcyylx / kclb / ydlx），
/// **不是 kind**——一个 kind 可能有多个维度（course 同时有运动类型和课程级别）。
/// `?all=1` 连停用的一起返回（管理端）。
async fn categories(
    State(db): State<CmsDb>,
    Path(scope): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if scope.trim().is_empty() {
        return err(StatusCode::BAD_REQUEST, "缺少分类维度");
    }
    let all = matches!(q.get("all").map(String::as_str), Some("1") | Some("true"));
    match store::categories(&db, &scope, all).await {
        Ok(v) => ok(Value::Array(v)),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

/// 附件：`?table=zzabImage` 按 MySQL 原表名过滤（旧 `getFileList` 的查法）。
async fn attachments(
    State(db): State<CmsDb>,
    Path(owner): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let table = q.get("table").map(String::as_str);
    match store::attachments(&db, &owner, table).await {
        Ok(v) => ok(Value::Array(v)),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

// ---------- 字段元数据（ext_json 说明书） ----------

/// 全量 schema：管理台「字段字典」页与小程序初始化各取所需。
async fn schema_all(State(db): State<CmsDb>) -> Response {
    ok(schema::full_schema(&db).await)
}

/// 单个类型的字段清单（`*` 通用字段已合并进来，可直接渲染表单）。
async fn schema_one(State(db): State<CmsDb>, Path(kind): Path<String>) -> Response {
    if !store::is_kind(&kind) {
        return err(StatusCode::BAD_REQUEST, "未知业务域");
    }
    ok(schema::kind_view(&db, &kind).await)
}

/// POST /fields/seed?force=1 —— 从随包种子重新播种元数据。
/// `force=1` 覆盖已改过的标签/说明，用于升级字段定义；不带则只补缺失行。
async fn seed_fields(
    State(db): State<CmsDb>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if !admin_ok(&headers) {
        return err(StatusCode::FORBIDDEN, "写操作需要管理员凭据：X-Admin-Token，或 owner/editor 登录令牌");
    }
    let force = matches!(q.get("force").map(String::as_str), Some("1") | Some("true"));
    match schema::seed(&db, force).await {
        Ok(n) => {
            bump_registry(&db).await;
            ok(json!({ "seeded": n, "force": force }))
        }
        Err(e) => err(StatusCode::BAD_REQUEST, &e),
    }
}

/// 元数据写入后显式 bump `SchemaRegistry` 版本号（ADR-0002 不做定时轮询）。
/// 重载失败只告警，不让一次后台编辑把服务打挂；下次启动会自动重试。
async fn bump_registry(db: &CmsDb) {
    if let Err(e) = registry::reload(db).await {
        eprintln!("[registry] WARN 元数据写后重载失败，沿用上一版快照：{e}");
    }
}

/// 管理端：某类型自己的字段行（不含 `*`），一行一条，便于表格编辑。
async fn fields_of(State(db): State<CmsDb>, Path(kind): Path<String>) -> Response {
    let defs = schema::all(&db, Some(&kind)).await;
    ok(Value::Array(defs.iter().map(schema::FieldDef::to_json).collect()))
}

/// 管理端：改字段的标签 / 说明 / 必填 / 分组 / 控件 / 排序。
/// 结构属性（store、field_key）不可改 —— 改了会让存量数据落库位置失配。
async fn patch_field(
    State(db): State<CmsDb>,
    Path((kind, key)): Path<(String, String)>,
    headers: HeaderMap,
    Json(patch): Json<Value>,
) -> Response {
    if !admin_ok(&headers) {
        return err(StatusCode::FORBIDDEN, "写操作需要管理员凭据：X-Admin-Token，或 owner/editor 登录令牌");
    }
    match schema::update_field(&db, &kind, &key, &patch).await {
        Ok(v) => {
            bump_registry(&db).await;
            ok(v)
        }
        Err(e) => err(StatusCode::BAD_REQUEST, &e),
    }
}

async fn one(State(db): State<CmsDb>, Path((kind, id)): Path<(String, String)>) -> Response {
    if !store::is_kind(&kind) {
        return err(StatusCode::BAD_REQUEST, "未知业务域");
    }
    match store::one(&db, &kind, &id).await {
        Ok(Some(v)) => ok(v),
        Ok(None) => err(StatusCode::NOT_FOUND, "记录不存在"),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

async fn upsert(
    State(db): State<CmsDb>,
    Path((kind, id)): Path<(String, String)>,
    headers: HeaderMap,
    Json(data): Json<Value>,
) -> Response {
    if !admin_ok(&headers) {
        return err(StatusCode::FORBIDDEN, "写操作需要管理员凭据：X-Admin-Token，或 owner/editor 登录令牌");
    }
    if !store::is_kind(&kind) {
        return err(StatusCode::BAD_REQUEST, "未知业务域");
    }
    // 先按 field_def 校验：必填缺失直接 400，不让半截数据落库。
    let plan = schema::plan_write(&db, &kind, &data).await;
    if !plan.is_ok() {
        // 元数据读不出来是服务端故障（500），字段不合规才是调用方问题（400）
        let code = if plan.error.is_some() {
            StatusCode::INTERNAL_SERVER_ERROR
        } else {
            StatusCode::BAD_REQUEST
        };
        return err(code, &plan.err_text());
    }
    let ctx = write_ctx(&headers, "UPSERT", format!("/zb/api/v2/{kind}/{id}"));
    match store::upsert(&db, &kind, &id, &data, &plan, &ctx).await {
        Ok(receipt) => with_operation_id(ok(json!({
            "id": id,
            "kind": kind,
            // 被丢弃的键：未在 field_def 声明，或属于只读派生（categoryName 等）。
            // 回传给调用方，避免「保存成功但字段消失」无从排查。
            "droppedFields": plan.dropped,
            "extFields": plan.ext.keys().cloned().collect::<Vec<_>>(),
        })), &receipt.operation_id),
        // 失败也回传同一个 operationId，便于把错误响应与 status=500 审计行对上。
        Err(e) => with_operation_id(
            err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
            &e.operation_id,
        ),
    }
}

/// 局部更新：只改传入字段，缺失字段保持原值（ext_json 按键合并）。
/// 与 POST 共用 admin 门禁与审计；记录不存在返回 404，不会误建新记录。
async fn patch_article(
    State(db): State<CmsDb>,
    Path((kind, id)): Path<(String, String)>,
    headers: HeaderMap,
    Json(changes): Json<Value>,
) -> Response {
    if !admin_ok(&headers) {
        return err(StatusCode::FORBIDDEN, "写操作需要管理员凭据：X-Admin-Token，或 owner/editor 登录令牌");
    }
    if !store::is_kind(&kind) {
        return err(StatusCode::BAD_REQUEST, "未知业务域");
    }
    let ctx = write_ctx(&headers, "PATCH", format!("/zb/api/v2/{kind}/{id}"));
    match store::patch(&db, &kind, &id, &changes, &ctx).await {
        Ok(Some(receipt)) => with_operation_id(
            ok(json!({ "id": id, "kind": kind, "patched": true })),
            &receipt.operation_id,
        ),
        Ok(None) => err(StatusCode::NOT_FOUND, "记录不存在"),
        Err(e) => with_operation_id(
            err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
            &e.operation_id,
        ),
    }
}

async fn remove(
    State(db): State<CmsDb>,
    Path((kind, id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    if !admin_ok(&headers) {
        return err(StatusCode::FORBIDDEN, "写操作需要管理员凭据：X-Admin-Token，或 owner/editor 登录令牌");
    }
    if !store::is_kind(&kind) {
        return err(StatusCode::BAD_REQUEST, "未知业务域");
    }
    let ctx = write_ctx(&headers, "DELETE", format!("/zb/api/v2/{kind}/{id}"));
    match store::remove(&db, &kind, &id, &ctx).await {
        Ok(receipt) => with_operation_id(
            ok(json!({ "deleted": receipt.affected.last().copied().unwrap_or(0) })),
            &receipt.operation_id,
        ),
        Err(e) => with_operation_id(
            err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
            &e.operation_id,
        ),
    }
}

// ---------- 数据字典（只读） ----------

async fn dict_catalogs(State(db): State<CmsDb>) -> Response {
    match dict::catalogs(&db).await {
        Ok(v) => ok(Value::Array(v)),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

/// `?all=1` 时连同 `state=0` 的条目一起返回，供管理端维护。
async fn dict_items(
    State(db): State<CmsDb>,
    Path(code): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let all = matches!(q.get("all").map(String::as_str), Some("1") | Some("true"));
    match dict::items(&db, &code, all).await {
        Ok(v) => ok(Value::Array(v)),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

async fn dict_item(
    State(db): State<CmsDb>,
    Path((code, item)): Path<(String, String)>,
) -> Response {
    match dict::item(&db, &code, &item).await {
        Ok(Some(v)) => ok(v),
        Ok(None) => err(StatusCode::NOT_FOUND, "字典项不存在"),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}
