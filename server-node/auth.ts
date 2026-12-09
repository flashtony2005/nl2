import crypto from 'node:crypto'

export interface TokenPayload {
  sub: string
  username: string
  role: string
  exp: number
}

const DEFAULT_SECRET = process.env.JWT_SECRET || 'nl2-local-dev-secret-key'

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4)
  return Buffer.from(padded, 'base64').toString('utf8')
}

export function signToken(
  payload: Omit<TokenPayload, 'exp'>,
  ttlSeconds = 60 * 60 * 24 * 7,
  secret = DEFAULT_SECRET,
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const fullPayload: TokenPayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  }
  const body = base64UrlEncode(JSON.stringify(fullPayload))
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest()
  return `${header}.${body}.${base64UrlEncode(sig)}`
}

export function verifyToken(token: string, secret = DEFAULT_SECRET): TokenPayload | null {
  const parts = token.split('.')
  if (parts.length !== 3) return null
  const [header, body, sig] = parts
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest(),
  )
  const sigBuf = Buffer.from(sig)
  const expBuf = Buffer.from(expectedSig)
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null
  }
  try {
    const parsed = JSON.parse(base64UrlDecode(body)) as TokenPayload
    if (!parsed.sub || !parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

export function permissionsForRole(role: string): string[] {
  if (role === 'owner' || role === 'admin') {
    return ['*']
  }
  if (role === 'editor') {
    return [
      'content.articles.view',
      'content.articles.create',
      'content.articles.update',
      'content.articles.delete',
      'content.media.view',
      'content.media.upload',
      'nl.markers.view',
      'nl.markers.create',
      'nl.markers.update',
      'nl.categories.view',
      'nl.categories.create',
      'nl.categories.update',
      'nl.settings.view',
      'nl.settings.update',
      'team.users.view',
      'team.roles.view',
    ]
  }
  return [
    'content.articles.view',
    'content.media.view',
    'nl.markers.view',
    'nl.categories.view',
    'nl.settings.view',
    'team.users.view',
    'team.roles.view',
  ]
}
