import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ACTIVITY_TYPE_LABELS,
  createSignup,
  deleteSignup,
  embedSignupIntoArticle,
  listSignups,
  updateSignup,
  type SignupActivityItem,
  type SignupActivityPayload,
} from '../../api/signups'
import { listArticles } from '../../api/nl'
import { CmsPageHeader } from '../../components/cms/CmsPageHeader'
import { SignupEditorModal, type ArticleOption } from '../../components/nl/SignupEditorModal'
import { SignupRosterDrawer } from '../../components/nl/SignupRosterDrawer'
import { INTENT_EVENT } from '../../components/ui/CommandPalette'
import { useUndoToast } from '../../store/undo'

export const Route = createFileRoute('/nl/signups')({ component: SignupsPage })

type FilterTab = 'all' | 'visible' | 'full' | 'expired' | 'closed'

function describeActivityStatus(act: SignupActivityItem): {
  label: string
  explanation: string
  color: string
} {
  if (act.status === 'draft') {
    return { label: '草稿未发布', explanation: '仅后台可见，前台 H5 与文章均不展示', color: '#6E7A72' }
  }
  if (act.stats.isExpiredDisplay) {
    return {
      label: '已过展示期 · 前台隐藏',
      explanation: `展示已于 ${act.displayUntil.slice(0, 10)} 截止，H5 与关联文章已自动隐藏`,
      color: '#9C6B1F',
    }
  }
  if (act.status === 'closed') {
    return { label: '已停止报名', explanation: '前台仍可查看事项信息，但暂停新报名', color: '#6E7A72' }
  }
  if (act.stats.isDeadlinePassed) {
    return { label: '已过报名截止', explanation: '报名通道已自动关闭，保留展示至展示截止日', color: '#9C6B1F' }
  }
  if (act.stats.isFull) {
    return act.waitlistEnabled && !act.stats.isWaitlistFull
      ? {
          label: '名额已满 · 候补开放',
          explanation: act.autoPromote
            ? '新报名进入候补名单，有人取消时自动顺位转正'
            : '新报名进入候补名单，需人工审核转正',
          color: '#B4472F',
        }
      : { label: '名额与候补已满', explanation: '暂停接收新报名', color: '#B4472F' }
  }
  return {
    label: '开放报名中',
    explanation:
      act.stats.remainingSpots !== null
        ? `剩余 ${act.stats.remainingSpots} 个正选名额`
        : '不限人数，随喜报名',
    color: '#2F6B4F',
  }
}

function formatDateShort(iso: string): string {
  if (!iso) return '不限'
  return iso.slice(0, 10)
}

