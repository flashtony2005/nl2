/**
 * PWA Service Worker —— 南岭禅寺内容后台（挂在 /admin 下）
 * 策略：
 *  - 预缓存应用壳 + 图标（install）
 *  - /api/*、/zb/*（业务 API）、/file/*（附件）：绝不缓存，始终走网络
 *  - /admin/assets/*：文件名带内容哈希，cache-first（命中直接返回，不发后台请求）
 *  - Vite 开发模块（/@、/src/、.vite、?t=）：网络优先且不缓存，避免破坏 HMR
 *  - 页面导航：network-first，离线时回退到已缓存的应用壳
 *  - 其它同源静态资源：stale-while-revalidate
 *
 * 注意：后台已从根路径挪到 /admin（官网占根 /），本文件内所有自身资源
 * 路径都必须带 /admin 前缀，否则会与官网 /assets/* 撞车、缓存串味。
 */
// v4：后台改挂 /admin，资源前缀随之迁移；旧 v3 缓存由 activate 清理。
const CACHE = 'cms-pwa-v4'
const BASE = '/admin'
const SHELL = [
  BASE + '/',
  BASE + '/index.html',
  BASE + '/manifest.webmanifest',
  BASE + '/icons/icon-192.png',
  BASE + '/icons/icon-512.png',
  BASE + '/icons/icon-maskable-512.png',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).catch(() => {})
  )
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    )
  )
  self.clients.claim()
})

function isDev(url) {
  return (
    url.pathname.startsWith('/@') ||
    url.pathname.startsWith('/src/') ||
    url.pathname.includes('/node_modules/.vite') ||
    url.searchParams.has('t')
  )
}

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return

  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return

  // 实时数据接口：永远走网络，不缓存。
  // `/zb/` 是 nl 业务 API（/zb/api/v2/**），`/file/` 是附件流式下载 ——
  // 早先只写了 `/api/`，结果业务接口掉进下面的 stale-while-revalidate：
  // 后台保存成功、列表却仍显示上一版数据，看着像写入失败。
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/zb/') ||
    url.pathname.startsWith('/file/')
  ) {
    return
  }

  // /admin/assets/* 带内容哈希：命中缓存就直接返回，不再发后台 fetch（C6）。
  // 未命中才走网络并写入缓存。只处理本端前缀，别碰官网 /assets/*。
  if (url.pathname.startsWith(BASE + '/assets/')) {
    event.respondWith(
      caches.match(req).then(
        (cached) =>
          cached ||
          fetch(req).then((res) => {
            if (res && res.status === 200 && res.type === 'basic') {
              const copy = res.clone()
              caches.open(CACHE).then((c) => c.put(req, copy))
            }
            return res
          })
      )
    )
    return
  }

  // 开发期模块：网络优先、不缓存
  if (isDev(url)) return

  // 页面导航：network-first，离线回退到应用壳（仅限本端前缀内的导航）
  if (req.mode === 'navigate') {
    if (!url.pathname.startsWith(BASE + '/')) return
    event.respondWith(
      fetch(req).catch(() =>
        caches.match(BASE + '/index.html').then((r) => r || caches.match(BASE + '/'))
      )
    )
    return
  }

  // 本端静态资源：stale-while-revalidate（仍只处理 /admin/* 前缀）
  if (!url.pathname.startsWith(BASE + '/')) return
  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then((res) => {
          if (res && res.status === 200 && res.type === 'basic') {
            const copy = res.clone()
            caches.open(CACHE).then((c) => c.put(req, copy))
          }
          return res
        })
        .catch(() => cached)
      return cached || network
    })
  )
})
