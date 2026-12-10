import crypto from 'node:crypto'
import {
  COMMON_FIELDS,
  DOMAIN_FIELDS,
  SEED_ARTICLES,
  SEED_ATTACHMENTS,
  SEED_AUDIT,
  SEED_CATEGORIES,
  SEED_DICT_CATALOGS,
  SEED_DICT_ITEMS,
  SEED_KINDS,
  SEED_SITE_TEMPLATE,
  SEED_USERS,
  buildInitialSchemaVersions,
} from './seed.ts'
import { createInitialSignupState, type SignupState } from './signups.ts'
import { createInitialMeritState, type MeritState } from './merit.ts'
import type {
  ApiKeyRecord,
  ArticleRecord,
  AttachmentRecord,
  AuditRecord,
  CategoryRecord,
  DictCatalogRecord,
  DictItemRecord,
  FieldDef,
  FullSchema,
  KindMeta,
  KindSchema,
  OverviewSummary,
  PipelineCandidate,
  PipelineExtractResult,
  SchemaVersionRecord,
  SiteTemplateConfig,
  UserRecord,
} from './types.ts'

export interface UploadedBinary {
  id: string
  name: string
  mime: string
  data: Buffer
  sizeKb: number
}

export interface MemoryStore {
  schemaVersion: number
  kinds: KindMeta[]
  fields: FieldDef[]
  dictCatalogs: DictCatalogRecord[]
  dictItems: DictItemRecord[]
  categories: CategoryRecord[]
  articles: ArticleRecord[]
  attachments: AttachmentRecord[]
  schemaVersions: SchemaVersionRecord[]
  users: UserRecord[]
  apiKeys: ApiKeyRecord[]
  auditLogs: AuditRecord[]
  siteTemplate: SiteTemplateConfig
  uploads: Map<string, UploadedBinary>
  signups: SignupState
  merit: MeritState
}

export function createStore(): MemoryStore {
  return {
    schemaVersion: 1,
    kinds: structuredClone(SEED_KINDS),
    fields: [...structuredClone(COMMON_FIELDS), ...structuredClone(DOMAIN_FIELDS)],
    dictCatalogs: structuredClone(SEED_DICT_CATALOGS),
    dictItems: structuredClone(SEED_DICT_ITEMS),
    categories: structuredClone(SEED_CATEGORIES),
    articles: structuredClone(SEED_ARTICLES),
    attachments: structuredClone(SEED_ATTACHMENTS),
    schemaVersions: buildInitialSchemaVersions(),
    users: structuredClone(SEED_USERS),
    apiKeys: [],
    auditLogs: structuredClone(SEED_AUDIT),
    siteTemplate: structuredClone(SEED_SITE_TEMPLATE),
    uploads: new Map(),
    signups: createInitialSignupState(),
    merit: createInitialMeritState(),
  }
}

export function getFieldsForKind(store: MemoryStore, kind: string): FieldDef[] {
  const merged = new Map<string, FieldDef>()
  for (const f of store.fields) {
    if (f.kind === '*' && f.enabled) {
      merged.set(f.key, { ...f })
    }
  }
  for (const f of store.fields) {
    if (f.kind === kind && f.enabled) {
      merged.set(f.key, { ...f })
    }
  }
  return [...merged.values()].sort((a, b) => a.sortOrder - b.sortOrder)
}

export function buildKindSchema(store: MemoryStore, kindMeta: KindMeta): KindSchema {
  const fields = getFieldsForKind(store, kindMeta.kind)
  return {
    kind: kindMeta.kind,
    label: kindMeta.label,
    hint: kindMeta.hint,
    fieldCount: fields.length,
    fields,
  }
}

export function buildFullSchema(store: MemoryStore): FullSchema {
  const kinds = store.kinds
    .filter((k) => k.enabled)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((k) => buildKindSchema(store, k))
  return {
    version: store.schemaVersion,
    commonKind: '*',
    kinds,
  }
}

export function filterArticles(
  store: MemoryStore,
  kind: string,
  params: { kw?: string; status?: string; category?: string; all?: string; limit?: number },
): ArticleRecord[] {
  const kw = (params.kw ?? '').trim().toLowerCase()
  const includeDrafts = params.all === '1' || params.all === 'true'
  let list = store.articles.filter((a) => a.kind === kind)

  if (params.status) {
    list = list.filter((a) => a.status === params.status)
  } else if (!includeDrafts) {
    list = list.filter((a) => a.status === 'published')
  }

  if (params.category) {
    list = list.filter(
      (a) => a.categories.some((c) => c.id === params.category || c.code === params.category),
    )
  }

  if (kw) {
    list = list.filter(
      (a) =>
        a.title.toLowerCase().includes(kw) ||
        a.summary.toLowerCase().includes(kw) ||
        a.content.toLowerCase().includes(kw) ||
        a._articleId.toLowerCase().includes(kw),
    )
  }

  list.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
  const limit = params.limit && params.limit > 0 ? params.limit : 300
  return list.slice(0, limit)
}

