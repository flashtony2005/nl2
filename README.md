# nl2 — coucouya CMS

一个自托管的 AI-Native CMS：**Rust (Axum) 后端** 直接托管 **React 前端**，默认使用本地 SQLite，无需 Docker、无需外部数据库服务。

同一个后端进程同时监听两个端口（`8088` / `5188`），两者都提供同一份管理端 SPA 与 `/api` 接口。

## 技术栈

| 层 | 技术 |
| --- | --- |
| 后端 | Rust · Axum 0.8 · SeaORM 2.0 · SQLite（可选 Turso / libSQL） · JWT + Argon2 |
| 前端 | React 19 · Vite 8 · TypeScript · TanStack Router / Query / Form / Table · HeroUI v3 · Tailwind CSS 4 · Zustand · i18next |
| 测试 | `cargo test` · Vitest · Playwright (E2E) |
| 部署 | 单进程 rust 二进制托管静态文件，`start.cmd` 一键启动 |

## 目录结构

```
nl2/
├─ start.cmd          # 一键启动（默认：直连本地 SQLite）
├─ dev.cmd            # 开发启动（额外拉起 8081 libSQL 模拟服务）
├─ stop.cmd           # 停止后台服务
├─ .env.example       # 部署/生产配置模板
├─ admin/             # React + Vite 管理端前端
│  ├─ src/            # 页面、组件、API、状态、测试
│  ├─ e2e/            # Playwright 端到端测试
│  └─ dist/           # 构建产物（由后端托管，已 gitignore）
└─ server/            # Rust 后端
   ├─ src/            # Axum 路由、鉴权、CMS、NL 管线等
   ├─ .env.example    # 开箱运行配置（复制为 .env 使用）
   ├─ cms.db          # 本地 SQLite 数据库（已 gitignore）
   ├─ migrations/     # SQL 迁移
   ├─ templates/      # 站点模板（zip + 解压目录）
   ├─ schema_dict/    # 数据库字典与注释脚本
   └─ target/         # cargo 构建产物（已 gitignore）
```

## 快速开始（Windows）

前置条件：Node.js + npm、Rust toolchain（含 MSVC）。首次运行会自动 `npm install`、构建前端，并在缺少二进制时编译 Rust 后端（需几分钟）。

```bat
start.cmd
```

脚本会按需要安装前端依赖、构建 `admin/dist`，然后启动 `cms-server`。重复运行是安全的——已经在监听的端口会被跳过。

启动后访问：

| 用途 | 地址 |
| --- | --- |
| 管理端 UI + API（主） | http://127.0.0.1:8088/ |
| 官网 / H5 / 后台统一入口 | http://127.0.0.1:5188/ |
| H5 移动端 | http://127.0.0.1:8088/h5/ |

停止服务：

```bat
stop.cmd
```

若要使用本地 libSQL 模拟服务（Turso 协议），改用 `dev.cmd`（会额外在 `:8081` 启动 `turso_local.py`）。**不要与默认的直连 SQLite 模式同时运行**，两个写者操作同一个 `cms.db` 会互相干扰。

## 配置

后端从 `server/.env` 读取配置（工作目录需为 `server/`）。开箱模板见 `server/.env.example`：

```bat
copy server\.env.example server\.env
```

常用项：

- `PORT=8088` / `EXTRA_PORTS=5188` —— 监听端口，同一进程双端口。
- `STATIC_DIR=../admin/dist` —— 后端托管的 SPA 目录。
- 数据库三选一：
  - **默认（推荐）**：不设 `TURSO_URL`，直连 `server/cms.db`。
  - 本地 libSQL：`TURSO_URL=http://127.0.0.1:8081` + `TURSO_AUTH_TOKEN=local`（需先运行 `dev.cmd`）。
  - Turso 云：`TURSO_URL=libsql://...` + 真实 token。
- `JWT_SECRET` —— 模板里是固定演示值，**正式部署必须换成至少 32 字符的随机串**。
- `NL_ADMIN_TOKEN` —— 管理端脚本写接口令牌。
- `WX_APPID` / `WX_SECRET` —— 微信小程序登录，缺省时该接口返回 503，不影响其它功能。密钥只放在服务端，切勿写进小程序代码。

根目录 `.env.example` 是部署 / 生产模板（含 Stripe、SMTP、AI 等可选项），与 `server/.env.example` 用途不同；后端在 `cwd=server` 下只读取后者。`server/.env` 已被 `.gitignore` 忽略。

## 开发

前端：

```bat
cd admin
npm install
npm run dev        # Vite 开发服务器（5199）
npm run build      # tsc -b && vite build
npm test           # Vitest
npm run lint       # oxlint
```

后端：

```bat
cd server
cargo build
cargo test
```

> 本机环境提示：若使用自定义 cargo，`CARGO_TARGET_DIR` 可能被忽略而构建到 `server/target`；启动脚本会探测 `target` 与 `tgt_build4` 两个位置。

## 安全提示

- `.env`、`*.db`、`uploads/`、`logs/` 等均已被 `.gitignore` 排除，提交前请确认无真实密钥混入。
- 生产部署前请替换演示用的 `JWT_SECRET`，并设置 `CMS_ENV=production`（此时会强制校验密钥，禁止使用默认值）。

## Git

```bat
git clone git@github.com:flashtony2005/nl2.git
```

主分支为 `master`。
