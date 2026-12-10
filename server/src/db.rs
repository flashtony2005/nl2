//! 数据库连接 + 版本化迁移（TD-1：SeaORM 固定表，无本体动态建模）+ 种子数据。
//!
//! 表结构是**编译期固定的 DDL**；Phase 2 引入复杂查询时再为各表补
//! SeaORM entity 结构体，Phase 1 统一资源网关直接走参数化 SQL。
//!
//! Schema 演进规则：建表/补列一律走 `_migrations` 记录的版本化迁移
//! （见 `MIGRATIONS`），**已发布的 version 只追加、不修改**；
//! 种子数据保持幂等（判空即插），与迁移解耦。

use sea_orm::{ConnectOptions, Database, Statement};
use sea_orm::Value as SqlValue;
use std::time::Duration;

use crate::{auth::hash_password, cmsdb::CmsDb};

/// 连接：TURSO_URL → Turso 远程；否则本地 SQLite 文件
pub async fn connect() -> CmsDb {
    match std::env::var("TURSO_URL") {
        Ok(_) => CmsDb::connect().await.expect("Turso 连接失败"),
        Err(_) => {
            let url = std::env::var("DATABASE_URL").unwrap_or_else(|_| "sqlite:./cms.db?mode=rwc".into());
            let mut opts = ConnectOptions::new(url);
            opts.max_connections(5).connect_timeout(Duration::from_secs(30));
            let db = Database::connect(opts).await.expect("数据库连接失败");
            CmsDb::local(db)
        }
    }
}

fn exec(sql: &str) -> sea_orm::Statement {
    sea_orm::Statement::from_string(sea_orm::DatabaseBackend::Sqlite, sql.to_string())
}

/// ── 版本化迁移 ────────────────────────────────────────────────────────────
struct Migration {
    version: &'static str,
    name: &'static str,
    /// true：单条 SQL 失败被忽略（旧库补列——列已存在属预期）；false：失败即 panic
    lenient: bool,
    sqls: &'static [&'static str],
}

