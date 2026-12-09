import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import express from 'express'
import { renderArticlePreviewHtml, renderH5Html } from './server-node/h5.ts'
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
    // Load the exact Vite 8 module installed inside /admin so plugins match 1:1
    const viteEntry = pathToFileURL(path.join(ADMIN_ROOT, 'node_modules/vite/dist/node/index.js')).href
    const { createServer: createViteServer } = await import(viteEntry)
    const vite = await createViteServer({
      root: ADMIN_ROOT,
      configFile: path.join(ADMIN_ROOT, 'vite.config.ts'),
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : undefined,
      },
      appType: 'spa',
    })

    app.use(vite.middlewares)

    // SPA fallback for /admin/* HTML navigations
    app.use('/admin', async (req, res, next) => {
      try {
        const htmlPath = path.join(ADMIN_ROOT, 'index.html')
        const rawHtml = fs.readFileSync(htmlPath, 'utf8')
        const transformed = await vite.transformIndexHtml(req.originalUrl, rawHtml)
        res.status(200).set({ 'Content-Type': 'text/html' }).end(transformed)
      } catch (err) {
        vite.ssrFixStacktrace(err as Error)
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
