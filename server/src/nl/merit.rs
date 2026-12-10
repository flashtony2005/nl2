//! 弘法利生 / 点灯祈福模块（SQLite / Turso 单主实现）。
//!
//! 核心原则：
//!   1. 金额一律由服务端按「分」(i64) 权威计算，绝不信任客户端传来的总金额；
//!   2. 订单号 `out_trade_no` 唯一索引 + 幂等状态机（`NOTPAY -> PAID -> REFUND`）；
//!   3. 公开读接口严格脱敏手机号；后台读/写分别走 `viewer_ok` / `admin_ok` 鉴权。

use std::collections::HashMap;

use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::Response,
    Json,
};
use rand_core::{OsRng, RngCore};
use sea_orm::Value as SqlValue;
use serde_json::{json, Value};

use super::{admin_ok, err, ok, viewer_ok};
use crate::cmsdb::{CmsDb, Row};
use crate::db::now_iso;
use crate::nl::store::{row_i64, row_str};
use crate::state::AppState;

const TENANT: &str = "t_demo";

#[derive(Debug, Clone)]
pub struct MeritOption {
    pub code: String,
    pub label: String,
    pub pricing_kind: String,
    pub unit_price_fen: i64,
    pub unit_label: String,
    pub min_count: i64,
    pub max_count: i64,
}

#[derive(Debug, Clone)]
pub struct MeritProject {
    pub code: String,
    pub title: String,
    pub subtitle: String,
    pub description: String,
    pub enabled: bool,
    pub sort_order: i64,
    pub min_fen: i64,
    pub max_fen: i64,
    pub options_json: String,
    pub updated_at: String,
}

fn sv(s: impl Into<String>) -> SqlValue {
    SqlValue::String(Some(s.into()))
}

fn iv(n: i64) -> SqlValue {
    SqlValue::BigInt(Some(n))
}

pub fn format_yuan_from_fen(fen: i64) -> String {
    if fen % 100 == 0 {
        format!("{}", fen / 100)
    } else {
        format!("{:.2}", (fen as f64) / 100.0)
    }
}

pub fn mask_phone(phone: &str) -> String {
    let clean = phone.trim();
    let chars: Vec<char> = clean.chars().collect();
    if chars.len() < 7 {
        return if clean.is_empty() {
            String::new()
        } else {
            "***".to_string()
        };
    }
    let head: String = chars.iter().take(3).collect();
    let tail: String = chars.iter().skip(chars.len() - 4).collect();
    format!("{head}****{tail}")
}

pub fn generate_out_trade_no() -> String {
    let stamp = chrono::Utc::now().format("%Y%m%d%H%M%S");
    let mut buf = [0u8; 4];
    OsRng.fill_bytes(&mut buf);
    format!(
        "NL{stamp}{:02X}{:02X}{:02X}{:02X}",
        buf[0], buf[1], buf[2], buf[3]
    )
}

pub fn parse_options(raw_json: &str) -> Vec<MeritOption> {
    let arr = serde_json::from_str::<Value>(raw_json)
        .ok()
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    arr.into_iter()
        .filter_map(|v| {
            let code = v.get("code")?.as_str()?.to_string();
            let label = v.get("label")?.as_str()?.to_string();
            let pricing_kind = v
                .get("pricingKind")
                .and_then(Value::as_str)
                .unwrap_or("fixed_amount")
                .to_string();
            let unit_price_fen = v
                .get("unitPriceFen")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let unit_label = v
                .get("unitLabel")
                .and_then(Value::as_str)
                .unwrap_or("份")
                .to_string();
            let min_count = v.get("minCount").and_then(Value::as_i64).unwrap_or(1);
            let max_count = v.get("maxCount").and_then(Value::as_i64).unwrap_or(3650);
            Some(MeritOption {
                code,
                label,
                pricing_kind,
                unit_price_fen,
                unit_label,
                min_count,
                max_count,
            })
        })
        .collect()
}

