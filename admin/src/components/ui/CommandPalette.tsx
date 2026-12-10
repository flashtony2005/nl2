import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useMatches, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { flattenNavLeaves } from '../../config/nav'
import { listSignups } from '../../api/signups'

export interface CommandItem {
  id: string
  group: string
  label: string
  hint?: string
  shortcut?: string
  keywords?: string
  run: () => void
}

export const INTENT_EVENT = 'nl:intent'

export function dispatchIntent(intent: string, payload?: Record<string, unknown>) {
  window.dispatchEvent(new CustomEvent(INTENT_EVENT, { detail: { intent, payload } }))
}

interface CommandPaletteProps {
  open: boolean
  onClose: () => void
}

/**
 * 全局指令面板（⌘K / Ctrl+K）
 * - 键盘优先：↑ / ↓ 选择、Enter 执行、Esc 关闭；
 * - 上下文感知：根据当前所在页面自动置顶「当前页面推荐操作」；
 * - 意图驱动：直接按目标搜索（「新建报名」「核销签到」「预览 H5」「打开佛七名单」）。
 */
export function CommandPalette({ open, onClose }: CommandPaletteProps) {
  const navigate = useNavigate()
  const matches = useMatches()
  const currentPath = matches[matches.length - 1]?.pathname ?? '/'
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  const { data: signups = [] } = useQuery({
    queryKey: ['nl-signups-palette'],
    queryFn: listSignups,
    enabled: open,
    staleTime: 15_000,
  })

  useEffect(() => {
    if (!open) return
    setQuery('')
    setActiveIdx(0)
    requestAnimationFrame(() => inputRef.current?.focus())
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onEsc)
    return () => window.removeEventListener('keydown', onEsc)
  }, [open, onClose])

  const commands = useMemo<CommandItem[]>(() => {
    const out: CommandItem[] = []

    // 1. 上下文感知：当前页面优先指令
    if (currentPath === '/nl/signups') {
      out.push(
        {
          id: 'ctx-new-signup',
          group: '当前页面',
          label: '新建报名事项',
          hint: '设置什么事、时间地点、名额与候补规则',
          shortcut: 'N',
          keywords: '新建 创建 法会 共修 义工 报名',
          run: () => dispatchIntent('signup:new'),
        },
        {
          id: 'ctx-focus-checkin',
          group: '当前页面',
          label: '快速核销签到（输入核销码或手机号）',
          hint: '例如输入 NL2046 直接完成签到',
          shortcut: '/',
          keywords: '签到 核销 扫码 验证码 checkin',
          run: () => dispatchIntent('signup:focus-search'),
        },
        {
          id: 'ctx-filter-expired',
          group: '当前页面',
          label: '查看已过期隐藏的报名事项',
          hint: '检查前台 H5 与文章中已自动下线的事项',
          keywords: '过期 隐藏 下线 expired',
          run: () => dispatchIntent('signup:filter', { tab: 'expired' }),
        },
      )
    } else if (currentPath === '/nl/simulator') {
      out.push(
        {
          id: 'ctx-sim-phone',
          group: '当前页面',
          label: '模拟器切换为手机视图 (390px)',
          shortcut: '1',
          keywords: '手机 phone 预览',
          run: () => dispatchIntent('sim:device', { device: 'phone' }),
        },
        {
          id: 'ctx-sim-tablet',
          group: '当前页面',
          label: '模拟器切换为平板视图 (768px)',
          shortcut: '2',
          keywords: '平板 tablet',
          run: () => dispatchIntent('sim:device', { device: 'tablet' }),
        },
        {
          id: 'ctx-sim-events',
          group: '当前页面',
          label: 'H5 跳转至「法会与报名列表」',
          keywords: '法会 报名 列表 h5',
          run: () => dispatchIntent('sim:route', { route: '#/list/nl_event' }),
        },
        {
          id: 'ctx-sim-me',
          group: '当前页面',
          label: 'H5 跳转至「客堂与自助签到」',
          keywords: '客堂 签到 me',
          run: () => dispatchIntent('sim:route', { route: '#/me' }),
        },
      )
    } else {
      out.push(
        {
          id: 'intent-new-signup',
          group: '常用目标',
          label: '发起新报名事项（法会 / 共修 / 义工）',
          hint: '进入报名与签到并打开创建向导',
          keywords: '新建 报名 法会 共修 义工 signup',
          run: () => {
            void navigate({ to: '/nl/signups' }).then(() => {
              setTimeout(() => dispatchIntent('signup:new'), 120)
            })
          },
        },
        {
          id: 'intent-open-sim',
          group: '常用目标',
          label: '在可视化模拟器中预览并编辑 H5',
          hint: '手机外壳内实时查看文章嵌入报名与点选修改',
          keywords: '模拟器 H5 手机 预览 simulator',
          run: () => void navigate({ to: '/nl/simulator' }),
        },
      )
    }

    // 2. 实时报名事项直达（点击直接打开该事项的名单与签到抽屉）
    for (const act of signups) {
      out.push({
        id: `act-${act.id}`,
        group: '报名事项直达',
        label: act.title,
        hint: `${act.location} · 已报 ${act.stats.confirmedCount}${act.capacity > 0 ? `/${act.capacity}` : ''} · 候补 ${act.stats.waitlistedCount}${act.stats.isExpiredDisplay ? ' · 已过期隐藏' : ''}`,
        keywords: `${act.title} ${act.location} ${act.timeNote} ${act.participantRoles.join(' ')}`,
        run: () => {
          if (currentPath === '/nl/signups') {
            dispatchIntent('signup:open-roster', { id: act.id })
          } else {
            void navigate({ to: '/nl/signups' }).then(() => {
              setTimeout(() => dispatchIntent('signup:open-roster', { id: act.id }), 150)
            })
          }
        },
      })
    }

    // 3. 页面导航
    for (const leaf of flattenNavLeaves()) {
      out.push({
        id: `nav-${leaf.key}`,
        group: '前往页面',
        label: leaf.label,
        hint: leaf.desc,
        keywords: `${leaf.label} ${leaf.desc ?? ''} ${leaf.path}`,
        run: () => void navigate({ to: leaf.path as never }),
      })
    }

    // 4. 外部预览
    out.push(
      {
        id: 'ext-h5-direct',
        group: '前台预览',
        label: '独立访问南岭禅寺 H5 微官网',
        hint: '/H5/（首页含弘法利生与点灯祈福入口）',
        keywords: 'H5 微官网 前台 访客 主页',
        run: () => {
          window.location.href = '/H5/'
        },
      },
      {
        id: 'ext-merit-h5',
        group: '前台预览',
        label: '打开「弘法利生 / 点灯祈福」线上测试页',
        hint: '/merit/（含 6 大功德牌匾与二维码支付测试）',
        keywords: '弘法利生 点灯祈福 功德 支付 merit',
        run: () => {
          window.location.href = '/merit/'
        },
      },
      {
        id: 'ext-merit-kiosk',
        group: '前台预览',
        label: '打开「室内平板扫码引导」大屏模式',
        hint: '/merit/?mode=kiosk（含空闲自动复位与动态收款码）',
        keywords: '平板 大屏 扫码 二维码 kiosk 点灯',
        run: () => {
          window.location.href = '/merit/?mode=kiosk'
        },
      },
    )

    return out
  }, [currentPath, navigate, signups])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return commands.slice(0, 12)
    return commands
      .filter(
        (c) =>
          c.label.toLowerCase().includes(q) ||
          (c.hint ?? '').toLowerCase().includes(q) ||
          (c.keywords ?? '').toLowerCase().includes(q) ||
          c.group.toLowerCase().includes(q),
      )
      .slice(0, 14)
  }, [commands, query])

  useEffect(() => {
    setActiveIdx(0)
  }, [query])

  if (!open) return null

  const execute = (item: CommandItem) => {
    onClose()
    item.run()
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIdx((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0))
    } else if (e.key === 'Enter' && filtered[activeIdx]) {
      e.preventDefault()
      execute(filtered[activeIdx])
    }
  }

  // Group filtered commands while keeping flat index for keyboard highlight
  const grouped: Array<{ group: string; items: Array<{ item: CommandItem; flatIndex: number }> }> = []
  filtered.forEach((item, flatIndex) => {
    let bucket = grouped.find((g) => g.group === item.group)
    if (!bucket) {
      bucket = { group: item.group, items: [] }
      grouped.push(bucket)
    }
    bucket.items.push({ item, flatIndex })
  })

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="全局指令面板"
      className="fixed inset-0 z-[100] flex items-start justify-center bg-[#14201A]/45 pt-[12vh] px-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="w-full max-w-[580px] overflow-hidden rounded-[6px] border border-[#DCD3C1] bg-[#FBF8F1] text-[#14201A] shadow-2xl"
        onKeyDown={onKeyDown}
      >
        <div className="flex items-center gap-3 border-b border-[#E9E2D2] px-4 py-3">
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="#6E7A72"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="shrink-0"
          >
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入目标、页面或报名事项名称（如：新建报名、佛七、模拟器）…"
            aria-label="搜索指令"
            className="w-full bg-transparent text-[14px] text-[#14201A] placeholder:text-[#9BA49D] focus:outline-none"
          />
          <kbd className="shrink-0 rounded-[3px] border border-[#DCD3C1] bg-[#F1EBDD] px-1.5 py-0.5 font-mono text-[10.5px] text-[#6E7A72]">
            ESC
          </kbd>
        </div>

        <div className="max-h-[56vh] overflow-y-auto py-2">
          {filtered.length === 0 ? (
            <div className="px-5 py-8 text-center">
              <div className="text-[13.5px] text-[#3C4A41]">未找到与「{query}」匹配的指令</div>
              <div className="mt-1 text-[12px] text-[#6E7A72]">
                试试输入「报名」「模拟器」「法会」或清空关键词查看当前页面建议
              </div>
            </div>
          ) : (
            grouped.map((section) => (
              <div key={section.group} className="mb-1.5 last:mb-0">
                <div className="px-4 py-1 text-[11px] font-medium tracking-[0.06em] text-[#6E7A72]">
                  {section.group}
                </div>
                {section.items.map(({ item, flatIndex }) => {
                  const active = flatIndex === activeIdx
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onMouseEnter={() => setActiveIdx(flatIndex)}
                      onClick={() => execute(item)}
                      className={`flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors ${
                        active ? 'bg-[#F1EBDD] text-[#14201A]' : 'text-[#3C4A41] hover:bg-[#F7F3EA]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[13.5px] font-medium">{item.label}</div>
                        {item.hint && (
                          <div className="truncate text-[11.5px] text-[#6E7A72] mt-0.5">{item.hint}</div>
                        )}
                      </div>
                      {item.shortcut && (
                        <kbd className="shrink-0 rounded-[3px] border border-[#DCD3C1] bg-[#FBF8F1] px-1.5 py-0.5 font-mono text-[10.5px] text-[#6E7A72]">
                          {item.shortcut}
                        </kbd>
                      )}
                    </button>
                  )
                })}
              </div>
            ))
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[#E9E2D2] bg-[#F7F3EA] px-4 py-2 text-[11px] text-[#6E7A72]">
          <span>↑↓ 选择 · Enter 执行 · ⌘Z 撤销上次操作</span>
          <span className="font-mono">⌘K</span>
        </div>
      </div>
    </div>,
    document.body,
  )
}
