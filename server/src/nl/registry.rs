//! SchemaRegistry —— ADR-0002「字段与业务域清单以数据库元数据为唯一真源」。
//!
//! R3 之前，同一批业务事实散在 4 处：`store.rs::KINDS`（12 域，含 asset）、
//! `content_types` 表（11 行，无 asset）、`schema.rs::full_schema` 的
//! `.filter(k != "asset")`、`zzclient.py::schema_merged()` 的客户端补洞。
//! 本模块把运行时真源收敛成一次启动期读库：
//!
//! ```text
//! content_types          业务域清单 / 启用状态 / 排序 / ID 前缀
//! field_def              store=column 的字段 → 真实列名
//! PRAGMA table_info      物理列（防把不存在的列拼进 SQL）
//! ```
//!
//! 代码里的 `LEGACY_KINDS` / `LEGACY_SELECT_COLS` **不再是运行时真源**：
//! 只用于 ① `SCHEMA_REGISTRY=off` 回滚路径；② 迁移期一致性断言
//! （旧常量必须是 DB 域的子集，允许 DB 增加新域）。
//!
//! 实施红线（ADR-0002）：所有从 DB 读出、要拼进 SQL 的列标识符必须
//! 通过 `is_ident()` 白名单 + 存在于 PRAGMA 物理列，禁止裸拼接。
//!
//! 缓存失效：不轮询。`content_types` / `field_def` 写入后由调用方显式
//! `reload(db)`（或 `invalidate()`）bump `version`。

use crate::cmsdb::{CmsDb, Row};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{OnceLock, RwLock};

/// R3 回滚开关：`SCHEMA_REGISTRY=off`（大小写不敏感）回到 R2 的硬编码路径。
pub fn enabled() -> bool {
    std::env::var("SCHEMA_REGISTRY")
        .ok()
        .map(|v| !v.trim().eq_ignore_ascii_case("off"))
        .unwrap_or(true)
}

/// 业务域基准清单：回滚路径（`SCHEMA_REGISTRY=off`）与启动期子集断言共用。
///
/// 2026-12-08 南岭禅寺重构：旧体育业务的 10 个业务域整体下线，
/// 栏目改为寺院口径的 `nl_*` 命名空间（14 个）+ 首页展示位 + 内部素材域。
/// 若将来再增删栏目，先改 `content_types`，再同步这一行，否则启动会拒绝启用注册表。
pub const LEGACY_KINDS: &[&str] = &[
    "home_slot",
    "nl_temple", "nl_hall", "nl_patriarch", "nl_canon", "nl_teaching",
    "nl_practice", "nl_event", "nl_route", "nl_merit", "nl_vow",
    "nl_rebuild", "nl_article", "nl_faq", "nl_product",
    "asset",
];

/// 内部域：历史上只存在于 `KINDS` 常量里，`content_types` 没有对应行。
/// ADR-0002 决策 3 要求显式建模为一行 `enabled=0` 的记录，由元数据决定可见性。
pub const INTERNAL_KIND: &str = "asset";

/// 物理模型框架列：主键 / 类型 / JSON 载荷 / 时间戳 / SEO 列。
/// 这些不是「业务事实」，不构成业务域定义，故不进 `field_def`；
/// 其余列一律由 `field_def.store='column'` 的 `column_name` 派生。
const FRAME_COLS: &[&str] = &[
    "id", "kind", "ext_json", "created_at", "updated_at",
    "author", "tags", "slug", "locale",
    // 0036：内容绑定的描述版本，属于框架级元数据而非业务字段，
    // 必须随每条读取返回，渲染端才能按 schemaVersionId 取对应布局。
    "schema_version", "schema_version_id",
];

/// R3 前 `store.rs::SELECT_COLS` 的原值，仅作回滚基准与「不得少列」断言。
pub const LEGACY_SELECT_COLS: &[&str] = &[
    "id", "kind", "title", "summary", "content", "status", "featured_image", "gallery",
    "ext_json", "created_at", "updated_at", "author", "tags", "slug", "locale",
    "price", "address", "lat", "lng", "start_at", "end_at", "contact", "channel",
    "legacy_table", "legacy_id", "sort_order", "featured",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KindMeta {
    pub kind: String,
    pub label: String,
    pub enabled: bool,
    pub sort_order: i64,
}

#[derive(Debug, Clone)]
pub struct Snapshot {
    /// 全部域（含内部域），按 `sort_order, kind` 排序。
    pub kinds: Vec<KindMeta>,
    /// `articles` 的读取列清单，由 field_def + PRAGMA 派生。
    pub select_cols: Vec<String>,
    /// `MAX(updated_at)` / 行数摘要，写后显式 bump。
    pub version: String,
}

static SNAPSHOT: OnceLock<RwLock<Option<Snapshot>>> = OnceLock::new();
static PRAGMA_CACHE: OnceLock<RwLock<HashMap<String, Vec<(String, String)>>>> = OnceLock::new();

fn snapshot_store() -> &'static RwLock<Option<Snapshot>> {
    SNAPSHOT.get_or_init(|| RwLock::new(None))
}
fn pragma_store() -> &'static RwLock<HashMap<String, Vec<(String, String)>>> {
    PRAGMA_CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

