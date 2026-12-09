/**
 * P2：后台 API Key 管理 UI 端到端回归（打真实后端，不 mock）。
 *
 * 跑法：node _verify_p2_ui.mjs [webBase] [apiBase]
 * 前置：cms-server 已启动（默认 8088/5188 同源），web/dist 为最新构建。
 *
 * 覆盖：Owner 可见 tab、scope 目录来自后端且 settings.write 默认不勾、
 * 创建后明文只出现一次、关闭后面板/DOM 无明文、列表无明文与 hash、
 * 轮换后旧 key 立即 401、撤销后状态变更，末尾清理全部测试 key。
 */
import { chromium } from './node_modules/playwright/index.mjs'

const WEB = process.argv[2] || 'http://127.0.0.1:8088'
const API = process.argv[3] || WEB
let failed = 0
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) failed++ }

const login = await fetch(API + '/api/auth/login', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'owner', password: 'demo1234' }),
}).then((r) => r.json())
const jwt = login.data?.token ?? login.token
if (!jwt) throw new Error('登录失败：' + JSON.stringify(login))

const authHeaders = { authorization: 'Bearer ' + jwt, 'content-type': 'application/json' }
const api = async (path, init = {}) => {
  const r = await fetch(API + path, { ...init, headers: { ...authHeaders, ...(init.headers || {}) } })
  return { status: r.status, body: await r.json().catch(() => ({})) }
}

const NAME = 'p2-verify-' + Date.now().toString(36)
const createdIds = []

const browser = await chromium.launch({ channel: 'msedge', args: ['--no-proxy-server'] })
const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } })
await ctx.addInitScript(([tk]) => {
  localStorage.setItem('auth_token', tk)
  localStorage.setItem('auth-store', JSON.stringify({
    state: {
      token: tk, isAuthenticated: true,
      user: { id: 1, username: 'owner', nickname: 'owner', email: '', role: 'owner', tenant_id: 1, status: 1 },
    }, version: 0,
  }))
}, [jwt])
const page = await ctx.newPage()
page.on('dialog', (d) => d.accept())

