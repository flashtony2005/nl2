import { createFileRoute, redirect } from '@tanstack/react-router'

/**
 * `/home` 保留为登录后的默认落地地址，但内容已交给 `/nl/overview`。
 *
 * 旧实现是「旧导览」的运营概览，数据来自 marker / route / post —— 这些
 * kind 已在 2026-11-09 的库清理中删除，继续渲染只会得到一片 0 或几百个
 * 请求失败。与其留一个空壳页面，不如直接重定向，避免两套首页并行维护。
 */
export const Route = createFileRoute('/home')({
  beforeLoad: () => {
    throw redirect({ to: '/nl/overview' })
  },
})
