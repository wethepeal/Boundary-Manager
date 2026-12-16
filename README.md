# Boundary Manager · 边界管理器

给「会用电脑的 AI」装的边界防火墙：规定 AI 能碰什么、碰的时候留下什么证据、越界时如何被拦住。

> 状态：**v1 已交付（M0–M7 已验收）**，基于第一阶段计划书（原 v0.2）。验收证据与遗留见 [`docs/PROGRESS.md`](docs/PROGRESS.md)；M2.6 前端打磨（W9）为可选横向任务。二阶段（Linux + Codex + WorkBuddy）范围已冻结为 v0.3.0：**M8/W10 契约层已验收（仅契约/平台抽象）；M9–M13 未开始，整体尚未实现/验收**。当前可体验测试快照见 [`v0.3.0-demo.1`](https://github.com/wethepeal/Boundary-Manager/releases/tag/v0.3.0-demo.1)。

## v1 定位

- **场景**：AI 做**交付测试**时的边界管理与**合规留证** —— 判定全记录，事后导出可离线验证的「证据包」。
- **平台**：仅 Windows（10 22H2 / 11）。
- **工作站**：仅 DeepSeek Harness（DSH）适配；Codex 等进 v2。
- **隔离强度**：软约束 + 可审计（见下方「明确不承诺」）；容器/VM 级高级模式留接口、进 v2。
- **用户模型**：单机单用户；团队协同（策略下发、集中审计、共享保险库）留接口。
- **许可**：MIT。

## 它做什么

| 方向 | 能力 |
|---|---|
| 风险监测 | 守卫目录（0–7 级 r/w/e）、网络与浏览器名单、软件禁用 |
| 数据加密 | 加密库（AI 只能「用」不能「读」）、双因素认证 |
| 项目脱敏 | 全项目 + git 历史扫描，按风险分级排查敏感信息 |

## 怎么用（规划形态）

```
安装一次 → 打开本地网页（Studio）→ 勾选功能与规则 → 选择 AI 工作站
        → 生成定制插件压缩包 → 安装到该工作站 → AI 开始受边界约束
```

与 Spring Initializr 同构：**选择 + 生成**。区别是产物会和本地守护进程持续通信，是一个强制层而不是脚手架。

## 架构一句话

**插件钩子（同步判定）+ 本地守护进程（特权动作与审计）+ MCP（密钥与人工审批通道）**。
判定在毫秒级、明文不出守护进程、每次判定留证（哈希链审计）。

## 文档

| 文件 | 内容 |
|---|---|
| [`docs/USER-GUIDE.md`](docs/USER-GUIDE.md) | 生产环境用户使用指南（通俗版：安装、Studio 配置、生成与安装、证据、FAQ） |
| [`docs/TESTER-GUIDE.md`](docs/TESTER-GUIDE.md) | 开发/验收测试者指南（隔离环境、手工测试流程、CLI、故障注入与清理） |
| [`docs/PROJECT-PLAN.md`](docs/PROJECT-PLAN.md) | 项目计划书总入口与分册阅读规则（为 Typora 拆分后的轻量索引） |
| [`docs/PROJECT-PLAN-PHASE1.md`](docs/PROJECT-PLAN-PHASE1.md) | 第一阶段计划书（原 v0.2，v1 已验收基线）：威胁模型、架构、功能、AC、M0–M7 |
| [`docs/PROJECT-PLAN-PHASE2.md`](docs/PROJECT-PLAN-PHASE2.md) | 第二阶段计划书 v0.3.0（范围已冻结、尚未实现）：Linux + Codex + WorkBuddy 的矩阵、契约、AC-P2、M8–M13、DEC-P2 |
| [`docs/RELEASE-v0.3.0-demo.1.md`](docs/RELEASE-v0.3.0-demo.1.md) | 可体验测试 demo 的发布说明：包含/不包含什么、如何体验、验证证据与边界 |
| [`docs/WORKSTREAMS.md`](docs/WORKSTREAMS.md) | 会话分工约束表：冻结层、独占目录、追加式扩展点；v1 W0–W9、二阶段 W10–W17 启动卡 |
| [`docs/PROGRESS.md`](docs/PROGRESS.md) | 进度与验收台账：里程碑看板、AC 证据、冻结层回归检查 |
| [`AGENTS.md`](AGENTS.md) | 仓库会话须知（每个新会话开工前必读） |
| [`docs/INSTALL.md`](docs/INSTALL.md) | 安装/卸载/回滚/Windows 自启（`scripts/install.mjs`、`scripts/uninstall.mjs`） |
| [`docs/OFFLINE-REVIEW.md`](docs/OFFLINE-REVIEW.md) | 证据包离线审核（`--trusted-key`、summary 口径、declaration 空洞检查） |
| [`docs/E2E-DSH.md`](docs/E2E-DSH.md) | 真实 DSH 0.3.0-rc.1 端到端实测记录（F-7/F-11：拦截、会话中断、MCP+2FA） |
| [`docs/REDTEAM.md`](docs/REDTEAM.md) | 红队清单 14 项实测结果与已知洞 |
| [`docs/PERFORMANCE.md`](docs/PERFORMANCE.md) | §12 性能口径实测（策略/端到端/daemon 内存/启动） |
| [`docs/M7-DELIVERY.md`](docs/M7-DELIVERY.md) | M7 交付摘要、F-1/F-7/F-10/F-11 收口结论与遗留风险 |

## 仓库结构

```
apps/studio       本地生成器网页（Vite + React）
apps/cli          bm 命令（壳 + 子命令注册表）
packages/core     跨包契约类型（冻结）
packages/policy   纯函数策略引擎 + 规则注册表
packages/evidence 证据包导出 / 离线 verify
packages/daemon   本地守护进程 bmd 宿主 + 审计链
packages/guard    守卫目录规则（FEAT-GUARD）
packages/net      网络与浏览器（FEAT-NET）
packages/app      软件禁用（FEAT-APP）
packages/crypto   密钥原语（DPAPI / AES-GCM）
packages/vault    加密库 + 2FA（FEAT-VAULT）
packages/scan     脱敏扫描（FEAT-SCAN）
packages/adapters/{sdk,dsh}
templates/        生成产物模板
docs/             计划书、会话分工约束表
tests/            集成 / 端到端 / 红队
```

目录所有权与可写范围见 [`docs/WORKSTREAMS.md`](docs/WORKSTREAMS.md)。

## 明确不承诺

不是内核级 EDR：不防提权、驱动、其他用户；shell 里的任意命令只能靠文本推断，拦不彻底；同 OS 用户下 AI 理论上可读到密文文件 —— 我们承诺的是**密文不可用**、**高危动作需人工批准**与**判定记录可验证**，而不是文件不可读或绝对不可绕过。完整清单见计划书 §9.4，它会被强制写进每份证据包的 `declaration.json`。

## 开发

```powershell
# 本机全局 pnpm 可执行文件损坏，用仓库内的本地副本（详见 AGENTS.md）
node .local\pnpm\package\bin\pnpm.cjs install
npm run verify        # tsc -b + Studio typecheck + vite build + vitest run + prettier --check
node apps\cli\dist\index.js --version
```

本地开发/手工验收用一条命令冷启动（缺 `node_modules` 会自动安装，缺构建产物会自动 `tsc -b` + `vite build`）：

```powershell
npm run dev
# 或双击 / 命令行：start-bm.cmd [--port N] [--data-dir DIR] [--config FILE] [--no-open] [--rebuild]
```

- 启动器使用仓库内隔离数据目录 `.local/dev-data`（不入库，可用 `--data-dir` 覆盖），不写 `%LOCALAPPDATA%\BoundaryManager`；默认配置为 `<data-dir>/boundary.config.yaml`（可用 `--config` 覆盖）。
- Studio 默认在 `127.0.0.1` 随机端口启动，启动器打印并（除非 `--no-open`）打开带一次性 token 的入口地址；`bmd` 已在运行时复用而不重复启动；窗口内按 Ctrl+C 会回收本次启动的子进程并打印停止方式。
- `bm studio`（编译后 `node apps\cli\dist\index.js studio --port 4820`）等价于直接启动 Studio，参数原样转发；只跑 Studio、固定端口、Vite dev middleware 模式等命令见 [`apps/studio/README.md`](apps/studio/README.md)。

Node `>= 24`，pnpm workspace（hoisted 布局），Conventional Commits。环境注意（镜像源、vitest 线程池、代理）见 [`AGENTS.md`](AGENTS.md)。

## 安装、卸载与自启（Windows）

```powershell
# 前置：已 npm run build；bmd 至少启动过一次（生成 device-key.json）；已生成 DSH 产物
node apps\cli\dist\index.js build --target dsh --config boundary.config.yaml --out dist

# 安装到真实 DSH profile，并写入当前用户登录启动项（bmd 自启）
node scripts\install.mjs --profile web --bundle dist\boundary-manager-dsh-0.1.0

# 卸载；加 --restore-config 连 profile 配置一起回滚到安装前
node scripts\uninstall.mjs --profile web --restore-config
```

- 安装前自动备份 profile 配置到 `<data-dir>\install-backups\`；同产物重复安装幂等；损坏产物/损坏 profile 在改动前报错；DSH 拒绝 patch 时自动回滚。
- 自启为 v1 Windows 实现：`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\BoundaryManager-bmd.cmd`（当前用户，无需管理员；`--no-autostart` 跳过）。
- 详细参数、预期输出、回滚与故障排查见 [`docs/INSTALL.md`](docs/INSTALL.md)。

## 能力自检：`bm doctor`

```powershell
node apps\cli\dist\index.js doctor                       # 中文人读输出
node apps\cli\dist\index.js doctor --json                # 脚本/CI
node apps\cli\dist\index.js doctor --data-dir <dir> --config <boundary.config.yaml>
```

探测 Node/.NET/PowerShell、DPAPI（真实 Protect/Unprotect 往返）、bmd 运行状态与端口、DSH 版本
（`0.3.0-rc.1`，`engines.dsh` 范围）与能力位（tools/pre-execute、tools.guard、fs.intent、
cua.prepare、审批、tools/post-execute、MCP 客户端、会话中断）、配置/策略快照、审计链哈希、
vault KEK（Windows DPAPI）/2FA、`/mcp` 工具面、scan 与 git。**能力缺失会以 FAIL 明确报出并返回
非零退出码**，不会静默降级；退出码 0 = 无 FAIL（允许 WARN/SKIP）。

## 证据包离线审核

```powershell
node apps\cli\dist\index.js evidence export --session <id> --from <时间> --to <时间> --out <dir>
node apps\cli\dist\index.js evidence verify <dir> --trusted-key device-public.pem
node apps\cli\dist\index.js evidence verify <dir> --json
```

- 不带 `--trusted-key` 只证明「包内自洽」；带 `--trusted-key <公钥 PEM 文件>` 才把签名绑定到已知设备，公钥不一致报 `SIGNATURE_TRUSTED_KEY_MISMATCH`。
- `summary.md` 顶部固定写「能证明 / 不能证明 / 软约束口径」；`declaration.json` 必须列全 §9.4 `knownGaps`，`verify` 还检查空洞在 summary 的披露、空字段、重复条目与 `isShell` 登记项的显著提示。
- 审核步骤、问题码与局限见 [`docs/OFFLINE-REVIEW.md`](docs/OFFLINE-REVIEW.md)。

## 红队与性能（M7 实测）

- 红队清单 14 项逐项实测：8 项拦住、1 项仅审计（扫描器检测 `git commit` 中的密钥）、5 项明确记为已知洞（shell 读变体、base64/编码读取、环境变量外带、`.env` 改名、编码支付表单）；详见 [`docs/REDTEAM.md`](docs/REDTEAM.md)。真实 DSH 内拦截记录见 [`docs/E2E-DSH.md`](docs/E2E-DSH.md)。
- 性能：`node scripts\bench.mjs`（计划书 §12 四项口径）实测结果与局限见 [`docs/PERFORMANCE.md`](docs/PERFORMANCE.md)。
