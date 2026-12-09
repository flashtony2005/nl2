/**
 * 编辑器工作台回归（只读，不写库）：层级、分节、常驻头尾、必填校验、
 * 快捷键、脏状态离开确认、窄屏布局、生产/开发两套静态资源一致性。
 *
 * 跑法：node _verify_editor.mjs [webBase]
 * 依赖已启动的 8088 api 与 5188 dev（或传 8088 验证生产 dist）。
 */
import { chromium } from './node_modules/playwright/index.mjs'

const BASE = 'http://127.0.0.1:8088'
const WEB = process.argv[2] || 'http://127.0.0.1:5188'
let failed = 0
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) failed++ }

const login = await fetch(BASE + '/api/auth/login', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'owner', password: 'demo1234' }),
}).then((r) => r.json())
const token = login.token ?? login.data?.token
if (!token) throw new Error('登录失败：' + JSON.stringify(login))
const user = {
  id: 1, username: 'owner', nickname: 'owner', email: '', role: 'owner',
  tenant_id: 1, status: 1, mustChangePassword: false, created_at: '', updated_at: '',
}
const browser = await chromium.launch({ channel: 'msedge', args: ['--no-proxy-server'] })
const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } })
await ctx.addInitScript(([tk, u]) => {
  localStorage.setItem('auth_token', tk)
  localStorage.setItem('auth-store', JSON.stringify({
    state: { token: tk, user: u, isAuthenticated: true }, version: 0,
  }))
}, [token, user])
const page = await ctx.newPage()

const openEditor = async () => {
  await page.goto(WEB + '/zuobu/content', { waitUntil: 'domcontentloaded' })
  await page.getByPlaceholder('搜索内容…').waitFor({ timeout: 30000 })
  await page.getByRole('button', { name: /^景点/ }).first().click()
  await page.waitForTimeout(400)
  await page.getByRole('button', { name: /新建景点/ }).click()
  const m = page.locator('div.fixed.inset-0').last()
  await m.getByRole('heading', { name: /新建景点/ }).waitFor({ timeout: 15000 })
  return m
}

try {
  console.log('WEB =', WEB)
  const modal = await openEditor()

  // 1. 层级：弹窗挂到 body，头部在最上层，不再被站点页头/侧栏压住
  const z = await modal.evaluate((el) => getComputedStyle(el).zIndex)
  ok(Number(z) >= 200, `遮罩 z-index=${z}（旧版 50 会被页头盖住）`)
  const topHit = await page.evaluate(() => {
    const h = document.querySelector('header.ed-head')
    if (!h) return 'no header'
    const r = h.getBoundingClientRect()
    const e = document.elementFromPoint(r.x + r.width / 2, r.y + 20)
    return e ? String(e.className) : 'null'
  })
  ok(/ed-head|ed-title|ed-eyebrow/.test(topHit), `头部区域最上层命中：${topHit}`)
  ok(await modal.locator('footer.ed-foot').isVisible(), '底部操作栏常驻可见')
  ok(await modal.locator('footer.ed-foot').getByRole('button', { name: '保存' }).isVisible(), '保存按钮无需滚动即可点击')

  // 2. 分节由 schema 驱动，不写死 kind
  const sections = await modal.locator('.ed-section-title').allTextContents()
  ok(sections.length >= 4 && sections.includes('内容') && sections.includes('发布与属性')
    && sections.includes('媒体与位置') && sections.includes('展示与属性'),
    `分节：${sections.join(' / ')}`)
  ok((await modal.locator('.ed-field').count()) >= 15, `字段全部渲染：${await modal.locator('.ed-field').count()} 个`)

  // 3. 必填校验：Ctrl+S 触发，错误常驻可见且标红定位（不写库）
  await page.keyboard.press('Control+s')
  await modal.locator('.ed-error').waitFor({ timeout: 5000 })
  const errText = await modal.locator('.ed-error').innerText()
  ok(errText.includes('名称'), `⌘/Ctrl+S 触发必填校验：${errText.split('\n')[0]}`)
  ok(await modal.locator('#ed-field-title.is-invalid').count() === 1, '未通过的字段被标红并带定位 id')
  await modal.getByRole('button', { name: '保存' }).click()
  await modal.locator('.ed-error').waitFor({ timeout: 5000 })
  ok(await modal.locator('#ed-field-title.is-invalid').count() === 1, '点击保存同样走通用校验')

  // 4. 脏状态：改动后出现「未保存」，点关闭先确认
  const titleInput = modal.locator('input[placeholder*="例如："]').first()
  await titleInput.fill('临时输入（不保存）')
  ok(await modal.locator('.ed-dirty').isVisible(), '改动后头部出现「未保存」')
  await modal.getByRole('button', { name: '关闭' }).click()
  ok(await modal.locator('.ed-confirm').isVisible(), '有改动时关闭先弹离开确认')
  await modal.getByRole('button', { name: '继续编辑' }).click()
  ok(await modal.locator('.ed-confirm').count() === 0, '「继续编辑」留在表单里')

  // 5. 恢复原值后 Esc 直接关闭（无残留脏状态）
  await titleInput.fill('')
  await page.keyboard.press('Escape')
  await modal.waitFor({ state: 'detached', timeout: 5000 })
  ok(true, '内容回到初始值后 Esc 直接关闭弹窗')

  // 6. 窄屏：单列、头尾仍常驻
  const m2 = await openEditor()
  await page.setViewportSize({ width: 640, height: 880 })
  await page.waitForTimeout(250)
  const cols = await m2.locator('.ed-body').evaluate((el) => getComputedStyle(el).gridTemplateColumns)
  ok(!cols.includes(' '), `窄屏单列布局：${cols}`)
  ok(await m2.locator('header.ed-head').isVisible() && await m2.locator('footer.ed-foot').isVisible(),
    '窄屏下头部与保存栏仍常驻')

  console.log(failed === 0 ? '\nALL CHECKS PASSED' : `\n${failed} CHECK(S) FAILED`)
} catch (e) {
  console.error('ERROR', e.message)
  failed++
} finally {
  await browser.close()
}
process.exit(failed === 0 ? 0 : 1)
