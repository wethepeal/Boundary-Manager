# Boundary Manager Studio

本地生成器网页（Vite + React + TypeScript）。Studio 只绑定 `127.0.0.1`，配置、构建产物和证据导出都通过本机 Node 服务处理，不向远端发送数据。

## 启动

推荐从仓库根目录使用开发启动器（自动安装依赖/构建、隔离数据目录、拉起并复用 `bmd`、自动打开带一次性 token 的入口）：

```powershell
npm run dev
# 或双击 / 命令行：start-bm.cmd [--port N] [--data-dir DIR] [--config FILE] [--no-open] [--rebuild]
```

也可以只启动 Studio（先构建 monorepo 各包与 Studio 静态产物）：

```powershell
npm run build
npm run build:studio
node apps\studio\server.mjs                 # 默认 127.0.0.1 随机端口，使用 dist 静态产物
node apps\studio\server.mjs --port 4820     # 固定端口（被占用时会中文报错并退出）
node apps\studio\server.mjs --dev           # Vite dev middleware 模式（直接改 UI，无需先构建 dist）
```

`bm studio` 与 `node apps\studio\server.mjs` 等价，参数原样转发：

```powershell
npm run build
node apps\cli\dist\index.js studio --port 4820
node apps\cli\dist\index.js studio --help
```

> 不要用 `pnpm --dir apps/studio run dev -- --port 4820`：`--` 会被原样传给 `server.mjs` 而报「未知参数」。请用上面的直接 `node` 命令或 `bm studio`。

## 入口鉴权（F-5 / AC-L-4）

- 默认监听 `127.0.0.1` 的随机端口；`--port <n>` 可固定（`--port 0` 仍为随机）。
- 启动时生成一次性 token，并打印入口地址 `http://127.0.0.1:<端口>/?token=<token>`。
- 首次打开入口后校验 token 并换成 `HttpOnly` + `SameSite=Strict` 的 HMAC 签名 cookie，随后 302 跳转到 `/`；token 只能使用一次，再次使用或错误 token 返回 401。
- 只接受 `Host` 为 `127.0.0.1:<端口>` 或 `localhost:<端口>`；请求带 `Origin` 时必须同源；非只读请求缺少 `Origin` 一律 403。
- 未认证的 `/api/*` 返回 401 JSON；未认证的页面请求返回 401。Vite dev middleware 模式下 HMR WebSocket 升级也校验 Host/Origin/cookie。
- token 与会话签名密钥只存在进程内存中；重启 Studio（或重启 `npm run dev`）后旧 cookie 与旧入口失效，需要重新取入口地址。
- 运行时信息（含一次性入口 URL）写入 `<数据目录>/studio-runtime.json`（仅当前用户可读，退出时清理），供 `npm run dev` 读取实际端口与入口。

## 选项

| 参数 | 说明 |
|---|---|
| `--port <n>` | 监听端口；缺省或 0 为系统分配的随机端口 |
| `--config <file>` | 配置文件；缺省为当前目录 `boundary.config.yaml` |
| `--data-dir <dir>` | 数据目录；缺省取 `BM_DATA_DIR` 或平台标准目录 |
| `--artifacts <dir>` | 产物目录；缺省 `<数据目录>/studio/artifacts` |
| `--dev` | 使用 Vite middleware 开发模式（`dist` 不存在时也会自动启用） |

> `npm run dev` / `start-bm.cmd` 默认传入 `--data-dir .local/dev-data` 与 `--config .local/dev-data/boundary.config.yaml`，不写正式数据目录 `%LOCALAPPDATA%\BoundaryManager`。

## 页面

- **总览**：环境检测（OS / Node / DSH / bmd / 设备密钥 / 活跃快照）、六张功能开关卡片、最近判定。
- **守卫目录**：卷 → 目录 → 子目录树，每行 r/w/e 勾选框（0–7 级）、继承与子路径例外、显式规则列表、ExecAllowlist（检测到 shell/运行时要求二次确认并写 admin 审计）。
- **生成**：profile、包版本、快照 TTL、离线快照、自动拉起开关、MCP 占位策略；字段级校验错误不会产出 zip。
- **产物与证据**：产物列表、MANIFEST/ZIP 校验和、安装与回滚命令；证据包导出（sessionId 仅作标签，按时间范围导出连续链段）与离线 verify 结果。

实现约定：本机 API 与入口鉴权（`createStudioAuth` / `createStudioRequestHandler`）在 `server/api.mjs`，HTTP 服务入口在 `server.mjs`；功能页注册表在 `src/features/index.ts`（追加式，后续 W3–W6 在末尾追加）；公共组件与主题在 `src/shared/**`。Studio 的依赖在各功能包就绪前已一次性声明在 `package.json`。鉴权测试在 `test/server-api.test.ts`。

## 与 DSH profile 的边界

Studio 不修改 DSH profile，也不接触 DSH 插件安装目录。真实安装由 `scripts/install.mjs` 完成（见 [`docs/INSTALL.md`](../../docs/INSTALL.md)）。插件验签密钥只存在本机 bmd 数据目录，不会写入 Studio 配置、产物或 manifest。
