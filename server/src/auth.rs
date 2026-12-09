//! 认证：JWT 签发/校验 + 登录 + 当前用户。
//! Token 载荷只放身份事实（sub/role/tenant），权限由角色矩阵实时推导 ——
//! 角色授权变更后无需重签 token 即生效。

use argon2::{password_hash::{PasswordHash, PasswordHasher, SaltString}, Argon2, PasswordVerifier};
use rand_core::OsRng;
use axum::{
    extract::{FromRef, FromRequestParts, Path, State},
    Json,
};
use jsonwebtoken::{decode, encode, Algorithm, DecodingKey, EncodingKey, Header, Validation};
use serde::Deserialize;
use serde_json::json;
use std::sync::OnceLock;
use crate::{
    error::{ok, ApiError, ApiResult},
    perm,
    state::AppState,
};

/// 凭据种类。JWT = 人工登录；Key = 后台签发的 API Key。
/// 带 Default(jwt)：存量 JWT 无此字段仍能解析。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AuthKind {
    #[default]
    Jwt,
    Key,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct Claims {
    pub sub: String,      // user id
    pub username: String,
    pub role: String,     // owner | editor | viewer
    pub tenant: String,   // tenant_id
    /// 令牌版本号：与 users.token_version 比对，用于「改密/踢下线」后作废旧 token。
    /// 带 serde(default) 保证存量 token（无此字段）仍能解析，不会把已登录用户全踢掉。
    #[serde(default)]
    pub tv: i64,
    pub exp: u64,
    /// API Key 专用：scope 名列表与 key 短码。JWT 恒为默认值。
    /// 这三个字段都用 serde(default)，保证旧 token 解析路径不变。
    #[serde(default)]
    pub scopes: Vec<String>,
    #[serde(default)]
    pub key_id: Option<String>,
    #[serde(default)]
    pub auth_kind: AuthKind,
}

const JWT_DAYS: u64 = 7;

/// C 端用户（小程序微信登录）的角色名。
///
/// 故意**不**注册进 `perm::Role`：`Role::from_str("member")` 返回 None，
/// 于是任何走 `ensure()` 的管理端权限断言都会直接判「未知角色」而拒绝。
/// 这样一条 member token 即使被塞进管理接口也不可能拿到后台权限。
pub const MEMBER_ROLE: &str = "member";

/// 历史默认值。仅保留用于「显式配置了这个常量」时拒绝启动，
/// 不再作为任何环境下的实际签名密钥。
const LEGACY_SECRET: &str = "dev-secret-change-me";
const MIN_SECRET_LEN: usize = 32;
static EPHEMERAL_SECRET: OnceLock<String> = OnceLock::new();

/// 签名密钥的唯一来源。
///
/// 安全修复（2026-11-07）：此前未配置 `JWT_SECRET` 时回退到源码里的常量
/// `dev-secret-change-me`，而源码是公开的 —— 任何人都能用它签发
/// `{"sub":"u_owner","role":"owner"}` 的 token 直接接管后台（已实测复现）。
/// 现在改为进程级随机密钥：不落盘、每次启动轮换、无法从源码推导。
/// 代价仅是开发态重启后需要重新登录，换来的是「没有可预测的密钥」。
fn secret() -> String {
    match std::env::var("JWT_SECRET") {
        Ok(s) if !s.trim().is_empty() => s,
        _ => EPHEMERAL_SECRET
            .get_or_init(|| {
                let s = SaltString::generate(&mut OsRng).as_str().to_string();
                eprintln!(
                    "[auth] 未设置 JWT_SECRET：已启用进程级随机密钥（重启后所有会话需重新登录）。\
                     生产部署请显式设置 JWT_SECRET（>= {MIN_SECRET_LEN} 字节随机串）。"
                );
                s
            })
            .clone(),
    }
}

/// 启动期安全断言：生产环境必须有足够强度的显式密钥。
/// 开发态无需配置（用进程级随机密钥），但**绝不**回退到可预测的常量。
pub fn assert_jwt_secret() {
    if std::env::var("CMS_ENV").as_deref() != Ok("production") {
        return;
    }
    let raw = std::env::var("JWT_SECRET").unwrap_or_default();
    if raw.trim().is_empty() {
        panic!("拒绝启动：CMS_ENV=production 必须设置 JWT_SECRET 环境变量");
    }
    if raw == LEGACY_SECRET {
        panic!("拒绝启动：JWT_SECRET 仍是历史默认常量，必须更换为随机强密钥");
    }
    if raw.len() < MIN_SECRET_LEN {
        panic!(
            "拒绝启动：JWT_SECRET 长度 {}/{} 太短，请使用 >= {MIN_SECRET_LEN} 字节的随机串",
            raw.len(),
            MIN_SECRET_LEN
        );
    }
}

