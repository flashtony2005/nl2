//! 数据字典 —— 独立表 `dictionary`（码表条目）+ `dict_catalog`（目录元数据）。
//!
//! 定位（2026-12-08 重构）：**本寺栏目枚举的唯一真源**。
//!   - 码表条目：`dictionary`，扁平 9 列（code/name/state/hold1~3），沿用原场馆
//!     CMS 的表结构，便于与历史数据对齐；
//!   - 目录元数据：`dict_catalog`，补「中文名 / 分组 / 说明 / 排序」——原来的
//!     目录是靠 `GROUP BY catalog_code` 现推的，既无说明也无排序，页面上只能看到
//!     一串代码。
//!
//! 与 `category` 的分工：
//!   - `category` 是**业务分类**（殿堂/法会/经论…的二级栏目），可增删改、被内容引用；
//!   - `dictionary` 是**枚举码表**（证据等级/福田类型/行门方式…），由字段
//!     `options_ref = 'dict:xxx'` 指向，改一处全站生效。
//!
//! 约定：条目 `hold1` 存说明、`hold2` 存排序号（10/20/…）、`hold3` 留空备用。
//!
//! 路由：
//!   `GET /zb/api/v2/dict`              → 目录清单（条目数 + 被哪些字段引用）
//!   `GET /zb/api/v2/dict/{code}`       → 某目录下的条目，`?all=1` 含已禁用
//!   `GET /zb/api/v2/dict/{code}/{item}`→ 按 code 精确取一条

use super::store::{row_i64, row_str};
use crate::cmsdb::{CmsDb, DbErr};
use sea_orm::Value as SqlValue;
use serde_json::{json, Value};
use std::collections::HashMap;

fn arg(s: &str) -> SqlValue {
    s.to_string().into()
}

/// 目录清单：条目数、分组、说明、排序，以及「被哪些字段引用」。
///
/// 引用信息是这一页最有用的东西：没有引用的目录就是死码表，应该清掉；
/// 有引用的目录一旦改名，直接说明会波及哪些栏目的录入表单。
pub async fn catalogs(db: &CmsDb) -> Result<Vec<Value>, DbErr> {
    let rows = db
        .query_all(
            "SELECT d.catalog_code                                   AS catalog_code,
                    COALESCE(NULLIF(c.catalog_name, ''), MAX(d.catalog_name)) AS catalog_name,
                    COUNT(*)                                        AS cnt,
                    COALESCE(c.grp, '')                             AS grp,
                    COALESCE(c.descr, '')                           AS descr,
                    COALESCE(c.sort_order, 999)                     AS sort_order
             FROM dictionary d
             LEFT JOIN dict_catalog c ON c.catalog_code = d.catalog_code
             GROUP BY d.catalog_code
             ORDER BY sort_order, d.catalog_code",
            vec![],
        )
        .await?;

    // 字段绑定：field_def.options_ref = 'dict:xxx'
    let refs = db
        .query_all(
            "SELECT kind, field_key, options_ref FROM field_def
             WHERE options_ref LIKE 'dict:%' ORDER BY kind, field_key",
            vec![],
        )
        .await?;
    let mut used: HashMap<String, Vec<Value>> = HashMap::new();
    for r in refs.iter() {
        let rf = row_str(r, "options_ref");
        if let Some(code) = rf.strip_prefix("dict:") {
            used.entry(code.to_string()).or_default().push(json!({
                "kind": row_str(r, "kind"),
                "field": row_str(r, "field_key"),
            }));
        }
    }

    Ok(rows
        .iter()
        .map(|r| {
            let code = row_str(r, "catalog_code");
            let fields = used.get(&code).cloned().unwrap_or_default();
            json!({
                "catalog_code": code,
                "catalog_name": row_str(r, "catalog_name"),
                "count": row_i64(r, "cnt"),
                "grp": row_str(r, "grp"),
                "descr": row_str(r, "descr"),
                "sort_order": row_i64(r, "sort_order"),
                "usage": fields.len(),
                "fields": fields,
            })
        })
        .collect())
}

/// 某目录下的全部条目。默认只返回 `state = 1`，`all` 为真时含已禁用。
/// 排序用 `hold2`（约定为 10/20/… 的序号），没有的按 code 兜底。
pub async fn items(db: &CmsDb, catalog_code: &str, all: bool) -> Result<Vec<Value>, DbErr> {
    let sql = if all {
        "SELECT id, catalog_code, catalog_name, code, name, state, hold1, hold2, hold3
         FROM dictionary WHERE catalog_code = ?
         ORDER BY CAST(COALESCE(NULLIF(hold2, ''), '9999') AS INTEGER), code"
    } else {
        "SELECT id, catalog_code, catalog_name, code, name, state, hold1, hold2, hold3
         FROM dictionary WHERE catalog_code = ? AND state = 1
         ORDER BY CAST(COALESCE(NULLIF(hold2, ''), '9999') AS INTEGER), code"
    };
    let rows = db.query_all(sql, vec![arg(catalog_code)]).await?;
    Ok(rows.iter().map(to_item).collect())
}

/// 按 `(catalog_code, code)` 精确取一条，未命中返回 `None`。
pub async fn item(db: &CmsDb, catalog_code: &str, code: &str) -> Result<Option<Value>, DbErr> {
    let rows = db
        .query_all(
            "SELECT id, catalog_code, catalog_name, code, name, state, hold1, hold2, hold3
             FROM dictionary WHERE catalog_code = ? AND code = ? LIMIT 1",
            vec![arg(catalog_code), arg(code)],
        )
        .await?;
    Ok(rows.first().map(to_item))
}

fn to_item(r: &crate::cmsdb::Row) -> Value {
    json!({
        "id": row_i64(r, "id"),
        "catalog_code": row_str(r, "catalog_code"),
        "catalog_name": row_str(r, "catalog_name"),
        "code": row_str(r, "code"),
        "name": row_str(r, "name"),
        "state": row_i64(r, "state"),
        // hold1 约定为说明，前端直接当「说明」列用
        "descr": row_str(r, "hold1"),
        "sort": row_str(r, "hold2"),
        "hold3": row_str(r, "hold3"),
    })
}
