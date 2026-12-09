import { useEffect, useState } from 'react'
import { getToken } from '../../api/client'

/**
 * 官网首页模板配置（南岭禅寺）。
 *
 * 真源是 content_type_versions(kind=home_layout)，经 /zb/api/v2/site_template
 * 读写：GET 公开读（官网 /site 自己也读这个），POST 管理台写（owner/editor JWT）。
 * 官网 webdist/assets/js/site.js 的 applyTemplate() 消费这份配置：
 *   - layout：版式（classic 宣纸多栏 / zen 玄色禅意 / palace 唐风宫式）
 *   - sections：区块开关（0 隐藏 / 1 显示）
 *   - surfaces.site：官网区块顺序（即渲染顺序）
 *   - site：站点名 / 标语 / 副标 / 许可证编号 / ICP 备案 / 合规说明
 * 三套版式共用同一 HTML 骨架与同一份数据，只切 CSS，切换不丢内容。
 * 拿不到配置时官网回退 data.js 静态值，后台面板也给出明确提示，不假装保存成功。
 */
const API = '/zb/api/v2/site_template'
const HEALTH = '/zb/api/v2/health'

/** 版式目录：key 与后端 LAYOUTS 白名单一致，与 theme-*.css 一一对应。 */
const LAYOUTS = [
  { key: 'classic', name: '宣纸多栏', desc: '米色宣纸 · 朱红鎏金 · 三栏法讯' },
  { key: 'zen', name: '玄色禅意', desc: '墨黑金线 · 竖排标题 · 单栏浸入' },
  { key: 'palace', name: '唐风宫式', desc: '朱墙中轴 · 匾额标题 · 金框重彩' },
] as const

// 区块目录：key 与 webdist/index.html 每个 <section> 的 id 一一对应，
// 与后端 SECTION_CATALOG 保持一致（真源在后端，这里只做展示兜底）。
const CATALOG = [
  { key: 'hero', label: '首屏大图', hint: '主视觉与行动按钮' },
  { key: 'ticker', label: '法讯快讯条', hint: '顶部滚动法讯' },
  { key: 'yaowen', label: '要闻 · 重点文章', hint: '重点文章大卡（后台文章勾「重点」即出现）' },
  { key: 'shanmen', label: '山门 · 寺院概况', hint: '寺院简介与始建沿革' },
  { key: 'fahui', label: '法讯通启', hint: '三栏资讯 + 近期法会' },
  { key: 'chashan', label: '殿堂与胜迹', hint: '殿堂卡片墙' },
  { key: 'jiaoguan', label: '教观 · 行门 · 法脉', hint: '三大支柱' },
  { key: 'canon', label: '经论荐读', hint: '经论书单' },
  { key: 'futian', label: '福田功德', hint: '福田项目说明（不设在线收款）' },
  { key: 'ketang', label: '来寺与客堂', hint: '交通、客堂咨询、问答' },
  { key: 'footer', label: '页脚', hint: '站点导航与资质信息' },
]

const DEFAULT_ORDER = CATALOG.map((c) => c.key)

interface Site {
  title: string
  tagline: string
  sub: string
  license: string
  icp: string
  legalNote: string
}

interface Template {
  layout: string
  sections: Record<string, number>
  order: string[]
  site: Site
}

const DEFAULT: Template = {
  layout: 'classic',
  sections: Object.fromEntries(CATALOG.map((s) => [s.key, 1])),
  order: [...DEFAULT_ORDER],
  site: {
    title: '南岭禅寺',
    tagline: '教宗天台 · 行归净土',
    sub: '耒阳 · 鹿岐峰',
    license: '',
    icp: '',
    legalNote:
      '本站仅作寺院信息展示，不开展线上宗教活动，不设线上功德箱与网络募捐；法会、祈福、福田登记一律经客堂办理。',
  },
}

/** 后端返回 { sections, surfaces:{site:[...]}, site:{...}, catalog:[...] }，摊平成面板结构。 */
function merge(raw: any): Template {
  if (!raw || typeof raw !== 'object') return DEFAULT
  const sections: Record<string, number> = { ...DEFAULT.sections }
  for (const c of CATALOG) {
    const v = raw?.sections?.[c.key]
    sections[c.key] = v === 0 || v === false ? 0 : 1
  }
  const given = Array.isArray(raw?.surfaces?.site) ? raw.surfaces.site : []
  const order = given.filter((k: unknown) => typeof k === 'string' && CATALOG.some((c) => c.key === k))
  const layout = LAYOUTS.some((l) => l.key === raw?.layout) ? String(raw.layout) : 'classic'
  return {
    layout,
    sections,
    order: order.length ? Array.from(new Set(order)) : [...DEFAULT_ORDER],
    site: {
      title: String(raw?.site?.title ?? DEFAULT.site.title),
      tagline: String(raw?.site?.tagline ?? DEFAULT.site.tagline),
      sub: String(raw?.site?.sub ?? DEFAULT.site.sub),
      license: String(raw?.site?.license ?? ''),
      icp: String(raw?.site?.icp ?? ''),
      legalNote: String(raw?.site?.legalNote ?? DEFAULT.site.legalNote),
    },
  }
}

