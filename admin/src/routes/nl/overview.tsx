import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@heroui/react'

import { fetchOverview, fetchSchema } from '../../api/nl'
import { CmsPageHeader } from '../../components/cms/CmsPageHeader'

/** 概览：各业务域规模 + 三项数据健康度，点数字直达对应页面。 */
function OverviewPage() {
  const navigate = useNavigate()
  const ov = useQuery({ queryKey: ['nl-overview'], queryFn: fetchOverview })
  const schema = useQuery({ queryKey: ['nl-schema'], queryFn: fetchSchema })
  const d = ov.data

  const labelOf = (kind: string) =>
    schema.data?.kinds.find((k) => k.kind === kind)?.label ?? kind

  return (
    <div className="p-1 md:p-2">
      <CmsPageHeader title="概览" desc="内容规模、数据健康度与前台快捷直达" />

      <div className="mb-5 grid grid-cols-1 md:grid-cols-3 gap-2.5">
        <a
          href="/merit/"
          className="group flex items-center justify-between gap-3 rounded-[4px] border border-[#C99B62] bg-[#FAF1E2] px-4 py-3 text-left transition-colors hover:border-[#9C1228] hover:bg-[#FDF6EA]"
        >
          <div>
            <div className="text-[11px] font-medium tracking-[0.08em] text-[#9C1228]">
              在线祈福 · 点灯供佛
            </div>
            <div className="mt-0.5 font-serif text-[15px] font-semibold text-[#472A18]">
              进入「弘法利生 / 点灯祈福」页
            </div>
            <div className="mt-0.5 text-[11.5px] text-[#7A5C43]">
              线上测试算价、真实二维码与加密回调入账
            </div>
          </div>
          <span className="text-[13px] font-medium text-[#9C1228] group-hover:translate-x-0.5 transition-transform">
            前往 →
          </span>
        </a>

        <a
          href="/merit/?mode=kiosk"
          className="group flex items-center justify-between gap-3 rounded-[4px] border border-[#DCD3C1] bg-[#FBF8F1] px-4 py-3 text-left transition-colors hover:border-[#1C3A2C]"
        >
          <div>
            <div className="text-[11px] font-medium tracking-[0.08em] text-[#2F6B4F]">
              室内平板模式 · 扫码引导
            </div>
            <div className="mt-0.5 font-serif text-[15px] font-semibold text-[#14201A]">
              打开殿堂平板大屏页
            </div>
            <div className="mt-0.5 text-[11.5px] text-[#6E7A72]">
              大触控按钮、手机扫码支付与空闲自动复位
            </div>
          </div>
          <span className="text-[13px] font-medium text-[#1C3A2C] group-hover:translate-x-0.5 transition-transform">
            打开 →
          </span>
        </a>

        <div className="flex items-center justify-between gap-3 rounded-[4px] border border-[#DCD3C1] bg-[#FBF8F1] px-4 py-3">
          <div>
            <div className="text-[11px] font-medium tracking-[0.08em] text-[#6E7A72]">
              功德台账与微官网
            </div>
            <div className="mt-0.5 font-serif text-[15px] font-semibold text-[#14201A]">
              后台管理与 H5 入口
            </div>
            <div className="mt-1.5 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void navigate({ to: '/nl/merit' })}
                className="rounded-[3px] bg-[#1C3A2C] px-2.5 py-1 text-[11.5px] font-medium text-[#F7F3EA] hover:bg-[#14291F]"
              >
                功德管理台
              </button>
              <a
                href="/H5/"
                className="rounded-[3px] border border-[#DCD3C1] bg-white px-2.5 py-1 text-[11.5px] text-[#3C4A41] hover:border-[#1C3A2C]"
              >
                访问 H5 主页 →
              </a>
            </div>
          </div>
        </div>
      </div>

      {ov.isLoading && <div className="text-sm text-gray-500">加载中…</div>}

      {d && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-5">
            <Stat label="内容总数" value={d.articles} hint="不含附件" />
            <Stat label="分类" value={d.categories} hint="7 个维度" />
            <Stat label="附件" value={d.attachments} hint="图片 / 视频" />
            <Stat label="字段元数据" value={d.fieldDefs} hint="ext_json 的说明书" />
          </div>

          <div className="mb-5">
            <div className="text-[11.5px] uppercase tracking-wider text-gray-400 mb-2">业务域</div>
            <div className="flex flex-wrap gap-2">
              {Object.entries(d.byKind)
                .filter(([, n]) => n > 0)
                .sort((a, b) => b[1] - a[1])
                .map(([kind, n]) => (
                  <button
                    key={kind}
                    type="button"
                    className="border border-os-border px-3 py-1.5 text-[12.5px] hover:border-os-text-primary"
                    onClick={() => void navigate({ to: '/nl/content' })}
                    title={`去「内容管理」查看 ${labelOf(kind)}`}
                  >
                    {labelOf(kind)}
                    <span className="ml-1.5 text-gray-400">{n}</span>
                  </button>
                ))}
            </div>
          </div>

          <div>
            <div className="text-[11.5px] uppercase tracking-wider text-gray-400 mb-2">数据健康度</div>
            <div className="space-y-2">
              <Health
                ok={d.health.uncategorized === 0}
                title="有分类维度但没挂分类"
                count={d.health.uncategorized}
                good="所有该分类的内容都已挂分类"
                items={d.health.uncategorizedItems.map((x) => `${labelOf(x.kind)} · ${x.title}`)}
                action={
                  d.health.uncategorized > 0 ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onPress={() => void navigate({ to: '/nl/content' })}
                    >
                      去处理
                    </Button>
                  ) : null
                }
              />
              <Health
                ok={d.health.orphanAttachments === 0}
                title="找不到归属内容的附件"
                count={d.health.orphanAttachments}
                good="没有孤儿附件"
                items={[]}
                action={null}
              />
            </div>
          </div>
        </>
      )}
    </div>
  )
}

function Stat({ label, value, hint }: { label: string; value: number; hint: string }) {
  return (
    <div className="border border-os-border px-3 py-2.5">
      <div className="text-[11.5px] text-gray-400">{label}</div>
      <div className="text-[22px] font-semibold leading-tight">{value}</div>
      <div className="text-[11px] text-gray-400">{hint}</div>
    </div>
  )
}

interface HealthProps {
  ok: boolean
  title: string
  count: number
  good: string
  items: string[]
  action: React.ReactNode
}

function Health({ ok, title, count, good, items, action }: HealthProps) {
  return (
    <div
      className={`border px-3 py-2.5 ${ok ? 'border-os-border' : 'border-amber-200 bg-amber-50'}`}
    >
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-[13px]">
            <span className={ok ? 'text-emerald-600' : 'text-amber-700'}>{ok ? '正常' : '待处理'}</span>
            <span className="ml-2 text-os-text-secondary">{title}</span>
            {!ok && <span className="ml-2 font-mono text-amber-700">{count}</span>}
          </div>
          <div className="text-[11.5px] text-gray-400 mt-0.5">
            {ok ? good : items.slice(0, 5).join('；') || '点击右侧查看'}
          </div>
        </div>
        {action}
      </div>
    </div>
  )
}

export const Route = createFileRoute('/nl/overview')({
  component: OverviewPage,
})
