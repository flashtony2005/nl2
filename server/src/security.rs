//! 全局安全响应头中间件。
//!
//! 安全加固（2026-11-07）：此前所有响应都没有 nosniff / framing / referrer
//! 相关头，上传目录又允许任意扩展名（见 upload.rs），两者叠加构成同源
//! 存储型 XSS 的直通路径。这里统一补齐基础头，并对「用户可控内容」路径
//! 叠加隔离级 CSP —— 静态图片/音视频不需要执行任何脚本。
//!
//! 刻意不后台 SPA / H5 页面加完整 CSP：它们依赖 Vite 产物、内联样式与
//! dev HMR，过严的策略会静默破坏功能。基础头 + 上传白名单 + 内容隔离
//! 已覆盖实测出的风险面。

use axum::{
    body::Body,
    http::{header::HeaderName, HeaderValue, Request},
    middleware::Next,
    response::Response,
};

fn name(s: &'static str) -> HeaderName {
    HeaderName::from_static(s)
}

pub async fn headers(req: Request<Body>, next: Next) -> Response {
    let path = req.uri().path().to_string();
    // 用户上传物 / 老契约里按路径读取的素材：内容不可信，按最严隔离。
    let untrusted = path.starts_with("/uploads/")
        || path.starts_with("/file/api/download/");
    let is_prod = std::env::var("CMS_ENV").as_deref() == Ok("production");

    let mut res = next.run(req).await;
    let h = res.headers_mut();

    // 阻止浏览器把 application/octet-stream 或伪装成图片的 HTML 嗅探成可执行文档。
    h.insert(
        name("x-content-type-options"),
        HeaderValue::from_static("nosniff"),
    );
    // 后台会把 H5 放在同源 iframe 里，SAMEORIGIN 足够；同时挡住外站点点击劫持。
    h.insert(
        name("x-frame-options"),
        HeaderValue::from_static("SAMEORIGIN"),
    );
    h.insert(
        name("referrer-policy"),
        HeaderValue::from_static("strict-origin-when-cross-origin"),
    );
    h.insert(
        name("x-permitted-cross-domain-policies"),
        HeaderValue::from_static("none"),
    );
    if is_prod {
        h.insert(
            name("strict-transport-security"),
            HeaderValue::from_static("max-age=31536000; includeSubDomains"),
        );
    }
    if untrusted {
        // sandbox 让即使漏过白名单的 .html 也无法执行脚本 / 发请求 / 弹窗；
        // default-src 'none' 兜住所有子资源。图片作为 <img> 加载不受影响。
        h.insert(
            axum::http::header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(
                "default-src 'none'; img-src 'self' data:; media-src 'self'; \
                 style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; sandbox",
            ),
        );
    }
    res
}
