import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'

import { fetchDictCatalogs, fetchDictItems, type DictItem } from '../../api/nl'
import { CmsDataTable, type CmsColumn } from '../../components/cms/CmsDataTable'
import { CmsPageHeader } from '../../components/cms/CmsPageHeader'
import { CmsToolbar } from '../../components/cms/CmsToolbar'

/**
 * 数据字典（只读）。
 *
 * 2026-12-08 重构：这里不再是「旧场馆 CMS 的 20 套码表」，而是**本寺栏目枚举的唯一真源**。
 * 字段通过 `optionsRef = 'dict:xxx'` 指向某个目录，改这里的条目名，录入表单的选项、
 * 前台详情的取值展示会同步变化；反过来，引用数（`被引用`）为 0 的目录就是死码表。
 *
 * 与「分类」的分工：分类是业务二级栏目（殿堂/法会/经论…，可增删改、被内容挂）；
 * 字典是枚举取值（证据等级/福田类型/行门方式…），不参与内容筛选。
 */
function DictPage() {
  const [code, setCode] = useState('')
  const [kw, setKw] = useState('')

  const catalogs = useQuery({ queryKey: ['nl-dict'], queryFn: fetchDictCatalogs })
  const list = catalogs.data ?? []
  const active = code || list[0]?.catalog_code || ''

  const activeCat = useMemo(
    () => list.find((c) => c.catalog_code === active),
    [list, active],
  )

  useEffect(() => {
    if (!code && list[0]) setCode(list[0].catalog_code)
  }, [list, code])

  const items = useQuery({
    queryKey: ['nl-dict-items', active],
    queryFn: () => fetchDictItems(active),
    enabled: !!active,
  })

  // 按 grp 分组，组序取目录自身顺序（后端已按 sort_order 排好）
  const groups = useMemo(() => {
    const out: Array<{ grp: string; items: typeof list }> = []
    for (const c of list) {
      const g = String(c.grp || '其他')
      const hit = out.find((x) => x.grp === g)
      if (hit) hit.items.push(c)
      else out.push({ grp: g, items: [c] })
    }
    return out
  }, [list])

  const totals = useMemo(() => {
    const n = list.length
    const rows = list.reduce((s, c) => s + (c.count ?? 0), 0)
    const used = list.filter((c) => (c.usage ?? 0) > 0).length
    return { n, rows, used }
  }, [list])

  const rows = (items.data ?? []).filter((r) => {
    const q = kw.trim().toLowerCase()
    if (!q) return true
    return (
      String(r.code).toLowerCase().includes(q) ||
      String(r.name).toLowerCase().includes(q) ||
      String(r.descr ?? '').toLowerCase().includes(q)
    )
  })

  const columns: CmsColumn<DictItem>[] = [
    {
      id: 'code',
      header: '编码',
      isRowHeader: true,
      render: (r) => <span className="font-mono text-[12.5px]">{r.code}</span>,
    },
    { id: 'name', header: '名称', render: (r) => <span className="text-[13px]">{r.name}</span> },
    {
      id: 'descr',
      header: '说明',
      render: (r) =>
        r.descr ? (
          <span className="text-[12px] text-os-text-secondary">{r.descr}</span>
        ) : (
          <span className="text-[12px] text-gray-300">—</span>
        ),
    },
    {
      id: 'state',
      header: '状态',
      render: (r) => (
        <span
          className={r.state === 0 ? 'text-gray-400 text-[12px]' : 'text-emerald-600 text-[12px]'}
        >
          {r.state === 0 ? '停用' : '启用'}
        </span>
      ),
    },
  ]

  return (
    <div className="p-1 md:p-2">
      <CmsPageHeader
        title="数据字典"
        desc="栏目枚举的唯一真源：字段以 optionsRef=dict:xxx 指向这里，改一处全站生效"
      />

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mb-3 text-[11.5px] text-os-text-secondary">
        <span>
          目录 <b className="text-os-text-primary">{totals.n}</b> 套
        </span>
        <span>
          条目 <b className="text-os-text-primary">{totals.rows}</b> 条
        </span>
        <span>
          被字段引用 <b className="text-os-text-primary">{totals.used}</b> / {totals.n} 套
        </span>
        <span className="text-gray-400">业务二级栏目请到「分类」页维护</span>
      </div>

      <div className="flex gap-4 items-start dict-page-stack">
        {/* 左：目录树（按分组） */}
        <nav className="dict-rail">
          {groups.map((g) => (
            <div key={g.grp} className="dict-rail-group">
              <div className="dict-rail-head">{g.grp}</div>
              {g.items.map((c) => {
                const on = c.catalog_code === active
                return (
                  <button
                    key={c.catalog_code}
                    type="button"
                    onClick={() => setCode(c.catalog_code)}
                    className={`dict-rail-btn${on ? ' is-on' : ''}`}
                    title={`${c.catalog_code}${c.descr ? ' · ' + c.descr : ''}`}
                  >
                    <span className="dict-rail-name">{c.catalog_name || c.catalog_code}</span>
                    <span className="dict-rail-n">
                      {c.count ?? 0}
                      {(c.usage ?? 0) === 0 && <i className="dict-rail-dead" title="无字段引用" />}
                    </span>
                  </button>
                )
              })}
            </div>
          ))}
        </nav>

        {/* 右：目录说明 + 条目 */}
        <div className="flex-1 min-w-0">
          {activeCat && (
            <div className="dict-meta">
              <div className="dict-meta-title">
                {activeCat.catalog_name || activeCat.catalog_code}
                <code className="dict-meta-code">{activeCat.catalog_code}</code>
              </div>
              {activeCat.descr && <p className="dict-meta-desc">{activeCat.descr}</p>}
              <div className="dict-meta-refs">
                <span className="dict-meta-label">被引用</span>
                {(activeCat.fields ?? []).length === 0 ? (
                  <span className="dict-dead-tip">无字段引用 —— 可考虑清理</span>
                ) : (
                  (activeCat.fields ?? []).map((f) => (
                    <span key={`${f.kind}.${f.field}`} className="dict-ref">
                      {f.kind}
                      <i>.</i>
                      {f.field}
                    </span>
                  ))
                )}
              </div>
            </div>
          )}

          <CmsToolbar
            searchPlaceholder="搜索编码、名称或说明…"
            searchValue={kw}
            onSearchChange={setKw}
          >
            <span className="text-[11.5px] text-gray-400">
              {active} · {rows.length} 条
            </span>
          </CmsToolbar>

          <CmsDataTable
            columns={columns}
            rows={rows}
            rowKey={(r) => `${r.catalog_code}_${r.code}`}
            isLoading={items.isLoading}
            onRetry={() => void items.refetch()}
            emptyTitle="这个目录没有条目"
            emptyHint="字典是只读的：条目由迁移 0037 播种，调整请改数据脚本后重放"
          />
        </div>
      </div>
    </div>
  )
}

export const Route = createFileRoute('/nl/dict')({
  component: DictPage,
})
