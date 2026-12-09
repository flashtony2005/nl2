/**
 * 设置 → API Key：生成有时效、最小权限的机器凭据（CLI / MCP 共用）。
 *
 * 安全约束（与后端 `api_keys.rs` 对齐）：
 * - 明文 key 只在创建 / 轮换成功后出现一次，只放在组件内存 state，
 *   不写 localStorage / store / URL；面板关闭即不可再见。
 * - scope 目录、有效期上下限全部来自 GET /api/api-keys/scopes，前端不硬编码。
 * - `settings.write` 默认不勾选（后端 recommended=false），需要时手动开。
 * - 撤销 / 轮换都要求二次确认，避免误点让正在跑的 CLI 立即 401。
 */
import { useMemo, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Button, Input, toast } from '@heroui/react'
import { apiKeysApi, type CreatedApiKey, type ApiKeyRow } from '../../api/apiKeys'

const Icon = ({ children, size = 16 }: { children: React.ReactNode; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
    {children}
  </svg>
)
const KeyIcon = () => <Icon><circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.7 12.3 8.3-8.3 1.4 1.4-2.1 2.1 1.4 1.4-2.1 2.1-1.4-1.4-2.1 2.1"/></Icon>
const CopyIcon = () => <Icon><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></Icon>

function fmt(iso: string) {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { hour12: false })
}

function StatusChip({ row }: { row: ApiKeyRow }) {
  const { t } = useTranslation()
  const color = row.status === 'active'
    ? { bg: 'rgba(72,116,80,.12)', fg: '#486f4e' }
    : row.status === 'expired'
      ? { bg: 'rgba(176,124,44,.14)', fg: '#96692a' }
      : { bg: 'rgba(150,70,58,.12)', fg: '#96463a' }
  return (
    <span data-testid="apikeyStatus" className="at-chip text-xs font-medium"
      style={{ background: color.bg, color: color.fg }}>
      {t(`settings.apiKeys.status_${row.status}`, { defaultValue: row.status })}
    </span>
  )
}