export function findArticle(store: MemoryStore, kind: string, id: string): ArticleRecord | undefined {
  const fullId = id.startsWith(`${kind}_`) ? id : `${kind}_${id}`
  return store.articles.find(
    (a) => a.kind === kind && (a._articleId === id || a._articleId === fullId || a.legacyId === id),
  )
}

export function upsertArticle(
  store: MemoryStore,
  kind: string,
  id: string,
  payload: Record<string, unknown>,
): { article: ArticleRecord; droppedFields: string[]; extFields: string[] } {
  const now = new Date().toISOString()
  const cleanId = id.replace(/^\/+|\/+$/g, '') || `item_${Date.now().toString(36)}`
  const fullId = cleanId.startsWith(`${kind}_`) ? cleanId : `${kind}_${cleanId}`
  const legacyId = cleanId.startsWith(`${kind}_`) ? cleanId.slice(kind.length + 1) : cleanId

  const fields = getFieldsForKind(store, kind)
  const fieldByKey = new Map(fields.map((f) => [f.key, f]))
  const existingIdx = store.articles.findIndex(
    (a) => a.kind === kind && (a._articleId === fullId || a.legacyId === legacyId),
  )
  const existing = existingIdx >= 0 ? store.articles[existingIdx] : undefined

  const ext: Record<string, unknown> = {}
  const extFields: string[] = []
  const droppedFields: string[] = []

  const categories = [...(existing?.categories ?? [])]
  if (typeof payload.categoryId === 'string') {
    const cat = store.categories.find((c) => c.id === payload.categoryId || c.code === payload.categoryId)
    categories.length = 0
    if (cat) {
      categories.push({ id: cat.id, scope: cat.scope, code: cat.code, name: cat.name, isPrimary: true })
    }
  } else if (Array.isArray(payload.categoryIds)) {
    categories.length = 0
    payload.categoryIds.forEach((cid, idx) => {
      const cat = store.categories.find((c) => c.id === String(cid) || c.code === String(cid))
      if (cat) {
        categories.push({ id: cat.id, scope: cat.scope, code: cat.code, name: cat.name, isPrimary: idx === 0 })
      }
    })
  }

  for (const [k, v] of Object.entries(payload)) {
    if (
      [
        'title',
        'summary',
        'content',
        'status',
        'cover',
        'gallery',
        'price',
        'address',
        'lat',
        'lng',
        'contact',
        'channel',
        'sortOrder',
        'featured',
        'categoryId',
        'categoryIds',
        'categories',
        '_articleId',
        'kind',
        'legacyId',
        'ext',
      ].includes(k)
    ) {
      continue
    }
    const def = fieldByKey.get(k)
    if (def && def.store === 'ext') {
      ext[k] = v
      extFields.push(k)
    } else if (!def) {
      droppedFields.push(k)
    }
  }

  const next: ArticleRecord = {
    _articleId: fullId,
    kind,
    legacyId,
    title: String(payload.title ?? ''),
    summary: String(payload.summary ?? ''),
    content: String(payload.content ?? ''),
    status: String(payload.status ?? 'draft'),
    cover: String(payload.cover ?? ''),
    gallery: Array.isArray(payload.gallery) ? payload.gallery.map(String) : [],
    price: payload.price === null || payload.price === undefined || payload.price === '' ? null : Number(payload.price),
    address: String(payload.address ?? ''),
    lat: payload.lat === null || payload.lat === undefined || payload.lat === '' ? null : Number(payload.lat),
    lng: payload.lng === null || payload.lng === undefined || payload.lng === '' ? null : Number(payload.lng),
    contact: String(payload.contact ?? ''),
    channel: String(payload.channel ?? 'site'),
    sortOrder: Number(payload.sortOrder ?? 0) || 0,
    featured: String(payload.featured ?? '0'),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    categories,
    ext,
    ...ext,
  }

  if (existingIdx >= 0) {
    store.articles[existingIdx] = next
  } else {
    store.articles.unshift(next)
  }

  return { article: next, droppedFields, extFields }
}

