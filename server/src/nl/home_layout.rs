//! 首页布局（`kind = home_layout`）的版本化存取。
//!
//! 迁移前它躺在 `site_settings.web_home_template` 这一个键里：没有版本、没有草稿、
//! 改错了只能靠备份。现在与详情页布局同构 —— 存 `content_type_versions`，
//! 拿到版本号、草稿/发布、历史与回滚。
//!
//! **为什么不给 `content_types` 加一行**：那张表是「业务域」注册表，
//! 加进去会让 `home_layout` 出现在 `/kinds`、内容列表、字段说明里，
//! 变成一个没有内容的空域。当前指针直接由版本表推导：
//! 「同 kind 下 status=published 里 version 最大的那条」就是生效版。

use serde_json::{json, Value};

use crate::cmsdb::CmsDb;
use crate::db::now_iso;
use sea_orm::Value as SqlValue;

pub const KIND: &str = "home_layout";
const TENANT: &str = "t_demo";

fn arg(s: &str) -> SqlValue {
    SqlValue::String(Some(s.to_string()))
}

/// 当前生效的布局（最新已发布版本）。没有则 None —— 调用方回退到旧存储。
pub async fn current(db: &CmsDb) -> Option<Value> {
    let row = db
        .query_one(
            "SELECT view_schema_json FROM content_type_versions \
             WHERE tenant_id = ? AND kind = ? AND status = 'published' \
             ORDER BY version DESC LIMIT 1",
            vec![arg(TENANT), arg(KIND)],
        )
        .await
        .ok()
        .flatten()?;
    let raw = row.try_get::<String>("", "view_schema_json").unwrap_or_default();
    if raw.trim().is_empty() {
        return None;
    }
    serde_json::from_str::<Value>(&raw).ok()
}

/// 发布一版新布局。返回新版本号；内容与当前版本完全相同时返回 None（不制造空版本）。
pub async fn publish(db: &CmsDb, value: Value, who: &str) -> Result<Option<i64>, String> {
    let cur = db
        .query_one(
            "SELECT id, version, view_schema_json FROM content_type_versions \
             WHERE tenant_id = ? AND kind = ? AND status = 'published' \
             ORDER BY version DESC LIMIT 1",
            vec![arg(TENANT), arg(KIND)],
        )
        .await
        .map_err(|e| e.to_string())?;

    let text = serde_json::to_string(&value).map_err(|e| e.to_string())?;
    if let Some(r) = &cur {
        let old = r.try_get::<String>("", "view_schema_json").unwrap_or_default();
        // 语义比较而不是字符串比较：迁移脚本/不同序列化器写出的 JSON
        // 键序与空白不同，按字符串比会误判为「有变化」，白堆一个版本。
        let same = match (serde_json::from_str::<Value>(&old), &value) {
            (Ok(a), b) => &a == b,
            _ => false,
        };
        if same {
            return Ok(None); // 无变化，不堆版本
        }
    }
    // 版本号从「所有版本」推导，不能只看已发布的那条：
    // 历史遗留草稿可能占着 vN，若从已发布版本 +1 算出同一个 N，
    // 新版本 id 会与草稿撞车（旧实现用 ON CONFLICT 覆盖，直接毁掉草稿内容）。
    let next = db
        .query_one(
            "SELECT COALESCE(MAX(version), 0) + 1 AS v FROM content_type_versions \
             WHERE tenant_id = ? AND kind = ?",
            vec![arg(TENANT), arg(KIND)],
        )
        .await
        .ok()
        .flatten()
        .and_then(|r| r.try_get::<i64>("", "v").ok())
        .unwrap_or(1);
    let id = format!("ctv_{TENANT}_{KIND}_v{next}");
    let now = now_iso();

    db.execute(
        "INSERT INTO content_type_versions (id,tenant_id,kind,version,status,is_breaking, \
         form_schema_json,view_schema_json,ui_schema_json,list_columns_json, \
         default_ext_json,min_client_version,changelog,created_by,published_by, \
         published_at,created_at,updated_at) \
         VALUES (?,?,?,?,'published',0,'{}',?,'{}','[]','{}','1.0.0',?,?,?,?,?,?)",
        vec![
            arg(&id),
            arg(TENANT),
            arg(KIND),
            SqlValue::BigInt(Some(next)),
            arg(&text),
            arg("首页布局变更"),
            arg(who),
            arg(who),
            arg(&now),
            arg(&now),
            arg(&now),
        ],
    )
    .await
    .map_err(|e| e.to_string())?;

    Ok(Some(next))
}

/// 汇总信息，供 `/schemas` 列表里那一行使用。
pub async fn summary(db: &CmsDb) -> Value {
    let cur = db
        .query_one(
            "SELECT version FROM content_type_versions \
             WHERE tenant_id = ? AND kind = ? AND status = 'published' \
             ORDER BY version DESC LIMIT 1",
            vec![arg(TENANT), arg(KIND)],
        )
        .await
        .ok()
        .flatten();
    let draft = db
        .query_one(
            "SELECT id, version FROM content_type_versions \
             WHERE tenant_id = ? AND kind = ? AND status = 'draft' \
             ORDER BY version DESC LIMIT 1",
            vec![arg(TENANT), arg(KIND)],
        )
        .await
        .ok()
        .flatten();

    json!({
        "kind": KIND,
        "label": "首页布局",
        "currentVersion": cur.as_ref().and_then(|r| r.try_get::<i64>("", "version").ok()).unwrap_or(0),
        "currentVersionId": "",
        "draftVersionId": draft.as_ref().and_then(|r| r.try_get::<String>("", "id").ok()).unwrap_or_default(),
        "hasDraft": draft.is_some(),
        "contentCount": 0,
        "pendingUpgrade": 0,
        "virtual": true,
    })
}
