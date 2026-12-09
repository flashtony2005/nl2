import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { TanStackRouterVite } from '@tanstack/router-plugin/vite'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  // 后台管理台挂在 /admin 下，官网占根路径 /（2026-12-08 对调）。
  // base 必须与后端 root_fallback 的前缀一致，否则 index.html 里的
  // /assets/* 会与官网资源撞车（两边都叫 /assets/）。
  base: '/admin/',
  plugins: [
    TanStackRouterVite({ autoCodeSplitting: true, generatedRouteTree: 'src/routeTree.generated.ts' }),
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    // 5188 已改由后端直接伺服，这里兼容中间件模式与独立运行
    port: 5199,
    allowedHosts: true,
    hmr: process.env.DISABLE_HMR === 'true' ? false : undefined,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8088',
        changeOrigin: true,
      },
      '/uploads': {
        target: 'http://127.0.0.1:8088',
        changeOrigin: true,
      },
      // 附件卷：后台列表封面、景点图集、讲解音视频都走 /file/api/download/**。
      // 之前漏了这一条，vite 的 SPA 兜底会返回 index.html（状态 200），
      // 浏览器拿到的不是图片 → 列表封面全变成破图。
      '/file': {
        target: 'http://127.0.0.1:8088',
        changeOrigin: true,
      },
      // v2 业务域接口 /zb/api/v2/**（管理台 api/nl.ts 的 BASE）。
      // 旧导览兼容层 /zb/api/web/** 已随 CMS 能力退役，不再转发。
      '/zb': {
        target: 'http://127.0.0.1:8088',
        changeOrigin: true,
      },
    },
  },
})
