/**
 * API Key（CLI / MCP 机器凭据）后台接口。
 *
 * 真源在后端 `server/src/api_keys.rs` 的 `GET /api/api-keys/scopes`：
 * scope 名称、说明、默认勾选与有效期上下限都从接口拉取，
 * 前端不再手写一份权限/scope 镜像，避免后端加 scope 时两边漂移。
 *
 * 明文 token 只出现在 create / rotate 的返回值里，列表接口永不返回。
 */
import { api, apiList } from './client'

export interface ApiKeyScope {
  name: string
  label: string
  desc: string
  recommended: boolean
  perms: string[]
}

export interface ApiKeyCatalog {
  scopes: ApiKeyScope[]
  minDays: number
  maxDays: number
  defaultDays: number
  note: string
}

export interface ApiKeyRow {
  id: string
  userId: string
  name: string
  keyPrefix: string
  last4: string
  scopes: string[]
  expiresAt: string
  daysLeft: number
  revokedAt: string
  lastUsedAt: string
  createdAt: string
  createdBy: string
  /** active | expired | revoked */
  status: string
}

export interface CreatedApiKey {
  id: string
  name: string
  /** 明文，仅此一次；组件展示后不写入任何持久化状态 */
  token: string
  keyPrefix: string
  last4: string
  scopes: string[]
  expiresAt: string
  createdAt: string
  status: string
  note: string
  rotatedFrom?: string
}

export const apiKeysApi = {
  catalog: () => api<ApiKeyCatalog>('/api/api-keys/scopes'),

  list: () => apiList<ApiKeyRow>('/api/api-keys'),

  create: (payload: { name: string; scopes: string[]; expiresInDays: number }) =>
    api<CreatedApiKey>('/api/api-keys', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  revoke: (id: string) =>
    api<{ revoked: boolean }>(`/api/api-keys/${id}/revoke`, { method: 'POST', body: '{}' }),

  revokeAll: () =>
    api<{ revoked: number }>('/api/api-keys/revoke-all', { method: 'POST', body: '{}' }),

  rotate: (id: string, expiresInDays: number) =>
    api<CreatedApiKey>(`/api/api-keys/${id}/rotate`, {
      method: 'POST',
      body: JSON.stringify({ expiresInDays }),
    }),
}