export function patchArticleItem(
  store: MemoryStore,
  kind: string,
  id: string,
  changes: Record<string, unknown>,
): ArticleRecord | null {
  const item = findArticle(store, kind, id)
  if (!item) return null
  const fields = getFieldsForKind(store, kind)
  const extKeys = new Set(fields.filter((f) => f.store === 'ext').map((f) => f.key))

  for (const [k, v] of Object.entries(changes)) {
    if (k === '_articleId' || k === 'kind' || k === 'legacyId') continue
    if (k === 'sortOrder') {
      item.sortOrder = Number(v) || 0
    } else if (extKeys.has(k)) {
      item.ext[k] = v
      item[k] = v
    } else {
      item[k] = v
    }
  }
  item.updatedAt = new Date().toISOString()
  return item
}

export function computeOverview(store: MemoryStore): OverviewSummary {
  const nonAsset = store.articles.filter((a) => a.kind !== 'asset')
  const byKind: Record<string, number> = {}
  for (const k of store.kinds.filter((x) => x.enabled)) {
    byKind[k.kind] = 0
  }
  for (const a of nonAsset) {
    byKind[a.kind] = (byKind[a.kind] ?? 0) + 1
  }

  const kindsRequiringCategory = new Set(
    store.fields
      .filter((f) => f.store === 'category' && f.optionsRef?.startsWith('category:'))
      .map((f) => f.kind),
  )

  const uncategorizedItems = nonAsset
    .filter((a) => kindsRequiringCategory.has(a.kind) && a.categories.length === 0)
    .map((a) => ({ id: a._articleId, kind: a.kind, title: a.title || a._articleId }))

  const articleIds = new Set(store.articles.map((a) => a._articleId))
  const orphanAttachments = store.attachments.filter((att) => !articleIds.has(att.ownerId)).length

  return {
    articles: nonAsset.length,
    byKind,
    categories: store.categories.length,
    attachments: store.attachments.length,
    dictionary: store.dictItems.length,
    fieldDefs: store.fields.length,
    health: {
      uncategorized: uncategorizedItems.length,
      uncategorizedItems,
      orphanAttachments,
    },
  }
}

export function extractPipelineCandidates(
  store: MemoryStore,
  kind: string,
  rawText: string,
  source: 'text' | 'html',
): PipelineExtractResult {
  const kindMeta = store.kinds.find((k) => k.kind === kind)
  const fields = getFieldsForKind(store, kind)
  const plain =
    source === 'html'
      ? rawText
          .replace(/<br\s*\/?>/gi, '\n')
          .replace(/<\/p>/gi, '\n')
          .replace(/<[^>]+>/g, '')
      : rawText

  const lines = plain
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

  const usedLines = new Set<number>()
  const kvMap = new Map<string, { value: string; lineIdx: number; line: string }>()

  lines.forEach((line, idx) => {
    const m = line.match(/^([^：:]{1,16})[：:]\s*(.+)$/)
    if (m) {
      kvMap.set(m[1].trim(), { value: m[2].trim(), lineIdx: idx, line })
    }
  })

  const candidates: PipelineCandidate[] = fields.map((f) => {
    let value: unknown = f.default ?? ''
    let confidence = 0
    let evidence = ''

    const directHit = kvMap.get(f.label) ?? kvMap.get(f.key)
    if (directHit) {
      value = directHit.value
      confidence = 0.92
      evidence = directHit.line
      usedLines.add(directHit.lineIdx)
    } else if (f.key === 'title' && lines.length > 0) {
      value = lines[0].replace(/^#+\s*/, '').slice(0, 60)
      confidence = 0.85
      evidence = lines[0]
      usedLines.add(0)
    } else if (f.key === 'summary' && lines.length > 1) {
      value = lines[1].slice(0, 120)
      confidence = 0.72
      evidence = lines[1]
      usedLines.add(1)
    } else if (f.key === 'content' && lines.length > 0) {
      value = lines.join('\n\n')
      confidence = 0.75
      evidence = `共 ${lines.length} 行素材`
    }

    return {
      key: f.key,
      label: f.label,
      value,
      confidence,
      evidence,
      store: f.store,
      widget: f.widget,
      group: f.group,
      required: f.required,
    }
  })

  const leftover = lines.filter((_, idx) => !usedLines.has(idx))
  const matched = candidates.filter((c) => c.confidence > 0).length

  return {
    kind,
    label: kindMeta?.label ?? kind,
    source,
    candidates,
    leftover,
    stats: {
      lines: lines.length,
      chars: plain.length,
      matched,
      total: candidates.length,
    },
  }
}

export function generateApiKeyToken(): { token: string; keyPrefix: string; last4: string; hash: string } {
  const raw = crypto.randomBytes(24).toString('base64url')
  const token = `zbpat_${raw}`
  const hash = crypto.createHash('sha256').update(token).digest('hex')
  return {
    token,
    keyPrefix: token.slice(0, 12),
    last4: token.slice(-4),
    hash,
  }
}
