import crypto from 'node:crypto'
import { Router, type NextFunction, type Request, type Response } from 'express'
import { permissionsForRole, signToken, verifyToken } from './auth.ts'
import { API_KEY_CATALOG, UI_COMPONENTS } from './seed.ts'
import {
  buildFullSchema,
  buildKindSchema,
  computeOverview,
  extractPipelineCandidates,
  filterArticles,
  findArticle,
  generateApiKeyToken,
  getFieldsForKind,
  patchArticleItem,
  upsertArticle,
  type MemoryStore,
} from './store.ts'
import {
  cancelRegistration,
  checkinRegistration,
  computeActivityStats,
  findEmbeddedActivitiesForArticle,
  isActivityPubliclyVisible,
  promoteRegistration,
  registerForActivity,
  restoreRegistration,
  type ActivityStatus,
  type ActivityType,
  type RegistrationStatus,
  type SignupActivity,
} from './signups.ts'
import type { CategoryRecord, SchemaVersionRecord, UserRecord } from './types.ts'

interface AuthedRequest extends Request {
  authUser?: UserRecord
  authPerms?: string[]
}

function ok(res: Response, data: unknown, status = 200) {
  return res.status(status).json({ ok: true, data })
}

function okList(res: Response, data: unknown[], total?: number, page = 1, pageSize = 50) {
  return res.json({
    ok: true,
    data,
    total: total ?? data.length,
    page,
    pageSize,
  })
}

function fail(res: Response, status: number, error: string) {
  return res.status(status).json({ ok: false, error })
}

function publicUser(u: UserRecord) {
  return {
    id: u.id,
    username: u.username,
    nickname: u.nickname,
    name: u.name,
    email: u.email,
    role: u.role,
    tenant_id: 1,
    status: u.status,
    mustChangePassword: u.mustChangePassword,
    permissions: permissionsForRole(u.role),
    created_at: u.createdAt,
    updated_at: u.updatedAt,
    createdAt: u.createdAt,
    lastActiveAt: u.lastActiveAt,
  }
}

function parseBearer(req: Request): string | null {
  const h = req.header('authorization') || ''
  if (!h.toLowerCase().startsWith('bearer ')) return null
  return h.slice(7).trim() || null
}

function resolveAuth(store: MemoryStore, req: Request): { user: UserRecord; perms: string[] } | null {
  const token = parseBearer(req)
  if (!token) return null

  if (token.startsWith('zbpat_')) {
    const hash = crypto.createHash('sha256').update(token).digest('hex')
    const key = store.apiKeys.find((k) => k.tokenHash === hash && !k.revokedAt)
    if (!key) return null
    if (Date.parse(key.expiresAt) < Date.now()) return null
    const user = store.users.find((u) => u.id === key.userId && u.status === 'Active')
    if (!user) return null
    key.lastUsedAt = new Date().toISOString()
    const scopePerms = new Set<string>()
    for (const sName of key.scopes) {
      const def = API_KEY_CATALOG.scopes.find((s) => s.name === sName)
      def?.perms.forEach((p) => scopePerms.add(p))
    }
    return { user, perms: [...scopePerms] }
  }

  const payload = verifyToken(token)
  if (!payload) return null
  const user = store.users.find((u) => u.id === payload.sub && u.status === 'Active')
  if (!user) return null
  return { user, perms: permissionsForRole(user.role) }
}

function parseMultipartSingleFile(
  bodyBuf: Buffer,
  contentType: string,
): { filename: string; mime: string; data: Buffer } | null {
  const match = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i)
  if (!match) return null
  const boundary = match[1] || match[2]
  const delim = Buffer.from(`--${boundary}`)
  const start = bodyBuf.indexOf(delim)
  if (start < 0) return null

  let pos = start + delim.length
  while (pos < bodyBuf.length) {
    if (bodyBuf[pos] === 0x2d && bodyBuf[pos + 1] === 0x2d) break
    if (bodyBuf[pos] === 0x0d && bodyBuf[pos + 1] === 0x0a) pos += 2
    const headerEnd = bodyBuf.indexOf(Buffer.from('\r\n\r\n'), pos)
    if (headerEnd < 0) break
    const headersText = bodyBuf.subarray(pos, headerEnd).toString('utf8')
    const dataStart = headerEnd + 4
    const nextBoundary = bodyBuf.indexOf(delim, dataStart)
    if (nextBoundary < 0) break
    const dataEnd = nextBoundary >= 2 && bodyBuf[nextBoundary - 2] === 0x0d && bodyBuf[nextBoundary - 1] === 0x0a
      ? nextBoundary - 2
      : nextBoundary

    const fileMatch = headersText.match(/filename="([^"]+)"/i)
    if (fileMatch) {
      const mimeMatch = headersText.match(/content-type:\s*([^\r\n]+)/i)
      return {
        filename: fileMatch[1],
        mime: mimeMatch ? mimeMatch[1].trim() : 'application/octet-stream',
        data: Buffer.from(bodyBuf.subarray(dataStart, dataEnd)),
      }
    }
    pos = nextBoundary + delim.length
  }
  return null
}

