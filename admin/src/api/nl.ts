/**
 * 内容业务域 API（/zb/api/v2）。
 *
 * 与管理台原有 `api/cms` 的区别：
 * - 旧接口是「一表一端点」，页面里到处硬编码字段名（zzab02 之类）；
 * - v2 是「kind + 字段元数据」，字段的落库位置、标签、控件、必填、下拉来源
 *   全部由服务端 `field_def` 下发，前端不再认识任何业务字段名。
 *
 * 因此页面只依赖本文件的类型，新增业务域不需要改前端代码。
 */
import { api } from './client'

const BASE = '/zb/api/v2'

export type FieldStore = 'column' | 'ext' | 'category' | 'attachment' | 'relation' | 'derived'

export interface FieldOption {
  value: string
  label: string
}

export interface FieldDef {
  kind: string
  key: string
  label: string
  desc: string
  store: FieldStore
  type: string
  widget: string
  group: string
  required: boolean
  /** 下拉来源：`category:xxx`（业务分类）或 `dict:xxx`（数据字典）；空则候选来自 options */
  optionsRef: string | null
  options: FieldOption[]
  /** 落到 articles 的物理列名（store=column 时才有） */
  column: string | null
  /** MySQL 原列名，迁移对账用 */
  legacyColumn: string | null
  placeholder: string
  sortOrder: number
  enabled: boolean
  /** 新建表单的初始值（元数据里 nullable） */
  default?: unknown
}

export interface KindSchema {
  kind: string
  label: string
  hint: string
  fieldCount: number
  fields: FieldDef[]
}

export interface FullSchema {
  version: number
  commonKind: string
  kinds: KindSchema[]
}

export interface Category {
  id: string
  scope: string
  code: string
  name: string
  parentId: string
  icon: string
  cover: string
  sortOrder: number
  enabled: boolean
  legacyCatalog: string
  /** 被多少条内容引用（仅 /manage/categories 返回） */
  refs?: number
}

export interface Attachment {
  id: string
  ownerId: string
  legacyTable: string
  kind: string
  url: string
  name: string
  sortOrder: number
}

/** 内容实体：列字段用语义名，专属字段平铺在同一层（读取时已展开 ext）。 */
export interface Article {
  _articleId: string
  kind: string
  title: string
  summary?: string
  content?: string
  status?: string
  cover?: string
  gallery?: string[]
  price?: number | null
  address?: string
  lat?: number | null
  lng?: number | null
  contact?: string
  channel?: string
  legacyId?: string
  sortOrder?: number
  featured?: string
  createdAt?: string
  updatedAt?: string
  categories?: Array<{ id: string; scope: string; code: string; name: string; isPrimary: boolean }>
  relations?: { venues?: Article[]; specs?: unknown[] }
  ext?: Record<string, unknown>
  [key: string]: unknown
}

export interface Overview {
  articles: number
  byKind: Record<string, number>
  categories: number
  attachments: number
  dictionary: number
  fieldDefs: number
  health: {
    uncategorized: number
    uncategorizedItems: Array<{ id: string; kind: string; title: string }>
    orphanAttachments: number
  }
}

export interface DictCatalog {
  catalog_code: string
  catalog_name: string
  count?: number
  /** 分组：法义 / 内容 / 法会福田 / 互动 */
  grp?: string
  /** 这目录是干什么用的（dict_catalog.descr） */
  descr?: string
  sort_order?: number
  /** 被多少个字段以 optionsRef='dict:xxx' 引用 */
  usage?: number
  fields?: Array<{ kind: string; field: string }>
  [key: string]: unknown
}

export interface DictItem {
  catalog_code: string
  code: string
  name: string
  state?: number
  /** hold1：条目说明 */
  descr?: string
  /** hold2：排序号 */
  sort?: string
  [key: string]: unknown
}

// ── 字段元数据 ────────────────────────────────────────────

export const fetchSchema = () => api<FullSchema>(`${BASE}/schema`)

export const fetchKindSchema = (kind: string) =>
  api<KindSchema & { fields: FieldDef[] }>(`${BASE}/schema/${kind}`)

export const patchField = (kind: string, key: string, patch: Record<string, unknown>) =>
  api(`${BASE}/fields/${kind}/${key}`, { method: 'PUT', body: JSON.stringify(patch) })

// ── 内容 ──────────────────────────────────────────────────

export interface ListParams {
  kinds?: string
  category?: string
  kw?: string
  status?: string
  all?: string
  limit?: number
  channel?: string
  [key: string]: string | number | undefined
}

function qs(params?: Record<string, string | number | undefined>): string {
  if (!params) return ''
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue
    sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

export const listArticles = (kind: string, params?: ListParams) =>
  api<Article[]>(`${BASE}/${kind}${qs(params as Record<string, string | number | undefined>)}`)

export const getArticle = (kind: string, id: string) => api<Article>(`${BASE}/${kind}/${id}`)

export const saveArticle = (kind: string, id: string, data: Record<string, unknown>) =>
  api<{ id: string; kind: string; droppedFields: string[]; extFields: string[] }>(
    `${BASE}/${kind}/${id}`,
    { method: 'POST', body: JSON.stringify(data) },
  )

export const deleteArticle = (kind: string, id: string) =>
  api<{ deleted: number }>(`${BASE}/${kind}/${id}`, { method: 'DELETE' })

/**
 * 局部更新：只改传入的字段，其余保持原值。
 *
 * 与 `saveArticle` 的区别很关键：POST 是整对象覆盖，只传 status 会把正文、封面、
 * 分类等全部清空。列表页的「发布 / 撤回」这类单字段操作必须走 PATCH。
 */
export const patchArticle = (kind: string, id: string, changes: Record<string, unknown>) =>
  api<{ id: string; kind: string; patched: boolean }>(`${BASE}/${kind}/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(changes),
  })

// ── 分类 ──────────────────────────────────────────────────

export const listCategories = (scope: string, all = false) =>
  api<Category[]>(`${BASE}/categories/${scope}${all ? '?all=1' : ''}`)

export const listAllCategories = () => api<Category[]>(`${BASE}/manage/categories`)

export const createCategory = (body: Record<string, unknown>) =>
  api<{ id: string }>(`${BASE}/manage/categories`, { method: 'POST', body: JSON.stringify(body) })

export const updateCategory = (id: string, body: Record<string, unknown>) =>
  api<{ updated: number }>(`${BASE}/manage/categories/${id}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })

export const deleteCategory = (id: string) =>
  api<{ deleted: number }>(`${BASE}/manage/categories/${id}`, { method: 'DELETE' })

// ── 附件 ──────────────────────────────────────────────────

export const listAttachments = (owner: string, table?: string) =>
  api<Attachment[]>(`${BASE}/attachments/${owner}${table ? `?table=${encodeURIComponent(table)}` : ''}`)

export const createAttachment = (body: Record<string, unknown>) =>
  api<{ id: string }>(`${BASE}/manage/attachments`, { method: 'POST', body: JSON.stringify(body) })

export const deleteAttachment = (id: string) =>
  api<{ deleted: number }>(`${BASE}/manage/attachments/${id}`, { method: 'DELETE' })

export const putRelations = (from: string, relation: string, toIds: string[]) =>
  api<{ count: number }>(`${BASE}/manage/relations/${from}`, {
    method: 'PUT',
    body: JSON.stringify({ relation, toIds }),
  })

// ── 概览与字典 ────────────────────────────────────────────

export const fetchOverview = () => api<Overview>(`${BASE}/manage/overview`)

export const fetchDictCatalogs = () => api<DictCatalog[]>(`${BASE}/dict`)

export const fetchDictItems = (code: string, all = true) =>
  api<DictItem[]>(`${BASE}/dict/${code}${all ? '?all=1' : ''}`)

// ── 描述注册中心（JSON 描述管理）────────────────────────────────────────
// 一个业务域可以有多个不可变版本；current 指针决定新建内容用哪一版。

export interface SchemaListItem {
  kind: string
  label: string
  currentVersion: number
  currentVersionId: string
  draftVersionId: string
  hasDraft: boolean
  contentCount: number
  pendingUpgrade: number
}

export interface SchemaVersionItem {
  id: string
  version: number
  status: 'draft' | 'published' | 'archived'
  isBreaking: boolean
  minClientVersion: string
  changelog: string
  createdBy: string
  publishedBy: string
  publishedAt: string
  createdAt: string
  updatedAt: string
}

export interface SchemaVersionDetail extends SchemaVersionItem {
  kind: string
  formSchema: Record<string, unknown>
  viewSchema: Record<string, unknown>
  uiSchema: Record<string, unknown>
  listColumns: unknown[]
  defaultExt: Record<string, unknown>
}

export const listSchemas = () =>
  api<{ items: SchemaListItem[]; total: number }>(`${BASE}/schemas`)

export const listSchemaVersions = (kind: string) =>
  api<{ kind: string; items: SchemaVersionItem[] }>(`${BASE}/schemas/${kind}/versions`)

export const getSchemaVersion = (id: string) =>
  api<SchemaVersionDetail>(`${BASE}/schemas/version/${id}`)

export const createSchemaDraft = (kind: string) =>
  api<{ id: string; version: number; created: boolean }>(`${BASE}/schemas/${kind}/draft`, {
    method: 'POST',
    body: '{}',
  })

export const saveSchemaDraft = (
  kind: string,
  body: {
    formSchema?: unknown
    viewSchema?: unknown
    uiSchema?: unknown
    listColumns?: unknown
    defaultExt?: unknown
    changelog?: string
    isBreaking?: boolean
  },
) =>
  api<{ saved: boolean; id: string }>(`${BASE}/schemas/${kind}/draft`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })

export const publishSchema = (kind: string) =>
  api<{ published: boolean; version: number; id: string; minClientVersion: string }>(
    `${BASE}/schemas/${kind}/publish`,
    { method: 'POST', body: '{}' },
  )

export const listUiComponents = () =>
  api<{ items: Array<Record<string, unknown>>; total: number }>(`${BASE}/ui-components`)

/** 回滚：把历史版本克隆成新版本发布（历史保持只读）。 */
export const rollbackSchema = (kind: string, toVersionId: string) =>
  api<{ rolledBack: boolean; fromVersion: number; version: number; id: string }>(
    `${BASE}/schemas/${kind}/rollback`,
    { method: 'POST', body: JSON.stringify({ toVersionId }) },
  )

/** 发布流水线：素材抽取出来的字段候选。 */
export interface PipelineCandidate {
  key: string
  label: string
  value: unknown
  confidence: number
  evidence: string
  store: string
  widget: string
  group: string
  required: boolean
}

export interface PipelineExtract {
  kind: string
  label: string
  source: string
  candidates: PipelineCandidate[]
  leftover: string[]
  stats: { lines: number; chars: number; matched: number; total: number }
}

/** 非结构化素材 → 字段候选。只做搬运，人确认后才写库。 */
export const extractPipeline = (kind: string, text: string, source: 'text' | 'html') =>
  api<PipelineExtract>(`${BASE}/pipeline/extract`, {
    method: 'POST',
    body: JSON.stringify({ kind, text, source }),
  })
