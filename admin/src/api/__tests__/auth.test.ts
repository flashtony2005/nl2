import { describe, it, expect, beforeEach, vi } from 'vitest'

// auth.ts 依赖三处外部：client 的 api/setToken、cms 的 CMS_MODE。
// 用 hoisted 可变状态暴露 CMS_MODE，两种模式在同一模块实例下都能测，无需 resetModules。
const { apiMock, setTokenMock, modeState } = vi.hoisted(() => ({
  apiMock: vi.fn(),
  setTokenMock: vi.fn(),
  modeState: { mode: 'mock' as 'mock' | 'real' },
}))

vi.mock('../client', () => ({
  api: (...args: any[]) => apiMock(...args),
  setToken: (...args: any[]) => setTokenMock(...args),
}))

vi.mock('../cms', () => ({
  get CMS_MODE() {
    return modeState.mode
  },
}))

import { login, register, refreshToken, getCurrentUser } from '../auth'
import type { LoginResponse } from '../types'

const okResponse: LoginResponse = {
  token: 'tok-xyz',
  user: { id: 1, username: 'admin', nickname: 'A', role: 'super_admin', status: 1 },
}

beforeEach(() => {
  vi.clearAllMocks()
  // 运行时默认：VITE_CMS_MODE 未注入 → CMS_MODE = 'mock'（见 api/cms/index.ts）
  modeState.mode = 'mock'
})

describe('login — mock 模式（默认）', () => {
  it('不发任何请求，直接发放本地演示 token 并持久化', async () => {
    const res = await login({ username: 'admin', password: 'secret' })
    expect(apiMock).not.toHaveBeenCalled()
    expect(setTokenMock).toHaveBeenCalledTimes(1)
    expect(setTokenMock.mock.calls[0][0]).toMatch(/^mock-jwt-token-/)
    expect(res.token).toMatch(/^mock-jwt-token-/)
    expect(res.user.username).toBe('admin')
    expect(res.user.nickname).toBe('系统管理员')
    expect(res.user.role).toBe('owner')
  })

  it('非 admin 用户名沿用输入作为昵称与邮箱前缀', async () => {
    const res = await login({ username: 'bob', password: 'x' })
    expect(res.user.username).toBe('bob')
    expect(res.user.nickname).toBe('bob')
    expect(res.user.email).toBe('bob@example.com')
  })
})

describe('login — real 模式', () => {
  it('POST /api/auth/login 并持久化后端返回的 token', async () => {
    modeState.mode = 'real'
    apiMock.mockResolvedValue(okResponse)

    const res = await login({ username: 'admin', password: 'secret' })

    expect(apiMock).toHaveBeenCalledWith(
      '/api/auth/login',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ username: 'admin', password: 'secret' }) }),
    )
    expect(setTokenMock).toHaveBeenCalledWith('tok-xyz')
    expect(res.token).toBe('tok-xyz')
  })

  // 2026-11-10：旧实现在 real 模式失败时静默降级成 mock token，导致
  // 登录后首屏 /api/user/me 401 → 弹回 /login（且看不到密码错误提示）。
  // 现在必须如实抛错，绝不发放本地假 token。
  it('后端失败时如实抛错，不再伪造 mock 登录', async () => {
    modeState.mode = 'real'
    apiMock.mockRejectedValue(new Error('ECONNREFUSED'))

    await expect(login({ username: 'admin', password: 'x' })).rejects.toThrow('ECONNREFUSED')
    expect(setTokenMock).not.toHaveBeenCalled()
  })
})

describe('register', () => {
  it('mock：本地生成用户，不发请求', async () => {
    const user = await register({ username: 'bob', password: 'x', nickname: 'B' })
    expect(apiMock).not.toHaveBeenCalled()
    expect(user.username).toBe('bob')
    expect(user.nickname).toBe('B')
    expect(user.role).toBe('user')
  })

  it('real：POST /api/auth/register', async () => {
    modeState.mode = 'real'
    apiMock.mockResolvedValue(okResponse.user)

    await register({ username: 'bob', password: 'x', nickname: 'B' })

    expect(apiMock).toHaveBeenCalledWith(
      '/api/auth/register',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ username: 'bob', password: 'x', nickname: 'B' }) }),
    )
  })
})

describe('refreshToken', () => {
  it('mock：本地续签，不发请求', async () => {
    const res = await refreshToken()
    expect(apiMock).not.toHaveBeenCalled()
    expect(res.token).toBe('mock-jwt-token-refresh')
  })

  it('real：POST /api/auth/refresh', async () => {
    modeState.mode = 'real'
    apiMock.mockResolvedValue(okResponse)

    await refreshToken()

    expect(apiMock).toHaveBeenCalledWith('/api/auth/refresh', expect.objectContaining({ method: 'POST' }))
  })
})

describe('getCurrentUser', () => {
  it('mock：直接返回演示用户，不发请求', async () => {
    const user = await getCurrentUser()
    expect(apiMock).not.toHaveBeenCalled()
    expect(user.username).toBe('admin')
    expect(user.status).toBe('1')
  })

  it('real：GET /api/user/me', async () => {
    modeState.mode = 'real'
    apiMock.mockResolvedValue(okResponse.user)

    const user = await getCurrentUser()

    expect(apiMock).toHaveBeenCalledWith('/api/user/me')
    expect(user.username).toBe('admin')
  })

  it('real：取用户失败时如实抛错（401 跳转由 client 统一处理）', async () => {
    modeState.mode = 'real'
    apiMock.mockRejectedValue(new Error('401'))

    await expect(getCurrentUser()).rejects.toThrow('401')
  })
})
