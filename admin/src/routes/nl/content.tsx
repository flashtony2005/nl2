import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@heroui/react'

import { uploadFile, type UploadedFile } from '../../api/cms'
import {
  createAttachment,
  deleteArticle,
  deleteAttachment,
  fetchKindSchema,
  fetchDictItems,
  fetchOverview,
  fetchSchema,
  getArticle,
  listArticles,
  listAttachments,
  listCategories,
  patchArticle,
  saveArticle,
  type Article,
  type Attachment,
  type Category,
  type FieldDef,
} from '../../api/nl'
import { CmsDataTable, type CmsColumn } from '../../components/cms/CmsDataTable'
import { CmsToolbar } from '../../components/cms/CmsToolbar'
import { CmsPageHeader } from '../../components/cms/CmsPageHeader'
import {
  fieldSpan,
  resolveLayout,
  type ResolvedSection,
} from './editorLayout'

/**
 * 内容管理：11 个业务域共用一个页面。
 *
 * 页面里**没有任何业务字段名** —— 表单控件、标签、必填、下拉候选全部来自
 * `/schema/{kind}`（服务端 field_def）。新增业务域只需在元数据里加行，
 * 前端零改动；这也是「JSON 要有元数据表」这条要求的落地形态。
 */
function ContentPage() {
  const qc = useQueryClient()
  const [kind, setKind] = useState('')
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState<Article | null>(null)
  const [open, setOpen] = useState(false)
  // 行内「预览」：直接用官网详情页渲染，草稿也能看（公开详情接口不按状态过滤）
  const [preview, setPreview] = useState<{ id: string; title: string; status?: string } | null>(null)
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'warn' } | null>(null)

  // 保存结果要留在页面上让人看见：旧实现把提示塞进弹窗的 notice，
  // 而弹窗保存后立刻卸载，提示一帧都活不到。
  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(() => setToast(null), 4600)
    return () => window.clearTimeout(t)
  }, [toast])

  const schema = useQuery({ queryKey: ['nl-schema'], queryFn: fetchSchema })
  // 每个 tab 上显示真实内容条数（不是字段数）—— 一次概览请求就够，不必按 kind 逐个查。
  const ov = useQuery({ queryKey: ['nl-overview'], queryFn: fetchOverview })
  const kinds = schema.data?.kinds ?? []
  const activeKind = kind || kinds[0]?.kind || ''
  const activeDef = kinds.find((k) => k.kind === activeKind)

  const kindSchema = useQuery({
    queryKey: ['nl-kind-schema', activeKind],
    queryFn: () => fetchKindSchema(activeKind),
    enabled: !!activeKind,
  })

  const list = useQuery({
    queryKey: ['nl-content', activeKind, search],
    queryFn: () => listArticles(activeKind, { limit: 300, all: '1', kw: search || undefined }),
    enabled: !!activeKind,
  })

  // 表单里的下拉候选：每个 optionsRef 拉一次，缓存复用。
  const catScopes = useMemo(() => {
    const set = new Set<string>()
    for (const f of kindSchema.data?.fields ?? []) {
      const ref = f.optionsRef
      if (ref?.startsWith('category:')) set.add(ref.slice('category:'.length))
    }
    return [...set]
  }, [kindSchema.data])

  const cats = useQuery({
    queryKey: ['nl-cats-form', catScopes.join(',')],
    queryFn: async () => {
      const out: Record<string, Category[]> = {}
      for (const s of catScopes) out[s] = await listCategories(s, true)
      return out
    },
    enabled: catScopes.length > 0,
  })

  useEffect(() => {
    setSearch('')
  }, [activeKind])

  const rows = list.data ?? []

  const primaryName = (r: Article) =>
    r.categories?.find((c) => c.isPrimary)?.name ??
    (r.categoryName ? String(r.categoryName) : '—')

  const columns: CmsColumn<Article>[] = [
    {
      id: 'title',
      header: '标题',
      isRowHeader: true,
      render: (r) => (
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-os-text-primary truncate max-w-[22rem]">
            {r.title || <span className="text-gray-400">（无标题）</span>}
          </div>
          <div className="text-[11.5px] text-gray-400 truncate max-w-[22rem]">
            {r.summary || r._articleId}
          </div>
        </div>
      ),
    },
    { id: 'category', header: '分类', render: (r) => primaryName(r) },
    {
      id: 'key',
      header: '关键字段',
      render: (r) => <KeyField row={r} fields={kindSchema.data?.fields ?? []} />,
    },
    {
      id: 'status',
      header: '状态',
      render: (r) => (
        <span
          className={
            r.status === 'published'
              ? 'text-[12px] text-emerald-600'
              : 'text-[12px] text-amber-600'
          }
        >
          {r.status === 'published' ? '已发布' : '草稿'}
        </span>
      ),
    },
    { id: 'sort', header: '排序', render: (r) => String(r.sortOrder ?? 0) },
  ]

  const openNew = () => {
    setEditing(null)
    setOpen(true)
  }

  const openEdit = async (row: Article) => {
    // 列表项不含 ext 展开后的全部细节也没关系，这里统一按 id 取完整详情。
    const full = await getArticle(activeKind, row.legacyId || row._articleId.replace(`${activeKind}_`, ''))
    setEditing(full)
    setOpen(true)
  }

  const remove = async (row: Article) => {
    if (!window.confirm(`确定删除「${row.title}」吗？`)) return
    await deleteArticle(activeKind, row.legacyId || row._articleId.replace(`${activeKind}_`, ''))
    await qc.invalidateQueries({ queryKey: ['nl-content', activeKind] })
    await qc.invalidateQueries({ queryKey: ['nl-overview'] })
    setToast({ text: `已删除「${row.title || '未命名内容'}」`, tone: 'ok' })
  }

  /**
   * 列表页一键改状态。
   *
   * 必须走 PATCH 而不是 saveArticle（POST）：后者是整对象覆盖，只传 status 会把
   * 正文、封面、分类全部清空。PATCH 只改传入字段，其余原样保留。
   */
  const [togglingId, setTogglingId] = useState('')
  const togglePublish = async (row: Article) => {
    const next = row.status === 'published' ? 'draft' : 'published'
    const id = row.legacyId || row._articleId.replace(`${activeKind}_`, '')
    setTogglingId(row._articleId)
    try {
      await patchArticle(activeKind, id, { status: next })
      await qc.invalidateQueries({ queryKey: ['nl-content', activeKind] })
      await qc.invalidateQueries({ queryKey: ['nl-overview'] })
      setToast({
        text: next === 'published'
          ? `已发布「${row.title || '未命名内容'}」`
          : `已撤回为草稿「${row.title || '未命名内容'}」`,
        tone: 'ok',
      })
    } catch (e) {
      setToast({ text: e instanceof Error ? e.message : String(e), tone: 'warn' })
    } finally {
      setTogglingId('')
    }
  }

  if (schema.isLoading) return <div className="p-4 text-sm text-gray-500">加载字段定义…</div>
  if (!activeDef) {
    return (
      <div className="p-4 text-[13px] text-amber-700 bg-amber-50 border border-amber-100 rounded-lg">
        没有可用的业务域 —— 请确认 field_def 已播种（POST /zb/api/v2/fields/seed）。
      </div>
    )
  }

  return (
    <div className="p-1 md:p-2">
      <CmsPageHeader title="内容管理" desc="11 个业务域共用一张内容表，字段由元数据定义" />

      <div className="flex flex-wrap items-center gap-1.5 mb-3">
        {kinds.map((t) => {
          const on = t.kind === activeKind
          return (
            <button
              key={t.kind}
              type="button"
              onClick={() => setKind(t.kind)}
              className={`at-tab${on ? ' is-on' : ''}`}
              title={t.hint}
            >
              {t.label || t.kind}
              <span className="at-tab-n">{ov.data?.byKind[t.kind] ?? 0}</span>
            </button>
          )
        })}
        <span className="text-[11.5px] text-gray-400 ml-1">{activeDef.hint}</span>
      </div>

      <CmsToolbar
        searchPlaceholder={`搜索${activeDef.label}…`}
        searchValue={search}
        onSearchChange={setSearch}
      >
        <Button variant="primary" size="sm" className="at-btn-primary" onPress={openNew}>
          + 新建{activeDef.label}
        </Button>
      </CmsToolbar>

      <CmsDataTable
        columns={columns}
        rows={rows}
        rowKey={(r) => r._articleId}
        isLoading={list.isLoading}
        onRetry={() => void list.refetch()}
        emptyTitle={`还没有${activeDef.label}`}
        emptyHint="点右上角新建，或从 MySQL 重新导入"
        actions={(row) => (
          <div className="flex gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              data-testid="btnTogglePublish"
              className={row.status === 'published' ? 'text-gray-500' : 'text-emerald-600'}
              isDisabled={togglingId === row._articleId}
              onPress={() => void togglePublish(row)}
            >
              {row.status === 'published' ? '撤回' : '发布'}
            </Button>
            <Button variant="ghost" size="sm" onPress={() => void openEdit(row)}>
              编辑
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onPress={() =>
                setPreview({
                  id: row._articleId,
                  title: row.title || '未命名内容',
                  status: row.status,
                })
              }
            >
              预览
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
        <EditorDialog
          kind={activeKind}
          label={activeDef.label}
          fields={kindSchema.data?.fields ?? []}
          cats={cats.data ?? {}}
          initial={editing}
          onClose={() => {
            setOpen(false)
            setEditing(null)
          }}
          onSaved={async (dropped) => {
            setToast({
              text: dropped.length
                ? `已保存；以下字段未在元数据声明，已丢弃：${dropped.join(', ')}`
                : '已保存，内容列表已刷新',
              tone: dropped.length ? 'warn' : 'ok',
            })
            await qc.invalidateQueries({ queryKey: ['nl-content', activeKind] })
            await qc.invalidateQueries({ queryKey: ['nl-overview'] })
            setOpen(false)
            setEditing(null)
          }}
        />
      )}

      {/* 行内预览：前台真实渲染（iframe），不跳走、不打断编辑流程 */}
      {preview &&
        createPortal(
          <PreviewDialog
            kind={activeKind}
            id={preview.id}
            title={preview.title}
            status={preview.status}
            onClose={() => setPreview(null)}
          />,
          document.body,
        )}

      {/* 页面级提示：MainLayout 带 transform，fixed 元素必须挂到 body 才不会被裁切 */}
      {toast &&
        createPortal(
          <div className={`ce-toast is-${toast.tone}`} role="status">
            <span className="ce-toast-mark" aria-hidden="true" />
            <span className="ce-toast-text">{toast.text}</span>
            <button type="button" aria-label="关闭提示" onClick={() => setToast(null)}>
              ✕
            </button>
          </div>,
          document.body,
        )}
    </div>
  )
}