const MIGRATIONS: &[Migration] = &[
    Migration {
        version: "0001_base_schema",
        name: "base tables",
        lenient: false,
        sqls: &[
        "CREATE TABLE IF NOT EXISTS tenants (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, nickname TEXT NOT NULL,
            email TEXT DEFAULT '', password_hash TEXT NOT NULL, role TEXT NOT NULL, tenant_id TEXT NOT NULL,
            status INTEGER NOT NULL DEFAULT 1, must_change_password INTEGER DEFAULT 0,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS articles (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            title TEXT DEFAULT '', summary TEXT DEFAULT '', content TEXT DEFAULT '',
            status TEXT DEFAULT 'draft', author TEXT DEFAULT '', tags TEXT DEFAULT '[]',
            slug TEXT DEFAULT '', featured_image TEXT, published_at TEXT,
            meta_title TEXT, meta_description TEXT, featured INTEGER DEFAULT 0,
            scheduled_at TEXT DEFAULT '', canonical_url TEXT DEFAULT '',
            visibility TEXT DEFAULT 'public', locale TEXT DEFAULT 'zh',
            views INTEGER DEFAULT 0,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS pages (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            title TEXT DEFAULT '', slug TEXT DEFAULT '', content TEXT DEFAULT '',
            status TEXT DEFAULT 'draft', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS products (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            name TEXT DEFAULT '', price REAL DEFAULT 0, description TEXT DEFAULT '',
            status TEXT DEFAULT 'draft', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS media_items (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            name TEXT DEFAULT '', url TEXT DEFAULT '', size INTEGER DEFAULT 0, kind TEXT DEFAULT 'image',
            thumbnail TEXT, large TEXT, width INTEGER DEFAULT 0, height INTEGER DEFAULT 0,
            srcset TEXT,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_articles_tenant ON articles(tenant_id, updated_at)",
        "CREATE TABLE IF NOT EXISTS customers (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            name TEXT DEFAULT '', phone TEXT DEFAULT '', source TEXT DEFAULT '',
            tags TEXT DEFAULT '[]', priority TEXT DEFAULT 'normal', note TEXT DEFAULT '',
            last_contact_at TEXT DEFAULT '',
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS leads (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            name TEXT DEFAULT '', phone TEXT DEFAULT '', interest TEXT DEFAULT '',
            source TEXT DEFAULT '', status TEXT DEFAULT 'new',
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS forms (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            title TEXT DEFAULT '', descr TEXT DEFAULT '', field_count INTEGER DEFAULT 0,
            submissions INTEGER DEFAULT 0, status TEXT DEFAULT 'published',
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS form_submissions (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            form_id TEXT DEFAULT '', data TEXT DEFAULT '',
            created_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS approvals (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            action TEXT DEFAULT 'publish', target TEXT DEFAULT '',
            requested_by TEXT DEFAULT '', risk TEXT DEFAULT 'low',
            status TEXT DEFAULT 'pending', summary TEXT DEFAULT '',
            payload TEXT, decided_at TEXT,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS ai_tasks (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            title TEXT DEFAULT '', capability TEXT DEFAULT '',
            status TEXT DEFAULT 'running', result TEXT,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS workflows (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            name TEXT DEFAULT '', trigger_expr TEXT DEFAULT '',
            event TEXT DEFAULT '',
            steps TEXT DEFAULT '',
            step_count INTEGER DEFAULT 1, enabled INTEGER DEFAULT 1,
            last_run_at TEXT,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS ai_audit_log (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            actor TEXT DEFAULT '', actor_role TEXT DEFAULT '',
            capability TEXT DEFAULT '', decision TEXT DEFAULT '',
            target_id TEXT DEFAULT '', detail TEXT DEFAULT '',
            created_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS integrations (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            key TEXT DEFAULT '', name TEXT DEFAULT '', descr TEXT DEFAULT '',
            category TEXT DEFAULT 'seo', connected INTEGER DEFAULT 0,
            api_key TEXT DEFAULT '',
            oauth_provider TEXT, oauth_client_id TEXT, oauth_client_secret TEXT, oauth_token TEXT,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        // ── P4 商业层：会员 / 评论 / 订阅 / 邮件 / 出站 Webhook ──
        "CREATE TABLE IF NOT EXISTS members (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE, name TEXT DEFAULT '',
            password_hash TEXT NOT NULL, status INTEGER DEFAULT 1,
            plan TEXT DEFAULT 'free', stripe_customer_id TEXT DEFAULT '',
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS comments (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            article_id TEXT DEFAULT '', parent_id TEXT DEFAULT '',
            author_name TEXT DEFAULT '', author_email TEXT DEFAULT '',
            member_id TEXT DEFAULT '', content TEXT DEFAULT '',
            status TEXT DEFAULT 'approved', created_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS subscribers (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE, name TEXT DEFAULT '', status TEXT DEFAULT 'active',
            created_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS tiers (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            name TEXT DEFAULT '', slug TEXT DEFAULT '', description TEXT DEFAULT '',
            price_monthly REAL DEFAULT 0, price_yearly REAL DEFAULT 0,
            stripe_price_id TEXT DEFAULT '', features TEXT DEFAULT '[]', active INTEGER DEFAULT 1,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS webhook_subscriptions (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            event TEXT DEFAULT '', url TEXT DEFAULT '', secret TEXT DEFAULT '',
            active INTEGER DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS webhook_deliveries (
            id TEXT PRIMARY KEY, sub_id TEXT DEFAULT '', tenant_id TEXT NOT NULL,
            event TEXT DEFAULT '', payload TEXT DEFAULT '', status TEXT DEFAULT 'pending',
            attempts INTEGER DEFAULT 0, last_error TEXT DEFAULT '', created_at TEXT NOT NULL)",
        // ── 站点级设置（主题 / 模板 / 品牌）：KV 表，发布者在后台统一设定 ──
        "CREATE TABLE IF NOT EXISTS site_settings (
            key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '',
            tenant_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        // ── 首页区块：独立 CMS 资源表（关于 / 组织 / 实验 / Web3 四个内容块）──
        // 由后台「设置 → 站点外观 → 首页区块」维护，公开站点经 /api/public/sections 消费。
        // body 存区块结构化内容（JSON 文本），读时还原为对象。
        "CREATE TABLE IF NOT EXISTS sections (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            slug TEXT NOT NULL, title TEXT DEFAULT '',
            subtitle TEXT DEFAULT '', body TEXT DEFAULT '{}',
            icon TEXT DEFAULT '', sort INTEGER DEFAULT 0,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            UNIQUE(tenant_id, slug))",
        // ── 事件生态（统一事件日志：阅读/注册/评论/订阅等，统计看板的数据源）──
        "CREATE TABLE IF NOT EXISTS events (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            type TEXT NOT NULL, ref_id TEXT DEFAULT '', ref_key TEXT DEFAULT '',
            payload TEXT DEFAULT '', created_at TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_events_tenant_type ON events(tenant_id, type, created_at)",
        // ── 导航与页脚链接：独立管理表（取代 site_settings.home JSON 里整块编辑的
        //    nav.links / footer.links）。grp 分 nav | footer 两组，可独立增删改/
        //    排序/启停/新窗口；UNIQUE(tenant_id, grp, href) 防同组重复目标地址。
        "CREATE TABLE IF NOT EXISTS nav_links (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            grp TEXT NOT NULL DEFAULT 'nav',
            label TEXT NOT NULL DEFAULT '', href TEXT NOT NULL DEFAULT '',
            target TEXT DEFAULT '',
            sort INTEGER DEFAULT 0, enabled INTEGER DEFAULT 1,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            UNIQUE(tenant_id, grp, href))",
        "CREATE INDEX IF NOT EXISTS idx_nav_links_grp ON nav_links(tenant_id, grp, sort)",
        // ── 主页置顶文章：精确编排「哪几篇上主页、顺序、置顶」
        //    slot 区分展示位（writing / series），enabled=0 临时下架不动排序。
        "CREATE TABLE IF NOT EXISTS home_pins (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            slot TEXT NOT NULL DEFAULT 'writing',
            article_id TEXT NOT NULL,
            sort INTEGER DEFAULT 0, enabled INTEGER DEFAULT 1,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            UNIQUE(tenant_id, slot, article_id))",
        ]},
    // 旧库补列：服务存量库升级；新库列已在 0001 建齐，这些 ALTER 会因
    // "duplicate column name" 失败——lenient=true 忽略，保持幂等。
    // 注意：必须先于任何种子执行（历史版本把补列放在 users 判空 return
    // 之后，导致存量库补列永不生效、空库种子引用缺列直接 panic）。
    Migration {
        version: "0002_compat_columns",
        name: "legacy column backfill",
        lenient: true,
        sqls: &[
            "ALTER TABLE users ADD COLUMN must_change_password INTEGER DEFAULT 0",
            "ALTER TABLE users ADD COLUMN email TEXT DEFAULT ''",
            "ALTER TABLE integrations ADD COLUMN oauth_provider TEXT",
            "ALTER TABLE integrations ADD COLUMN oauth_client_id TEXT",
            "ALTER TABLE integrations ADD COLUMN oauth_client_secret TEXT",
            "ALTER TABLE integrations ADD COLUMN oauth_token TEXT",
            "ALTER TABLE media_items ADD COLUMN thumbnail TEXT",
            "ALTER TABLE media_items ADD COLUMN large TEXT",
            "ALTER TABLE media_items ADD COLUMN width INTEGER DEFAULT 0",
            "ALTER TABLE media_items ADD COLUMN height INTEGER DEFAULT 0",
            "ALTER TABLE workflows ADD COLUMN steps TEXT",
            "ALTER TABLE workflows ADD COLUMN event TEXT",
            "ALTER TABLE integrations ADD COLUMN api_key TEXT",
            "ALTER TABLE forms ADD COLUMN descr TEXT",
            "ALTER TABLE approvals ADD COLUMN payload TEXT",
            "ALTER TABLE articles ADD COLUMN visibility TEXT DEFAULT 'public'",
            "ALTER TABLE articles ADD COLUMN locale TEXT DEFAULT 'zh'",
            "ALTER TABLE articles ADD COLUMN slug TEXT DEFAULT ''",
            "ALTER TABLE articles ADD COLUMN featured_image TEXT",
            "ALTER TABLE articles ADD COLUMN published_at TEXT",
            "ALTER TABLE articles ADD COLUMN meta_title TEXT",
            "ALTER TABLE articles ADD COLUMN meta_description TEXT",
            "ALTER TABLE articles ADD COLUMN featured INTEGER DEFAULT 0",
            "ALTER TABLE articles ADD COLUMN scheduled_at TEXT DEFAULT ''",
            "ALTER TABLE articles ADD COLUMN canonical_url TEXT DEFAULT ''",
            "ALTER TABLE articles ADD COLUMN views INTEGER DEFAULT 0",
            "ALTER TABLE media_items ADD COLUMN srcset TEXT",
            "ALTER TABLE members ADD COLUMN stripe_customer_id TEXT DEFAULT ''",
        ]},
    // ── Domain Model V1：Agent-first 领域模型（12 张核心表）────────────────
    // 原则：Content 是业务事实，Site 是呈现载体；Template 决定怎么组合，
    // Theme 决定怎么呈现；Channel 是分发出口而非站点部件。
    // 与旧表（articles / pages / products / site_settings …）并存、互不干扰，
    // 旧表不在本轮重构范围。全部 IF NOT EXISTS，保证可重复执行。
    Migration {
        version: "0003_domain_model_v1",
        name: "domain model v1 (12 tables)",
        lenient: false,
        sqls: &[
        // ── Site：呈现载体。只存身份 / 域名 / 语言 / 时区 / 设置，
        //    绝不内联 template_json / theme_json / content_json；
        //    呈现绑定一律走 site_templates / site_themes 关联表。
        "CREATE TABLE IF NOT EXISTS sites (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            slug TEXT NOT NULL UNIQUE,
            domain TEXT,
            description TEXT,
            default_locale TEXT NOT NULL DEFAULT 'en-US',
            timezone TEXT NOT NULL DEFAULT 'UTC',
            status TEXT NOT NULL DEFAULT 'draft',
            settings_json TEXT NOT NULL DEFAULT '{}',
            metadata_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_sites_domain ON sites(domain)",
        "CREATE INDEX IF NOT EXISTS idx_sites_status ON sites(status)",
        // ── Channel：分发出口。type ∈ website / x / wechat / telegram /
        //    newsletter / youtube / tiktok / xiaohongshu / api / custom。
        //    注意：Channel 表示「在哪里分发」，不是「网站的一部分」。
        //    UNIQUE(provider, external_id) 防同一外部渠道重复登记；
        //    SQLite 下 NULL 不参与唯一性判定，纯本地渠道不受影响。
        "CREATE TABLE IF NOT EXISTS channels (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            type TEXT NOT NULL,
            provider TEXT,
            external_id TEXT,
            url TEXT,
            config_json TEXT NOT NULL DEFAULT '{}',
            metadata_json TEXT NOT NULL DEFAULT '{}',
            status TEXT NOT NULL DEFAULT 'active',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_channels_type ON channels(type)",
        "CREATE INDEX IF NOT EXISTS idx_channels_status ON channels(status)",
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_channels_provider_external
            ON channels(provider, external_id)",
        // ── Content：最核心的一张。V1 不为每种类型建业务表，统一由 type 区分
        //    （profile / article / organization / project / product /
        //     experiment / link / media / event / custom）；
        //    类型专属字段全部进 data_json，以后扩展新类型无需改库。
        "CREATE TABLE IF NOT EXISTS contents (
            id TEXT PRIMARY KEY,
            type TEXT NOT NULL,
            slug TEXT,
            title TEXT,
            summary TEXT,
            status TEXT NOT NULL DEFAULT 'draft',
            locale TEXT NOT NULL DEFAULT 'en-US',
            data_json TEXT NOT NULL DEFAULT '{}',
            metadata_json TEXT NOT NULL DEFAULT '{}',
            author_id TEXT,
            version INTEGER NOT NULL DEFAULT 1,
            published_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_contents_type ON contents(type)",
        "CREATE INDEX IF NOT EXISTS idx_contents_status ON contents(status)",
        "CREATE INDEX IF NOT EXISTS idx_contents_slug ON contents(slug)",
        "CREATE INDEX IF NOT EXISTS idx_contents_locale ON contents(locale)",
        "CREATE INDEX IF NOT EXISTS idx_contents_published ON contents(published_at)",
        // ── Context：Agent 的语义上下文，不等价于传统 Tag。
        //    自身可携带 audience / intent / industry / region 等语义，
        //    供 Analyst 做交叉查询而非简单 tag 匹配；parent_id 支持层级。
        "CREATE TABLE IF NOT EXISTS contexts (
            id TEXT PRIMARY KEY,
            type TEXT NOT NULL,
            name TEXT NOT NULL,
            slug TEXT NOT NULL UNIQUE,
            description TEXT,
            data_json TEXT NOT NULL DEFAULT '{}',
            metadata_json TEXT NOT NULL DEFAULT '{}',
            parent_id TEXT,
            status TEXT NOT NULL DEFAULT 'active',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_contexts_type ON contexts(type)",
        "CREATE INDEX IF NOT EXISTS idx_contexts_parent ON contexts(parent_id)",
        "CREATE INDEX IF NOT EXISTS idx_contexts_status ON contexts(status)",
        // ── Content ↔ Context：多对多 + 角色 / 权重。
        //    role ∈ primary / secondary / audience / topic / intent
        "CREATE TABLE IF NOT EXISTS content_contexts (
            content_id TEXT NOT NULL,
            context_id TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'primary',
            weight REAL NOT NULL DEFAULT 1.0,
            created_at TEXT NOT NULL,
            PRIMARY KEY (content_id, context_id),
            FOREIGN KEY (content_id) REFERENCES contents(id) ON DELETE CASCADE,
            FOREIGN KEY (context_id) REFERENCES contexts(id) ON DELETE CASCADE)",
        "CREATE INDEX IF NOT EXISTS idx_content_contexts_context
            ON content_contexts(context_id)",
        // ── Content ↔ Channel：同一 Content 可进入多个渠道
        //    （Article A → Website + X + Newsletter），
        //    是后续 Producer / Executor 分发链路的关键基础。
        "CREATE TABLE IF NOT EXISTS content_channels (
            content_id TEXT NOT NULL,
            channel_id TEXT NOT NULL,
            external_id TEXT,
            external_url TEXT,
            status TEXT NOT NULL DEFAULT 'active',
            published_at TEXT,
            metadata_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (content_id, channel_id),
            FOREIGN KEY (content_id) REFERENCES contents(id) ON DELETE CASCADE,
            FOREIGN KEY (channel_id) REFERENCES channels(id) ON DELETE CASCADE)",
        "CREATE INDEX IF NOT EXISTS idx_content_channels_channel
            ON content_channels(channel_id)",
        "CREATE INDEX IF NOT EXISTS idx_content_channels_status
            ON content_channels(status)",
        // ── Template：决定「怎么组合」。type ∈ site / home / article /
        //    listing / project / product / landing / custom
        "CREATE TABLE IF NOT EXISTS templates (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            slug TEXT NOT NULL UNIQUE,
            type TEXT NOT NULL,
            description TEXT,
            status TEXT NOT NULL DEFAULT 'draft',
            metadata_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_templates_type ON templates(type)",
        "CREATE INDEX IF NOT EXISTS idx_templates_status ON templates(status)",
        // ── TemplateVersion：真正的页面结构（definition_json，schema
        //    admin.template.v1）。V1 刻意不建 components / component_versions
        //    / component_props / component_bindings 等表——否则等于重新发明
        //    Webflow / Elementor。section + component + binding + props
        //    直接声明在 definition_json 内即可；等真出现「多模板共用组件 /
        //    组件市场 / 第三方组件」需求再抽 Component Registry。
        "CREATE TABLE IF NOT EXISTS template_versions (
            id TEXT PRIMARY KEY,
            template_id TEXT NOT NULL,
            version INTEGER NOT NULL,
            definition_json TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'draft',
            created_at TEXT NOT NULL,
            UNIQUE(template_id, version),
            FOREIGN KEY (template_id) REFERENCES templates(id) ON DELETE CASCADE)",
        "CREATE INDEX IF NOT EXISTS idx_template_versions_template
            ON template_versions(template_id)",
        // ── Site ↔ Template：路由到模板的绑定（/ → PersonalBrandHome）。
        "CREATE TABLE IF NOT EXISTS site_templates (
            site_id TEXT NOT NULL,
            template_id TEXT NOT NULL,
            route TEXT NOT NULL,
            is_default INTEGER NOT NULL DEFAULT 0,
            config_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (site_id, template_id, route),
            FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE,
            FOREIGN KEY (template_id) REFERENCES templates(id) ON DELETE CASCADE)",
        "CREATE INDEX IF NOT EXISTS idx_site_templates_route
            ON site_templates(site_id, route)",
        // ── Theme：决定「怎么呈现」。这里只放元数据，
        //    真正的 tokens / components 在 theme_versions。
        "CREATE TABLE IF NOT EXISTS themes (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            slug TEXT NOT NULL UNIQUE,
            description TEXT,
            status TEXT NOT NULL DEFAULT 'draft',
            metadata_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_themes_status ON themes(status)",
        // ── ThemeVersion：tokens_json（color / typography / spacing /
        //    layout / radius）+ components_json，供外部 Renderer 消费。
        "CREATE TABLE IF NOT EXISTS theme_versions (
            id TEXT PRIMARY KEY,
            theme_id TEXT NOT NULL,
            version INTEGER NOT NULL,
            tokens_json TEXT NOT NULL,
            components_json TEXT NOT NULL DEFAULT '{}',
            status TEXT NOT NULL DEFAULT 'draft',
            created_at TEXT NOT NULL,
            UNIQUE(theme_id, version),
            FOREIGN KEY (theme_id) REFERENCES themes(id) ON DELETE CASCADE)",
        "CREATE INDEX IF NOT EXISTS idx_theme_versions_theme
            ON theme_versions(theme_id)",
        // ── Site ↔ Theme：一个站点可挂多套主题，is_default 标记生效者。
        "CREATE TABLE IF NOT EXISTS site_themes (
            site_id TEXT NOT NULL,
            theme_id TEXT NOT NULL,
            is_default INTEGER NOT NULL DEFAULT 0,
            config_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (site_id, theme_id),
            FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE,
            FOREIGN KEY (theme_id) REFERENCES themes(id) ON DELETE CASCADE)",
        "CREATE INDEX IF NOT EXISTS idx_site_themes_default
            ON site_themes(site_id, is_default)",
        ]},
    // ── 创作者社区 P0：邀请制注册 + 内容售卖分级 ────────────────────────────
    // invite_codes：邀请码（额度制，好友凭码注册后 used+1 核销）。
    // members.invited_by：注册来源（邀请人 member id；非空 = 邀请加入）。
    // articles.paid_level：售卖分级 0 公开 / 1 订阅会员 / 2 积分买断 / 3 邀请专享，
    //   优先于旧 visibility 字段；price_points 为积分买断单价（P1 积分商城消费）。
    // lenient=true：旧库重放时 ALTER 重复列失败属预期，静默忽略保幂等。
    Migration {
        version: "0004_community_paywall",
        name: "invite codes + article paywall levels",
        lenient: true,
        sqls: &[
        "CREATE TABLE IF NOT EXISTS invite_codes (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            code TEXT NOT NULL, owner_member_id TEXT DEFAULT '',
            quota INTEGER DEFAULT 1, used INTEGER DEFAULT 0,
            expires_at TEXT DEFAULT '', enabled INTEGER DEFAULT 1,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            UNIQUE(tenant_id, code))",
        "CREATE INDEX IF NOT EXISTS idx_invite_codes_owner ON invite_codes(tenant_id, owner_member_id)",
        "ALTER TABLE members ADD COLUMN invited_by TEXT DEFAULT ''",
        "ALTER TABLE articles ADD COLUMN paid_level INTEGER DEFAULT 0",
        "ALTER TABLE articles ADD COLUMN price_points INTEGER DEFAULT 0",
        ]},
    // ── 创作者社区 P1：积分 / 订单（人工确认收款）/ 兑码 ─────────────────────
    // points_ledger：积分流水（唯一事实源）。余额 = SUM(delta)；balance_after
    //   为写入时快照，便于对账。reason ∈ signin/purchase/redeem/recharge/
    //   invite_reward/adjust；ref_id：purchase=文章id、invite_reward=新会员id、
    //   recharge/redeem=订单号或兑码id。
    // orders：收款单一入口。channel 预留 manual/code/wechat（P1 仅人工确认）；
    //   status pending→paid（确认收款时原子 UPDATE ... WHERE status='pending'
    //   防重复发货）；biz_type points_recharge 充积分 / plan 开通订阅。
    // redeem_codes：一次性兑码（kind points=充积分 / plan_days=会员天数）。
    // members.plan_expires_at：订阅到期时间（空=不限期）；付费墙判定
    //   plan != 'free' 且（未设过期 或 未到期）。
    Migration {
        version: "0005_points_orders",
        name: "points ledger + orders + redeem codes",
        lenient: true,
        sqls: &[
        "CREATE TABLE IF NOT EXISTS points_ledger (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            member_id TEXT NOT NULL, delta INTEGER NOT NULL,
            balance_after INTEGER NOT NULL DEFAULT 0,
            reason TEXT NOT NULL DEFAULT 'adjust',
            ref_id TEXT DEFAULT '', note TEXT DEFAULT '',
            created_at TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_points_ledger_member ON points_ledger(tenant_id, member_id, created_at)",
        "CREATE TABLE IF NOT EXISTS orders (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            order_no TEXT NOT NULL, member_id TEXT NOT NULL,
            biz_type TEXT NOT NULL DEFAULT 'points_recharge',
            tier_id TEXT DEFAULT '', points INTEGER DEFAULT 0, plan_days INTEGER DEFAULT 0,
            amount_cents INTEGER DEFAULT 0, channel TEXT DEFAULT 'manual',
            status TEXT DEFAULT 'pending', ref_no TEXT DEFAULT '',
            paid_at TEXT DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            UNIQUE(tenant_id, order_no))",
        "CREATE INDEX IF NOT EXISTS idx_orders_member ON orders(tenant_id, member_id, created_at)",
        "CREATE TABLE IF NOT EXISTS redeem_codes (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            code TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'points',
            value INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'unused',
            used_by TEXT DEFAULT '', used_at TEXT DEFAULT '',
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            UNIQUE(tenant_id, code))",
        "ALTER TABLE members ADD COLUMN plan_expires_at TEXT DEFAULT ''",
        ]},

    // ── 0006_hardening（F1/F2 配套）────────────────────────────────
    // 1) 会员邮箱唯一：先清理历史重复（保留同邮箱中 id 最小者），再建部分唯一索引，
    //    空邮箱不参与（大量会员未填邮箱，纳入会误伤）。
    // 2) 社区表补索引：订单按状态/渠道筛选、积分流水按会员/原因查重、兑码核销。
    // 3) order_fulfill_log：发货 outbox。fulfill_order 的每个动作先占位再执行，
    //    中途失败留痕可重试，杜绝「已扣款未发货」。
    Migration {
        version: "0006_hardening",
        name: "0006_hardening",
        lenient: true,
        sqls: &[
        "DELETE FROM members WHERE email <> '' AND id NOT IN (\
            SELECT MIN(id) FROM members WHERE email <> '' GROUP BY tenant_id, email)",
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_members_email ON members(tenant_id, email) WHERE email <> ''",
        "CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(tenant_id, status, created_at)",
        "CREATE INDEX IF NOT EXISTS idx_orders_channel ON orders(tenant_id, channel, status)",
        "CREATE INDEX IF NOT EXISTS idx_ledger_member ON points_ledger(tenant_id, member_id, created_at)",
        "CREATE INDEX IF NOT EXISTS idx_ledger_reason ON points_ledger(tenant_id, reason, ref_id)",
        "CREATE INDEX IF NOT EXISTS idx_invite_codes_code ON invite_codes(tenant_id, code)",
        "CREATE INDEX IF NOT EXISTS idx_redeem_codes_status ON redeem_codes(tenant_id, status)",
        "CREATE INDEX IF NOT EXISTS idx_members_plan_expiry ON members(tenant_id, plan_expires_at)",
        "CREATE INDEX IF NOT EXISTS idx_members_invited_by ON members(tenant_id, invited_by)",
        "CREATE TABLE IF NOT EXISTS order_fulfill_log (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
            order_id TEXT NOT NULL, order_no TEXT NOT NULL,
            stage_key TEXT NOT NULL, stage TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            attempts INTEGER NOT NULL DEFAULT 0,
            last_error TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            UNIQUE(tenant_id, order_id, stage_key))",
        "CREATE INDEX IF NOT EXISTS idx_fulfill_pending ON order_fulfill_log(tenant_id, status)",
        // F4：users.token_version 用于作废旧 token（改密 / 管理员踢下线）
        "ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1",
        ],
    },
    // ── 0007_process_state（G2 配套）──────────────────────────────
    // 1) login_locks：登录失败计数/锁定落库（原为进程内 Mutex，重启即清、多实例不共享）。
    // 2) webhook_deliveries.updated_at：投递重试的退避基准（每次尝试刷新）。
    Migration {
        version: "0007_process_state",
        name: "0007_process_state",
        lenient: true,
        sqls: &[
        "CREATE TABLE IF NOT EXISTS login_locks (\
            username TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, \
            locked_until TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL)",
        "ALTER TABLE webhook_deliveries ADD COLUMN updated_at TEXT DEFAULT ''",
        ],
    },
    // ── 0008_audit（P2 配套）────────────────────────────────────
    // audit_log：/api 写操作审计（谁、何时、对哪个路径、结果状态与耗时）。
    Migration {
        version: "0008_audit",
        name: "0008_audit",
        lenient: true,
        sqls: &[
        "CREATE TABLE IF NOT EXISTS audit_log (\
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, \
            user_id TEXT DEFAULT '', username TEXT DEFAULT '', \
            method TEXT DEFAULT '', path TEXT DEFAULT '', \
            status INTEGER DEFAULT 0, duration_ms INTEGER DEFAULT 0, \
            request_id TEXT DEFAULT '', created_at TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(tenant_id, created_at)",
        ],
    },
    // ── 0009_article_dispatches（域模型收敛：一稿多投下沉）────────────
    // article_dispatches：一篇文章分发到多个渠道的记录（原域模型 content_channels 的下沉版）。
    // channel 为渠道标识文本（如 website / x / wechat），不做外键——渠道定义随域模型一并移除。
    Migration {
        version: "0009_article_dispatches",
        name: "0009_article_dispatches",
        lenient: true,
        sqls: &[
        "CREATE TABLE IF NOT EXISTS article_dispatches (\
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, \
            article_id TEXT NOT NULL, channel TEXT NOT NULL DEFAULT '', \
            external_url TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'active', \
            dispatched_at TEXT DEFAULT '', note TEXT DEFAULT '', \
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_dispatch_unique ON article_dispatches(tenant_id, article_id, channel)",
        "CREATE INDEX IF NOT EXISTS idx_dispatch_article ON article_dispatches(tenant_id, article_id)",
        ],
    },
    // ── 0010_webhook_events（P0-3 配套：入站 Webhook 事件落库）────────
    // 入站事件的单一事实源：既做 event_id 去重（Stripe 会重投），
    // 也做失败重放与日后对账的依据。此前事件**处理完即丢**，
    // 所以既无法重放，也无从知道"Stripe 说投过但库里没变化"。
    // status: received（已入库待处理）/ processed / pending_apply（缺订阅状态机，待阶段 1）/
    //         ignored（未识别类型）/ failed（处理失败，Stripe 会重投）。
    Migration {
        version: "0010_webhook_events",
        name: "0010_webhook_events",
        lenient: true,
        sqls: &[
        "CREATE TABLE IF NOT EXISTS webhook_events (\
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, \
            provider TEXT NOT NULL DEFAULT '', event_id TEXT NOT NULL DEFAULT '', \
            type TEXT NOT NULL DEFAULT '', payload TEXT NOT NULL DEFAULT '', \
            status TEXT NOT NULL DEFAULT 'received', attempts INTEGER NOT NULL DEFAULT 0, \
            last_error TEXT DEFAULT '', applies_at TEXT DEFAULT '', \
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_webhook_event_unique ON webhook_events(tenant_id, provider, event_id)",
        "CREATE INDEX IF NOT EXISTS idx_webhook_event_status ON webhook_events(tenant_id, status, created_at)",
        ],
    },
    // ── 0011_article_kind（段 3：问题页面体系的承载列）──────────────────
    // 问题页不是「同一种文章的另一种排版」，而是**另一种内容意图**：一个页面
    // 只回答一个问题。不给类型判据，就只能靠标签名做 LIKE 子串匹配
    // （`articles?tag=` 现在正是这么干的）—— 名字一改就断链，且 20+ 条问题页
    // 混在文章流里，无法被 sitemap / 列表 / 导航分别对待。
    // 默认 'post' 保证既有行语义不变（零回填）。
    Migration {
        version: "0011_article_kind",
        name: "0011_article_kind",
        lenient: true,
        sqls: &[
        "ALTER TABLE articles ADD COLUMN kind TEXT NOT NULL DEFAULT 'post'",
        "CREATE INDEX IF NOT EXISTS idx_articles_kind ON articles(tenant_id, kind, status)",
        ],
    },
    // ── 0012_seo_redirects（P0-1：重定向表 + 404 监控）────────────────
    // 对标 Rank Math 免费版的重定向管理。为什么现在是刚需：迁移 0011 刚加了
    // kind 列（文章能在 /post/ 与 /problems/ 之间迁移），问题页正在铺开，
    // sitemap 刚从 7 条修到 12 条 —— **URL 面本身在快速变化**。
    // 没有重定向表，改一次 slug 就是一次不报警、查不到的资产流失。
    // not_found_log 的 path 建唯一索引：同一条死链只累加 hits，
    // 避免后台列表被同一条链接刷满（采用方向由前端主动上报，量会大）。
    Migration {
        version: "0012_seo_redirects",
        name: "0012_seo_redirects",
        lenient: true,
        sqls: &[
        "CREATE TABLE IF NOT EXISTS redirects (
            id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL DEFAULT 't_demo',
            from_path TEXT NOT NULL,
            to_path TEXT NOT NULL,
            code INTEGER NOT NULL DEFAULT 301,
            note TEXT NOT NULL DEFAULT '',
            hits INTEGER NOT NULL DEFAULT 0,
            enabled INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT '')",
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_redirect_unique ON redirects(tenant_id, from_path)",
        "CREATE INDEX IF NOT EXISTS idx_redirect_enabled ON redirects(tenant_id, enabled)",
        "CREATE TABLE IF NOT EXISTS not_found_log (
            id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL DEFAULT 't_demo',
            path TEXT NOT NULL,
            referer TEXT NOT NULL DEFAULT '',
            ua TEXT NOT NULL DEFAULT '',
            hits INTEGER NOT NULL DEFAULT 0,
            last_seen TEXT NOT NULL DEFAULT '',
            resolved INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT '')",
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_nf_unique ON not_found_log(tenant_id, path)",
        "CREATE INDEX IF NOT EXISTS idx_nf_resolved ON not_found_log(tenant_id, resolved, hits)",
        ],
    },
    // ── 0013_community_min（P0-2：社区最小闭环 —— 反应 / 举报 / 通知）────
    // 对标 FluentCommunity 的最小可用集：反应 + 楼中楼 + @提及 + 举报。
    // 楼中楼的 parent_id 列已在 0004 就位（写入/读取都已支持），本次补的是
    // 「下半场」：没有反应就没有「读者对读者」，没有通知就不会有人回来看。
    //
    // comment_reactions / comment_reports 的唯一索引都带 member_id：
    // 防重复投票与防重复举报是**库层保证**，不靠应用层先查后写
    // （后者在并发下必然漏。且该项目已有「唯一冲突被 Turso 吞成 Ok(0)」的前车之鉴）。
    Migration {
        version: "0013_community_min",
        name: "0013_community_min",
        lenient: true,
        sqls: &[
        "CREATE TABLE IF NOT EXISTS comment_reactions (
            id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL DEFAULT 't_demo',
            comment_id TEXT NOT NULL,
            member_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT '')",
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_creaction_unique ON comment_reactions(tenant_id, comment_id, member_id, kind)",
        "CREATE INDEX IF NOT EXISTS idx_creaction_comment ON comment_reactions(tenant_id, comment_id)",
        "CREATE TABLE IF NOT EXISTS comment_reports (
            id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL DEFAULT 't_demo',
            comment_id TEXT NOT NULL,
            member_id TEXT NOT NULL,
            reason TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT '')",
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_creport_unique ON comment_reports(tenant_id, comment_id, member_id)",
        "CREATE INDEX IF NOT EXISTS idx_creport_comment ON comment_reports(tenant_id, comment_id)",
        "CREATE TABLE IF NOT EXISTS notifications (
            id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL DEFAULT 't_demo',
            member_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            title TEXT NOT NULL DEFAULT '',
            body TEXT NOT NULL DEFAULT '',
            ref_kind TEXT NOT NULL DEFAULT '',
            ref_id TEXT NOT NULL DEFAULT '',
            read_at TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT '')",
        "CREATE INDEX IF NOT EXISTS idx_notif_member ON notifications(tenant_id, member_id, created_at)",
        ],
    },
    Migration {
        // P0-4：Smart Links。三张表各司其职 ——
        // smart_links 是「我要发出去的链接」，link_clicks 是「谁点过」，
        // member_tags 是「点过之后这个人被打上了什么」。
        // 计数与明细分开：列表页只读 smart_links 的两个计数器，
        // 明细表可以随体积增长清理而不影响任何前台数字。
        version: "0014_smart_links",
        name: "0014_smart_links",
        lenient: true,
        sqls: &[
        "CREATE TABLE IF NOT EXISTS smart_links (
            id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL DEFAULT 't_demo',
            token TEXT NOT NULL,
            url TEXT NOT NULL DEFAULT '',
            label TEXT NOT NULL DEFAULT '',
            tags TEXT NOT NULL DEFAULT '',
            enabled INTEGER NOT NULL DEFAULT 1,
            clicks INTEGER NOT NULL DEFAULT 0,
            prefetch INTEGER NOT NULL DEFAULT 0,
            last_click_at TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT '')",
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_smartlink_token ON smart_links(tenant_id, token)",
        "CREATE TABLE IF NOT EXISTS link_clicks (
            id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL DEFAULT 't_demo',
            link_id TEXT NOT NULL,
            member_id TEXT NOT NULL DEFAULT '',
            referer TEXT NOT NULL DEFAULT '',
            ua TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT '')",
        "CREATE INDEX IF NOT EXISTS idx_linkclick_link ON link_clicks(tenant_id, link_id, created_at)",
        "CREATE TABLE IF NOT EXISTS member_tags (
            id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL DEFAULT 't_demo',
            member_id TEXT NOT NULL,
            tag TEXT NOT NULL,
            source TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT '')",
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_membertag_unique ON member_tags(tenant_id, member_id, tag)",
        ],
    },
    // ── 0015_attribution（分析归因：把匿名访客与注册会员串成一条线）────────
    // 「哪篇文章带来几个会员」在数据上一直不可回答 —— 缺的不是事件量，
    // 而是**身份连续性**：events 有 type 有 ref_id，却没有任何匿名访客标识；
    // members 是注册之后的身份。两者之间断链，于是内容与转化的因果关系
    // 只能靠感觉。补一个 visitor_id（前端 localStorage 里的持久 uuid），
    // 这条线就通了，而且**零新增事实表**。
    //
    // 为什么不另建一张 visits 表：events 本身就是统一事件日志，
    // 浏览器埋点与后台统计都从它读。同一事实存两处，迟早对不上 ——
    // 而且「浏览」与「点赞/购买」的先后顺序恰恰是归因最需要的，
    // 分表存反而让时序拼接变难。
    //
    // 为什么要把归因结果**固化**到 members 上，而不是每次实时反查 events：
    // 1) 归因只该算一次 —— 首次触达是既成事实，不该随事件保留策略/清理而变；
    // 2) 事件量大后实时 JOIN 代价高，而会员表天生就是「归因结果」的归属地；
    // 3) 事件表若将来做归档，历史归因不会一起丢。
    Migration {
        version: "0015_attribution",
        name: "0015_attribution",
        lenient: true,
        sqls: &[
        "ALTER TABLE events ADD COLUMN visitor_id TEXT NOT NULL DEFAULT ''",
        "CREATE INDEX IF NOT EXISTS idx_events_visitor ON events(tenant_id, visitor_id, type, created_at)",
        "ALTER TABLE members ADD COLUMN visitor_id TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE members ADD COLUMN first_touch_article_id TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE members ADD COLUMN first_touch_at TEXT NOT NULL DEFAULT ''",
        "CREATE INDEX IF NOT EXISTS idx_members_visitor ON members(tenant_id, visitor_id)",
        "CREATE INDEX IF NOT EXISTS idx_members_first_touch ON members(tenant_id, first_touch_article_id)",
        ],
    },
    // ── 0016_stripe_price_yearly（年付在线支付）──────────────────────────
    // 此前 tiers 只有一列 stripe_price_id，月付与年付**共用同一个 Stripe 价格**：
    // 会员页写着「¥180/年」，Checkout 却拿着同一个 Price 去建订阅会话 ——
    // 页面承诺与实际扣款不一致，属于资损级问题。当时的处置是**明确拒绝年付**
    // （把它指到线下人工开通），代价是年付只能人工收款。现在补一列，
    // 让年付有自己的 Stripe Price，在线支付才谈得上支持年付。
    //
    // 为什么不把周期塞进 stripe_price_id（例如加后缀 / 存 JSON）：
    // Stripe 的 Price 对象本身就绑定唯一计费周期，一个 Price 不可能既月又年；
    // 两列各自独立可空，并且保留「只配月付」这个合法状态 ——
    // 此时年付必须**报错指名字段**，绝不能静默回落到月价（那是最坏的结果）。
    Migration {
        version: "0016_stripe_price_yearly",
        name: "0016_stripe_price_yearly",
        lenient: true,
        sqls: &[
        "ALTER TABLE tiers ADD COLUMN stripe_price_yearly_id TEXT NOT NULL DEFAULT ''",
        ],
    },
    // ── 0017_subscriptions（阶段 1：订阅状态机）─────────────────────────
    // 此前四类订阅事件（subscription.updated/deleted、invoice.payment_*）
    // 一律落库标 `pending_apply` —— 事件收得到，但**没有任何东西能把它们
    // 变成会员状态**。两个后果都是钱的：① 续费不发货（用户第二年白付）；
    // ② 到期不降级（period_end 过了会员仍有效 = 实际上的永久会员，
    // 且因为 members 表自洽，对账时看不出异常）。
    //
    // 为什么必须有独立的 subscriptions 表，而不是继续往 members 上加列：
    //   · 一个会员会有多次订阅历史（取消后再买），members 单列存不下；
    //   · **取消语义靠事件类型根本分不开** —— Stripe 的「期末取消」与
    //     「立即取消」发的都是 customer.subscription.deleted。真正的判据是
    //     `current_period_end` 是否已过，而不是收到了哪个事件。要按周期判，
    //     就得先把周期存下来。
    //   · invoice.* 事件只带 subscription id 与 customer，**不落这张表就
    //     没有主键能定位到人**（checkout 时写进订阅 metadata 的 member_id
    //     也只在 subscription 对象上，invoice 里拿不到）。
    //
    // last_event_at：Stripe **不保证事件顺序**（重投与并发投递都会乱序）。
    //   旧事件后到会把新周期覆盖回去 —— 表现为「刚续费完又变回过期」。
    //   记录事件的 created 时间戳，只接受更新的那个。
    // closed_at：终结标记。调度器据此不再重复处理，也便于事后统计
    //   「有多少订阅真的走完了生命周期」。
    Migration {
        version: "0017_subscriptions",
        name: "0017_subscriptions",
        lenient: true,
        sqls: &[
        "CREATE TABLE IF NOT EXISTS subscriptions (\
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, \
            member_id TEXT NOT NULL, \
            stripe_subscription_id TEXT NOT NULL DEFAULT '', \
            stripe_customer_id TEXT NOT NULL DEFAULT '', \
            tier_slug TEXT NOT NULL DEFAULT '', price_id TEXT NOT NULL DEFAULT '', \
            interval TEXT NOT NULL DEFAULT 'monthly', \
            status TEXT NOT NULL DEFAULT 'active', \
            current_period_end TEXT NOT NULL DEFAULT '', \
            cancel_at_period_end INTEGER NOT NULL DEFAULT 0, \
            canceled_at TEXT NOT NULL DEFAULT '', started_at TEXT NOT NULL DEFAULT '', \
            last_event_at INTEGER NOT NULL DEFAULT 0, closed_at TEXT NOT NULL DEFAULT '', \
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        // 部分唯一索引：空 subscription_id 的行（本地人工/待认领）不参与唯一性，
        // 否则第二行空串就会撞唯一键 —— 那是把「无主订阅」变成写不进去。
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_subs_stripe ON subscriptions(tenant_id, stripe_subscription_id) WHERE stripe_subscription_id <> ''",
        "CREATE INDEX IF NOT EXISTS idx_subs_member ON subscriptions(tenant_id, member_id, created_at)",
        // 到期兜底扫描的索引：专供「还未终结 且 周期已过」这条查询
        "CREATE INDEX IF NOT EXISTS idx_subs_due ON subscriptions(tenant_id, closed_at, current_period_end)",
        ],
    },
    // ── 0018_subscription_granted_expiry（订阅结束能不能降级）────────────
    // `granted_expiry` = **本订阅最后一次写进 members.plan_expires_at 的值**。
    //
    // 为什么非要单开一列：订阅结束时，是否该把会员降回 free，取决于
    // 「会员当前的有效期是不是这个订阅给的」。而 members 表只有一列
    // plan_expires_at，它是**所有来源的最大值**（在线订阅 / 线下人工开通 /
    // 积分兑换 / 兑码都往里写），从这一列根本分不出是谁写的。
    //
    // 当初 `apply_row` 用「plan_expires_at > now」当判据，看着很像
    // 「他另有来源所以别动他」，实际是同义反复：订阅 Grant 时写进去的就是
    // 这个值，于是**任何订阅结束后都恒判为"另有来源"，永远不降级** ——
    // 恰好就是阶段 1 要消灭的「永久会员」，而且比老缺陷更隐蔽
    // （members 表自身完全自洽，只有拿订阅行去对才看得出来）。
    //
    // 有了这一列，判据变成「相等」：`granted_expiry == members.plan_expires_at`
    // ⇔ 自上次订阅 Grant 以来没有别的来源改写过它 ⇔ 降级是安全的。
    // 一旦人工开通/兑码/另一个订阅后来写过，两者不再相等 → 保留。
    //
    // 空串的语义是「本订阅从未给这个会员发放过有效期」：checkout 建行后
    // 若 webhook 全丢、或事件先于发货到达，都属于这种情形 —— 此时不该
    // 由这个订阅来决定降级（它没给过东西），保留是保守且正确的。
    Migration {
        version: "0018_subscription_granted_expiry",
        name: "0018_subscription_granted_expiry",
        lenient: true,
        sqls: &[
        "ALTER TABLE subscriptions ADD COLUMN granted_expiry TEXT NOT NULL DEFAULT ''",
        ],
    },
    // ── P2：旧导览领域表（已下线） ──────────────────────────────────────────────
    // 表名统一 zb_ 前缀，避免与 CMS 既有 channels / articles / tags 冲突。
    // 四列 id/tenant_id/created_at/updated_at 是资源网关的硬约定（见
    // resources.rs 的 SELECT/INSERT/UPDATE/DELETE），缺一列网关就不可用。
    Migration {
        version: "0019_zuobu_domain",
        name: "guide domain tables",
        lenient: false,
        sqls: &[
        "CREATE TABLE IF NOT EXISTS zb_channel (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 't_demo',
            name TEXT NOT NULL DEFAULT '', name_en TEXT NOT NULL DEFAULT '',
            photo TEXT NOT NULL DEFAULT '', order_num INTEGER NOT NULL DEFAULT 0,
            can_del INTEGER NOT NULL DEFAULT 0, is_del INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')",
        "CREATE TABLE IF NOT EXISTS zb_category (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 't_demo',
            title TEXT NOT NULL DEFAULT '', pid INTEGER NOT NULL DEFAULT 0,
            order_number INTEGER NOT NULL DEFAULT 0, icon TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')",
        "CREATE TABLE IF NOT EXISTS zb_marker_category (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 't_demo',
            marker_id INTEGER NOT NULL DEFAULT 0, category_id INTEGER NOT NULL DEFAULT 0,
            order_num INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')",
        "CREATE TABLE IF NOT EXISTS zb_article_category (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 't_demo',
            article_id INTEGER NOT NULL DEFAULT 0, category_id INTEGER NOT NULL DEFAULT 0,
            order_num INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')",
        "CREATE TABLE IF NOT EXISTS zb_scenic_config (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 't_demo',
            config_key TEXT NOT NULL DEFAULT '', config_value TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')",
        "CREATE INDEX IF NOT EXISTS idx_zb_marker_cat ON zb_marker_category(category_id)",
        "CREATE INDEX IF NOT EXISTS idx_zb_article_cat ON zb_article_category(category_id)",
        ],
    },
    // ── P3：统一内容模型（用户 2026-11-06 决策） ─────────────────────────
    // 不再为「景点」「线路」各建一套表，而是复用 articles：
    //   kind ∈ {post, marker, route}   已有列（0011 引入，索引 idx_articles_kind）
    //   ext_json                        类型专属属性（坐标/频道/音频/折线点…）
    //   gallery                         图集（JSON 数组，替代 photo_list 逗号串）
    //   sort_order / is_home / home_slot 排序与首页露出
    //
    // 为什么不继续用 zb_marker / zb_route：
    // 1) 三张表意味着三套 CRUD 页面、三套封面上传、三套权限码；
    // 2) 运营视角它们都是「一条内容」，只是属性不同，JSON 扩展位更贴合；
    // 3) H5 的对外契约由 nl.rs 投影，内部怎么存不影响前端。
    // zb_marker / zb_route 降级为历史表，P4 清理阶段 DROP。
    Migration {
        version: "0020_content_unified",
        name: "unified content model: articles carries marker/route via kind+ext_json",
        lenient: true,
        sqls: &[
            "ALTER TABLE articles ADD COLUMN ext_json TEXT NOT NULL DEFAULT '{}'",
            "ALTER TABLE articles ADD COLUMN gallery TEXT NOT NULL DEFAULT '[]'",
            "ALTER TABLE articles ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE articles ADD COLUMN is_home INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE articles ADD COLUMN home_slot TEXT NOT NULL DEFAULT ''",
            "CREATE INDEX IF NOT EXISTS idx_articles_home ON articles(tenant_id, kind, is_home, home_slot)",
        ],
    },
    // ── 0021_content_types（P3.6 L2：类型 schema 落库）────────────────────
    // 之前 marker/route 的字段清单写死在前端组件的 if/else 里，加第 4 种
    // 内容类型就要写一套新表单。这张表把「有哪些类型、每个类型有哪些字段、
    // 列表显示哪些列、旧 id 用什么前缀」变成数据：加类型 = 插一行。
    Migration {
        version: "0021_content_types",
        name: "content type schemas (field_schema/list_columns/id_prefix)",
        lenient: false,
        sqls: &[
        "CREATE TABLE IF NOT EXISTS content_types (
            kind TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 't_demo',
            label TEXT NOT NULL DEFAULT '', tab_label TEXT NOT NULL DEFAULT '',
            hint TEXT NOT NULL DEFAULT '', icon TEXT NOT NULL DEFAULT '',
            id_prefix TEXT NOT NULL DEFAULT '',
            field_schema TEXT NOT NULL DEFAULT '[]',
            list_columns TEXT NOT NULL DEFAULT '[]',
            home_slots TEXT NOT NULL DEFAULT '[]',
            sort_default INTEGER NOT NULL DEFAULT 0,
            sort_order INTEGER NOT NULL DEFAULT 0,
            is_default INTEGER NOT NULL DEFAULT 0,
            enabled INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')",
        ],
    },
    // 兼容在本迁移定稿前已建过 content_types 的开发库：CREATE TABLE IF NOT EXISTS
    // 不会给旧表补列，所以单独一条可失败的 ALTER 兜底（列已存在时会被忽略）。
    Migration {
        version: "0022_content_types_is_default",
        name: "content_types.is_default for early dev databases",
        lenient: true,
        sqls: &[
        "ALTER TABLE content_types ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0",
        ],
    },
    Migration {
        version: "0023_drop_legacy_zuobu_tables",
        name: "drop legacy zb_marker / zb_route",
        lenient: true,
        sqls: &[
            // 这两张表是 P1 的过渡产物：数据早已投影进 articles（kind=marker/route），
            // 代码里只剩建表与一次性回填。0023 起彻底删除，避免「两份真源」。
            // lenient=true：新库没建过这两张表也不会失败。
            "DROP TABLE IF EXISTS zb_marker",
            "DROP TABLE IF EXISTS zb_route",
        ],
    },
    Migration {
        version: "0024_drop_reservation_tables",
        name: "drop reservation tables (P3.4 cancelled)",
        lenient: true,
        sqls: &[
            // 预约在 P3.4 被用户明确搁置，2026-11-06 21:10 进一步指示「预约清掉」：
            // 后台导航、页面、网关、建表与前端类型一并移除，库里已有的空表也删掉。
            "DROP TABLE IF EXISTS zb_reservation",
            "DROP TABLE IF EXISTS zb_reservation_rule",
            "DROP TABLE IF EXISTS zb_booking",
        ],
    },
    Migration {
        version: "0025_api_keys",
        name: "api keys + idempotency + audit key attribution",
        lenient: true,
        sqls: &[
            // 机器凭据（CLI / MCP）。明文只在创建响应里出现一次；
            // 落库只有 SHA-256 摘要 —— 高熵随机串无需 Argon2 慢哈希，
            // 且逐请求校验，慢哈希会直接拖垮 API。
            "CREATE TABLE IF NOT EXISTS api_keys (\
                id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 't_demo', \
                user_id TEXT NOT NULL, name TEXT NOT NULL, \
                key_prefix TEXT NOT NULL, last4 TEXT NOT NULL, \
                key_hash TEXT NOT NULL UNIQUE, \
                scopes TEXT NOT NULL DEFAULT '[]', \
                expires_at TEXT NOT NULL, \
                revoked_at TEXT NOT NULL DEFAULT '', \
                last_used_at TEXT NOT NULL DEFAULT '', \
                last_used_ip TEXT NOT NULL DEFAULT '', \
                created_at TEXT NOT NULL, created_by TEXT NOT NULL DEFAULT '')",
            "CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id, revoked_at)",
            // Facade 的幂等令牌独立成表：不能给 articles 加列 ——
            // resources.rs::hydrate_columns 会把 PRAGMA 列自动纳入网关白名单，
            // 新列会被外部直接写 clientToken，幂等语义就守不住。
            "CREATE TABLE IF NOT EXISTS api_idempotency (\
                client_token TEXT PRIMARY KEY, endpoint TEXT NOT NULL, \
                resource_id TEXT NOT NULL, response_json TEXT NOT NULL DEFAULT '', \
                created_at TEXT NOT NULL)",
            // 审计归因：能回答「这篇文章是哪把 key 写的」。
            "ALTER TABLE audit_log ADD COLUMN key_id TEXT NOT NULL DEFAULT ''",
            "CREATE INDEX IF NOT EXISTS idx_audit_key ON audit_log(key_id)",
        ],
    },
    Migration {
        version: "0026_prune_unused",
        name: "drop unused domain-model-v1 / template / tenant tables",
        lenient: true,
        sqls: &[
            // 表结构精简（2026-11-09）：这 10 张表在 src/*.rs（含 main.rs、
            // tests_api.rs）中零业务引用，是迁移 0003 的 domain model v1 与
            // 模板/主题/多租户实验残留。已发布版本只追加不改；DROP 放在末尾，
            // 对已有库与全新空库结果一致（已应用版本不会重跑 0001/0003 的建表）。
            // 执行前备份：server/backups/cms.db.prune_20261109_1538.bak
            "DROP TABLE IF EXISTS contents",
            "DROP TABLE IF EXISTS contexts",
            "DROP TABLE IF EXISTS content_channels",
            "DROP TABLE IF EXISTS content_contexts",
            "DROP TABLE IF EXISTS sites",
            "DROP TABLE IF EXISTS site_templates",
            "DROP TABLE IF EXISTS site_themes",
            "DROP TABLE IF EXISTS template_versions",
            "DROP TABLE IF EXISTS theme_versions",
            "DROP TABLE IF EXISTS tenants",
        ],
    },
    Migration {
        version: "0027_prune_empty",
        name: "drop empty tables with no business data",
        lenient: true,
        sqls: &[
            // 表结构精简 P1（2026-11-09）：这 20 张表在 cms.db 中均为 0 行，
            // 仅被 resources.rs 的 TableDef 白名单 / perm.rs 权限常量引用。
            // 删除前备份：server/backups/cms.db.full_20261109_1559.bak
            // hydrate_columns 对不存在的表会直接跳过，不影响启动。
            "DROP TABLE IF EXISTS ai_tasks",
            "DROP TABLE IF EXISTS article_dispatches",
            "DROP TABLE IF EXISTS comment_reactions",
            "DROP TABLE IF EXISTS comment_reports",
            "DROP TABLE IF EXISTS customers",
            "DROP TABLE IF EXISTS form_submissions",
            "DROP TABLE IF EXISTS forms",
            "DROP TABLE IF EXISTS integrations",
            "DROP TABLE IF EXISTS invite_codes",
            "DROP TABLE IF EXISTS leads",
            "DROP TABLE IF EXISTS member_tags",
            "DROP TABLE IF EXISTS notifications",
            "DROP TABLE IF EXISTS pages",
            "DROP TABLE IF EXISTS points_ledger",
            "DROP TABLE IF EXISTS products",
            "DROP TABLE IF EXISTS redeem_codes",
            "DROP TABLE IF EXISTS subscribers",
            "DROP TABLE IF EXISTS tags",
            "DROP TABLE IF EXISTS webhook_deliveries",
            "DROP TABLE IF EXISTS webhook_subscriptions",
        ],
    },
    Migration {
        version: "0028_rename_zb_tables",
        name: "drop zb_ prefix from mapping tables",
        lenient: true,
        sqls: &[
            // 用户定调（2026-11-09 16:06）：导览映射表去掉 zb_ 前缀。
            // 0019 的建表语句**故意保留原名**：全新空库先建 zb_* 再在本版本改名，
            // 已有库同样从 zb_* 改名，两条路径结果一致。
            // 业务代码里的 SQL 已全部改为新名（nl.rs / agent_v1.rs /
            // resources.rs / settings.rs）。
            "ALTER TABLE zb_marker_category RENAME TO marker_category",
            "ALTER TABLE zb_article_category RENAME TO article_category",
            "ALTER TABLE zb_scenic_config RENAME TO scenic_config",
            "ALTER TABLE zb_category RENAME TO category",
            "ALTER TABLE zb_channel RENAME TO channel",
        ],
    },
    Migration {
        version: "0029_prune_cms_modules",
        name: "drop remaining CMS module tables + channel (channels now JSON)",
        lenient: true,
        sqls: &[
            // 用户定调：Turso 表结构精简，只留小程序内容后台所需的 14 张表。
            // 6 个导览频道是真源 site_settings.nl.channels(JSON)，不再单独建表；
            // 其余 21 张是 CMS 商业层（会员/订单/订阅/评论/AI/模板/SEO/Webhook 等）。
            // 备份：server/backups/cms.db.before_p2_20261109_1611.bak
            "DROP TABLE IF EXISTS ai_audit_log",
            "DROP TABLE IF EXISTS api_idempotency",
            "DROP TABLE IF EXISTS approvals",
            "DROP TABLE IF EXISTS channels",
            "DROP TABLE IF EXISTS comments",
            "DROP TABLE IF EXISTS home_pins",
            "DROP TABLE IF EXISTS link_clicks",
            "DROP TABLE IF EXISTS members",
            "DROP TABLE IF EXISTS nav_links",
            "DROP TABLE IF EXISTS not_found_log",
            "DROP TABLE IF EXISTS order_fulfill_log",
            "DROP TABLE IF EXISTS orders",
            "DROP TABLE IF EXISTS redirects",
            "DROP TABLE IF EXISTS sections",
            "DROP TABLE IF EXISTS smart_links",
            "DROP TABLE IF EXISTS subscriptions",
            "DROP TABLE IF EXISTS templates",
            "DROP TABLE IF EXISTS themes",
            "DROP TABLE IF EXISTS tiers",
            "DROP TABLE IF EXISTS webhook_events",
            "DROP TABLE IF EXISTS workflows",
            "DROP TABLE IF EXISTS channel",
        ],
    },
    Migration {
        version: "0030_create_dictionary",
        name: "add flat dictionary table (mirrors MySQL 原 dictionary 表)",
        lenient: false,
        sqls: &[
            // 用户定调（2026-11-09 16:25）：字典是纯参考数据、结构极稳定，
            // 不该和内容混在 articles(kind='dictionary') 里。参照 MySQL
            // 原 `dictionary` 的 9 列扁平结构 1:1 建表，字段名与中文含义不变：
            //   id 字典ID / catalog_code 分类代码 / catalog_name 分类名 /
            //   code 代码 / name 名称 / state 状态 / hold1~3 保留列
            // 类型适配：bigint→INTEGER、varchar→TEXT、bit(1)→INTEGER(0/1)。
            // 只补审计时间列，便于管理端显示改动人/时间，不改变业务语义。
            "CREATE TABLE IF NOT EXISTS dictionary (
                id            INTEGER PRIMARY KEY,
                catalog_code  TEXT NOT NULL DEFAULT '',
                catalog_name  TEXT NOT NULL DEFAULT '',
                code          TEXT NOT NULL DEFAULT '',
                name          TEXT NOT NULL DEFAULT '',
                state         INTEGER NOT NULL DEFAULT 1,
                hold1         TEXT,
                hold2         TEXT,
                hold3         TEXT,
                created_at    TEXT NOT NULL DEFAULT '',
                updated_at    TEXT NOT NULL DEFAULT ''
            )",
            // 小程序 getDict/{code} 的唯一查询形态：按分类取、按 code 排序。
            "CREATE INDEX IF NOT EXISTS idx_dictionary_catalog ON dictionary(catalog_code, state, code)",
            // MySQL 侧 (catalog_code, code) 实测零重复，这里加唯一约束防止脏数据。
            "CREATE UNIQUE INDEX IF NOT EXISTS uk_dictionary_catalog_code ON dictionary(catalog_code, code)",
        ],
    },
    // ── 0031：三表统一内容模型（用户 2026-11-09 17:45 定调） ────────────────
    // 原「一域一表」（18 张）方案作废。11 个业务域全部收敛到 articles：
    //   kind 决定内容类型与 field_schema；category 决定分类筛选；
    //   article_category 挂分类（is_primary 唯一）；article_relation 承接
    //   article→article 的场地引用（5 张 *_zzah）；attachment 承接 file 表。
    // 依据见 SCHEMA_UNIFY_FEASIBILITY.md：16 个旧接口全部能用普通 SQL 表达。
    // lenient=true：ALTER 重复列属预期（空库/存量库两条路径结果一致）。
    Migration {
        version: "0031_unify_content_model",
        name: "articles + category + article_category + article_relation + attachment",
        lenient: true,
        sqls: &[
            // 导览域整体退役（2026-11-09 17:20 用户定调）。0019 建的这四张表在
            // 空库仍会被创建，这里统一清掉；category/article_category 随后按新结构重建。
            "DROP TABLE IF EXISTS marker_category",
            "DROP TABLE IF EXISTS scenic_config",
            "DROP TABLE IF EXISTS category",
            "DROP TABLE IF EXISTS article_category",

            // ── articles 补 10 个跨域可查询列 ──
            // 规则：参与列表过滤/搜索/排序的字段必须是列，只在详情展示的才进 ext_json。
            "ALTER TABLE articles ADD COLUMN price INTEGER",
            "ALTER TABLE articles ADD COLUMN address TEXT",
            "ALTER TABLE articles ADD COLUMN lat REAL",
            "ALTER TABLE articles ADD COLUMN lng REAL",
            "ALTER TABLE articles ADD COLUMN start_at TEXT",
            "ALTER TABLE articles ADD COLUMN end_at TEXT",
            "ALTER TABLE articles ADD COLUMN contact TEXT",
            "ALTER TABLE articles ADD COLUMN channel TEXT",
            "ALTER TABLE articles ADD COLUMN legacy_table TEXT",
            "ALTER TABLE articles ADD COLUMN legacy_id TEXT",

            "CREATE INDEX IF NOT EXISTS idx_articles_list ON articles(tenant_id, kind, status, sort_order)",
            "CREATE INDEX IF NOT EXISTS idx_articles_channel ON articles(tenant_id, channel, status)",
            "CREATE INDEX IF NOT EXISTS idx_articles_price ON articles(tenant_id, kind, price)",

            // ── category：承接原 dictionary 的 7 套业务分类 ──
            // scope = 归属 kind（course/venue/buddy/home_slot/…）；
            // legacy_catalog 保留 MySQL 原 catalog_code 便于对账。
            "CREATE TABLE IF NOT EXISTS category (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL DEFAULT 't_demo',
                scope TEXT NOT NULL,
                code TEXT NOT NULL,
                name TEXT NOT NULL DEFAULT '',
                parent_id TEXT,
                icon TEXT NOT NULL DEFAULT '',
                cover TEXT NOT NULL DEFAULT '',
                sort_order INTEGER NOT NULL DEFAULT 0,
                enabled INTEGER NOT NULL DEFAULT 1,
                legacy_catalog TEXT,
                created_at TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL DEFAULT ''
            )",
            "CREATE UNIQUE INDEX IF NOT EXISTS uk_category_scope_code ON category(tenant_id, scope, code)",
            "CREATE INDEX IF NOT EXISTS idx_category_scope ON category(tenant_id, scope, enabled, sort_order)",

            // ── article_category：内容↔分类 ──
            "CREATE TABLE IF NOT EXISTS article_category (
                article_id TEXT NOT NULL,
                category_id TEXT NOT NULL,
                is_primary INTEGER NOT NULL DEFAULT 0,
                sort_order INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (article_id, category_id)
            )",
            "CREATE INDEX IF NOT EXISTS idx_ac_category ON article_category(category_id, is_primary)",
            // 每条内容恰好一个主分类，否则热课分组会重复计数。
            "CREATE UNIQUE INDEX IF NOT EXISTS uk_ac_primary ON article_category(article_id) WHERE is_primary = 1",

            // ── article_relation：内容↔内容（venue 场地引用 / spec 规格） ──
            "CREATE TABLE IF NOT EXISTS article_relation (
                from_id TEXT NOT NULL,
                to_id TEXT NOT NULL,
                relation TEXT NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (from_id, to_id, relation)
            )",
            "CREATE INDEX IF NOT EXISTS idx_rel_from ON article_relation(from_id, relation)",
            "CREATE INDEX IF NOT EXISTS idx_rel_to ON article_relation(to_id, relation)",

            // ── attachment：承接 MySQL file 表（table_name LIKE 'zz%' 的 51 行） ──
            // legacy_table 保留原值 zzabImage/zzabVideo/zzah…，
            // 因为小程序 getFileList('zzabImage', id) 正是按这个字符串查的。
            "CREATE TABLE IF NOT EXISTS attachment (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL DEFAULT 't_demo',
                owner_id TEXT NOT NULL,
                legacy_table TEXT NOT NULL DEFAULT '',
                kind TEXT NOT NULL DEFAULT 'image',
                url TEXT NOT NULL DEFAULT '',
                name TEXT NOT NULL DEFAULT '',
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT ''
            )",
            "CREATE INDEX IF NOT EXISTS idx_attachment_owner ON attachment(owner_id, kind)",
            "CREATE INDEX IF NOT EXISTS idx_attachment_legacy ON attachment(legacy_table, owner_id)",
        ],
    },
    // ── 0032：ext_json 字段元数据表（用户 2026-11-09 19:43 要求） ──────────
    // 背景：ext_json 此前是黑盒 —— 实际写入 40+ 个键，元数据只声明 12~18 个，
    // 且 title/summary/cover/sortOrder/lat/lng/price/address 等键与 articles
    // 列重复存了两份，_v / legacyId / categoryName / validCoord 完全无说明。
    //
    // 定调：**每一个进入 ext_json 的键都必须在 field_def 里有一行说明**。
    // `kind = '*'` 表示所有内容类型共享（落在 articles 列的通用字段）；
    // 具体 kind 只声明自己的专属字段，查询时两者合并，避免 11 份 title 重复。
    //
    // store 取值决定写入去向，也是「列 vs JSON」边界的唯一真源：
    //   column   → 写 articles 对应列（可筛选/排序/建索引）
    //   ext      → 写 ext_json（只在详情展示）
    //   category → 写 article_category（值是分类 code）
    //   derived  → 只读派生，拒绝写入（categoryName / validCoord / slotTypeName）
    Migration {
        version: "0032_create_field_def",
        name: "field_def：ext_json 字段元数据表",
        lenient: false,
        sqls: &[
            "CREATE TABLE IF NOT EXISTS field_def (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL DEFAULT 't_demo',
                kind TEXT NOT NULL,
                field_key TEXT NOT NULL,
                label TEXT NOT NULL DEFAULT '',
                descr TEXT NOT NULL DEFAULT '',
                store TEXT NOT NULL DEFAULT 'ext',
                column_name TEXT,
                value_type TEXT NOT NULL DEFAULT 'string',
                widget TEXT NOT NULL DEFAULT 'text',
                field_group TEXT NOT NULL DEFAULT 'main',
                required INTEGER NOT NULL DEFAULT 0,
                default_value TEXT,
                placeholder TEXT NOT NULL DEFAULT '',
                options TEXT NOT NULL DEFAULT '[]',
                options_ref TEXT,
                validate TEXT,
                legacy_column TEXT,
                sort_order INTEGER NOT NULL DEFAULT 0,
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL DEFAULT ''
            )",
            // 同一类型下字段名唯一；kind='*' 承载通用字段。
            "CREATE UNIQUE INDEX IF NOT EXISTS uk_field_def ON field_def(tenant_id, kind, field_key)",
            "CREATE INDEX IF NOT EXISTS idx_field_def_kind ON field_def(tenant_id, kind, enabled, sort_order)",
        ],
    },
    // ── 微信小程序用户 ──────────────────────────────────────────────────
    // 与 `users`（后台员工，密码登录 + 角色）分开存：两拨人的身份来源、
    // 生命周期、权限模型都不同，混在一张表里会让「成员管理」页冒出几万个 C 端用户，
    // 也会让「停用某个管理员」和「封禁某个用户」互相干扰。
    //
    // **不落库 session_key**：它只用于解密 getPhoneNumber 的 encryptedData，
    // 需要时重新 wx.login 换一次即可。存下来等于在库里长期放一把能解密的钥匙。
    // openid 只做唯一键，接口永不返回 —— 对外身份用 id（随机不可反推）。
    Migration {
        version: "0033_wx_users",
        name: "微信小程序用户（C 端独立身份）",
        lenient: false,
        sqls: &[
            "CREATE TABLE IF NOT EXISTS wx_users (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL DEFAULT 't_demo',
                openid TEXT NOT NULL,
                unionid TEXT,
                nickname TEXT NOT NULL DEFAULT '',
                avatar TEXT NOT NULL DEFAULT '',
                phone TEXT,
                status INTEGER NOT NULL DEFAULT 1,
                token_version INTEGER NOT NULL DEFAULT 1,
                last_login_at TEXT,
                created_at TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL DEFAULT ''
            )",
            "CREATE UNIQUE INDEX IF NOT EXISTS uk_wx_users_openid ON wx_users(tenant_id, openid)",
        ],
    },
    // ── v2 列表查询复合索引（审计 C5）─────────────────────────────────
    // 原有 idx_articles_tenant 前导列是 tenant_id，与 v2 的
    // WHERE kind/status + ORDER BY sort_order 失配；补索引后不再 SCAN + TEMP B-TREE。
    Migration {
        version: "0034_articles_kind_status_sort",
        name: "v2 列表查询复合索引",
        lenient: false,
        sqls: &[
            "CREATE INDEX IF NOT EXISTS idx_articles_kind_status_sort ON articles(kind, status, sort_order)",
        ],
    },
    // ── 补 ORDER BY 后缀列（审计 C5 续）─────────────────────────────
    // 0034 已消除全表扫描，但 ORDER BY sort_order, updated_at DESC, id DESC
    // 的后两列不在索引里，EXPLAIN 仍报 USE TEMP B-TREE。已发布的 0034 不改，
    // 追加 0035 换成与排序方向完全一致的复合索引。
    Migration {
        version: "0035_articles_list_order",
        name: "v2 列表排序覆盖索引",
        lenient: false,
        sqls: &[
            "DROP INDEX IF EXISTS idx_articles_kind_status_sort",
            "CREATE INDEX IF NOT EXISTS idx_articles_kind_status_sort_full ON articles(kind, status, sort_order ASC, updated_at DESC, id DESC)",
        ],
    },
    // ── 0036 版本化 JSON 描述中心（docs/SCHEMA_A2UI_REDESIGN.md）─────────
    // lenient=true：ALTER 重复列属预期（空库与存量库两条路径结果一致）。
    // 本迁移只做「加列 + 建表 + 建索引」，不改不删任何现有结构；
    // 存量数据的版本号回填由 scripts/phase1_governance.py 负责，不放在迁移里。
    Migration {
        version: "0036_schema_versioning",
        name: "版本化 JSON 描述中心：内容版本列 + 快照表 + 组件目录",
        lenient: true,
        sqls: &[
            // articles：录入时绑定的描述版本（存量基线 v1，与 ext_json._v 解耦）
            "ALTER TABLE articles ADD COLUMN schema_version INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE articles ADD COLUMN schema_version_id TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE articles ADD COLUMN draft_snapshot TEXT NOT NULL DEFAULT ''",
            "CREATE INDEX IF NOT EXISTS idx_articles_schema_ver ON articles(tenant_id, kind, schema_version)",

            // content_types：升级为描述管理主控表（current 指针 + 草稿指针）
            "ALTER TABLE content_types ADD COLUMN current_version INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE content_types ADD COLUMN current_version_id TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE content_types ADD COLUMN draft_version_id TEXT NOT NULL DEFAULT ''",

            // 不可变版本快照：form（录入）/ view（L1 区块）/ ui（L2 组件）
            "CREATE TABLE IF NOT EXISTS content_type_versions (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL DEFAULT 't_demo',
                kind TEXT NOT NULL,
                version INTEGER NOT NULL,
                status TEXT NOT NULL DEFAULT 'draft',
                is_breaking INTEGER NOT NULL DEFAULT 0,
                form_schema_json TEXT NOT NULL DEFAULT '{}',
                view_schema_json TEXT NOT NULL DEFAULT '{}',
                ui_schema_json TEXT NOT NULL DEFAULT '{}',
                list_columns_json TEXT NOT NULL DEFAULT '[]',
                default_ext_json TEXT NOT NULL DEFAULT '{}',
                min_client_version TEXT NOT NULL DEFAULT '1.0.0',
                changelog TEXT NOT NULL DEFAULT '',
                created_by TEXT NOT NULL DEFAULT '',
                published_by TEXT NOT NULL DEFAULT '',
                published_at TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE(tenant_id, kind, version)
            )",
            "CREATE INDEX IF NOT EXISTS idx_ctv_tenant_kind_status ON content_type_versions(tenant_id, kind, status, version DESC)",

            // 组件目录白名单：声明式 JSON 只能引用这里登记过的类型
            "CREATE TABLE IF NOT EXISTS ui_components (
                type TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                category TEXT NOT NULL DEFAULT 'basic',
                props_schema_json TEXT NOT NULL DEFAULT '{}',
                supported_actions_json TEXT NOT NULL DEFAULT '[]',
                min_client_version TEXT NOT NULL DEFAULT '1.0.0',
                status TEXT NOT NULL DEFAULT 'active',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )",
        ],
    },
    // ── 0037 字典重构：清掉旧场馆码表，改建本寺枚举码表 ────────────
    // 背景：dictionary 里 20 套码表（教学类型/球场类型/运动类型/套餐分类…）
    // 全部来自旧场馆业务，本寺栏目一个都不引用；而本寺真正在用的枚举
    // （证据等级/福田类型/行门方式…）此前散落在各字段的 options 内联里，
    // 同一套值在 6 个字段各抄一遍，改一处必漏。此迁移把它们收敛到字典，
    // 字段用 options_ref='dict:xxx' 指向，字典自此是枚举的唯一真源。
    Migration {
        version: "0037_dict_temple_rebuild",
        name: "字典重构：清旧场馆码表 + 本寺 13 套枚举码表 + 字段绑定",
        lenient: false,
        sqls: &[
            r#"CREATE TABLE IF NOT EXISTS dict_catalog (
                catalog_code TEXT PRIMARY KEY,
                catalog_name TEXT NOT NULL DEFAULT '',
                grp          TEXT NOT NULL DEFAULT '',
                descr        TEXT NOT NULL DEFAULT '',
                sort_order   INTEGER NOT NULL DEFAULT 100,
                enabled      INTEGER NOT NULL DEFAULT 1,
                created_at   TEXT NOT NULL DEFAULT '',
                updated_at   TEXT NOT NULL DEFAULT ''
            )"#,
            r#"INSERT INTO dict_catalog (catalog_code,catalog_name,grp,descr,sort_order,enabled,created_at,updated_at) VALUES ('nl_tradition','宗风定位','法义','本寺整体宗风口径，用于寺院概况与法脉页',10,1,datetime('now'),datetime('now')),('nl_lineage','法脉归属','法义','祖师与传承的法脉归属，可跨宗',20,1,datetime('now'),datetime('now')),('nl_school','教观所属','法义','经论内容所属教观体系',30,1,datetime('now'),datetime('now')),('nl_teaching_topic','教观分类','法义','教观栏目的内容分类：教/观/理/基础',40,1,datetime('now'),datetime('now')),('nl_method','行门方式','法义','行门（修持）内容的主要用功方式',50,1,datetime('now'),datetime('now')),('nl_difficulty','行持强度','法义','朝山路线等体力强度分级',60,1,datetime('now'),datetime('now')),('nl_level','教观深浅','法义','教观内容的深浅程度，供初学筛选',70,1,datetime('now'),datetime('now')),('nl_evidence','证据等级','内容','史料与表述的可信度分级，详情页展示',80,1,datetime('now'),datetime('now')),('nl_event_type','法会类型','法会福田','法讯与法会回顾的分类',90,1,datetime('now'),datetime('now')),('nl_merit','福田类型','法会福田','供灯、供香等福田项目类别（仅作说明，不经手线上款项）',100,1,datetime('now'),datetime('now')),('nl_faq_group','问答分组','内容','常见问题的归属分组',110,1,datetime('now'),datetime('now')),('nl_vow_type','心愿类别','互动','祈福登记的心愿类别（仅后台可见）',120,1,datetime('now'),datetime('now')),('nl_vow_status','登记状态','互动','祈福登记的处理状态',130,1,datetime('now'),datetime('now')) ON CONFLICT(catalog_code) DO UPDATE SET catalog_name=excluded.catalog_name, grp=excluded.grp, descr=excluded.descr, sort_order=excluded.sort_order, enabled=excluded.enabled, updated_at=excluded.updated_at"#,
            r#"DELETE FROM dictionary WHERE catalog_code NOT IN ('nl_tradition','nl_lineage','nl_school','nl_teaching_topic','nl_method','nl_difficulty','nl_level','nl_evidence','nl_event_type','nl_merit','nl_faq_group','nl_vow_type','nl_vow_status')"#,
            r#"INSERT INTO dictionary (catalog_code,catalog_name,code,name,state,hold1,hold2,hold3,created_at,updated_at) VALUES ('nl_tradition','宗风定位','taijing','教宗天台 · 行归净土',1,'本寺现行宗风口径','10','',datetime('now'),datetime('now')),('nl_tradition','宗风定位','tiantai','天台宗',1,'单归天台','20','',datetime('now'),datetime('now')),('nl_tradition','宗风定位','jingtu','净土宗',1,'单归净土','30','',datetime('now'),datetime('now')),('nl_tradition','宗风定位','chan','禅宗',1,'禅宗一路','40','',datetime('now'),datetime('now')) ON CONFLICT(catalog_code,code) DO UPDATE SET name=excluded.name, state=excluded.state, catalog_name=excluded.catalog_name, hold1=excluded.hold1, hold2=excluded.hold2, updated_at=excluded.updated_at"#,
            r#"INSERT INTO dictionary (catalog_code,catalog_name,code,name,state,hold1,hold2,hold3,created_at,updated_at) VALUES ('nl_lineage','法脉归属','tiantai','天台宗',1,'','10','',datetime('now'),datetime('now')),('nl_lineage','法脉归属','jingtu','净土宗',1,'','20','',datetime('now'),datetime('now')),('nl_lineage','法脉归属','both','台净兼修',1,'既承天台亦归净土','30','',datetime('now'),datetime('now')),('nl_lineage','法脉归属','local','本寺与地方',1,'地方性传承，无明确宗派','40','',datetime('now'),datetime('now')) ON CONFLICT(catalog_code,code) DO UPDATE SET name=excluded.name, state=excluded.state, catalog_name=excluded.catalog_name, hold1=excluded.hold1, hold2=excluded.hold2, updated_at=excluded.updated_at"#,
            r#"INSERT INTO dictionary (catalog_code,catalog_name,code,name,state,hold1,hold2,hold3,created_at,updated_at) VALUES ('nl_school','教观所属','tiantai','天台',1,'','10','',datetime('now'),datetime('now')),('nl_school','教观所属','jingtu','净土',1,'','20','',datetime('now'),datetime('now')),('nl_school','教观所属','common','共通',1,'二宗共通的经论','30','',datetime('now'),datetime('now')) ON CONFLICT(catalog_code,code) DO UPDATE SET name=excluded.name, state=excluded.state, catalog_name=excluded.catalog_name, hold1=excluded.hold1, hold2=excluded.hold2, updated_at=excluded.updated_at"#,
            r#"INSERT INTO dictionary (catalog_code,catalog_name,code,name,state,hold1,hold2,hold3,created_at,updated_at) VALUES ('nl_teaching_topic','教观分类','jiao','教',1,'判教与教理','10','',datetime('now'),datetime('now')),('nl_teaching_topic','教观分类','guan','观',1,'止观修法','20','',datetime('now'),datetime('now')),('nl_teaching_topic','教观分类','li','理',1,'义理阐释','30','',datetime('now'),datetime('now')),('nl_teaching_topic','教观分类','base','基础',1,'入门常识','40','',datetime('now'),datetime('now')) ON CONFLICT(catalog_code,code) DO UPDATE SET name=excluded.name, state=excluded.state, catalog_name=excluded.catalog_name, hold1=excluded.hold1, hold2=excluded.hold2, updated_at=excluded.updated_at"#,
            r#"INSERT INTO dictionary (catalog_code,catalog_name,code,name,state,hold1,hold2,hold3,created_at,updated_at) VALUES ('nl_method','行门方式','nianfo','持名念佛',1,'','10','',datetime('now'),datetime('now')),('nl_method','行门方式','zhiguan','止观',1,'','20','',datetime('now'),datetime('now')),('nl_method','行门方式','guanxiang','观想',1,'','30','',datetime('now'),datetime('now')),('nl_method','行门方式','libai','礼拜',1,'','40','',datetime('now'),datetime('now')),('nl_method','行门方式','songjing','诵经',1,'','50','',datetime('now'),datetime('now')),('nl_method','行门方式','huixiang','回向',1,'','60','',datetime('now'),datetime('now')) ON CONFLICT(catalog_code,code) DO UPDATE SET name=excluded.name, state=excluded.state, catalog_name=excluded.catalog_name, hold1=excluded.hold1, hold2=excluded.hold2, updated_at=excluded.updated_at"#,
            r#"INSERT INTO dictionary (catalog_code,catalog_name,code,name,state,hold1,hold2,hold3,created_at,updated_at) VALUES ('nl_difficulty','行持强度','1','轻松',1,'平缓路段，老少皆宜','10','',datetime('now'),datetime('now')),('nl_difficulty','行持强度','2','适中',1,'有起伏，需基本体力','20','',datetime('now'),datetime('now')),('nl_difficulty','行持强度','3','费力',1,'长距离或陡坡，需较好体力','30','',datetime('now'),datetime('now')) ON CONFLICT(catalog_code,code) DO UPDATE SET name=excluded.name, state=excluded.state, catalog_name=excluded.catalog_name, hold1=excluded.hold1, hold2=excluded.hold2, updated_at=excluded.updated_at"#,
            r#"INSERT INTO dictionary (catalog_code,catalog_name,code,name,state,hold1,hold2,hold3,created_at,updated_at) VALUES ('nl_level','教观深浅','1','浅近',1,'入门可读','10','',datetime('now'),datetime('now')),('nl_level','教观深浅','2','中等',1,'需一定基础','20','',datetime('now'),datetime('now')),('nl_level','教观深浅','3','深入',1,'义理较深','30','',datetime('now'),datetime('now')) ON CONFLICT(catalog_code,code) DO UPDATE SET name=excluded.name, state=excluded.state, catalog_name=excluded.catalog_name, hold1=excluded.hold1, hold2=excluded.hold2, updated_at=excluded.updated_at"#,
            r#"INSERT INTO dictionary (catalog_code,catalog_name,code,name,state,hold1,hold2,hold3,created_at,updated_at) VALUES ('nl_evidence','证据等级','A','寺方直述 / 教内公认',1,'寺方或教内一致认定','10','',datetime('now'),datetime('now')),('nl_evidence','证据等级','B','权威史料 / 媒体',1,'志书、地方志、正规媒体报道','20','',datetime('now'),datetime('now')),('nl_evidence','证据等级','C','转述',1,'二手转述，未核实一手来源','30','',datetime('now'),datetime('now')),('nl_evidence','证据等级','D','传说（据传）',1,'民间传说，正文标注据传','40','',datetime('now'),datetime('now')) ON CONFLICT(catalog_code,code) DO UPDATE SET name=excluded.name, state=excluded.state, catalog_name=excluded.catalog_name, hold1=excluded.hold1, hold2=excluded.hold2, updated_at=excluded.updated_at"#,
            r#"INSERT INTO dictionary (catalog_code,catalog_name,code,name,state,hold1,hold2,hold3,created_at,updated_at) VALUES ('nl_event_type','法会类型','fosi','佛事',1,'','10','',datetime('now'),datetime('now')),('nl_event_type','法会类型','yufo','浴佛',1,'','20','',datetime('now'),datetime('now')),('nl_event_type','法会类型','guanyin','观音法会',1,'','30','',datetime('now'),datetime('now')),('nl_event_type','法会类型','yulan','盂兰盆',1,'','40','',datetime('now'),datetime('now')),('nl_event_type','法会类型','qifu','祈福',1,'','50','',datetime('now'),datetime('now')),('nl_event_type','法会类型','other','其他',1,'','60','',datetime('now'),datetime('now')) ON CONFLICT(catalog_code,code) DO UPDATE SET name=excluded.name, state=excluded.state, catalog_name=excluded.catalog_name, hold1=excluded.hold1, hold2=excluded.hold2, updated_at=excluded.updated_at"#,
            r#"INSERT INTO dictionary (catalog_code,catalog_name,code,name,state,hold1,hold2,hold3,created_at,updated_at) VALUES ('nl_merit','福田类型','deng','长年灯',1,'','10','',datetime('now'),datetime('now')),('nl_merit','福田类型','xiang','供香',1,'','20','',datetime('now'),datetime('now')),('nl_merit','福田类型','paiwei','牌位',1,'','30','',datetime('now'),datetime('now')),('nl_merit','福田类型','zhai','供斋',1,'','40','',datetime('now'),datetime('now')),('nl_merit','福田类型','jiansi','建寺修缮',1,'','50','',datetime('now'),datetime('now')) ON CONFLICT(catalog_code,code) DO UPDATE SET name=excluded.name, state=excluded.state, catalog_name=excluded.catalog_name, hold1=excluded.hold1, hold2=excluded.hold2, updated_at=excluded.updated_at"#,
            r#"INSERT INTO dictionary (catalog_code,catalog_name,code,name,state,hold1,hold2,hold3,created_at,updated_at) VALUES ('nl_faq_group','问答分组','visit','参访',1,'','10','',datetime('now'),datetime('now')),('nl_faq_group','问答分组','event','法会',1,'','20','',datetime('now'),datetime('now')),('nl_faq_group','问答分组','practice','修持',1,'','30','',datetime('now'),datetime('now')),('nl_faq_group','问答分组','merit','福田',1,'','40','',datetime('now'),datetime('now')),('nl_faq_group','问答分组','volunteer','义工',1,'','50','',datetime('now'),datetime('now')) ON CONFLICT(catalog_code,code) DO UPDATE SET name=excluded.name, state=excluded.state, catalog_name=excluded.catalog_name, hold1=excluded.hold1, hold2=excluded.hold2, updated_at=excluded.updated_at"#,
            r#"INSERT INTO dictionary (catalog_code,catalog_name,code,name,state,hold1,hold2,hold3,created_at,updated_at) VALUES ('nl_vow_type','心愿类别','qifu','祈福',1,'','10','',datetime('now'),datetime('now')),('nl_vow_type','心愿类别','chaodu','超度',1,'','20','',datetime('now'),datetime('now')),('nl_vow_type','心愿类别','xueye','学业',1,'','30','',datetime('now'),datetime('now')),('nl_vow_type','心愿类别','jiankang','健康',1,'','40','',datetime('now'),datetime('now')) ON CONFLICT(catalog_code,code) DO UPDATE SET name=excluded.name, state=excluded.state, catalog_name=excluded.catalog_name, hold1=excluded.hold1, hold2=excluded.hold2, updated_at=excluded.updated_at"#,
            r#"INSERT INTO dictionary (catalog_code,catalog_name,code,name,state,hold1,hold2,hold3,created_at,updated_at) VALUES ('nl_vow_status','登记状态','pending','待处理',1,'','10','',datetime('now'),datetime('now')),('nl_vow_status','登记状态','done','已处理',1,'','20','',datetime('now'),datetime('now')) ON CONFLICT(catalog_code,code) DO UPDATE SET name=excluded.name, state=excluded.state, catalog_name=excluded.catalog_name, hold1=excluded.hold1, hold2=excluded.hold2, updated_at=excluded.updated_at"#,
            r#"UPDATE field_def SET options_ref='dict:nl_tradition' WHERE kind='nl_temple' AND field_key='tradition'"#,
            r#"UPDATE field_def SET options_ref='dict:nl_evidence' WHERE kind='nl_temple' AND field_key='evidenceLevel'"#,
            r#"UPDATE field_def SET options_ref='dict:nl_evidence' WHERE kind='nl_hall' AND field_key='evidenceLevel'"#,
            r#"UPDATE field_def SET options_ref='dict:nl_evidence' WHERE kind='nl_patriarch' AND field_key='evidenceLevel'"#,
            r#"UPDATE field_def SET options_ref='dict:nl_lineage' WHERE kind='nl_patriarch' AND field_key='lineage'"#,
            r#"UPDATE field_def SET options_ref='dict:nl_evidence' WHERE kind='nl_rebuild' AND field_key='evidenceLevel'"#,
            r#"UPDATE field_def SET options_ref='dict:nl_evidence' WHERE kind='nl_event' AND field_key='evidenceLevel'"#,
            r#"UPDATE field_def SET options_ref='dict:nl_event_type' WHERE kind='nl_event' AND field_key='eventType'"#,
            r#"UPDATE field_def SET options_ref='dict:nl_school' WHERE kind='nl_canon' AND field_key='school'"#,
            r#"UPDATE field_def SET options_ref='dict:nl_teaching_topic' WHERE kind='nl_teaching' AND field_key='topicType'"#,
            r#"UPDATE field_def SET options_ref='dict:nl_level' WHERE kind='nl_teaching' AND field_key='level'"#,
            r#"UPDATE field_def SET options_ref='dict:nl_method' WHERE kind='nl_practice' AND field_key='method'"#,
            r#"UPDATE field_def SET options_ref='dict:nl_difficulty' WHERE kind='nl_route' AND field_key='difficulty'"#,
            r#"UPDATE field_def SET options_ref='dict:nl_merit' WHERE kind='nl_merit' AND field_key='meritType'"#,
            r#"UPDATE field_def SET options_ref='dict:nl_faq_group' WHERE kind='nl_faq' AND field_key='faqGroup'"#,
            r#"UPDATE field_def SET options_ref='dict:nl_vow_type' WHERE kind='nl_vow' AND field_key='vowType'"#,
            r#"UPDATE field_def SET options_ref='dict:nl_vow_status' WHERE kind='nl_vow' AND field_key='vowStatus'"#,
        ],
    },
    // ── 0038 字典条目说明 ─────────────────────────────────────────
    // 0037 只播了「编码 + 名称」，页面上说明列全是空的。这里按条补一句
    // 人话解释（福田类统一写「客堂登记」，不出现任何线上收款表述）。
    Migration {
        version: "0038_dict_item_descr",
        name: "字典条目补说明（hold1）",
        lenient: false,
        sqls: &[
            r#"UPDATE dictionary SET hold1 = '本寺现行口径：以天台教观为宗、以净土念佛为行', updated_at = datetime('now') WHERE catalog_code = 'nl_tradition' AND code = 'taijing' AND COALESCE(hold1, '') <> '本寺现行口径：以天台教观为宗、以净土念佛为行'"#,
            r#"UPDATE dictionary SET hold1 = '单以天台教观为宗', updated_at = datetime('now') WHERE catalog_code = 'nl_tradition' AND code = 'tiantai' AND COALESCE(hold1, '') <> '单以天台教观为宗'"#,
            r#"UPDATE dictionary SET hold1 = '单以净土念佛为行', updated_at = datetime('now') WHERE catalog_code = 'nl_tradition' AND code = 'jingtu' AND COALESCE(hold1, '') <> '单以净土念佛为行'"#,
            r#"UPDATE dictionary SET hold1 = '禅宗一路，本寺不作主弘', updated_at = datetime('now') WHERE catalog_code = 'nl_tradition' AND code = 'chan' AND COALESCE(hold1, '') <> '禅宗一路，本寺不作主弘'"#,
            r#"UPDATE dictionary SET hold1 = '法脉承天台一系', updated_at = datetime('now') WHERE catalog_code = 'nl_lineage' AND code = 'tiantai' AND COALESCE(hold1, '') <> '法脉承天台一系'"#,
            r#"UPDATE dictionary SET hold1 = '法脉承净土一系', updated_at = datetime('now') WHERE catalog_code = 'nl_lineage' AND code = 'jingtu' AND COALESCE(hold1, '') <> '法脉承净土一系'"#,
            r#"UPDATE dictionary SET hold1 = '既承天台教观，亦归净土行门', updated_at = datetime('now') WHERE catalog_code = 'nl_lineage' AND code = 'both' AND COALESCE(hold1, '') <> '既承天台教观，亦归净土行门'"#,
            r#"UPDATE dictionary SET hold1 = '地方性传承，无明确宗派归属', updated_at = datetime('now') WHERE catalog_code = 'nl_lineage' AND code = 'local' AND COALESCE(hold1, '') <> '地方性传承，无明确宗派归属'"#,
            r#"UPDATE dictionary SET hold1 = '天台宗教典', updated_at = datetime('now') WHERE catalog_code = 'nl_school' AND code = 'tiantai' AND COALESCE(hold1, '') <> '天台宗教典'"#,
            r#"UPDATE dictionary SET hold1 = '净土宗经论', updated_at = datetime('now') WHERE catalog_code = 'nl_school' AND code = 'jingtu' AND COALESCE(hold1, '') <> '净土宗经论'"#,
            r#"UPDATE dictionary SET hold1 = '二宗共通，不作宗派区分', updated_at = datetime('now') WHERE catalog_code = 'nl_school' AND code = 'common' AND COALESCE(hold1, '') <> '二宗共通，不作宗派区分'"#,
            r#"UPDATE dictionary SET hold1 = '判教与教理体系', updated_at = datetime('now') WHERE catalog_code = 'nl_teaching_topic' AND code = 'jiao' AND COALESCE(hold1, '') <> '判教与教理体系'"#,
            r#"UPDATE dictionary SET hold1 = '止观修法次第', updated_at = datetime('now') WHERE catalog_code = 'nl_teaching_topic' AND code = 'guan' AND COALESCE(hold1, '') <> '止观修法次第'"#,
            r#"UPDATE dictionary SET hold1 = '义理阐释与辨析', updated_at = datetime('now') WHERE catalog_code = 'nl_teaching_topic' AND code = 'li' AND COALESCE(hold1, '') <> '义理阐释与辨析'"#,
            r#"UPDATE dictionary SET hold1 = '入门常识与名词解释', updated_at = datetime('now') WHERE catalog_code = 'nl_teaching_topic' AND code = 'base' AND COALESCE(hold1, '') <> '入门常识与名词解释'"#,
            r#"UPDATE dictionary SET hold1 = '称念南无阿弥陀佛，本寺主行', updated_at = datetime('now') WHERE catalog_code = 'nl_method' AND code = 'nianfo' AND COALESCE(hold1, '') <> '称念南无阿弥陀佛，本寺主行'"#,
            r#"UPDATE dictionary SET hold1 = '天台止观：止息妄念、观照实相', updated_at = datetime('now') WHERE catalog_code = 'nl_method' AND code = 'zhiguan' AND COALESCE(hold1, '') <> '天台止观：止息妄念、观照实相'"#,
            r#"UPDATE dictionary SET hold1 = '依经观想依正二报', updated_at = datetime('now') WHERE catalog_code = 'nl_method' AND code = 'guanxiang' AND COALESCE(hold1, '') <> '依经观想依正二报'"#,
            r#"UPDATE dictionary SET hold1 = '拜佛、拜忏等礼拜行门', updated_at = datetime('now') WHERE catalog_code = 'nl_method' AND code = 'libai' AND COALESCE(hold1, '') <> '拜佛、拜忏等礼拜行门'"#,
            r#"UPDATE dictionary SET hold1 = '课诵与读诵经典', updated_at = datetime('now') WHERE catalog_code = 'nl_method' AND code = 'songjing' AND COALESCE(hold1, '') <> '课诵与读诵经典'"#,
            r#"UPDATE dictionary SET hold1 = '以所修功德回向众生与净土', updated_at = datetime('now') WHERE catalog_code = 'nl_method' AND code = 'huixiang' AND COALESCE(hold1, '') <> '以所修功德回向众生与净土'"#,
            r#"UPDATE dictionary SET hold1 = '平缓路段，老少皆宜', updated_at = datetime('now') WHERE catalog_code = 'nl_difficulty' AND code = '1' AND COALESCE(hold1, '') <> '平缓路段，老少皆宜'"#,
            r#"UPDATE dictionary SET hold1 = '有起伏，需基本体力', updated_at = datetime('now') WHERE catalog_code = 'nl_difficulty' AND code = '2' AND COALESCE(hold1, '') <> '有起伏，需基本体力'"#,
            r#"UPDATE dictionary SET hold1 = '长距离或陡坡，需较好体力', updated_at = datetime('now') WHERE catalog_code = 'nl_difficulty' AND code = '3' AND COALESCE(hold1, '') <> '长距离或陡坡，需较好体力'"#,
            r#"UPDATE dictionary SET hold1 = '入门可读，不预设基础', updated_at = datetime('now') WHERE catalog_code = 'nl_level' AND code = '1' AND COALESCE(hold1, '') <> '入门可读，不预设基础'"#,
            r#"UPDATE dictionary SET hold1 = '需一定教理基础', updated_at = datetime('now') WHERE catalog_code = 'nl_level' AND code = '2' AND COALESCE(hold1, '') <> '需一定教理基础'"#,
            r#"UPDATE dictionary SET hold1 = '义理较深，宜循序而入', updated_at = datetime('now') WHERE catalog_code = 'nl_level' AND code = '3' AND COALESCE(hold1, '') <> '义理较深，宜循序而入'"#,
            r#"UPDATE dictionary SET hold1 = '寺方直述或教内一致认定', updated_at = datetime('now') WHERE catalog_code = 'nl_evidence' AND code = 'A' AND COALESCE(hold1, '') <> '寺方直述或教内一致认定'"#,
            r#"UPDATE dictionary SET hold1 = '志书、地方志、正规媒体报道', updated_at = datetime('now') WHERE catalog_code = 'nl_evidence' AND code = 'B' AND COALESCE(hold1, '') <> '志书、地方志、正规媒体报道'"#,
            r#"UPDATE dictionary SET hold1 = '二手转述，未核实一手来源', updated_at = datetime('now') WHERE catalog_code = 'nl_evidence' AND code = 'C' AND COALESCE(hold1, '') <> '二手转述，未核实一手来源'"#,
            r#"UPDATE dictionary SET hold1 = '民间传说，正文须标注「据传」', updated_at = datetime('now') WHERE catalog_code = 'nl_evidence' AND code = 'D' AND COALESCE(hold1, '') <> '民间传说，正文须标注「据传」'"#,
            r#"UPDATE dictionary SET hold1 = '日常佛事，非节庆法会', updated_at = datetime('now') WHERE catalog_code = 'nl_event_type' AND code = 'fosi' AND COALESCE(hold1, '') <> '日常佛事，非节庆法会'"#,
            r#"UPDATE dictionary SET hold1 = '四月初八释迦牟尼诞辰', updated_at = datetime('now') WHERE catalog_code = 'nl_event_type' AND code = 'yufo' AND COALESCE(hold1, '') <> '四月初八释迦牟尼诞辰'"#,
            r#"UPDATE dictionary SET hold1 = '二月十九、六月十九、九月十九观音圣诞', updated_at = datetime('now') WHERE catalog_code = 'nl_event_type' AND code = 'guanyin' AND COALESCE(hold1, '') <> '二月十九、六月十九、九月十九观音圣诞'"#,
            r#"UPDATE dictionary SET hold1 = '七月十五盂兰盆，荐亡超度', updated_at = datetime('now') WHERE catalog_code = 'nl_event_type' AND code = 'yulan' AND COALESCE(hold1, '') <> '七月十五盂兰盆，荐亡超度'"#,
            r#"UPDATE dictionary SET hold1 = '祈福类法会，非节庆固定日', updated_at = datetime('now') WHERE catalog_code = 'nl_event_type' AND code = 'qifu' AND COALESCE(hold1, '') <> '祈福类法会，非节庆固定日'"#,
            r#"UPDATE dictionary SET hold1 = '未归入以上类别的活动', updated_at = datetime('now') WHERE catalog_code = 'nl_event_type' AND code = 'other' AND COALESCE(hold1, '') <> '未归入以上类别的活动'"#,
            r#"UPDATE dictionary SET hold1 = '一年为期，客堂登记', updated_at = datetime('now') WHERE catalog_code = 'nl_merit' AND code = 'deng' AND COALESCE(hold1, '') <> '一年为期，客堂登记'"#,
            r#"UPDATE dictionary SET hold1 = '日常供香，客堂登记', updated_at = datetime('now') WHERE catalog_code = 'nl_merit' AND code = 'xiang' AND COALESCE(hold1, '') <> '日常供香，客堂登记'"#,
            r#"UPDATE dictionary SET hold1 = '延生／往生牌位，客堂登记', updated_at = datetime('now') WHERE catalog_code = 'nl_merit' AND code = 'paiwei' AND COALESCE(hold1, '') <> '延生／往生牌位，客堂登记'"#,
            r#"UPDATE dictionary SET hold1 = '罗汉斋、如意斋等，客堂登记', updated_at = datetime('now') WHERE catalog_code = 'nl_merit' AND code = 'zhai' AND COALESCE(hold1, '') <> '罗汉斋、如意斋等，客堂登记'"#,
            r#"UPDATE dictionary SET hold1 = '随喜建寺修缮，仅作说明，不经手线上款项', updated_at = datetime('now') WHERE catalog_code = 'nl_merit' AND code = 'jiansi' AND COALESCE(hold1, '') <> '随喜建寺修缮，仅作说明，不经手线上款项'"#,
            r#"UPDATE dictionary SET hold1 = '开放时间、交通停车、入寺礼仪', updated_at = datetime('now') WHERE catalog_code = 'nl_faq_group' AND code = 'visit' AND COALESCE(hold1, '') <> '开放时间、交通停车、入寺礼仪'"#,
            r#"UPDATE dictionary SET hold1 = '法会时间、报名与随喜方式', updated_at = datetime('now') WHERE catalog_code = 'nl_faq_group' AND code = 'event' AND COALESCE(hold1, '') <> '法会时间、报名与随喜方式'"#,
            r#"UPDATE dictionary SET hold1 = '日常功课、共修、念佛堂使用', updated_at = datetime('now') WHERE catalog_code = 'nl_faq_group' AND code = 'practice' AND COALESCE(hold1, '') <> '日常功课、共修、念佛堂使用'"#,
            r#"UPDATE dictionary SET hold1 = '供灯、供斋、牌位等登记办法', updated_at = datetime('now') WHERE catalog_code = 'nl_faq_group' AND code = 'merit' AND COALESCE(hold1, '') <> '供灯、供斋、牌位等登记办法'"#,
            r#"UPDATE dictionary SET hold1 = '义工报名与分工', updated_at = datetime('now') WHERE catalog_code = 'nl_faq_group' AND code = 'volunteer' AND COALESCE(hold1, '') <> '义工报名与分工'"#,
            r#"UPDATE dictionary SET hold1 = '延生祈福，祈求平安顺遂', updated_at = datetime('now') WHERE catalog_code = 'nl_vow_type' AND code = 'qifu' AND COALESCE(hold1, '') <> '延生祈福，祈求平安顺遂'"#,
            r#"UPDATE dictionary SET hold1 = '往生超度，荐亡亲眷属', updated_at = datetime('now') WHERE catalog_code = 'nl_vow_type' AND code = 'chaodu' AND COALESCE(hold1, '') <> '往生超度，荐亡亲眷属'"#,
            r#"UPDATE dictionary SET hold1 = '考试、升学类祈愿', updated_at = datetime('now') WHERE catalog_code = 'nl_vow_type' AND code = 'xueye' AND COALESCE(hold1, '') <> '考试、升学类祈愿'"#,
            r#"UPDATE dictionary SET hold1 = '祛病康健类祈愿', updated_at = datetime('now') WHERE catalog_code = 'nl_vow_type' AND code = 'jiankang' AND COALESCE(hold1, '') <> '祛病康健类祈愿'"#,
            r#"UPDATE dictionary SET hold1 = '信众已提交，待知客处理', updated_at = datetime('now') WHERE catalog_code = 'nl_vow_status' AND code = 'pending' AND COALESCE(hold1, '') <> '信众已提交，待知客处理'"#,
            r#"UPDATE dictionary SET hold1 = '已由知客登记办理', updated_at = datetime('now') WHERE catalog_code = 'nl_vow_status' AND code = 'done' AND COALESCE(hold1, '') <> '已由知客登记办理'"#,
        ],
    },
    Migration {
        // 官网模板从旧体育业务口径纠正为南岭禅寺：
        // 只重置 site 段与 surfaces.site（官网端），H5 / 小程序的体育 surfaces
        // 暂不动 —— 它们的内容迁移是后续独立一轮，放在这里一起改会让后台
        // 面板把南岭区块误勾选到尚未迁移的体育端。
        version: "0039_site_template_nanling",
        name: "官网模板纠正为南岭口径",
        lenient: false,
        sqls: &[
            r#"UPDATE site_settings SET value = json_set(
                 json_set(value, '$.site.title', '南岭禅寺'),
                 '$.site.tagline', '教宗天台 · 行归净土',
                 '$.site.sub', '耒阳 · 鹿岐峰',
                 '$.site.license', '',
                 '$.site.icp', '',
                 '$.site.legalNote', '本站仅作寺院信息展示，不开展线上宗教活动，不设线上功德箱与网络募捐；法会、祈福、福田登记一律经客堂办理。',
                 '$.surfaces.site',
                 json('["hero","ticker","shanmen","fahui","chashan","jiaoguan","canon","futian","ketang","footer"]')
               ), updated_at = datetime('now')
             WHERE key = 'web_home_template' AND tenant_id = 't_demo'"#,
        ],
    },
    Migration {
        // 彻底去体育化：把两处配置（site_settings 兜底 + content_type_versions 真源）
        // 里残留的体育区块键与 h5/mini 分面物理删除。
        // 前置：SECTION_CATALOG 已收窄到南岭十区块，且 H5/小程序在缺 surfaces.* 时
        // 各自回退本端默认（全显示），因此删这些不会让两端变空。
        // 兜底那条顺带把 sections 显式补成南岭十块 —— 它原本只存了体育键，
        // 南岭键是读取时由 normalize_template 补的，不显式写会留一条「只有 hero」的怪数据。
        version: "0040_site_template_purge_sports",
        name: "官网模板清除体育残留键",
        lenient: false,
        sqls: &[
            r#"UPDATE site_settings SET value = json_set(
                 json_remove(value,
                   '$.sections.search','$.sections.menu','$.sections.venue','$.sections.ad03',
                   '$.sections.course','$.sections.ad04','$.sections.ad11','$.sections.video',
                   '$.sections.card','$.sections.construction','$.sections.event',
                   '$.surfaces.h5','$.surfaces.mini','$.catalog'),
                 '$.sections', json('{"hero":1,"ticker":1,"shanmen":1,"fahui":1,"chashan":1,"jiaoguan":1,"canon":1,"futian":1,"ketang":1,"footer":1}'),
                 '$.surfaces.site', json('["hero","ticker","shanmen","fahui","chashan","jiaoguan","canon","futian","ketang","footer"]')
               ), updated_at = datetime('now')
             WHERE key = 'web_home_template' AND tenant_id = 't_demo'"#,
            r#"UPDATE content_type_versions SET view_schema_json = json_remove(view_schema_json,
                   '$.sections.search','$.sections.menu','$.sections.venue','$.sections.ad03',
                   '$.sections.course','$.sections.ad04','$.sections.ad11','$.sections.video',
                   '$.sections.card','$.sections.construction','$.sections.event',
                   '$.surfaces.h5','$.surfaces.mini','$.catalog')
             WHERE kind = 'home_layout' AND tenant_id = 't_demo'"#,
        ],
    },
    Migration {
        // 通用报名与签到：抽象为「什么事 / 什么时间 / 什么地方 / 参与身份 / 报名截止 /
        // 展示截止（过期自动隐藏）/ 名额上限 / 候补与自动递补 / 签到核销 / 嵌入文章」。
        // uq_signup_regs_active_phone 部分唯一索引在库层防止同事项同手机号并发重复报名，
        // 已取消记录不占唯一键，允许取消后重新报名。
        version: "0041_signups_checkin",
        name: "通用报名与签到表（signup_activities + signup_registrations）",
        lenient: false,
        sqls: &[
            "CREATE TABLE IF NOT EXISTS signup_activities (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL DEFAULT 't_demo',
                title TEXT NOT NULL,
                activity_type TEXT NOT NULL DEFAULT 'fahui',
                summary TEXT NOT NULL DEFAULT '',
                start_at TEXT NOT NULL DEFAULT '',
                end_at TEXT NOT NULL DEFAULT '',
                time_note TEXT NOT NULL DEFAULT '',
                location TEXT NOT NULL DEFAULT '南岭禅寺',
                participant_roles_json TEXT NOT NULL DEFAULT '[\"信众\",\"居士\",\"义工\"]',
                signup_deadline TEXT NOT NULL DEFAULT '',
                display_until TEXT NOT NULL DEFAULT '',
                capacity INTEGER NOT NULL DEFAULT 0,
                waitlist_enabled INTEGER NOT NULL DEFAULT 1,
                waitlist_capacity INTEGER NOT NULL DEFAULT 0,
                auto_promote INTEGER NOT NULL DEFAULT 1,
                article_id TEXT NOT NULL DEFAULT '',
                embed_position TEXT NOT NULL DEFAULT 'both',
                status TEXT NOT NULL DEFAULT 'open',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL)",
            "CREATE INDEX IF NOT EXISTS idx_signup_activities_tenant_status
                ON signup_activities(tenant_id, status, display_until)",
            "CREATE INDEX IF NOT EXISTS idx_signup_activities_article
                ON signup_activities(tenant_id, article_id)",
            "CREATE TABLE IF NOT EXISTS signup_registrations (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL DEFAULT 't_demo',
                activity_id TEXT NOT NULL,
                name TEXT NOT NULL,
                phone TEXT NOT NULL,
                role_label TEXT NOT NULL DEFAULT '信众',
                attendee_count INTEGER NOT NULL DEFAULT 1,
                note TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'confirmed',
                checkin_code TEXT NOT NULL,
                checked_in_at TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (activity_id) REFERENCES signup_activities(id) ON DELETE CASCADE)",
            "CREATE INDEX IF NOT EXISTS idx_signup_regs_activity_status
                ON signup_registrations(tenant_id, activity_id, status, created_at)",
            "CREATE INDEX IF NOT EXISTS idx_signup_regs_code
                ON signup_registrations(tenant_id, activity_id, checkin_code)",
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_signup_regs_active_phone
                ON signup_registrations(tenant_id, activity_id, phone)
                WHERE status <> 'cancelled'",
        ],
    },
    Migration {
        // 弘法利生 / 点灯祈福：服务端整数「分」计价 + 室内平板二维码引导支付 + 幂等入账/退款台账。
        version: "0042_merit_orders",
        name: "弘法利生功德项目与订单表（merit_projects + merit_orders）",
        lenient: false,
        sqls: &[
            "CREATE TABLE IF NOT EXISTS merit_projects (
                code TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL DEFAULT 't_demo',
                title TEXT NOT NULL,
                subtitle TEXT NOT NULL DEFAULT '',
                description TEXT NOT NULL DEFAULT '',
                enabled INTEGER NOT NULL DEFAULT 1,
                sort_order INTEGER NOT NULL DEFAULT 0,
                min_fen INTEGER NOT NULL DEFAULT 100,
                max_fen INTEGER NOT NULL DEFAULT 5000000,
                options_json TEXT NOT NULL DEFAULT '[]',
                updated_at TEXT NOT NULL)",
            "CREATE INDEX IF NOT EXISTS idx_merit_projects_tenant_sort
                ON merit_projects(tenant_id, enabled, sort_order)",
            "CREATE TABLE IF NOT EXISTS merit_orders (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL DEFAULT 't_demo',
                out_trade_no TEXT NOT NULL,
                project_code TEXT NOT NULL,
                project_title TEXT NOT NULL,
                option_code TEXT NOT NULL,
                option_label TEXT NOT NULL,
                pricing_kind TEXT NOT NULL DEFAULT 'fixed_amount',
                unit_price_fen INTEGER NOT NULL DEFAULT 0,
                unit_label TEXT NOT NULL DEFAULT '份',
                count INTEGER NOT NULL DEFAULT 1,
                amount_fen INTEGER NOT NULL,
                donor_name TEXT NOT NULL DEFAULT '十方善信',
                wish TEXT NOT NULL DEFAULT '',
                phone TEXT NOT NULL DEFAULT '',
                anonymous INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'NOTPAY',
                pay_channel TEXT NOT NULL DEFAULT 'test_qr',
                source TEXT NOT NULL DEFAULT 'online_test',
                transaction_id TEXT NOT NULL DEFAULT '',
                paid_at TEXT NOT NULL DEFAULT '',
                refund_no TEXT NOT NULL DEFAULT '',
                refund_reason TEXT NOT NULL DEFAULT '',
                refunded_at TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL)",
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_merit_orders_trade_no
                ON merit_orders(tenant_id, out_trade_no)",
            "CREATE INDEX IF NOT EXISTS idx_merit_orders_status_created
                ON merit_orders(tenant_id, status, created_at DESC)",
            "CREATE INDEX IF NOT EXISTS idx_merit_orders_project
                ON merit_orders(tenant_id, project_code, created_at DESC)",
        ],
    },
];

