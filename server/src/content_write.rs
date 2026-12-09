//! R4：articles 写入的统一执行入口（ADR-0003 第 2 步）。
//!
//! 四个写入口（`/zb/api/v2` 内容域、`/api/articles` 通用网关、`ai.rs` 直写、
//! 后台两条并存路径最终归到前两者）在这里汇合为同一条执行策略：
//!
//! 1. 每个入口自己构造**保持原语义**的 SQL（不复制业务规则，只在自己的 adapter 里）；
//! 2. 统一追加一条 `audit_log` 领域审计行（与业务 SQL **同一事务**）；
//! 3. 统一用 `CmsDb::exec_tx` 提交，任一步失败整体回滚，失败再补一条尽力审计；
//! 4. 返回 `operationId`（同时是审计行 id），由 handler 放进 `X-Operation-Id` 响应头。
//!
//! `CONTENT_SERVICE=off` 是 R2 起就存在的回滚开关：关掉后退回 R2 之前的逐条提交、
//! 不写领域审计；HTTP 中间件对 `/api/` 路径的请求级审计不受影响。

use sea_orm::Value as SqlValue;

use crate::{
    audit::{self, WriteCtx},
    cmsdb::{CmsDb, DbErr},
};

pub struct WriteReceipt {
    /// 同时是本次领域审计行的 audit_log.id
    pub operation_id: String,
    /// 业务 SQL 的影响行数（不含审计行）
    pub affected: Vec<u64>,
}

/// 失败也要能把 operationId 交回 handler：调用方需要在错误响应上带同一个头，
/// 否则「失败审计写了」但外部无从关联（R4 审计闭环要求）。
#[derive(Debug)]
pub struct WriteFailure {
    pub operation_id: String,
    pub error: DbErr,
}

impl std::fmt::Display for WriteFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.error)
    }
}

/// 与 R2 的 `CONTENT_SERVICE` 共用同一个开关，避免两套互相矛盾的回滚语义。
pub fn enabled() -> bool {
    !matches!(
        std::env::var("CONTENT_SERVICE").ok().as_deref(),
        Some(v) if v.eq_ignore_ascii_case("off")
    )
}

/// 统一执行：业务 SQL + 领域审计 SQL 同事务提交。
pub async fn execute(
    db: &CmsDb,
    ctx: &WriteCtx,
    sqls: Vec<(String, Vec<SqlValue>)>,
) -> Result<WriteReceipt, WriteFailure> {
    let operation_id = uuid::Uuid::new_v4().to_string();

    if !enabled() {
        // 回滚路径：R2 之前的逐条提交，不写领域审计。
        let mut affected = Vec::with_capacity(sqls.len());
        for (sql, args) in &sqls {
            affected.push(db.execute(sql, args.clone()).await.map_err(|error| WriteFailure {
                operation_id: operation_id.clone(),
                error,
            })?);
        }
        return Ok(WriteReceipt { operation_id, affected });
    }

    let mut all = sqls;
    let (audit_sql, audit_args) = audit::operation_sql(&operation_id, ctx, 200);
    all.push((audit_sql.to_string(), audit_args));
    // exec_tx 借用 &str；这里只做借用转换（参数 Vec 克隆一次），SQL 文本不再复制。
    let refs: Vec<(&str, Vec<SqlValue>)> = all
        .iter()
        .map(|(sql, args)| (sql.as_str(), args.clone()))
        .collect();
    match db.exec_tx(&refs).await {
        Ok(out) => {
            let business = out.len().saturating_sub(1);
            Ok(WriteReceipt {
                operation_id,
                affected: out[..business].to_vec(),
            })
        }
        Err(error) => {
            audit::record_failure(db, &operation_id, ctx, &error.to_string()).await;
            Err(WriteFailure { operation_id, error })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn switch_defaults_and_off_variants() {
        // 只验证纯函数语义；进程级环境变量不在这里改，避免并行测试互相污染。
        let raw = std::env::var("CONTENT_SERVICE").ok();
        let expected = !matches!(raw.as_deref(), Some(v) if v.eq_ignore_ascii_case("off"));
        assert_eq!(enabled(), expected);
    }
}
