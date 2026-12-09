/**
 * 统计看板回归：先按真实接口算出基准值，再逐项比对页面呈现。
 * 同时拦截请求，确认页面没有再碰旧的 /api/admin/stats 与演示数据。
 *
 * 跑法：node _verify_stats.mjs [webBase] [shotPrefix]
 */
import { chromium } from './node_modules/playwright/index.mjs'
import fs from 'node:fs'

const BASE = 'http://127.0.0.1:8088'
const WEB = process.argv[2] || 'http://127.0.0.1:5188'
const SHOT = process.argv[3] || '.shots/stats'
let failed = 0
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) failed++ }

const j = async (url, init) => {
  const r = await fetch(BASE + url, init)
  return r.json()
}
const login = await j('/api/auth/login', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'owner', password: 'demo1234' }),
})
const token = login.token ?? login.data?.token
if (!token) throw new Error('登录失败')
const H = { authorization: 'Bearer ' + token }
const dataOf = async (p) => (await j(p, { headers: H })).data
const [articles, channels, categories, mappings, markers, routers] = await Promise.all([
  dataOf('/api/articles'), dataOf('/api/zb-channels'), dataOf('/api/zb-categories'),
  dataOf('/api/zb-article-category'),
  j('/zb/api/web/markers'), j('/zb/api/web/routers'),
])
const published = articles.filter((a) => a.status === 'published')
const postLive = published.filter((a) => (a.kind || 'post') === 'post')
const mappedIds = new Set(mappings.map((x) => String(x.articleId)))
const catMapped = postLive.filter((a) => mappedIds.has(String(a.id))).length
const valid = markers.filter((m) => m.validCoord === true).length
const audio = markers.filter((m) => m.hasAudio).length
const photo = markers.filter((m) => !!(m.photo || m.photoList)).length
const noChannel = markers.filter((m) => !(m.channelIds?.length) && !m.channelId).length
const noCover = published.filter((a) => !String(a.featuredImage ?? '').trim()).length
const points = routers.reduce((n, r) => n + (r.points?.length ?? 0), 0)
const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 0)
console.log('WEB =', WEB)
console.log('BASELINE', JSON.stringify({
  all: articles.length, published: published.length, draft: articles.length - published.length,
  markers: markers.length, valid, audio, photo, noChannel, catMapped,
  postLive: postLive.length, points, routers: routers.length,
}))

const browser = await chromium.launch({ channel: 'msedge', args: ['--no-proxy-server'] })
const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } })
const user = {
  id: 1, username: 'owner', nickname: 'owner', email: '', role: 'owner',
  tenant_id: 1, status: 1, mustChangePassword: false, created_at: '', updated_at: '',
}
await ctx.addInitScript(([tk, u]) => {
  localStorage.setItem('auth_token', tk)
  localStorage.setItem('auth-store', JSON.stringify({
    state: { token: tk, user: u, isAuthenticated: true }, version: 0,
  }))
}, [token, user])
const page = await ctx.newPage()
const pageErrors = []
const requested = []
page.on('pageerror', (e) => pageErrors.push(e.message))
page.on('request', (r) => requested.push(r.url()))

