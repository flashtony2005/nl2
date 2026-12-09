//! 端侧统一渲染接口 —— `GET /zb/api/v2/render/{kind}/{id}`。
//!
//! 返回 `{ meta, ui, data }`：
//! - `meta`：内容绑定的描述版本（渲染端据此缓存 ui）
//! - `ui`：ui_schema（组件树）。内容所属快照没有 ui_schema 时，用 view_schema 现编译；
//!         两者都没有就返回 null，渲染端回退到现有硬编码页面（灰度期靠它兜底）
//! - `data`：五源归一化数据（列 / ext / 分类 / 媒体 / 关联），`$bind` 只认这一份
//!
//! 归一化**只在服务端做一次**。H5 的 core.js 与小程序各自再算一遍的话，
//! 两边对「图集该取 attachment 还是 gallery」的理解迟早分叉。

use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use sea_orm::Value as SqlValue;
use serde_json::{json, Map, Value};

use super::{compile, err, ok, store};
use crate::cmsdb::CmsDb;

const TENANT: &str = "t_demo";

/// 编译结果缓存：key = `版本id@updated_at`。
///
/// 用 updated_at 做 key 而不是「发布时手动失效」：任何一次 UPDATE 都会换 key，
/// 天然不会读到旧值 —— 少一个失效时机，就少一类「改了不生效」的 bug。
/// 值只是编译后的 ui_schema（几 KB），克隆成本远低于重新 parse + compile。
static UI_CACHE: std::sync::OnceLock<std::sync::RwLock<std::collections::HashMap<String, Value>>> =
    std::sync::OnceLock::new();

fn ui_cache() -> &'static std::sync::RwLock<std::collections::HashMap<String, Value>> {
    UI_CACHE.get_or_init(|| std::sync::RwLock::new(std::collections::HashMap::new()))
}

fn cache_get(key: &str) -> Option<Value> {
    ui_cache().read().ok().and_then(|m| m.get(key).cloned())
}

fn cache_put(key: String, v: Value) {
    if let Ok(mut m) = ui_cache().write() {
        // 粗粒度上限：版本数不会很多，但别让它无限长
        if m.len() > 256 {
            m.clear();
        }
        m.insert(key, v);
    }
}

fn arg(s: &str) -> SqlValue {
    SqlValue::String(Some(s.to_string()))
}

fn parse(raw: &str, default: Value) -> Value {
    if raw.trim().is_empty() {
        return default;
    }
    serde_json::from_str(raw).unwrap_or(default)
}

/// 去掉域前缀：`venue_1` → `1`。渲染端拿到的 id 与 `NAVIGATE_CONTENT` 的 payload 一致。
fn bare(kind: &str, article_id: &str) -> String {
    article_id
        .strip_prefix(&format!("{kind}_"))
        .unwrap_or(article_id)
        .to_string()
}

/// 中国境内经纬度框判定。沿用清洗脚本口径：占位值 (2,2) 全球范围合法，
/// 但用它导航会把用户带到赤道几内亚，所以必须按境内框判。
fn valid_coord(lat: Option<f64>, lng: Option<f64>) -> bool {
    match (lat, lng) {
        (Some(a), Some(b)) => (3.0..=54.0).contains(&a) && (73.0..=136.0).contains(&b),
        _ => false,
    }
}

/// 分转元：整数不带小数，其余保留两位。
fn yuan(cents: i64) -> String {
    if cents % 100 == 0 {
        format!("{}", cents / 100)
    } else {
        format!("{:.2}", cents as f64 / 100.0)
    }
}

fn row_s(r: &crate::cmsdb::Row, k: &str) -> String {
    r.try_get::<String>("", k).unwrap_or_default()
}

fn row_i(r: &crate::cmsdb::Row, k: &str) -> i64 {
    r.try_get::<i64>("", k).unwrap_or(0)
}

