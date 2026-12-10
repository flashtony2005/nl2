import { api } from './client'

export type MeritPricingKind =
  | 'cyclical_amount'
  | 'number_amount'
  | 'fixed_amount'
  | 'custom_amount'

export interface MeritOption {
  code: string
  label: string
  pricingKind: MeritPricingKind
  unitPriceFen: number
  unitLabel: string
  presets?: number[]
  amountPresetsFen?: number[]
  minCount?: number
  maxCount?: number
}

export interface MeritProject {
  code: string
  title: string
  subtitle: string
  description: string
  enabled: boolean
  sortOrder: number
  minFen: number
  maxFen: number
  options: MeritOption[]
  updatedAt: string
}

export type MeritOrderStatus = 'NOTPAY' | 'PAID' | 'REFUND' | 'CLOSED'
export type MeritPayMode = 'test' | 'wechat_jsapi' | 'icbc_ecsp'

export interface MeritOrder {
  id: string
  outTradeNo: string
  projectCode: string
  projectTitle: string
  optionCode: string
  optionLabel: string
  pricingKind: MeritPricingKind
  unitPriceFen: number
  unitLabel: string
  count: number
  amountFen: number
  amountYuan: string
  donorName: string
  wish: string
  phone: string
  anonymous: boolean
  status: MeritOrderStatus
  payChannel: string
  source: string
  transactionId: string
  paidAt: string
  refundNo: string
  refundReason: string
  refundedAt: string
  createdAt: string
  updatedAt: string
}

export interface MeritSettings {
  templeName: string
  mode: MeritPayMode
  kioskIdleSeconds: number
  kioskAutoResetAfterPaidSeconds: number
  notice: string
  tipsWhenSucc: string
  updatedAt: string
}

export interface MeritSummary {
  paidCount: number
  paidFen: number
  paidYuan: string
  todayCount: number
  todayFen: number
  todayYuan: string
  pendingCount: number
  refundCount: number
  totalOrders: number
}

export function fetchMeritOverview(): Promise<{
  settings: MeritSettings
  summary: MeritSummary
  projects: MeritProject[]
}> {
  return api('/zb/api/v2/merit/overview')
}

export function fetchMeritOrders(params?: {
  status?: string
  projectCode?: string
  kw?: string
}): Promise<{ items: MeritOrder[]; summary: MeritSummary }> {
  const sp = new URLSearchParams()
  if (params?.status) sp.set('status', params.status)
  if (params?.projectCode) sp.set('projectCode', params.projectCode)
  if (params?.kw) sp.set('kw', params.kw)
  const qs = sp.toString() ? `?${sp.toString()}` : ''
  return api(`/zb/api/v2/merit/orders${qs}`)
}

export function updateMeritProject(
  code: string,
  payload: Partial<MeritProject>,
): Promise<MeritProject> {
  return api(`/zb/api/v2/merit/projects/${encodeURIComponent(code)}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
}

export function updateMeritSettings(
  payload: Partial<MeritSettings>,
): Promise<MeritSettings> {
  return api('/zb/api/v2/merit/settings', {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
}

export function confirmMeritOrderPaid(orderNo: string): Promise<MeritOrder> {
  return api(`/zb/api/v2/merit/orders/${encodeURIComponent(orderNo)}/confirm-paid`, {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

export function refundMeritOrderApi(orderNo: string, reason?: string): Promise<MeritOrder> {
  return api(`/zb/api/v2/merit/orders/${encodeURIComponent(orderNo)}/refund`, {
    method: 'POST',
    body: JSON.stringify({ reason: reason || '客堂核实退款' }),
  })
}
