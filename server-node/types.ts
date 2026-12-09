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
  optionsRef: string | null
  options: FieldOption[]
  column: string | null
  legacyColumn: string | null
  placeholder: string
  sortOrder: number
  enabled: boolean
  default?: unknown
}

export interface KindMeta {
  kind: string
  label: string
  hint: string
  enabled: boolean
  sortOrder: number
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

export interface CategoryRecord {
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
  refs?: number
}

export interface AttachmentRecord {
  id: string
  ownerId: string
  legacyTable: string
  kind: string
  url: string
  name: string
  sortOrder: number
}

export interface ArticleCategoryRef {
  id: string
  scope: string
  code: string
  name: string
  isPrimary: boolean
}

export interface ArticleRecord {
  _articleId: string
  kind: string
  title: string
  summary: string
  content: string
  status: string
  cover: string
  gallery: string[]
  price: number | null
  address: string
  lat: number | null
  lng: number | null
  contact: string
  channel: string
  legacyId: string
  sortOrder: number
  featured: string
  createdAt: string
  updatedAt: string
  categories: ArticleCategoryRef[]
  ext: Record<string, unknown>
  [key: string]: unknown
}

export interface DictCatalogRecord {
  catalog_code: string
  catalog_name: string
  grp: string
  descr: string
  sort_order: number
}

export interface DictItemRecord {
  catalog_code: string
  code: string
  name: string
  state: number
  descr: string
  sort: string
}

export interface SchemaVersionRecord {
  id: string
  kind: string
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
  formSchema: Record<string, unknown>
  viewSchema: Record<string, unknown>
  uiSchema: Record<string, unknown>
  listColumns: unknown[]
  defaultExt: Record<string, unknown>
}

export interface UserRecord {
  id: string
  username: string
  nickname: string
  name: string
  email: string
  password: string
  role: 'owner' | 'editor' | 'viewer' | string
  status: 'Active' | 'Inactive'
  mustChangePassword: boolean
  createdAt: string
  updatedAt: string
  lastActiveAt: string
}

export interface ApiKeyRecord {
  id: string
  userId: string
  name: string
  tokenHash: string
  keyPrefix: string
  last4: string
  scopes: string[]
  expiresAt: string
  revokedAt: string
  lastUsedAt: string
  createdAt: string
  createdBy: string
}

export interface AuditRecord {
  id: string
  userId: string
  username: string
  method: string
  path: string
  status: number
  durationMs: number
  requestId: string
  createdAt: string
}

export interface SiteTemplateConfig {
  layout: string
  sections: Record<string, number>
  surfaces: { site: string[] }
  site: {
    title: string
    tagline: string
    sub: string
    license: string
    icp: string
    legalNote: string
  }
}

export interface OverviewSummary {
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

export interface PipelineExtractResult {
  kind: string
  label: string
  source: string
  candidates: PipelineCandidate[]
  leftover: string[]
  stats: { lines: number; chars: number; matched: number; total: number }
}
