import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import {
  confirmMeritOrderPaid,
  fetchMeritOrders,
  fetchMeritOverview,
  refundMeritOrderApi,
  updateMeritProject,
  updateMeritSettings,
  type MeritPayMode,
  type MeritProject,
  type MeritSettings,
} from '../../api/merit'
import { CmsPageHeader } from '../../components/cms/CmsPageHeader'
import { useUndoToast } from '../../store/undo'

export const Route = createFileRoute('/nl/merit')({ component: MeritAdminPage })

type TabKey = 'orders' | 'projects' | 'settings'

const STATUS_LABEL: Record<string, string> = {
  PAID: '已入账',
  NOTPAY: '待支付',
  REFUND: '已退款',
  CLOSED: '已关闭',
}

const CHANNEL_LABEL: Record<string, string> = {
  test_qr: '线上测试扫码',
  wechat_test: '微信测试回调',
  mobile_scan: '手机扫码测试',
  icbc_test: '工行测试回调',
  admin_verify: '后台核实入账',
  wechat_jsapi: '微信直连',
  icbc_ecsp: '工行聚合码',
}

function fmtDateTime(iso: string) {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function MeritAdminPage() {
  const qc = useQueryClient()
  const pushToast = useUndoToast((s) => s.push)
  const [tab, setTab] = useState<TabKey>('orders')
  const [statusFilter, setStatusFilter] = useState<string>('ALL')
  const [projectFilter, setProjectFilter] = useState<string>('ALL')
  const [kw, setKw] = useState('')
  const [editingProj, setEditingProj] = useState<MeritProject | null>(null)
  const [settingsDraft, setSettingsDraft] = useState<MeritSettings | null>(null)

  const overviewQ = useQuery({
    queryKey: ['nl-merit-overview'],
    queryFn: fetchMeritOverview,
  })

  const ordersQ = useQuery({
    queryKey: ['nl-merit-orders', statusFilter, projectFilter, kw],
    queryFn: () =>
      fetchMeritOrders({
        status: statusFilter,
        projectCode: projectFilter,
        kw: kw.trim() || undefined,
      }),
    refetchInterval: 8000,
  })

  useEffect(() => {
    if (overviewQ.data?.settings && !settingsDraft) {
      setSettingsDraft(overviewQ.data.settings)
    }
  }, [overviewQ.data, settingsDraft])

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ['nl-merit-overview'] })
    void qc.invalidateQueries({ queryKey: ['nl-merit-orders'] })
  }

  const confirmPaidMut = useMutation({
    mutationFn: (orderNo: string) => confirmMeritOrderPaid(orderNo),
    onSuccess: (ord) => {
      invalidateAll()
      pushToast({
        tone: 'success',
        message: `已核验入账：${ord.outTradeNo}（¥ ${ord.amountYuan}）`,
        detail: '已通过服务端加密回调管线写入功德芳名录',
      })
    },
    onError: (err: Error) => {
      pushToast({ tone: 'error', message: err.message || '核验失败' })
    },
  })

  const refundMut = useMutation({
    mutationFn: (orderNo: string) => refundMeritOrderApi(orderNo, '客堂后台核实退款'),
    onSuccess: (ord) => {
      invalidateAll()
      pushToast({
        tone: 'neutral',
        message: `订单 ${ord.outTradeNo} 已标记退款（¥ ${ord.amountYuan}）`,
      })
    },
    onError: (err: Error) => {
      pushToast({ tone: 'error', message: err.message || '退款失败' })
    },
  })

  const saveProjectMut = useMutation({
    mutationFn: (p: MeritProject) =>
      updateMeritProject(p.code, {
        title: p.title,
        subtitle: p.subtitle,
        description: p.description,
        enabled: p.enabled,
        sortOrder: p.sortOrder,
        options: p.options,
      }),
    onSuccess: (saved) => {
      invalidateAll()
      setEditingProj(null)
      pushToast({
        tone: 'success',
        message: `已更新「${saved.title}」定价与配置`,
        detail: '前台 H5 与室内平板刷新后立即生效',
      })
    },
    onError: (err: Error) => {
      pushToast({ tone: 'error', message: err.message || '保存失败' })
    },
  })

  const saveSettingsMut = useMutation({
    mutationFn: (s: MeritSettings) => updateMeritSettings(s),
    onSuccess: (saved) => {
      setSettingsDraft(saved)
      invalidateAll()
      pushToast({
        tone: 'success',
        message: '已保存平板与收款通道配置',
      })
    },
    onError: (err: Error) => {
      pushToast({ tone: 'error', message: err.message || '保存配置失败' })
    },
  })

  const summary = ordersQ.data?.summary ?? overviewQ.data?.summary
  const projects = overviewQ.data?.projects ?? []
  const orders = ordersQ.data?.items ?? []

  return (
    <div className="p-1 md:p-2">
      <CmsPageHeader
        title="弘法利生 · 点灯祈福"
        desc="管理功德项目定价、实时功德订单台账、线上测试与室内平板扫码引导收款。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <a
              href="/merit/?mode=kiosk"
              className="rounded-[3px] bg-[#9C1228] px-3 py-1.5 text-[12.5px] font-medium text-[#FDF6EA] hover:bg-[#820E21] transition-colors whitespace-nowrap"
            >
              打开室内平板模式 →
            </a>
            <a
              href="/merit/"
              className="rounded-[3px] border border-[#DCD3C1] bg-[#FBF8F1] px-3 py-1.5 text-[12.5px] text-[#3C4A41] hover:border-[#1C3A2C] hover:text-[#14201A] transition-colors whitespace-nowrap"
            >
              线上测试 H5 页
            </a>
            <button
              type="button"
              onClick={invalidateAll}
              className="rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-1.5 text-[12.5px] text-[#3C4A41] hover:border-[#1C3A2C] whitespace-nowrap"
            >
              刷新
            </button>
          </div>
        }
      />

      {/* KPI Strip */}
      <div className="mb-5 grid grid-cols-2 md:grid-cols-4 gap-2.5">
        <KpiCard
          label="今日功德入账"
          value={summary ? `¥ ${summary.todayYuan}` : '—'}
          hint={summary ? `共 ${summary.todayCount} 笔已核验` : '加载中'}
        />
        <KpiCard
          label="累计功德总额"
          value={summary ? `¥ ${summary.paidYuan}` : '—'}
          hint={summary ? `累计 ${summary.paidCount} 笔已入账` : '加载中'}
        />
        <KpiCard
          label="待扫码支付"
          value={summary ? String(summary.pendingCount) : '—'}
          hint="已下单未完成回调"
        />
        <KpiCard
          label="当前收款模式"
          value={
            overviewQ.data?.settings.mode === 'test'
              ? '线上测试'
              : overviewQ.data?.settings.mode === 'icbc_ecsp'
                ? '工行聚合'
                : '微信直连'
          }
          hint={
            overviewQ.data?.settings.mode === 'test'
              ? 'AES-256-GCM 模拟回调闭环'
              : '正式收款通道'
          }
        />
      </div>

      {/* Tabs */}
      <div className="mb-4 flex items-center gap-1 border-b border-[#DCD3C1]">
        {(
          [
            ['orders', `功德订单台账 (${orders.length})`],
            ['projects', `功德项目与定价 (${projects.length})`],
            ['settings', '平板大屏与支付配置'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`px-4 py-2 text-[13px] border-b-2 transition-colors -mb-[1px] ${
              tab === key
                ? 'border-[#1C3A2C] text-[#14201A] font-semibold'
                : 'border-transparent text-[#6E7A72] hover:text-[#14201A]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Tab 1: Orders Ledger */}
      {tab === 'orders' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={kw}
              onChange={(e) => setKw(e.target.value)}
              placeholder="搜索订单号、功德主姓名、祈福心愿或手机号…"
              aria-label="搜索功德订单"
              className="min-w-[240px] flex-1 rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-1.5 text-[13px] focus:border-[#1C3A2C] focus:outline-none"
            />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="按状态筛选"
              className="rounded-[3px] border border-[#DCD3C1] bg-white px-2.5 py-1.5 text-[12.5px] text-[#14201A]"
            >
              <option value="ALL">全部状态</option>
              <option value="PAID">已入账</option>
              <option value="NOTPAY">待支付</option>
              <option value="REFUND">已退款</option>
            </select>
            <select
              value={projectFilter}
              onChange={(e) => setProjectFilter(e.target.value)}
              aria-label="按功德项目筛选"
              className="rounded-[3px] border border-[#DCD3C1] bg-white px-2.5 py-1.5 text-[12.5px] text-[#14201A]"
            >
              <option value="ALL">全部项目</option>
              {projects.map((p) => (
                <option key={p.code} value={p.code}>
                  {p.title}
                </option>
              ))}
            </select>
          </div>

          <div className="overflow-x-auto rounded-[4px] border border-[#DCD3C1] bg-[#FBF8F1]">
            <table className="w-full border-collapse text-left text-[12.5px]">
              <thead>
                <tr className="border-b border-[#E5DEC9] bg-[#F3EDE0] text-[#5C665F]">
                  <th className="px-3 py-2.5 font-medium">功德单号 / 时间</th>
                  <th className="px-3 py-2.5 font-medium">功德项目与档位</th>
                  <th className="px-3 py-2.5 font-medium">功德芳名 / 心愿</th>
                  <th className="px-3 py-2.5 font-medium text-right">核定金额</th>
                  <th className="px-3 py-2.5 font-medium">状态 / 渠道</th>
                  <th className="px-3 py-2.5 font-medium text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {ordersQ.isLoading ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-[#6E7A72]">
                      加载功德台账中…
                    </td>
                  </tr>
                ) : orders.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-[#6E7A72]">
                      当前筛选条件下暂无功德订单，可前往「线上测试 H5 页」下单体验。
                    </td>
                  </tr>
                ) : (
                  orders.map((o) => (
                    <tr
                      key={o.outTradeNo}
                      className="border-b border-[#ECE5D5] last:border-b-0 hover:bg-[#F7F2E6]"
                    >
                      <td className="px-3 py-2.5 align-top">
                        <div className="font-mono text-[12px] text-[#14201A]">{o.outTradeNo}</div>
                        <div className="text-[11px] text-[#6E7A72] mt-0.5">
                          {fmtDateTime(o.paidAt || o.createdAt)}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 align-top">
                        <div className="font-medium text-[#14201A]">{o.projectTitle}</div>
                        <div className="text-[11.5px] text-[#6E7A72]">
                          {o.optionLabel}
                          {o.count > 1 ? ` × ${o.count}${o.unitLabel}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 align-top max-w-[260px]">
                        <div className="font-medium text-[#14201A]">
                          {o.donorName}
                          {o.phone ? (
                            <span className="ml-2 font-mono text-[11px] text-[#6E7A72]">{o.phone}</span>
                          ) : null}
                        </div>
                        {o.wish ? (
                          <div className="text-[11.5px] text-[#5C665F] mt-0.5 line-clamp-2">{o.wish}</div>
                        ) : (
                          <div className="text-[11px] text-[#9BA49D]">无心愿备注</div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 align-top text-right font-mono text-[14px] font-semibold text-[#9C1228] tabular-nums">
                        ¥ {o.amountYuan}
                      </td>
                      <td className="px-3 py-2.5 align-top">
                        <div
                          className={`text-[12px] font-medium ${
                            o.status === 'PAID'
                              ? 'text-[#28664B]'
                              : o.status === 'REFUND'
                                ? 'text-[#8C5B20]'
                                : 'text-[#6E7A72]'
                          }`}
                        >
                          {STATUS_LABEL[o.status] ?? o.status}
                        </div>
                        <div className="text-[11px] text-[#6E7A72]">
                          {CHANNEL_LABEL[o.payChannel] ?? o.payChannel} · {o.source === 'kiosk' ? '平板' : '线上'}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 align-top text-right whitespace-nowrap">
                        {o.status === 'NOTPAY' && (
                          <button
                            type="button"
                            disabled={confirmPaidMut.isPending}
                            onClick={() => confirmPaidMut.mutate(o.outTradeNo)}
                            className="rounded-[3px] bg-[#1C3A2C] px-2.5 py-1 text-[11.5px] text-[#F7F3EA] hover:bg-[#14291F] disabled:opacity-50"
                          >
                            模拟核验入账
                          </button>
                        )}
                        {o.status === 'PAID' && (
                          <button
                            type="button"
                            disabled={refundMut.isPending}
                            onClick={() => refundMut.mutate(o.outTradeNo)}
                            className="rounded-[3px] border border-[#DCD3C1] bg-white px-2.5 py-1 text-[11.5px] text-[#6E4A1E] hover:border-[#9C1228] hover:text-[#9C1228] disabled:opacity-50"
                          >
                            办理退款
                          </button>
                        )}
                        {o.status === 'REFUND' && (
                          <span className="text-[11px] text-[#8C7E6D]">已退 {o.refundNo}</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 2: Merit Projects & Server-side Pricing */}
      {tab === 'projects' && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {projects.map((p) => (
              <div
                key={p.code}
                className="flex flex-col justify-between rounded-[4px] border border-[#DCD3C1] bg-[#FBF8F1] p-4"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-serif text-[16px] font-semibold text-[#14201A]">
                        {p.title}
                      </div>
                      <div className="text-[11.5px] text-[#6E7A72] mt-0.5">{p.subtitle}</div>
                    </div>
                    <span
                      className={`text-[11.5px] font-medium ${
                        p.enabled ? 'text-[#28664B]' : 'text-[#8C7E6D]'
                      }`}
                    >
                      {p.enabled ? '前台展示中' : '已停用'}
                    </span>
                  </div>
                  <p className="mt-2.5 text-[12.5px] text-[#3C4A41] leading-relaxed line-clamp-3">
                    {p.description}
                  </p>
                  <div className="mt-3 border-t border-[#E9E2D2] pt-2.5 space-y-1 text-[12px] text-[#5C665F]">
                    {p.options.map((opt) => (
                      <div key={opt.code} className="flex items-center justify-between gap-2">
                        <span>{opt.label}</span>
                        <span className="font-mono text-[#7D4D14]">
                          {opt.pricingKind === 'custom_amount'
                            ? '随喜输入'
                            : `¥ ${(opt.unitPriceFen / 100).toFixed(opt.unitPriceFen % 100 === 0 ? 0 : 2)}/${opt.unitLabel}`}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="mt-4 flex items-center justify-between gap-2 border-t border-[#E9E2D2] pt-3">
                  <a
                    href={`/merit/?project=${encodeURIComponent(p.code)}`}
                    className="text-[12px] text-[#9C1228] hover:underline"
                  >
                    预览该项目 →
                  </a>
                  <button
                    type="button"
                    onClick={() => setEditingProj(structuredClone(p))}
                    className="rounded-[3px] border border-[#DCD3C1] bg-white px-2.5 py-1 text-[12px] text-[#14201A] hover:border-[#1C3A2C]"
                  >
                    编辑定价与说明
                  </button>
                </div>
              </div>
            ))}
          </div>

          {editingProj && (
            <div className="rounded-[4px] border border-[#1C3A2C] bg-white p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-[#E9E2D2] pb-2.5">
                <h3 className="font-serif text-[16px] font-semibold text-[#14201A]">
                  编辑功德项目：{editingProj.title}
                </h3>
                <button
                  type="button"
                  onClick={() => setEditingProj(null)}
                  className="text-[12.5px] text-[#6E7A72] hover:text-[#14201A]"
                >
                  关闭
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[13px]">
                <label className="block">
                  <span className="block text-[12px] text-[#6E7A72] mb-1">牌匾标题</span>
                  <input
                    type="text"
                    value={editingProj.title}
                    onChange={(e) => setEditingProj({ ...editingProj, title: e.target.value })}
                    className="w-full rounded-[3px] border border-[#DCD3C1] px-3 py-1.5"
                  />
                </label>
                <label className="flex items-center gap-2 pt-5">
                  <input
                    type="checkbox"
                    checked={editingProj.enabled}
                    onChange={(e) => setEditingProj({ ...editingProj, enabled: e.target.checked })}
                  />
                  <span>在前台「弘法利生」大厅与室内平板中展示</span>
                </label>
                <label className="block md:col-span-2">
                  <span className="block text-[12px] text-[#6E7A72] mb-1">祈福说明文案</span>
                  <textarea
                    rows={3}
                    value={editingProj.description}
                    onChange={(e) => setEditingProj({ ...editingProj, description: e.target.value })}
                    className="w-full rounded-[3px] border border-[#DCD3C1] px-3 py-2"
                  />
                </label>
              </div>
              <div className="space-y-2">
                <div className="text-[12px] font-medium text-[#3C4A41]">
                  档位定价（单位：元，服务端自动转为整数「分」存储与计价）
                </div>
                {editingProj.options.map((opt, idx) => (
                  <div
                    key={opt.code}
                    className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-center rounded-[3px] border border-[#ECE5D5] bg-[#FBF8F1] p-2.5 text-[12.5px]"
                  >
                    <input
                      type="text"
                      value={opt.label}
                      onChange={(e) => {
                        const next = [...editingProj.options]
                        next[idx] = { ...next[idx], label: e.target.value }
                        setEditingProj({ ...editingProj, options: next })
                      }}
                      className="rounded-[3px] border border-[#DCD3C1] bg-white px-2.5 py-1"
                    />
                    <div className="flex items-center gap-1.5">
                      <span className="text-[#6E7A72]">单价 ¥</span>
                      <input
                        type="number"
                        min={0}
                        step={1}
                        disabled={opt.pricingKind === 'custom_amount'}
                        value={opt.unitPriceFen / 100}
                        onChange={(e) => {
                          const yuan = Number(e.target.value) || 0
                          const next = [...editingProj.options]
                          next[idx] = { ...next[idx], unitPriceFen: Math.max(0, Math.round(yuan * 100)) }
                          setEditingProj({ ...editingProj, options: next })
                        }}
                        className="w-28 rounded-[3px] border border-[#DCD3C1] bg-white px-2 py-1 font-mono disabled:bg-[#F3EDE0]"
                      />
                      <span className="text-[#6E7A72]">/ {opt.unitLabel}</span>
                    </div>
                    <div className="text-[11.5px] text-[#6E7A72]">
                      计价类型：{opt.pricingKind}
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-2 pt-2">
                <button
                  type="button"
                  disabled={saveProjectMut.isPending}
                  onClick={() => saveProjectMut.mutate(editingProj)}
                  className="rounded-[3px] bg-[#1C3A2C] px-4 py-1.5 text-[12.5px] font-medium text-[#F7F3EA] hover:bg-[#14291F] disabled:opacity-50"
                >
                  {saveProjectMut.isPending ? '保存中…' : '保存配置'}
                </button>
                <button
                  type="button"
                  onClick={() => setEditingProj(null)}
                  className="rounded-[3px] border border-[#DCD3C1] px-3 py-1.5 text-[12.5px] text-[#3C4A41]"
                >
                  取消
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab 3: Tablet Kiosk & Payment Gateway Settings */}
      {tab === 'settings' && settingsDraft && (
        <div className="max-w-3xl space-y-4 rounded-[4px] border border-[#DCD3C1] bg-[#FBF8F1] p-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-[13px]">
            <label className="block">
              <span className="block text-[12px] text-[#6E7A72] mb-1">寺院名称</span>
              <input
                type="text"
                value={settingsDraft.templeName}
                onChange={(e) => setSettingsDraft({ ...settingsDraft, templeName: e.target.value })}
                className="w-full rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-1.5"
              />
            </label>
            <label className="block">
              <span className="block text-[12px] text-[#6E7A72] mb-1">支付接入模式</span>
              <select
                value={settingsDraft.mode}
                onChange={(e) =>
                  setSettingsDraft({ ...settingsDraft, mode: e.target.value as MeritPayMode })
                }
                className="w-full rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-1.5"
              >
                <option value="test">线上测试模式（真实二维码 + AES-256-GCM 模拟回调）</option>
                <option value="wechat_jsapi">微信支付直连（需在服务端配置 WX_APPID / WX_MCHID / WX_API_V3_KEY）</option>
                <option value="icbc_ecsp">工行聚合收款（需在服务端配置 ICBC_MERCHANT_ID 与证书）</option>
              </select>
            </label>
            <label className="block">
              <span className="block text-[12px] text-[#6E7A72] mb-1">室内平板无操作自动返回大厅（秒）</span>
              <input
                type="number"
                min={20}
                max={600}
                value={settingsDraft.kioskIdleSeconds}
                onChange={(e) =>
                  setSettingsDraft({
                    ...settingsDraft,
                    kioskIdleSeconds: Number(e.target.value) || 90,
                  })
                }
                className="w-full rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-1.5 font-mono"
              />
            </label>
            <label className="block">
              <span className="block text-[12px] text-[#6E7A72] mb-1">支付成功回向单自动复位时间（秒）</span>
              <input
                type="number"
                min={5}
                max={180}
                value={settingsDraft.kioskAutoResetAfterPaidSeconds}
                onChange={(e) =>
                  setSettingsDraft({
                    ...settingsDraft,
                    kioskAutoResetAfterPaidSeconds: Number(e.target.value) || 25,
                  })
                }
                className="w-full rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-1.5 font-mono"
              />
            </label>
            <label className="block md:col-span-2">
              <span className="block text-[12px] text-[#6E7A72] mb-1">大厅底部提示语</span>
              <textarea
                rows={2}
                value={settingsDraft.notice}
                onChange={(e) => setSettingsDraft({ ...settingsDraft, notice: e.target.value })}
                className="w-full rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-2"
              />
            </label>
            <label className="block md:col-span-2">
              <span className="block text-[12px] text-[#6E7A72] mb-1">电子回向单祝愿语</span>
              <textarea
                rows={2}
                value={settingsDraft.tipsWhenSucc}
                onChange={(e) =>
                  setSettingsDraft({ ...settingsDraft, tipsWhenSucc: e.target.value })
                }
                className="w-full rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-2"
              />
            </label>
          </div>

          <div className="rounded-[3px] border border-[#E5DEC9] bg-white p-3.5 text-[12px] text-[#5C665F] leading-relaxed">
            <div className="font-semibold text-[#14201A] mb-1">室内平板部署建议</div>
            <div>
              1. 平板浏览器全屏打开 <code className="font-mono text-[#9C1228]">/merit/?mode=kiosk</code>，即可进入大触控屏扫码引导模式。
            </div>
            <div>
              2. 访客点击「捐 赠」后，由服务端按整数「分」核定金额并生成动态二维码；手机扫码打开落地页完成支付后，平板在 1.5 秒内自动轮询出电子功德回向单。
            </div>
            <div>
              3. 正式切换银行/微信实收前，请在服务端环境变量配置 <code className="font-mono">WX_APPID / WX_MCHID / WX_API_V3_KEY</code> 或 <code className="font-mono">ICBC_MERCHANT_ID</code>，切勿将商户密钥写入前端。
            </div>
          </div>

          <button
            type="button"
            disabled={saveSettingsMut.isPending}
            onClick={() => saveSettingsMut.mutate(settingsDraft)}
            className="rounded-[3px] bg-[#1C3A2C] px-4 py-1.5 text-[12.5px] font-medium text-[#F7F3EA] hover:bg-[#14291F] disabled:opacity-50"
          >
            {saveSettingsMut.isPending ? '保存中…' : '保存平板与收款设置'}
          </button>
        </div>
      )}
    </div>
  )
}

function KpiCard({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="rounded-[4px] border border-[#DCD3C1] bg-[#FBF8F1] px-3.5 py-3">
      <div className="text-[11.5px] text-[#6E7A72]">{label}</div>
      <div className="mt-1 font-mono text-[22px] font-semibold leading-tight text-[#14201A] tabular-nums">
        {value}
      </div>
      <div className="mt-0.5 text-[11px] text-[#6E7A72]">{hint}</div>
    </div>
  )
}
