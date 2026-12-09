import { useMemo, useState } from 'react'
import { Button } from '@heroui/react'

import type { FieldDef } from '../../api/nl'

/**
 * view_schema 可视化编排。
 *
 * 设计取舍：不做拖拽画布，做「区块列表 + 字段选择器」。
 * 理由：详情页的结构是线性的（从上到下一串区块），拖拽的自由度用不上，
 * 反而让运营困惑「这个块能放到哪里」。上下移 + 增删已经覆盖真实需求，
 * 而字段选择器把「手写 /ext/ageRange」变成「选『适合年龄』」——这才是门槛所在。
 *
 * 产物仍是标准 view_schema JSON，高级用户可以直接切到 JSON 页签改。
 */

interface Block {
  type: string
  props: Record<string, unknown>
  when?: Record<string, unknown>
}

interface Props {
  kind: string
  value: Record<string, unknown>
  onChange: (next: Record<string, unknown>) => void
  /** 字段元数据，用于下拉候选 */
  fields: FieldDef[]
  /** 预览用的版本 id（草稿保存后才有） */
  previewId?: string
  /** 预览用的样例内容 id */
  sampleId?: string
  onSave: () => void
  saving?: boolean
}

const BLOCKS = [
  { type: 'hero', label: '头图 / 视频', desc: '图集或视频，取自附件或封面' },
  { type: 'title', label: '标题与标签', desc: '主标题 + 分类标签' },
  { type: 'price', label: '价格', desc: '有价格才显示' },
  { type: 'infoRows', label: '信息行', desc: '图标 + 名称 + 值的列表' },
  { type: 'tabs', label: '富文本页签', desc: '正文 / 须知等多页签' },
  { type: 'specs', label: '规格与费用', desc: '关联的规格表' },
  { type: 'venues', label: '关联场馆', desc: '跳转到场馆详情' },
  { type: 'actionBar', label: '底部操作栏', desc: '电话 + 主按钮' },
] as const

const LABEL_OF: Record<string, string> = Object.fromEntries(
  BLOCKS.map((b) => [b.type, b.label]),
)

/** 每种区块的默认 props —— 新增时先给一个能跑通的配置 */
function defaultProps(type: string): Record<string, unknown> {
  switch (type) {
    case 'hero':
      return { images: '$bind:/media/images', videos: '$bind:/media/videos', cover: '$bind:/cover' }
    case 'title':
      return { text: '$bind:/title', tags: '$bind:/categories/names' }
    case 'price':
      return { amount: '$bind:/priceYuan' }
    case 'infoRows':
      return { rows: [] }
    case 'tabs':
      return { tabs: [{ label: '详情', html: '$bind:/content' }] }
    case 'specs':
      return { title: '可选规格与费用', items: '$bind:/relations/specs' }
    case 'venues':
      return { title: '关联场馆', items: '$bind:/relations/venues' }
    case 'actionBar':
      return { phone: '$bind:/contact', primaryText: '立即咨询' }
    default:
      return {}
  }
}

/** 字段 → 可绑定路径。只暴露渲染器真正支持的命名空间。 */
function fieldOptions(fields: FieldDef[]) {
  const out: Array<{ value: string; label: string }> = [
    { value: '$bind:/title', label: '标题' },
    { value: '$bind:/summary', label: '摘要' },
    { value: '$bind:/content', label: '正文' },
    { value: '$bind:/priceYuan', label: '价格（元）' },
    { value: '$bind:/address', label: '地址' },
    { value: '$bind:/contact', label: '联系电话' },
  ]
  fields
    .filter((f) => f.store === 'ext' && f.key !== '_v')
    .forEach((f) => {
      out.push({ value: `$bind:/ext/${f.key}`, label: `${f.label}（扩展字段）` })
    })
  return out
}

/**
 * 按字段元数据铺一版默认布局：主字段进信息行，正文进页签。
 * 这是「从零开始配一个域」最省事的方式，之后再用上下移/增删微调。
 */