/** 摊平结构 → 后端期望结构。 */
function toPayload(tpl: Template) {
  return {
    layout: tpl.layout,
    sections: tpl.sections,
    surfaces: { site: tpl.order },
    site: tpl.site,
  }
}

const box = 'rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-4 mb-4'
const label = 'block text-sm font-medium mb-2'
const field =
  'text-sm px-3 py-2 rounded border border-zinc-200 dark:border-zinc-700 bg-transparent w-full'

export function WebHomeTemplateSection() {
  const [tpl, setTpl] = useState<Template>(DEFAULT)
  const [deployed, setDeployed] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  useEffect(() => {
    let alive = true
    fetch(HEALTH)
      .then((r) => r.json())
      .then((j) => {
        if (!alive) return null
        const ok = !!(j?.data?.site_template)
        setDeployed(ok)
        if (!ok) return null
        return fetch(API).then((r) => r.json())
      })
      .then((j) => {
        if (!alive || !j?.data || !Object.keys(j.data).length) return
        setTpl(merge(j.data))
      })
      .catch(() => {
        if (alive) setDeployed(false)
      })
    return () => {
      alive = false
    }
  }, [])

  const setSection = (k: string, on: boolean) =>
    setTpl((p) => ({ ...p, sections: { ...p.sections, [k]: on ? 1 : 0 } }))
  const setSite = (k: keyof Site, v: string) =>
    setTpl((p) => ({ ...p, site: { ...p.site, [k]: v } }))
  const move = (key: string, delta: number) =>
    setTpl((p) => {
      const list = [...p.order]
      const i = list.indexOf(key)
      const j = i + delta
      if (i < 0 || j < 0 || j >= list.length) return p
      ;[list[i], list[j]] = [list[j], list[i]]
      return { ...p, order: list }
    })

  const save = async () => {
    const token = getToken()
    if (!token) {
      setMsg('未检测到登录凭据，请重新登录管理台')
      return
    }
    setBusy(true)
    setMsg('')
    try {
      const r = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(toPayload(tpl)),
      })
      const j = await r.json().catch(() => ({}))
      setMsg(
        r.ok && (j as any)?.ok !== false
          ? '已保存，官网刷新即生效 ✓'
          : `保存失败：HTTP ${r.status} ${(j as any)?.error || ''}`,
      )
    } catch (e) {
      setMsg(`保存失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="py-4 max-w-3xl">
      <div className="flex items-center justify-between mb-3">
        <div>
          <h3 className="text-base font-semibold">官网首页模板</h3>
          <p className="text-xs text-zinc-500 mt-1">
            配置官网首页的版式、区块开关、顺序与站点信息；与官网真实渲染同源，保存后刷新即生效。
          </p>
        </div>
        <div className="flex items-center gap-2">
          {/* 预览带 ?layout=，看到的是「当前选中但可能未保存」的版式，
              不用先保存再去官网确认。 */}
          <a
            href={`/?layout=${tpl.layout}`}
            target="_blank"
            rel="noreferrer"
            className="text-xs px-3 py-1.5 rounded border border-zinc-300 dark:border-zinc-600 hover:text-primary"
          >
            预览当前版式 ↗
          </a>
          <a
            href="/"
            target="_blank"
            rel="noreferrer"
            className="text-xs px-3 py-1.5 rounded border border-zinc-300 dark:border-zinc-600 hover:text-primary"
          >
            打开官网 ↗
          </a>
        </div>
      </div>

      {deployed === false && (
        <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 text-amber-800 text-xs p-3">
          后端尚未部署 /zb/api/v2/site_template（需重新编译 cms-server 并重启）。
          当前官网读取 data.js 静态值；重建后端后此页即可在线保存。
        </div>
      )}

      <div className={box}>
        <label className={label}>版式</label>
        <div className="grid grid-cols-3 gap-2">
          {LAYOUTS.map((l) => (
            <button
              key={l.key}
              onClick={() => setTpl((p) => ({ ...p, layout: l.key }))}
              className={`text-left p-3 rounded-lg border transition-colors ${
                tpl.layout === l.key
                  ? 'border-primary bg-primary/5'
                  : 'border-zinc-200 dark:border-zinc-700'
              }`}
            >
              <div className="text-sm font-medium">{l.name}</div>
              <div className="text-[11px] text-zinc-500 mt-1 leading-snug">{l.desc}</div>
            </button>
          ))}
        </div>
        <p className="text-[11px] text-zinc-500 mt-2">
          三套版式共用同一份内容与区块开关，只换视觉；切换不会丢内容。点右上「预览当前版式」可先看效果再保存。
        </p>
      </div>

      <div className={box}>
        <label className={label}>首页区块（勾选显示，上下调序）</label>
        <div className="space-y-1">
          {tpl.order.map((key, i, arr) => {
            const meta = CATALOG.find((c) => c.key === key)
            return (
              <div
                key={key}
                className="flex items-center gap-2 text-sm py-1 px-2 rounded hover:bg-zinc-50 dark:hover:bg-zinc-800"
              >
                <input
                  type="checkbox"
                  checked={!!tpl.sections[key]}
                  onChange={(e) => setSection(key, e.target.checked)}
                />
                <span className="flex-1">
                  {meta?.label || key}
                  {meta?.hint && <span className="text-[11px] text-zinc-400 ml-2">{meta.hint}</span>}
                </span>
                <span className="text-[11px] text-zinc-400">{key}</span>
                <button
                  onClick={() => move(key, -1)}
                  disabled={i === 0}
                  className="px-1.5 text-xs border border-zinc-200 dark:border-zinc-700 rounded disabled:opacity-30"
                  title="上移"
                >
                  ↑
                </button>
                <button
                  onClick={() => move(key, 1)}
                  disabled={i === arr.length - 1}
                  className="px-1.5 text-xs border border-zinc-200 dark:border-zinc-700 rounded disabled:opacity-30"
                  title="下移"
                >
                  ↓
                </button>
              </div>
            )
          })}
        </div>
        <p className="text-[11px] text-zinc-500 mt-2">
          列表即官网区块的显示顺序；取消勾选即隐藏该区块（对应导航锚点也会一并隐藏）。
        </p>
      </div>

      <div className={box}>
        <label className={label}>站点信息</label>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <span className="text-xs text-zinc-500">站点名称</span>
            <input
              value={tpl.site.title}
              onChange={(e) => setSite('title', e.target.value)}
              placeholder="南岭禅寺"
              className={field}
            />
          </div>
          <div>
            <span className="text-xs text-zinc-500">副标题</span>
            <input
              value={tpl.site.sub}
              onChange={(e) => setSite('sub', e.target.value)}
              placeholder="耒阳 · 鹿岐峰"
              className={field}
            />
          </div>
          <div className="col-span-2">
            <span className="text-xs text-zinc-500">标语（浏览器标题后缀）</span>
            <input
              value={tpl.site.tagline}
              onChange={(e) => setSite('tagline', e.target.value)}
              placeholder="教宗天台 · 行归净土"
              className={field}
            />
          </div>
        </div>
      </div>

      <div className={box}>
        <label className={label}>资质与合规信息（页脚展示）</label>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <span className="text-xs text-zinc-500">《互联网宗教信息服务许可证》编号</span>
            <input
              value={tpl.site.license}
              onChange={(e) => setSite('license', e.target.value)}
              placeholder="留空则页脚不展示该项"
              className={field}
            />
          </div>
          <div>
            <span className="text-xs text-zinc-500">ICP 备案号</span>
            <input
              value={tpl.site.icp}
              onChange={(e) => setSite('icp', e.target.value)}
              placeholder="留空则页脚不展示该项"
              className={field}
            />
          </div>
        </div>
        <div className="mt-3">
          <span className="text-xs text-zinc-500">合规说明（页脚固定文案）</span>
          <textarea
            value={tpl.site.legalNote}
            onChange={(e) => setSite('legalNote', e.target.value)}
            rows={2}
            className={field}
          />
        </div>
        <p className="text-[11px] text-amber-600 mt-2">
          合规红线：许可证编号与 ICP 备案未取得前请留空，页脚不会展示该行；取得后再填。
        </p>
      </div>

      <div className="flex items-center gap-3">
        <button
          onClick={save}
          disabled={busy || deployed === false}
          className="text-sm px-4 py-2 rounded bg-primary text-white disabled:opacity-50"
        >
          {busy ? '保存中…' : '保存到后台'}
        </button>
        <button
          onClick={() => {
            setTpl(DEFAULT)
            setMsg('已重置为默认，记得保存')
          }}
          className="text-sm px-4 py-2 rounded border border-zinc-300 dark:border-zinc-600"
        >
          恢复默认
        </button>
        {msg && <span className="text-xs text-zinc-600 dark:text-zinc-400">{msg}</span>}
      </div>
    </div>
  )
}