export function ApiKeysSection() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<string[]>([])
  const [days, setDays] = useState<number>(30)
  const [once, setOnce] = useState<CreatedApiKey | null>(null)
  const [showForm, setShowForm] = useState(false)

  const catalog = useQuery({ queryKey: ['apiKeyCatalog'], queryFn: apiKeysApi.catalog, staleTime: 5 * 60_000 })
  const list = useQuery({ queryKey: ['apiKeys'], queryFn: apiKeysApi.list, staleTime: 10_000 })

  // 目录到达后，把 recommended 的 scope 作为默认勾选（settings.write 不在其中）
  const effectiveScopes = useMemo(
    () => scopes.length ? scopes : (catalog.data?.scopes ?? []).filter(s => s.recommended).map(s => s.name),
    [scopes, catalog.data],
  )

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['apiKeys'] })
  }

  const createMutation = useMutation({
    mutationFn: () => apiKeysApi.create({ name: name.trim(), scopes: effectiveScopes, expiresInDays: days }),
    onSuccess: (created) => {
      setOnce(created)
      setShowForm(false)
      setName('')
      setScopes([])
      invalidate()
      toast(t('settings.apiKeys.created'), { variant: 'success' })
    },
    onError: (e: Error) => toast(e.message, { variant: 'danger' }),
  })

  const rotateMutation = useMutation({
    mutationFn: ({ id, expiresInDays }: { id: string; expiresInDays: number }) =>
      apiKeysApi.rotate(id, expiresInDays),
    onSuccess: (created) => { setOnce(created); invalidate(); toast(t('settings.apiKeys.rotated'), { variant: 'success' }) },
    onError: (e: Error) => toast(e.message, { variant: 'danger' }),
  })

  const revokeMutation = useMutation({
    mutationFn: (id: string) => apiKeysApi.revoke(id),
    onSuccess: () => { invalidate(); toast(t('settings.apiKeys.revoked'), { variant: 'success' }) },
    onError: (e: Error) => toast(e.message, { variant: 'danger' }),
  })

  const revokeAllMutation = useMutation({
    mutationFn: apiKeysApi.revokeAll,
    onSuccess: (r) => {
      invalidate()
      toast(t('settings.apiKeys.revokedAll', { count: r.revoked ?? 0 }), { variant: 'success' })
    },
    onError: (e: Error) => toast(e.message, { variant: 'danger' }),
  })

  const toggleScope = (n: string) => {
    const cur = effectiveScopes.includes(n)
    setScopes(cur ? effectiveScopes.filter(s => s !== n) : [...effectiveScopes, n])
  }

  const copyToken = async () => {
    if (!once) return
    try {
      await navigator.clipboard.writeText(once.token)
      toast(t('settings.apiKeys.copied'), { variant: 'success' })
    } catch {
      toast(t('settings.apiKeys.copyFailed'), { variant: 'warning' })
    }
  }

  const rows = list.data?.data ?? []
  const cat = catalog.data

  return (
    <div className="max-w-3xl space-y-6 py-2" data-testid="apiKeysSection">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold flex items-center gap-2">
            <KeyIcon /> {t('settings.apiKeys.title')}
          </h3>
          <p className="text-sm mt-1" style={{ color: 'var(--ink-3)' }}>
            {t('settings.apiKeys.desc')}
          </p>
        </div>
        <div className="flex gap-2">
          <Button data-testid="btnCreateApiKey" onPress={() => { setOnce(null); setShowForm(v => !v) }}>
            {t('settings.apiKeys.new')}
          </Button>
          <Button variant="outline" data-testid="btnRevokeAll"
            isDisabled={!rows.some(r => r.status === 'active')}
            onPress={() => {
              if (window.confirm(t('settings.apiKeys.revokeAllConfirm'))) revokeAllMutation.mutate()
            }}>
            {t('settings.apiKeys.revokeAll')}
          </Button>
        </div>
      </div>

      {/* 一次性明文展示：关闭后不可恢复 */}
      {once && (
        <div data-testid="panelOnceToken" className="p-5 space-y-3"
          style={{ background: 'var(--paper-3)', borderRadius: 'var(--r-card)', border: '1px solid var(--rule-2, var(--paper-4))' }}>
          <div className="flex items-center justify-between gap-2">
            <p className="font-semibold text-sm">{t('settings.apiKeys.onceTitle')}</p>
            <Button size="sm" variant="ghost" data-testid="btnDismissOnce" onPress={() => setOnce(null)}>
              {t('settings.apiKeys.dismiss')}
            </Button>
          </div>
          <p className="text-xs" style={{ color: 'var(--ink-3)' }}>{once.note}</p>
          <div className="flex flex-wrap items-center gap-2">
            <code data-testid="onceTokenText" className="text-xs break-all px-3 py-2 flex-1 min-w-0"
              style={{ background: 'var(--paper-2)', borderRadius: 'var(--r-ctl)', color: 'var(--ink)' }}>
              {once.token}
            </code>
            <Button size="sm" data-testid="btnCopyToken" onPress={copyToken}>
              <CopyIcon /> {t('settings.apiKeys.copy')}
            </Button>
          </div>
          <p className="text-xs" style={{ color: 'var(--ink-3)' }}>
            {t('settings.apiKeys.onceHint', { expiresAt: fmt(once.expiresAt) })}
          </p>
        </div>
      )}

      {/* 创建表单 */}
      {showForm && (
        <form data-testid="formCreateApiKey" className="p-5 space-y-4"
          style={{ background: 'var(--paper-2)', borderRadius: 'var(--r-card)', border: '1px solid var(--rule-2, var(--paper-4))' }}
          onSubmit={(e) => { e.preventDefault(); createMutation.mutate() }}>
          <div>
            <label className="block text-sm font-medium mb-1.5">{t('settings.apiKeys.name')}</label>
            <Input data-testid="inputApiKeyName" value={name}
              onChange={(e: any) => setName(e.target.value)}
              placeholder={t('settings.apiKeys.namePlaceholder')} maxLength={64} />
          </div>

          <div>
            <p className="text-sm font-medium mb-2">{t('settings.apiKeys.scopes')}</p>
            <p className="text-xs mb-3" style={{ color: 'var(--ink-3)' }}>{t('settings.apiKeys.scopeHint')}</p>
            <div data-testid="apikeyScopes" className="grid gap-2 sm:grid-cols-2">
              {(cat?.scopes ?? []).map(s => (
                <label key={s.name} className="flex items-start gap-2 p-3 cursor-pointer text-sm"
                  style={{ background: effectiveScopes.includes(s.name) ? 'var(--paper-3)' : 'transparent', borderRadius: 'var(--r-ctl)' }}>
                  <input type="checkbox" data-testid={`scope-${s.name}`}
                    checked={effectiveScopes.includes(s.name)} onChange={() => toggleScope(s.name)}
                    className="mt-1 accent-current" />
                  <span>
                    <span className="font-medium">{s.label}</span>
                    <span className="block text-xs" style={{ color: 'var(--ink-3)' }}>{s.desc}</span>
                    <code className="text-[11px]" style={{ color: 'var(--ink-4)' }}>{s.name}</code>
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-sm font-medium mb-1.5">{t('settings.apiKeys.expiry')}</label>
              <select data-testid="selectExpiry" value={days} onChange={(e) => setDays(Number(e.target.value))}
                className="px-3 py-2 text-sm" style={{ background: 'var(--paper)', color: 'var(--ink)', borderRadius: 'var(--r-ctl)', border: '1px solid var(--paper-4)' }}>
                {[7, 30, 90, 180, 365]
                  .filter(d => !cat || (d >= cat.minDays && d <= cat.maxDays))
                  .map(d => <option key={d} value={d}>{t('settings.apiKeys.days', { count: d })}</option>)}
              </select>
            </div>
            <p className="text-xs flex-1" style={{ color: 'var(--ink-3)' }}>
              {t('settings.apiKeys.expiryHint', { min: cat?.minDays ?? 1, max: cat?.maxDays ?? 365 })}
            </p>
          </div>

          <div className="flex gap-2 pt-1">
            <Button type="submit" data-testid="btnSubmitApiKey"
              isDisabled={!name.trim() || !effectiveScopes.length || createMutation.isPending}>
              {t('settings.apiKeys.submit')}
            </Button>
            <Button type="button" variant="outline" onPress={() => setShowForm(false)}>{t('common.cancel')}</Button>
          </div>
        </form>
      )}

      {/* 列表 */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold">{t('settings.apiKeys.listTitle', { count: rows.length })}</p>
          <Button size="sm" variant="ghost" onPress={() => list.refetch()}>{t('settings.apiKeys.refresh')}</Button>
        </div>
        {list.isLoading && <p className="text-sm" style={{ color: 'var(--ink-3)' }}>{t('common.loading')}</p>}
        {!list.isLoading && rows.length === 0 && (
          <p className="text-sm py-6 text-center" style={{ color: 'var(--ink-3)' }}>{t('settings.apiKeys.empty')}</p>
        )}
        {rows.map(row => (
          <div key={row.id} data-testid="apikeyRow" data-key-id={row.id} className="p-4"
            style={{ background: 'var(--paper-2)', borderRadius: 'var(--r-card)', border: '1px solid var(--rule-2, var(--paper-4))' }}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-sm">{row.name}</span>
                  <StatusChip row={row} />
                  {row.status === 'active' && row.daysLeft <= 7 && (
                    <span data-testid="apikeyExpiring" className="at-chip text-xs font-medium"
                      style={{ background: 'rgba(176,124,44,.14)', color: '#96692a' }}>
                      {t('settings.apiKeys.expiringSoon', { count: row.daysLeft })}
                    </span>
                  )}
                </div>
                <code className="text-xs" style={{ color: 'var(--ink-3)' }}>
                  {row.keyPrefix}…{row.last4}
                </code>
                <div className="flex flex-wrap gap-1 mt-2">
                  {row.scopes.map(s => (
                    <span key={s} className="at-chip text-[11px]" style={{ background: 'var(--paper-3)', color: 'var(--ink-2)' }}>{s}</span>
                  ))}
                </div>
                <p className="text-xs mt-2" style={{ color: 'var(--ink-3)' }}>
                  {t('settings.apiKeys.createdAt', { at: fmt(row.createdAt) })} · {t('settings.apiKeys.expiresAt', { at: fmt(row.expiresAt) })}
                  {row.status === 'active' && ` · ${t('settings.apiKeys.daysLeft', { count: row.daysLeft })}`}
                  {` · ${t('settings.apiKeys.lastUsed', { at: fmt(row.lastUsedAt) })}`}
                </p>
              </div>
              {row.status === 'active' && (
                <div className="flex gap-2 shrink-0">
                  <Button size="sm" variant="outline" data-testid="btnRotate"
                    isDisabled={rotateMutation.isPending}
                    onPress={() => {
                      if (window.confirm(t('settings.apiKeys.rotateConfirm'))) {
                        rotateMutation.mutate({ id: row.id, expiresInDays: days })
                      }
                    }}>
                    {t('settings.apiKeys.rotate')}
                  </Button>
                  <Button size="sm" variant="outline" data-testid="btnRevoke"
                    isDisabled={revokeMutation.isPending}
                    onPress={() => {
                      if (window.confirm(t('settings.apiKeys.revokeConfirm'))) revokeMutation.mutate(row.id)
                    }}>
                    {t('settings.apiKeys.revoke')}
                  </Button>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
