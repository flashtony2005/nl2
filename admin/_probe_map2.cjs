const { chromium } = require('playwright')
const { spawn } = require('child_process')
const path = require('path')
const SERVER = 'F:/project/zb/rust/server'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
;(async () => {
  const env = { ...process.env, TURSO_LOCAL_DB: path.join(SERVER, 'cms.db') }
  const py = spawn('python', ['-u', 'turso_local.py'], { cwd: SERVER, env, stdio: 'ignore' })
  await sleep(3000)
  const srv = spawn(path.join(SERVER, 'target/debug/cms-server.exe'), [], { cwd: SERVER, stdio: 'ignore' })
  await sleep(9000)
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  try {
    const res = await page.request.post('http://127.0.0.1:8088/api/auth/login', { data: { username: 'owner', password: 'demo1234' } })
    const token = (await res.json())?.data?.token
    await page.goto('http://127.0.0.1:8088/login')
    await page.evaluate((t) => localStorage.setItem('auth_token', t), token)
    await page.goto('http://127.0.0.1:8088/zuobu/map', { waitUntil: 'networkidle' })
    await sleep(2200)
    const info = await page.evaluate(() => {
      const svg = [...document.querySelectorAll('svg')].find((s) => s.querySelector('image'))
      if (!svg) return { found: false }
      const cs = [...svg.querySelectorAll('circle')]
      const big = cs.filter((c) => Number(c.getAttribute('r')) > 10)
      return {
        found: true,
        vb: svg.getAttribute('viewBox'),
        clientW: svg.clientWidth,
        clientH: svg.clientHeight,
        total: cs.length,
        bigCount: big.length,
        bigSample: big.slice(0, 4).map((c) => ({ r: c.getAttribute('r'), fill: c.getAttribute('fill'), stroke: c.getAttribute('stroke'), sw: c.getAttribute('stroke-width') })),
        smallSample: cs.slice(0, 3).map((c) => ({ r: c.getAttribute('r'), fill: c.getAttribute('fill') })),
      }
    })
    const reds = await page.evaluate(() => {
      const svg = [...document.querySelectorAll('svg')].find((s) => s.querySelector('image'))
      const out = []
      for (const el of svg.querySelectorAll('*')) {
        const f = el.getAttribute('fill') || ''
        const st = el.getAttribute('stroke') || ''
        if (!String(f).includes('b4472f') && !String(st).includes('b4472f')) continue
        const r = el.getAttribute('r')
        if (r && Number(r) < 20 && el.tagName === 'circle') continue
        out.push({ tag: el.tagName, r, fill: f, stroke: st, sw: el.getAttribute('stroke-width'), cls: el.getAttribute('class'), parent: el.parentElement?.tagName })
      }
      return out.slice(0, 12)
    })
    console.log('RED:', JSON.stringify(reds))
    const svgEl = await page.$('svg[viewBox]')
    await page.screenshot({ path: 'F:/project/zb/docs/shots/_map_zoom.png', clip: { x: 470, y: 160, width: 620, height: 560 } })
    console.log('W', info.clientW)
  } catch (e) { console.log('ERR', e.message) } finally {
    await browser.close(); srv.kill(); py.kill(); await sleep(600)
    try { srv.kill('SIGKILL'); py.kill('SIGKILL') } catch {}
  }
})()
