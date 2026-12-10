//! CMS 服务入口：组装路由（集成测试复用 build_router）。

use axum::{
    extract::{DefaultBodyLimit, Request},
    http::{header, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::{delete, get, post, put},
    Router,
};
use serde_json::json;
use std::path::PathBuf;
use axum::http::{HeaderValue, Method};
use tower_http::compression::CompressionLayer;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::ServeDir;

// 2026-11-10：旧 CMS 能力（会员 / 订阅 / 积分 / 媒体库 / 旧导览 / stats /
// 模板站 / SEO / 自动化 / GraphQL / OAuth / i18n / 公开表单）整体退役，
// 对应 26 个模块与 tests_api.rs 已删除。这里只保留 v2 业务域、管理端、
// 登录鉴权、附件服务及它们共享的基础设施。
mod api_keys;
mod audit;
mod auth;
mod cmsdb;
mod content_types;
mod content_write;
mod db;
mod error;
// 附件服务 /file/api/download/**（从原 nl.rs 剥离，v2 唯一图片来源）。
mod files;
mod perm;
mod resources;
mod security;
mod settings;
mod state;
mod static_cache;
mod team;
mod upload;
// 内容业务域 v2：纯 Rust + Turso 单主，替代 Java 后台的 C 端读写。
mod nl;

use error::{ok, ApiResult};
use state::AppState;

/// 生产态静态资源（web/dist 经 deploy 复制到 ./dist-app）的 SPA history 回退。
/// 判定顺序：① 命中真实文件 → 直接返回；② 缺失但属**资源型**扩展名
/// （`.js`/`.css`/`.ico` …，见 `looks_like_asset`）→ 404；
/// ③ 其余（导航路径，含 `/author/john.doe` 这类带点的）→ 回退 index.html。
fn static_dir() -> PathBuf {
    std::env::var("STATIC_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("./dist-app"))
}

fn content_type_for(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "html" => "text/html; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        // PWA 清单：浏览器要求 application/manifest+json，
        // 给 octet-stream 会让「添加到主屏幕」拿不到 manifest。
        "webmanifest" => "application/manifest+json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff" | "woff2" => "font/woff2",
        "txt" => "text/plain; charset=utf-8",
        "xml" | "map" => "application/json",
        _ => "application/octet-stream",
    }
}

/// 资源型扩展名白名单。原先由模板站模块提供，模板站退役后内联到入口，
/// 语义保持不变：命中白名单的缺失路径必须 404，不能用 HTML 冒充 JS/CSS。
fn looks_like_asset(path: &str) -> bool {
    let last = path.rsplit('/').next().unwrap_or("");
    let Some(ext) = last.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()) else {
        return false;
    };
    matches!(
        ext.as_str(),
        "js" | "mjs" | "css" | "map" | "json" | "xml" | "txt" | "png" | "jpg"
            | "jpeg" | "gif" | "webp" | "avif" | "bmp" | "svg" | "ico" | "woff"
            | "woff2" | "ttf" | "otf" | "eot" | "mp4" | "webm" | "mp3" | "wasm" | "pdf"
    )
}

/// 根路径兜底：`/admin/*` → 后台 SPA（STATIC_DIR），其余 → 官网（WEB_DIR）。
///
/// 2026-12-08 对调：官网从 `/site` 上移到根路径，后台管理台移到 `/admin`。
/// 两者静态资源都叫 `/assets/*`，靠 URL 前缀隔离，不能共用同一个根目录。
/// 后台用绝对路径 `/admin/assets/...` 引用资源（vite base=`/admin/`），
/// 所以这里剥离 `/admin` 前缀后在 STATIC_DIR 里定位，与官网天然不冲突。
async fn root_fallback(uri: Uri) -> Response {
    let path = uri.path();
    if path == "/admin" {
        // 无尾斜杠：直接回后台 index.html（其资源均为 /admin/ 绝对路径，不依赖相对解析）
        return spa_serve("/", static_dir()).await;
    }
    if let Some(rest) = path.strip_prefix("/admin/") {
        return spa_serve(&format!("/{rest}"), static_dir()).await;
    }
    spa_serve(path, web_dir()).await
}