function SignupsPage() {
  const navigate = useNavigate()
  const pushToast = useUndoToast((s) => s.push)

  const [items, setItems] = useState<SignupActivityItem[]>([])
  const [articles, setArticles] = useState<ArticleOption[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [tab, setTab] = useState<FilterTab>('all')
  const [search, setSearch] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)

  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<SignupActivityItem | null>(null)
  const [saving, setSaving] = useState(false)

  const [rosterActivity, setRosterActivity] = useState<SignupActivityItem | null>(null)
  const [previewArticle, setPreviewArticle] = useState<{ kind: string; id: string; title: string } | null>(null)

  const searchRef = useRef<HTMLInputElement>(null)

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    setError('')
    try {
      const [signupsRes, artList, evList] = await Promise.all([
        listSignups(),
        listArticles('nl_article', { all: '1' }).catch(() => []),
        listArticles('nl_event', { all: '1' }).catch(() => []),
      ])
      setItems(signupsRes)
      setArticles([
        ...artList.map((a) => ({ id: a._articleId, kind: a.kind, title: a.title || a._articleId })),
        ...evList.map((a) => ({ id: a._articleId, kind: a.kind, title: a.title || a._articleId })),
      ])
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载报名事项失败')
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  // Keep roster drawer in sync when items refresh
  useEffect(() => {
    if (!rosterActivity) return
    const fresh = items.find((x) => x.id === rosterActivity.id)
    if (fresh) setRosterActivity(fresh)
  }, [items, rosterActivity?.id])

  const filtered = useMemo(() => {
    const kw = search.trim().toLowerCase()
    return items.filter((act) => {
      if (tab === 'visible' && !act.stats.isVisible) return false
      if (tab === 'full' && (!act.stats.isVisible || !act.stats.isFull)) return false
      if (tab === 'expired' && !act.stats.isExpiredDisplay) return false
      if (tab === 'closed' && act.status === 'open' && !act.stats.isDeadlinePassed) return false
      if (!kw) return true
      return (
        act.title.toLowerCase().includes(kw) ||
        act.location.toLowerCase().includes(kw) ||
        act.timeNote.toLowerCase().includes(kw) ||
        act.participantRoles.some((r) => r.toLowerCase().includes(kw)) ||
        act.articleTitle.toLowerCase().includes(kw)
      )
    })
  }, [items, tab, search])

  useEffect(() => {
    if (selectedIndex >= filtered.length) {
      setSelectedIndex(Math.max(0, filtered.length - 1))
    }
  }, [filtered.length, selectedIndex])

  // Listen to global CommandPalette intents (上下文感知)
  useEffect(() => {
    const onIntent = (e: Event) => {
      const { intent, payload } = (e as CustomEvent<{ intent: string; payload?: Record<string, unknown> }>).detail || {}
      if (intent === 'signup:new') {
        setEditing(null)
        setEditorOpen(true)
      } else if (intent === 'signup:focus-search') {
        searchRef.current?.focus()
      } else if (intent === 'signup:filter' && typeof payload?.tab === 'string') {
        setTab(payload.tab as FilterTab)
      } else if (intent === 'signup:open-roster' && typeof payload?.id === 'string') {
        const hit = items.find((i) => i.id === payload.id)
        if (hit) setRosterActivity(hit)
      }
    }
    window.addEventListener(INTENT_EVENT, onIntent)
    return () => window.removeEventListener(INTENT_EVENT, onIntent)
  }, [items])

  // 键盘优先快捷键：N 新建 / 搜索 J/K 上下移动 Enter 打开名单 E 编辑
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (editorOpen || rosterActivity || previewArticle) return
      const target = e.target as HTMLElement | null
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      if (inInput) {
        if (e.key === 'Escape') target.blur()
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return

      if (e.key === '/') {
        e.preventDefault()
        searchRef.current?.focus()
      } else if (e.key.toLowerCase() === 'n') {
        e.preventDefault()
        setEditing(null)
        setEditorOpen(true)
      } else if (e.key.toLowerCase() === 'j' || e.key === 'ArrowDown') {
        if (filtered.length > 0) {
          e.preventDefault()
          setSelectedIndex((i) => Math.min(filtered.length - 1, i + 1))
        }
      } else if (e.key.toLowerCase() === 'k' || e.key === 'ArrowUp') {
        if (filtered.length > 0) {
          e.preventDefault()
          setSelectedIndex((i) => Math.max(0, i - 1))
        }
      } else if (e.key === 'Enter' && filtered[selectedIndex]) {
        e.preventDefault()
        setRosterActivity(filtered[selectedIndex])
      } else if (e.key.toLowerCase() === 'e' && filtered[selectedIndex]) {
        e.preventDefault()
        setEditing(filtered[selectedIndex])
        setEditorOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [editorOpen, rosterActivity, previewArticle, filtered, selectedIndex])

  // KPIs
  const metrics = useMemo(() => {
    const visibleCount = items.filter((a) => a.stats.isVisible).length
    const expiredCount = items.filter((a) => a.stats.isExpiredDisplay).length
    const totalConfirmed = items.reduce((sum, a) => sum + a.stats.confirmedCount, 0)
    const totalWait = items.reduce((sum, a) => sum + a.stats.waitlistedCount, 0)
    return { visibleCount, expiredCount, totalConfirmed, totalWait }
  }, [items])

  const handleSaveModal = async (payload: SignupActivityPayload, appendToken: boolean) => {
    setSaving(true)
    try {
      let saved: SignupActivityItem
      if (editing) {
        saved = await updateSignup(editing.id, payload)
      } else {
        saved = await createSignup(payload)
      }
      if (appendToken && payload.articleId) {
        const embedded = await embedSignupIntoArticle(saved.id, payload.articleId, true)
        saved = embedded.activity
      }
      setItems((prev) =>
        editing ? prev.map((x) => (x.id === saved.id ? saved : x)) : [saved, ...prev],
      )
      setEditorOpen(false)
      setEditing(null)
      pushToast({
        tone: 'success',
        message: editing ? `已更新「${saved.title}」` : `已发布「${saved.title}」`,
        detail: saved.articleTitle
          ? `已同步关联至文章《${saved.articleTitle}》`
          : '已同步至前台 H5 微官网',
      })
    } finally {
      setSaving(false)
    }
  }

  // 乐观更新 + 撤销优于确认：快速切换「过期隐藏 / 恢复展示」
  const handleToggleDisplayExpiry = async (act: SignupActivityItem) => {
    const prevDisplayUntil = act.displayUntil
    const wasExpired = act.stats.isExpiredDisplay
    const nextDisplayUntil = wasExpired
      ? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
      : new Date(Date.now() - 60 * 60 * 1000).toISOString()

    // 立即乐观更新 UI
    setItems((list) =>
      list.map((item) =>
        item.id === act.id
          ? {
              ...item,
              displayUntil: nextDisplayUntil,
              stats: {
                ...item.stats,
                isExpiredDisplay: !wasExpired,
                isVisible: wasExpired && item.status !== 'draft',
              },
            }
          : item,
      ),
    )

    try {
      const updated = await updateSignup(act.id, { displayUntil: nextDisplayUntil })
      setItems((list) => list.map((item) => (item.id === updated.id ? updated : item)))
      pushToast({
        tone: wasExpired ? 'success' : 'warn',
        message: wasExpired ? `已恢复前台展示：${act.title}` : `已设为过展示期并从前台隐藏：${act.title}`,
        detail: wasExpired ? '展示期限已顺延 7 天，H5 与文章内卡片恢复显示' : 'H5 与关联文章中将立即不再显示该报名',
        onUndo: async () => {
          const reverted = await updateSignup(act.id, { displayUntil: prevDisplayUntil })
          setItems((list) => list.map((item) => (item.id === reverted.id ? reverted : item)))
        },
      })
    } catch (err) {
      await loadAll(true)
      pushToast({ tone: 'error', message: err instanceof Error ? err.message : '操作失败' })
    }
  }

  // 乐观更新 + 撤销优于确认：删除报名事项（延迟 6 秒提交 DELETE，期间按 ⌘Z 立即恢复）
  const handleDeleteOptimistic = (act: SignupActivityItem) => {
    const index = items.findIndex((x) => x.id === act.id)
    setItems((list) => list.filter((x) => x.id !== act.id))
    if (rosterActivity?.id === act.id) setRosterActivity(null)

    pushToast({
      tone: 'warn',
      message: `已移除「${act.title}」`,
      detail: '6 秒内点击「撤销」或按 ⌘Z 可无损恢复',
      onUndo: () => {
        setItems((list) => {
          if (list.some((x) => x.id === act.id)) return list
          const copy = [...list]
          copy.splice(Math.min(index, copy.length), 0, act)
          return copy
        })
      },
      onCommit: async () => {
        try {
          await deleteSignup(act.id)
        } catch {
          await loadAll(true)
        }
      },
    })
  }

  const handleCopyToken = (act: SignupActivityItem) => {
    const token = act.embedToken || `[[signup:${act.id}]]`
    navigator.clipboard?.writeText(token).catch(() => {})
    pushToast({
      tone: 'neutral',
      message: `已复制文章嵌入标记 ${token}`,
      detail: '粘贴到任意文章正文即可渲染交互式报名卡片，过展示期后自动隐藏',
    })
  }

  return (
    <div className="p-1 md:p-2">
      <CmsPageHeader
        title="报名与签到"
        desc="面向信众、居士、义工等各类身份的法会与寺务报名；支持名额上限、候补自动递补、现场签到、文章内嵌与过期隐藏。"
        actions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void navigate({ to: '/nl/simulator' })}
              className="rounded-[3px] border border-[#DCD3C1] bg-[#FBF8F1] px-3 py-1.5 text-[12.5px] text-[#3C4A41] hover:border-[#1C3A2C] hover:text-[#14201A] transition-colors whitespace-nowrap"
            >
              在 H5 模拟器中预览
            </button>
            <button
              type="button"
              onClick={() => {
                setEditing(null)
                setEditorOpen(true)
              }}
              className="inline-flex items-center gap-2 rounded-[3px] bg-[#1C3A2C] px-3.5 py-1.5 text-[12.5px] font-medium text-[#F7F3EA] hover:bg-[#14291F] transition-colors whitespace-nowrap"
            >
              <span>新建报名事项</span>
              <kbd className="font-mono text-[10.5px] opacity-75">N</kbd>
            </button>
          </div>
        }
      />

      {/* 四项平铺指标（发丝线分隔，无嵌套卡片与胶囊） */}
      <div className="mb-5 grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#DCD3C1] rounded-[4px] border border-[#DCD3C1] bg-[#FBF8F1]">
        <div className="px-5 py-3.5">
          <div className="text-[11.5px] text-[#6E7A72]">前台 H5 展示中</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono tabular-nums text-[24px] font-semibold text-[#14201A]">
              {metrics.visibleCount}
            </span>
            <span className="text-[12px] text-[#2F6B4F]">项有效</span>
          </div>
        </div>
        <div className="px-5 py-3.5">
          <div className="text-[11.5px] text-[#6E7A72]">累计正选报名</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono tabular-nums text-[24px] font-semibold text-[#14201A]">
              {metrics.totalConfirmed}
            </span>
            <span className="text-[12px] text-[#6E7A72]">人次</span>
          </div>
        </div>
        <div className="px-5 py-3.5">
          <div className="text-[11.5px] text-[#6E7A72]">候补排队中</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono tabular-nums text-[24px] font-semibold text-[#9C6B1F]">
              {metrics.totalWait}
            </span>
            <span className="text-[12px] text-[#6E7A72]">空位自动递补</span>
          </div>
        </div>
        <div className="px-5 py-3.5">
          <div className="text-[11.5px] text-[#6E7A72]">已过展示期隐藏</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono tabular-nums text-[24px] font-semibold text-[#6E7A72]">
              {metrics.expiredCount}
            </span>
            <span className="text-[12px] text-[#6E7A72]">前台与文章自动隐藏</span>
          </div>
        </div>
      </div>

      {/* 筛选与搜索栏 */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 rounded-[4px] border border-[#DCD3C1] bg-[#F1EBDD] p-1 overflow-x-auto">
          {(
            [
              ['all', `全部 ${items.length}`],
              ['visible', `展示中 ${metrics.visibleCount}`],
              ['full', '名额已满'],
              ['expired', `已过期隐藏 ${metrics.expiredCount}`],
              ['closed', '已截止 / 关闭'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`rounded-[3px] px-3 py-1 text-[12px] transition-colors whitespace-nowrap tabular-nums ${
                tab === key
                  ? 'bg-[#FBF8F1] text-[#14201A] font-medium shadow-[0_1px_2px_rgba(20,32,26,0.06)]'
                  : 'text-[#3C4A41] hover:text-[#14201A]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 flex-1 sm:flex-initial justify-end">
          <div className="relative w-full sm:w-[270px]">
            <input
              ref={searchRef}
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索事项、地点、身份或关联文章…"
              aria-label="搜索报名事项"
              className="w-full rounded-[3px] border border-[#DCD3C1] bg-[#FBF8F1] py-1.5 pl-3 pr-8 text-[12.5px] text-[#14201A] placeholder:text-[#9BA49D] focus:border-[#1C3A2C] focus:outline-none"
            />
            <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 font-mono text-[10.5px] text-[#9BA49D]">
              /
            </kbd>
          </div>
        </div>
      </div>

      {/* 错误边缘状态 */}
      {error && (
        <div
          role="alert"
          className="mb-4 flex items-center justify-between rounded-[4px] border border-[#B4472F]/35 bg-[#F6E6E0] px-4 py-3 text-[13px] text-[#B4472F]"
        >
          <span>加载报名列表失败：{error}</span>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="rounded-[3px] border border-[#B4472F] px-3 py-1 text-[12px] font-medium hover:bg-[#B4472F] hover:text-white transition-colors"
          >
            重试
          </button>
        </div>
      )}

      {/* 主列表容器（单层级纸本表格） */}
      <div className="rounded-[4px] border border-[#DCD3C1] bg-[#FBF8F1] overflow-hidden">
        {loading ? (
          <div className="divide-y divide-[#E9E2D2]" aria-label="加载报名事项中">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="flex items-center justify-between gap-4 px-5 py-4">
                <div className="space-y-2 flex-1">
                  <div className="h-4 w-56 animate-pulse rounded bg-[#EDE6D6]" />
                  <div className="h-3 w-80 animate-pulse rounded bg-[#F1EBDD]" />
                </div>
                <div className="h-8 w-44 animate-pulse rounded bg-[#EDE6D6]" />
              </div>
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <div className="font-serif text-[17px] font-semibold text-[#14201A]">
              {items.length === 0 ? '尚未创建任何报名事项' : '当前筛选下暂无匹配的报名事项'}
            </div>
            <p className="mt-1.5 text-[13px] text-[#6E7A72]">
              {items.length === 0
                ? '可以创建法会、精进共修、讲经共读或义工护持报名，并可嵌入任意法讯文章中。'
                : '试试切换其他状态标签或清空关键词。'}
            </p>
            <div className="mt-4 flex items-center justify-center gap-2">
              {(tab !== 'all' || search) && (
                <button
                  type="button"
                  onClick={() => {
                    setTab('all')
                    setSearch('')
                  }}
                  className="rounded-[3px] border border-[#DCD3C1] bg-white px-4 py-1.5 text-[12.5px] text-[#3C4A41] hover:bg-[#F1EBDD]"
                >
                  清除筛选
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setEditing(null)
                  setEditorOpen(true)
                }}
                className="rounded-[3px] bg-[#1C3A2C] px-4 py-1.5 text-[12.5px] font-medium text-[#F7F3EA] hover:bg-[#14291F]"
              >
                新建报名事项
              </button>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-[#E9E2D2]">
            {filtered.map((act, idx) => {
              const st = describeActivityStatus(act)
              const activeRow = idx === selectedIndex
              return (
                <div
                  key={act.id}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  className={`flex flex-col lg:flex-row lg:items-center justify-between gap-4 px-5 py-4 transition-colors ${
                    activeRow ? 'bg-[#F7F3EA]' : 'hover:bg-[#F7F3EA]/60'
                  } ${act.stats.isExpiredDisplay ? 'opacity-80' : ''}`}
                >
                  {/* 左侧：什么事 / 什么时间 / 什么地方 / 身份 / 嵌入文章 */}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                      <button
                        type="button"
                        onClick={() => setRosterActivity(act)}
                        className="text-left font-serif text-[16px] font-semibold text-[#14201A] hover:text-[#B4472F] transition-colors"
                      >
                        {act.title}
                      </button>
                      <span className="text-[12px] font-medium" style={{ color: st.color }}>
                        {st.label}
                      </span>
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] text-[#3C4A41]">
                      <span>{ACTIVITY_TYPE_LABELS[act.activityType]}</span>
                      <span aria-hidden="true" className="text-[#C2B7A3]">·</span>
                      <span>{act.timeNote || formatDateShort(act.startAt)}</span>
                      <span aria-hidden="true" className="text-[#C2B7A3]">·</span>
                      <span>{act.location}</span>
                      <span aria-hidden="true" className="text-[#C2B7A3]">·</span>
                      <span className="text-[#6E7A72]">身份：{act.participantRoles.join(' / ')}</span>
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-[#6E7A72]">
                      <span>{st.explanation}</span>
                      <span aria-hidden="true" className="text-[#C2B7A3]">·</span>
                      <span className="font-mono tabular-nums">
                        报名截止 {formatDateShort(act.signupDeadline)} / 展示至 {formatDateShort(act.displayUntil)}
                      </span>
                      {act.articleTitle && (
                        <>
                          <span aria-hidden="true" className="text-[#C2B7A3]">·</span>
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewArticle({
                                kind: act.articleKind || 'nl_article',
                                id: act.articleLegacyId || act.articleId,
                                title: act.articleTitle,
                              })
                            }
                            className="text-[#1C3A2C] underline-offset-2 hover:underline"
                          >
                            已嵌入《{act.articleTitle}》
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* 右侧：等宽数字统计 + 单行操作组 */}
                  <div className="flex flex-wrap items-center justify-between lg:justify-end gap-4 shrink-0">
                    <div className="flex items-center gap-4 text-right font-mono tabular-nums">
                      <div>
                        <div className="text-[14px] font-semibold text-[#14201A]">
                          {act.stats.confirmedCount}
                          <span className="text-[11.5px] font-normal text-[#6E7A72]">
                            {act.capacity > 0 ? `/${act.capacity}` : ' (不限)'}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#6E7A72] font-sans">正选</div>
                      </div>
                      <div>
                        <div className="text-[14px] font-semibold text-[#9C6B1F]">
                          {act.stats.waitlistedCount}
                        </div>
                        <div className="text-[11px] text-[#6E7A72] font-sans">候补</div>
                      </div>
                      <div>
                        <div className="text-[14px] font-semibold text-[#2F6B4F]">
                          {act.stats.checkedInCount}
                        </div>
                        <div className="text-[11px] text-[#6E7A72] font-sans">已签</div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setRosterActivity(act)}
                        className="rounded-[3px] bg-[#1C3A2C] px-3 py-1.5 text-[12px] font-medium text-[#F7F3EA] hover:bg-[#14291F] whitespace-nowrap"
                      >
                        名单与签到
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditing(act)
                          setEditorOpen(true)
                        }}
                        className="rounded-[3px] border border-[#DCD3C1] bg-white px-2.5 py-1.5 text-[12px] text-[#3C4A41] hover:border-[#1C3A2C] whitespace-nowrap"
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCopyToken(act)}
                        className="rounded-[3px] border border-[#DCD3C1] bg-white px-2.5 py-1.5 text-[12px] text-[#3C4A41] hover:border-[#1C3A2C] whitespace-nowrap"
                        title={`复制嵌入代码 ${act.embedToken}`}
                      >
                        嵌入码
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleToggleDisplayExpiry(act)}
                        className="rounded-[3px] border border-[#DCD3C1] bg-white px-2.5 py-1.5 text-[12px] text-[#6E7A72] hover:border-[#9C6B1F] hover:text-[#9C6B1F] whitespace-nowrap"
                      >
                        {act.stats.isExpiredDisplay ? '恢复展示' : '设为过期'}
                      </button>
                      <button
                        type="button"
                        aria-label={`删除 ${act.title}`}
                        onClick={() => handleDeleteOptimistic(act)}
                        className="rounded-[3px] border border-transparent px-2 py-1.5 text-[12px] text-[#6E7A72] hover:border-[#B4472F]/40 hover:text-[#B4472F] whitespace-nowrap"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* 底部键盘引导条（静默自解释） */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[#6E7A72]">
        <span>键盘操作：J / K 选行 · Enter 打开名单与核销 · E 编辑 · N 新建 · / 搜索 · ⌘K 全局指令 · ⌘Z 撤销</span>
        <span className="font-mono tabular-nums">共 {filtered.length} / {items.length} 项</span>
      </div>

      {/* 创建 / 编辑弹窗 */}
      <SignupEditorModal
        open={editorOpen}
        editing={editing}
        articles={articles}
        saving={saving}
        onClose={() => {
          setEditorOpen(false)
          setEditing(null)
        }}
        onSubmit={handleSaveModal}
      />

      {/* 右侧名单与核销抽屉（空间连续性） */}
      <SignupRosterDrawer
        activity={rosterActivity}
        onClose={() => setRosterActivity(null)}
        onChanged={() => void loadAll(true)}
        onEditActivity={(act) => {
          setRosterActivity(null)
          setEditing(act)
          setEditorOpen(true)
        }}
      />

      {/* 文章内嵌报名实时预览弹窗（验证过期隐藏与正文卡片，不跳转离开当前页） */}
      {previewArticle &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`文章内嵌预览：${previewArticle.title}`}
            className="fixed inset-0 z-[85] flex items-center justify-center bg-[#14201A]/45 p-4 backdrop-blur-[2px]"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setPreviewArticle(null)
            }}
          >
            <div className="flex h-[84vh] w-full max-w-[780px] flex-col overflow-hidden rounded-[6px] border border-[#DCD3C1] bg-[#FBF8F1] shadow-2xl">
              <div className="flex items-center justify-between border-b border-[#E9E2D2] px-5 py-3">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-semibold text-[#14201A] truncate">
                    文章嵌入预览 · 《{previewArticle.title}》
                  </div>
                  <div className="text-[11.5px] text-[#6E7A72]">
                    仅展示未过「展示截止时间」的关联报名卡片，过期事项已自动过滤
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewArticle(null)}
                  className="rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-1 text-[12px] text-[#3C4A41] hover:bg-[#F1EBDD] whitespace-nowrap shrink-0"
                >
                  关闭
                </button>
              </div>
              <iframe
                title={`文章预览 ${previewArticle.title}`}
                src={`/article.html?kind=${encodeURIComponent(previewArticle.kind)}&id=${encodeURIComponent(previewArticle.id)}`}
                className="flex-1 w-full border-0 bg-[#F7F4EF]"
              />
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}