// ── G2 登录限速落库：同用户名连续失败 5 次 → 锁定 15 分钟。
// 原为进程内 Mutex（重启即清、多实例不共享），现持久化到 login_locks 表；
// UPSERT 原子完成「计数+1 或触发锁定」，无读改写竞态。──
const MAX_FAILS: i64 = 5;
const LOCK_MINS: i64 = 15;

fn sval_str(s: String) -> sea_orm::Value {
    sea_orm::Value::String(Some(s))
}

async fn login_locked(st: &AppState, username: &str) -> bool {
    let now = crate::db::now_iso();
    // 顺带清理已过期的锁（登录低频，无性能顾虑）
    let _ = st
        .db
        .execute(
            "DELETE FROM login_locks WHERE locked_until <> '' AND locked_until <= ?",
            vec![sval_str(now.clone())],
        )
        .await;
    st.db
        .query_one(
            "SELECT 1 AS hit FROM login_locks WHERE username = ? AND locked_until > ?",
            vec![sval_str(username.to_string()), sval_str(now)],
        )
        .await
        .ok()
        .flatten()
        .is_some()
}

async fn record_fail(st: &AppState, username: &str) {
    let now = crate::db::now_iso();
    let lock_until = (chrono::Utc::now() + chrono::Duration::minutes(LOCK_MINS))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    // DO UPDATE 中引用原行值：fails+1 达阈值 → 计数清零并落锁定截止时间
    let _ = st
        .db
        .execute(
            "INSERT INTO login_locks (username, fails, locked_until, updated_at) \
             VALUES (?, 1, '', ?) \
             ON CONFLICT(username) DO UPDATE SET \
               fails = CASE WHEN login_locks.fails + 1 >= ? THEN 0 ELSE login_locks.fails + 1 END, \
               locked_until = CASE WHEN login_locks.fails + 1 >= ? THEN ? ELSE login_locks.locked_until END, \
               updated_at = ?",
            vec![
                sval_str(username.to_string()),
                sval_str(now.clone()),
                sea_orm::Value::BigInt(Some(MAX_FAILS)),
                sea_orm::Value::BigInt(Some(MAX_FAILS)),
                sval_str(lock_until),
                sval_str(now),
            ],
        )
        .await;
}

async fn clear_fails(st: &AppState, username: &str) {
    let _ = st
        .db
        .execute(
            "DELETE FROM login_locks WHERE username = ?",
            vec![sval_str(username.to_string())],
        )
        .await;
}

pub fn sign(claims: &Claims) -> Result<String, ApiError> {
    encode(
        &Header::default(),
        claims,
        &EncodingKey::from_secret(secret().as_bytes()),
    )
    .map_err(|e| ApiError::bad(format!("签发失败：{e}")))
}

pub fn verify(token: &str) -> Option<Claims> {
    // 显式钉死算法，杜绝 alg=none / HS↔RS 混淆；并要求 exp、sub 必须存在，
    // 避免「没有过期时间的永生 token」被接受。leeway 归零，不做宽限。
    let mut v = Validation::new(Algorithm::HS256);
    v.set_required_spec_claims(&["exp", "sub"]);
    v.leeway = 0;
    v.validate_exp = true;
    decode::<Claims>(
        token,
        &DecodingKey::from_secret(secret().as_bytes()),
        &v,
    )
    .ok()
    .map(|d| d.claims)
}

/// 提取器：请求携带有效 Bearer token 才放行（不含权限判断）。
pub struct Auth(pub Claims);

