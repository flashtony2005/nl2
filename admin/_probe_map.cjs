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
  const browser = await chromium.launch({
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true,
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  try {
    const res = await page.request.post('http://127.0.0.1:8088/api/auth/login', {
      data: { username: 'owner', password: 'demo1234' },
    })
    const token = (await res.json())?.data?.token
    await page.goto('http://127.0.0.1:8088/login')
    await page.evaluate((t) => localStorage.setItem('auth_token', t), token)
    await page.goto('http://127.0.0.1:8088/zuobu/map', { waitUntil: 'networkidle' })
    await sleep(2500)
    const info = await page.evaluate(() => {
      const svgs = [...document.querySelectorAll('svg')].filter((s) => s.querySelector('image'))
      const svg = svgs[0]
      if (!svg) return { found: false }
      const circles = svg.querySelectorAll('circle')
      const texts = svg.querySelectorAll('text')
      const polys = svg.querySelectorAll('polyline')
      return {
        found: true,
        viewBox: svg.getAttribute('viewBox'),
        circles: circles.length,
        texts: texts.length,
        polys: polys.length,
        firstCircle: circles[0]?.outerHTML?.slice(0, 160),
        imgHref: svg.querySelector('image')?.getAttribute('href'),
      }
    })
    console.log(JSON.stringify(info, null, 1))
  } catch (e) {
    console.log('ERR', e.message)
  } finally {
    await browser.close()
    srv.kill(); py.kill(); await sleep(600)
    try { srv.kill('SIGKILL'); py.kill('SIGKILL') } catch {}
  }
})()