try {
  await page.goto(WEB + '/stats', { waitUntil: 'domcontentloaded' })
  await page.locator('.st-grid').waitFor({ timeout: 25000 })
  await page.waitForTimeout(700)

  // 1. 四个 KPI 与真实接口一致
  const kpis = (await page.locator('.at-kpi-value').allTextContents()).map((s) => s.trim())
  ok(JSON.stringify(kpis) === JSON.stringify([String(published.length), String(markers.length), String(valid), String(routers.length)]),
    `KPI = 已发布 ${published.length} / 点位 ${markers.length} / 有效坐标 ${valid} / 游线 ${routers.length}（页面 ${kpis.join(',')}）`)

  // 2. 覆盖率与待补录数字
  const meters = (await page.locator('.st-meter-val').allTextContents()).map((s) => s.replace(/\s+/g, ' '))
  ok(meters[0] === `${valid} / ${markers.length} · ${pct(valid, markers.length)}%`, `坐标覆盖率 ${meters[0]}`)
  ok(meters[2] === `${audio} / ${markers.length} · ${pct(audio, markers.length)}%`, `讲解音频覆盖率 ${meters[2]}`)
  ok(meters[4] === `${catMapped} / ${postLive.length} · ${pct(catMapped, postLive.length)}%`, `栏目归属率 ${meters[4]}`)
  const todos = await page.locator('.st-todo-row').evaluateAll((els) =>
    els.map((e) => ({
      label: e.querySelector('.st-todo-label')?.textContent?.trim(),
      num: e.querySelector('.st-todo-num')?.textContent?.trim(),
    })))
  const todoOf = (label) => todos.find((x) => x.label === label)?.num
  ok(todoOf('草稿待发布') === String(articles.length - published.length), `草稿待发布 = ${articles.length - published.length}`)
  ok(todoOf('坐标待校正') === String(markers.length - valid), `坐标待校正 = ${markers.length - valid}`)
  ok(todoOf('缺讲解音频') === String(markers.length - audio), `缺讲解音频 = ${markers.length - audio}`)
  ok(todoOf('未归属栏目资讯') === String(postLive.length - catMapped), `未归属栏目资讯 = ${postLive.length - catMapped}`)
  ok(todoOf('缺封面内容') === String(noCover), `缺封面内容 = ${noCover}`)
  ok(todoOf('未归类频道点位') === String(noChannel), `未归类频道点位 = ${noChannel}`)

  // 3. 结构键值与趋势图
  const facts = await page.locator('.at-facts dd').allTextContents()
  ok(facts.some((x) => x.includes(`${channels.length} / ${categories.length}`)), `频道 / 栏目 = ${channels.length} / ${categories.length}`)
  ok(facts.some((x) => x.includes(String(points))), `折点 = ${points}`)
  ok(await page.locator('.st-bar-new').count() === 14 && await page.locator('.st-bar-upd').count() === 14,
    '近 14 天趋势为 14 组双色柱（真实时间戳聚合）')

  // 4. 旧模板与演示数据彻底消失
  const text = await page.locator('body').innerText()
  const banned = ['会员', '订单', '收入', '积分', '评论', '热门文章', '48290', '为什么新一代', ' revenueTotal']
  const hits = banned.filter((w) => text.includes(w))
  ok(hits.length === 0, `无旧模板字段（命中：${hits.join('/') || '无'}）`)
  ok(!requested.some((u) => u.includes('/api/admin/stats')), '不再请求旧 /api/admin/stats')
  ok(requested.some((u) => u.includes('/zb/api/web/markers')) && requested.some((u) => u.includes('/zb/api/web/routers')),
    '直接读取 H5 数据契约')
  ok(pageErrors.length === 0, `无页面异常（${pageErrors.slice(0, 2).join(' | ') || '无'}）`)

  fs.mkdirSync(SHOT.replace(/[^/\\]+$/, ''), { recursive: true })
  await page.screenshot({ path: SHOT + '-top.png' })
  await page.screenshot({ path: SHOT + '-full.png', fullPage: true })
  // 页面滚动发生在内部容器，fullPage 只能截到视口；把所有可滚容器推到底再截一张
  await page.evaluate(() => {
    document.querySelectorAll('*').forEach((el) => {
      if (el.scrollHeight > el.clientHeight + 40 && getComputedStyle(el).overflowY !== 'visible') {
        el.scrollTop = el.scrollHeight
      }
    })
  })
  await page.waitForTimeout(350)
  await page.screenshot({ path: SHOT + '-bottom.png' })
  console.log('SHOTS', SHOT + '-top.png', SHOT + '-full.png', SHOT + '-bottom.png')
  console.log(failed === 0 ? '\nALL CHECKS PASSED' : `\n${failed} CHECK(S) FAILED`)
} catch (e) {
  console.error('ERROR', e.message)
  failed++
} finally {
  await browser.close()
}
process.exit(failed === 0 ? 0 : 1)