/// 权威服务端算价（整数「分」），忽略客户端任何总价传参。
pub fn calc_merit_amount_fen(
    proj: &MeritProject,
    option_code: Option<&str>,
    count: Option<i64>,
    custom_amount_fen: Option<i64>,
) -> Result<(MeritOption, i64, i64), String> {
    if !proj.enabled {
        return Err("该功德项目暂未开放".to_string());
    }
    let options = parse_options(&proj.options_json);
    if options.is_empty() {
        return Err("该项目尚未配置供养档位".to_string());
    }
    let opt = match option_code.filter(|s| !s.trim().is_empty()) {
        Some(c) => options
            .into_iter()
            .find(|o| o.code == c)
            .ok_or_else(|| "所选供养档位不存在".to_string())?,
        None => options.into_iter().next().unwrap(),
    };

    match opt.pricing_kind.as_str() {
        "fixed_amount" => {
            if opt.unit_price_fen < proj.min_fen || opt.unit_price_fen > proj.max_fen {
                return Err("该项目金额配置异常".to_string());
            }
            Ok((opt.clone(), 1, opt.unit_price_fen))
        }
        "cyclical_amount" | "number_amount" => {
            let n = count.unwrap_or(0);
            if n < opt.min_count || n > opt.max_count {
                return Err(format!(
                    "请输入 {} 至 {} 之间的整数{}数",
                    opt.min_count, opt.max_count, opt.unit_label
                ));
            }
            let total = opt
                .unit_price_fen
                .checked_mul(n)
                .ok_or_else(|| "功德金额超出允许范围".to_string())?;
            if total < proj.min_fen || total > proj.max_fen {
                return Err(format!(
                    "单笔功德金额需在 ¥{} 至 ¥{} 之间",
                    format_yuan_from_fen(proj.min_fen),
                    format_yuan_from_fen(proj.max_fen)
                ));
            }
            Ok((opt, n, total))
        }
        "custom_amount" => {
            let fen = custom_amount_fen.unwrap_or(0);
            if fen < proj.min_fen || fen > proj.max_fen {
                return Err(format!(
                    "随喜金额需在 ¥{} 至 ¥{} 之间",
                    format_yuan_from_fen(proj.min_fen),
                    format_yuan_from_fen(proj.max_fen)
                ));
            }
            Ok((opt, 1, fen))
        }
        _ => Err("不支持的计价模式".to_string()),
    }
}

fn project_from_row(r: &Row) -> MeritProject {
    MeritProject {
        code: row_str(r, "code"),
        title: row_str(r, "title"),
        subtitle: row_str(r, "subtitle"),
        description: row_str(r, "description"),
        enabled: row_i64(r, "enabled") != 0,
        sort_order: row_i64(r, "sort_order"),
        min_fen: row_i64(r, "min_fen"),
        max_fen: row_i64(r, "max_fen"),
        options_json: row_str(r, "options_json"),
        updated_at: row_str(r, "updated_at"),
    }
}

fn project_to_json(p: &MeritProject) -> Value {
    let options: Value = serde_json::from_str(&p.options_json).unwrap_or_else(|_| json!([]));
    json!({
        "code": p.code,
        "title": p.title,
        "subtitle": p.subtitle,
        "description": p.description,
        "enabled": p.enabled,
        "sortOrder": p.sort_order,
        "minFen": p.min_fen,
        "maxFen": p.max_fen,
        "options": options,
        "updatedAt": p.updated_at,
    })
}

fn order_to_json(r: &Row, public_only: bool) -> Value {
    let amount_fen = row_i64(r, "amount_fen");
    let anonymous = row_i64(r, "anonymous") != 0;
    let raw_donor = row_str(r, "donor_name");
    let raw_phone = row_str(r, "phone");
    let mut obj = json!({
        "outTradeNo": row_str(r, "out_trade_no"),
        "projectCode": row_str(r, "project_code"),
        "projectTitle": row_str(r, "project_title"),
        "optionCode": row_str(r, "option_code"),
        "optionLabel": row_str(r, "option_label"),
        "unitLabel": row_str(r, "unit_label"),
        "count": row_i64(r, "count"),
        "amountFen": amount_fen,
        "amountYuan": format_yuan_from_fen(amount_fen),
        "donorName": if anonymous { "十方善信".to_string() } else { raw_donor },
        "wish": row_str(r, "wish"),
        "phoneMasked": mask_phone(&raw_phone),
        "status": row_str(r, "status"),
        "payChannel": row_str(r, "pay_channel"),
        "source": row_str(r, "source"),
        "transactionId": row_str(r, "transaction_id"),
        "paidAt": row_str(r, "paid_at"),
        "createdAt": row_str(r, "created_at"),
    });
    if !public_only {
        if let Some(m) = obj.as_object_mut() {
            m.insert("id".into(), json!(row_str(r, "id")));
            m.insert("phone".into(), json!(raw_phone));
            m.insert("anonymous".into(), json!(anonymous));
            m.insert("refundNo".into(), json!(row_str(r, "refund_no")));
            m.insert("refundReason".into(), json!(row_str(r, "refund_reason")));
            m.insert("refundedAt".into(), json!(row_str(r, "refunded_at")));
            m.insert("updatedAt".into(), json!(row_str(r, "updated_at")));
        }
    }
    obj
}

