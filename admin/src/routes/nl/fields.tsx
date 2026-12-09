import { createFileRoute } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@heroui/react'

import { fetchSchema, patchField, type FieldDef } from '../../api/nl'
import { CmsDataTable, type CmsColumn } from '../../components/cms/CmsDataTable'
import { CmsPageHeader } from '../../components/cms/CmsPageHeader'
import { CmsToolbar } from '../../components/cms/CmsToolbar'

/**
 * 字段说明：field_def 的可视化。
 *
 * 这一页存在的理由只有一个 —— `ext_json` 不能是黑盒。每一行回答三个问题：
 * 这个字段是什么（label/说明）、存在哪里（store/物理列）、从哪来（原 MySQL 列）。
 *
 * 可编辑的只有「标签 / 说明 / 必填 / 排序」；`store` 与 `field_key` 不允许改，
 * 改了会让存量数据的落库位置瞬间失配。
 */
function FieldsPage() {
  const qc = useQueryClient()
  const [kind, setKind] = useState('')
  const [kw, setKw] = useState('')
  const [editing, setEditing] = useState<FieldDef | null>(null)

  const schema = useQuery({ queryKey: ['nl-schema'], queryFn: fetchSchema })

  // 默认落在第一个业务域：`*` 通用字段会在 11 个域里各展开一遍，
  // 「全部」视图有 260+ 行，全是重复，只适合全局搜索时用。
  const kinds = schema.data?.kinds ?? []
  const active = kind || kinds[0]?.kind || '*'

  const rows = useMemo(() => {
    const q = kw.trim().toLowerCase()
    // 单个域直接用该域的 fields（服务端已把 `*` 通用字段合并进来）；
    // 「全部」视图要把通用字段去重 —— 否则 title/status 会重复 11 次。
    let flat: FieldDef[]
    if (active === '*') {
      const seen = new Set<string>()
      flat = []
      for (const k of kinds) {
        for (const f of k.fields) {
          if (f.kind === '*') {
            if (seen.has(f.key)) continue
            seen.add(f.key)
          }
          flat.push(f)
        }
      }
    } else {
      flat = kinds.find((k) => k.kind === active)?.fields ?? []
    }
    if (!q) return flat
    return flat.filter(
      (f) =>
        f.key.toLowerCase().includes(q) ||
        f.label.toLowerCase().includes(q) ||
        f.desc.toLowerCase().includes(q) ||
        (f.legacyColumn ?? '').toLowerCase().includes(q),
    )
  }, [kinds, active, kw])

  const columns: CmsColumn<FieldDef>[] = [
    {
      id: 'key',
      header: '字段',
      isRowHeader: true,
      render: (f) => (
        <div>
          <span className="font-mono text-[12.5px]">{f.key}</span>
          <span className="ml-2 text-[11.5px] text-gray-400">{f.label}</span>
        </div>
      ),
    },
    {
      id: 'kind',
      header: '业务域',
      render: (f) => <span className="text-[12px] text-gray-500">{f.kind}</span>,
    },
    {
      id: 'store',
      header: '落库位置',
      render: (f) => <StoreBadge store={f.store} column={f.column} />,
    },
    {
      id: 'legacy',
      header: '原 MySQL 列',
      render: (f) => (
        <span className="font-mono text-[11.5px] text-gray-400">{f.legacyColumn || '—'}</span>
      ),
    },
    {
      id: 'widget',
      header: '控件',
      render: (f) => <span className="text-[12px]">{f.widget}</span>,
    },
    {
      id: 'required',
      header: '必填',
      render: (f) => (f.required ? <span className="text-red-500 text-[12px]">是</span> : '—'),
    },
    {
      id: 'desc',
      header: '说明',
      render: (f) => (
        <span className="text-[12px] text-gray-600 line-clamp-2 max-w-[26rem] inline-block" title={f.desc}>
          {f.desc || <span className="text-gray-300">（未填写）</span>}
        </span>
      ),
    },
  ]

  return (
    <div className="p-1 md:p-2">
      <CmsPageHeader
        title="字段说明"
        desc="ext_json 里每个键都在这里有一行；参与筛选的字段必须是列，只展示的才进 JSON"
      />

      <div className="flex flex-wrap items-center gap-1.5 mb-3">
        <button
          type="button"
          onClick={() => setKind('*')}
          className={`at-tab${active === '*' ? ' is-on' : ''}`}
        >
          全部
        </button>
        {kinds.map((k) => (
          <button
            key={k.kind}
            type="button"
            onClick={() => setKind(k.kind)}
            className={`at-tab${active === k.kind ? ' is-on' : ''}`}
            title={k.hint}
          >
            {k.label || k.kind}
          </button>
        ))}
      </div>

      <CmsToolbar
        searchPlaceholder="搜索字段名 / 标签 / 说明 / 原列名…"
        searchValue={kw}
        onSearchChange={setKw}
      >
        <span className="text-[11.5px] text-gray-400">共 {rows.length} 个字段</span>
      </CmsToolbar>

      <CmsDataTable
        columns={columns}
        rows={rows}
        rowKey={(f) => `${f.kind}.${f.key}`}
        isLoading={schema.isLoading}
        emptyTitle="没有匹配的字段"
        emptyHint="换个关键词，或先跑一次元数据播种"
        actions={(f) => (
          <Button variant="ghost" size="sm" onPress={() => setEditing(f)}>
            编辑
          </Button>
        )}
      />

      {editing && (
        <EditFieldDialog
          field={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null)
            await qc.invalidateQueries({ queryKey: ['nl-schema'] })
          }}
        />
      )}
    </div>
  )
}

