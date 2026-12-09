import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ACTIVITY_TYPE_LABELS,
  type ActivityStatus,
  type ActivityType,
  type SignupActivityItem,
  type SignupActivityPayload,
} from '../../api/signups'

export interface ArticleOption {
  id: string
  kind: string
  title: string
}

interface SignupEditorModalProps {
  open: boolean
  editing: SignupActivityItem | null
  articles: ArticleOption[]
  saving: boolean
  onClose: () => void
  onSubmit: (payload: SignupActivityPayload, appendEmbedToken: boolean) => Promise<void>
}

const DEFAULT_ROLES = ['信众', '居士', '义工', '护法', '家属']

const INTENT_PRESETS: Array<{
  key: string
  label: string
  hint: string
  patch: Partial<SignupActivityPayload>
}> = [
  {
    key: 'fahui',
    label: '法会报名',
    hint: '面向信众与护法，限额并开放候补',
    patch: {
      activityType: 'fahui',
      location: '南岭禅寺 · 大雄宝殿',
      participantRoles: ['信众', '居士', '护法', '义工'],
      capacity: 120,
      waitlistEnabled: true,
      waitlistCapacity: 30,
      autoPromote: true,
    },
  },
  {
    key: 'practice',
    label: '精进共修',
    hint: '小班人数上限，取消后自动候补转正',
    patch: {
      activityType: 'practice',
      location: '南岭禅寺 · 禅堂',
      participantRoles: ['信众', '居士'],
      capacity: 30,
      waitlistEnabled: true,
      waitlistCapacity: 15,
      autoPromote: true,
    },
  },
  {
    key: 'lecture',
    label: '讲经 / 共读',
    hint: '适合嵌入法讯文章内的报名卡片',
    patch: {
      activityType: 'lecture',
      location: '藏经楼 · 阅经堂',
      participantRoles: ['信众', '居士'],
      capacity: 40,
      waitlistEnabled: true,
      waitlistCapacity: 10,
      autoPromote: true,
    },
  },
  {
    key: 'volunteer',
    label: '义工护持',
    hint: '斋堂、客堂、法会现场护持招募',
    patch: {
      activityType: 'volunteer',
      location: '客堂报到处',
      participantRoles: ['义工', '护法'],
      capacity: 20,
      waitlistEnabled: true,
      waitlistCapacity: 10,
      autoPromote: true,
    },
  },
]

