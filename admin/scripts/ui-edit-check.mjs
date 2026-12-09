// 验收「新建 → 保存 → 删除」整条链路：只靠 curl 验证不了表单渲染与提交。
// 用真实 Chromium 点一遍，最后通过 API 把测试数据删掉，不留脏数据。
import { chromium } from '@playwright/test'
import crypto from 'node:crypto'

const SECRET = 'nl-dev-jwt-secret-0123456789abcdef0123'
const BASE = 'http://127.0.0.1:8099'
const EXE = process.env.LOCALAPPDATA + '\\ms-playwright\\chromium-1200\\chrome-win64\\chrome.exe'

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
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

const TOKEN = jwt()
const browser = await chromium.launch({ executablePath: EXE })
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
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
  [TOKEN],
)
const page = await ctx.newPage()
await page.route('**/api/user/me', (r) =>
  r.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ ok: true, data: { id: 'u_owner', username: 'owner', role: 'owner', status: 1 } }),
  }),
)

const T0 = Date.now()
const ts = () => ((Date.now() - T0) / 1000).toFixed(2) + 's'

const errors = []
page.on('pageerror', (e) => errors.push(e.message))
// 记录列表请求与保存请求的时序：判断「没显示新行」是接口没返回，还是请求早于写入。
page.on('response', async (r) => {
  const u = r.url()
  if (u.includes('/zb/api/v2/course?')) {
    try {
      const j = await r.json()
      console.log(`  ${ts()} [list] count=`, (j.data || []).length)
    } catch {
      /* ignore */
    }
  } else if (u.includes('/zb/api/v2/course/n') && r.request().method() === 'POST') {
    console.log(`  ${ts()} [save]`, r.status())
  }
})

await page.goto(BASE + '/nl/content', { waitUntil: 'networkidle' })
await page.waitForTimeout(800)

// 切到「课程预约」——有分类、价格、地址、规格，字段覆盖最全
await page.getByRole('button', { name: /课程预约/ }).first().click()
await page.waitForTimeout(600)
await page.screenshot({ path: '../../backups/ui-content-course.png' })

await page.getByRole('button', { name: /新建课程预约/ }).click()
await page.waitForTimeout(500)
await page.screenshot({ path: '../../backups/ui-editor.png' })

const title = 'UI 验收课程 ' + Date.now()
await page.locator('[data-field="title"] input').fill(title)

// 分类下拉来自 category 表，选第一个真实选项（跳过「不设置」）
const catSel = page.locator('[data-field="category"] select')
if (await catSel.count()) {
  const vals = await catSel.locator('option').evaluateAll((os) =>
    os.map((o) => o.value).filter(Boolean),
  )
  if (vals.length) await catSel.selectOption(vals[0])
}
const priceInput = page.locator('[data-field="price"] input')
if (await priceInput.count()) await priceInput.fill('188')

await page.getByRole('button', { name: '保存' }).click()
await page.waitForTimeout(1500)
await page.screenshot({ path: '../../backups/ui-saved.png' })

const body = await page.locator('body').innerText()
console.log('保存后列表含新标题:', body.includes(title))
console.log('弹窗是否关闭:', !body.includes('取消'))

// 手动切走再切回，判断「没显示」是缓存问题还是真的没写入
await page.getByRole('button', { name: /首页展示位/ }).first().click()
await page.waitForTimeout(500)
await page.getByRole('button', { name: /课程预约/ }).first().click()
await page.waitForTimeout(1200)
const body2 = await page.locator('body').innerText()
console.log('切回后列表含新标题:', body2.includes(title))
await page.screenshot({ path: '../../backups/ui-saved-retab.png' })

// 清理：按标题找到记录并删除
const list = await fetch(`${BASE}/zb/api/v2/course?all=1&limit=500`, {
  headers: { Authorization: 'Bearer ' + TOKEN },
}).then((r) => r.json())
const hit = (list.data || []).find((x) => x.title === title)
if (hit) {
  const id = hit.legacyId || String(hit._articleId).replace('course_', '')
  const res = await fetch(`${BASE}/zb/api/v2/course/${id}`, {
    method: 'DELETE',
    headers: { Authorization: 'Bearer ' + TOKEN },
  }).then((r) => r.json())
  console.log('清理测试数据:', res)
} else {
  console.log('未找到测试记录（可能保存失败）')
}

console.log('page errors:', errors.length ? errors.join(' | ') : '（无）')
await browser.close()
