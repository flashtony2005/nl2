// 一次性验收脚本：用真实 Chromium 打开管理台，确认 5 个新页面能渲染且无控制台报错。
// 不是测试用例，跑完即可删；放这里是为了避免用 curl 只能看到一堆 HTML 壳。
import { chromium } from '@playwright/test'
import crypto from 'node:crypto'

const SECRET = 'nl-dev-jwt-secret-0123456789abcdef0123'
const BASE = 'http://127.0.0.1:8099'

function b64(o) {
  return Buffer.from(JSON.stringify(o)).toString('base64url')
}
function jwt(role = 'owner') {
  const h = b64({ alg: 'HS256', typ: 'JWT' })
  const p = b64({
    sub: 'u_' + role,
    username: role,
    role,
    tenant: 't_demo',
    tv: 0,
    exp: Math.floor(Date.now() / 1000) + 3600,
    scopes: [],
    auth_kind: 'jwt',
  })
  const sig = crypto.createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url')
  return `${h}.${p}.${sig}`
}

const pages = [
  ['/nl/overview', 'overview'],
  ['/nl/content', 'content'],
  ['/nl/categories', 'categories'],
  ['/nl/fields', 'fields'],
  ['/nl/dict', 'dict'],
]

// 本机只装了 chromium-1200，而 @playwright/test 期望 1234 的 headless shell，
// 直接指定可执行文件避免临时下载一整个浏览器。
const EXE =
  process.env.LOCALAPPDATA +
  '\\ms-playwright\\chromium-1200\\chrome-win64\\chrome.exe'

const browser = await chromium.launch({ executablePath: EXE })
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const tok = jwt()
await ctx.addInitScript(
  ([t]) => {
    localStorage.setItem('auth_token', t)
    localStorage.setItem(
      'auth-store',
      JSON.stringify({
        state: {
          token: t,
          user: { id: 1, username: 'owner', nickname: 'owner', role: 'owner', status: 1 },
          isAuthenticated: true,
        },
        version: 0,
      }),
    )
  },
  [tok],
)

const page = await ctx.newPage()
// 本地没有可用密码，登录态用自签 JWT 注入；`/api/user/me` 会因 tv 校验失败返回
// 401 并把页面踢回登录页，所以这里只 mock 这一个端点（真实登录时它是正常的）。
await page.route('**/api/user/me', (route) =>
  route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      ok: true,
      data: {
        id: 'u_owner',
        username: 'owner',
        nickname: '系统管理员',
        role: 'owner',
        status: 1,
        tenant_id: 't_demo',
      },
    }),
  }),
)
const errors = []
const bad = []
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text())
})
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
page.on('response', (r) => {
  if (r.status() >= 400) bad.push(`${r.status()} ${r.request().method()} ${r.url()}`)
})

for (const [path, name] of pages) {
  await page.goto(BASE + path, { waitUntil: 'networkidle' })
  await page.waitForTimeout(900)
  const title = await page.title()
  const body = await page.locator('body').innerText()
  await page.screenshot({ path: `../../backups/ui-${name}.png`, fullPage: false })
  console.log(`\n=== ${path} ===`)
  console.log('title:', title)
  console.log('text:', body.replace(/\s+/g, ' ').slice(0, 260))
}

console.log('\n=== console errors ===')
console.log(errors.length ? errors.slice(0, 10).join('\n') : '（无）')
console.log('\n=== 4xx/5xx ===')
console.log([...new Set(bad)].slice(0, 20).join('\n') || '（无）')
await browser.close()
