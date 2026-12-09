import { api, setToken } from './client'
import { CMS_MODE } from './cms'
import type { LoginRequest, LoginResponse, RegisterRequest, UserInfo } from './types'

const MOCK_LOGIN_USER = {
  id: 1,
  username: 'admin',
  nickname: '系统管理员',
  email: 'admin@example.com',
  role: 'owner',
  tenant_id: 1,
  status: 1,
  mustChangePassword: false,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
}

/** 仅 VITE_CMS_MODE=mock 演示模式使用的假用户；real 模式一律走后端。 */
const MOCK_USER: UserInfo = {
  id: 1,
  username: 'admin',
  nickname: '系统管理员',
  email: 'admin@example.com',
  role: 'owner',
  status: '1',
  created_at: new Date().toISOString(),
}

export async function login(data: LoginRequest): Promise<LoginResponse> {
  if (CMS_MODE === 'mock') {
    const user = {
      ...MOCK_LOGIN_USER,
      username: data.username || 'admin',
      nickname: data.username === 'admin' ? '系统管理员' : data.username,
      email: `${data.username || 'admin'}@example.com`,
    }
    const token = 'mock-jwt-token-' + Date.now()
    setToken(token)
    return { token, user }
  }
  // 后端登录失败必须如实抛给登录页，不能兜底成 mock token。
  // 旧实现在 401 / 网络错误时会 setToken 一个后端不认的假 token，
  // navigate('/home') 后 Header 的 getCurrentUser() 与 fetchAndApplyPermissions()
  // 请求 /api/user/me 必然 401 → request() 的 redirectToLogin() → 弹回 /login。
  // 表现为「登录后回到登录页」，且真实的密码错误提示被完全吞掉。
  const response = await api<LoginResponse>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(data),
  })
  setToken(response.token)
  return response
}

export async function register(data: RegisterRequest): Promise<UserInfo> {
  if (CMS_MODE === 'mock') {
    return {
      id: Date.now(),
      username: data.username,
      nickname: data.nickname || data.username,
      role: 'user',
      status: '1',
      created_at: new Date().toISOString(),
    }
  }
  return api<UserInfo>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

export async function refreshToken(): Promise<LoginResponse> {
  if (CMS_MODE === 'mock') {
    return { token: 'mock-jwt-token-refresh', user: MOCK_LOGIN_USER }
  }
  return api<LoginResponse>('/api/auth/refresh', {
    method: 'POST',
  })
}

export async function getCurrentUser(): Promise<UserInfo> {
  if (CMS_MODE === 'mock') {
    return MOCK_USER
  }
  // 同样不能把 401 吞成假用户；token 失效由 request() 的 redirectToLogin 处理。
  return api<UserInfo>('/api/user/me')
}

export interface UpdateProfileRequest {
  nickname?: string
  email?: string
}

export interface UpdateProfileResponse {
  username: string
  nickname: string
  email: string
}

/** 更新当前登录用户的昵称 / 邮箱 */
export async function updateProfile(data: UpdateProfileRequest): Promise<UpdateProfileResponse> {
  if (CMS_MODE === 'mock') {
    return {
      username: 'admin',
      nickname: data.nickname || '系统管理员',
      email: data.email || 'admin@example.com',
    }
  }
  return api<UpdateProfileResponse>('/api/me/profile', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

export interface ChangePasswordRequest {
  oldPassword: string
  newPassword: string
}

/** 修改当前登录用户的密码 */
export async function changePassword(data: ChangePasswordRequest): Promise<{ changed: boolean }> {
  if (CMS_MODE === 'mock') {
    return { changed: true }
  }
  return api<{ changed: boolean }>('/api/me/password', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}