/** 列表里的「关键字段」：按元数据顺序找第一个有值的列字段。 */
function KeyField({ row, fields }: { row: Article; fields: FieldDef[] }) {
  const candidates = fields.filter(
    (f) => f.store === 'column' && ['price', 'address', 'contact', 'startAt', 'lat'].includes(f.key),
  )
  for (const f of candidates) {
    if (f.key === 'lat') {
      if (row.lat != null && row.lng != null) return <span>{row.lat}, {row.lng}</span>
      continue
    }
    const v = f.key === 'startAt' ? row.startAt : (row[f.key] as unknown)
    if (v !== undefined && v !== null && v !== '') {
      return <span title={f.label}>{String(v)}</span>
    }
  }
  return <span className="text-gray-300">—</span>
}

// ─────────────────────────── 编辑弹窗 ───────────────────────────

interface EditorProps {
  kind: string
  label: string
  fields: FieldDef[]
  cats: Record<string, Category[]>
  initial: Article | null
  onClose: () => void
  onSaved: (dropped: string[]) => void | Promise<void>
}

function isBlank(v: unknown): boolean {
  if (v === undefined || v === null) return true
  if (typeof v === 'string') return v.trim() === ''
  if (Array.isArray(v)) return v.length === 0
  return false
}

/** 业务语义分组：由 editorLayout.ts 按 kind 解析，元数据新增字段自动进折叠区。 */
function FormSection({
  index,
  section,
  visible,
  query,
  form,
  cats,
  missing,
  set,
}: {
  index: number
  section: ResolvedSection
  visible: FieldDef[]
  query: string
  form: Record<string, unknown>
  cats: Record<string, Category[]>
  missing: string[]
  set: (key: string, v: unknown) => void
}) {
  if (!visible.length) return null
  return (
    <section className="ce-sec" id={`ce-sec-${section.id}`} data-sec={section.id}>
      <div className="ce-sec-head">
        <h3>{section.title}</h3>
        <span className="ce-sec-hint">{section.hint}</span>
        <span className="ce-sec-n">
          {String(index + 1).padStart(2, '0')} ·{' '}
          {query ? `${visible.length}/${section.fields.length} 项匹配` : `${visible.length} 项`}
        </span>
      </div>
      <div className="ce-grid">
        {visible.map((f) => (
          <FieldInput
            key={f.key}
            field={f}
            value={form[f.key]}
            cats={cats}
            onChange={(v) => set(f.key, v)}
            missing={missing.includes(f.key)}
          />
        ))}
      </div>
    </section>
  )
}

