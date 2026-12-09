import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@heroui/react'

import {
  createCategory,
  deleteCategory,
  fetchSchema,
  listAllCategories,
  updateCategory,
  type Category,
} from '../../api/nl'
import { CmsDataTable, type CmsColumn } from '../../components/cms/CmsDataTable'
import { CmsPageHeader } from '../../components/cms/CmsPageHeader'

/**
 * 分类管理：一张 category 表承接 7 个分类维度（scope）。
 *
 * scope 不是写死的常量，而是从字段元数据里 `optionsRef = category:xxx`
 * 反推出来的 —— 元数据加一个分类字段，这里就自动多一个维度。
 */
function CategoriesPage() {
  const qc = useQueryClient()
  const [scope, setScope] = useState('')
  const [editing, setEditing] = useState<Category | null>(null)
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')

  const schema = useQuery({ queryKey: ['nl-schema'], queryFn: fetchSchema })
  const all = useQuery({ queryKey: ['nl-all-categories'], queryFn: listAllCategories })

  // 栏目域（scope）→ 中文名
  //
  // 首选：字段元数据里的 `optionsRef: category:xxx`（旧业务每个域都有分类字段）。
  // 回退：南岭禅寺这套栏目是「一个栏目一个分类域」，且字段里没有 category 引用，
  //      若只认 optionsRef，页面会没有任何页签（表现为「没有内容」）。
  //      故按「有分类数据的 scope」+ 栏目标签 兜底，两边合并后再按栏目顺序排。
  const scopes = useMemo(() => {
    const kinds = schema.data?.kinds ?? []
    const labelOf = new Map(kinds.map((k) => [k.kind, k.label || k.kind]))
    const order = new Map(kinds.map((k, i) => [k.kind, i]))

    const found = new Map<string, string>()
    for (const k of kinds) {
      for (const f of k.fields) {
        const ref = f.optionsRef
        if (ref?.startsWith('category:')) {
          const code = ref.slice('category:'.length)
          if (!found.has(code)) found.set(code, f.label)
        }
      }
    }
    for (const c of all.data ?? []) {
      if (c.scope && !found.has(c.scope)) {
        found.set(c.scope, labelOf.get(c.scope) ?? c.scope)
      }
    }
    return [...found.entries()]
      .map(([code, label]) => ({ code, label, i: order.get(code) ?? 999 }))
      .sort((a, b) => a.i - b.i)
      .map(({ code, label }) => ({ code, label }))
  }, [schema.data, all.data])

  const activeScope = scope || scopes[0]?.code || ''
  useEffect(() => {
    if (!scope && scopes[0]) setScope(scopes[0].code)
  }, [scopes, scope])

  const rows = (all.data ?? []).filter((c) => c.scope === activeScope)

  const columns: CmsColumn<Category>[] = [
    {
      id: 'code',
      header: '编码',
      isRowHeader: true,
      render: (r) => <span className="font-mono text-[12.5px]">{r.code}</span>,
    },
    { id: 'name', header: '名称', render: (r) => r.name },
    {
      id: 'refs',
      header: '被引用',
      render: (r) => (
        <span className={r.refs ? 'text-[12.5px]' : 'text-gray-300 text-[12.5px]'}>
          {r.refs ?? 0} 条
        </span>
      ),
    },
    { id: 'sort', header: '排序', render: (r) => String(r.sortOrder) },
    {
      id: 'enabled',
      header: '启用',
      render: (r) => (
        <button
          type="button"
          className={r.enabled ? 'text-[12px] text-emerald-600' : 'text-[12px] text-gray-400'}
          onClick={async () => {
            await updateCategory(r.id, { enabled: !r.enabled })
            await qc.invalidateQueries({ queryKey: ['nl-all-categories'] })
          }}
        >
          {r.enabled ? '已启用' : '已停用'}
        </button>
      ),
    },
    {
      id: 'legacy',
      header: '原字典',
      render: (r) => (
        <span className="font-mono text-[11.5px] text-gray-400">{r.legacyCatalog || '—'}</span>
      ),
    },
  ]

  const remove = async (row: Category) => {
    setError('')
    if (!window.confirm(`确定删除分类「${row.name}」吗？`)) return
    try {
      await deleteCategory(row.id)
      await qc.invalidateQueries({ queryKey: ['nl-all-categories'] })
    } catch (e) {
      // 被内容引用时后端 409，这里把原因原样显示 —— 比「删除失败」有用得多
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="p-1 md:p-2">
      <CmsPageHeader
        title="分类"
        desc="分类维度由字段元数据派生；一个维度下的小程序筛选项就是这里的行"
        actions={
          <Button
            variant="primary"
            size="sm"
            className="at-btn-primary"
            onPress={() => {
              setEditing(null)
              setError('')
              setOpen(true)
            }}
          >
            + 新建分类
          </Button>
        }
      />

      <div className="flex flex-wrap items-center gap-1.5 mb-3">
        {scopes.map((s) => {
          const n = (all.data ?? []).filter((c) => c.scope === s.code).length
          const on = s.code === activeScope
          return (
            <button
              key={s.code}
              type="button"
              onClick={() => setScope(s.code)}
              className={`at-tab${on ? ' is-on' : ''}`}
              title={s.code}
            >
              {s.label}
              {/* 两个维度的中文名会撞（旧场馆业务的两个 scope 曾同名），
                  标出 scope 码才能区分，而不是靠顺序猜。 */}
              <span className="ml-1 text-[10px] text-gray-400 font-mono">{s.code}</span>
              <span className="at-tab-n">{n}</span>
            </button>
          )
        })}
      </div>

      {error && (
        <div className="mb-3 text-[12.5px] text-red-600 bg-red-50 border border-red-100 px-3 py-2">
          {error}
        </div>
      )}

      <CmsDataTable
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        isLoading={all.isLoading}
        onRetry={() => void all.refetch()}
        emptyTitle="这个维度还没有分类"
        emptyHint="点右上角新建，或从 MySQL 字典重新导入"
        actions={(row) => (
          <div className="flex gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              onPress={() => {
                setEditing(row)
                setError('')
                setOpen(true)
              }}
            >
              编辑
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="text-red-500"
              onPress={() => void remove(row)}
            >
              删除
            </Button>
          </div>
        )}
      />

      {open && (
        <CategoryDialog
          scope={activeScope}
          scopeLabel={scopes.find((s) => s.code === activeScope)?.label ?? activeScope}
          initial={editing}
          onClose={() => setOpen(false)}
          onSaved={async () => {
            setOpen(false)
            await qc.invalidateQueries({ queryKey: ['nl-all-categories'] })
          }}
          onError={setError}
        />
      )}
    </div>
  )
}

