//! 静态资源缓存策略（Cache-Control）。
//!
//! 痛点（2026-11-07 实测）：所有静态资源都没有 Cache-Control，浏览器每次访问
//! 都要重新下载 `app.js`(58 KB) / `app.css`(36 KB)，首屏 26 个请求共 1.14 MB；
//! 同时因为没有协商缓存语义，改完前端要靠用户手动强刷才不会看到旧页面。
//!
//! 策略分五类，按「内容变了 URL 会不会变」来决定：
//! - `/assets/**`：vite 产物，文件名带内容哈希，可 `immutable` 缓存一年；
//! - `/uploads/**`：上传物文件名是 uuid，内容不变，缓存 7 天；
//! - HTML（含 SPA fallback）：必须回源，`no-cache` + ETag 走 304；
//! - `/content/images/*`：小程序固定文件名图标，一天缓存。
//!
//! API 响应不设缓存头（默认不缓存），避免把鉴权结果缓存到中间层。

use axum::{
    body::Body,
    http::{header, HeaderValue, Request, Response},
    middleware::Next,
};

/// 按路径给出 Cache-Control。`None` 表示不设置（交给默认的不缓存行为）。
pub fn cache_control_for(path: &str, content_type: Option<&str>) -> Option<&'static str> {
    // HTML 一律回源：SPA 路由（/admin/nl/content 等）也会 fallback 到 index.html，
    // 只靠后缀判断会漏，所以优先看响应类型。
    let is_html = content_type
        .map(|ct| ct.starts_with("text/html"))
        .unwrap_or(false);
    if is_html || path.ends_with(".html") {
        return Some("no-cache");
    }

    // vite 产物：/assets/ 下 58 个文件全部带内容哈希，改名即内容变。
    if path.starts_with("/assets/") {
        return Some("public, max-age=31536000, immutable");
    }

    // 上传物：uuid 文件名，内容不会原地变更。
    if path.starts_with("/uploads/") {
        return Some("public, max-age=604800");
    }

    // 附件卷由 files.rs 的 handler 自设 Cache-Control（原图 1 天 / 离线缩略图 7 天），
    // 中间件「不覆盖已有头」；这里不再提前给长缓存，否则下面的 no-store 分支永远到不了。
    // 文件名固定的图片资源（/content/images/*）：一天缓存。
    const IMAGE_EXT: [&str; 7] = [".png", ".jpg", ".jpeg", ".webp", ".svg", ".ico", ".gif"];
    // 小程序 UI 资源（/content/images/*：logo、选中下划线、首页背景、电话/地址图标）。
    // 文件名固定、几乎不改，与 H5 图标同策略；要换图改文件名即可。
    if path.starts_with("/content/") && IMAGE_EXT.iter().any(|e| path.ends_with(e)) {
        return Some("public, max-age=86400");
    }

    // 业务 API（/zb/api/**）必须显式 no-store。
    //
    // 这里踩过一次真坑：前端 Service Worker 只对 `/api/*` 放行直连，`/zb/api/v2`
    // 不匹配该前缀，于是走了 stale-while-revalidate —— 后台保存成功、列表却还是
    // 上一版数据，看起来像「保存没生效」。SW 侧已加白名单，服务端再补一层显式
    // no-store，防止任何中间代理/CDN 缓存业务读接口。
    if path.starts_with("/zb/api/") || path.starts_with("/file/api/") {
        return Some("no-store");
    }

    None
}

/// 中间件：请求穿过之后按路径/类型补 Cache-Control，不覆盖已有的值。
pub async fn cache_headers(req: Request<Body>, next: Next) -> Response<Body> {
    let path = req.uri().path().to_string();
    let mut res = next.run(req).await;

    // 只给成功响应加，错误页不缓存，避免把 404 固化在浏览器里。
    if !res.status().is_success() || res.headers().contains_key(header::CACHE_CONTROL) {
        return res;
    }

    let ctype = res
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    if let Some(cc) = cache_control_for(&path, ctype.as_deref()) {
        if let Ok(v) = HeaderValue::from_str(cc) {
            res.headers_mut().insert(header::CACHE_CONTROL, v);
        }
    }
    res
}

#[cfg(test)]
mod tests {
    use super::cache_control_for;

    #[test]
    fn vite_assets_are_immutable() {
        assert_eq!(
            cache_control_for("/assets/index-B3wtzY-2.js", Some("text/javascript")),
            Some("public, max-age=31536000, immutable")
        );
        assert_eq!(
            cache_control_for("/assets/index-B3wtzY-2.css", Some("text/css")),
            Some("public, max-age=31536000, immutable")
        );
    }

    #[test]
    fn html_always_revalidates() {
        assert_eq!(cache_control_for("/", Some("text/html")), Some("no-cache"));
        assert_eq!(
            cache_control_for("/admin/nl/overview", Some("text/html; charset=utf-8")),
            Some("no-cache")
        );
        assert_eq!(cache_control_for("/index.html", None), Some("no-cache"));
    }

    #[test]
    fn uploads_are_cached() {
        assert_eq!(
            cache_control_for("/uploads/406f6e1d.jpg", Some("image/jpeg")),
            Some("public, max-age=604800")
        );
    }

    #[test]
    fn mini_content_images_get_one_day_cache() {
        assert_eq!(
            cache_control_for("/content/images/line.png", Some("image/png")),
            Some("public, max-age=86400")
        );
        assert_eq!(
            cache_control_for("/content/images/index_bg.png", Some("image/png")),
            Some("public, max-age=86400")
        );
    }

    #[test]
    fn api_responses_are_not_cached() {
        assert_eq!(cache_control_for("/api/nl/config", Some("application/json")), None);
        // /zb/api/ 与 /file/api/ 必须显式 no-store（F8：单测曾与实现相反）。
        assert_eq!(
            cache_control_for("/zb/api/v2/course", Some("application/json")),
            Some("no-store")
        );
        assert_eq!(
            cache_control_for("/file/api/download/a.jpg", Some("image/jpeg")),
            Some("no-store")
        );
    }
}