impl<S> FromRequestParts<S> for Auth
where
    S: Send + Sync + Clone + 'static,
    AppState: axum::extract::FromRef<S>,
{
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut axum::http::request::Parts,
        state: &S,
    ) -> Result<Self, Self::Rejection> {
        let token = parts
            .headers
            .get(axum::http::header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .ok_or_else(|| ApiError::unauthorized("未登录"))?;
        let st = AppState::from_ref(state);

        // API Key 与 JWT 共用 Authorization: Bearer，按固定前缀分流。
        // key 分支内部已完成「查库 + 有效期 + 撤销 + 绑定账号状态」校验。
        if token.starts_with(crate::api_keys::KEY_PREFIX) {
            let claims = crate::api_keys::authenticate(&st, token).await?;
            return Ok(Auth(claims));
        }

        let claims = verify(token).ok_or_else(|| ApiError::unauthorized("登录已过期"))?;

        // C 端用户（小程序微信登录）存在 `wx_users`，不在 `users` 里：
        // 两拨人身份来源、生命周期、权限模型都不同。这里分流，避免 member
        // token 因为「users 查不到」被判成 401；同时仍然做停用与令牌版本校验。
        if claims.role == MEMBER_ROLE {
            match wx_user_by_id(&st, &claims.sub).await? {
                Some(u) => {
                    if u.status != 1 {
                        return Err(ApiError::unauthorized("账号已被停用"));
                    }
                    if u.token_version > claims.tv {
                        return Err(ApiError::unauthorized("登录已失效，请重新登录"));
                    }
                }
                None => return Err(ApiError::unauthorized("账号不存在或已删除")),
            }
            return Ok(Auth(claims));
        }

        // F4 修复：此前 Auth 只验签不查库，导致：
        //   (a) 管理员被停用后，手上 token 在剩余有效期内（最长 7 天）仍是全权限；
        //   (b) 用户改密后，旧设备 token 依然可用。
        // 现按请求回查 users：停用立即失效，token_version 被 bump 后立即失效。
        // 权限仍由 role 实时推导（不入库），保留原有「改角色即时生效」的设计。
        match sqlx_user_by_id(&st, &claims.sub).await? {
            Some(u) => {
                if u.status != 1 {
                    return Err(ApiError::unauthorized("账号已被停用"));
                }
                if u.token_version > claims.tv {
                    return Err(ApiError::unauthorized("登录已失效，请重新登录"));
                }
            }
            None => return Err(ApiError::unauthorized("账号不存在或已删除")),
        }
        Ok(Auth(claims))
    }
}

/// 权限断言（对应 RuoYi @ss.hasPermi 的编程式用法）。
///
/// API Key 走「scope 优先」：合成 Claims 里带着绑定用户的真实 role（可能是 owner），
/// 但**绝不**用 role 推导权限，只认 scopes 展开出的具体权限码。
/// JWT 路径一字不变，仍是 Role::perms() 实时推导。
pub fn ensure(auth: &Auth, perm: &str) -> Result<(), ApiError> {
    if auth.0.auth_kind == AuthKind::Key {
        let grants = crate::api_keys::expand_scopes(&auth.0.scopes);
        return if perm::perm_matches(&grants, perm) {
            Ok(())
        } else {
            Err(ApiError::forbidden(&format!(
                "{perm}（API Key 缺少对应 scope）"
            )))
        };
    }
    // C 端用户（member）不是后台角色的一种，`Role::from_str` 查不到它。
    // 这不是服务端异常，而是明确的「这个人没有后台权限」——回 403，
    // 别让调用方看到「未知角色」以为自己拿着一个坏掉的 token 去反复重试。
    if auth.0.role == MEMBER_ROLE {
        return Err(ApiError::forbidden(perm));
    }
    let role = perm::Role::from_str(&auth.0.role)
        .ok_or_else(|| ApiError::unauthorized("未知角色"))?;
    if perm::perm_matches(&role.perms(), perm) {
        Ok(())
    } else {
        Err(ApiError::forbidden(perm))
    }
}

