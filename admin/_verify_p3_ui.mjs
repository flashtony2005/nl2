/**
 * P3.1 / P3.2 / P3.3 端到端验收（后台 UI → H5 契约）。
 *
 * 覆盖分析计划里三条验收：
 *  · P3.1 侧边栏出现「旧导览旅游」入口，且页面能按权限渲染
 *  · P3.2 新建景点 → 地图点选 → 保存 → 3 秒内 /zb/api/web/markers 出现新图钉；
 *         改线路折点 → /zb/api/web/routers 折线点数同步 +1
 *  · P3.3 文章选「旧导览栏目」→ H5 articleCategoryMapping 命中；
 *         景点上传 mp3 → H5 hasAudio/audioCnUrl；媒体库 mp3/mp4 可预览
 *
 * 自包含：自己拉起 turso_local + cms-server + vite dev，跑完清理进程与测试数据。
 * 跑法：cd rust/web && node _verify_p3_ui.mjs
 * 依赖：node_modules 里的 playwright + 本机 Edge（channel: msedge）
 */
import { chromium } from './node_modules/playwright/index.mjs'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(here, '..')                 // rust/
const SERVER = path.join(ROOT, 'server')
const WEB = 'http://127.0.0.1:5188'
const BASE = 'http://127.0.0.1:8088'

const log = []
let failed = 0
const ok = (cond, msg) => { log.push((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) failed++ }
const info = (msg) => log.push('INFO ' + msg)

const procs = []
function kill(p) {
  if (!p || p.killed) return
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' })
    else p.kill('SIGKILL')
  } catch { /* 已退出 */ }
}

async function waitHttp(url, ms, label) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    try { const r = await fetch(url); if (r.ok || r.status === 404) return true } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 400))
  }
  throw new Error(`等待 ${label} 超时：${url}`)
}

async function api(pathname, { method = 'GET', body, token } = {}) {
  const r = await fetch(BASE + pathname, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await r.text()
  let parsed
  try { parsed = JSON.parse(text) } catch { parsed = { raw: text.slice(0, 200) } }
  return { status: r.status, body: parsed }
}

/** 统一取列表：H5 兼容层直接返回数组，后台 CRUD 返回 {ok,data}。 */
const rows = (res) => (Array.isArray(res.body) ? res.body : res.body?.data ?? [])
/** 统一取对象。 */
const obj = (res) => (Array.isArray(res.body) ? res.body[0] : res.body?.data ?? res.body)

async function until(fn, ms, label) {
  const t0 = Date.now()
  let last
  while (Date.now() - t0 < ms) {
    last = await fn()
    if (last) return last
    await new Promise((r) => setTimeout(r, 400))
  }
  throw new Error(`等待 ${label} 超时（${ms}ms）`)
}

const MP3 = path.join(ROOT, '..', 'zbfiles', 'Upload', 'Music', '20210929', 'b88d4fbe372b5288a9f5e42efef50bfa.mp3')
// 视频用现造字节：zbfiles 里唯一的 mp4 是未引用资源，P4.1 已清理；H5 也不播视频。
// 这样只验证「上传 → type=video → 媒体库可筛选/渲染」，海报抽帧需要真视频，另行说明。
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'zb-e2e-'))
const MP4 = path.join(TMP, 'e2e-demo.mp4')
fs.writeFileSync(MP4, Buffer.alloc(64 * 1024, 7))
const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, '')
const TITLE = `E2E 验收景点 ${stamp}`
const created = { content: null, media: [], article: null, map: null, files: [] }

let browser
let token = ''