export function createApiRouter(store: MemoryStore): Router {
  const router = Router()

  // Attach user context & record write-method audit logs
  router.use((req: AuthedRequest, res: Response, next: NextFunction) => {
    const start = Date.now()
    const resolved = resolveAuth(store, req)
    if (resolved) {
      req.authUser = resolved.user
      req.authPerms = resolved.perms
    }
    res.on('finish', () => {
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
        const reqId = `req_${crypto.randomBytes(4).toString('hex')}`
        store.auditLogs.unshift({
          id: `aud_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          userId: req.authUser?.id ?? '',
          username: req.authUser?.username ?? '匿名',
          method: req.method,
          path: req.originalUrl.split('?')[0],
          status: res.statusCode,
          durationMs: Math.max(1, Date.now() - start),
          requestId: reqId,
          createdAt: new Date().toISOString(),
        })
        if (store.auditLogs.length > 500) {
          store.auditLogs.length = 500
        }
      }
    })
    next()
  })

  const requireAuth = (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.authUser) {
      return fail(res, 401, '未登录或登录凭据已过期')
    }
    return next()
  }

  // ── Auth endpoints ────────────────────────────────────────────────────────
  router.post('/api/auth/login', (req, res) => {
    const rawUsername = String(req.body?.username ?? '').trim()
    const password = String(req.body?.password ?? '')
    const lookupName = rawUsername === 'admin' ? 'owner' : rawUsername

    const user = store.users.find((u) => u.username === lookupName)
    if (!user || user.password !== password) {
      return fail(res, 401, '用户名或密码错误')
    }
    if (user.status !== 'Active') {
      return fail(res, 403, '该账号已被停用，请联系管理员')
    }

    user.lastActiveAt = new Date().toISOString()
    const token = signToken({ sub: user.id, username: user.username, role: user.role })
    return ok(res, { token, user: publicUser(user) })
  })

  router.post('/api/auth/refresh', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!
    const token = signToken({ sub: user.id, username: user.username, role: user.role })
    return ok(res, { token, user: publicUser(user) })
  })

  router.get('/api/user/me', requireAuth, (req: AuthedRequest, res) => {
    return ok(res, publicUser(req.authUser!))
  })

  router.post('/api/me/profile', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!
    if (typeof req.body?.nickname === 'string' && req.body.nickname.trim()) {
      user.nickname = req.body.nickname.trim()
      user.name = user.nickname
    }
    if (typeof req.body?.email === 'string') {
      user.email = req.body.email.trim()
    }
    user.updatedAt = new Date().toISOString()
    return ok(res, { username: user.username, nickname: user.nickname, email: user.email })
  })

  router.post('/api/me/password', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!
    const oldPassword = String(req.body?.oldPassword ?? '')
    const newPassword = String(req.body?.newPassword ?? '')
    if (user.password !== oldPassword) {
      return fail(res, 400, '当前密码不正确')
    }
    if (newPassword.length < 8) {
      return fail(res, 400, '新密码长度不能少于 8 位')
    }
    user.password = newPassword
    user.mustChangePassword = false
    user.updatedAt = new Date().toISOString()
    return ok(res, { changed: true })
  })

  // ── Team & Audit ──────────────────────────────────────────────────────────
  router.get('/api/team/users', requireAuth, (_req, res) => {
    return okList(res, store.users.map(publicUser))
  })

  router.post('/api/team/users', requireAuth, (req, res) => {
    const username = String(req.body?.username ?? '').trim()
    const name = String(req.body?.name ?? username).trim()
    const role = String(req.body?.role ?? 'editor').trim()
    if (!username || !name) return fail(res, 400, '用户名与显示名不能为空')
    if (store.users.some((u) => u.username === username)) {
      return fail(res, 409, '该用户名已存在')
    }
    const now = new Date().toISOString()
    const next: UserRecord = {
      id: `u_${Date.now().toString(36)}`,
      username,
      nickname: name,
      name,
      email: `${username}@nanling.temple`,
      password: 'demo1234',
      role,
      status: 'Active',
      mustChangePassword: false,
      createdAt: now,
      updatedAt: now,
      lastActiveAt: now,
    }
    store.users.push(next)
    return ok(res, publicUser(next), 201)
  })

  router.put('/api/team/users/:id', requireAuth, (req, res) => {
    const user = store.users.find((u) => u.id === req.params.id)
    if (!user) return fail(res, 404, '成员不存在')
    if (typeof req.body?.role === 'string') user.role = req.body.role
    if (req.body?.status !== undefined) {
      user.status = req.body.status === 'Inactive' || req.body.status === 0 ? 'Inactive' : 'Active'
    }
    if (typeof req.body?.name === 'string' && req.body.name.trim()) {
      user.name = req.body.name.trim()
      user.nickname = user.name
    }
    user.updatedAt = new Date().toISOString()
    return ok(res, publicUser(user))
  })

  router.delete('/api/team/users/:id', requireAuth, (req, res) => {
    const idx = store.users.findIndex((u) => u.id === req.params.id)
    if (idx < 0) return fail(res, 404, '成员不存在')
    if (store.users[idx].role === 'owner') return fail(res, 400, '不能删除超级管理员')
    store.users.splice(idx, 1)
    return ok(res, { deleted: 1 })
  })

  router.get('/api/admin/audit', requireAuth, (req, res) => {
    const page = Math.max(1, Number(req.query.page ?? 1) || 1)
    const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize ?? 50) || 50))
    const start = (page - 1) * pageSize
    const slice = store.auditLogs.slice(start, start + pageSize)
    return okList(res, slice, store.auditLogs.length, page, pageSize)
  })

  // ── API Keys ──────────────────────────────────────────────────────────────
  router.get('/api/api-keys/scopes', requireAuth, (_req, res) => {
    return ok(res, API_KEY_CATALOG)
  })

  router.get('/api/api-keys', requireAuth, (_req, res) => {
    const now = Date.now()
    const rows = store.apiKeys.map((k) => {
      const expMs = Date.parse(k.expiresAt)
      const status = k.revokedAt ? 'revoked' : expMs < now ? 'expired' : 'active'
      const daysLeft = Math.max(0, Math.ceil((expMs - now) / (1000 * 60 * 60 * 24)))
      return {
        id: k.id,
        userId: k.userId,
        name: k.name,
        keyPrefix: k.keyPrefix,
        last4: k.last4,
        scopes: k.scopes,
        expiresAt: k.expiresAt,
        daysLeft,
        revokedAt: k.revokedAt,
        lastUsedAt: k.lastUsedAt,
        createdAt: k.createdAt,
        createdBy: k.createdBy,
        status,
      }
    })
    return okList(res, rows)
  })

  router.post('/api/api-keys', requireAuth, (req: AuthedRequest, res) => {
    const name = String(req.body?.name ?? '').trim()
    const scopes = Array.isArray(req.body?.scopes) ? req.body.scopes.map(String) : []
    const expiresInDays = Math.min(365, Math.max(1, Number(req.body?.expiresInDays ?? 30) || 30))
    if (!name) return fail(res, 400, '名称不能为空')
    if (scopes.length === 0) return fail(res, 400, '至少选择一个权限范围')

    const gen = generateApiKeyToken()
    const now = new Date()
    const expiresAt = new Date(now.getTime() + expiresInDays * 24 * 60 * 60 * 1000).toISOString()
    const rec = {
      id: `key_${Date.now().toString(36)}`,
      userId: req.authUser!.id,
      name,
      tokenHash: gen.hash,
      keyPrefix: gen.keyPrefix,
      last4: gen.last4,
      scopes,
      expiresAt,
      revokedAt: '',
      lastUsedAt: '',
      createdAt: now.toISOString(),
      createdBy: req.authUser!.username,
    }
    store.apiKeys.unshift(rec)
    return ok(res, {
      id: rec.id,
      name: rec.name,
      token: gen.token,
      keyPrefix: rec.keyPrefix,
      last4: rec.last4,
      scopes: rec.scopes,
      expiresAt: rec.expiresAt,
      createdAt: rec.createdAt,
      status: 'active',
      note: API_KEY_CATALOG.note,
    })
  })

  router.post('/api/api-keys/revoke-all', requireAuth, (_req, res) => {
    const now = new Date().toISOString()
    let count = 0
    for (const k of store.apiKeys) {
      if (!k.revokedAt) {
        k.revokedAt = now
        count += 1
      }
    }
    return ok(res, { revoked: count })
  })

  router.post('/api/api-keys/:id/revoke', requireAuth, (req, res) => {
    const key = store.apiKeys.find((k) => k.id === req.params.id)
    if (!key) return fail(res, 404, 'API Key 不存在')
    key.revokedAt = new Date().toISOString()
    return ok(res, { revoked: true })
  })

  router.post('/api/api-keys/:id/rotate', requireAuth, (req: AuthedRequest, res) => {
    const oldKey = store.apiKeys.find((k) => k.id === req.params.id)
    if (!oldKey) return fail(res, 404, 'API Key 不存在')
    const expiresInDays = Math.min(365, Math.max(1, Number(req.body?.expiresInDays ?? 30) || 30))
    const now = new Date()
    oldKey.revokedAt = now.toISOString()

    const gen = generateApiKeyToken()
    const expiresAt = new Date(now.getTime() + expiresInDays * 24 * 60 * 60 * 1000).toISOString()
    const rec = {
      id: `key_${Date.now().toString(36)}`,
      userId: req.authUser!.id,
      name: oldKey.name,
      tokenHash: gen.hash,
      keyPrefix: gen.keyPrefix,
      last4: gen.last4,
      scopes: [...oldKey.scopes],
      expiresAt,
      revokedAt: '',
      lastUsedAt: '',
      createdAt: now.toISOString(),
      createdBy: req.authUser!.username,
    }
    store.apiKeys.unshift(rec)
    return ok(res, {
      id: rec.id,
      name: rec.name,
      token: gen.token,
      keyPrefix: rec.keyPrefix,
      last4: rec.last4,
      scopes: rec.scopes,
      expiresAt: rec.expiresAt,
      createdAt: rec.createdAt,
      status: 'active',
      note: API_KEY_CATALOG.note,
      rotatedFrom: oldKey.id,
    })
  })

  // ── Upload ────────────────────────────────────────────────────────────────
  router.post('/api/upload', requireAuth, (req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const bodyBuf = Buffer.concat(chunks)
      const contentType = req.header('content-type') || ''
      const parsed = parseMultipartSingleFile(bodyBuf, contentType)
      if (!parsed) {
        return fail(res, 400, '未能解析上传文件内容')
      }
      const ext = parsed.filename.includes('.') ? parsed.filename.slice(parsed.filename.lastIndexOf('.')) : '.bin'
      const id = `up_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}${ext}`
      const sizeKb = Math.max(1, Math.round(parsed.data.length / 1024))
      store.uploads.set(id, { id, name: parsed.filename, mime: parsed.mime, data: parsed.data, sizeKb })
      const url = `/uploads/${id}`
      return ok(res, {
        items: [{ url, name: parsed.filename, type: parsed.mime, sizeKb, thumbnail: url, large: url }],
      })
    })
  })

  router.get('/uploads/:id', (req, res) => {
    const file = store.uploads.get(req.params.id)
    if (!file) return res.status(404).send('Not Found')
    res.setHeader('Content-Type', file.mime)
    return res.send(file.data)
  })

  // ── Generic fallback CRUD for legacy /api/* collections ───────────────────
  router.get('/api/articles', (_req, res) => {
    return okList(res, store.articles)
  })

  // ── NL v2 endpoints (/zb/api/v2/*) ────────────────────────────────────────
  router.get('/zb/api/v2/health', (_req, res) => {
    return ok(res, {
      status: 'ok',
      site_template: true,
      runtime: 'node',
      kinds: store.kinds.map((k) => k.kind),
    })
  })

  router.get('/zb/api/v2/site_template', (_req, res) => {
    return ok(res, store.siteTemplate)
  })

  router.post('/zb/api/v2/site_template', requireAuth, (req, res) => {
    const body = req.body ?? {}
    if (typeof body.layout === 'string') store.siteTemplate.layout = body.layout
    if (body.sections && typeof body.sections === 'object') {
      store.siteTemplate.sections = { ...store.siteTemplate.sections, ...body.sections }
    }
    if (Array.isArray(body.surfaces?.site)) {
      store.siteTemplate.surfaces.site = body.surfaces.site.map(String)
    }
    if (body.site && typeof body.site === 'object') {
      store.siteTemplate.site = { ...store.siteTemplate.site, ...body.site }
    }
    return ok(res, store.siteTemplate)
  })

  router.get('/zb/api/v2/kinds', (_req, res) => {
    return ok(res, store.kinds.filter((k) => k.enabled))
  })

  router.get('/zb/api/v2/registry', (_req, res) => {
    return ok(res, {
      enabled: true,
      mode: 'memory',
      version: `v${store.schemaVersion}`,
      kinds: store.kinds.map((k) => k.kind),
      visibleKinds: store.kinds.filter((k) => k.enabled).map((k) => k.kind),
      degraded: false,
    })
  })

  router.get('/zb/api/v2/schema', (_req, res) => {
    return ok(res, buildFullSchema(store))
  })

  router.get('/zb/api/v2/schema/:kind', (req, res) => {
    const kindMeta = store.kinds.find((k) => k.kind === req.params.kind)
    if (!kindMeta) return fail(res, 404, `未知业务域：${req.params.kind}`)
    return ok(res, buildKindSchema(store, kindMeta))
  })

  router.get('/zb/api/v2/fields/:kind', (req, res) => {
    return ok(res, getFieldsForKind(store, req.params.kind))
  })

  router.put('/zb/api/v2/fields/:kind/:key', requireAuth, (req, res) => {
    const { kind, key } = req.params
    const field =
      store.fields.find((f) => f.kind === kind && f.key === key) ??
      store.fields.find((f) => f.kind === '*' && f.key === key)
    if (!field) return fail(res, 404, `字段不存在：${kind}.${key}`)
    const patch = req.body ?? {}
    if (typeof patch.label === 'string') field.label = patch.label
    if (typeof patch.desc === 'string') field.desc = patch.desc
    if (typeof patch.required === 'boolean') field.required = patch.required
    if (typeof patch.sortOrder === 'number') field.sortOrder = patch.sortOrder
    if (typeof patch.placeholder === 'string') field.placeholder = patch.placeholder
    store.schemaVersion += 1
    return ok(res, field)
  })

  router.get('/zb/api/v2/manage/overview', (_req, res) => {
    return ok(res, computeOverview(store))
  })

  // Categories
  router.get('/zb/api/v2/manage/categories', (_req, res) => {
    const withRefs = store.categories.map((c) => ({
      ...c,
      refs: store.articles.filter((a) => a.categories.some((ac) => ac.id === c.id)).length,
    }))
    return ok(res, withRefs)
  })

  router.get('/zb/api/v2/categories/:scope', (req, res) => {
    const all = req.query.all === '1' || req.query.all === 'true'
    const items = store.categories
      .filter((c) => c.scope === req.params.scope && (all || c.enabled))
      .sort((a, b) => a.sortOrder - b.sortOrder)
    return ok(res, items)
  })

  router.post('/zb/api/v2/manage/categories', requireAuth, (req, res) => {
    const scope = String(req.body?.scope ?? '').trim()
    const code = String(req.body?.code ?? '').trim()
    const name = String(req.body?.name ?? '').trim()
    if (!scope || !code || !name) return fail(res, 400, 'scope、code 与 name 不能为空')
    if (store.categories.some((c) => c.scope === scope && c.code === code)) {
      return fail(res, 409, '同域下分类编码已存在')
    }
    const rec: CategoryRecord = {
      id: `cat_${scope}_${code}_${Date.now().toString(36)}`,
      scope,
      code,
      name,
      parentId: String(req.body?.parentId ?? ''),
      icon: String(req.body?.icon ?? ''),
      cover: String(req.body?.cover ?? ''),
      sortOrder: Number(req.body?.sortOrder ?? 0) || 0,
      enabled: req.body?.enabled !== false,
      legacyCatalog: String(req.body?.legacyCatalog ?? ''),
    }
    store.categories.push(rec)
    return ok(res, { id: rec.id }, 201)
  })

  router.put('/zb/api/v2/manage/categories/:id', requireAuth, (req, res) => {
    const cat = store.categories.find((c) => c.id === req.params.id)
    if (!cat) return fail(res, 404, '分类不存在')
    const body = req.body ?? {}
    if (typeof body.name === 'string') cat.name = body.name
    if (typeof body.code === 'string') cat.code = body.code
    if (typeof body.sortOrder === 'number') cat.sortOrder = body.sortOrder
    if (typeof body.enabled === 'boolean') cat.enabled = body.enabled
    if (typeof body.icon === 'string') cat.icon = body.icon
    if (typeof body.cover === 'string') cat.cover = body.cover
    return ok(res, { updated: 1 })
  })

  router.delete('/zb/api/v2/manage/categories/:id', requireAuth, (req, res) => {
    const idx = store.categories.findIndex((c) => c.id === req.params.id)
    if (idx < 0) return fail(res, 404, '分类不存在')
    const inUse = store.articles.some((a) => a.categories.some((ac) => ac.id === req.params.id))
    if (inUse) return fail(res, 400, '该分类仍被内容引用，请先解除关联')
    store.categories.splice(idx, 1)
    return ok(res, { deleted: 1 })
  })

  // Attachments & Relations
  router.get('/zb/api/v2/attachments/:owner', (req, res) => {
    const items = store.attachments
      .filter((a) => a.ownerId === req.params.owner)
      .sort((a, b) => a.sortOrder - b.sortOrder)
    return ok(res, items)
  })

  router.post('/zb/api/v2/manage/attachments', requireAuth, (req, res) => {
    const rec = {
      id: `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      ownerId: String(req.body?.ownerId ?? ''),
      legacyTable: String(req.body?.legacyTable ?? 'articles'),
      kind: String(req.body?.kind ?? 'image'),
      url: String(req.body?.url ?? ''),
      name: String(req.body?.name ?? ''),
      sortOrder: Number(req.body?.sortOrder ?? 0) || 0,
    }
    store.attachments.push(rec)
    return ok(res, { id: rec.id }, 201)
  })

  router.delete('/zb/api/v2/manage/attachments/:id', requireAuth, (req, res) => {
    const idx = store.attachments.findIndex((a) => a.id === req.params.id)
    if (idx < 0) return ok(res, { deleted: 0 })
    store.attachments.splice(idx, 1)
    return ok(res, { deleted: 1 })
  })

  router.put('/zb/api/v2/manage/relations/:from', requireAuth, (req, res) => {
    const toIds = Array.isArray(req.body?.toIds) ? req.body.toIds : []
    return ok(res, { count: toIds.length })
  })

  // Dictionary
  router.get('/zb/api/v2/dict', (_req, res) => {
    const out = store.dictCatalogs
      .slice()
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((cat) => {
        const count = store.dictItems.filter((i) => i.catalog_code === cat.catalog_code).length
        const refFields = store.fields
          .filter((f) => f.optionsRef === `dict:${cat.catalog_code}`)
          .map((f) => ({ kind: f.kind, field: f.key }))
        return {
          ...cat,
          count,
          usage: refFields.length,
          fields: refFields,
        }
      })
    return ok(res, out)
  })

  router.get('/zb/api/v2/dict/:code', (req, res) => {
    const all = req.query.all === '1' || req.query.all === 'true'
    const items = store.dictItems
      .filter((i) => i.catalog_code === req.params.code && (all || i.state !== 0))
      .sort((a, b) => Number(a.sort || 0) - Number(b.sort || 0))
    return ok(res, items)
  })

  // Schema Registry (JSON descriptors)
  router.get('/zb/api/v2/ui-components', (_req, res) => {
    return ok(res, { items: UI_COMPONENTS, total: UI_COMPONENTS.length })
  })

  router.get('/zb/api/v2/schemas', (_req, res) => {
    const items = store.kinds
      .filter((k) => k.enabled)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((k) => {
        const versions = store.schemaVersions.filter((v) => v.kind === k.kind)
        const published = versions
          .filter((v) => v.status === 'published')
          .sort((a, b) => b.version - a.version)[0]
        const draft = versions.find((v) => v.status === 'draft')
        const contentCount = store.articles.filter((a) => a.kind === k.kind).length
        return {
          kind: k.kind,
          label: k.label,
          currentVersion: published?.version ?? 1,
          currentVersionId: published?.id ?? '',
          draftVersionId: draft?.id ?? '',
          hasDraft: Boolean(draft),
          contentCount,
          pendingUpgrade: 0,
        }
      })
    return ok(res, { items, total: items.length })
  })

  router.get('/zb/api/v2/schemas/version/:id', (req, res) => {
    const ver = store.schemaVersions.find((v) => v.id === req.params.id)
    if (!ver) return fail(res, 404, '描述版本不存在')
    return ok(res, ver)
  })

  router.get('/zb/api/v2/schemas/:kind/versions', (req, res) => {
    const items = store.schemaVersions
      .filter((v) => v.kind === req.params.kind)
      .sort((a, b) => b.version - a.version)
    return ok(res, { kind: req.params.kind, items })
  })

  router.post('/zb/api/v2/schemas/:kind/draft', requireAuth, (req: AuthedRequest, res) => {
    const kind = String(req.params.kind)
    const existingDraft = store.schemaVersions.find((v) => v.kind === kind && v.status === 'draft')
    if (existingDraft) {
      return ok(res, { id: existingDraft.id, version: existingDraft.version, created: false })
    }
    const latest = store.schemaVersions
      .filter((v) => v.kind === kind)
      .sort((a, b) => b.version - a.version)[0]
    const nextVersion = (latest?.version ?? 0) + 1
    const now = new Date().toISOString()
    const draft: SchemaVersionRecord = {
      id: `sv_${kind}_v${nextVersion}`,
      kind,
      version: nextVersion,
      status: 'draft',
      isBreaking: false,
      minClientVersion: latest?.minClientVersion ?? '1.0.0',
      changelog: '',
      createdBy: req.authUser!.username,
      publishedBy: '',
      publishedAt: '',
      createdAt: now,
      updatedAt: now,
      formSchema: structuredClone(latest?.formSchema ?? {}),
      viewSchema: structuredClone(latest?.viewSchema ?? { version: 1, blocks: [] }),
      uiSchema: structuredClone(latest?.uiSchema ?? {}),
      listColumns: structuredClone(latest?.listColumns ?? []),
      defaultExt: structuredClone(latest?.defaultExt ?? {}),
    }
    store.schemaVersions.unshift(draft)
    return ok(res, { id: draft.id, version: draft.version, created: true })
  })

  router.put('/zb/api/v2/schemas/:kind/draft', requireAuth, (req, res) => {
    const draft = store.schemaVersions.find((v) => v.kind === req.params.kind && v.status === 'draft')
    if (!draft) return fail(res, 404, '当前业务域没有草稿版本，请先新建草稿')
    const body = req.body ?? {}
    if (body.formSchema !== undefined) draft.formSchema = body.formSchema
    if (body.viewSchema !== undefined) draft.viewSchema = body.viewSchema
    if (body.uiSchema !== undefined) draft.uiSchema = body.uiSchema
    if (body.listColumns !== undefined) draft.listColumns = body.listColumns
    if (body.defaultExt !== undefined) draft.defaultExt = body.defaultExt
    if (typeof body.changelog === 'string') draft.changelog = body.changelog
    if (typeof body.isBreaking === 'boolean') draft.isBreaking = body.isBreaking
    draft.updatedAt = new Date().toISOString()
    return ok(res, { saved: true, id: draft.id })
  })

  router.post('/zb/api/v2/schemas/:kind/publish', requireAuth, (req: AuthedRequest, res) => {
    const kind = String(req.params.kind)
    const draft = store.schemaVersions.find((v) => v.kind === kind && v.status === 'draft')
    if (!draft) return fail(res, 400, '没有可发布的草稿版本')
    const now = new Date().toISOString()
    for (const v of store.schemaVersions) {
      if (v.kind === kind && v.status === 'published') {
        v.status = 'archived'
      }
    }
    draft.status = 'published'
    draft.publishedBy = req.authUser!.username
    draft.publishedAt = now
    draft.updatedAt = now
    return ok(res, {
      published: true,
      version: draft.version,
      id: draft.id,
      minClientVersion: draft.minClientVersion,
    })
  })

  router.post('/zb/api/v2/schemas/:kind/rollback', requireAuth, (req: AuthedRequest, res) => {
    const kind = String(req.params.kind)
    const toVersionId = String(req.body?.toVersionId ?? '')
    const target = store.schemaVersions.find((v) => v.kind === kind && v.id === toVersionId)
    if (!target) return fail(res, 404, '目标历史版本不存在')
    const maxVer = Math.max(...store.schemaVersions.filter((v) => v.kind === kind).map((v) => v.version), 0)
    const nextVer = maxVer + 1
    const now = new Date().toISOString()
    for (const v of store.schemaVersions) {
      if (v.kind === kind && v.status === 'published') v.status = 'archived'
    }
    const rolled: SchemaVersionRecord = {
      ...structuredClone(target),
      id: `sv_${kind}_v${nextVer}`,
      version: nextVer,
      status: 'published',
      changelog: `回滚自 v${target.version}`,
      createdBy: req.authUser!.username,
      publishedBy: req.authUser!.username,
      publishedAt: now,
      createdAt: now,
      updatedAt: now,
    }
    store.schemaVersions.unshift(rolled)
    return ok(res, { rolledBack: true, fromVersion: target.version, version: nextVer, id: rolled.id })
  })

  // Publishing pipeline extractor
  router.post('/zb/api/v2/pipeline/extract', requireAuth, (req, res) => {
    const kind = String(req.body?.kind ?? '')
    const text = String(req.body?.text ?? '')
    const source = req.body?.source === 'html' ? 'html' : 'text'
    if (!kind || !text.trim()) return fail(res, 400, '请选择业务域并输入素材')
    return ok(res, extractPipelineCandidates(store, kind, text, source))
  })

  // ── Signups & Check-in (Admin + Public) ───────────────────────────────────
  const decorateActivity = (act: SignupActivity) => {
    const linked = act.articleId
      ? store.articles.find((a) => a._articleId === act.articleId)
      : undefined
    return {
      ...act,
      articleTitle: linked?.title ?? '',
      articleKind: linked?.kind ?? '',
      articleLegacyId: linked?.legacyId ?? '',
      embedToken: `[[signup:${act.id}]]`,
      stats: computeActivityStats(act, store.signups.registrations),
    }
  }

  // Public endpoints (strictly filter out expired displayUntil & drafts)
  router.get('/api/public/signups', (_req, res) => {
    const now = Date.now()
    const visible = store.signups.activities
      .filter((a) => isActivityPubliclyVisible(a, now))
      .map(decorateActivity)
    return ok(res, visible)
  })

  router.get('/api/public/signups/:id', (req, res) => {
    const act = store.signups.activities.find((a) => a.id === req.params.id)
    if (!act || !isActivityPubliclyVisible(act)) {
      return fail(res, 404, '该报名事项已过期或未开放')
    }
    return ok(res, decorateActivity(act))
  })

  router.get('/api/public/articles/:kind/:id/signups', (req, res) => {
    const article = findArticle(store, String(req.params.kind), String(req.params.id))
    if (!article) return ok(res, [])
    const list = findEmbeddedActivitiesForArticle(store.signups, article, Date.now(), false)
    return ok(res, list)
  })

  router.post('/api/public/signups/:id/register', (req, res) => {
    const result = registerForActivity(store.signups, String(req.params.id), {
      name: String(req.body?.name ?? ''),
      phone: String(req.body?.phone ?? ''),
      roleLabel: typeof req.body?.roleLabel === 'string' ? req.body.roleLabel : undefined,
      attendeeCount: req.body?.attendeeCount !== undefined ? Number(req.body.attendeeCount) : 1,
      note: typeof req.body?.note === 'string' ? req.body.note : '',
    })
    if (!result.ok) return fail(res, 400, result.error)
    return ok(res, { registration: result.registration, waitlistRank: result.waitlistRank }, 201)
  })

  router.post('/api/public/signups/:id/checkin', (req, res) => {
    const code = String(req.body?.code ?? req.body?.id ?? '').trim()
    if (!code) return fail(res, 400, '请输入核销码或报名手机号')
    const result = checkinRegistration(store.signups, String(req.params.id), code)
    if (!result.ok) return fail(res, 400, result.error)
    return ok(res, result.registration)
  })

  // Admin endpoints (authenticated; returns ALL including expired/draft)
  router.get('/zb/api/v2/signups', requireAuth, (_req, res) => {
    return ok(res, store.signups.activities.map(decorateActivity))
  })

  router.post('/zb/api/v2/signups', requireAuth, (req, res) => {
    const b = req.body ?? {}
    const title = String(b.title ?? '').trim()
    if (!title) return fail(res, 400, '请填写报名事项名称（什么事）')
    const now = new Date().toISOString()
    const roles = Array.isArray(b.participantRoles) && b.participantRoles.length > 0
      ? b.participantRoles.map((r: unknown) => String(r).trim()).filter(Boolean)
      : ['信众', '居士', '义工']
    const act: SignupActivity = {
      id: `act_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
      title,
      activityType: (['fahui', 'practice', 'lecture', 'pilgrimage', 'volunteer', 'other'].includes(b.activityType)
        ? b.activityType
        : 'fahui') as ActivityType,
      summary: String(b.summary ?? '').trim(),
      startAt: String(b.startAt ?? ''),
      endAt: String(b.endAt ?? ''),
      timeNote: String(b.timeNote ?? '').trim(),
      location: String(b.location ?? '').trim() || '南岭禅寺',
      participantRoles: roles,
      signupDeadline: String(b.signupDeadline ?? ''),
      displayUntil: String(b.displayUntil ?? ''),
      capacity: Math.max(0, Number(b.capacity ?? 0) || 0),
      waitlistEnabled: b.waitlistEnabled !== false,
      waitlistCapacity: Math.max(0, Number(b.waitlistCapacity ?? 0) || 0),
      autoPromote: b.autoPromote !== false,
      articleId: String(b.articleId ?? '').trim(),
      embedPosition: b.embedPosition === 'inline' || b.embedPosition === 'bottom' ? b.embedPosition : 'both',
      status: (['open', 'closed', 'draft'].includes(b.status) ? b.status : 'open') as ActivityStatus,
      createdAt: now,
      updatedAt: now,
    }
    store.signups.activities.unshift(act)
    return ok(res, decorateActivity(act), 201)
  })

  router.put('/zb/api/v2/signups/:id', requireAuth, (req, res) => {
    const act = store.signups.activities.find((a) => a.id === req.params.id)
    if (!act) return fail(res, 404, '报名事项不存在')
    const b = req.body ?? {}
    if (typeof b.title === 'string' && b.title.trim()) act.title = b.title.trim()
    if (typeof b.activityType === 'string' && ['fahui', 'practice', 'lecture', 'pilgrimage', 'volunteer', 'other'].includes(b.activityType)) {
      act.activityType = b.activityType as ActivityType
    }
    if (typeof b.summary === 'string') act.summary = b.summary
    if (typeof b.startAt === 'string') act.startAt = b.startAt
    if (typeof b.endAt === 'string') act.endAt = b.endAt
    if (typeof b.timeNote === 'string') act.timeNote = b.timeNote
    if (typeof b.location === 'string') act.location = b.location
    if (Array.isArray(b.participantRoles)) {
      const roles = b.participantRoles.map((r: unknown) => String(r).trim()).filter(Boolean)
      if (roles.length > 0) act.participantRoles = roles
    }
    if (typeof b.signupDeadline === 'string') act.signupDeadline = b.signupDeadline
    if (typeof b.displayUntil === 'string') act.displayUntil = b.displayUntil
    if (b.capacity !== undefined) act.capacity = Math.max(0, Number(b.capacity) || 0)
    if (typeof b.waitlistEnabled === 'boolean') act.waitlistEnabled = b.waitlistEnabled
    if (b.waitlistCapacity !== undefined) act.waitlistCapacity = Math.max(0, Number(b.waitlistCapacity) || 0)
    if (typeof b.autoPromote === 'boolean') act.autoPromote = b.autoPromote
    if (typeof b.articleId === 'string') act.articleId = b.articleId.trim()
    if (b.embedPosition === 'inline' || b.embedPosition === 'bottom' || b.embedPosition === 'both') {
      act.embedPosition = b.embedPosition
    }
    if (typeof b.status === 'string' && ['open', 'closed', 'draft'].includes(b.status)) {
      act.status = b.status as ActivityStatus
    }
    act.updatedAt = new Date().toISOString()
    return ok(res, decorateActivity(act))
  })

  router.delete('/zb/api/v2/signups/:id', requireAuth, (req, res) => {
    const idx = store.signups.activities.findIndex((a) => a.id === req.params.id)
    if (idx < 0) return ok(res, { deleted: 0 })
    const [removed] = store.signups.activities.splice(idx, 1)
    store.signups.registrations = store.signups.registrations.filter((r) => r.activityId !== removed.id)
    return ok(res, { deleted: 1, id: removed.id })
  })

  router.get('/zb/api/v2/signups/:id/registrations', requireAuth, (req, res) => {
    const act = store.signups.activities.find((a) => a.id === req.params.id)
    if (!act) return fail(res, 404, '报名事项不存在')
    const order: Record<RegistrationStatus, number> = {
      confirmed: 0,
      checked_in: 1,
      waitlisted: 2,
      cancelled: 3,
    }
    const list = store.signups.registrations
      .filter((r) => r.activityId === act.id)
      .sort((a, b) => order[a.status] - order[b.status] || a.createdAt.localeCompare(b.createdAt))
    return ok(res, { activity: decorateActivity(act), registrations: list })
  })

  router.post('/zb/api/v2/signups/:id/checkin', requireAuth, (req, res) => {
    const key = String(req.body?.id ?? req.body?.code ?? '').trim()
    if (!key) return fail(res, 400, '请输入核销码、手机号或记录 ID')
    const result = checkinRegistration(store.signups, String(req.params.id), key)
    if (!result.ok) return fail(res, 400, result.error)
    return ok(res, result.registration)
  })

  router.post('/zb/api/v2/signups/registrations/:regId/promote', requireAuth, (req, res) => {
    const result = promoteRegistration(store.signups, String(req.params.regId))
    if (!result.ok) return fail(res, 400, result.error)
    return ok(res, result.registration)
  })

  router.post('/zb/api/v2/signups/registrations/:regId/cancel', requireAuth, (req, res) => {
    const result = cancelRegistration(store.signups, String(req.params.regId))
    if (!result.ok) return fail(res, 400, result.error)
    return ok(res, { registration: result.registration, promoted: result.promoted })
  })

  router.post('/zb/api/v2/signups/registrations/:regId/restore', requireAuth, (req, res) => {
    const prev = (['confirmed', 'waitlisted', 'checked_in', 'cancelled'].includes(req.body?.previousStatus)
      ? req.body.previousStatus
      : 'confirmed') as RegistrationStatus
    const demoteId = typeof req.body?.demoteRegistrationId === 'string' ? req.body.demoteRegistrationId : null
    const result = restoreRegistration(store.signups, String(req.params.regId), prev, demoteId)
    if (!result.ok) return fail(res, 400, result.error)
    return ok(res, result.registration)
  })

  router.post('/zb/api/v2/signups/:id/embed-article', requireAuth, (req, res) => {
    const act = store.signups.activities.find((a) => a.id === req.params.id)
    if (!act) return fail(res, 404, '报名事项不存在')
    const articleId = String(req.body?.articleId ?? '').trim()
    const appendToken = req.body?.appendToken === true
    const article = store.articles.find((a) => a._articleId === articleId)
    if (!article) return fail(res, 404, '目标文章不存在')
    act.articleId = article._articleId
    act.updatedAt = new Date().toISOString()
    const token = `[[signup:${act.id}]]`
    if (appendToken && !article.content.includes(token)) {
      article.content = `${article.content.trimEnd()}\n\n${token}\n`
      article.updatedAt = new Date().toISOString()
    }
    return ok(res, { activity: decorateActivity(act), articleId: article._articleId, token })
  })

  // Generic domain content CRUD (must be registered AFTER static /zb/api/v2/* routes)
  router.get('/zb/api/v2/:kind', (req, res) => {
    const kind = String(req.params.kind)
    if (!store.kinds.some((k) => k.kind === kind)) {
      return fail(res, 404, `未知业务域：${kind}`)
    }
    const list = filterArticles(store, kind, {
      kw: typeof req.query.kw === 'string' ? req.query.kw : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      category: typeof req.query.category === 'string' ? req.query.category : undefined,
      all: typeof req.query.all === 'string' ? req.query.all : undefined,
      limit: req.query.limit ? Number(req.query.limit) : undefined,
    })
    return ok(res, list)
  })

  router.get('/zb/api/v2/:kind/:id', (req, res) => {
    const item = findArticle(store, String(req.params.kind), String(req.params.id))
    if (!item) return fail(res, 404, '内容不存在')
    return ok(res, item)
  })

  router.post('/zb/api/v2/:kind/:id', requireAuth, (req, res) => {
    const kind = String(req.params.kind)
    if (!store.kinds.some((k) => k.kind === kind)) {
      return fail(res, 404, `未知业务域：${kind}`)
    }
    const { article, droppedFields, extFields } = upsertArticle(
      store,
      kind,
      String(req.params.id),
      (req.body ?? {}) as Record<string, unknown>,
    )
    return ok(res, { id: article._articleId, kind, droppedFields, extFields })
  })

  router.patch('/zb/api/v2/:kind/:id', requireAuth, (req, res) => {
    const updated = patchArticleItem(
      store,
      String(req.params.kind),
      String(req.params.id),
      (req.body ?? {}) as Record<string, unknown>,
    )
    if (!updated) return fail(res, 404, '内容不存在')
    return ok(res, { id: updated._articleId, kind: updated.kind, patched: true })
  })

  router.delete('/zb/api/v2/:kind/:id', requireAuth, (req, res) => {
    const kind = String(req.params.kind)
    const id = String(req.params.id)
    const fullId = id.startsWith(`${kind}_`) ? id : `${kind}_${id}`
    const idx = store.articles.findIndex(
      (a) => a.kind === kind && (a._articleId === id || a._articleId === fullId || a.legacyId === id),
    )
    if (idx < 0) return ok(res, { deleted: 0 })
    store.articles.splice(idx, 1)
    return ok(res, { deleted: 1 })
  })

  return router
}