function generate(fields: FieldDef[], kind: string): Block[] {
  const rows = fields
    .filter((f) => f.store === 'ext' && f.group === 'main' && f.key !== '_v')
    .slice(0, 6)
    .map((f) => ({ label: f.label, value: `$bind:/ext/${f.key}` }))

  const blocks: Block[] = [
    { type: 'hero', props: defaultProps('hero') },
    { type: 'title', props: defaultProps('title') },
    { type: 'price', props: defaultProps('price') },
  ]
  if (rows.length) blocks.push({ type: 'infoRows', props: { rows } })
  if (kind !== 'venue' && kind !== 'company') {
    blocks.push({ type: 'venues', props: defaultProps('venues') })
  }
  blocks.push({ type: 'tabs', props: defaultProps('tabs') })
  blocks.push({ type: 'actionBar', props: defaultProps('actionBar') })
  return blocks
}

function bindLabel(v: unknown, opts: Array<{ value: string; label: string }>) {
  const s = String(v || '')
  const hit = opts.find((o) => o.value === s)
  return hit ? hit.label : s
}

export function ViewSchemaEditor({
  kind,
  value,
  onChange,
  fields,
  previewId,
  sampleId,
  onSave,
  saving,
}: Props) {
  const [sel, setSel] = useState(-1)
  const blocks = useMemo(() => (Array.isArray(value.blocks) ? (value.blocks as Block[]) : []), [value])
  const opts = useMemo(() => fieldOptions(fields), [fields])

  const commit = (next: Block[]) =>
    onChange({
      ...value,
      code: value.code || `${kind}_detail`,
      version: value.version || 1,
      designWidth: value.designWidth || 750,
      blocks: next,
    })

  const patch = (i: number, p: Partial<Block>) => {
    const next = blocks.slice()
    next[i] = { ...next[i], ...p }
    commit(next)
  }

  const move = (i: number, d: number) => {
    const j = i + d
    if (j < 0 || j >= blocks.length) return
    const next = blocks.slice()
    ;[next[i], next[j]] = [next[j], next[i]]
    commit(next)
    setSel(j)
  }

  const add = (type: string) => {
    commit([...blocks, { type, props: defaultProps(type) }])
    setSel(blocks.length)
  }

  const remove = (i: number) => {
    commit(blocks.filter((_, k) => k !== i))
    setSel(-1)
  }

  const previewSrc = previewId && sampleId
    ? `/H5/?preview=${encodeURIComponent(previewId)}#/${kind}/${sampleId}`
    : ''

  const cur = sel >= 0 ? blocks[sel] : null
  const curProps = (cur?.props || {}) as Record<string, unknown>

  return (
    <div className="grid grid-cols-[1fr_300px] gap-3">
      {/* 左：区块序列 */}
      <div className="border border-os-border rounded-lg overflow-hidden">
        <div className="px-3 py-2 border-b border-os-border flex items-center gap-2 flex-wrap">
          <span className="text-[12px] text-os-text-muted">区块序列（从上到下）</span>
          <div className="ml-auto flex items-center gap-1 flex-wrap">
            <Button size="sm" variant="ghost" onPress={() => { commit(generate(fields, kind)); setSel(-1) }}>
              从字段生成
            </Button>
            {BLOCKS.map((b) => (
              <Button key={b.type} size="sm" variant="ghost" onPress={() => add(b.type)}>
                + {b.label}
              </Button>
            ))}
          </div>
        </div>

        <div className="max-h-[320px] overflow-auto">
          {blocks.length === 0 && (
            <div className="p-6 text-center text-[12px] text-os-text-muted">
              还没有区块。点上方按钮添加，或用「从字段生成」自动铺一版。
            </div>
          )}
          {blocks.map((b, i) => (
            <div
              key={i}
              onClick={() => setSel(i)}
              className={`flex items-center gap-2 px-3 py-2 border-b border-os-border/60 cursor-pointer ${
                sel === i ? 'bg-os-surface-muted' : 'hover:bg-os-surface-muted/60'
              }`}
            >
              <span className="text-[11px] text-os-text-muted w-5">{i + 1}</span>
              <span className="text-[12.5px] font-medium text-os-text-primary">
                {LABEL_OF[b.type] || b.type}
              </span>
              <span className="text-[11px] text-os-text-muted truncate flex-1">
                {b.type === 'infoRows'
                  ? `${(b.props.rows as unknown[])?.length || 0} 行`
                  : b.type === 'tabs'
                    ? `${(b.props.tabs as unknown[])?.length || 0} 个页签`
                    : ''}
              </span>
              <button
                onClick={(e) => { e.stopPropagation(); move(i, -1) }}
                disabled={i === 0}
                className="px-1.5 text-xs border border-os-border rounded disabled:opacity-30"
              >↑</button>
              <button
                onClick={(e) => { e.stopPropagation(); move(i, 1) }}
                disabled={i === blocks.length - 1}
                className="px-1.5 text-xs border border-os-border rounded disabled:opacity-30"
              >↓</button>
              <button
                onClick={(e) => { e.stopPropagation(); remove(i) }}
                className="px-1.5 text-xs border border-os-border rounded text-os-danger"
              >删</button>
            </div>
          ))}
        </div>

        {/* 属性面板 */}
        {cur && (
          <div className="p-3 border-t border-os-border bg-os-surface-muted/30">
            <div className="text-[12px] font-medium mb-2">
              {LABEL_OF[cur.type] || cur.type} 属性
            </div>

            {cur.type === 'infoRows' && (
              <InfoRowsEditor
                rows={(curProps.rows as Array<Record<string, string>>) || []}
                opts={opts}
                onChange={(rows) => patch(sel, { props: { ...curProps, rows } })}
              />
            )}

            {cur.type === 'tabs' && (
              <TabsEditor
                tabs={(curProps.tabs as Array<Record<string, string>>) || []}
                opts={opts}
                onChange={(tabs) => patch(sel, { props: { ...curProps, tabs } })}
              />
            )}

            {(cur.type === 'hero' || cur.type === 'title' || cur.type === 'price') && (
              <div className="text-[12px] text-os-text-muted">
                该区块的绑定已按惯例配好（{Object.keys(curProps).join(' / ')}），
                一般不需要改；要改请切到 JSON 页签。
              </div>
            )}

            {(cur.type === 'venues' || cur.type === 'specs') && (
              <div className="space-y-2">
                <label className="block text-[11px] text-os-text-muted">区块标题</label>
                <input
                  value={String(curProps.title || '')}
                  onChange={(e) => patch(sel, { props: { ...curProps, title: e.target.value } })}
                  className="w-full border border-os-border px-2 py-1 text-[12px]"
                />
                <div className="text-[11px] text-os-text-muted">
                  数据来源：{String(curProps.items || '')}（关联数据，改不了来源）
                </div>
              </div>
            )}

            {cur.type === 'actionBar' && (
              <div className="space-y-2">
                <label className="block text-[11px] text-os-text-muted">主按钮文案</label>
                <input
                  value={String(curProps.primaryText || '')}
                  onChange={(e) => patch(sel, { props: { ...curProps, primaryText: e.target.value } })}
                  className="w-full border border-os-border px-2 py-1 text-[12px]"
                />
                <div className="text-[11px] text-os-text-muted">
                  电话取 {String(curProps.phone || '')}，为空则不显示电话按钮。
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 右：实时预览 */}
      <div className="border border-os-border rounded-lg overflow-hidden flex flex-col">
        <div className="px-3 py-2 border-b border-os-border flex items-center gap-2">
          <span className="text-[12px] text-os-text-muted">预览</span>
          <Button size="sm" variant="primary" className="ml-auto" isDisabled={saving} onPress={onSave}>
            {saving ? '保存中…' : '保存并刷新预览'}
          </Button>
        </div>
        {previewSrc ? (
          <iframe
            key={previewId}
            src={previewSrc}
            title="预览"
            className="w-full flex-1 min-h-[420px] border-0 bg-white"
          />
        ) : (
          <div className="flex-1 flex items-center justify-center p-4 text-center text-[11.5px] text-os-text-muted">
            先「建草稿」并保存，才能用未发布的配置预览真实内容。
          </div>
        )}
        <div className="px-3 py-1.5 text-[10.5px] text-os-text-muted border-t border-os-border">
          预览走 <code>?preview=&lt;版本id&gt;</code>，用的是真实内容数据，不是假数据。
        </div>
      </div>
    </div>
  )
}

function InfoRowsEditor({
  rows,
  opts,
  onChange,
}: {
  rows: Array<Record<string, string>>
  opts: Array<{ value: string; label: string }>
  onChange: (rows: Array<Record<string, string>>) => void
}) {
  const set = (i: number, k: string, v: string) => {
    const next = rows.slice()
    next[i] = { ...next[i], [k]: v }
    onChange(next)
  }
  return (
    <div className="space-y-1">
      {rows.map((r, i) => (
        <div key={i} className="flex items-center gap-1">
          <input
            value={String(r.label || '')}
            onChange={(e) => set(i, 'label', e.target.value)}
            placeholder="名称"
            className="w-24 border border-os-border px-1.5 py-1 text-[11.5px]"
          />
          <select
            value={String(r.value || '')}
            onChange={(e) => set(i, 'value', e.target.value)}
            className="flex-1 border border-os-border px-1.5 py-1 text-[11.5px]"
          >
            <option value="">选择字段…</option>
            {opts.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
            {r.value && !opts.some((o) => o.value === r.value) && (
              <option value={r.value}>{bindLabel(r.value, opts)}</option>
            )}
          </select>
          <button
            onClick={() => onChange(rows.filter((_, k) => k !== i))}
            className="px-1 text-[11px] border border-os-border rounded text-os-danger"
          >删</button>
        </div>
      ))}
      <Button size="sm" variant="ghost" onPress={() => onChange([...rows, { label: '', value: '' }])}>
        + 加一行
      </Button>
    </div>
  )
}

function TabsEditor({
  tabs,
  opts,
  onChange,
}: {
  tabs: Array<Record<string, string>>
  opts: Array<{ value: string; label: string }>
  onChange: (tabs: Array<Record<string, string>>) => void
}) {
  const set = (i: number, k: string, v: string) => {
    const next = tabs.slice()
    next[i] = { ...next[i], [k]: v }
    onChange(next)
  }
  return (
    <div className="space-y-1">
      {tabs.map((t, i) => (
        <div key={i} className="flex items-center gap-1">
          <input
            value={String(t.label || '')}
            onChange={(e) => set(i, 'label', e.target.value)}
            placeholder="页签名"
            className="w-24 border border-os-border px-1.5 py-1 text-[11.5px]"
          />
          <select
            value={String(t.html || '')}
            onChange={(e) => set(i, 'html', e.target.value)}
            className="flex-1 border border-os-border px-1.5 py-1 text-[11.5px]"
          >
            <option value="">选择内容…</option>
            {opts.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
            {t.html && !opts.some((o) => o.value === t.html) && (
              <option value={t.html}>{bindLabel(t.html, opts)}</option>
            )}
          </select>
          <button
            onClick={() => onChange(tabs.filter((_, k) => k !== i))}
            className="px-1 text-[11px] border border-os-border rounded text-os-danger"
          >删</button>
        </div>
      ))}
      <Button size="sm" variant="ghost" onPress={() => onChange([...tabs, { label: '', html: '' }])}>
        + 加一个页签
      </Button>
    </div>
  )
}
