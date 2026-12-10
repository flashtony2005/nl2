import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import express from 'express'
import { renderArticlePreviewHtml, renderH5Html } from './server-node/h5.ts'
import { renderMeritHallHtml, renderMeritMobilePayHtml } from './server-node/merit-page.ts'
import { createApiRouter } from './server-node/routes.ts'
import { createStore } from './server-node/store.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.join(__dirname, 'admin')
const ADMIN_DIST = path.join(ADMIN_ROOT, 'dist')
const PORT = Number(process.env.PORT || 3000)

async function startServer() {
  const app = express()
  const store = createStore()

  // Parse JSON for API requests; keep raw stream intact for multipart /api/upload
  app.use((req, res, next) => {
    if (req.path === '/api/upload') return next()
    return express.json({ limit: '10mb' })(req, res, next)
  })

  app.use(createApiRouter(store))

  // Public H5 mobile app (used directly by visitors and inside /admin/nl/simulator)
  app.use((req, res, next) => {
    if (req.method === 'GET' && req.originalUrl === '/H5') {
      return res.redirect(302, '/H5/')
    }
    return next()
  })
  app.get('/H5/', (_req, res) => {
    res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8' }).send(renderH5Html())
  })
  app.get('/H5/index.html', (_req, res) => {
    res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8' }).send(renderH5Html())
  })
  app.get('/article.html', (_req, res) => {
    res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8' }).send(renderArticlePreviewHtml(store))
  })

  // Public 「弘法利生 / 点灯祈福」 H5 + Indoor Tablet Kiosk + Mobile QR Checkout
  app.get('/merit/assets/buddha_lamp_header.jpg', (_req, res) => {
    res.sendFile(path.join(__dirname, 'src/assets/images/buddha_lamp_header_1796830766237.jpg'))
  })
  app.get('/merit/assets/crimson_scroll_bg.jpg', (_req, res) => {
    res.sendFile(path.join(__dirname, 'src/assets/images/crimson_scroll_bg_1796830764432.jpg'))
  })
  app.use((req, res, next) => {
    if (req.method === 'GET' && req.originalUrl === '/merit') {
      return res.redirect(302, '/merit/')
    }
    return next()
  })
  app.get('/merit/', (_req, res) => {
    res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8' }).send(renderMeritHallHtml(store))
  })
  app.get('/merit/pay/:orderNo', (req, res) => {
    res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8' }).send(renderMeritMobilePayHtml(req.params.orderNo))
  })

  // Convenience redirects for root and /login into the /admin basepath
  app.get('/', (_req, res) => res.redirect(302, '/admin/'))
  app.get('/login', (_req, res) => res.redirect(302, '/admin/login'))
  app.use((req, res, next) => {
    if (req.method === 'GET' && req.originalUrl === '/admin') {
      return res.redirect(302, '/admin/')
    }
    return next()
  })

  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(path.join(ADMIN_DIST, 'index.html'))

  if (isProd) {
    app.use('/admin', express.static(ADMIN_DIST))
    app.use('/admin', (_req, res) => {
      res.sendFile(path.join(ADMIN_DIST, 'index.html'))
    })
  } else {
    type ViteServer = {
      middlewares: express.RequestHandler
      transformIndexHtml: (url: string, html: string) => Promise<string>
      ssrFixStacktrace: (e: Error) => void
    }

    // Initialize Vite concurrently so Express binds port 3000 immediately
    // and never hits cold-start healthcheck timeouts.
    const vitePromise: Promise<ViteServer> = (async () => {
      const candidates = [
        path.join(ADMIN_ROOT, 'node_modules/vite/dist/node/index.js'),
        path.join(__dirname, 'node_modules/vite/dist/node/index.js'),
      ]
      const viteFile = candidates.find((p) => fs.existsSync(p))
      if (!viteFile) {
        throw new Error('Vite not found in admin/node_modules; run bun install --cwd admin')
      }
      const { createServer: createViteServer } = await import(pathToFileURL(viteFile).href)
      const vite = (await createViteServer({
        root: ADMIN_ROOT,
        configFile: path.join(ADMIN_ROOT, 'vite.config.ts'),
        server: {
          middlewareMode: true,
          allowedHosts: true,
          hmr: process.env.DISABLE_HMR === 'true' ? false : undefined,
        },
        appType: 'spa',
      })) as ViteServer
      console.log('[nl2] Vite middleware ready')
      return vite
    })()

    vitePromise.catch((err) => {
      console.error('[nl2] Failed to initialize Vite middleware:', err)
    })

    app.use((req, res, next) => {
      vitePromise
        .then((vite) => vite.middlewares(req, res, next))
        .catch(next)
    })

    // SPA fallback for /admin/* HTML navigations
    app.use('/admin', async (req, res, next) => {
      try {
        const vite = await vitePromise
        const htmlPath = path.join(ADMIN_ROOT, 'index.html')
        const rawHtml = fs.readFileSync(htmlPath, 'utf8')
        const transformed = await vite.transformIndexHtml(req.originalUrl, rawHtml)
        res.status(200).set({ 'Content-Type': 'text/html' }).end(transformed)
      } catch (err) {
        try {
          const vite = await vitePromise
          vite.ssrFixStacktrace(err as Error)
        } catch {
          // Vite itself failed to initialize; forward original error
        }
        next(err)
      }
    })
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[nl2] Server listening on http://0.0.0.0:${PORT}/admin/`)
  })
}

startServer().catch((err) => {
  console.error('[nl2] Failed to start server:', err)
  process.exit(1)
})