/// 幂等种子：首次访问时自动写入 6 大功德项目（与前台「弘法利生」牌匾 1:1 对应）。
pub async fn ensure_seeded(db: &CmsDb) {
    let count = db
        .query_one(
            "SELECT COUNT(*) AS n FROM merit_projects WHERE tenant_id = ?",
            vec![sv(TENANT)],
        )
        .await
        .ok()
        .flatten()
        .map(|r| row_i64(&r, "n"))
        .unwrap_or(0);
    if count > 0 {
        return;
    }
    let now = now_iso();
    let seeds: Vec<(&str, &str, &str, &str, i64, Value)> = vec![
        (
            "jiansi",
            "建寺安僧",
            "修造道场 · 广种福田",
            "建寺安僧乃佛门第一大福田。一砖一瓦皆成庄严道场，一念随喜同结清净法缘。",
            1,
            json!([
                {"code":"brick_50","label":"添砖加瓦 50元","pricingKind":"fixed_amount","unitPriceFen":5000,"unitLabel":"份"},
                {"code":"pillar_200","label":"护持殿堂 200元","pricingKind":"fixed_amount","unitPriceFen":20000,"unitLabel":"份"},
                {"code":"custom","label":"随喜建寺","pricingKind":"custom_amount","unitPriceFen":0,"unitLabel":"元","amountPresetsFen":[10000,30000,100000]}
            ]),
        ),
        (
            "diandeng",
            "点灯祈福",
            "燃灯供佛 · 智慧光明",
            "灯是智慧、光明的表征，燃灯供佛是佛门中重要的供养之一。透过供灯的方式，能点燃内心智慧明灯，祈愿阖家平安吉祥。",
            2,
            json!([
                {"code":"day","label":"天 30/天","pricingKind":"cyclical_amount","unitPriceFen":3000,"unitLabel":"天","presets":[1,3,7,30,365],"minCount":1,"maxCount":3650},
                {"code":"week_pack","label":"七日吉祥灯 210元","pricingKind":"fixed_amount","unitPriceFen":21000,"unitLabel":"七日"},
                {"code":"month_pack","label":"一月长明灯 880元","pricingKind":"fixed_amount","unitPriceFen":88000,"unitLabel":"月"},
                {"code":"year_pack","label":"全年光明灯 3600元","pricingKind":"fixed_amount","unitPriceFen":360000,"unitLabel":"年"}
            ]),
        ),
        (
            "gongzhai",
            "供斋香油",
            "供佛及僧 · 资粮圆满",
            "发心设斋供养十方常住三宝及护法香油，令大众色身康泰、道业精进。",
            3,
            json!([
                {"code":"suixi_zhai","label":"随喜供斋 50/份","pricingKind":"number_amount","unitPriceFen":5000,"unitLabel":"份","presets":[1,2,5,10],"minCount":1,"maxCount":500},
                {"code":"incense_oil","label":"殿堂香油 100/份","pricingKind":"number_amount","unitPriceFen":10000,"unitLabel":"份","presets":[1,2,3,6],"minCount":1,"maxCount":500}
            ]),
        ),
        (
            "gongdexiang",
            "功德箱随喜",
            "日行一善 · 随缘布施",
            "功德无分大小，贵在一念清净虔诚。随喜善款统筹用于寺院日常维护与法务开展。",
            4,
            json!([
                {"code":"custom","label":"随喜金额","pricingKind":"custom_amount","unitPriceFen":0,"unitLabel":"元","amountPresetsFen":[1000,2000,5000,10000,20000]}
            ]),
        ),
        (
            "huaguo",
            "佛前花果",
            "香花净果 · 庄严佛刹",
            "佛前供花，相好庄严；佛前供果，早证菩提。愿以清净鲜花时果献供十方诸佛。",
            5,
            json!([
                {"code":"flower","label":"清净鲜花 60/份","pricingKind":"number_amount","unitPriceFen":6000,"unitLabel":"份","presets":[1,2,3,5],"minCount":1,"maxCount":200},
                {"code":"combo","label":"花果圆满供 120/份","pricingKind":"number_amount","unitPriceFen":12000,"unitLabel":"份","presets":[1,2,3],"minCount":1,"maxCount":200}
            ]),
        ),
        (
            "fangsheng",
            "放生印经",
            "戒杀护生 · 法宝流通",
            "诸供养中，法供养最；诸善业中，护生为首。随喜印经流通与科学慈悲护生。",
            6,
            json!([
                {"code":"sutra","label":"助印经书 50/部","pricingKind":"number_amount","unitPriceFen":5000,"unitLabel":"部","presets":[1,2,5,10],"minCount":1,"maxCount":500},
                {"code":"custom","label":"随喜助印护生","pricingKind":"custom_amount","unitPriceFen":0,"unitLabel":"元","amountPresetsFen":[5000,10000,30000]}
            ]),
        ),
    ];
    for (code, title, subtitle, desc, sort, opts) in seeds {
        let _ = db
            .execute(
                "INSERT OR IGNORE INTO merit_projects \
                 (code, tenant_id, title, subtitle, description, enabled, sort_order, min_fen, max_fen, options_json, updated_at) \
                 VALUES (?, ?, ?, ?, ?, 1, ?, 100, 5000000, ?, ?)",
                vec![
                    sv(code),
                    sv(TENANT),
                    sv(title),
                    sv(subtitle),
                    sv(desc),
                    iv(sort),
                    sv(opts.to_string()),
                    sv(&now),
                ],
            )
            .await;
    }
}

