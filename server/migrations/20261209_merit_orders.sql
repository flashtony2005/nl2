-- 0042_merit_orders: 弘法利生 / 点灯祈福 功德项目与订单表（SQLite / Turso）
-- 所有金额字段均以整数「分」(fen) 落库，杜绝浮点误差；out_trade_no 唯一索引保证回调幂等。

CREATE TABLE IF NOT EXISTS merit_projects (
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
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_merit_projects_tenant_sort
    ON merit_projects(tenant_id, enabled, sort_order);

CREATE TABLE IF NOT EXISTS merit_orders (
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
    updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_merit_orders_trade_no
    ON merit_orders(tenant_id, out_trade_no);

CREATE INDEX IF NOT EXISTS idx_merit_orders_status_created
    ON merit_orders(tenant_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_merit_orders_project
    ON merit_orders(tenant_id, project_code, created_at DESC);