function EditorDialog({ kind, label, fields, cats, initial, onClose, onSaved }: EditorProps) {
  const [form, setForm] = useState<Record<string, unknown>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [missing, setMissing] = useState<string[]>([])
  const [activeSec, setActiveSec] = useState('')
  const [query, setQuery] = useState('')
  const [confirmClose, setConfirmClose] = useState(false)
  const [dirty, setDirty] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const extraRef = useRef<HTMLDetailsElement>(null)
  const baselineRef = useRef('')

  const layout = useMemo(() => resolveLayout(kind, fields), [kind, fields])
  const sectionIds = [
    ...layout.sections.map((s) => s.id),
    ...(layout.extraFields.length ? ['extra'] : []),
    ...(initial ? ['attach'] : []),
  ]
  const current = activeSec || sectionIds[0] || ''
  const required = layout.editable.filter((f) => f.required)
  const blankRequired = required.filter((f) => isBlank(form[f.key]))
  const filled = required.length - blankRequired.length

  /** 查找字段：按标签 / 字段键 / MySQL 原列名 / 说明匹配，只渲染命中项。 */
  const matches = (f: FieldDef) => {
    if (!query) return true
    const q = query.toLowerCase()
    return [f.label, f.key, f.legacyColumn ?? '', f.desc ?? '']
      .some((v) => String(v).toLowerCase().includes(q))
  }
  const visibleIn = (fs: FieldDef[]) => (query ? fs.filter(matches) : fs)
  const hitCount = visibleIn(layout.editable).length
  const todoIn = (fs: FieldDef[]) => fs.filter((f) => f.required && isBlank(form[f.key])).length

  useEffect(() => {
    let seed: Record<string, unknown>
    if (initial) {
      // coords 是展示用的合成控件：详情里只有 lat / lng，回填时还原，避免坐标框空白。
      seed = { ...initial, ...(initial.ext ?? {}) }
      if (initial.lat != null || initial.lng != null) {
        seed.coords = { lat: initial.lat ?? '', lng: initial.lng ?? '' }
      }
    } else {
      seed = { status: 'published', sortOrder: 0 }
      for (const f of fields) if (f.default != null) seed[f.key] = f.default
    }
    setForm(seed)
    baselineRef.current = JSON.stringify(seed)
    setDirty(false)
    setMissing([])
    setError('')
    setQuery('')
    setConfirmClose(false)
  }, [initial, fields])

  // 与初始快照对比：改过又改回去视为未改，不误报「有未保存的修改」。
  useEffect(() => {
    setDirty(!!baselineRef.current && JSON.stringify(form) !== baselineRef.current)
  }, [form])

  const set = (key: string, v: unknown) => {
    setForm((p) => ({ ...p, [key]: v }))
    if (missing.includes(key) && !isBlank(v)) setMissing((m) => m.filter((x) => x !== key))
  }

  const jump = (id: string) => {
    setActiveSec(id)
    const scroll = () => {
      const box = scrollRef.current
      // 只在弹窗内查，避免与其它页面的同名 id 撞车。
      const target = box?.querySelector<HTMLElement>(`[data-sec="${id}"]`)
      if (!box || !target) return
      const top = target.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop
      box.scrollTo({ top: Math.max(0, top - 6), behavior: 'smooth' })
    }
    // 查找状态下目标字段可能被过滤掉：先清空，等一帧让 DOM 恢复再滚。
    if (query) {
      setQuery('')
      window.setTimeout(scroll, 30)
    } else scroll()
  }

  const focusField = (f: FieldDef) => {
    const sec = layout.sections.find((s) => s.fields.some((x) => x.key === f.key))
    if (sec) jump(sec.id)
    else if (layout.extraFields.some((x) => x.key === f.key)) {
      if (extraRef.current) extraRef.current.open = true
      jump('extra')
    }
    window.setTimeout(() => {
      const el = document.querySelector<HTMLElement>(
        `[data-field="${f.key}"] .ce-input, [data-field="${f.key}"] input`,
      )
      el?.focus({ preventScroll: true })
    }, 90)
  }

  const onScroll = () => {
    const box = scrollRef.current
    if (!box) return
    const base = box.getBoundingClientRect().top
    let cur = sectionIds[0] || ''
    for (const id of sectionIds) {
      const el = box.querySelector<HTMLElement>(`[data-sec="${id}"]`)
      if (el && el.getBoundingClientRect().top - base <= 48) cur = id
    }
    setActiveSec(cur)
  }

  const requestClose = () => {
    if (busy) return
    if (dirty && !confirmClose) {
      setConfirmClose(true)
      return
    }
    onClose()
  }

  const submit = async () => {
    const absent = required.filter((f) => isBlank(form[f.key]))
    if (absent.length) {
      setMissing(absent.map((f) => f.key))
      setError(`还有 ${absent.length} 项必填未完成：${absent.map((f) => f.label).join('、')}`)
      focusField(absent[0])
      return
    }
    setBusy(true)
    setError('')
    try {
      const id = initial
        ? initial.legacyId || initial._articleId.replace(`${kind}_`, '')
        : `n${Date.now().toString(36)}`
      // `coords` 是元数据里的合成控件，落库要拆成 lat/lng 两列。
      const payload: Record<string, unknown> = { ...form }
      const c = payload.coords as { lat?: unknown; lng?: unknown } | undefined
      if (c && typeof c === 'object') {
        payload.lat = c.lat === '' || c.lat == null ? null : Number(c.lat)
        payload.lng = c.lng === '' || c.lng == null ? null : Number(c.lng)
        delete payload.coords
      }
      delete payload.ext
      delete payload.categories
      delete payload.relations
      delete payload._articleId
      // status 是列字段，其余列字段与 ext 字段服务端会各自归位。
      const res = await saveArticle(kind, id, payload)
      baselineRef.current = JSON.stringify(form)
      await onSaved(res?.droppedFields ?? [])
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  // 键盘：Esc 关闭（脏表单先走二次确认），Ctrl/Cmd+S 保存。
  // 不写依赖数组，保证每次都拿到最新的 form / busy / confirmClose 闭包。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        if (confirmClose) setConfirmClose(false)
        else requestClose()
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (!busy) void submit()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // 用 portal 挂到 body：MainLayout 里有 transform（framer-motion），
  // `position: fixed` 会相对那个容器定位，导致遮罩只盖住内容区、侧栏还能点。
  return createPortal(
    <div
      className="ce-mask"
      role="dialog"
      aria-modal="true"
      aria-label={initial ? `编辑${label}` : `新建${label}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose()
      }}
    >
      <div className="ce-dialog">
        <header className="ce-head">
          <div className="ce-head-main">
            <div className="ce-head-row">
              <h2>{initial ? `编辑${label}` : `新建${label}`}</h2>
              <span className="ce-kind">{kind}</span>
              {initial && <span className="ce-id">{initial._articleId}</span>}
            </div>
            <p className="ce-lead">{layout.lead}</p>
          </div>
          <button type="button" className="ce-close" aria-label="关闭" onClick={requestClose}>
            ✕
          </button>
        </header>

        <div className="ce-body">
          <nav className="ce-rail" aria-label="表单分组目录">
            <div className="ce-rail-label">表单目录</div>
            <div className="ce-find">
              <input
                className="ce-find-input"
                type="search"
                placeholder="找字段…"
                aria-label="查找字段"
                value={query}
                onChange={(e) => setQuery(e.target.value.trim())}
              />
              {query && (
                <button type="button" className="ce-find-clear" aria-label="清空查找" onClick={() => setQuery('')}>
                  ✕
                </button>
              )}
            </div>
            {layout.sections.map((s, i) => {
              const todo = todoIn(s.fields)
              return (
                <button
                  key={s.id}
                  type="button"
                  className={`ce-rail-btn${current === s.id ? ' is-on' : ''}${todo ? ' has-todo' : ''}`}
                  onClick={() => jump(s.id)}
                >
                  <span className="ce-rail-no">{String(i + 1).padStart(2, '0')}</span>
                  <span className="ce-rail-t">{s.title}</span>
                  {todo ? (
                    <span className="ce-rail-todo" title={`${todo} 项必填未完成`}>{todo}</span>
                  ) : (
                    <span className="ce-rail-n">{visibleIn(s.fields).length}</span>
                  )}
                </button>
              )
            })}
            {layout.extraFields.length > 0 && (
              <button
                type="button"
                className={`ce-rail-btn${current === 'extra' ? ' is-on' : ''}`}
                onClick={() => {
                  if (extraRef.current) extraRef.current.open = true
                  jump('extra')
                }}
              >
                <span className="ce-rail-no">＋</span>
                <span className="ce-rail-t">其他字段</span>
                <span className="ce-rail-n">
                  {query
                    ? `${visibleIn(layout.extraFields).length}/${layout.extraFields.length}`
                    : layout.extraFields.length}
                </span>
              </button>
            )}
            {initial && (
              <button
                type="button"
                className={`ce-rail-btn${current === 'attach' ? ' is-on' : ''}`}
                onClick={() => jump('attach')}
              >
                <span className="ce-rail-no">附</span>
                <span className="ce-rail-t">附件</span>
              </button>
            )}
            <div className={`ce-rail-foot${filled < required.length ? ' is-bad' : ''}`}>
              必填 <b>{filled}/{required.length}</b> 已完成<br />
              {query ? `匹配 ${hitCount} 个字段` : `${layout.sections.length} 个分组 · ${layout.editable.length} 个字段`}
              {blankRequired.length > 0 && (
                <button type="button" className="ce-next" onClick={() => focusField(blankRequired[0])}>
                  定位下一项待填 →
                </button>
              )}
            </div>
          </nav>

          <div className="ce-scroll" ref={scrollRef} onScroll={onScroll}>
            {layout.sections.map((s, i) => (
              <FormSection
                key={s.id}
                index={i}
                section={s}
                visible={visibleIn(s.fields)}
                query={query}
                form={form}
                cats={cats}
                missing={missing}
                set={set}
              />
            ))}

            {layout.extraFields.length > 0 && (!query || visibleIn(layout.extraFields).length > 0) && (
              <details className="ce-extra" id="ce-sec-extra" data-sec="extra" ref={extraRef}>
                <summary>
                  {layout.extraTitle} · {query ? `${visibleIn(layout.extraFields).length}/${layout.extraFields.length} 项匹配` : `${layout.extraFields.length} 项`}
                </summary>
                <p className="ce-extra-note">
                  这些是统一内容表带来的通用列，本业务域一般用不到。展开仍可编辑，保存时会一并写回，不会丢失已有数据。
                </p>
                <div className="ce-grid">
                  {visibleIn(layout.extraFields).map((f) => (
                    <FieldInput
                      key={f.key}
                      field={f}
                      value={form[f.key]}
                      cats={cats}
                      onChange={(v) => set(f.key, v)}
                      missing={missing.includes(f.key)}
                    />
                  ))}
                </div>
              </details>
            )}

            {query && hitCount === 0 && (
              <div className="ce-no-hit">没有匹配「{query}」的字段，试试字段名称或 MySQL 原列名。</div>
            )}

            {initial && (
              <section className="ce-sec" id="ce-sec-attach" data-sec="attach">
                <div className="ce-sec-head">
                  <h3>附件</h3>
                  <span className="ce-sec-hint">挂载到这条内容的图片 / 视频资源，与上方封面、图集分开管理。</span>
                  <span className="ce-sec-n">附件</span>
                </div>
                <Attachments ownerId={initial._articleId} />
              </section>
            )}
          </div>
        </div>

        <footer className="ce-foot">
          <div className={`ce-msg${confirmClose ? ' is-ask' : error ? ' is-err' : ''}`}>
            {confirmClose ? (
              <span className="ce-ask">
                <b>有未保存的修改</b>，确认放弃？
                <button type="button" className="ce-ask-no" onClick={() => setConfirmClose(false)}>
                  继续编辑
                </button>
                <button type="button" className="ce-ask-yes" onClick={onClose}>
                  放弃修改
                </button>
              </span>
            ) : (
              error ||
              `共 ${layout.editable.length} 个字段，带 * 为必填` +
                (layout.extraFields.length
                  ? `；${layout.extraFields.length} 个通用字段已收在「其他字段」`
                  : '') +
                `。${dirty ? ' 有未保存的修改。' : ''}`
            )}
          </div>
          <button type="button" className="ce-cancel" onClick={requestClose}>
            取消
          </button>
          <button type="button" className="ce-save" disabled={busy} onClick={() => void submit()}>
            {busy ? '保存中…' : '保存'}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  )
}

interface FieldInputProps {
  field: FieldDef
  value: unknown
  cats: Record<string, Category[]>
  onChange: (v: unknown) => void
  missing?: boolean
}

/**
 * CMS 里图片/视频地址多为相对路径（还带新旧两种历史前缀），统一补成同源可预览 URL。
 * 已经是 http(s) / data: 或明显是 JSON 结构的值不处理。
 */
function mediaUrl(v: unknown): string {
  const s = String(v ?? '').trim()
  if (!s || /[\s{}\[\]]/.test(s)) return ''
  if (/^(https?:)?\/\//i.test(s) || s.startsWith('data:')) return s
  // 后台 /api/upload 上传的资源走 /uploads/* 静态目录，不要再拼下载前缀
  if (/^\/uploads\//i.test(s)) return s
  const rel = s.replace(/^\/+/, '').replace(/^(?:api\/file\/download|file\/api\/download)\//i, '')
  return `/file/api/download/${rel}`
}

const INPUT = 'ce-input'

/**
 * 富文本预览和历史 Java 附件路径归一化。
 * 与官网 / H5 的 rich() 同规则，避免预览里全是破图或残留 markdown 标记。
 */
function normalizeRich(html: string): string {
  const toAbs = (p: string) =>
    new URL(`/file/api/download/${p.replace(/^\/+/, '')}`, window.location.origin).href
  let s = String(html ?? '')
  s = s.replace(
    /(?:https?:\/\/[^\s"'`<>]*?)?\/?(?:api\/file\/download|file\/api\/download)\/([^\s"'`<>]*)/gi,
    (_m, p: string) => toAbs(p),
  )
  s = s.replace(
    /(src|href)=(["'])(Upload\/Picture\/[^"']+)\2/gi,
    (_m, attr: string, q: string, p: string) => `${attr}=${q}${toAbs(p)}${q}`,
  )
  s = s.replace(/!\[([^\]]*)\]\(([^\s)]+)\)/g, (_m, alt: string, u: string) =>
    `<img src="${u}" alt="${alt}">`,
  )
  return s
}

/**
 * 媒体上传按钮：复用后台 /api/upload（需 content.media.upload 权限）。
 * 上传成功后把返回的 url 交给 onUploaded——单值字段直接替换，图集追加。
 * 保留文本框手填能力（历史相对路径 Upload/Picture/… 仍可编辑）。
 */
function MediaUpload({
  accept,
  multiple = false,
  label = '上传',
  onUploaded,
}: {
  accept: string
  multiple?: boolean
  label?: string
  onUploaded: (urls: string[]) => void
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const pick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = '' // 允许重复选同一文件
    if (!files.length) return
    setBusy(true)
    setErr('')
    try {
      const urls: string[] = []
      for (const f of files) {
        const up: UploadedFile = await uploadFile(f)
        urls.push(up.url)
      }
      onUploaded(urls)
    } catch {
      setErr('上传失败')
      window.setTimeout(() => setErr(''), 3000)
    } finally {
      setBusy(false)
    }
  }

  return (
    <span className="ce-upload">
      <input
        ref={fileRef}
        type="file"
        accept={accept}
        multiple={multiple}
        hidden
        onChange={pick}
      />
      <button
        type="button"
        className="ce-upload-btn"
        disabled={busy}
        title={`${label}（走后台上传接口）`}
        onClick={() => fileRef.current?.click()}
      >
        {busy ? '上传中…' : label}
      </button>
      {err && <span className="ce-upload-err">{err}</span>}
    </span>
  )
}

function FieldInput({ field, value, cats, onChange, missing = false }: FieldInputProps) {
  const [preview, setPreview] = useState(false)
  const [manual, setManual] = useState(false)

  // 枚举来源：category:xxx 走业务分类接口，dict:xxx 走数据字典。
  // 这里按字段就地取字典（同一目录在多个字段间共享 react-query 缓存），
  // 省去把字典逐层透传进 FieldRow 的管道。
  const refOf = field.optionsRef ?? ''
  const dictCode = refOf.startsWith('dict:') ? refOf.slice('dict:'.length) : ''
  const dictQ = useQuery({
    queryKey: ['nl-dict-form', dictCode],
    queryFn: () => fetchDictItems(dictCode, false),
    enabled: !!dictCode,
  })

  const span = fieldSpan(field)
  const wrapCls = `ce-field${span === 2 ? ' ce-span-2' : ''}${missing ? ' is-missing' : ''}`
  const label = (
    <div className="ce-label">
      <span>{field.label}</span>
      {field.required && <span className="ce-req" title="必填">*</span>}
      {field.legacyColumn && (
        <span className="ce-col" title="MySQL 原列名">{field.legacyColumn}</span>
      )}
    </div>
  )
  const hint = field.desc ? <div className="ce-hint">{field.desc}</div> : null

  const body = () => {
    switch (field.widget) {
      case 'select': {
        const ref = field.optionsRef ?? ''
        const scope = ref.startsWith('category:') ? ref.slice('category:'.length) : ''
        // 字典还在请求时不要退化成可随便输入的文本框：旧版会先闪一个 input，
        // 使用者容易把分类代码手打错。等不及可以点「手填」强制切换。
        const waiting =
          (scope && !(scope in cats)) || (dictCode && !dictQ.data && dictQ.isFetching)
        if (waiting && !manual) {
          return (
            <div className="ce-select-wait">
              <select className={INPUT} disabled aria-label={`${field.label}候选项加载中`}>
                <option>候选项加载中…</option>
              </select>
              <button type="button" className="ce-manual" onClick={() => setManual(true)}>
                手填
              </button>
            </div>
          )
        }
        const options: Array<{ value: string; label: string }> = manual
          ? []
          : scope
            ? (cats[scope] ?? []).map((c) => ({ value: c.code, label: c.name }))
            : dictCode
              ? (dictQ.data ?? []).map((d) => ({ value: d.code, label: d.name }))
              : field.options ?? []
        if (field.key === 'status' && !options.length && !manual) {
          options.push({ value: 'published', label: '已发布' }, { value: 'draft', label: '草稿' })
        }
        if (!options.length) {
          return (
            <input
              className={INPUT}
              value={String(value ?? '')}
              onChange={(e) => onChange(e.target.value)}
            />
          )
        }
        return (
          <select
            className={INPUT}
            value={String(value ?? '')}
            onChange={(e) => onChange(e.target.value)}
          >
            <option value="">（不设置）</option>
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        )
      }
      case 'number':
        return (
          <input
            type="number"
            className={INPUT}
            value={value === undefined || value === null ? '' : String(value)}
            onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
          />
        )
      case 'date':
        return (
          <input
            type="date"
            className={INPUT}
            value={String(value ?? '').slice(0, 10)}
            onChange={(e) => onChange(e.target.value)}
          />
        )
      case 'textarea':
        return (
          <textarea
            className={INPUT}
            value={String(value ?? '')}
            onChange={(e) => onChange(e.target.value)}
          />
        )
      case 'richtext': {
        const html = String(value ?? '')
        return (
          <>
            <div className="ce-rich-bar">
              <button
                type="button"
                className={`ce-rich-tab${!preview ? ' is-on' : ''}`}
                onClick={() => setPreview(false)}
              >
                HTML 编辑
              </button>
              <button
                type="button"
                className={`ce-rich-tab${preview ? ' is-on' : ''}`}
                onClick={() => setPreview(true)}
              >
                预览
              </button>
              <span className="ce-rich-meta">{html.length} 字符</span>
            </div>
            {preview ? (
              html.trim() ? (
                <iframe
                  className="ce-rich-frame"
                  title={`${field.label}预览`}
                  // sandbox 空值 = 禁脚本/表单/弹窗，只渲染静态排版与图片
                  sandbox=""
                  srcDoc={`<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:14px 16px;font:13px/1.75 system-ui,sans-serif;color:#2b332e;background:#fff}img{max-width:100%;height:auto}table{max-width:100%}p{margin:0 0 .85em}a{color:#2f6b4f}</style>${normalizeRich(html)}`}
                />
              ) : (
                <div className="ce-rich-empty">暂无正文，切回「HTML 编辑」开始填写</div>
              )
            ) : (
              <textarea
                className={`${INPUT} ce-rich`}
                spellCheck={false}
                placeholder="HTML 正文"
                value={html}
                onChange={(e) => onChange(e.target.value)}
              />
            )}
          </>
        )
      }
      case 'images': {
        const arr = Array.isArray(value)
          ? (value as unknown[]).map(String).filter(Boolean)
          : String(value ?? '').split('\n').map((s) => s.trim()).filter(Boolean)
        return (
          <>
            <textarea
              className={`${INPUT} ce-lines`}
              spellCheck={false}
              placeholder="每行一个图片地址"
              value={arr.join('\n')}
              onChange={(e) =>
                onChange(e.target.value.split('\n').map((s) => s.trim()).filter(Boolean))
              }
            />
            <div className="ce-upload-row">
              <MediaUpload
                accept="image/*"
                multiple
                label="上传图片"
                onUploaded={(urls) => onChange([...arr, ...urls])}
              />
              <span className="ce-hint">可多选，追加到图集末尾</span>
            </div>
            {arr.length > 0 && (
              <div className="ce-gallery">
                {arr.slice(0, 8).map((u, i) => (
                  <img
                    key={`${u}-${i}`}
                    src={mediaUrl(u)}
                    alt={`图集 ${i + 1}`}
                    onError={(e) => {
                      const el = e.currentTarget
                      el.removeAttribute('src')
                      el.alt = '不可用'
                      el.classList.add('is-empty')
                    }}
                  />
                ))}
                {arr.length > 8 && <span className="ce-hint">…共 {arr.length} 张</span>}
              </div>
            )}
          </>
        )
      }
      case 'image': {
        const url = mediaUrl(value)
        return (
          <div className="ce-media">
            <input
              className={INPUT}
              placeholder={field.placeholder || '图片地址，如 zzab/xxx.jpg'}
              value={String(value ?? '')}
              onChange={(e) => onChange(e.target.value)}
            />
            <MediaUpload
              accept="image/*"
              label="上传"
              onUploaded={(urls) => urls[0] && onChange(urls[0])}
            />
            {url ? (
              <img
                className="ce-preview"
                src={url}
                alt="封面预览"
                onError={(e) => {
                  const el = e.currentTarget
                  el.removeAttribute('src')
                  el.alt = '预览不可用'
                  el.classList.add('is-empty')
                }}
              />
            ) : (
              <div className="ce-preview is-empty">无预览</div>
            )}
          </div>
        )
      }
      case 'video': {
        const url = mediaUrl(value)
        return (
          <div className="ce-media">
            <input
              className={INPUT}
              placeholder={field.placeholder || '视频地址，如 zzab/xxx.mp4'}
              value={String(value ?? '')}
              onChange={(e) => onChange(e.target.value)}
            />
            <MediaUpload
              accept="video/*"
              label="上传"
              onUploaded={(urls) => urls[0] && onChange(urls[0])}
            />
            {url ? (
              <video className="ce-preview" src={url} preload="none" muted />
            ) : (
              <div className="ce-preview is-empty">无预览</div>
            )}
          </div>
        )
      }
      case 'coords': {
        // 元数据把 lat/lng 合成一个「坐标」控件；落库仍是两列。
        const obj = (value ?? {}) as { lat?: unknown; lng?: unknown }
        return (
          <div className="ce-coords">
            <input
              className={INPUT}
              placeholder="纬度 lat"
              value={String(obj.lat ?? '')}
              onChange={(e) => onChange({ ...obj, lat: e.target.value })}
            />
            <input
              className={INPUT}
              placeholder="经度 lng"
              value={String(obj.lng ?? '')}
              onChange={(e) => onChange({ ...obj, lng: e.target.value })}
            />
          </div>
        )
      }
      default:
        return (
          <input
            className={INPUT}
            placeholder={field.placeholder}
            value={String(value ?? '')}
            onChange={(e) => onChange(e.target.value)}
          />
        )
    }
  }

  if (field.widget === 'switch') {
    return (
      <div className={wrapCls} data-field={field.key}>
        <label className="ce-switch">
          <input
            type="checkbox"
            checked={value === true || value === 'true' || value === '1' || value === 1}
            onChange={(e) => onChange(e.target.checked)}
          />
          {field.label}
        </label>
        {hint}
      </div>
    )
  }

  return (
    <div className={wrapCls} data-field={field.key}>
      {label}
      {body()}
      {hint}
    </div>
  )
}

// ─────────────────────────── 附件区 ───────────────────────────

function Attachments({ ownerId }: { ownerId: string }) {
  const qc = useQueryClient()
  const [url, setUrl] = useState('')
  const list = useQuery({
    queryKey: ['nl-attachments', ownerId],
    queryFn: () => listAttachments(ownerId),
  })
  const rows: Attachment[] = list.data ?? []

  const add = async () => {
    if (!url.trim()) return
    await createAttachment({ ownerId, url: url.trim(), kind: guessKind(url), name: '' })
    setUrl('')
    await qc.invalidateQueries({ queryKey: ['nl-attachments', ownerId] })
  }

  return (
    <div>
      <div className="ce-attach-row">
        <input
          className={INPUT}
          placeholder="图片/视频地址，如 zzab/xxx.jpg"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <Button variant="secondary" size="sm" onPress={() => void add()}>
          添加
        </Button>
      </div>
      {rows.length === 0 ? (
        <div className="ce-hint" style={{ marginTop: 10 }}>暂无附件</div>
      ) : (
        <ul className="ce-attach-list">
          {rows.map((a) => (
            <li key={a.id}>
              <span className="ce-attach-kind">{a.legacyTable || a.kind}</span>
              <span className="ce-attach-url" title={a.url}>{a.url}</span>
              <button
                type="button"
                className="ce-attach-del"
                onClick={async () => {
                  await deleteAttachment(a.id)
                  await qc.invalidateQueries({ queryKey: ['nl-attachments', ownerId] })
                }}
              >
                删除
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ─────────────────────────── 预览弹窗 ───────────────────────────

/**
 * 行内预览：直接嵌官网详情页（`/site/article.html?kind=..&id=..`）。
 *
 * 为什么用 iframe 而不是在后台重画一遍：官网详情页是唯一的「真实出口」，
 * 重画一份必然与线上漂移（字段标签、分类 chip、正文样式都在 webdist 里）。
 * 草稿也能预览——公开详情接口按 id 取，不按 status 过滤；草稿只在后台列表
 * 之外不可见（前台各栏目接口仍是 published/上架筛选）。
 */
function PreviewDialog({
  kind,
  id,
  title,
  status,
  onClose,
}: {
  kind: string
  id: string
  title: string
  status?: string
  onClose: () => void
}) {
  // 官网已挂根路径（2026-12-08），详情页是 /article.html；/site 仍作别名可用。
  const url = `/article.html?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      className="ce-mask"
      role="dialog"
      aria-modal="true"
      aria-label={`预览 ${title}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="pv-dialog">
        <header className="pv-head">
          <div className="pv-head-main">
            <div className="pv-head-row">
              <h2>预览 · {title}</h2>
              <span className="ce-kind">{kind}</span>
              <span className={`pv-state${status === 'published' ? ' is-on' : ''}`}>
                {status === 'published' ? '已发布' : '草稿（仅后台可见）'}
              </span>
            </div>
            <p className="pv-sub">
              前台实际渲染 · <code>{url}</code>
            </p>
          </div>
          <div className="pv-acts">
            <a className="pv-open" href={url} target="_blank" rel="noreferrer">
              新窗口打开 ↗
            </a>
            <button type="button" className="ce-close" aria-label="关闭预览" onClick={onClose}>
              ✕
            </button>
          </div>
        </header>
        <div className="pv-body">
          <iframe className="pv-frame" title={`预览 ${title}`} src={url} loading="lazy" />
        </div>
      </div>
    </div>
  )
}

function guessKind(url: string): string {
  return /\.(mp4|mov|m4v)$/i.test(url) ? 'video' : 'image'
}

export const Route = createFileRoute('/nl/content')({
  component: ContentPage,
})