/// 迁移执行器：确保 `_migrations` 记录表存在 → 逐版本判重 → 执行 → 记录。
/// 已应用版本重启时直接跳过；新增迁移只需在 `MIGRATIONS` 末尾追加。
async fn run_migrations(db: &CmsDb) {
    db.execute_statement(exec(
        "CREATE TABLE IF NOT EXISTS _migrations (
            version TEXT PRIMARY KEY, name TEXT DEFAULT '', applied_at TEXT NOT NULL)",
    ))
    .await
    .expect("建迁移记录表失败");

    for m in MIGRATIONS {
        let applied = db
            .query_one_statement(exec(&format!(
                "SELECT version FROM _migrations WHERE version = '{}'",
                m.version
            )))
            .await
            .ok()
            .flatten()
            .is_some();
        if applied {
            continue;
        }
        for sql in m.sqls {
            if m.lenient {
                // P2：只吞「已存在/重复」类预期错误（幂等重放）；其他失败大声告警，
                // 避免「版本已记录、列实际缺失」的结构漂移被静默吞掉。
                if let Err(e) = db.execute_statement(exec(sql)).await {
                    let msg = format!("{e}");
                    let expected =
                        msg.contains("already exists") || msg.contains("duplicate column");
                    if !expected {
                        eprintln!(
                            "[db] 迁移 {} 非预期失败（已跳过该条，请人工核对）：{msg}\n  sql: {}",
                            m.version, sql
                        );
                    }
                }
            } else {
                db.execute_statement(exec(sql)).await.expect("迁移执行失败");
            }
        }
        db.execute_statement(exec(&format!(
            "INSERT INTO _migrations (version, name, applied_at) VALUES ('{}', '{}', '{}')",
            m.version,
            m.name,
            now_iso()
        )))
        .await
        .expect("记录迁移版本失败");
        eprintln!("[db] migration applied: {} ({})", m.version, m.name);
    }
}

