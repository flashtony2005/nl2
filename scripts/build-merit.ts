/**
 * 预渲染「弘法利生 / 点灯祈福」页面到 server/meritdist/，供 Rust cms-server 直接伺服。
 *
 * 背景：Node 的 server.ts 曾在 3000 端口用 renderMeritHallHtml 直出页面，
 * 但服务已统一到 Rust（8088/5188），Rust 侧只有 /api/public/merit/* 接口、
 * 没有页面路由。页面本身不依赖 store（纯前端 fetch 接口），因此静态化后
 * 由 Rust 网关伺服同一份 HTML 即可，Node 直出与静态化两条路径共用模板源。
 *
 * 用法：node node_modules/tsx/dist/cli.mjs scripts/build-merit.ts
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderMeritHallHtml, renderMeritMobilePayHtml } from '../server-node/merit-page.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'server', 'meritdist')
fs.mkdirSync(path.join(out, 'assets'), { recursive: true })

// 渲染函数签名保留 store 参数但并未使用（数据全部由前端 fetch 获取），传空对象即可。
const stub = {} as never
fs.writeFileSync(path.join(out, 'index.html'), renderMeritHallHtml(stub), 'utf8')
// 支付页订单号在前端从 URL 读取，这里用空串即可；同一份 pay.html 服务所有订单。
fs.writeFileSync(path.join(out, 'pay.html'), renderMeritMobilePayHtml(''), 'utf8')
console.log('[build:merit] wrote index.html + pay.html to', out)
