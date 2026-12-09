//! 权限码表与角色矩阵 —— 与 web `src/config/permissions.ts` 严格镜像。
//!
//! 单一语义，两端各自实现（前端 TS / 后端 Rust）：
//! 后端是**权威**（RequirePerm extractor 逐请求校验），
//! 前端是 UX 镜像。Phase 3 落 role_permission 表后，
//! 矩阵退役为默认种子数据。

pub const P: &[(&str, &str)] = &[
    ("contentPagesView", "content.pages.view"),
    ("contentArticlesCreate", "content.articles.create"),
    ("contentArticlesUpdate", "content.articles.update"),
    ("contentArticlesDelete", "content.articles.delete"),
    ("contentArticlesPublish", "content.articles.publish"),
    ("siteNavView", "site.nav.view"),
    ("siteNavCreate", "site.nav.create"),
    ("siteNavUpdate", "site.nav.update"),
    ("siteNavDelete", "site.nav.delete"),
    ("siteHomePinsView", "site.homePins.view"),
    ("siteHomePinsCreate", "site.homePins.create"),
    ("siteHomePinsUpdate", "site.homePins.update"),
    ("siteHomePinsDelete", "site.homePins.delete"),
    // F4：作废旧 token（改密 / 管理员踢下线）—— Owner 专属
    ("teamUsersUpdate", "team.users.update"),
    // 团队：查看面开放给全员（与 web config/permissions.ts 的 VIEW_ALL 镜像），
    // 邀请 / 改角色 / 授权仍是 Owner 专属（矩阵里只给 owner 的 '*'）
    ("teamUsersView", "team.users.view"),
    ("teamUsersInvite", "team.users.invite"),
    ("teamRolesView", "team.roles.view"),
    ("teamRolesManage", "team.roles.manage"),
    // SEO（P0-1）：重定向与 404 监控——站点入口资产治理
    ("contentSeoView", "content.seo.view"),
    ("contentSeoCreate", "content.seo.create"),
    ("contentSeoUpdate", "content.seo.update"),
    ("contentSeoDelete", "content.seo.delete"),
    // 分析归因（哪篇文章带来几个会员）—— 只读，无写面
    ("analyticsAttributionView", "analytics.attribution.view"),
    // 订阅实例（阶段 1）：只读 —— 订阅状态由 Stripe webhook 驱动，
    // 后台无权改。可见性是运营刚需：到期日、是否期末取消、续费失败，
    // 这些必须在后台看得见，否则客服只能让对方去查 Stripe 后台。
    ("subscriptionsListView", "subscriptions.list.view"),
    // P2 旧导览领域表（已下线）（与 resources.rs 的 nl.* 白名单一一对应）
    ("nlMarkersView", "nl.markers.view"),
    ("nlMarkersCreate", "nl.markers.create"),
    ("nlMarkersUpdate", "nl.markers.update"),
    ("nlMarkersDelete", "nl.markers.delete"),
    ("nlChannelsView", "nl.channels.view"),
    ("nlChannelsCreate", "nl.channels.create"),
    ("nlChannelsUpdate", "nl.channels.update"),
    ("nlChannelsDelete", "nl.channels.delete"),
    ("nlRoutesView", "nl.routes.view"),
    ("nlRoutesCreate", "nl.routes.create"),
    ("nlRoutesUpdate", "nl.routes.update"),
    ("nlRoutesDelete", "nl.routes.delete"),
    ("nlCategoriesView", "nl.categories.view"),
    ("nlCategoriesCreate", "nl.categories.create"),
    ("nlCategoriesUpdate", "nl.categories.update"),
    ("nlCategoriesDelete", "nl.categories.delete"),
    // 景区配置（底图配准 / 坐标框 / 上传限额）：写权只给 Owner。
    // 这几个值一改，全站点位立刻偏移或上传立刻被拒，属于"看起来无害的核弹"，
    // 不该让编辑角色随手改。
    ("nlSettingsView", "nl.settings.view"),
    ("nlSettingsUpdate", "nl.settings.update"),
    // API Key 管理（创建/撤销/rotate）：Owner 专属，且 handler 额外要求 JWT，
    // key 永远不能管理 key —— 防凭据自我扩散。
    ("apiKeysManage", "api.keys.manage"),
    // ── R3（ADR-0002）补齐 ──
    // 以下 59 个码此前只存在于前端 `admin/src/config/permissions.ts`，
    // 后端 P 表长期只有 43 项 —— 这是 P1 审计发现的 C4「权限双真源漂移」。
    // R3 起 `perm.rs::P` 是唯一真源，前端 P 由 gen_permissions.py 生成，
    // check_permissions.py 在 CI 比对两端集合 + 生成文件 hash。
    ("contentPagesCreate", "content.pages.create"),
    ("contentPagesUpdate", "content.pages.update"),
    ("contentPagesDelete", "content.pages.delete"),
    ("contentPagesPublish", "content.pages.publish"),
    ("contentArticlesView", "content.articles.view"),
    ("contentTagsView", "content.tags.view"),
    ("contentTagsCreate", "content.tags.create"),
    ("contentTagsUpdate", "content.tags.update"),
    ("contentTagsDelete", "content.tags.delete"),
    ("contentProductsView", "content.products.view"),
    ("contentProductsCreate", "content.products.create"),
    ("contentProductsUpdate", "content.products.update"),
    ("contentProductsDelete", "content.products.delete"),
    ("contentProductsPublish", "content.products.publish"),
    ("contentMediaView", "content.media.view"),
    ("contentMediaUpload", "content.media.upload"),
    ("contentMediaDelete", "content.media.delete"),
    ("contentSectionsView", "content.sections.view"),
    ("contentSectionsCreate", "content.sections.create"),
    ("contentSectionsUpdate", "content.sections.update"),
    ("contentSectionsDelete", "content.sections.delete"),
    ("contentMembersView", "content.members.view"),
    ("contentMembersCreate", "content.members.create"),
    ("contentMembersUpdate", "content.members.update"),
    ("contentMembersDelete", "content.members.delete"),
    ("contentCommentsView", "content.comments.view"),
    ("contentCommentsUpdate", "content.comments.update"),
    ("contentCommentsDelete", "content.comments.delete"),
    ("newsletterSubscribersView", "newsletter.subscribers.view"),
    ("newsletterCampaignSend", "newsletter.campaign.send"),
    ("subscriptionsTiersView", "subscriptions.tiers.view"),
    ("subscriptionsTiersCreate", "subscriptions.tiers.create"),
    ("subscriptionsTiersUpdate", "subscriptions.tiers.update"),
    ("subscriptionsTiersDelete", "subscriptions.tiers.delete"),
    ("webhooksView", "webhooks.view"),
    ("webhooksCreate", "webhooks.create"),
    ("webhooksUpdate", "webhooks.update"),
    ("webhooksDelete", "webhooks.delete"),
    ("i18nView", "i18n.view"),
    ("i18nUpdate", "i18n.update"),
    ("aiAssistantUse", "ai.assistant.use"),
    ("aiTasksView", "ai.tasks.view"),
    ("aiApprovalsView", "ai.approvals.view"),
    ("aiApprovalsDecide", "ai.approvals.decide"),
    ("businessCustomersView", "business.customers.view"),
    ("businessCustomersCreate", "business.customers.create"),
    ("businessCustomersUpdate", "business.customers.update"),
    ("businessCustomersDelete", "business.customers.delete"),
    ("businessLeadsView", "business.leads.view"),
    ("businessLeadsCreate", "business.leads.create"),
    ("businessLeadsUpdate", "business.leads.update"),
    ("businessLeadsDelete", "business.leads.delete"),
    ("businessFormsView", "business.forms.view"),
    ("businessFormsCreate", "business.forms.create"),
    ("automationWorkflowsView", "automation.workflows.view"),
    ("automationWorkflowsToggle", "automation.workflows.toggle"),
    ("automationIntegrationsView", "automation.integrations.view"),
    ("automationIntegrationsToggle", "automation.integrations.toggle"),
    ("settingsManage", "settings.manage"),
];