/// 敏感操作显式拒绝 API Key。
///
/// 合成 Claims 携带真实 `role=owner`，若不拦，一把 `content.read` 的 key
/// 理论上能撞进任何只靠 role/身份判断的旧 handler。key 不能创建 key（防扩散），
/// 也不能改密、踢下线、查审计、管成员。
pub fn require_jwt(auth: &Auth) -> Result<(), ApiError> {
    if auth.0.auth_kind == AuthKind::Key {
        return Err(ApiError::locked("此操作仅限账号登录，API Key 不可使用"));
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct LoginReq {
    pub username: String,
    pub password: String,
}

/// POST /api/auth/login
pub async fn login(
    State(st): State<AppState>,
    Json(req): Json<LoginReq>,
) -> ApiResult {
    // 输入约束：login_locks 以 username 为主键，不限制长度会让匿名请求
    // 用超长/随机用户名无限撑大这张表（ Disk DoS ）。控制字符同理拒绝。
    if req.username.is_empty()
        || req.username.len() > 128
        || req.username.chars().any(|c| c.is_control())
        || req.password.len() > 1024
    {
        return Err(ApiError::bad("用户名或密码格式不合法"));
    }
    // A4：锁定中的账号即使密码正确也拒绝
    if login_locked(&st, &req.username).await {
        return Err(ApiError::rate_limited("尝试次数过多，请 15 分钟后再试"));
    }
    let row = sqlx_user_by_username(&st, &req.username).await?;
    let Some(user) = row else {
        record_fail(&st, &req.username).await;
        return Err(ApiError::unauthorized("用户名或密码错误"));
    };
    if user.status != 1 {
        return Err(ApiError::unauthorized("账号已被停用"));
    }
    let hash = PasswordHash::new(&user.password_hash)
        .map_err(|_| ApiError::bad("密码哈希损坏"))?;
    let valid = Argon2::default()
        .verify_password(req.password.as_bytes(), &hash)
        .is_ok();
    if !valid {
        record_fail(&st, &req.username).await;
        return Err(ApiError::unauthorized("用户名或密码错误"));
    }
    clear_fails(&st, &req.username).await;
    let now = now_secs();
    let claims = Claims {
        sub: user.id.clone(),
        username: user.username.clone(),
        role: user.role.clone(),
        tenant: user.tenant_id.clone(),
        tv: user.token_version,
        exp: now + JWT_DAYS * 86400,
        scopes: Vec::new(),
        key_id: None,
        auth_kind: AuthKind::Jwt,
    };
    let token = sign(&claims)?;
    ok(json!({
        "token": token,
        "user": {
            "id": user.id_num(),
            "username": user.username,
            "nickname": user.nickname,
            "email": user.email,
            "role": user.role,
            "tenant_id": 1,
            "status": user.status,
            "mustChangePassword": user.must_change_password != 0,
            "created_at": user.created_at,
            "updated_at": user.updated_at,
        },
    }))
}

// ── 微信小程序登录 ──────────────────────────────────────────────────
//
// 2026-11-09：此前小程序在客户端直接请求 `api.weixin.qq.com/sns/jscode2session`
// 并把 **AppSecret 硬编码在 pages/my/my.js 里**。小程序的代码包可被下载、反编译，
// 密钥等于公开 —— 拿到它就能以该小程序身份调用微信接口（换取任意用户 openid、
// 发订阅消息等），属于必须立刻修的凭据泄漏。
//
// 现在密钥只存在于服务端环境变量，客户端只提交一次性的 `wx.login` code。
// code 5 分钟有效且只能用一次，即使被截获也无法重放。

const WX_APPID_ENV: &str = "WX_APPID";
const WX_SECRET_ENV: &str = "WX_SECRET";
const WX_JSCODE2SESSION: &str = "https://api.weixin.qq.com/sns/jscode2session";

#[derive(Deserialize)]
pub struct WxLoginReq {
    /// `wx.login()` 拿到的一次性凭证
    pub code: String,
    /// 可选：前端授权后回传，仅用于首次建档（后续以库里为准，不覆盖空值）
    #[serde(default)]
    pub nickname: Option<String>,
    #[serde(default)]
    pub avatar: Option<String>,
}

/// 微信 `jscode2session` 的响应。成功时 errcode 缺省为 0。
#[derive(Debug, Deserialize)]
struct JsCodeSession {
    #[serde(default)]
    openid: Option<String>,
    #[serde(default)]
    unionid: Option<String>,
    #[serde(default)]
    errcode: i64,
    #[serde(default)]
    errmsg: String,
}

pub struct WxUserRow {
    pub id: String,
    pub nickname: String,
    pub avatar: String,
    pub status: i64,
    pub token_version: i64,
    pub created_at: String,
}

impl WxUserRow {
    /// 对外 DTO。**不含 openid / unionid / session_key** —— 身份用 id（随机不可反推）。
    fn to_json(&self) -> serde_json::Value {
        json!({
            "id": self.id,
            "nickname": self.nickname,
            "avatar": self.avatar,
            "status": self.status,
            "createdAt": self.created_at,
        })
    }
}

fn wx_row(r: &crate::cmsdb::Row) -> Result<WxUserRow, ApiError> {
    Ok(WxUserRow {
        id: r.try_get("", "id").map_err(internal)?,
        nickname: r.try_get("", "nickname").unwrap_or_default(),
        avatar: r.try_get("", "avatar").unwrap_or_default(),
        status: r.try_get::<i64>("", "status").unwrap_or(1),
        token_version: r.try_get::<i64>("", "token_version").unwrap_or(1),
        created_at: r.try_get("", "created_at").unwrap_or_default(),
    })
}

async fn wx_user_by_id(st: &AppState, id: &str) -> Result<Option<WxUserRow>, ApiError> {
    let res = st
        .db
        .query_one(
            "SELECT id, nickname, avatar, status, COALESCE(token_version, 1) AS token_version, \
             created_at FROM wx_users WHERE id = ? LIMIT 1",
            vec![sval_str(id.to_string())],
        )
        .await
        .map_err(|e| ApiError::bad(format!("查询用户失败：{e}")))?;
    res.as_ref().map(wx_row).transpose()
}

async fn wx_user_by_openid(st: &AppState, openid: &str) -> Result<Option<WxUserRow>, ApiError> {
    let res = st
        .db
        .query_one(
            "SELECT id, nickname, avatar, status, COALESCE(token_version, 1) AS token_version, \
             created_at FROM wx_users WHERE tenant_id = 't_demo' AND openid = ? LIMIT 1",
            vec![sval_str(openid.to_string())],
        )
        .await
        .map_err(|e| ApiError::bad(format!("查询用户失败：{e}")))?;
    res.as_ref().map(wx_row).transpose()
}

/// 微信错误码 → 给人看的话。
///
/// 微信这些码语义差别很大（凭证错 / 频率超限 / 系统繁忙 / 风控拦截），
/// 一律回「登录失败」会让用户反复重试同一个必然失败的路径。
fn wx_error(errcode: i64, errmsg: &str) -> ApiError {
    match errcode {
        // 40029 无效 code；40163 code 已被使用；40226 高风险用户
        40029 | 40163 => ApiError::unauthorized("登录凭证已失效，请重新进入小程序"),
        45011 => ApiError::rate_limited("登录过于频繁，请稍后再试"),
        40226 => ApiError::locked("当前账号存在风险，暂时无法登录"),
        -1 => ApiError::server("微信服务繁忙，请稍后重试"),
        code => ApiError::server(format!("微信登录失败（{code} {errmsg}）")),
    }
}

/// POST /api/auth/wechat —— 用 `wx.login` 的 code 换本站 JWT
pub async fn wechat_login(State(st): State<AppState>, Json(req): Json<WxLoginReq>) -> ApiResult {
    let code = req.code.trim();
    if code.is_empty() || code.len() > 128 || code.chars().any(|c| c.is_control()) {
        return Err(ApiError::bad("登录凭证格式不合法"));
    }

    let appid = std::env::var(WX_APPID_ENV).unwrap_or_default();
    let secret = std::env::var(WX_SECRET_ENV).unwrap_or_default();
    if appid.trim().is_empty() || secret.trim().is_empty() {
        // 未配置时不假装成功、也不回落到任何内置常量
        return Err(ApiError::unavailable(
            "微信登录未配置：请在服务端设置 WX_APPID / WX_SECRET",
        ));
    }

    let resp = reqwest::Client::new()
        .get(WX_JSCODE2SESSION)
        .query(&[
            ("appid", appid.as_str()),
            ("secret", secret.as_str()),
            ("js_code", code),
            ("grant_type", "authorization_code"),
        ])
        .timeout(std::time::Duration::from_secs(6))
        .send()
        .await
        .map_err(|e| ApiError::server(format!("连接微信服务失败：{e}")))?;

    let status = resp.status();
    let body: JsCodeSession = resp
        .json()
        .await
        .map_err(|e| ApiError::server(format!("解析微信响应失败（HTTP {status}）：{e}")))?;

    if body.errcode != 0 {
        return Err(wx_error(body.errcode, &body.errmsg));
    }
    let openid = body
        .openid
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::server("微信未返回 openid"))?;

    let now = crate::db::now_iso();
    // 昵称/头像会进 JWT 的 username（username 只用于日志可读性），
    // 必须限长去控制字符：超长 token 会被代理/网关拒掉（header 体积），
    // 换行符则能伪造日志行。
    let clean = |s: Option<String>, max: usize| -> String {
        s.unwrap_or_default()
            .chars()
            .filter(|c| !c.is_control())
            .take(max)
            .collect::<String>()
            .trim()
            .to_string()
    };
    let nickname = clean(req.nickname, 64);
    let avatar = clean(req.avatar, 512);

    // 老用户：只刷最近登录时间与「非空则更新」的资料；新用户：随机 id 建档。
    let user = match wx_user_by_openid(&st, &openid).await? {
        Some(u) => {
            st.db
                .execute(
                    "UPDATE wx_users SET last_login_at = ?, updated_at = ?, \
                     nickname = CASE WHEN ? <> '' THEN ? ELSE nickname END, \
                     avatar   = CASE WHEN ? <> '' THEN ? ELSE avatar   END \
                     WHERE id = ?",
                    vec![
                        sval_str(now.clone()),
                        sval_str(now.clone()),
                        sval_str(nickname.clone()),
                        sval_str(nickname.clone()),
                        sval_str(avatar.clone()),
                        sval_str(avatar.clone()),
                        sval_str(u.id.clone()),
                    ],
                )
                .await
                .map_err(|e| ApiError::server(format!("更新用户失败：{e}")))?;
            WxUserRow {
                nickname: if nickname.is_empty() { u.nickname } else { nickname },
                avatar: if avatar.is_empty() { u.avatar } else { avatar },
                ..u
            }
        }
        None => {
            // id 用随机串而不是 openid：openid 会进 JWT 载荷（base64 可读），
            // 而 openid 是用户在本小程序的唯一标识，不该随手发到客户端。
            let id = format!("wxu_{}", SaltString::generate(&mut OsRng).as_str());
            st.db
                .execute(
                    "INSERT INTO wx_users \
                     (id, tenant_id, openid, unionid, nickname, avatar, status, token_version, \
                      last_login_at, created_at, updated_at) \
                     VALUES (?, 't_demo', ?, ?, ?, ?, 1, 1, ?, ?, ?)",
                    vec![
                        sval_str(id.clone()),
                        sval_str(openid.clone()),
                        body.unionid.clone().map(sval_str).unwrap_or(sea_orm::Value::String(None)),
                        sval_str(nickname.clone()),
                        sval_str(avatar.clone()),
                        sval_str(now.clone()),
                        sval_str(now.clone()),
                        sval_str(now.clone()),
                    ],
                )
                .await
                .map_err(|e| ApiError::server(format!("创建用户失败：{e}")))?;
            WxUserRow {
                id,
                nickname,
                avatar,
                status: 1,
                token_version: 1,
                created_at: now,
            }
        }
    };

    if user.status != 1 {
        return Err(ApiError::locked("账号已被停用"));
    }

    let claims = Claims {
        sub: user.id.clone(),
        // users 表里没有这个用户名，仅用于日志/审计可读性
        username: format!("wx:{}", if user.nickname.is_empty() { "匿名用户" } else { &user.nickname }),
        role: MEMBER_ROLE.to_string(),
        tenant: "t_demo".to_string(),
        tv: user.token_version,
        exp: now_secs() + JWT_DAYS * 86400,
        scopes: Vec::new(),
        key_id: None,
        auth_kind: AuthKind::Jwt,
    };
    let token = sign(&claims)?;

    ok(json!({ "token": token, "user": user.to_json() }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
// ── 键名契约：camelCase + snake 别名 ────────────────────────────────
// 全站 JSON 契约是 camelCase（通用网关 / 响应体 / 前端 TS 接口都是）。
// 这些手写 DTO 早期按 snake_case 定义，而调用方一律传 camelCase ；
// serde 对**未知字段静默忽略**，于是形成两类后果：
//   · 必填字段 → Json 提取失败 → 422（调用方直接不可用，看得到）
//   · 可选字段 → 静默变 None（**看不到，但业务已经错了**）
// rename_all 把接受名对齐契约；alias 保留 snake 接受名，让
// 老客户端（浏览器里缓存的旧 JS）与既有测试不必同步改。
pub struct ChangePasswordReq {
    #[serde(alias = "old_password")]
    pub old_password: String,
    #[serde(alias = "new_password")]
    pub new_password: String,
}

/// POST /api/me/password —— 修改自己的密码（任意登录角色）
pub async fn change_password(
    State(st): State<AppState>,
    auth: Auth,
    Json(req): Json<ChangePasswordReq>,
) -> ApiResult {
    require_jwt(&auth)?;
    if req.new_password.len() < 8 {
        return Err(ApiError::bad("新密码至少 8 位"));
    }
    if req.new_password == req.old_password {
        return Err(ApiError::bad("新密码不能与旧密码相同"));
    }
    let row = sqlx_user_by_username(&st, &auth.0.username).await?;
    let Some(user) = row else { return Err(ApiError::not_found("用户不存在")) };
    let hash = PasswordHash::new(&user.password_hash)
        .map_err(|_| ApiError::bad("密码哈希损坏"))?;
    let valid = Argon2::default()
        .verify_password(req.old_password.as_bytes(), &hash)
        .is_ok();
    if !valid {
        return Err(ApiError::bad("旧密码不正确"));
    }
    st.db
        .execute_statement(sea_orm::Statement::from_sql_and_values(
            sea_orm::DatabaseBackend::Sqlite,
            // token_version +1：改密后其它设备/旧 token 立即失效
            "UPDATE users SET password_hash = ?, must_change_password = 0, \
             token_version = COALESCE(token_version, 1) + 1, updated_at = ? WHERE id = ?",
            vec![
                sea_orm::Value::String(Some(hash_password(&req.new_password))),
                sea_orm::Value::String(Some(crate::db::now_iso())),
                sea_orm::Value::String(Some(user.id.clone())),
            ],
        ))
        .await
        .map_err(|e| ApiError::bad(format!("更新失败：{e}")))?;
    // 决策 2：改密即撤销该用户名下全部 API Key（更安全）。
    // 代价是 CI 里的长期 key 会中断，需重新签发；UI 会明示这一点。
    let revoked_keys = crate::api_keys::revoke_all_for_user(&st, &user.id).await;
    ok(json!({ "changed": true, "revokedApiKeys": revoked_keys }))
}

/// GET /api/user/me —— 返回用户 + 实时权限集（前端 setGranted 的数据源）
pub async fn me(State(st): State<AppState>, auth: Auth) -> ApiResult {
    // C 端用户（小程序会员）与后台员工是两套身份，先分流：
    // 否则 `Role::from_str("member")` 返回 None，这里会直接 401，
    // 小程序拿到 token 却查不到自己的资料，等于白登录。
    if auth.0.role == MEMBER_ROLE {
        let Some(u) = wx_user_by_id(&st, &auth.0.sub).await? else {
            return Err(ApiError::unauthorized("账号不存在或已删除"));
        };
        return ok(json!({
            "id": u.id,
            "username": auth.0.username,
            "nickname": u.nickname,
            "avatar": u.avatar,
            "email": "",
            "role": MEMBER_ROLE,
            "tenant_id": 1,
            "status": u.status,
            "mustChangePassword": false,
            "created_at": u.created_at,
            "updated_at": "",
            // C 端没有任何后台权限；给空数组而不是回落到某个角色，
            // 避免前端误判成「有权限但列表为空」。
            "permissions": [],
            "authKind": "jwt",
            "keyId": null,
            "scopes": [],
        }));
    }

    let is_key = auth.0.auth_kind == AuthKind::Key;
    let perms = if is_key {
        // key 的权限必须如实收窄，否则前端会误以为它拿着 Owner 全权限。
        crate::api_keys::expand_scopes(&auth.0.scopes)
    } else {
        perm::Role::from_str(&auth.0.role)
            .ok_or_else(|| ApiError::unauthorized("未知角色"))?
            .perms()
    };
    let row = sqlx_user_by_username(&st, &auth.0.username).await?;
    let (nickname, email, mcp) = row
        .map(|u| (u.nickname, u.email, u.must_change_password != 0))
        .unwrap_or_else(|| (auth.0.username.clone(), String::new(), false));
    ok(json!({
        "id": 0,
        "username": auth.0.username,
        "nickname": nickname,
        "email": email,
        "role": auth.0.role,
        "tenant_id": 1,
        "status": 1,
        "mustChangePassword": mcp,
        "created_at": "",
        "updated_at": "",
        "permissions": perms,
        "authKind": if is_key { "key" } else { "jwt" },
        "keyId": auth.0.key_id,
        "scopes": auth.0.scopes,
    }))
}

#[derive(Deserialize)]
pub struct UpdateProfileReq {
    pub nickname: Option<String>,
    pub email: Option<String>,
}

/// POST /api/me/profile —— 更新当前用户的昵称 / 邮箱（任意登录角色）
pub async fn update_profile(
    State(st): State<AppState>,
    auth: Auth,
    Json(req): Json<UpdateProfileReq>,
) -> ApiResult {
    // 账号资料属于敏感写，key 不应能改绑定账号的昵称/邮箱。
    require_jwt(&auth)?;
    let row = sqlx_user_by_username(&st, &auth.0.username).await?;
    let Some(user) = row else { return Err(ApiError::not_found("用户不存在")) };

    let mut nickname = user.nickname.clone();
    if let Some(ref n) = req.nickname {
        let n = n.trim().to_string();
        if n.is_empty() {
            return Err(ApiError::bad("昵称不能为空"));
        }
        nickname = n;
    }
    let mut email = user.email.clone();
    if let Some(ref e) = req.email {
        let e = e.trim().to_string();
        if !e.is_empty() && !e.contains('@') {
            return Err(ApiError::bad("邮箱格式不正确"));
        }
        email = e;
    }

    st.db
        .execute_statement(sea_orm::Statement::from_sql_and_values(
            sea_orm::DatabaseBackend::Sqlite,
            "UPDATE users SET nickname = ?, email = ?, updated_at = ? WHERE id = ?",
            vec![
                sea_orm::Value::String(Some(nickname.clone())),
                sea_orm::Value::String(Some(email.clone())),
                sea_orm::Value::String(Some(crate::db::now_iso())),
                sea_orm::Value::String(Some(user.id)),
            ],
        ))
        .await
        .map_err(|e| ApiError::bad(format!("更新失败：{e}")))?;

    ok(json!({
        "username": auth.0.username,
        "nickname": nickname,
        "email": email,
    }))
}

// ── 用户表访问（Phase 3 换 SeaORM entity）──

pub struct UserRow {
    pub id: String,
    pub username: String,
    pub nickname: String,
    pub email: String,
    pub password_hash: String,
    pub role: String,
    pub tenant_id: String,
    pub status: i64,
    pub token_version: i64,
    pub must_change_password: i64,
    pub created_at: String,
    pub updated_at: String,
}

impl UserRow {
    fn id_num(&self) -> i64 {
        self.id.parse().unwrap_or(0)
    }
}

/// 用户查询：按列名取（username 或 id）
///
/// F4 修复：原实现手工拼接 SQL 并用 `replace('\'', "''")` 转义单引号，是全代码库
/// 唯一的非参数化查询——依赖手写转义正确性，一旦漏掉某个入参即 SQL 注入。
/// 改为绑定参数，由驱动处理转义。
async fn sqlx_user_by(
    st: &AppState,
    column: &str,
    value: &str,
) -> Result<Option<UserRow>, ApiError> {
    let sql = format!(
        "SELECT id, username, nickname, email, password_hash, role, tenant_id, status, \
         COALESCE(token_version, 1) AS token_version, must_change_password, created_at, updated_at \
         FROM users WHERE {column} = ? LIMIT 1"
    );
    let res = st
        .db
        .query_one(
            &sql,
            vec![sea_orm::Value::String(Some(value.to_string()))],
        )
        .await
        .map_err(|e| ApiError::bad(format!("查询用户失败：{e}")))?;
    let Some(r) = res else { return Ok(None) };
    Ok(Some(UserRow {
        id: r.try_get("", "id").map_err(internal)?,
        username: r.try_get("", "username").map_err(internal)?,
        nickname: r.try_get("", "nickname").map_err(internal)?,
        email: r.try_get("", "email").unwrap_or_default(),
        password_hash: r.try_get("", "password_hash").map_err(internal)?,
        role: r.try_get("", "role").map_err(internal)?,
        tenant_id: r.try_get("", "tenant_id").map_err(internal)?,
        status: r.try_get::<i64>("", "status").map_err(internal)?,
        token_version: r.try_get::<i64>("", "token_version").unwrap_or(1),
        must_change_password: r.try_get::<i64>("", "must_change_password").unwrap_or(0),
        created_at: r.try_get("", "created_at").map_err(internal)?,
        updated_at: r.try_get("", "updated_at").map_err(internal)?,
    }))
}

async fn sqlx_user_by_username(st: &AppState, username: &str) -> Result<Option<UserRow>, ApiError> {
    sqlx_user_by(st, "username", username).await
}

/// 按 id 查用户（Auth 提取器逐请求校验状态用）
async fn sqlx_user_by_id(st: &AppState, id: &str) -> Result<Option<UserRow>, ApiError> {
    sqlx_user_by(st, "id", id).await
}

fn internal(e: impl std::fmt::Display) -> ApiError {
    ApiError::bad(format!("行解析失败：{e}"))
}

pub(crate) fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

/// 哈希工具（bootstrap 种子用户用）
pub fn hash_password(pw: &str) -> String {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(pw.as_bytes(), &salt)
        .expect("argon2 hash")
        .to_string()
}

/// POST /api/admin/users/{id}/revoke-sessions —— 让该用户的全部已签发 token 立即失效
///
/// F4 配套：管理员被停用/离职、或用户怀疑会话泄露时，无需等 JWT 自然过期（最长 7 天），
/// 直接 bump token_version 即可踢下线。Auth 提取器逐请求比对版本号。
pub async fn revoke_sessions(
    State(st): State<AppState>,
    auth: Auth,
    Path(id): Path<String>,
) -> ApiResult {
    require_jwt(&auth)?;
    ensure(&auth, "team.users.update")?;
    let n = st
        .db
        .execute(
            "UPDATE users SET token_version = COALESCE(token_version, 1) + 1, updated_at = ? \
             WHERE id = ? AND tenant_id = ?",
            vec![
                sea_orm::Value::String(Some(crate::db::now_iso())),
                sea_orm::Value::String(Some(id.clone())),
                sea_orm::Value::String(Some(st.tenant.clone())),
            ],
        )
        .await
        .map_err(|e| ApiError::bad(format!("更新失败：{e}")))?;
    if n == 0 {
        return Err(ApiError::not_found("用户不存在"));
    }
    // 踢下线同时撤销该用户的 API Key，避免「会话失效但机器凭据还活着」。
    let revoked_keys = crate::api_keys::revoke_all_for_user(&st, &id).await;
    ok(json!({ "revoked": true, "revokedApiKeys": revoked_keys }))
}