/// 启动时执行：版本化迁移（建表/补列）+ 幂等种子。
pub async fn bootstrap(db: &CmsDb) {
    run_migrations(db).await;
    // 列声明与真实 DDL 对账：漏登记的列自动补齐为可读列（防「保存成功但字段没了」）。
    // 必须在所有查询之前、且不能落在下面 users 非空短路之后。
    crate::resources::hydrate_columns(db).await;
    // 类型定义在 ETL 之前就位：要从 content_types 取 id 前缀，
    // 不能等数据灌完再建表。表非空时不覆盖后台改过的定义。
    crate::content_types::ensure_seeded(db).await;
    // ADR-0002：内部域 asset 从代码常量搬进 content_types（enabled=0）。
    crate::content_types::ensure_internal_types(db).await;
    // 字段元数据（ext_json 说明书）：必须在业务数据写入之前就位，
    // 否则 upsert 的 plan_write 拿不到定义，所有专属字段都会被判为「未声明」丢弃。
    crate::nl::schema::ensure_seeded(db).await;
    // ADR-0002 / R3：所有派生常量（业务域清单 / 读取列 / 物理列）在此时
    // 一次性从数据库载入；必须在上面的种子之后，因为要确保 asset 行已存在。
    crate::nl::registry::bootstrap(db).await;

    // 导览域（marker/route）已裁：默认不再自动播种，避免清库后被悄悄灌回。
    // 旧导览域种子（marker / route）已随业务下线移除。

    // 站点级设置（主题 / 模板 / 品牌）：空库时写入单租户 t_demo 默认值
    let site_n = db
        .query_one_statement(exec(
            "SELECT COUNT(*) AS n FROM site_settings WHERE tenant_id = 't_demo'",
        ))
        .await
        .ok()
        .flatten()
        .map(|r| r.try_get::<i64>("", "n").unwrap_or(0))
        .unwrap_or(0);
    if site_n == 0 {
        let now = now_iso();
        for (k, v) in [
            ("theme", "paper"),
            ("template", "default"),
            ("site_title", "LightPress"),
            ("site_tagline", "专注内容的现代发布平台"),
        ] {
            let _ = db
                .execute_statement(Statement::from_sql_and_values(
                    sea_orm::DatabaseBackend::Sqlite,
                    "INSERT INTO site_settings (key, value, tenant_id, created_at, updated_at) \
                     VALUES (?, ?, 't_demo', ?, ?)",
                    vec![
                        SqlValue::String(Some(k.to_string())),
                        SqlValue::String(Some(v.to_string())),
                        SqlValue::String(Some(now.clone())),
                        SqlValue::String(Some(now.clone())),
                    ],
                ))
                .await;
        }
    }

    // 首页区块（4 个默认内容块：关于 / 组织 / 实验 / Web3）。
    // `sections` 表已在迁移 0029 裁剪（CMS 首页编辑器随商业层退役），
    // 仅当表仍存在时才播种，否则跳过。
    if table_exists(db, "sections").await {
        let sec_n = db
            .query_one_statement(exec(
                "SELECT COUNT(*) AS n FROM sections WHERE tenant_id = 't_demo'",
            ))
            .await
            .ok()
            .flatten()
            .map(|r| r.try_get::<i64>("", "n").unwrap_or(0))
            .unwrap_or(0);
        if sec_n == 0 {
            let now = now_iso();
            let about = r#"{"kicker":"Demo 创作者","tagline":"Build in Public","hero":{"title":"把内容，变成可持续的事业。","bio":"这是一份演示用的创作者简介：在此介绍你的创作方向、代表成绩与正在经营的业务。安装后可在后台「设置 → 站点外观 → 首页区块」中替换为你的真实内容。\n\n支持多段文本：讲清楚你是谁、做什么、为什么值得关注。","ctaLabel":"查看我的主页","ctaHref":""}}"#.to_string();
            let org = r#"{"affiliation":{"eyebrow":"Current Affiliation / 当前组织","name":"Demo Network","logo":"","desc":"在此填写你当前所属的组织或网络：它是什么、你扮演的角色、以及它如何与你的创作产生协同。","ctaLabel":"访问组织主页","ctaHref":""},"pillars":{"eyebrow":"为什么关注我 / 把关注变成价值","title":"四个维度展示你的独特价值。","items":[{"no":"01","title":"专业能力"},{"no":"02","title":"内容产出"},{"no":"03","title":"社群连接"},{"no":"04","title":"商业转化"}]}}"#.to_string();
            let lab = r#"{"writing":{"eyebrow":"Selected Writing / 代表文章","title":"我的实战手册","desc":"在此汇总你的代表作品与系列文章：选一个你最有发言权的领域，把复杂门槛拆成可以直接使用的步骤。","ctaLabel":"了解更多我的内容","ctaHref":""},"series":{"eyebrow":"From 0 to 1 / 持续实验","title":"从 0 到 1","desc":"记录你正在进行的实验与项目","items":[{"no":"01","title":"实验一","desc":"正在进行的第一个项目简述。","coming":true},{"no":"02","title":"实验二","desc":"正在进行的第二个项目简述。","coming":true},{"no":"03","title":"建设中","desc":"更多实验筹备中。","coming":true}]}}"#.to_string();
            let web3 = r#"{"web3":{"title":"探索 Web3","desc":"把你正在使用与合作的 Web3 产品入口集中在这里。先看清产品类型、复制邀请码，再前往官方页面。","disclaimer":"以下链接包含邀请关系；访客通过链接注册时，你可能获得平台奖励，但不会增加其注册费用。","items":[{"name":"Demo Wallet","desc":"示例产品：描述该钱包或平台的核心能力与适用人群；提醒用户自行离线保管助记词。","inviteCode":"DEMO1234","ctaLabel":"前往官方页面","ctaHref":""}]}}"#.to_string();
            let rows: Vec<(&str, &str, &str, String, i64)> = vec![
                ("about", "关于", "", about, 1),
                ("org", "组织", "", org, 2),
                ("lab", "实验", "", lab, 3),
                ("web3", "Web3", "", web3, 4),
            ];
            for (slug, title, subtitle, body, sort) in rows {
                db.execute_statement(Statement::from_sql_and_values(
                    sea_orm::DatabaseBackend::Sqlite,
                    "INSERT INTO sections (id, tenant_id, slug, title, subtitle, body, sort, created_at, updated_at) \
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    vec![
                        SqlValue::String(Some(uuid::Uuid::new_v4().to_string())),
                        SqlValue::String(Some("t_demo".into())),
                        SqlValue::String(Some(slug.into())),
                        SqlValue::String(Some(title.into())),
                        SqlValue::String(Some(subtitle.into())),
                        SqlValue::String(Some(body)),
                        SqlValue::BigInt(Some(sort)),
                        SqlValue::String(Some(now.clone())),
                        SqlValue::String(Some(now.clone())),
                    ],
                ))
                .await
                .expect("seed section");
            }
        }
    }

    // ── nav_links 一次性迁移：老库 site_settings.home 里嵌套的 nav.links /
    //    footer.links 导入新表。`nav_links` 已在 0029 裁剪，仅表存在时执行。
    if table_exists(db, "nav_links").await {
        let n = db
            .query_one_statement(exec("SELECT COUNT(*) AS n FROM nav_links WHERE tenant_id = 't_demo'"))
            .await
            .ok()
            .flatten()
            .map(|r| r.try_get::<i64>("", "n").unwrap_or(0))
            .unwrap_or(0);
        if n == 0 {
            let home_row = db
                .query_one_statement(exec(
                    "SELECT value FROM site_settings WHERE tenant_id = 't_demo' AND key = 'home'",
                ))
                .await
                .ok()
                .flatten();
            let home_json: Option<serde_json::Value> = home_row
                .and_then(|r| r.try_get::<String>("", "value").ok())
                .and_then(|v| serde_json::from_str(&v).ok());
            let now = now_iso();
            let mut inserts: Vec<Vec<SqlValue>> = Vec::new();
            // 迁移来源形如 { "nav": {"links":[{label,href,target?}...]}, "footer": {...} }
            if let Some(obj) = home_json.and_then(|v| v.as_object().cloned()) {
                for (grp, slot) in [("nav", "nav"), ("footer", "footer")] {
                    if let Some(links) = obj.get(slot).and_then(|x| x.get("links")).and_then(|x| x.as_array()) {
                        for (i, l) in links.iter().enumerate() {
                            let label = l.get("label").and_then(|x| x.as_str()).unwrap_or("").to_string();
                            let href = l.get("href").and_then(|x| x.as_str()).unwrap_or("#").to_string();
                            if label.is_empty() && href == "#" {
                                continue;
                            }
                            let target = l.get("target").and_then(|x| x.as_str()).unwrap_or("").to_string();
                            inserts.push(vec![
                                SqlValue::String(Some(uuid::Uuid::new_v4().to_string())),
                                SqlValue::String(Some("t_demo".into())),
                                SqlValue::String(Some(grp.into())),
                                SqlValue::String(Some(label)),
                                SqlValue::String(Some(href)),
                                SqlValue::String(Some(target)),
                                SqlValue::BigInt(Some(i as i64)),
                                SqlValue::BigInt(Some(1)),
                                SqlValue::String(Some(now.clone())),
                                SqlValue::String(Some(now.clone())),
                            ]);
                        }
                    }
                }
            }
            for v in inserts {
                let _ = db
                    .execute_statement(Statement::from_sql_and_values(
                        sea_orm::DatabaseBackend::Sqlite,
                        "INSERT OR IGNORE INTO nav_links \
                         (id, tenant_id, grp, label, href, target, sort, enabled, created_at, updated_at) \
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        v,
                    ))
                    .await;
            }
        }
    }

    // 种子：仅当 users 为空
    let n = db
        .query_one_statement(exec("SELECT COUNT(*) AS n FROM users"))
        .await
        .expect("count")
        .map(|r| r.try_get::<i64>("", "n").unwrap_or(0))
        .unwrap_or(0);
    if n > 0 {
        return;
    }
    let now = now_iso();
    // 初始口令可用 CMS_ADMIN_PASSWORD 覆盖（生产部署必须设置）。
    // 缺省 demo1234 只适用于本地开发；main.rs 会在生产模式给出醒目告警。
    let seed_pw = std::env::var("CMS_ADMIN_PASSWORD").unwrap_or_else(|_| "demo1234".into());
    let hash = hash_password(&seed_pw);
    for (id, username, nickname, role) in [
        ("u_owner", "owner", "老板（Owner）", "owner"),
        ("u_editor", "editor", "店员（Editor）", "editor"),
        ("u_viewer", "viewer", "观察者（Viewer）", "viewer"),
    ] {
        db.execute_statement(exec(&format!(
            "INSERT INTO users (id, username, nickname, password_hash, role, tenant_id, status, created_at, updated_at) \
             VALUES ('{id}', '{username}', '{nickname}', '{HASH}', '{role}', 't_demo', 1, '{now}', '{now}')",
            HASH = hash.replace('\'', "''"),
        )))
        .await
        .expect("seed user");
    }
    if table_exists(db, "tenants").await {
        db.execute_statement(exec(&format!(
            "INSERT INTO tenants (id, name, created_at) VALUES ('t_demo', '桂花栗子烘焙坊', '{now}')"
        )))
        .await
        .expect("seed tenant");
    }

    // 演示种子只写「仍然存在」的表：0026~0029 裁掉的 customers / leads /
    // forms / approvals / workflows / integrations / pages / products 等
    // 不再播种，避免每次空库启动都 panic。
    let existing = existing_tables(db).await;

    // 种子插入：先收集 SQL，最后统一顺序执行（避免闭包持有 await）
    let mut seed_sqls: Vec<String> = Vec::new();
    let ins_row = |seed_sqls: &mut Vec<String>, table: &str, vals: &[(&str, String)]| {
        // 表已被裁剪就跳过这一行（见 above `existing`），不产生无效 INSERT。
        if !existing.contains(table) {
            return;
        }
        let mut vals = vals.to_vec();
        // 自动补时间戳（种子行统一写同一时刻）
        if !vals.iter().any(|(c, _)| *c == "created_at") {
            let now = now_iso();
            vals.push(("created_at", now.clone()));
            vals.push(("updated_at", now));
        }
        let cols: Vec<&str> = vals.iter().map(|(c, _)| *c).collect();
        let vs: Vec<String> = vals
            .iter()
            .map(|(_, v)| format!("'{}'", v.replace('\'', "''")))
            .collect();
        seed_sqls.push(format!(
            "INSERT INTO {} ({}) VALUES ({})",
            table,
            cols.join(", "),
            vs.join(", ")
        ));
    };
    macro_rules! seed {
        ($table:expr, $vals:expr) => {
            ins_row(&mut seed_sqls, $table, &$vals.iter().map(|(a, b): &(&str, String)| (*a, b.clone())).collect::<Vec<_>>())
        };
    }

    // 客户 / 线索 / 表单
    for row in [
        ("customers", vec![
            ("id", uuid::Uuid::new_v4().to_string()), ("tenant_id", "t_demo".into()),
            ("name", "王女士".into()), ("phone", "13800000001".into()),
            ("source", "门店".into()), ("tags", "[\"会员\"]".into()),
            ("priority", "high".into()), ("note", "每周六固定买欧包".into()),
            ("last_contact_at", now.clone()),
        ]),
        ("customers", vec![
            ("id", uuid::Uuid::new_v4().to_string()), ("tenant_id", "t_demo".into()),
            ("name", "李先生".into()), ("phone", "13800000002".into()),
            ("source", "美团".into()), ("tags", "[]".into()),
            ("priority", "mid".into()), ("note", "".into()),
            ("last_contact_at", now.clone()),
        ]),
        ("leads", vec![
            ("id", uuid::Uuid::new_v4().to_string()), ("tenant_id", "t_demo".into()),
            ("name", "张女士".into()), ("phone", "13900000001".into()),
            ("interest", "生日蛋糕定制".into()), ("source", "小程序".into()),
            ("status", "new".into()),
        ]),
        ("leads", vec![
            ("id", uuid::Uuid::new_v4().to_string()), ("tenant_id", "t_demo".into()),
            ("name", "刘先生".into()), ("phone", "13900000002".into()),
            ("interest", "企业下午茶团购".into()), ("source", "电话".into()),
            ("status", "following".into()),
        ]),
        ("forms", vec![
            ("id", uuid::Uuid::new_v4().to_string()), ("tenant_id", "t_demo".into()),
            ("title", "蛋糕预订表单".into()), ("descr", "留下联系方式，我们 1 小时内致电确认订单。".into()),
            ("field_count", "5".into()), ("submissions", "23".into()), ("status", "published".into()),
        ]),
        ("forms", vec![
            ("id", uuid::Uuid::new_v4().to_string()), ("tenant_id", "t_demo".into()),
            ("title", "烘焙课报名".into()), ("descr", "每周末两小时，零基础也能做出第一炉面包。".into()),
            ("field_count", "4".into()), ("submissions", "8".into()), ("status", "published".into()),
        ]),
    ] {
        seed!(row.0, row.1);
    }

    // 审批（一条 pending 供 Owner 裁决演示）与 AI 任务
    for row in [
        ("approvals", vec![
            ("id", uuid::Uuid::new_v4().to_string()), ("tenant_id", "t_demo".into()),
            ("action", "publish".into()),
            ("target", "article:中秋礼盒预售文".into()),
            ("requested_by", "AI 助手（店员发起）".into()),
            ("risk", "mid".into()), ("status", "pending".into()),
            ("summary", "发布前需要确认价格信息无误".into()),
        ]),
        ("ai_tasks", vec![
            ("id", uuid::Uuid::new_v4().to_string()), ("tenant_id", "t_demo".into()),
            ("title", "为秋季新品生成 3 条推广文案".into()),
            ("capability", "content.articles.create".into()),
            ("status", "done".into()), ("result", "已生成并存入草稿箱".into()),
        ]),
    ] {
        seed!(row.0, row.1);
    }

    // 自动化流程 / 集成
    for row in [
        ("workflows", vec![
            ("id", uuid::Uuid::new_v4().to_string()), ("tenant_id", "t_demo".into()),
            ("name", "每周经营摘要".into()), ("trigger_expr", "每周一 08:00".into()),
            ("event", "schedule.weekly".into()),
            ("step_count", "3".into()), ("enabled", "1".into()),
        ]),
        ("workflows", vec![
            ("id", uuid::Uuid::new_v4().to_string()), ("tenant_id", "t_demo".into()),
            ("name", "新客户欢迎消息".into()), ("trigger_expr", "客户创建时".into()),
            ("event", "customer.created".into()),
            ("steps", "[{\"type\":\"notify\",\"message\":\"新客户 {name} 已登记，请安排跟进\"},{\"type\":\"task\",\"title\":\"跟进客户 {name}\"}]".into()),
            ("step_count", "2".into()), ("enabled", "1".into()),
        ]),
        ("integrations", vec![
            ("id", uuid::Uuid::new_v4().to_string()), ("tenant_id", "t_demo".into()),
            ("key", "wechat".into()), ("name", "微信服务号".into()),
            ("descr", "模板消息推送".into()), ("category", "message".into()),
            ("connected", "1".into()),
        ]),
        ("integrations", vec![
            ("id", uuid::Uuid::new_v4().to_string()), ("tenant_id", "t_demo".into()),
            ("key", "wecom-bot".into()), ("name", "企业微信群机器人".into()),
            ("descr", "粘贴群机器人 Webhook 地址到 API Key，即可在群里收到审批推送".into()),
            ("category", "message".into()),
            ("connected", "0".into()),
        ]),
        ("integrations", vec![
            ("id", uuid::Uuid::new_v4().to_string()), ("tenant_id", "t_demo".into()),
            ("key", "ga".into()), ("name", "Google Analytics".into()),
            ("descr", "网站流量分析".into()), ("category", "analytics".into()),
            ("oauth_provider", "google".into()),
            ("connected", "0".into()),
        ]),
    ] {
        seed!(row.0, row.1);
    }

    // 页面 / 产品 / 素材
    for row in [
        ("pages", vec![
            ("id", uuid::Uuid::new_v4().to_string()), ("tenant_id", "t_demo".into()),
            ("title", "关于我们".into()), ("slug", "about".into()),
            ("content", "桂花栗子烘焙坊，用当季食材做有温度的点心。".into()),
            ("status", "published".into()),
        ]),
        ("products", vec![
            ("id", uuid::Uuid::new_v4().to_string()), ("tenant_id", "t_demo".into()),
            ("name", "桂花栗子欧包".into()), ("price", "18.5".into()),
            ("description", "秋日限定，每日限量 30 个。".into()),
            ("status", "published".into()),
        ]),
        ("products", vec![
            ("id", uuid::Uuid::new_v4().to_string()), ("tenant_id", "t_demo".into()),
            ("name", "手作可礼盒（6 装）".into()), ("price", "98".into()),
            ("description", "可颂 + 欧包混搭，支持企业定制。".into()),
            ("status", "draft".into()),
        ]),
        ("media_items", vec![
            ("id", uuid::Uuid::new_v4().to_string()), ("tenant_id", "t_demo".into()),
            ("name", "欧包主图.jpg".into()), ("url", "/media/seed-bread.jpg".into()),
            ("size", "204800".into()), ("kind", "image".into()),
        ]),
        ("media_items", vec![
            ("id", uuid::Uuid::new_v4().to_string()), ("tenant_id", "t_demo".into()),
            ("name", "门店环境照.jpg".into()), ("url", "/media/seed-shop.jpg".into()),
            ("size", "3145728".into()), ("kind", "image".into()),
        ]),
    ] {
        seed!(row.0, row.1);
    }

    // 内容种子（与前端 mock 同源的面包店场景）
    let article_seed: Vec<(&str, &str, &str, &str, &str)> = vec![
        ("秋季新品：桂花栗子欧包上市", "板栗与桂花蜜的秋日限定，本周五起门店供应。", "published", "老板", "autumn-chestnut-bread"),
        ("周末烘焙体验课报名开启", "周六下午 3 点，手作可颂体验课，限 8 人。", "published", "老板", "weekend-baking-class"),
        ("会员日双倍积分预告", "每月 8 号会员日，消费双倍积分。", "draft", "店员", "member-day-double-points"),
    ];
    let daily_views: [u32; 14] = [4, 6, 3, 8, 5, 2, 7, 4, 6, 3, 5, 9, 4, 7];
    for (title, summary, status, author, slug) in &article_seed {
        let aid = uuid::Uuid::new_v4().to_string();
        db.execute_statement(exec(&format!(
            "INSERT INTO articles (id, tenant_id, title, summary, content, status, author, slug, tags, created_at, updated_at) \
             VALUES ('{aid}', 't_demo', '{t}', '{s}', '{c}', '{st}', '{a}', '{slug}', '[]', '{now}', '{now}')",
            aid = aid,
            t = title.replace('\'', "''"),
            s = summary.replace('\'', "''"),
            c = format!("{summary}（正文）").replace('\'', "''"),
            st = status,
            a = author,
            slug = slug.replace('\'', "''"),
            now = now,
        )))
        .await
        .expect("seed article");
        // 已发布文章：补一批阅读事件（最近 14 天），让统计看板有演示数据
        if *status == "published" {
            for d in 0..14usize {
                let day = (chrono::Utc::now() - chrono::Duration::days(d as i64))
                    .format("%Y-%m-%d")
                    .to_string();
                let ts = format!("{day}T10:00:00.000Z");
                for _ in 0..daily_views[d] {
                    db.execute_statement(exec(&format!(
                        "INSERT INTO events (id, tenant_id, type, ref_id, ref_key, created_at) \
                         VALUES ('{eid}', 't_demo', 'article_view', '{aid}', '{slug}', '{ts}')",
                        eid = uuid::Uuid::new_v4().to_string(),
                        aid = aid,
                        slug = slug.replace('\'', "''"),
                        ts = ts,
                    )))
                    .await
                    .expect("seed event");
                }
            }
        }
    }
    // （旧库补列已收拢进迁移 0002_compat_columns，见 MIGRATIONS；
    //   历史上这段 ALTER 位于 users 判空 return 之后，存量库永远执行不到，
    //   空库则因种子先于补列执行而 panic——已由迁移前置修复。）

    // 统一执行种子 SQL
    for sql in &seed_sqls {
        db.execute_statement(exec(sql)).await.expect("seed insert");
    }

}