function toLocalInputValue(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function fromLocalInputValue(localStr: string): string {
  if (!localStr) return ''
  const d = new Date(localStr)
  return Number.isNaN(d.getTime()) ? '' : d.toISOString()
}

function offsetLocalInput(days: number, hour = 20): string {
  const d = new Date(Date.now() + days * 24 * 60 * 60 * 1000)
  d.setHours(hour, 0, 0, 0)
  return toLocalInputValue(d.toISOString())
}

function createEmptyForm(): SignupActivityPayload {
  return {
    title: '',
    activityType: 'fahui',
    summary: '',
    startAt: fromLocalInputValue(offsetLocalInput(5, 9)),
    endAt: fromLocalInputValue(offsetLocalInput(5, 16)),
    timeNote: '',
    location: '南岭禅寺 · 大雄宝殿',
    participantRoles: ['信众', '居士', '义工'],
    signupDeadline: fromLocalInputValue(offsetLocalInput(4, 18)),
    displayUntil: fromLocalInputValue(offsetLocalInput(7, 23)),
    capacity: 60,
    waitlistEnabled: true,
    waitlistCapacity: 20,
    autoPromote: true,
    articleId: '',
    embedPosition: 'both',
    status: 'open',
  }
}

export function SignupEditorModal({
  open,
  editing,
  articles,
  saving,
  onClose,
  onSubmit,
}: SignupEditorModalProps) {
  const [form, setForm] = useState<SignupActivityPayload>(createEmptyForm)
  const [customRole, setCustomRole] = useState('')
  const [showRules, setShowRules] = useState(false)
  const [showEmbed, setShowEmbed] = useState(false)
  const [appendToken, setAppendToken] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setError('')
    setCustomRole('')
    if (editing) {
      setForm({
        title: editing.title,
        activityType: editing.activityType,
        summary: editing.summary,
        startAt: editing.startAt,
        endAt: editing.endAt,
        timeNote: editing.timeNote,
        location: editing.location,
        participantRoles: editing.participantRoles.length ? [...editing.participantRoles] : ['信众'],
        signupDeadline: editing.signupDeadline,
        displayUntil: editing.displayUntil,
        capacity: editing.capacity,
        waitlistEnabled: editing.waitlistEnabled,
        waitlistCapacity: editing.waitlistCapacity,
        autoPromote: editing.autoPromote,
        articleId: editing.articleId,
        embedPosition: editing.embedPosition,
        status: editing.status,
      })
      setShowRules(true)
      setShowEmbed(Boolean(editing.articleId))
      setAppendToken(false)
    } else {
      setForm(createEmptyForm())
      setShowRules(false)
      setShowEmbed(false)
      setAppendToken(true)
    }
  }, [open, editing])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void handleSubmit()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (!open) return null

  const toggleRole = (role: string) => {
    setForm((prev) => {
      const exists = prev.participantRoles.includes(role)
      if (exists && prev.participantRoles.length === 1) return prev
      return {
        ...prev,
        participantRoles: exists
          ? prev.participantRoles.filter((r) => r !== role)
          : [...prev.participantRoles, role],
      }
    })
  }

  const addCustomRole = () => {
    const val = customRole.trim()
    if (!val) return
    if (!form.participantRoles.includes(val)) {
      setForm((prev) => ({ ...prev, participantRoles: [...prev.participantRoles, val] }))
    }
    setCustomRole('')
  }

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault()
    if (!form.title.trim()) {
      setError('请先填写「什么事」（报名事项名称）')
      return
    }
    if (!form.location.trim()) {
      setError('请填写「什么地方」（活动或集合地点）')
      return
    }
    setError('')
    try {
      await onSubmit(form, appendToken && Boolean(form.articleId))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const rulesSummary = [
    form.capacity > 0 ? `限 ${form.capacity} 人` : '不限人数',
    form.waitlistEnabled
      ? `开放候补${form.waitlistCapacity > 0 ? `(${form.waitlistCapacity}人)` : ''}${form.autoPromote ? ' · 自动转正' : ''}`
      : '不设候补',
    form.displayUntil
      ? `展至 ${form.displayUntil.slice(0, 10)}`
      : '长期展示',
  ].join(' · ')

  const linkedArticle = articles.find((a) => a.id === form.articleId)

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={editing ? '编辑报名事项' : '新建报名事项'}
      className="fixed inset-0 z-[80] flex items-center justify-center bg-[#14201A]/45 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="flex max-h-[88vh] w-full max-w-[660px] flex-col overflow-hidden rounded-[6px] border border-[#DCD3C1] bg-[#FBF8F1] text-[#14201A] shadow-2xl"
      >
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[#E9E2D2] px-6 py-4">
          <div>
            <h2 className="font-serif text-[19px] font-semibold tracking-[0.03em] text-[#14201A]">
              {editing ? '编辑报名事项' : '新建报名事项'}
            </h2>
            <p className="mt-0.5 text-[12.5px] text-[#6E7A72]">
              抽象为「什么事 · 什么时间 · 什么地方 · 谁来参与」，可独立发布或内嵌到文章中。
            </p>
          </div>
          <button
            type="button"
            aria-label="关闭窗口"
            onClick={onClose}
            className="rounded-[3px] px-2 py-1 text-[18px] leading-none text-[#6E7A72] hover:bg-[#F1EBDD] hover:text-[#14201A]"
          >
            ×
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {/* 意图驱动：新建时提供场景预设 */}
          {!editing && (
            <div>
              <div className="mb-2 text-[12px] font-medium text-[#6E7A72]">按场景快速预填</div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {INTENT_PRESETS.map((p) => {
                  const active = form.activityType === p.patch.activityType
                  return (
                    <button
                      key={p.key}
                      type="button"
                      onClick={() => setForm((prev) => ({ ...prev, ...p.patch }))}
                      className={`rounded-[4px] border px-3 py-2 text-left transition-colors ${
                        active
                          ? 'border-[#1C3A2C] bg-[#E7EFE6] text-[#14201A]'
                          : 'border-[#DCD3C1] bg-[#F7F3EA] text-[#3C4A41] hover:border-[#9BA49D]'
                      }`}
                    >
                      <div className="text-[12.5px] font-medium">{p.label}</div>
                      <div className="mt-0.5 text-[11px] text-[#6E7A72] line-clamp-1">{p.hint}</div>
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {/* 核心四要素：自解释 */}
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label htmlFor="signup-title" className="block text-[12.5px] font-medium text-[#14201A] mb-1">
                  什么事（事项名称）<span className="text-[#B4472F]"> *</span>
                </label>
                <input
                  id="signup-title"
                  type="text"
                  required
                  value={form.title}
                  onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
                  placeholder="例如：农历四月初八浴佛节祈福法会"
                  className="w-full rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-2 text-[13.5px] focus:border-[#1C3A2C] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="signup-type" className="block text-[12.5px] font-medium text-[#14201A] mb-1">
                  事项类别
                </label>
                <select
                  id="signup-type"
                  value={form.activityType}
                  onChange={(e) => setForm((p) => ({ ...p, activityType: e.target.value as ActivityType }))}
                  className="w-full rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-2 text-[13.5px] focus:border-[#1C3A2C] focus:outline-none"
                >
                  {(Object.keys(ACTIVITY_TYPE_LABELS) as ActivityType[]).map((k) => (
                    <option key={k} value={k}>
                      {ACTIVITY_TYPE_LABELS[k]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="signup-timenote" className="block text-[12.5px] font-medium text-[#14201A] mb-1">
                  什么时间（对外展示文案）
                </label>
                <input
                  id="signup-timenote"
                  type="text"
                  value={form.timeNote}
                  onChange={(e) => setForm((p) => ({ ...p, timeNote: e.target.value }))}
                  placeholder="如：农历四月初八 上午 09:00 起香"
                  className="w-full rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-2 text-[13.5px] focus:border-[#1C3A2C] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="signup-location" className="block text-[12.5px] font-medium text-[#14201A] mb-1">
                  什么地方（集合 / 举办地点）<span className="text-[#B4472F]"> *</span>
                </label>
                <input
                  id="signup-location"
                  type="text"
                  required
                  value={form.location}
                  onChange={(e) => setForm((p) => ({ ...p, location: e.target.value }))}
                  placeholder="如：南岭禅寺 · 大雄宝殿"
                  className="w-full rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-2 text-[13.5px] focus:border-[#1C3A2C] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <span className="block text-[12.5px] font-medium text-[#14201A] mb-1.5">
                允许报名身份（不限于义工，可多选或新增）
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {[...new Set([...DEFAULT_ROLES, ...form.participantRoles])].map((role) => {
                  const selected = form.participantRoles.includes(role)
                  return (
                    <button
                      key={role}
                      type="button"
                      onClick={() => toggleRole(role)}
                      aria-pressed={selected}
                      className={`rounded-[3px] border px-2.5 py-1 text-[12.5px] transition-colors whitespace-nowrap ${
                        selected
                          ? 'border-[#1C3A2C] bg-[#1C3A2C] text-[#F7F3EA]'
                          : 'border-[#DCD3C1] bg-white text-[#3C4A41] hover:border-[#1C3A2C]'
                      }`}
                    >
                      {role}
                    </button>
                  )
                })}
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    value={customRole}
                    onChange={(e) => setCustomRole(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        addCustomRole()
                      }
                    }}
                    placeholder="自定义身份…"
                    aria-label="自定义参与身份"
                    className="w-[110px] rounded-[3px] border border-[#DCD3C1] bg-white px-2 py-1 text-[12px] focus:border-[#1C3A2C] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={addCustomRole}
                    className="rounded-[3px] border border-[#DCD3C1] bg-[#F7F3EA] px-2 py-1 text-[12px] text-[#3C4A41] hover:bg-[#EDE6D6]"
                  >
                    添加
                  </button>
                </div>
              </div>
            </div>

            <div>
              <label htmlFor="signup-summary" className="block text-[12.5px] font-medium text-[#14201A] mb-1">
                事项说明（对报名者展示）
              </label>
              <textarea
                id="signup-summary"
                rows={2}
                value={form.summary}
                onChange={(e) => setForm((p) => ({ ...p, summary: e.target.value }))}
                placeholder="简述活动流程、着装或素斋安排…"
                className="w-full rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-2 text-[13px] focus:border-[#1C3A2C] focus:outline-none"
              />
            </div>
          </div>

          {/* 渐进式披露 1：名额、候补与展示时限 */}
          <div className="border-t border-[#E9E2D2] pt-3">
            <button
              type="button"
              aria-expanded={showRules}
              onClick={() => setShowRules((v) => !v)}
              className="flex w-full items-center justify-between py-1 text-left"
            >
              <div className="min-w-0 pr-3">
                <span className="text-[13px] font-medium text-[#14201A]">名额限制、候补名单与过期自动隐藏</span>
                <span className="ml-2 text-[12px] text-[#6E7A72] font-mono tabular-nums">{rulesSummary}</span>
              </div>
              <span className="text-[12px] text-[#6E7A72] whitespace-nowrap shrink-0">{showRules ? '收起' : '展开设置'}</span>
            </button>

            {showRules && (
              <div className="mt-3 space-y-4 rounded-[4px] border border-[#E9E2D2] bg-[#F7F3EA]/70 p-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label htmlFor="signup-cap" className="block text-[12px] font-medium text-[#14201A] mb-1">
                      参加人数上限（0 = 不限）
                    </label>
                    <input
                      id="signup-cap"
                      type="number"
                      min={0}
                      value={form.capacity}
                      onChange={(e) => setForm((p) => ({ ...p, capacity: Math.max(0, Number(e.target.value) || 0) }))}
                      className="w-full rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-1.5 font-mono tabular-nums text-[13px]"
                    />
                  </div>
                  <div>
                    <label htmlFor="signup-status" className="block text-[12px] font-medium text-[#14201A] mb-1">
                      报名开关
                    </label>
                    <select
                      id="signup-status"
                      value={form.status}
                      onChange={(e) => setForm((p) => ({ ...p, status: e.target.value as ActivityStatus }))}
                      className="w-full rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-1.5 text-[13px]"
                    >
                      <option value="open">开放报名</option>
                      <option value="closed">停止报名（仅展示）</option>
                      <option value="draft">草稿（前台不显示）</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="signup-wcap" className="block text-[12px] font-medium text-[#14201A] mb-1">
                      候补上限（0 = 不限）
                    </label>
                    <input
                      id="signup-wcap"
                      type="number"
                      min={0}
                      disabled={!form.waitlistEnabled}
                      value={form.waitlistCapacity}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, waitlistCapacity: Math.max(0, Number(e.target.value) || 0) }))
                      }
                      className="w-full rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-1.5 font-mono tabular-nums text-[13px] disabled:opacity-50"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-5 text-[12.5px]">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.waitlistEnabled}
                      onChange={(e) => setForm((p) => ({ ...p, waitlistEnabled: e.target.checked }))}
                    />
                    <span>名额满后开启候补名单</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!form.waitlistEnabled}
                      checked={form.autoPromote}
                      onChange={(e) => setForm((p) => ({ ...p, autoPromote: e.target.checked }))}
                    />
                    <span>有人取消时，顺位候补自动转正</span>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div>
                    <label htmlFor="signup-deadline" className="block text-[12px] font-medium text-[#14201A] mb-1">
                      报名截止时间
                    </label>
                    <input
                      id="signup-deadline"
                      type="datetime-local"
                      value={toLocalInputValue(form.signupDeadline)}
                      onChange={(e) => setForm((p) => ({ ...p, signupDeadline: fromLocalInputValue(e.target.value) }))}
                      className="w-full rounded-[3px] border border-[#DCD3C1] bg-white px-2.5 py-1.5 font-mono text-[12.5px]"
                    />
                    <div className="mt-1 text-[11px] text-[#6E7A72]">过截止时间后卡片仍可显示，但不可提交新报名</div>
                  </div>
                  <div>
                    <label htmlFor="signup-display-until" className="block text-[12px] font-medium text-[#14201A] mb-1">
                      展示截止时间（过期自动隐藏）
                    </label>
                    <input
                      id="signup-display-until"
                      type="datetime-local"
                      value={toLocalInputValue(form.displayUntil)}
                      onChange={(e) => setForm((p) => ({ ...p, displayUntil: fromLocalInputValue(e.target.value) }))}
                      className="w-full rounded-[3px] border border-[#DCD3C1] bg-white px-2.5 py-1.5 font-mono text-[12.5px]"
                    />
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setForm((p) => ({ ...p, displayUntil: '' }))}
                        className="text-[#1C3A2C] underline-offset-2 hover:underline"
                      >
                        长期展示
                      </button>
                      <span className="text-[#DCD3C1]">·</span>
                      <button
                        type="button"
                        onClick={() => setForm((p) => ({ ...p, displayUntil: fromLocalInputValue(offsetLocalInput(7, 23)) }))}
                        className="text-[#1C3A2C] underline-offset-2 hover:underline"
                      >
                        7天后隐藏
                      </button>
                      <span className="text-[#DCD3C1]">·</span>
                      <button
                        type="button"
                        onClick={() => setForm((p) => ({ ...p, displayUntil: fromLocalInputValue(offsetLocalInput(-1, 12)) }))}
                        className="text-[#B4472F] underline-offset-2 hover:underline"
                      >
                        设为已过期（立即隐藏）
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 渐进式披露 2：嵌入文章 */}
          <div className="border-t border-[#E9E2D2] pt-3">
            <button
              type="button"
              aria-expanded={showEmbed}
              onClick={() => setShowEmbed((v) => !v)}
              className="flex w-full items-center justify-between py-1 text-left"
            >
              <div className="min-w-0 pr-3">
                <span className="text-[13px] font-medium text-[#14201A]">嵌入到文章中显示</span>
                <span className="ml-2 text-[12px] text-[#6E7A72]">
                  {linkedArticle ? `已关联《${linkedArticle.title}》` : '未关联文章（仅在 H5 报名列表显示）'}
                </span>
              </div>
              <span className="text-[12px] text-[#6E7A72] whitespace-nowrap shrink-0">{showEmbed ? '收起' : '选择文章'}</span>
            </button>

            {showEmbed && (
              <div className="mt-3 space-y-3 rounded-[4px] border border-[#E9E2D2] bg-[#F7F3EA]/70 p-4">
                <div>
                  <label htmlFor="signup-article" className="block text-[12px] font-medium text-[#14201A] mb-1">
                    关联文章（过期后文章内的报名卡片也会自动隐藏）
                  </label>
                  <select
                    id="signup-article"
                    value={form.articleId}
                    onChange={(e) => setForm((p) => ({ ...p, articleId: e.target.value }))}
                    className="w-full rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-2 text-[13px]"
                  >
                    <option value="">不关联特定文章</option>
                    {articles.map((a) => (
                      <option key={a.id} value={a.id}>
                        [{a.kind === 'nl_event' ? '法会' : '法讯'}] {a.title}
                      </option>
                    ))}
                  </select>
                </div>
                {form.articleId && (
                  <label className="inline-flex items-center gap-2 text-[12.5px] text-[#3C4A41] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={appendToken}
                      onChange={(e) => setAppendToken(e.target.checked)}
                    />
                    <span>保存时自动向文章正文追加内嵌占位符（也可随时复制到正文任意段落）</span>
                  </label>
                )}
              </div>
            )}
          </div>

          {error && (
            <div role="alert" className="rounded-[3px] border border-[#B4472F]/30 bg-[#F6E6E0] px-3 py-2 text-[12.5px] text-[#B4472F]">
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-[#E9E2D2] bg-[#F7F3EA] px-6 py-3.5">
          <span className="text-[11.5px] text-[#6E7A72]">快捷键：⌘S 保存 · Esc 取消</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-[3px] border border-[#DCD3C1] bg-white px-4 py-1.5 text-[13px] text-[#3C4A41] hover:bg-[#F1EBDD]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-[3px] bg-[#1C3A2C] px-4 py-1.5 text-[13px] font-medium text-[#F7F3EA] hover:bg-[#14291F] disabled:opacity-50"
            >
              {saving ? '保存中…' : editing ? '保存修改' : '发布报名事项'}
            </button>
          </div>
        </div>
      </form>
    </div>,
    document.body,
  )
}