/// 角色键
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Owner,
    Editor,
    Viewer,
}

impl Role {
    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "owner" => Some(Role::Owner),
            "editor" => Some(Role::Editor),
            "viewer" => Some(Role::Viewer),
            _ => None,
        }
    }

    /// 角色的权限集合（owner = 全量通配）
    pub fn perms(&self) -> Vec<String> {
        match self {
            Role::Owner => vec!["*".to_string()],
            Role::Editor => [
                // 只读面
                "content.pages.view",
                "content.articles.view",
                "content.tags.view",
                "content.products.view",
                "content.media.view",
                "ai.assistant.use",
                "ai.tasks.view",
                "ai.approvals.view",
                "business.customers.view",
                "business.leads.view",
                "business.forms.view",
                "automation.workflows.view",
                "automation.workflows.toggle",
                "automation.integrations.view",
                "automation.integrations.toggle",
                // 内容写权（发布权刻意不授 → 必须走审批，纲领 §7）
                "content.pages.create",
                "content.pages.update",
                "content.pages.delete",
                "content.articles.create",
                "content.articles.update",
                "content.articles.delete",
                "content.tags.create",
                "content.tags.update",
                "content.tags.delete",
                "content.products.create",
                "content.products.update",
                "content.products.delete",
                "content.media.upload",
                "content.media.delete",
                "business.customers.create",
                "business.customers.update",
                "business.customers.delete",
                "business.leads.create",
                "business.leads.update",
                "business.leads.delete",
                "business.forms.create",
                // P4 商业层
                "content.members.view",
                "content.members.create",
                "content.members.update",
                "content.members.delete",
                "content.comments.view",
                "content.comments.update",
                "content.comments.delete",
                "newsletter.subscribers.view",
                "newsletter.campaign.send",
                "subscriptions.tiers.view",
                "subscriptions.tiers.create",
                "subscriptions.tiers.update",
                "subscriptions.tiers.delete",
                "webhooks.view",
                "webhooks.create",
                "webhooks.update",
                "webhooks.delete",
                "i18n.view",
                "i18n.update",
                // 首页区块（独立 CMS 资源：关于 / 组织 / 实验 / Web3）
                "content.sections.view",
                "content.sections.create",
                "content.sections.update",
                "content.sections.delete",
                // 站点导航/页脚链接（site 域）
                "site.nav.view",
                "site.nav.create",
                "site.nav.update",
                "site.nav.delete",
                // 主页置顶文章
                "site.homePins.view",
                "site.homePins.create",
                "site.homePins.update",
                "site.homePins.delete",
                // SEO：重定向与 404 监控（editor 可管：它直接影响内容发布后的可访问性）
                "content.seo.view",
                "content.seo.create",
                "content.seo.update",
                "content.seo.delete",
                // 分析归因：只读。编辑者需要它来回答「该多写什么」
                "analytics.attribution.view",
                // 团队：只读查看成员与角色（与 web VIEW_ALL 镜像）。
                // 邀请、改角色/停用、角色授权都不授予 —— 权限面归 Owner。
                "team.users.view",
                "team.roles.view",
                // ── P2 旧导览：编辑者可维护导览数据（Owner 仍是通配全量）──
                "nl.markers.view", "nl.markers.create", "nl.markers.update", "nl.markers.delete",
                "nl.channels.view", "nl.channels.create", "nl.channels.update", "nl.channels.delete",
                "nl.routes.view", "nl.routes.create", "nl.routes.update", "nl.routes.delete",
                "nl.categories.view", "nl.categories.create", "nl.categories.update", "nl.categories.delete",
                // 景区配置只读：编辑者要知道底图范围才能正确选点，但改配准
                // 会让全站点位一次性偏移，写权归 Owner。
                "nl.settings.view",
                // ── Domain Model V1（Agent-first 领域模型）──
                // 编辑器可生产内容与上下文、配置渠道；
                // 但**站点配置 / 模板 / 主题 / 发布**刻意不授予写权限——
                // 这些改动面大，必须走审批（纲领 §7）。
            ]
            .iter()
            .map(|s| s.to_string())
            .collect(),
            Role::Viewer => [
                "content.pages.view",
                "content.articles.view",
                "content.products.view",
                "content.media.view",
                "ai.assistant.use",
                "ai.tasks.view",
                "ai.approvals.view",
                "business.customers.view",
                "business.leads.view",
                "business.forms.view",
                "automation.workflows.view",
                "automation.integrations.view",
                // 首页区块：只读
                "content.sections.view",
                // 站点导航/页脚链接：只读
                "site.nav.view",
                // 主页置顶文章：只读
                "site.homePins.view",
                // SEO：只读
                "content.seo.view",
                // 分析归因：只读
                "analytics.attribution.view",
                // 团队：只读（与 web VIEW_ALL 镜像）；只读角色不得看到任何写口
                "team.users.view",
                "team.roles.view",
                // ── Domain Model V1：只读（Viewer 不得改动任何领域数据）──
            ]
            .iter()
            .map(|s| s.to_string())
            .collect(),
        }
    }
}

