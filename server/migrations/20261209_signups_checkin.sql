-- 通用活动与事项报名 / 候补 / 签到核销 / 文章嵌入迁移
-- 对应 Rust 内置迁移版本：0041_signups_checkin
-- 兼容本地 SQLite 与 Turso (libSQL)，全部 IF NOT EXISTS，可重复执行。

CREATE TABLE IF NOT EXISTS signup_activities (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 't_demo',
    title TEXT NOT NULL,
    activity_type TEXT NOT NULL DEFAULT 'fahui',
    summary TEXT NOT NULL DEFAULT '',
    start_at TEXT NOT NULL DEFAULT '',
    end_at TEXT NOT NULL DEFAULT '',
    time_note TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '南岭禅寺',
    participant_roles_json TEXT NOT NULL DEFAULT '["信众","居士","义工"]',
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
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_signup_activities_tenant_status
    ON signup_activities(tenant_id, status, display_until);

CREATE INDEX IF NOT EXISTS idx_signup_activities_article
    ON signup_activities(tenant_id, article_id);

CREATE TABLE IF NOT EXISTS signup_registrations (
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
    FOREIGN KEY (activity_id) REFERENCES signup_activities(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_signup_regs_activity_status
    ON signup_registrations(tenant_id, activity_id, status, created_at);

CREATE INDEX IF NOT EXISTS idx_signup_regs_code
    ON signup_registrations(tenant_id, activity_id, checkin_code);

-- 同一事项下同一手机号仅允许一条未取消的有效报名（防并发重复提交）
CREATE UNIQUE INDEX IF NOT EXISTS uq_signup_regs_active_phone
    ON signup_registrations(tenant_id, activity_id, phone)
    WHERE status <> 'cancelled';
