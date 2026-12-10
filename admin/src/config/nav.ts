/**
 * 产品导航配置 —— 南岭禅寺内容后台（寺院口径：丛林执事称谓）
 *
 * 2026-11-09 重构：原先的「旧导览」导览业务整体退役（marker / route / post
 * 已从库里删除），导航改为 11 个体育业务域 + 分类 / 字段 / 码表三项基础数据。
 *
 * 设计约定：
 * - 菜单由前端持有（本文件），不依赖后端动态下发；
 * - 只有「概览 / 内容 / 分类 / 字段 / 字典」是新增页面，团队与设置沿用既有实现；
 * - 不再声明 perm：权限码矩阵来自旧 CMS 的业务域（content.articles 等），
 *   与内容业务域的 kind 体系对不上，硬套会让菜单在 editor 角色下整组消失。
 *   按钮级控制仍在页面内用 <Auth> 包关键操作。
 */

/** 叶子节点：一个真实页面 */
export interface NavLeaf {
  key: string
  label: string
  path: string
  /** Sidebar ICON_D 的图标名 */
  icon: string
  /** 一句话说明（Home 快捷入口等场景复用） */
  desc?: string
  /** 准入权限码；空 = 登录即可见 */
  perm?: string
}

/** 分组节点：产品 IA 的一级模块 */
export interface NavSection {
  key: string
  label: string
  icon: string
  children: NavLeaf[]
}

export type NavNode = NavLeaf | NavSection

export function isSection(n: NavNode): n is NavSection {
  return 'children' in n
}

/** 产品信息架构 */
export const PRODUCT_NAV: NavNode[] = [
  {
    key: 'overview',
    label: '寺务概览',
    path: '/nl/overview',
    icon: 'home',
    desc: '内容规模与数据健康度',
  },
  {
    key: 'content',
    label: '内容管理',
    path: '/nl/content',
    icon: 'article',
    desc: '11 个业务域共用一张内容表',
  },
  {
    key: 'signups',
    label: '报名与签到',
    path: '/nl/signups',
    icon: 'form',
    desc: '法会、共修与各类事务报名、候补、核销与文章内嵌',
  },
  {
    key: 'merit',
    label: '弘法利生',
    path: '/nl/merit',
    icon: 'star',
    desc: '点灯祈福、功德定价、台账与室内平板扫码引导',
  },
  {
    key: 'pipeline',
    label: '发布流水线',
    path: '/nl/pipeline',
    icon: 'article',
    desc: 'Word/网页素材抽取字段，批量传图，一键入库',
  },
  {
    key: 'simulator',
    label: '模拟器',
    path: '/nl/simulator',
    icon: 'page',
    desc: '可视化预览小程序，点选元素直接改图改字',
  },
  {
    key: 'categories',
    label: '栏目分类',
    path: '/nl/categories',
    icon: 'tag',
    desc: '小程序列表页的筛选项',
  },
  {
    key: 'fields',
    label: '字段说明',
    path: '/nl/fields',
    icon: 'book',
    desc: 'ext_json 里每个键的定义与落库位置',
  },
  {
    key: 'schemas',
    label: '描述管理',
    path: '/nl/schemas',
    icon: 'page',
    desc: '字段契约的版本、草稿与发布',
  },
  {
    key: 'dict',
    label: '数据字典',
    path: '/nl/dict',
    icon: 'role',
    desc: '系统码表（只读）',
  },
  {
    key: 'team',
    label: '执事',
    icon: 'shield',
    children: [
      { key: 'users', label: '执事名录', path: '/team/users', icon: 'users', desc: '执事名录与账号' },
      { key: 'roles', label: '角色', path: '/team/roles', icon: 'shield', desc: '角色与权限' },
      { key: 'audit', label: '审计日志', path: '/team/audit', icon: 'role', desc: '全站写操作留痕' },
    ],
  },
  {
    key: 'settings',
    label: '设置',
    icon: 'settings',
    children: [
      { key: 'settingsGeneral', label: '网站设置', path: '/settings', icon: 'settings', desc: '网站内容与账号设置' },
    ],
  },
]

/** 展开为叶子列表（HorizontalMenuBar / 快捷入口等场景） */
export function flattenNavLeaves(nodes: NavNode[] = PRODUCT_NAV): NavLeaf[] {
  const out: NavLeaf[] = []
  for (const n of nodes) {
    if (isSection(n)) out.push(...flattenNavLeaves(n.children))
    else out.push(n)
  }
  return out
}

/** 按 path 查找导航标签（面包屑等场景），未命中返回 undefined */
export function findNavLabel(path: string): string | undefined {
  for (const leaf of flattenNavLeaves()) {
    if (leaf.path === path) return leaf.label
  }
  return undefined
}

/**
 * 按「准入权限」过滤导航树：has(perm) 为 true 才保留。
 * - 管理员（owner）持全量码 → 看到全部菜单；
 * - 经办者（editor）只持其职责内的码 → 只看到与其相关的菜单；
 * - 分组下所有叶子被过滤光时整组隐藏。
 */
export function filterNavByPerm(
  nodes: NavNode[] = PRODUCT_NAV,
  has: (perm: string) => boolean,
): NavNode[] {
  const keepLeaf = (leaf: NavLeaf) => !leaf.perm || has(leaf.perm)
  return nodes
    .map((n) => {
      if (isSection(n)) {
        const children = n.children.filter(keepLeaf)
        return children.length > 0 ? { ...n, children } : null
      }
      return keepLeaf(n) ? n : null
    })
    .filter((n): n is NavNode => n !== null)
}