/// 权限匹配：精确命中或通配尾段（'content.articles.*' / '*'）。
/// 与前端 permMatches 行为一致；前缀相似不得误命中。
pub fn perm_matches(granted: &[String], need: &str) -> bool {
    granted.iter().any(|g| {
        g == "*"
            || g == need
            || (g.ends_with(".*") && need.starts_with(g.trim_end_matches('*')))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn owner_is_wildcard() {
        assert!(perm_matches(&Role::Owner.perms(), "anything.at.all"));
    }

    #[test]
    fn editor_can_write_but_not_publish() {
        let p = Role::Editor.perms();
        assert!(perm_matches(&p, "content.articles.create"));
        assert!(perm_matches(&p, "content.articles.update"));
        assert!(!perm_matches(&p, "content.articles.publish"));
        assert!(!perm_matches(&p, "ai.approvals.decide"));
        assert!(!perm_matches(&p, "team.users.invite"));
    }

    #[test]
    fn viewer_is_readonly() {
        let p = Role::Viewer.perms();
        assert!(perm_matches(&p, "content.articles.view"));
        assert!(!perm_matches(&p, "content.articles.create"));
        assert!(!perm_matches(&p, "business.customers.delete"));
    }

    /// 团队页：editor / viewer 可「看」，不可「改」——与前端 VIEW_ALL 镜像一致。
    /// 回归点：前端放开 team.*.view 而后端矩阵漏配，会让列表接口直接 403。
    #[test]
    fn team_visible_but_not_manageable_for_non_owner() {
        for role in [Role::Editor, Role::Viewer] {
            let p = role.perms();
            assert!(perm_matches(&p, "team.users.view"), "{role:?} should view members");
            assert!(perm_matches(&p, "team.roles.view"), "{role:?} should view roles");
            assert!(!perm_matches(&p, "team.users.invite"), "{role:?} must not invite");
            assert!(!perm_matches(&p, "team.users.update"), "{role:?} must not update members");
            assert!(!perm_matches(&p, "team.roles.manage"), "{role:?} must not manage roles");
        }
    }

    #[test]
    fn wildcard_no_false_positive() {
        let p = vec!["content.articles.*".to_string()];
        assert!(perm_matches(&p, "content.articles.delete"));
        assert!(!perm_matches(&p, "content.articlesX.create"));
    }
}