interface DialogProps {
  scope: string
  scopeLabel: string
  initial: Category | null
  onClose: () => void
  onSaved: () => void | Promise<void>
  onError: (msg: string) => void
}

const INPUT =
  'w-full h-9 px-2.5 text-[13px] border border-os-border bg-transparent outline-none focus:border-os-text-primary'

function CategoryDialog({ scope, scopeLabel, initial, onClose, onSaved, onError }: DialogProps) {
  const [code, setCode] = useState(initial?.code ?? '')
  const [name, setName] = useState(initial?.name ?? '')
  const [sortOrder, setSortOrder] = useState(String(initial?.sortOrder ?? 0))
  const [enabled, setEnabled] = useState(initial?.enabled ?? true)
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    setBusy(true)
    try {
      if (initial) {
        await updateCategory(initial.id, { name, sortOrder: Number(sortOrder), enabled })
      } else {
        if (!code.trim() || !name.trim()) {
          onError('编码与名称都必填')
          setBusy(false)
          return
        }
        await createCategory({
          scope,
          code: code.trim(),
          name: name.trim(),
          sortOrder: Number(sortOrder),
          enabled,
        })
      }
      await onSaved()
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  // portal 到 body：MainLayout 的 transform 会让 fixed 相对内容区定位。
  return createPortal(
    <div className="fixed inset-0 z-[100] bg-black/40 flex items-start justify-center py-16 px-4">
      <div className="w-full max-w-md bg-[var(--os-surface,#fff)] border border-os-border shadow-xl">
        <div className="px-4 py-3 border-b border-os-border text-[14px] font-medium">
          {initial ? '编辑分类' : `新建分类 · ${scopeLabel}`}
        </div>
        <div className="px-4 py-3 space-y-3">
          <div>
            <div className="text-[12px] text-os-text-secondary mb-1">编码</div>
            <input
              className={INPUT}
              value={code}
              disabled={!!initial}
              placeholder="如 01；与小程序约定的一致，发布后不要改"
              onChange={(e) => setCode(e.target.value)}
            />
          </div>
          <div>
            <div className="text-[12px] text-os-text-secondary mb-1">名称</div>
            <input className={INPUT} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="flex gap-3">
            <div className="flex-1">
              <div className="text-[12px] text-os-text-secondary mb-1">排序</div>
              <input
                className={INPUT}
                type="number"
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value)}
              />
            </div>
            <label className="inline-flex items-center gap-2 pt-6 text-[13px]">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              启用
            </label>
          </div>
        </div>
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

export const Route = createFileRoute('/nl/categories')({
  component: CategoriesPage,
})
