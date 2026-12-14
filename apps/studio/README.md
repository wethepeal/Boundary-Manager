# Boundary Manager Studio

本地生成器网页（Vite + React + TypeScript）。Studio 只绑定 `127.0.0.1`，配置、构建产物和证据导出都通过本机 Node 服务处理，不向远端发送数据。

## 启动

先构建 monorepo 各包，再启动 Studio：

```powershell
npm run build
node .local\pnpm\package\bin\pnpm.cjs --dir apps/studio run build
node .local\pnpm\package\bin\pnpm.cjs --dir apps/studio run preview -- --port 4820
```

开发模式（Vite middleware）：

```powershell
node .local\pnpm\package\bin\pnpm.cjs --dir apps/studio run dev -- --port 4820
```

默认配置路径为当前目录的 `boundary.config.yaml`，也可用 `--config`、`--data-dir`、`--artifacts` 覆盖；数据目录缺省与 `bmd` 相同（`BM_DATA_DIR` 或平台标准目录）。

## 页面

- **总览**：环境检测（OS / Node / DSH / bmd / 设备密钥 / 活跃快照）、六张功能开关卡片、最近判定。
- **守卫目录**：卷 → 目录 → 子目录树，每行 r/w/e 勾选框（0–7 级）、继承与子路径例外、显式规则列表、ExecAllowlist（检测到 shell/运行时要求二次确认并写 admin 审计）。
- **生成**：profile、包版本、快照 TTL、离线快照、自动拉起开关、MCP 占位策略；字段级校验错误不会产出 zip。
- **产物与证据**：产物列表、MANIFEST/ZIP 校验和、安装与回滚命令；证据包导出（sessionId 仅作标签，按时间范围导出连续链段）与离线 verify 结果。

实现约定：本机 API 在 `server/api.mjs`，HTTP 服务入口在 `server.mjs`；功能页注册表在 `src/features/index.ts`（追加式，后续 W3–W6 在末尾追加）；公共组件与主题在 `src/shared/**`。Studio 的依赖在各功能包就绪前已一次性声明在 `package.json`。

## 与 DSH profile 的边界

Studio 不修改 DSH profile，也不接触 DSH 插件安装目录。真实安装由 `bm build` 产物中的 `install.ps1` 或 DSH 的 Plugins 页面完成。插件验签密钥只存在本机 bmd 数据目录，不会写入 Studio 配置、产物或 manifest。