try {
  console.log('WEB =', WEB, ' API =', API)
  await page.goto(WEB + '/settings', { waitUntil: 'domcontentloaded' })
  const tab = page.getByRole('button', { name: 'API Key' })
  await tab.waitFor({ timeout: 30000 })
  ok(await tab.isVisible(), 'Owner 在设置页可见「API Key」第 4 个 tab')
  await tab.click()
  const section = page.getByTestId('apiKeysSection')
  await section.waitFor({ timeout: 15000 })
  ok(await section.isVisible(), 'Key 管理面板渲染')

  // 打开创建表单：scope 目录来自后端，不手写镜像
  await page.getByTestId('btnCreateApiKey').click()
  await page.getByTestId('formCreateApiKey').waitFor()
  const scopeBoxes = page.locator('[data-testid^="scope-"]')
  await scopeBoxes.first().waitFor({ timeout: 15000 })
  ok((await scopeBoxes.count()) === 6, `scope 目录 6 项（实际 ${await scopeBoxes.count()}）`)
  ok(await page.getByTestId('scope-content.read').isChecked(), 'content.read 默认勾选')
  ok(await page.getByTestId('scope-content.write').isChecked(), 'content.write 默认勾选')
  ok(!(await page.getByTestId('scope-settings.write').isChecked()), 'settings.write 默认不勾选（最小权限）')

  // 创建
  await page.getByTestId('inputApiKeyName').fill(NAME)
  await page.getByTestId('selectExpiry').selectOption('7')
  ok((await page.getByTestId('selectExpiry').inputValue()) === '7', '有效期可选 7 天')
  await page.getByTestId('btnSubmitApiKey').click()
  const oncePanel = page.getByTestId('panelOnceToken')
  await oncePanel.waitFor({ timeout: 15000 })
  const token = (await page.getByTestId('onceTokenText').textContent() || '').trim()
  ok(token.startsWith('zbpat_') && token.length === 55, `明文 key 格式正确（len=${token.length}）`)
  ok((await page.getByTestId('btnCopyToken').count()) === 1, '一次性面板含复制按钮')

  // 列表：只显示 prefix/last4，绝无明文或摘要
  const row = page.locator('[data-testid="apikeyRow"]').filter({ hasText: NAME })
  await row.first().waitFor({ timeout: 10000 })
  ok((await row.count()) >= 1, '列表出现刚创建的 key')
  const rowText = await row.first().innerText()
  ok(rowText.includes('生效中') && !rowText.includes(token), '列表只展示 prefix/状态，无明文')
  ok(!/key_hash|keyHash/i.test(rowText), '列表无 key_hash 字段')

  // 关闭一次性面板后整页 DOM 不再含明文
  await page.getByTestId('btnDismissOnce').click()
  await page.waitForTimeout(250)
  const bodyText = await page.locator('body').innerText()
  ok(!bodyText.includes(token), '关闭一次性面板后页面任何位置都无明文 key')
  ok((await page.getByTestId('panelOnceToken').count()) === 0, '一次性面板已卸载')

  // 用真实 HTTP 验证这把 key 可用且被 scope 约束
  const keyMe = await fetch(API + '/api/user/me', { headers: { authorization: 'Bearer ' + token } }).then(r => r.json())
  ok(keyMe?.data?.authKind === 'key', '新 key 能鉴权（authKind=key）')
  const denied = await fetch(API + '/api/api-keys', { headers: { authorization: 'Bearer ' + token } })
  ok(denied.status === 403, `key 不能管理 key（status=${denied.status}）`)

  // 记录 id 便于清理
  const rowsApi = await api('/api/api-keys')
  for (const r of (rowsApi.body.data || []).filter(r => r.name === NAME)) createdIds.push(r.id)

  // rotate：旧 key 立即 401，页面出现新一次性面板
  await row.first().getByTestId('btnRotate').click()
  await oncePanel.waitFor({ timeout: 15000 })
  const token2 = (await page.getByTestId('onceTokenText').textContent() || '').trim()
  ok(token2.startsWith('zbpat_') && token2 !== token, '轮换签发了一把不同的新 key')
  const oldStatus = (await fetch(API + '/api/user/me', { headers: { authorization: 'Bearer ' + token } })).status
  ok(oldStatus === 401, `轮换后旧 key 立即 401（status=${oldStatus}）`)
  const newStatus = (await fetch(API + '/api/user/me', { headers: { authorization: 'Bearer ' + token2 } })).status
  ok(newStatus === 200, `轮换后新 key 可用（status=${newStatus}）`)
  await page.getByTestId('btnDismissOnce').click()

  const rowsApi2 = await api('/api/api-keys')
  for (const r of (rowsApi2.body.data || []).filter(r => r.name === NAME)) {
    if (!createdIds.includes(r.id)) createdIds.push(r.id)
  }

  // revoke：状态变「已撤销」且 key 立即 401
  const activeRow = page.locator('[data-testid="apikeyRow"]').filter({ hasText: NAME })
    .filter({ has: page.locator('[data-testid="apikeyStatus"]', { hasText: '生效中' }) })
  await activeRow.first().getByTestId('btnRevoke').click()
  await page.waitForTimeout(600)
  const revokedStatus = (await fetch(API + '/api/user/me', { headers: { authorization: 'Bearer ' + token2 } })).status
  ok(revokedStatus === 401, `撤销后 key 立即 401（status=${revokedStatus}）`)
  const anyRevoked = await page.locator('[data-testid="apikeyRow"]').filter({ hasText: NAME })
    .locator('[data-testid="apikeyStatus"]', { hasText: '已撤销' }).count()
  ok(anyRevoked >= 1, '列表状态显示「已撤销」')

  // 其他回归：设置页前 3 个 tab 仍可切换
  await page.getByRole('button', { name: '安全' }).click()
  ok((await page.getByText('修改密码', { exact: true }).count()) >= 1, '安全 tab 无回归')
  await page.getByRole('button', { name: '偏好设置' }).click()
  ok((await page.getByText('主题模式', { exact: true }).count()) >= 1, '偏好 tab 无回归')
} catch (e) {
  console.error('EXCEPTION', e)
  failed++
} finally {
  // 清理：撤销本次产生的所有 key（含 rotate 出来的）
  for (const id of createdIds) {
    await api(`/api/api-keys/${id}/revoke`, { method: 'POST', body: '{}' }).catch(() => {})
  }
  const left = await api('/api/api-keys').catch(() => ({ body: {} }))
  const stillActive = (left.body?.data || []).filter(r => createdIds.includes(r.id) && r.status === 'active')
  ok(stillActive.length === 0, `无遗留 active 测试 key（${stillActive.length}）`)
  await browser.close()
}

console.log(`\n===== P2 API KEY UI: ${failed === 0 ? 'ALL CHECKS PASSED' : failed + ' FAILED'} =====`)
process.exit(failed ? 1 : 0)