// ── 表存在性守卫 ─────────────────────────────────────────────────────
// 0026~0029 裁掉了 52 张 CMS 表，但启动种子仍按老结构写。这里统一先探测，
// 避免 `.expect("seed ...")` 在已裁表的库上直接 panic（重启即挂）。
pub async fn table_exists(db: &CmsDb, name: &str) -> bool {
    db.query_all(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
        vec![name.to_string().into()],
    )
    .await
    .map(|rows| !rows.is_empty())
    .unwrap_or(false)
}

/// 一次性取全部表名，供批量种子按表过滤。
async fn existing_tables(db: &CmsDb) -> std::collections::HashSet<String> {
    let mut set = std::collections::HashSet::new();
    if let Ok(rows) = db
        .query_all("SELECT name FROM sqlite_master WHERE type = 'table'", vec![])
        .await
    {
        for r in &rows {
            set.insert(crate::nl::store::row_str(r, "name"));
        }
    }
    set
}

// ── P2 ETL：docs/地图数据.json 的编译期副本 → zb_* 领域表 ──────────────
fn zs(v: &serde_json::Value, k: &str) -> String {
    match v.get(k) {
        Some(serde_json::Value::String(x)) => x.clone(),
        Some(serde_json::Value::Number(x)) => x.to_string(),
        _ => String::new(),
    }
}
/// 数据集里数字字段混用了 Number 与 String（如 marker.channel_id = "1"），
/// 两种都要认，否则整列会被静默写成 0。
fn zi(v: &serde_json::Value, k: &str) -> i64 {
    match v.get(k) {
        Some(serde_json::Value::Number(x)) => x.as_i64().unwrap_or_else(|| x.as_f64().unwrap_or(0.0) as i64),
        Some(serde_json::Value::String(x)) => x.parse().unwrap_or(0),
        _ => 0,
    }
}
fn zf(v: &serde_json::Value, k: &str) -> Option<f64> {
    match v.get(k) {
        Some(serde_json::Value::Number(x)) => x.as_f64(),
        Some(serde_json::Value::String(x)) => x.parse().ok(),
        _ => None,
    }
}
fn sv(x: impl Into<String>) -> SqlValue { SqlValue::String(Some(x.into())) }

