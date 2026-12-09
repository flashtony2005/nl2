import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  cancelRegistrationApi,
  checkinByCode,
  listRegistrations,
  promoteRegistrationApi,
  restoreRegistrationApi,
  type RegistrationStatus,
  type SignupActivityItem,
  type SignupRegistrationItem,
} from '../../api/signups'
import { useUndoToast } from '../../store/undo'

interface SignupRosterDrawerProps {
  activity: SignupActivityItem | null
  onClose: () => void
  onChanged: () => void
  onEditActivity: (act: SignupActivityItem) => void
}

type RosterTab = 'all' | 'confirmed' | 'waitlisted' | 'checked_in' | 'cancelled'

const STATUS_META: Record<RegistrationStatus, { label: string; color: string }> = {
  confirmed: { label: '正选', color: '#1C3A2C' },
  checked_in: { label: '已签到', color: '#2F6B4F' },
  waitlisted: { label: '候补中', color: '#9C6B1F' },
  cancelled: { label: '已取消', color: '#9BA49D' },
}

export function SignupRosterDrawer({
  activity,
  onClose,
  onChanged,
  onEditActivity,
}: SignupRosterDrawerProps) {
  const pushToast = useUndoToast((s) => s.push)
  const [registrations, setRegistrations] = useState<SignupRegistrationItem[]>([])
  const [detailActivity, setDetailActivity] = useState<SignupActivityItem | null>(activity)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<RosterTab>('all')
  const [checkinInput, setCheckinInput] = useState('')
  const [checkinBusy, setCheckinBusy] = useState(false)
  const [checkinError, setCheckinError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const loadRoster = async (actId: string) => {
    setLoading(true)
    setError('')
    try {
      const data = await listRegistrations(actId)
      setDetailActivity(data.activity)
      setRegistrations(data.registrations)
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载报名名单失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!activity) return
    setDetailActivity(activity)
    setTab('all')
    setCheckinInput('')
    setCheckinError('')
    void loadRoster(activity.id)
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [activity?.id])

  useEffect(() => {
    if (!activity) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [activity, onClose])

  const counts = useMemo(() => {
    const c = { all: registrations.length, confirmed: 0, waitlisted: 0, checked_in: 0, cancelled: 0 }
    for (const r of registrations) {
      c[r.status] += 1
    }
    return c
  }, [registrations])

  const filtered = useMemo(() => {
    if (tab === 'all') return registrations
    return registrations.filter((r) => r.status === tab)
  }, [registrations, tab])

  const waitlistRankMap = useMemo(() => {
    const queue = registrations
      .filter((r) => r.status === 'waitlisted')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    return new Map(queue.map((r, i) => [r.id, i + 1]))
  }, [registrations])

  if (!activity) return null
  const current = detailActivity ?? activity

  // 乐观更新 + 核销签到
  const handleQuickCheckin = async (codeOrId: string, labelName?: string) => {
    const key = codeOrId.trim()
    if (!key) {
      setCheckinError('请输入 6 位核销码（如 NL2046）或报名手机号')
      return
    }
    setCheckinBusy(true)
    setCheckinError('')

    const prevList = registrations
    const match = registrations.find(
      (r) =>
        r.id === key ||
        r.checkinCode.toUpperCase() === key.toUpperCase() ||
        r.phone === key,
    )
    if (match && match.status === 'confirmed') {
      setRegistrations((list) =>
        list.map((r) => (r.id === match.id ? { ...r, status: 'checked_in', checkedInAt: new Date().toISOString() } : r)),
      )
    }

    try {
      const updated = await checkinByCode(current.id, key)
      setRegistrations((list) => list.map((r) => (r.id === updated.id ? updated : r)))
      setCheckinInput('')
      onChanged()
      pushToast({
        tone: 'success',
        message: `已完成签到：${labelName ?? updated.name}`,
        detail: `${updated.roleLabel} · 核销码 ${updated.checkinCode}`,
      })
    } catch (err) {
      setRegistrations(prevList)
      setCheckinError(err instanceof Error ? err.message : '签到失败')
    } finally {
      setCheckinBusy(false)
    }
  }

  // 乐观更新：手动候补转正
  const handlePromote = async (reg: SignupRegistrationItem) => {
    const prevList = registrations
    setRegistrations((list) => list.map((r) => (r.id === reg.id ? { ...r, status: 'confirmed' } : r)))
    try {
      await promoteRegistrationApi(reg.id)
      onChanged()
      pushToast({
        tone: 'success',
        message: `已将「${reg.name}」从候补转为正选`,
        detail: '现在可以凭核销码直接现场签到',
        onUndo: async () => {
          setRegistrations((list) => list.map((r) => (r.id === reg.id ? { ...r, status: 'waitlisted' } : r)))
          await restoreRegistrationApi(reg.id, 'waitlisted')
          onChanged()
        },
      })
    } catch (err) {
      setRegistrations(prevList)
      pushToast({ tone: 'error', message: err instanceof Error ? err.message : '转正失败' })
    }
  }

  // 乐观更新 + 撤销优于确认：取消报名（支持自动递补且一键双回滚！）
  const handleCancel = async (reg: SignupRegistrationItem) => {
    const previousStatus = reg.status
    const prevList = registrations

    // 预测自动转正对象
    const wasConfirmed = reg.status === 'confirmed' || reg.status === 'checked_in'
    const nextWait = wasConfirmed && current.autoPromote
      ? registrations
          .filter((r) => r.status === 'waitlisted' && r.id !== reg.id)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0] ?? null
      : null

    // 立即乐观更新 UI
    setRegistrations((list) =>
      list.map((r) => {
        if (r.id === reg.id) return { ...r, status: 'cancelled' }
        if (nextWait && r.id === nextWait.id) return { ...r, status: 'confirmed' }
        return r
      }),
    )

    try {
      const res = await cancelRegistrationApi(reg.id)
      const promoted = res.promoted
      setRegistrations((list) =>
        list.map((r) => {
          if (r.id === res.registration.id) return res.registration
          if (promoted && r.id === promoted.id) return promoted
          return r
        }),
      )
      onChanged()

      pushToast({
        tone: 'warn',
        message: `已取消「${reg.name}」的报名`,
        detail: promoted
          ? `已自动将顺位候补「${promoted.name}」转为正选`
          : '可随时在 6 秒内按 ⌘Z 撤销',
        onUndo: async () => {
          setRegistrations(prevList)
          await restoreRegistrationApi(reg.id, previousStatus, promoted?.id ?? null)
          await loadRoster(current.id)
          onChanged()
        },
      })
    } catch (err) {
      setRegistrations(prevList)
      pushToast({ tone: 'error', message: err instanceof Error ? err.message : '取消失败' })
    }
  }

  const liveConfirmed = registrations
    .filter((r) => r.status === 'confirmed' || r.status === 'checked_in')
    .reduce((sum, r) => sum + (r.attendeeCount || 1), 0)
  const liveWait = registrations
    .filter((r) => r.status === 'waitlisted')
    .reduce((sum, r) => sum + (r.attendeeCount || 1), 0)
  const liveCheckedIn = registrations
    .filter((r) => r.status === 'checked_in')
    .reduce((sum, r) => sum + (r.attendeeCount || 1), 0)

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${current.title} 名单与核销`}
      className="fixed inset-0 z-[75] flex justify-end bg-[#14201A]/30 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="flex h-full w-full max-w-[540px] flex-col border-l border-[#DCD3C1] bg-[#FBF8F1] text-[#14201A] shadow-2xl">
        {/* Drawer Header */}
        <div className="border-b border-[#E9E2D2] px-6 py-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11.5px] text-[#6E7A72]">
                名单与现场核销 · {current.location}
              </div>
              <h2 className="mt-0.5 font-serif text-[18px] font-semibold text-[#14201A] leading-snug">
                {current.title}
              </h2>
              <div className="mt-1 text-[12px] text-[#6E7A72]">
                {current.timeNote || '未填时间备注'} · 身份：{current.participantRoles.join(' / ')}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => onEditActivity(current)}
                className="rounded-[3px] border border-[#DCD3C1] bg-white px-2.5 py-1 text-[12px] text-[#3C4A41] hover:border-[#1C3A2C]"
              >
                编辑规则
              </button>
              <button
                type="button"
                aria-label="关闭抽屉"
                onClick={onClose}
                className="rounded-[3px] px-2 py-1 text-[18px] leading-none text-[#6E7A72] hover:bg-[#F1EBDD]"
              >
                ×
              </button>
            </div>
          </div>

          {/* 3-metric inline tabular bar */}
          <div className="mt-4 grid grid-cols-3 divide-x divide-[#E9E2D2] rounded-[4px] border border-[#E9E2D2] bg-[#F7F3EA] py-2.5 text-center">
            <div>
              <div className="font-mono tabular-nums text-[18px] font-semibold text-[#14201A]">
                {liveConfirmed}
                {current.capacity > 0 && (
                  <span className="text-[12px] font-normal text-[#6E7A72]"> / {current.capacity}</span>
                )}
              </div>
              <div className="text-[11px] text-[#6E7A72]">正选人数</div>
            </div>
            <div>
              <div className="font-mono tabular-nums text-[18px] font-semibold text-[#9C6B1F]">
                {liveWait}
              </div>
              <div className="text-[11px] text-[#6E7A72]">候补排队</div>
            </div>
            <div>
              <div className="font-mono tabular-nums text-[18px] font-semibold text-[#2F6B4F]">
                {liveCheckedIn}
              </div>
              <div className="text-[11px] text-[#6E7A72]">已签到</div>
            </div>
          </div>

          {/* 意图驱动：现场快速核销输入 */}
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void handleQuickCheckin(checkinInput)
            }}
            className="mt-3 flex gap-2"
          >
            <input
              ref={inputRef}
              type="text"
              value={checkinInput}
              onChange={(e) => {
                setCheckinInput(e.target.value)
                if (checkinError) setCheckinError('')
              }}
              placeholder="输入核销码（如 NL2046）或手机号，回车签到…"
              aria-label="快速核销签到输入框"
              className="flex-1 rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-2 font-mono text-[13px] focus:border-[#1C3A2C] focus:outline-none"
            />
            <button
              type="submit"
              disabled={checkinBusy}
              className="rounded-[3px] bg-[#1C3A2C] px-4 py-2 text-[12.5px] font-medium text-[#F7F3EA] hover:bg-[#14291F] disabled:opacity-50 whitespace-nowrap"
            >
              {checkinBusy ? '核销中…' : '核销签到'}
            </button>
          </form>
          {checkinError && (
            <div role="alert" className="mt-1.5 text-[12px] text-[#B4472F]">
              {checkinError}
            </div>
          )}
        </div>

        {/* Filter Tabs */}
        <div className="flex items-center gap-1 border-b border-[#E9E2D2] bg-[#F7F3EA]/60 px-6 py-2 overflow-x-auto">
          {(
            [
              ['all', '全部', counts.all],
              ['confirmed', '待签到正选', counts.confirmed],
              ['waitlisted', '候补名单', counts.waitlisted],
              ['checked_in', '已签到', counts.checked_in],
              ['cancelled', '已取消', counts.cancelled],
            ] as const
          ).map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`rounded-[3px] px-2.5 py-1 text-[12px] transition-colors whitespace-nowrap tabular-nums ${
                tab === key
                  ? 'bg-[#14201A] text-[#F7F3EA] font-medium'
                  : 'text-[#3C4A41] hover:bg-[#EDE6D6]'
              }`}
            >
              {label} {count}
            </button>
          ))}
        </div>

        {/* List Body */}
        <div className="flex-1 overflow-y-auto px-6 py-3">
          {error && (
            <div className="mb-3 flex items-center justify-between rounded-[4px] border border-[#B4472F]/30 bg-[#F6E6E0] px-3 py-2 text-[12.5px] text-[#B4472F]">
              <span>{error}</span>
              <button
                type="button"
                onClick={() => void loadRoster(current.id)}
                className="underline font-medium"
              >
                重试
              </button>
            </div>
          )}

          {loading && registrations.length === 0 ? (
            <div className="space-y-2.5 py-2" aria-label="加载名单中">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-[68px] animate-pulse rounded-[4px] border border-[#E9E2D2] bg-[#F1EBDD]/70" />
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-14 text-center">
              <div className="text-[14px] font-medium text-[#3C4A41]">
                {tab === 'all' ? '暂无人报名' : '当前筛选下没有记录'}
              </div>
              <p className="mt-1 text-[12.5px] text-[#6E7A72]">
                {tab === 'all'
                  ? '访客可在 H5 微官网或关联文章的内嵌卡片中提交报名。'
                  : '切换至「全部」查看所有状态人员。'}
              </p>
              {tab !== 'all' && (
                <button
                  type="button"
                  onClick={() => setTab('all')}
                  className="mt-3 rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-1 text-[12px] text-[#3C4A41] hover:bg-[#F1EBDD]"
                >
                  查看全部名单
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-[#E9E2D2]">
              {filtered.map((reg) => {
                const meta = STATUS_META[reg.status]
                const waitRank = waitlistRankMap.get(reg.id)
                return (
                  <div key={reg.id} className="flex items-start justify-between gap-3 py-3.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="text-[14px] font-semibold text-[#14201A]">{reg.name}</span>
                        <span className="text-[12px] text-[#6E7A72]">{reg.roleLabel}</span>
                        <span aria-hidden="true" className="text-[#DCD3C1]">·</span>
                        <span className="text-[12px] font-medium" style={{ color: meta.color }}>
                          {meta.label}
                          {waitRank ? ` #${waitRank}` : ''}
                        </span>
                        {reg.attendeeCount > 1 && (
                          <>
                            <span aria-hidden="true" className="text-[#DCD3C1]">·</span>
                            <span className="font-mono tabular-nums text-[12px] text-[#3C4A41]">
                              {reg.attendeeCount} 人
                            </span>
                          </>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[12px] text-[#6E7A72] font-mono tabular-nums">
                        <span>{reg.phone}</span>
                        <span aria-hidden="true" className="text-[#DCD3C1]">·</span>
                        <span>核销码 {reg.checkinCode}</span>
                      </div>
                      {reg.note && (
                        <div className="mt-1 text-[12px] text-[#3C4A41]">备注：{reg.note}</div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
                      {reg.status === 'confirmed' && (
                        <button
                          type="button"
                          onClick={() => void handleQuickCheckin(reg.id, reg.name)}
                          className="rounded-[3px] bg-[#1C3A2C] px-2.5 py-1 text-[12px] text-[#F7F3EA] hover:bg-[#14291F] whitespace-nowrap"
                        >
                          签到
                        </button>
                      )}
                      {reg.status === 'waitlisted' && (
                        <button
                          type="button"
                          onClick={() => void handlePromote(reg)}
                          className="rounded-[3px] border border-[#1C3A2C] bg-[#E7EFE6] px-2.5 py-1 text-[12px] text-[#1C3A2C] hover:bg-[#DCE7DA] whitespace-nowrap"
                        >
                          转正
                        </button>
                      )}
                      {reg.status !== 'cancelled' && (
                        <button
                          type="button"
                          onClick={() => void handleCancel(reg)}
                          className="rounded-[3px] border border-[#DCD3C1] bg-white px-2.5 py-1 text-[12px] text-[#6E7A72] hover:border-[#B4472F] hover:text-[#B4472F] whitespace-nowrap"
                        >
                          取消
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Drawer Footer */}
        <div className="flex items-center justify-between border-t border-[#E9E2D2] bg-[#F7F3EA] px-6 py-3 text-[11.5px] text-[#6E7A72]">
          <span>
            {current.autoPromote
              ? '已开启自动递补：取消正选时顺位候补自动转正（支持 ⌘Z 撤销）'
              : '未开启自动递补：候补需人工点「转正」'}
          </span>
          <span className="font-mono shrink-0">ESC 关闭</span>
        </div>
      </div>
    </div>,
    document.body,
  )
}