try {
  // ── 拉起服务 ─────────────────────────────────────────────
  procs.push(spawn('python', ['-u', 'turso_local.py'], {
    cwd: SERVER, stdio: 'ignore',
    env: { ...process.env, TURSO_LOCAL_DB: path.join(SERVER, 'cms.db') },
  }))
  // turso_local 只认 POST /v2/pipeline，GET 根路径返回 404 —— 404 也算起来了
  await waitHttp('http://127.0.0.1:8081/', 20000, 'turso_local')
  procs.push(spawn(path.join(SERVER, 'target', 'debug', 'cms-server.exe'), [], { cwd: SERVER, stdio: 'ignore' }))
  await waitHttp(BASE + '/zb/api/web/health', 40000, 'cms-server')
  // vite 8 默认 listen 在 localhost（Node 下常解析到 ::1），显式钉死 IPv4，
  // 否则下面用 127.0.0.1 探活会「端口没起来」的假象。
  const viteLog = path.join(os.tmpdir(), 'zb-p3-vite.log')
  const viteOut = fs.openSync(viteLog, 'w')
  procs.push(spawn('npm', ['run', 'dev', '--', '--host', '127.0.0.1'], {
    cwd: here, stdio: ['ignore', viteOut, viteOut], shell: true,
  }))
  try {
    await waitHttp(WEB + '/', 120000, 'vite dev')
  } catch (e) {
    info('vite 日志：' + fs.readFileSync(viteLog, 'utf8').slice(-600))
    throw e
  }

  token = obj(await api('/api/auth/login', { method: 'POST', body: { username: 'owner', password: 'demo1234' } })).token
  ok(!!token, '登录拿到 token')

  const user = {
    id: 1, username: 'owner', nickname: 'owner', email: '', role: 'owner',
    tenant_id: 1, status: 1, mustChangePassword: false, created_at: '', updated_at: '',
  }

  browser = await chromium.launch({ channel: 'msedge', args: ['--no-proxy-server'] })
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } })
  await ctx.addInitScript(([tk, u]) => {
    try {
      localStorage.setItem('auth_token', tk)
      localStorage.setItem('auth-store', JSON.stringify({
        state: { token: tk, user: u, isAuthenticated: true }, version: 0,
      }))
    } catch { /* 忽略 */ }
  }, [token, user])
  const page = await ctx.newPage()

  // ── P3.1 导航 ────────────────────────────────────────────
  await page.goto(WEB + '/zuobu/content', { waitUntil: 'domcontentloaded' })
  await page.getByPlaceholder('搜索内容…').waitFor({ timeout: 30000 })
  info('后台内容页已渲染')
  // 2026-11-06 21:10 起预约模块已清掉，旧导览旅游只剩 4 个入口
  for (const label of ['内容管理', '导览地图', '频道', '栏目']) {
    const n = await page.getByText(label, { exact: true }).count()
    ok(n > 0, `侧边栏入口：${label}`)
  }
  ok((await page.getByText('预约', { exact: true }).count()) === 0, '预约入口已下线')

  // ── P3.2 新建景点 + 地图点选 ─────────────────────────────
  const routesBefore = rows(await api('/zb/api/web/routers'))
  const markersBefore = rows(await api('/zb/api/web/markers'))

  await page.getByRole('button', { name: /^景点/ }).first().click()
  await page.getByRole('button', { name: /新建景点/ }).click()
  const modal = page.locator('div.fixed.inset-0').last()
  await modal.getByRole('heading', { name: /新建景点/ }).waitFor({ timeout: 10000 })

  const titleInput = modal.locator('input[placeholder*="例如："]').first()
  await titleInput.fill(TITLE)

  // 状态改成已发布（找不到就跳过：H5 目前不按 status 过滤）
  try {
    const st = modal.locator('select').filter({ hasText: '已发布' }).first()
    if (await st.count()) await st.selectOption('published')
  } catch { info('status 选择器未命中，保持默认') }

  const latIn = modal.locator('input[placeholder="纬度"]').first()
  const lngIn = modal.locator('input[placeholder="经度"]').first()
  const lat0 = await latIn.inputValue()
  const lng0 = await lngIn.inputValue()
  const map = modal.locator('svg[style*="crosshair"]').first()
  await map.scrollIntoViewIfNeeded()
  await map.click({ position: { x: 210, y: 150 } })
  await page.waitForTimeout(300)
  const lat1 = await latIn.inputValue()
  const lng1 = await lngIn.inputValue()
  ok(lat0 !== lat1 || lng0 !== lng1, `地图点选改变坐标 (${lat0},${lng0}) → (${lat1},${lng1})`)

  await modal.getByRole('button', { name: '保存' }).click()
  await modal.waitFor({ state: 'detached', timeout: 20000 }).catch(() => {})
  info('景点已保存，等 H5 契约（dataset 缓存 3s）')
  const newMarker = await until(async () => {
    const list = rows(await api('/zb/api/web/markers'))
    return list.find((m) => m.name === TITLE)
  }, 15000, 'H5 出现新景点')
  created.content = newMarker.id
  created.title = TITLE
  ok(true, `H5 markers 出现新景点：id=${newMarker.id} 名称=${newMarker.name}`)
  ok(Math.abs(Number(newMarker.lat) - Number(lat1)) < 1e-5 && Math.abs(Number(newMarker.lng) - Number(lng1)) < 1e-5,
    `H5 坐标与点选一致：(${newMarker.lat},${newMarker.lng})`)
  ok(markersBefore.length + 1 === rows(await api('/zb/api/web/markers')).length, '景点数量 +1')

  // status 口径：草稿必须从 H5 消失，改回已发布必须重新出现
  const artRow = rows(await api('/api/articles', { token })).find((a) => a.title === TITLE)
  ok(!!artRow, '后台列表能回查到刚建的景点')
  await api('/api/articles/' + artRow.id, { method: 'PUT', token, body: { status: 'draft' } })
  const gone = await until(async () =>
    rows(await api('/zb/api/web/markers')).some((m) => m.name === TITLE) ? null : true, 15000, '草稿从 H5 消失')
  ok(gone, '状态改草稿 → H5 隐藏该景点')
  await api('/api/articles/' + artRow.id, { method: 'PUT', token, body: { status: 'published' } })
  const backAgain = await until(async () =>
    rows(await api('/zb/api/web/markers')).find((m) => m.name === TITLE), 15000, '改回已发布后重新出现')
  ok(!!backAgain, '状态改回已发布 → H5 重新出现')

  // ── P3.2 线路折点 → H5 折线 ──────────────────────────────
  await page.getByRole('button', { name: /^线路/ }).first().click()
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: '编辑' }).first().click()
  const rmodal = page.locator('div.fixed.inset-0').last()
  // 用折点提示文本当「已打开」的信号：弹窗可能滚到下半屏，heading 不在视口内
  await rmodal.getByText(/当前 \d+ 个/).first().waitFor({ timeout: 15000 })
  const hintBefore = await rmodal.getByText(/当前 \d+ 个/).first().textContent()
  const nBefore = Number((hintBefore || '').match(/当前 (\d+) 个/)?.[1] ?? -1)
  const rmap = rmodal.locator('svg[style*="crosshair"]').first()
  await rmap.scrollIntoViewIfNeeded()
  await rmap.click({ position: { x: 240, y: 180 } })
  await page.waitForTimeout(300)
  const hintAfter = await rmodal.getByText(/当前 \d+ 个/).first().textContent()
  const nAfter = Number((hintAfter || '').match(/当前 (\d+) 个/)?.[1] ?? -1)
  ok(nAfter === nBefore + 1, `折点追加：${nBefore} → ${nAfter}`)
  await rmodal.getByRole('button', { name: '保存' }).click()
  await rmodal.waitFor({ state: 'detached', timeout: 20000 }).catch(() => {})
  const routesAfter = await until(async () => {
    const r = rows(await api('/zb/api/web/routers'))
    const before = routesBefore.map((x) => (x.points ?? []).length)
    const after = r.map((x) => (x.points ?? []).length)
    return after.some((n, i) => n === (before[i] ?? 0) + 1) ? r : null
  }, 15000, 'H5 折线点数 +1')
  ok(!!routesAfter, 'H5 routes 折线点数同步 +1')

  // 把刚才加的测试点撤掉：重开编辑 → 撤销上一点 → 保存（走 UI，不直接改库）
  await page.getByRole('button', { name: '编辑' }).first().click()
  const rmodal2 = page.locator('div.fixed.inset-0').last()
  await rmodal2.getByText(/当前 \d+ 个/).first().waitFor({ timeout: 15000 })
  await rmodal2.getByRole('button', { name: '撤销上一点' }).click()
  await rmodal2.getByRole('button', { name: '保存' }).click()
  await rmodal2.waitFor({ state: 'detached', timeout: 20000 }).catch(() => {})
  const restored = await until(async () => {
    const now = rows(await api('/zb/api/web/routers')).map((x) => (x.points ?? []).length)
    return now.join(',') === routesBefore.map((x) => (x.points ?? []).length).join(',') ? now : null
  }, 15000, '折点还原')
  ok(!!restored, '测试折点已撤销，线路回到原始点数')

  // ── P3.3 资讯在「内容管理」里选栏目 → H5 资讯分组 ────────
  // 2026-11-06：文章页已并入内容管理（kind=post 那个 tab），这里不再走 /content/articles。
  const cats = rows(await api('/api/zb-categories', { token }))
  const cid = String(cats[0].id)
  const catTitle = cats[0].title
  await page.goto(WEB + '/zuobu/content', { waitUntil: 'domcontentloaded' })
  await page.getByPlaceholder('搜索内容…').waitFor({ timeout: 20000 })
  await page.getByRole('button', { name: /^资讯/ }).first().click()
  await page.waitForTimeout(500)
  await page.getByRole('button', { name: /新建资讯/ }).click()
  const amodal = page.locator('div.fixed.inset-0').last()
  await amodal.locator('input[placeholder*="例如："]').first().waitFor({ timeout: 15000 })
  // SchemaForm 的 label 与控件是兄弟节点（不像旧文章页把 input 包在 label 里），
  // 所以按「label 文本 → 紧随其后的控件」定位。
  const byLabel = (text, tag) =>
    amodal.locator(`xpath=.//label[contains(., "${text}")]/following-sibling::${tag}[1]`).first()
  const aTitle = `E2E 栏目资讯 ${stamp}`
  await byLabel('标题', 'input').fill(aTitle)
  // 状态默认是草稿，而 H5 只投影已发布 —— 表单里显式选「已发布」
  await byLabel('状态', 'select').selectOption('published')
  const catSel = byLabel('旧导览栏目', 'select')
  ok(await catSel.count() > 0, '资讯表单出现「旧导览栏目」选择器')
  await catSel.selectOption({ label: catTitle })
  // 文章属性（原「文章」页的字段）都应在同一张表单里
  for (const label of ['Slug', '发布时间', 'SEO 标题', 'SEO 描述', '可见性']) {
    const n = await amodal.locator('label', { hasText: label }).count()
    ok(n > 0, `资讯表单含文章属性：${label}`)
  }
  await amodal.getByRole('button', { name: '保存' }).click()
  await amodal.waitFor({ state: 'detached', timeout: 25000 }).catch(() => {})
  const artHit = await until(async () => {
    const list = rows(await api('/zb/api/web/articleCategoryMapping/' + cid))
    return list.find((x) => x.title === aTitle)
  }, 15000, 'H5 资讯分组命中新文章')
  ok(!!artHit, `H5 栏目「${catTitle}」命中：${aTitle}（placeholder=${artHit.placeholder}）`)
  created.article = artHit.id
  created.articleTitle = aTitle

  // ── P3.3 景点讲解音频上传 ────────────────────────────────
  await page.goto(WEB + '/zuobu/content', { waitUntil: 'domcontentloaded' })
  await page.getByPlaceholder('搜索内容…').waitFor({ timeout: 20000 })
  await page.getByRole('button', { name: /^景点/ }).first().click()
  await page.getByPlaceholder('搜索内容…').fill(TITLE)
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: '编辑' }).first().click()
  const emodal = page.locator('div.fixed.inset-0').last()
  // 上传框本体是 display:none 的隐藏 input，只能等 attached；用它等不到「弹窗已开」
  await emodal.locator('input[placeholder*="例如："]').first().waitFor({ timeout: 15000 })
  const fileInput = emodal.locator('input[type="file"][accept*=".mp3"]').first()
  await fileInput.waitFor({ state: 'attached', timeout: 10000 })
  ok(await fileInput.count() > 0, '景点编辑器有讲解音频上传控件')
  await fileInput.setInputFiles(MP3)
  await emodal.locator('audio').first().waitFor({ timeout: 60000 })
  const audioSrc = await emodal.locator('audio').first().getAttribute('src')
  ok(!!audioSrc && /\.mp3(\?|$)/.test(audioSrc), `上传回填并内嵌试听：${audioSrc}`)
  created.files.push(audioSrc)
  await emodal.getByRole('button', { name: '保存' }).click()
  await emodal.waitFor({ state: 'detached', timeout: 20000 }).catch(() => {})
  const withAudio = await until(async () => {
    const list = rows(await api('/zb/api/web/markers'))
    const m = list.find((x) => x.name === TITLE)
    return m && m.hasAudio ? m : null
  }, 15000, 'H5 讲解音频字段')
  ok(withAudio.hasAudio === true && /\.mp3$/.test(withAudio.audioCnUrl || ''),
    `H5 hasAudio=true audioCnUrl=${withAudio.audioCnUrl}`)

  // H5 页面「语音讲解」按钮应可点（真播放在移动端，这里验入口不置灰）
  const h5 = await ctx.newPage()
  await h5.goto(BASE + '/h5/index.html#/poi/' + newMarker.id, { waitUntil: 'domcontentloaded' })
  const audioBtn = h5.locator('#btnAudio')
  await audioBtn.waitFor({ timeout: 20000 })
  const disabled = await audioBtn.isDisabled()
  ok(!disabled, 'H5 景点页「语音讲解」可用（未置灰）')
  await h5.close()

  // ── P3.3 媒体库音视频 ───────────────────────────────────
  await page.goto(WEB + '/content/media', { waitUntil: 'domcontentloaded' })
  await page.getByText('图片、讲解音频、视频与文档素材').first().waitFor({ timeout: 20000 })
  const mediaInput = page.locator('input[type="file"]').first()
  ok((await mediaInput.getAttribute('accept') || '').includes('audio/*'), '媒体库 accept 含 audio/*')
  const mediaBefore = rows(await api('/api/media', { token }))
  await mediaInput.setInputFiles([MP3, MP4])
  const added = await until(async () => {
    const m = rows(await api('/api/media', { token }))
    return m.length - mediaBefore.length >= 2 ? m : null
  }, 60000, '两条媒体记录入库')
  const audioRec = added.find((x) => x.type === 'audio' && /\.mp3$/.test(x.url))
  const videoRec = added.find((x) => x.type === 'video' && /\.mp4$/.test(x.url))
  ok(!!audioRec, `媒体库识别 audio：${audioRec?.url}`)
  ok(!!videoRec, `媒体库识别 video：${videoRec?.url}`)
  if (audioRec) { created.media.push(audioRec.id); created.files.push(audioRec.url) }
  if (videoRec) { created.media.push(videoRec.id); created.files.push(videoRec.url) }
  if (videoRec?.thumbnail) {
    ok(true, `mp4 首帧 poster 已抽：${String(videoRec.thumbnail).slice(0, 32)}…`)
  } else {
    info('合成视频字节无法解码，poster 为空（真实 mp4 的抽帧在 P4.1 之前已用 12MB 素材验证过）')
  }

  // 分段筛选：点「音频」应只留音频
  await page.getByRole('button', { name: '音频' }).first().click()
  await page.waitForTimeout(600)
  const audioCards = await page.locator('audio').count()
  ok(audioCards > 0, `按音频筛选后出现 ${audioCards} 个内联播放器`)
} catch (e) {
  failed++
  log.push('FAIL 异常：' + (e && e.message ? e.message : String(e)))
  if (browser) {
    try {
      const pages = browser.contexts()[0]?.pages() ?? []
      const p = pages[pages.length - 1]
      if (p) {
        const shot = path.join(os.tmpdir(), `zb-p3-fail-${Date.now()}.png`)
        await p.screenshot({ path: shot, fullPage: false })
        log.push('INFO 失败截图：' + shot)
      }
    } catch { /* 忽略 */ }
  }
} finally {
  // ── 清理测试数据与进程 ─────────────────────────────────
  try {
    // 文章保存时后台会顺手写一条 zb_article_category，删除文章不会级联，
    // 这里按 articleId 把映射一并清掉，避免 H5 分组残留指向已删文章
    if (created.article) {
      for (const m of rows(await api('/api/zb-article-category', { token }))) {
        if (String(m.articleId) === String(created.article)) {
          await api('/api/zb-article-category/' + m.id, { method: 'DELETE', token })
        }
      }
    }
    if (created.map) await api('/api/zb-article-category/' + created.map, { method: 'DELETE', token })
    if (created.article) await api('/api/articles/' + created.article, { method: 'DELETE', token })
    // H5 的景点 id 是投影后的数字（stable_id），删不了；按标题回查后台 uuid 再删
    if (created.articleTitle) {
      for (const a of rows(await api('/api/articles', { token }))) {
        if (a.title === created.articleTitle) await api('/api/articles/' + a.id, { method: 'DELETE', token })
      }
    }
    if (created.title) {
      for (const a of rows(await api('/api/articles', { token }))) {
        if (a.title === created.title) await api('/api/articles/' + a.id, { method: 'DELETE', token })
      }
    }
    for (const id of created.media) await api('/api/media/' + id, { method: 'DELETE', token })
  } catch { /* 清理失败不覆盖主结论 */ }
  for (const url of created.files) {
    try { fs.unlinkSync(path.join(SERVER, 'uploads', String(url).replace(/^.*\//, ''))) } catch { /* 已删 */ }
  }
  try { await browser?.close() } catch { /* 忽略 */ }
  for (const p of procs.reverse()) kill(p)
  try { fs.rmSync(TMP, { recursive: true, force: true }) } catch { /* 忽略 */ }

  console.log(log.join('\n'))
  console.log(failed ? `\n${failed} 项失败` : '\nALL CHECKS PASSED')
  process.exit(failed ? 1 : 0)
}