/// 按「先真实文件、再判扩展名、最后回退 index.html」伺服一个 SPA 根目录。
async fn spa_serve(path: &str, dir: PathBuf) -> Response {
    // 防目录穿越
    if path.contains("..") {
        return StatusCode::BAD_REQUEST.into_response();
    }
    // API 前缀一律不许落到 SPA 兜底：旧 CMS 兼容层（/zb/api/web/**）、导览 H5
    // 与模板站已退役；未匹配的 /api/* 也必须返 404 JSON 而不是 200 text/html，
    // 否则运维从状态码上看会误以为接口还活着。
    if path.starts_with("/api/") || path.starts_with("/zb/api/") {
        return (
            StatusCode::NOT_FOUND,
            axum::Json(json!({ "ok": false, "error": "接口不存在" })),
        )
            .into_response();
    }
    if path == "/h5" || path.starts_with("/h5/") || path == "/t" || path.starts_with("/t/") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let rel = path.trim_start_matches('/');
    // 命中真实文件 → 直接返回静态文件（/assets/*、favicon.ico 等）
    let file = dir.join(rel);
    if let Ok(bytes) = tokio::fs::read(&file).await {
        return ([(header::CONTENT_TYPE, content_type_for(path))], bytes).into_response();
    }
    // 缺失的**资源型**路径必须 404：用 HTML 冒充 JS/CSS 会让浏览器报
    // “Refused to execute script … MIME type ('text/html')”，把一次干净的
    // 404 变成难定位的脚本错误（换构建后浏览器缓存着旧哈希资源时必现）。
    //
    // 判定复用 looks_like_asset 的扩展名白名单，而非早先的
    // `path.contains('.')` —— 后者会把带点的**导航**路径也判成资源，例如后台
    // 唯一带参数的公开路由 `/author/john.doe` 直接 404，SPA 拿不到兜底。
    // 先试文件、再判扩展名、最后回退 index.html，三步下来两种诉求都能满足。
    if looks_like_asset(rel) {
        return StatusCode::NOT_FOUND.into_response();
    }
    // 导航类请求 → 返回 SPA 入口 index.html（client-side routing 兜底）
    match tokio::fs::read_to_string(dir.join("index.html")).await {
        Ok(html) => (
            [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
            html,
        )
            .into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn healthz() -> ApiResult {
    ok(json!({ "service": "cms-server", "phase": 1, "status": "up" }))
}

/// 监听端口清单：主端口 `PORT`（默认 8088）+ 附加端口 `EXTRA_PORTS`（逗号分隔）。
///
/// 为什么单进程多端口：5188 原本是 vite dev 的 node 进程，只为了把
/// `web/dist` 与 `/api` 代理拼在一起就要常驻 200 MB+ 内存。后端本来就有
/// SPA 静态托管（spa_fallback + STATIC_DIR），让同一个 Rust 进程多绑一个
/// listener 即可直接伺服编译好的前端产物，路由/中间件/连接池全部复用，
/// 额外内存开销近似为零，也不会出现两份 scheduler 同时扫库。
///
/// 生产不设 EXTRA_PORTS 时行为与原来完全一致（只监听 PORT）。
fn listen_ports() -> Vec<String> {
    let primary = std::env::var("PORT").unwrap_or_else(|_| "8088".into());
    let extra = std::env::var("EXTRA_PORTS").unwrap_or_default();
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for p in std::iter::once(primary).chain(extra.split(',').map(|s| s.trim().to_string())) {
        if p.is_empty() {
            continue;
        }
        // 只接受 1..=65535 的十进制端口；0 会让内核随机分配，不适合做固定入口。
        if p.parse::<u16>().ok().filter(|n| *n > 0).is_none() {
            eprintln!("[listen] 忽略非法端口: {p}");
            continue;
        }
        if seen.insert(p.clone()) {
            out.push(p);
        }
    }
    if out.is_empty() {
        out.push("8088".into());
    }
    out
}

/// 组装路由（集成测试复用同一构造）
pub fn build_router(st: AppState) -> Router {
    Router::new()
        .route("/healthz", get(healthz))
        .route("/api/auth/login", post(auth::login))
        // 微信小程序登录：客户端只交 wx.login 的 code，AppSecret 只在服务端
        .route("/api/auth/wechat", post(auth::wechat_login))
        .route("/api/user/me", get(auth::me))
        .route("/api/me/password", post(auth::change_password))
        .route("/api/me/profile", post(auth::update_profile))
        // ── API Key 管理 ──
        // 刻意注册在 /api/{table} 通配之前：静态段优先，避免被网关吞掉。
        // 所有 handler 内部都要求 JWT，key 不能创建/列出/撤销/rotate key。
        .route("/api/api-keys", get(api_keys::list).post(api_keys::create))
        .route("/api/api-keys/scopes", get(api_keys::scope_catalog))
        .route("/api/api-keys/revoke-all", post(api_keys::revoke_all))
        .route("/api/api-keys/{id}/revoke", post(api_keys::revoke))
        .route("/api/api-keys/{id}/rotate", post(api_keys::rotate))
        // ── 公开报名与签到（H5 / 文章内嵌卡片 / 自助签到）──
        // 刻意注册在 /api/{table} 通配之前，静态段优先。
        .route("/api/public/signups", get(nl::signups::public_list))
        .route("/api/public/signups/{id}", get(nl::signups::public_one))
        .route(
            "/api/public/signups/{id}/register",
            post(nl::signups::public_register),
        )
        .route(
            "/api/public/signups/{id}/checkin",
            post(nl::signups::public_checkin),
        )
        .route(
            "/api/public/articles/{kind}/{id}/signups",
            get(nl::signups::public_article_signups),
        )
        // ── 弘法利生 / 点灯祈福公开接口（H5 + 室内平板扫码）──
        .route("/api/public/merit/config", get(nl::merit::public_config))
        .route("/api/public/merit/orders", post(nl::merit::public_create_order))
        .route(
            "/api/public/merit/orders/{order_no}",
            get(nl::merit::public_get_order),
        )
        .route(
            "/api/public/merit/orders/{order_no}/test-pay",
            post(nl::merit::public_test_pay),
        )
        // ── 弘法利生 / 点灯祈福页面（纯 Rust 伺服，无独立 Node 服务）──
        // 页面由 scripts/build-merit.ts 预渲染到 meritdist/；订单号在前端从 URL 读取，
        // 因此 pay.html 与 index.html 各只需一份。静态段优先于 /api/{table} 通配。
        .route("/merit", get(merit_redirect))
        .route("/merit/", get(merit_index_page))
        .route("/merit/pay/{order_no}", get(merit_pay_page))
        .nest_service(
            "/merit/assets",
            ServeDir::new(merit_dir().join("assets")),
        )
        // ── 通用资源网关（白名单表：articles / media_items / category / article_category）──
        .route("/api/{table}", get(resources::list).post(resources::create))
        .route(
            "/api/{table}/{id}",
            get(resources::get_one).put(resources::update).delete(resources::remove),
        )
        // ── 团队与审计 ──
        .route("/api/team/users", get(team::list).post(team::invite))
        .route("/api/team/users/{id}", put(team::update_member))
        .route("/api/admin/audit", get(audit::list))
        // 文件上传（需 content.media.upload 权限）：multipart → uploads/ 目录
        .route("/api/upload", post(upload::upload))
        // 静态资源：上传的文件公开可读（/uploads/*）
        .nest_service("/uploads", ServeDir::new(upload::uploads_dir()))
        // 小程序 UI 资源：`baseURL + 'content/images/*'`（logo、选中下划线、首页背景、
        // 电话/地址小图标）。这是 Java 时代 `content/` 静态目录的延续 ——
        // Rust 后端此前没有这条路由，导致小程序里这些图标全是 404。
        .nest_service("/content", ServeDir::new(content_dir()))
        // H5 移动端独立站点：与后台 SPA（STATIC_DIR）分离，hash 路由，由 ServeDir 直接伺服。
        // 大小写都挂上（/H5 由本行伺服；/h5 此前在 spa_fallback 被硬编码 404，现改由本行前置拦截）。
        .nest_service("/H5", ServeDir::new(h5_dir()).append_index_html_on_directories(true))
        .nest_service("/h5", ServeDir::new(h5_dir()).append_index_html_on_directories(true))
        // 官网主页（桌面 Web 公开站点）：2026-12-08 起挂在**根路径 /**
        // （由 root_fallback 伺服 WEB_DIR），后台管理台改挂 /admin。
        // 两者静态资源都叫 /assets/*，靠 URL 前缀隔离，不共用同一个根目录。
        // 官网主页与 H5、小程序共用同一套真实 /zb/api/v2 接口。
        // `/site` 保留为入口别名：ServeDir 直接指向同一份 WEB_DIR，
        // 避免历史链接与外链（含后台预览 iframe 曾用 /site/article.html）失效。
        .nest_service("/site", ServeDir::new(web_dir()).append_index_html_on_directories(true))
        // 旧模板站素材（R0 退役站，仅保留静态可达）：site_settings.home /
        // rust/web/content/home.json 里的 /web/img/*.jpg 与模板站 /web/assets/*
        // 此前 404。挂 ServeDir 让历史内容不裂图；不作为官网入口（官网是 /site）。
        .nest_service("/web", ServeDir::new(web_template_dir()).append_index_html_on_directories(true))
        // ── 内容业务域 v2 ──（Router<()>，用 nest_service 挂进 Router<AppState>）
        .nest_service("/zb/api/v2", nl::router(st.db.clone()))
        // 附件卷（v2 图片 / 音视频）：从原导览兼容层剥离，独立保留。
        .nest_service("/file/api/download", files::file_router())
        // 提升 JSON 请求体上限：默认 2MB，文章正文内联 base64 图片易超限，
        // 放宽到 20MB（仍可被 Nginx/反代层再做最终限制）。
        // 生产态内置静态服务：/admin/* 供后台 SPA（STATIC_DIR），其余回退官网（WEB_DIR）；
        // 缺失的导航路径各自回退到本端 index.html。见 root_fallback。
        .fallback(get(root_fallback))
    // 请求体上限来自配置（upload.maxBody，缺省时由 upload.limits 最大值派生）：
    // 真正的分类闸门在 upload::max_bytes_for，这里只兜住全局最大可能值。
    // 注意 DefaultBodyLimit 必须在同步构造路由时给定，读不到运行期 DB 覆盖；
    // 后台若把某类限额调到超过这个值，upload.rs 会给出明确报错要求改文件重启。
        .layer(DefaultBodyLimit::max(settings::body_limit_from(settings::defaults())))
        .layer(cors_layer())
        .layer(axum::middleware::from_fn_with_state(st.clone(), audit::middleware))
        // 最外层：连 CORS / 审计 / 错误响应也一并带上安全头。
        .layer(axum::middleware::from_fn(security::headers))
        // 静态资源缓存策略：/assets 不可变长缓存、HTML 回源、上传物 7 天。
        .layer(axum::middleware::from_fn(static_cache::cache_headers))
        // 最外层压缩：HTML/JS/CSS/JSON 走 gzip/br，图片等已压缩类型由内置 predicate 跳过。
        .layer(CompressionLayer::new())
        .with_state(st)
}

/// 小程序 UI 静态资源目录（logo / 选中下划线 / 首页背景 / 电话地址图标）。
///
/// 沿用 Java 时代的 URL 约定 `content/images/*`，所以目录就叫 `content/`。
/// 环境变量 `CONTENT_DIR` 优先，与 `UPLOAD_DIR` / `H5_DIR` 同一套模式。
fn content_dir() -> std::path::PathBuf {
    std::env::var("CONTENT_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| std::path::PathBuf::from("./content"))
}

/// H5 移动端静态站点目录（与后台 SPA 的 STATIC_DIR 相互独立）。
/// 环境变量 `H5_DIR` 优先；缺省 `./h5dist`（相对 cwd=server/）。
/// 经 `nest_service("/H5" | "/h5", …)` 挂载，hash 路由下深链接不会 404。
fn h5_dir() -> std::path::PathBuf {
    std::env::var("H5_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| std::path::PathBuf::from("./h5dist"))
}

/// 官网主页（桌面 Web 公开站点）静态目录，与后台 SPA 的 STATIC_DIR、H5 的 H5_DIR 三者相互独立。
/// 环境变量 `WEB_DIR` 优先；缺省 `./webdist`（相对 cwd=server/）。
/// 经 `nest_service("/site", …)` 挂载，根路径 / 仍保留为后台管理 SPA。
fn web_dir() -> std::path::PathBuf {
    std::env::var("WEB_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| std::path::PathBuf::from("./webdist"))
}

/// 弘法利生 / 点灯祈福静态页面目录（与官网 WEB_DIR、H5 H5_DIR 三者相互独立）。
/// 页面由 `scripts/build-merit.ts` 预渲染，Rust 直接伺服；订单号在前端从 URL 读取，
/// 故同一份 pay.html 可服务所有 `/merit/pay/{order_no}`。
/// 环境变量 `MERIT_DIR` 优先；缺省 `./meritdist`（相对 cwd=server/）。
fn merit_dir() -> std::path::PathBuf {
    std::env::var("MERIT_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| std::path::PathBuf::from("./meritdist"))
}

/// `/merit` → `/merit/` 重定向（与 Node server.ts 行为一致）。
async fn merit_redirect() -> Response {
    (
        StatusCode::TEMPORARY_REDIRECT,
        [(header::LOCATION, "/merit/")],
    )
        .into_response()
}

/// 功德大厅首页：预渲染静态 index.html。
async fn merit_index_page() -> Response {
    match tokio::fs::read(merit_dir().join("index.html")).await {
        Ok(bytes) => (
            [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
            bytes,
        )
            .into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

/// 扫码收银台：所有订单共用一份静态 pay.html，订单号由前端从 URL 读取。
async fn merit_pay_page() -> Response {
    match tokio::fs::read(merit_dir().join("pay.html")).await {
        Ok(bytes) => (
            [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
            bytes,
        )
            .into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

/// 旧模板站静态目录（R0 退役的历史站）：`templates/web/` 含 index.html、
/// `/web/img/*.jpg`、`/web/favicon.png`、`/web/assets/*`。站点配置
/// `site_settings.home` 与 `rust/web/content/home.json` 仍引用 `/web/img/*`；
/// 模板站本身已退役、不再作为官网入口，但素材需可达以免历史内容裂图。
/// 环境变量 `WEB_TEMPLATE_DIR` 优先；缺省 `./templates/web`（相对 cwd=server/）。
fn web_template_dir() -> std::path::PathBuf {
    std::env::var("WEB_TEMPLATE_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| std::path::PathBuf::from("./templates/web"))
}

/// CORS 策略（P2 收紧，替代一刀切 very_permissive）：/// - CORS_ORIGINS 配置了白名单（逗号分隔）→ 仅放行这些来源；
/// - 未配置且 CMS_ENV=production → 不放开跨域（后台与公开站点均同源伺服）；
/// - 未配置且开发模式 → 保持宽松，便于本地 5188 等前端联调。
fn cors_layer() -> CorsLayer {
    match std::env::var("CORS_ORIGINS") {
        Ok(list) if !list.trim().is_empty() => {
            let origins: Vec<HeaderValue> = list
                .split(',')
                .filter_map(|s| s.trim().parse::<HeaderValue>().ok())
                .collect();
            if origins.is_empty() {
                return CorsLayer::new();
            }
            CorsLayer::new()
                .allow_origin(origins)
                .allow_methods([
                    Method::GET,
                    Method::POST,
                    Method::PUT,
                    Method::PATCH,
                    Method::DELETE,
                    Method::OPTIONS,
                ])
                .allow_headers([
                    header::AUTHORIZATION,
                    header::CONTENT_TYPE,
                    header::ACCEPT,
                    header::ORIGIN,
                ])
        }
        _ if std::env::var("CMS_ENV").as_deref() == Ok("production") => CorsLayer::new(),
        _ => CorsLayer::very_permissive(),
    }
}

/// 最小化 .env 加载：仅把「当前进程环境中尚不存在」的变量注入（不覆盖容器/系统注入）。
/// 不引入外部依赖；优先级：系统/容器注入 > .env 文件。
fn load_dotenv() {
    let path = std::env::var("DOTENV_PATH").unwrap_or_else(|_| ".env".into());
    let Ok(text) = std::fs::read_to_string(&path) else {
        return;
    };
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("export ").unwrap_or(line).trim();
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let k = k.trim();
        let v = v.trim().trim_matches('"').trim_matches('\'');
        if k.is_empty() {
            continue;
        }
        if std::env::var(k).is_err() {
            std::env::set_var(k, v);
        }
    }
}

#[tokio::main]
async fn main() {
    // 加载 .env（存在才加载；容器/系统注入的环境变量不会被覆盖）
    load_dotenv();
    let db = db::connect().await;
    db::bootstrap(&db).await;
    // A2 安全治理：生产模式禁止缺省/弱 JWT 密钥（违规直接 panic）
    auth::assert_jwt_secret();
    // 种子账号口令由 CMS_ADMIN_PASSWORD 决定；生产未设置时给出醒目告警。
    // 不阻断启动是为了兼容「已有库且已改密」的部署，但默认口令必须被点名。
    if std::env::var("CMS_ENV").as_deref() == Ok("production")
        && std::env::var("CMS_ADMIN_PASSWORD").is_err()
    {
        eprintln!(
            "\n[SECURITY WARNING] 生产模式未设置 CMS_ADMIN_PASSWORD：\n\
             种子账号可能仍在使用默认口令 demo1234。请在首次启动前设置该环境变量，\n\
             或对已存在的库立即用 POST /api/me/password 改密。\n"
        );
    }
    let st = AppState { db, tenant: "t_demo".into() };
    // 确保上传目录存在（幂等）
    upload::ensure_uploads_dir();

    // 后台管理 SPA（STATIC_DIR）伺服于根路径 /（/admin/nl/overview 为仪表盘）；
    // 公开站点：桌面官网主页挂 /site、移动 H5 挂 /H5，三者共用同一套 /zb/api/v2。
    // 所有端口（默认 8088 + EXTRA_PORTS 如 5188）跑同一份路由。
    let admin_app = build_router(st.clone());
    // 所有 listener 先全部绑定成功再开始服务：避免「主端口起来了、附加端口
    // 却被占用」这种半启动状态，健康检查通过但 5188 实际不可用的坑。
    let mut bound = Vec::new();
    for p in listen_ports() {
        let addr = format!("0.0.0.0:{p}");
        let listener = tokio::net::TcpListener::bind(&addr)
            .await
            .unwrap_or_else(|e| panic!("绑定 {addr} 失败: {e}"));
        println!("cms-server listening on http://{addr}");
        bound.push(listener);
    }
    let mut servers = tokio::task::JoinSet::new();
    for listener in bound {
        let app = admin_app.clone();
        servers.spawn(async move {
            axum::serve(listener, app).await.expect("serve");
        });
    }
    // 任一监听异常退出即整体失败，别留一个端口活着、另一个已经死掉的进程。
    while let Some(res) = servers.join_next().await {
        if let Err(e) = res {
            eprintln!("[serve] 监听任务异常退出: {e}");
            std::process::exit(1);
        }
    }
}