fn current_pay_mode() -> String {
    match std::env::var("MERIT_PAY_MODE").ok().as_deref() {
        Some("wechat_jsapi") => "wechat_jsapi".to_string(),
        Some("icbc_ecsp") => "icbc_ecsp".to_string(),
        _ => "test".to_string(),
    }
}

// ── 公开接口（挂于 main::build_router /api/public/merit/*）────────────────────

pub async fn public_config(State(st): State<AppState>) -> Response {
    ensure_seeded(&st.db).await;
    let projects = match st
        .db
        .query_all(
            "SELECT * FROM merit_projects WHERE tenant_id = ? AND enabled = 1 ORDER BY sort_order ASC",
            vec![sv(TENANT)],
        )
        .await
    {
        Ok(rows) => rows
            .iter()
            .map(|r| project_to_json(&project_from_row(r)))
            .collect::<Vec<_>>(),
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    let recent = st
        .db
        .query_all(
            "SELECT * FROM merit_orders WHERE tenant_id = ? AND status = 'PAID' ORDER BY paid_at DESC LIMIT 12",
            vec![sv(TENANT)],
        )
        .await
        .unwrap_or_default()
        .iter()
        .map(|r| order_to_json(r, true))
        .collect::<Vec<_>>();

    ok(json!({
        "settings": {
            "templeName": "南岭禅寺",
            "mode": current_pay_mode(),
            "kioskIdleSeconds": 90,
            "kioskAutoResetAfterPaidSeconds": 25,
            "tipsWhenSucc": "功德无量，佛光普照，愿您及阖家福慧双增、六时吉祥。",
        },
        "projects": projects,
        "recentPaid": recent,
    }))
}

pub async fn public_create_order(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    ensure_seeded(&st.db).await;
    let project_code = body
        .get("projectCode")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if project_code.is_empty() {
        return err(StatusCode::BAD_REQUEST, "请选择功德项目");
    }
    let proj_row = match st
        .db
        .query_one(
            "SELECT * FROM merit_projects WHERE tenant_id = ? AND code = ? LIMIT 1",
            vec![sv(TENANT), sv(project_code)],
        )
        .await
    {
        Ok(Some(r)) => project_from_row(&r),
        Ok(None) => return err(StatusCode::NOT_FOUND, "功德项目不存在"),
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };

    let option_code = body.get("optionCode").and_then(Value::as_str);
    let count = body.get("count").and_then(Value::as_i64);
    let custom_fen = body.get("customAmountFen").and_then(Value::as_i64);

    let (opt, final_count, amount_fen) =
        match calc_merit_amount_fen(&proj_row, option_code, count, custom_fen) {
            Ok(v) => v,
            Err(msg) => return err(StatusCode::BAD_REQUEST, &msg),
        };

    let anonymous = body
        .get("anonymous")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let raw_donor = body
        .get("donorName")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let donor_name = if anonymous || raw_donor.is_empty() {
        "十方善信".to_string()
    } else {
        raw_donor.chars().take(40).collect()
    };
    let wish: String = body
        .get("wish")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .chars()
        .take(200)
        .collect();
    let phone: String = body
        .get("phone")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .chars()
        .take(20)
        .collect();
    let source = match body.get("source").and_then(Value::as_str) {
        Some("kiosk") => "kiosk",
        Some("h5") => "h5",
        _ => "online_test",
    };

    let id = uuid::Uuid::new_v4().to_string();
    let out_trade_no = generate_out_trade_no();
    let now = now_iso();
    let mode = current_pay_mode();
    let pay_channel = if mode == "test" { "test_qr" } else { &mode };

    if let Err(e) = st
        .db
        .execute(
            "INSERT INTO merit_orders \
             (id, tenant_id, out_trade_no, project_code, project_title, option_code, option_label, \
              pricing_kind, unit_price_fen, unit_label, count, amount_fen, donor_name, wish, phone, \
              anonymous, status, pay_channel, source, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NOTPAY', ?, ?, ?, ?)",
            vec![
                sv(&id),
                sv(TENANT),
                sv(&out_trade_no),
                sv(&proj_row.code),
                sv(&proj_row.title),
                sv(&opt.code),
                sv(&opt.label),
                sv(&opt.pricing_kind),
                iv(opt.unit_price_fen),
                sv(&opt.unit_label),
                iv(final_count),
                iv(amount_fen),
                sv(&donor_name),
                sv(&wish),
                sv(&phone),
                iv(if anonymous { 1 } else { 0 }),
                sv(pay_channel),
                sv(source),
                sv(&now),
                sv(&now),
            ],
        )
        .await
    {
        return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string());
    }

    let pay_path = format!("/merit/pay/{out_trade_no}");
    ok(json!({
        "order": {
            "outTradeNo": out_trade_no,
            "projectCode": proj_row.code,
            "projectTitle": proj_row.title,
            "optionCode": opt.code,
            "optionLabel": opt.label,
            "unitLabel": opt.unit_label,
            "count": final_count,
            "amountFen": amount_fen,
            "amountYuan": format_yuan_from_fen(amount_fen),
            "donorName": donor_name,
            "wish": wish,
            "phoneMasked": mask_phone(&phone),
            "status": "NOTPAY",
            "payChannel": pay_channel,
            "source": source,
            "createdAt": now,
        },
        "payPath": pay_path,
        "mode": mode,
    }))
}