/// SQL 标识符白名单：只允许小写字母开头 + 数字/下划线。
/// 从 DB 读出的列名要拼进 `SELECT`，必须先过这道闸（ADR-0002 实施红线）。
pub fn is_ident(s: &str) -> bool {
    let mut it = s.chars();
    match it.next() {
        Some(c) if c.is_ascii_lowercase() => {}
        _ => return false,
    }
    it.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

/// 清空进程内快照与 PRAGMA 缓存。元数据写入后调用，下次读取重新载入。
pub fn invalidate() {
    if let Ok(mut g) = snapshot_store().write() {
        *g = None;
    }
    if let Ok(mut m) = pragma_store().write() {
        m.clear();
    }
}

/// 读一张表的物理列（列名, SQLite 类型），带进程内缓存。
/// `resources.rs::hydrate_columns` 与 registry 自身共用这一份 PRAGMA 结果，
/// 避免「两套物理列清单」再次分叉。
pub async fn pragma_columns(db: &CmsDb, table: &str) -> Vec<(String, String)> {
    if !is_ident(table) {
        eprintln!("[registry] 拒绝非法表名 PRAGMA：{table:?}");
        return Vec::new();
    }
    if let Some(hit) = pragma_store().read().ok().and_then(|m| m.get(table).cloned()) {
        return hit;
    }
    let rows = db
        .query_all(&format!("PRAGMA table_info({table})"), vec![])
        .await
        .unwrap_or_default();
    let out: Vec<(String, String)> = rows
        .iter()
        .map(row_pragma)
        .filter(|(n, _)| !n.is_empty())
        .collect();
    if let Ok(mut m) = pragma_store().write() {
        m.insert(table.to_string(), out.clone());
    }
    out
}

fn row_pragma(r: &Row) -> (String, String) {
    (
        r.try_get::<String>("", "name").unwrap_or_default(),
        r.try_get::<String>("", "type")
            .unwrap_or_default()
            .to_ascii_uppercase(),
    )
}

/// 从 DB 构建一份快照；不写全局状态，便于单测直接断言。
pub async fn build_snapshot(db: &CmsDb) -> Result<Snapshot, String> {
    let rows = db
        .query_all(
            "SELECT kind, label, enabled, sort_order FROM content_types ORDER BY sort_order, kind",
            vec![],
        )
        .await
        .map_err(|e| format!("content_types 读取失败：{e}"))?;
    let kinds: Vec<KindMeta> = rows
        .iter()
        .map(|r| KindMeta {
            kind: r.try_get::<String>("", "kind").unwrap_or_default(),
            label: r.try_get::<String>("", "label").unwrap_or_default(),
            enabled: r.try_get::<i64>("", "enabled").unwrap_or(0) != 0,
            sort_order: r.try_get::<i64>("", "sort_order").unwrap_or(0),
        })
        .filter(|k| !k.kind.is_empty())
        .collect();
    if kinds.is_empty() {
        return Err("content_types 为空，无法确定业务域清单".into());
    }

    // 迁移期一致性断言：旧常量必须是 DB 域的子集。
    // ADR 原文要求「不一致即启动失败」，但 R3 验收要求「新增域只改 DB」——
    // 若断言成「完全相等」，新增域反而会启动失败。故收紧为单向子集：
    // DB 少一个旧域 = 破坏性变更（拒绝启用 registry），DB 多一个域 = 合法扩展。
    let have: HashSet<&str> = kinds.iter().map(|k| k.kind.as_str()).collect();
    let missing: Vec<&str> = LEGACY_KINDS
        .iter()
        .copied()
        .filter(|k| !have.contains(k))
        .collect();
    if !missing.is_empty() {
        return Err(format!("content_types 缺少基准业务域（{LEGACY_KINDS:?} 中有项缺失）：{missing:?}"));
    }
    for k in &kinds {
        if !is_ident(&k.kind) {
            return Err(format!("业务域标识符不合法：{:?}", k.kind));
        }
    }

    let select_cols = derive_select_cols(db).await?;
    let version = version_of(db).await;
    Ok(Snapshot { kinds, select_cols, version })
}

/// `SELECT_COLS` 派生：框架列 ∪ `field_def.store='column'` 声明的列，
/// 逐项校验「真实存在于 articles 物理列」+ 标识符白名单。
/// 输出顺序 = 旧清单顺序（保证 12 端点响应逐字段等价）+ 新增列按名称追加。
pub async fn derive_select_cols(db: &CmsDb) -> Result<Vec<String>, String> {
    let physical: HashSet<String> = pragma_columns(db, "articles")
        .await
        .into_iter()
        .map(|(n, _)| n)
        .collect();
    if physical.is_empty() {
        return Err("articles PRAGMA 读不到物理列".into());
    }
    let declared = db
        .query_all(
            "SELECT column_name FROM field_def \
             WHERE tenant_id = 't_demo' AND enabled = 1 AND store = 'column' \
             AND column_name IS NOT NULL",
            vec![],
        )
        .await
        .map_err(|e| format!("field_def 读取失败：{e}"))?;
    let mut wanted: HashSet<String> = FRAME_COLS.iter().map(|s| (*s).to_string()).collect();
    for r in &declared {
        let raw = r.try_get::<String>("", "column_name").unwrap_or_default();
        // `coords` 一行声明两列：`column_name = 'lat,lng'`
        for part in raw.split(',') {
            let c = part.trim();
            if !c.is_empty() {
                wanted.insert(c.to_string());
            }
        }
    }
    for c in &wanted {
        if !is_ident(c) {
            return Err(format!("field_def 声明了非法列名：{c:?}"));
        }
        if !physical.contains(c) {
            return Err(format!("field_def 声明的列不存在于 articles：{c:?}"));
        }
    }
    // 旧清单不得少列：少了就是「静默丢字段」，宁可整体回退。
    let missing_legacy: Vec<&str> = LEGACY_SELECT_COLS
        .iter()
        .copied()
        .filter(|c| !wanted.contains(*c))
        .collect();
    if !missing_legacy.is_empty() {
        return Err(format!("派生列清单缺少 R2 既有列：{missing_legacy:?}"));
    }

    let mut out: Vec<String> = LEGACY_SELECT_COLS
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    let mut extra: Vec<String> = wanted
        .into_iter()
        .filter(|c| !out.contains(c))
        .collect();
    extra.sort();
    out.extend(extra);
    Ok(out)
}

async fn stat(db: &CmsDb, sql: &str) -> String {
    db.query_one(sql, vec![])
        .await
        .ok()
        .flatten()
        .map(|r| {
            format!(
                "{}/{}",
                r.try_get::<i64>("", "n").unwrap_or(0),
                r.try_get::<String>("", "ts").unwrap_or_default()
            )
        })
        .unwrap_or_else(|| "?".into())
}

async fn version_of(db: &CmsDb) -> String {
    let ct = stat(db, "SELECT COUNT(*) AS n, COALESCE(MAX(updated_at),'') AS ts FROM content_types").await;
    let fd = stat(db, "SELECT COUNT(*) AS n, COALESCE(MAX(updated_at),'') AS ts FROM field_def").await;
    format!("ct={ct}|fd={fd}")
}

/// 启动期载入；失败时**不 panic**，打印 ERROR 并保持 `None`（运行时走 LEGACY），
/// 避免异常库/空库直接拒绝服务。状态可由 `/zb/api/v2/registry` 观察。
pub async fn bootstrap(db: &CmsDb) {
    if !enabled() {
        eprintln!("[registry] SCHEMA_REGISTRY=off：使用 R2 硬编码常量");
        return;
    }
    match reload(db).await {
        Ok(s) => eprintln!(
            "[registry] 已载入 {} 个业务域（可见 {}）/ {} 个读取列，version={}",
            s.kinds.len(),
            s.kinds.iter().filter(|k| k.enabled).count(),
            s.select_cols.len(),
            s.version
        ),
        Err(e) => eprintln!("[registry] ERROR 载入失败，降级为 LEGACY 常量：{e}"),
    }
}

/// 元数据写后显式 bump：重新读库并替换快照（ADR「不做定时轮询」）。
pub async fn reload(db: &CmsDb) -> Result<Snapshot, String> {
    let snap = build_snapshot(db).await?;
    if let Ok(mut g) = snapshot_store().write() {
        *g = Some(snap.clone());
    }
    Ok(snap)
}

fn current() -> Option<Snapshot> {
    snapshot_store().read().ok().and_then(|g| g.clone())
}

/// 全部业务域（含内部域 asset），供 `/kinds`、`/health`、`is_kind` 使用。
pub fn all_kinds() -> Vec<String> {
    match current() {
        Some(s) => s.kinds.iter().map(|k| k.kind.clone()).collect(),
        None => LEGACY_KINDS.iter().map(|s| (*s).to_string()).collect(),
    }
}

/// 对前台/后台表单可见的业务域，供 `/schema` 使用。
/// 内部域以 `enabled=0` 表达，不再靠代码里 `.filter(k != "asset")`。
pub fn visible_kinds() -> Vec<String> {
    match current() {
        Some(s) => s
            .kinds
            .iter()
            .filter(|k| k.enabled)
            .map(|k| k.kind.clone())
            .collect(),
        None => LEGACY_KINDS
            .iter()
            .copied()
            .filter(|k| *k != INTERNAL_KIND)
            .map(str::to_string)
            .collect(),
    }
}

/// `kind` 白名单。所有 v2 路由入口走这里，仍是防 SQL 注入的第一道闸。
pub fn is_kind(kind: &str) -> bool {
    all_kinds().iter().any(|k| k == kind)
}

/// `articles` 读取列（动态派生），供 `store.rs` 拼 SELECT 与解析行。
pub fn select_cols() -> Vec<String> {
    match current() {
        Some(s) => s.select_cols.clone(),
        None => LEGACY_SELECT_COLS.iter().map(|s| (*s).to_string()).collect(),
    }
}

pub fn version() -> String {
    current()
        .map(|s| s.version)
        .unwrap_or_else(|| "legacy".into())
}

/// 自检视图：新增只读端点，不进 12 端点基线，用于 R3 验收与运维排障。
pub fn status() -> Value {
    let s = current();
    json!({
        "enabled": enabled(),
        "mode": if s.is_some() { "database" } else { "legacy" },
        "version": version(),
        "kinds": all_kinds(),
        "visibleKinds": visible_kinds(),
        "selectCols": select_cols(),
        "degraded": s.is_none() && enabled(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use sea_orm::{ConnectOptions, ConnectionTrait, Database, DatabaseConnection};

    async fn fixture() -> (CmsDb, DatabaseConnection) {
        let mut opt = ConnectOptions::new("sqlite::memory:");
        opt.max_connections(1);
        let conn = Database::connect(opt).await.expect("打开内存 SQLite");
        for ddl in [
            "CREATE TABLE content_types (
                kind TEXT PRIMARY KEY, label TEXT, enabled INTEGER DEFAULT 1,
                sort_order INTEGER DEFAULT 0, updated_at TEXT DEFAULT '')",
            "CREATE TABLE field_def (
                tenant_id TEXT, kind TEXT, store TEXT, column_name TEXT,
                enabled INTEGER DEFAULT 1, updated_at TEXT DEFAULT '')",
            "CREATE TABLE articles (
                id TEXT PRIMARY KEY, kind TEXT, title TEXT, summary TEXT, content TEXT,
                status TEXT, featured_image TEXT, gallery TEXT, ext_json TEXT,
                created_at TEXT, updated_at TEXT, author TEXT, tags TEXT, slug TEXT,
                locale TEXT, price INTEGER, address TEXT, lat REAL, lng REAL,
                start_at TEXT, end_at TEXT, contact TEXT, channel TEXT,
                legacy_table TEXT, legacy_id TEXT, sort_order INTEGER, featured INTEGER,
                visibility TEXT, schema_version INTEGER DEFAULT 1, schema_version_id TEXT DEFAULT '')",
        ] {
            conn.execute_unprepared(ddl).await.expect("建表");
        }
        (CmsDb::local(conn.clone()), conn)
    }

    async fn seed_kinds(conn: &DatabaseConnection, extra: &[(&str, i64)]) {
        for (i, k) in LEGACY_KINDS.iter().enumerate() {
            let en = if *k == INTERNAL_KIND { 0 } else { 1 };
            conn.execute_unprepared(&format!(
                "INSERT INTO content_types (kind,label,enabled,sort_order) \
                 VALUES ('{k}','{k}',{en},{})",
                i + 1
            ))
            .await
            .expect("插入业务域");
        }
        for (k, en) in extra {
            conn.execute_unprepared(&format!(
                "INSERT INTO content_types (kind,label,enabled,sort_order) \
                 VALUES ('{k}','{k}',{en},99)"
            ))
            .await
            .expect("插入新增业务域");
        }
    }

    async fn seed_field_defs(conn: &DatabaseConnection) {
        for c in LEGACY_SELECT_COLS {
            if FRAME_COLS.contains(c) {
                continue;
            }
            conn.execute_unprepared(&format!(
                "INSERT INTO field_def (tenant_id,kind,store,column_name,enabled) \
                 VALUES ('t_demo','*','column','{c}',1)"
            ))
            .await
            .expect("插入字段声明");
        }
    }

    #[tokio::test]
    async fn snapshot_keeps_legacy_kinds_and_hides_internal() {
        let (db, conn) = fixture().await;
        seed_kinds(&conn, &[]).await;
        seed_field_defs(&conn).await;
        let s = build_snapshot(&db).await.expect("构建快照");
        assert_eq!(s.kinds.iter().map(|k| k.kind.as_str()).collect::<Vec<_>>(), LEGACY_KINDS);
        assert_eq!(
            s.kinds.iter().filter(|k| k.enabled).count(),
            LEGACY_KINDS.len() - 1,
            "可见域 = 基准清单去掉内部域 asset"
        );
        let mut expected: Vec<String> = LEGACY_SELECT_COLS.iter().map(|s| s.to_string()).collect();
        expected.push("schema_version".into());
        expected.push("schema_version_id".into());
        assert_eq!(s.select_cols, expected);
        assert!(
            s.version.starts_with(&format!("ct={}/", LEGACY_KINDS.len())),
            "版本号应记录 content_types 行数：{}",
            s.version
        );
    }

    #[tokio::test]
    async fn new_domain_from_db_only_needs_one_row() {
        let (db, conn) = fixture().await;
        seed_kinds(&conn, &[("r3probe", 1)]).await;
        seed_field_defs(&conn).await;
        let s = build_snapshot(&db).await.expect("构建快照");
        assert!(s.kinds.iter().any(|k| k.kind == "r3probe"));
        assert_eq!(s.kinds.iter().filter(|k| k.enabled).count(), LEGACY_KINDS.len());
    }

    #[tokio::test]
    async fn missing_legacy_domain_is_rejected() {
        let (db, conn) = fixture().await;
        // 故意漏插基准清单里的第一个非内部域
        let skipped = LEGACY_KINDS
            .iter()
            .copied()
            .find(|k| *k != INTERNAL_KIND)
            .expect("基准清单不能只有内部域");
        for (i, k) in LEGACY_KINDS.iter().enumerate() {
            if *k == skipped {
                continue;
            }
            let en = if *k == INTERNAL_KIND { 0 } else { 1 };
            conn.execute_unprepared(&format!(
                "INSERT INTO content_types (kind,label,enabled,sort_order) VALUES ('{k}','{k}',{en},{})",
                i + 1
            ))
            .await
            .unwrap();
        }
        seed_field_defs(&conn).await;
        let e = build_snapshot(&db).await.unwrap_err();
        assert!(e.contains(skipped), "应指出缺失的域 {skipped}：{e}");
    }

    #[tokio::test]
    async fn new_column_in_field_def_is_picked_up() {
        let (db, conn) = fixture().await;
        seed_kinds(&conn, &[]).await;
        seed_field_defs(&conn).await;
        conn.execute_unprepared(
            "INSERT INTO field_def (tenant_id,kind,store,column_name,enabled) \
             VALUES ('t_demo','*','column','visibility',1)",
        )
        .await
        .unwrap();
        let s = build_snapshot(&db).await.expect("构建快照");
        assert!(s.select_cols.contains(&"visibility".to_string()));
        assert_eq!(s.select_cols.len(), LEGACY_SELECT_COLS.len() + 3);
    }

    #[tokio::test]
    async fn injected_or_nonexistent_column_is_rejected() {
        let (db, conn) = fixture().await;
        seed_kinds(&conn, &[]).await;
        seed_field_defs(&conn).await;
        conn.execute_unprepared(
            "INSERT INTO field_def (tenant_id,kind,store,column_name,enabled) \
             VALUES ('t_demo','*','column','title); DROP TABLE articles;--',1)",
        )
        .await
        .unwrap();
        let e = derive_select_cols(&db).await.unwrap_err();
        assert!(e.contains("非法列名") || e.contains("不存在"), "{e}");
    }

    #[test]
    fn ident_whitelist() {
        assert!(is_ident("start_at"));
        assert!(is_ident("r3probe"));
        assert!(!is_ident("Title"));
        assert!(!is_ident("1abc"));
        assert!(!is_ident("a;DROP"));
        assert!(!is_ident(""));
    }
}
