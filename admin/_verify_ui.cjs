/**
 * P3 UI 验证：起完整栈 → 登录 → 逐个打开旧导览后台页面 → 截图 + 收集报错。
 * 用法：node _verify_ui.cjs
 */
const { chromium } = require('playwright')
const { spawn } = require('child_process')
const path = require('path')
const fs = require('fs')

const SERVER = 'F:/project/zb/rust/server'
const SHOT = 'F:/project/zb/docs/shots'
fs.mkdirSync(SHOT, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const env = { ...process.env, TURSO_LOCAL_DB: path.join(SERVER, 'cms.db') }
  const py = spawn('python', ['-u', 'turso_local.py'], { cwd: SERVER, env, stdio: 'ignore' })
  await sleep(3000)
  const srv = spawn(path.join(SERVER, 'target/debug/cms-server.exe'), [], { cwd: SERVER, stdio: 'ignore' })
  await sleep(9000)

  const browser = await chromium.launch({
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true,
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const errors = []
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 200))
  })

  const report = []
  try {
    // 登录：直接打 API 拿 token，避免依赖登录页选择器
    const res = await page.request.post('http://127.0.0.1:8088/api/auth/login', {
      data: { username: 'owner', password: 'demo1234' },
    })
    const body = await res.json()
    const token = body?.data?.token || body?.token
    report.push(`login status=${res.status()} token=${token ? 'ok' : 'MISSING'}`)
    if (!token) throw new Error('登录失败：' + JSON.stringify(body).slice(0, 200))

    await page.goto('http://127.0.0.1:8088/login')
    await page.evaluate((t) => localStorage.setItem('auth_token', t), token)

    const pages = [
      ['/zuobu/content', 'zuobu_content'],
      ['/zuobu/map', 'zuobu_map'],
      ['/zuobu/channels', 'zuobu_channels'],
      ['/zuobu/categories', 'zuobu_categories'],
      ['/zuobu/reservations', 'zuobu_reservations'],
      ['/content/articles', 'content_articles'],
    ]
    for (const [url, name] of pages) {
      const before = errors.length
      await page.goto('http://127.0.0.1:8088' + url, { waitUntil: 'networkidle' })
      await sleep(1200)
      await page.screenshot({ path: `${SHOT}/${name}.png`, fullPage: false })
      const text = await page.evaluate(() => document.body.innerText.slice(0, 260).replace(/\s+/g, ' '))
      report.push(`${url} -> ${page.url().replace('http://127.0.0.1:8088', '')} | ${text.slice(0, 150)}`)
      if (errors.length > before) report.push(`  !! 新报错 ${errors.slice(before).join(' | ').slice(0, 300)}`)
    }

    // 顺手验证内容接口里 kind 的分布（确认统一内容模型生效）
    const arts = await page.request.get('http://127.0.0.1:8088/api/articles?pageSize=200', {
      headers: { Authorization: 'Bearer ' + token },
    })
    const ab = await arts.json()
    const rows = ab?.data ?? []
    const count = {}
    for (const r of rows) count[r.kind ?? 'post'] = (count[r.kind ?? 'post'] ?? 0) + 1
    report.push(`/api/articles 分布: ${JSON.stringify(count)} (total=${ab.total ?? rows.length})`)
  } catch (e) {
    report.push('FAILED: ' + (e && e.message))
  } finally {
    await browser.close()
    srv.kill()
    py.kill()
    await sleep(800)
    try {
      srv.kill('SIGKILL')
      py.kill('SIGKILL')
    } catch {}
  }
  console.log(report.join('\n'))
  if (errors.length) console.log('\n全部控制台报错:\n' + errors.slice(0, 12).join('\n'))
})()