/// 摘要：取 desc_cn 的正文首段（去掉 Markdown 配图行与图片内联），截断到 120 字。
/// 为什么不用原文：desc_cn 里混着 `![北极殿.jpg](/api/file/download/...)`，
/// 直接塞进 summary 会让列表页出现一串图片地址。
fn plain_summary(desc: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    for line in desc.lines() {
        let t = line.trim();
        if t.is_empty() || t.starts_with("![") || t.starts_with("<img") {
            continue;
        }
        // 行内图片语法也去掉
        let mut cleaned = String::new();
        let mut rest = t;
        while let Some(i) = rest.find("![") {
            cleaned.push_str(&rest[..i]);
            match rest[i..].find(")") {
                Some(j) => rest = &rest[i + j + 1..],
                None => { rest = ""; break; }
            }
        }
        cleaned.push_str(rest);
        let c = cleaned.trim();
        if !c.is_empty() {
            out.push(c.to_string());
        }
        if out.join(" ").chars().count() >= 120 {
            break;
        }
    }
    let s = out.join(" ");
    let s = s.trim();
    if s.chars().count() > 120 {
        s.chars().take(120).collect::<String>() + "…"
    } else {
        s.to_string()
    }
}

/// tag 字符串 → articles.tags 的 JSON 数组（原 tag 为空则是 `[]`）
fn tags_json(tag: &str) -> String {
    let t = tag.trim();
    if t.is_empty() {
        return "[]".into();
    }
    if t.starts_with('[') {
        return t.to_string();
    }
    let v: Vec<&str> = t.split(',').map(str::trim).filter(|x| !x.is_empty()).collect();
    serde_json::to_string(&v).unwrap_or_else(|_| "[]".into())
}

/// 封面 + 图集 → articles.gallery 的 JSON 数组。
/// 历史 photo_list 是逗号串（本数据集全是单张），也兼容已经是 JSON 数组的写法。
fn gallery_json(photo: &str) -> String {
    let p = photo.trim();
    if p.is_empty() {
        return "[]".into();
    }
    if p.starts_with('[') {
        return p.to_string();
    }
    let v: Vec<&str> = p.split(',').map(str::trim).filter(|x| !x.is_empty()).collect();
    serde_json::to_string(&v).unwrap_or_else(|_| "[]".into())
}

async fn zins(db: &CmsDb, sql: &str, vals: Vec<SqlValue>) {
    if let Err(e) = db.execute(sql, vals).await {
        eprintln!("[etl] 写入失败: {e} | {sql}");
    }
}

pub fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