pub async fn public_get_order(
    State(st): State<AppState>,
    Path(order_no): Path<String>,
) -> Response {
    match st
        .db
        .query_one(
            "SELECT * FROM merit_orders WHERE tenant_id = ? AND out_trade_no = ? LIMIT 1",
            vec![sv(TENANT), sv(&order_no)],
        )
        .await
    {
        Ok(Some(row)) => ok(json!({
            "order": order_to_json(&row, true),
            "mode": current_pay_mode(),
            "templeName": "南岭禅寺",
            "tipsWhenSucc": "功德无量，佛光普照，愿您及阖家福慧双增、六时吉祥。",
        })),
        Ok(None) => err(StatusCode::NOT_FOUND, "未找到对应功德订单"),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

pub async fn public_test_pay(
    State(st): State<AppState>,
    Path(order_no): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    if current_pay_mode() != "test" {
        return err(StatusCode::FORBIDDEN, "当前非线上测试模式");
    }
    let row = match st
        .db
        .query_one(
            "SELECT * FROM merit_orders WHERE tenant_id = ? AND out_trade_no = ? LIMIT 1",
            vec![sv(TENANT), sv(&order_no)],
        )
        .await
    {
        Ok(Some(r)) => r,
        Ok(None) => return err(StatusCode::NOT_FOUND, "未找到对应功德订单"),
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };

    let status = row_str(&row, "status");
    if status == "PAID" {
        return ok(json!({ "order": order_to_json(&row, true), "idempotent": true }));
    }
    if status != "NOTPAY" {
        return err(StatusCode::BAD_REQUEST, "当前订单状态不可入账");
    }

    let channel = match body.get("channel").and_then(Value::as_str) {
        Some("icbc_test") => "icbc_test",
        Some("mobile_scan") => "mobile_scan",
        _ => "wechat_test",
    };
    let tx_id = format!("420000{}", chrono::Utc::now().timestamp_millis());
    let now = now_iso();

    if let Err(e) = st
        .db
        .execute(
            "UPDATE merit_orders SET status = 'PAID', pay_channel = ?, transaction_id = ?, paid_at = ?, updated_at = ? \
             WHERE tenant_id = ? AND out_trade_no = ? AND status = 'NOTPAY'",
            vec![
                sv(channel),
                sv(&tx_id),
                sv(&now),
                sv(&now),
                sv(TENANT),
                sv(&order_no),
            ],
        )
        .await
    {
        return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string());
    }

    match st
        .db
        .query_one(
            "SELECT * FROM merit_orders WHERE tenant_id = ? AND out_trade_no = ? LIMIT 1",
            vec![sv(TENANT), sv(&order_no)],
        )
        .await
    {
        Ok(Some(updated)) => ok(json!({ "order": order_to_json(&updated, true), "idempotent": false })),
        _ => err(StatusCode::INTERNAL_SERVER_ERROR, "回读订单失败"),
    }
}

// ── 后台管理接口（挂于 nl::router /zb/api/v2/merit/*）────────────────────────

pub async fn admin_projects(State(db): State<CmsDb>, headers: HeaderMap) -> Response {
    if !viewer_ok(&headers) {
        return err(StatusCode::UNAUTHORIZED, "需要登录后台查看功德配置");
    }
    ensure_seeded(&db).await;
    match db
        .query_all(
            "SELECT * FROM merit_projects WHERE tenant_id = ? ORDER BY sort_order ASC",
            vec![sv(TENANT)],
        )
        .await
    {
        Ok(rows) => ok(Value::Array(
            rows.iter()
                .map(|r| project_to_json(&project_from_row(r)))
                .collect(),
        )),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

pub async fn admin_update_project(
    State(db): State<CmsDb>,
    Path(code): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if !admin_ok(&headers) {
        return err(StatusCode::FORBIDDEN, "修改功德项目需要管理员权限");
    }
    ensure_seeded(&db).await;
    let existing = match db
        .query_one(
            "SELECT * FROM merit_projects WHERE tenant_id = ? AND code = ? LIMIT 1",
            vec![sv(TENANT), sv(&code)],
        )
        .await
    {
        Ok(Some(r)) => project_from_row(&r),
        Ok(None) => return err(StatusCode::NOT_FOUND, "功德项目不存在"),
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };

    let title = body
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&existing.title)
        .to_string();
    let subtitle = body
        .get("subtitle")
        .and_then(Value::as_str)
        .unwrap_or(&existing.subtitle)
        .to_string();
    let description = body
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or(&existing.description)
        .to_string();
    let enabled = body
        .get("enabled")
        .and_then(Value::as_bool)
        .unwrap_or(existing.enabled);
    let sort_order = body
        .get("sortOrder")
        .and_then(Value::as_i64)
        .unwrap_or(existing.sort_order);
    let options_json = body
        .get("options")
        .filter(|v| v.is_array())
        .map(|v| v.to_string())
        .unwrap_or(existing.options_json);
    let now = now_iso();

    if let Err(e) = db
        .execute(
            "UPDATE merit_projects SET title = ?, subtitle = ?, description = ?, enabled = ?, sort_order = ?, options_json = ?, updated_at = ? \
             WHERE tenant_id = ? AND code = ?",
            vec![
                sv(&title),
                sv(&subtitle),
                sv(&description),
                iv(if enabled { 1 } else { 0 }),
                iv(sort_order),
                sv(&options_json),
                sv(&now),
                sv(TENANT),
                sv(&code),
            ],
        )
        .await
    {
        return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string());
    }

    ok(json!({ "updated": 1, "code": code }))
}

pub async fn admin_orders(
    State(db): State<CmsDb>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if !viewer_ok(&headers) {
        return err(StatusCode::UNAUTHORIZED, "需要登录后台查看功德订单");
    }
    let status = q.get("status").map(String::as_str).unwrap_or("ALL");
    let project = q.get("projectCode").map(String::as_str).unwrap_or("ALL");
    let mut sql = String::from("SELECT * FROM merit_orders WHERE tenant_id = ?");
    let mut vals = vec![sv(TENANT)];
    if status != "ALL" && !status.is_empty() {
        sql.push_str(" AND status = ?");
        vals.push(sv(status));
    }
    if project != "ALL" && !project.is_empty() {
        sql.push_str(" AND project_code = ?");
        vals.push(sv(project));
    }
    sql.push_str(" ORDER BY created_at DESC LIMIT 200");

    match db.query_all(&sql, vals).await {
        Ok(rows) => {
            let items: Vec<Value> = rows.iter().map(|r| order_to_json(r, false)).collect();
            ok(json!({ "items": items }))
        }
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

pub async fn admin_refund_order(
    State(db): State<CmsDb>,
    Path(order_no): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if !admin_ok(&headers) {
        return err(StatusCode::FORBIDDEN, "退款操作需要管理员权限");
    }
    let reason = body
        .get("reason")
        .and_then(Value::as_str)
        .unwrap_or("客堂核实退款")
        .trim()
        .chars()
        .take(120)
        .collect::<String>();
    let refund_no = format!("RF{}", chrono::Utc::now().timestamp_millis());
    let now = now_iso();

    match db
        .execute(
            "UPDATE merit_orders SET status = 'REFUND', refund_no = ?, refund_reason = ?, refunded_at = ?, updated_at = ? \
             WHERE tenant_id = ? AND out_trade_no = ? AND status = 'PAID'",
            vec![
                sv(&refund_no),
                sv(&reason),
                sv(&now),
                sv(&now),
                sv(TENANT),
                sv(&order_no),
            ],
        )
        .await
    {
        Ok(_) => ok(json!({ "outTradeNo": order_no, "refundNo": refund_no, "status": "REFUND" })),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_lamp_project() -> MeritProject {
        MeritProject {
            code: "diandeng".into(),
            title: "点灯祈福".into(),
            subtitle: "".into(),
            description: "".into(),
            enabled: true,
            sort_order: 2,
            min_fen: 100,
            max_fen: 5_000_000,
            options_json: json!([
                {"code":"day","label":"天 30/天","pricingKind":"cyclical_amount","unitPriceFen":3000,"unitLabel":"天","minCount":1,"maxCount":3650},
                {"code":"week_pack","label":"七日吉祥灯 210元","pricingKind":"fixed_amount","unitPriceFen":21000,"unitLabel":"七日"}
            ])
            .to_string(),
            updated_at: "2026-12-09T00:00:00Z".into(),
        }
    }

    #[test]
    fn calculates_exact_integer_fen_for_lamp_days() {
        let proj = sample_lamp_project();
        let (_, count, fen) = calc_merit_amount_fen(&proj, Some("day"), Some(7), None).unwrap();
        assert_eq!(count, 7);
        assert_eq!(fen, 21000);
        assert_eq!(format_yuan_from_fen(fen), "210");
    }

    #[test]
    fn rejects_invalid_count_and_masks_phone() {
        let proj = sample_lamp_project();
        assert!(calc_merit_amount_fen(&proj, Some("day"), Some(0), None).is_err());
        assert_eq!(mask_phone("13807341122"), "138****1122");
    }
}