function StoreBadge({ store, column }: { store: FieldDef['store']; column: string | null }) {
  const map: Record<string, { text: string; cls: string }> = {
    column: { text: `列${column ? ` · ${column}` : ''}`, cls: 'text-blue-600' },
    ext: { text: 'JSON', cls: 'text-purple-600' },
    category: { text: '分类表', cls: 'text-emerald-600' },
    derived: { text: '派生', cls: 'text-gray-400' },
  }
  const m = map[store] ?? { text: store, cls: '' }
  return <span className={`text-[12px] ${m.cls}`}>{m.text}</span>
}

const INPUT =
  'w-full h-9 px-2.5 text-[13px] border border-os-border bg-transparent outline-none focus:border-os-text-primary'

function EditFieldDialog({
  field,
  onClose,
  onSaved,
}: {
  field: FieldDef
  onClose: () => void
  onSaved: () => void | Promise<void>
}) {
  const [label, setLabel] = useState(field.label)
  const [desc, setDesc] = useState(field.desc)
  const [required, setRequired] = useState(field.required)
  const [sortOrder, setSortOrder] = useState(String(field.sortOrder))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async () => {
    setBusy(true)
    setError('')
    try {
      await patchField(field.kind, field.key, {
        label,
        desc,
        required,
        sortOrder: Number(sortOrder),
      })
      await onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  // portal 到 body：MainLayout 的 transform 会让 fixed 相对内容区定位。
  return createPortal(
    <div className="fixed inset-0 z-[100] bg-black/40 flex items-start justify-center py-16 px-4">
      <div className="w-full max-w-lg bg-[var(--os-surface,#fff)] border border-os-border shadow-xl">
        <div className="px-4 py-3 border-b border-os-border">
          <div className="text-[14px] font-medium">
            {field.kind} · <span className="font-mono">{field.key}</span>
          </div>
          <div className="text-[11.5px] text-gray-400 mt-0.5">
            落库位置 {field.store}
            {field.column ? ` → ${field.column}` : ''}，此属性不可修改
          </div>
        </div>
        <div className="px-4 py-3 space-y-3">
          <div>
            <div className="text-[12px] text-os-text-secondary mb-1">标签</div>
            <input className={INPUT} value={label} onChange={(e) => setLabel(e.target.value)} />
          </div>
          <div>
            <div className="text-[12px] text-os-text-secondary mb-1">说明</div>
            <textarea
              className="w-full min-h-24 px-2.5 py-2 text-[13px] border border-os-border bg-transparent outline-none"
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
            />
          </div>
          <div className="flex gap-3 items-end">
            <div className="flex-1">
              <div className="text-[12px] text-os-text-secondary mb-1">排序</div>
              <input
                className={INPUT}
                type="number"
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value)}
              />
            </div>
            <label className="inline-flex items-center gap-2 pb-2 text-[13px]">
              <input
                type="checkbox"
                checked={required}
                onChange={(e) => setRequired(e.target.checked)}
              />
              必填
            </label>
          </div>
        </div>
        {error && (
          <div className="px-4 py-2 text-[12px] text-red-600 bg-red-50 border-t border-red-100">
            {error}
          </div>
        )}
        <div className="flex justify-end gap-2 px-4 py-3 border-t border-os-border">
          <Button variant="ghost" size="sm" onPress={onClose}>
            取消
          </Button>
          <Button
            variant="primary"
            size="sm"
            className="at-btn-primary"
            isDisabled={busy}
            onPress={() => void submit()}
          >
            {busy ? '保存中…' : '保存'}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

export const Route = createFileRoute('/nl/fields')({
  component: FieldsPage,
})