pub async fn render(
    State(db): State<CmsDb>,
    Path((kind, id)): Path<(String, String)>,
    Query(q): Query<std::collections::HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    if !store::is_kind(&kind) {
        return err(StatusCode::BAD_REQUEST, "未知业务域");
    }
    let article_id = store::article_key(&kind, &id);

    // ── 1. 内容主记录 ────────────────────────────────────────────────
    let row = match db
        .query_one(
            "SELECT id, kind, title, summary, content, status, featured_image, gallery, \
                    price, featured, address, lat, lng, start_at, end_at, contact, tags, \
                    ext_json, schema_version, schema_version_id \
             FROM articles WHERE id = ? LIMIT 1",
            vec![arg(&article_id)],
        )
        .await
    {
        Ok(Some(r)) => r,
        Ok(None) => return err(StatusCode::NOT_FOUND, "内容不存在"),
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };

    // ── 2. 版本路由：优先按内容绑定的快照，缺失则回退当前发布版 ──────
    let bound_id = row_s(&row, "schema_version_id");
    // `?preview=<versionId>`：后台可视化编排时用它预览「未发布的草稿」。
    // 只允许同 kind 的版本，避免拿 A 域的描述去渲染 B 域的内容。
    let preview_id = q.get("preview").map(|s| s.trim().to_string()).unwrap_or_default();
    let previewing = !preview_id.is_empty();
    let snap = if previewing {
        db.query_one(
            "SELECT id, version, view_schema_json, ui_schema_json, min_client_version, updated_at \
             FROM content_type_versions WHERE id = ? AND tenant_id = ? AND kind = ? \
               AND status IN ('draft', 'published') LIMIT 1",
            vec![arg(&preview_id), arg(TENANT), arg(&kind)],
        )
        .await
        .ok()
        .flatten()
    } else if !bound_id.is_empty() {
        db.query_one(
            "SELECT id, version, view_schema_json, ui_schema_json, min_client_version, updated_at \
             FROM content_type_versions WHERE id = ? LIMIT 1",
            vec![arg(&bound_id)],
        )
        .await
        .ok()
        .flatten()
    } else {
        None
    };
    let snap = match snap {
        Some(s) => Some(s),
        None => db
            .query_one(
                "SELECT id, version, view_schema_json, ui_schema_json, min_client_version, updated_at \
                 FROM content_type_versions \
                 WHERE tenant_id = ? AND kind = ? AND status = 'published' \
                 ORDER BY version DESC LIMIT 1",
                vec![arg(TENANT), arg(&kind)],
            )
            .await
            .ok()
            .flatten(),
    };

    let (mut schema_version, mut schema_version_id, mut min_client) =
        (row_i(&row, "schema_version"), bound_id.clone(), "1.0.0".to_string());
    let mut ui = Value::Null;
    let mut compiled = false;
    let mut warnings: Vec<String> = Vec::new();

    if let Some(s) = &snap {
        schema_version = row_i(s, "version");
        schema_version_id = row_s(s, "id");
        min_client = row_s(s, "min_client_version");
        let key = format!("{}@{}", schema_version_id, row_s(s, "updated_at"));
        if let Some(hit) = cache_get(&key) {
            ui = hit;
        } else {
            let ui_json = parse(&row_s(s, "ui_schema_json"), json!({}));
            let has_ui = ui_json
                .get("components")
                .and_then(Value::as_array)
                .map(|a| !a.is_empty())
                .unwrap_or(false);
            if has_ui {
                ui = ui_json;
            } else {
                let view_json = parse(&row_s(s, "view_schema_json"), json!({}));
                if view_json.get("blocks").is_some() {
                    let (u, w) = compile::view_to_ui(&view_json);
                    ui = u;
                    compiled = true;
                    warnings = w;
                }
            }
            if !ui.is_null() {
                cache_put(key, ui.clone());
            }
        }
    }

    // ── 3. 五源归一化 ────────────────────────────────────────────────
    // 没有描述时前端走旧版式，只需要 legacy 数据；这里的三次查询纯属浪费。
    // 判定用「快照里有没有 ui」，而不是缓存命中后的 ui —— 缓存命中时数据仍要下发。
    let has_ui = !ui.is_null();
    let ext = parse(&row_s(&row, "ext_json"), json!({}));

    // 分类
    let cat_rows = if !has_ui { Vec::new() } else { db
        .query_all(
            "SELECT c.scope, c.code, c.name, ac.is_primary \
             FROM article_category ac JOIN category c ON c.id = ac.category_id \
             WHERE ac.article_id = ? ORDER BY ac.is_primary DESC, ac.sort_order, c.code",
            vec![arg(&article_id)],
        )
        .await
        .unwrap_or_default() };
    let mut cat_items: Vec<Value> = Vec::new();
    let mut cat_names: Vec<Value> = Vec::new();
    let mut primary = Value::Null;
    for r in &cat_rows {
        let name = row_s(r, "name");
        let item = json!({
            "code": row_s(r, "code"), "name": name, "scope": row_s(r, "scope"),
            "isPrimary": row_i(r, "is_primary") != 0,
        });
        if primary.is_null() && row_i(r, "is_primary") != 0 {
            primary = item.clone();
        }
        if !cat_names.iter().any(|x| x.as_str() == Some(name.as_str())) {
            cat_names.push(json!(name));
        }
        cat_items.push(item);
    }
    if primary.is_null() {
        primary = cat_items.first().cloned().unwrap_or(Value::Null);
    }

    // 媒体：attachment 优先 → gallery → cover
    let att_rows = if !has_ui { Vec::new() } else { db
        .query_all(
            "SELECT kind, url, name FROM attachment WHERE owner_id = ? \
             ORDER BY sort_order, id",
            vec![arg(&article_id)],
        )
        .await
        .unwrap_or_default() };
    let mut images: Vec<Value> = Vec::new();
    let mut videos: Vec<Value> = Vec::new();
    for r in &att_rows {
        let url = row_s(r, "url");
        if url.is_empty() {
            continue;
        }
        if row_s(r, "kind") == "video" {
            videos.push(json!(url));
        } else {
            images.push(json!(url));
        }
    }
    // 图片来自哪里：后台「点选改图」要据此决定能不能改（附件是整组替换，改 cover 无效）
    let mut media_source = if images.is_empty() { "" } else { "attachment" };
    if images.is_empty() {
        if let Value::Array(g) = parse(&row_s(&row, "gallery"), json!([])) {
            images = g.into_iter().filter(|x| x.as_str().is_some()).collect();
            if !images.is_empty() {
                media_source = "gallery";
            }
        }
    }
    let cover = row_s(&row, "featured_image");
    if images.is_empty() && !cover.is_empty() {
        images.push(json!(cover));
        media_source = "cover";
    }
    if let Some(v) = ext.get("video").and_then(Value::as_str) {
        if !v.is_empty() && !videos.iter().any(|x| x.as_str() == Some(v)) {
            videos.push(json!(v));
        }
    }

    // 关联：按 relation 分组，带目标内容的标题/封面/地址
    let rel_rows = if !has_ui { Vec::new() } else { db
        .query_all(
            "SELECT r.relation, r.to_id, a.title, a.featured_image, a.address \
             FROM article_relation r LEFT JOIN articles a ON a.id = r.to_id \
             WHERE r.from_id = ? ORDER BY r.relation, r.sort_order, r.to_id",
            vec![arg(&article_id)],
        )
        .await
        .unwrap_or_default() };
    let mut rel_map: Map<String, Value> = Map::new();
    for r in &rel_rows {
        let rel = row_s(r, "relation");
        let to_id = row_s(r, "to_id");
        let item = json!({
            "id": bare(&rel, &to_id),
            "articleId": to_id,
            "title": row_s(r, "title"),
            "cover": row_s(r, "featured_image"),
            "address": row_s(r, "address"),
        });
        let slot = rel_map.entry(rel.clone()).or_insert_with(|| json!([]));
        if let Some(arr) = slot.as_array_mut() {
            arr.push(item);
        }
    }
    // 与既有 H5/小程序口径对齐：`venues` 是 venue 组的别名
    if let Some(v) = rel_map.get("venue").cloned() {
        rel_map.insert("venues".into(), v);
    }
    // 规格：article_relation 没有 spec 时回退 ext_json.relations.specs
    if !rel_map.contains_key("specs") {
        let from_ext = ext
            .get("relations")
            .and_then(|r| r.get("specs"))
            .cloned()
            .unwrap_or(json!([]));
        rel_map.insert("specs".into(), from_ext);
    }

    let lat = row.try_get::<f64>("", "lat").ok();
    let lng = row.try_get::<f64>("", "lng").ok();
    let price_cents = row_i(&row, "price");
    let tags = match parse(&row_s(&row, "tags"), json!([])) {
        Value::Array(a) => Value::Array(a),
        _ => {
            let t = row_s(&row, "tags");
            if t.trim().is_empty() {
                json!([])
            } else {
                json!(t.split(',').map(|x| x.trim()).filter(|x| !x.is_empty()).collect::<Vec<_>>())
            }
        }
    };

    let data = json!({
        "id": bare(&kind, &article_id),
        "articleId": article_id,
        "kind": kind,
        "title": row_s(&row, "title"),
        "summary": row_s(&row, "summary"),
        "content": row_s(&row, "content"),
        "status": row_s(&row, "status"),
        "cover": cover,
        "price": price_cents,
        "priceYuan": yuan(price_cents),
        "featured": row_i(&row, "featured") != 0,
        "address": row_s(&row, "address"),
        "lat": lat,
        "lng": lng,
        "validCoord": valid_coord(lat, lng),
        "startAt": row_s(&row, "start_at"),
        "endAt": row_s(&row, "end_at"),
        "contact": row_s(&row, "contact"),
        "tags": tags,
        "categories": { "primary": primary, "items": cat_items, "names": cat_names },
        "media": { "images": images, "videos": videos, "source": media_source },
        "relations": Value::Object(rel_map),
        "ext": ext,
    });

    // 没有描述时把旧版接口的数据一并带上：
    // 前端就不必再发一次 /{kind}/{id}，一次往返完成渲染或回退。
    let legacy = if has_ui {
        None
    } else {
        store::one(&db, &kind, &id).await.ok().flatten()
    };

    // ── 4. 端侧缓存：客户端已缓存该版本就不重复下发 ui ──────────────
    let cached_hdr = headers
        .get("x-cached-schemas")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let cached = !cached_hdr.is_empty()
        && cached_hdr.split(',').any(|x| x.trim() == schema_version_id);

    ok(json!({
        "meta": {
            "articleId": article_id,
            "kind": kind,
            "schemaVersion": schema_version,
            "schemaVersionId": schema_version_id,
            "minClientVersion": min_client,
            "renderMode": if previewing { "PREVIEW" } else { "LIVE" },
            "uiCached": cached,
            "uiCompiled": compiled,
            "hasUi": !ui.is_null(),
            "warnings": warnings,
        },
        "ui": if cached { Value::Null } else { ui },
        "legacy": legacy,
        "data": if has_ui { data } else { Value::Null },
    }))
}
