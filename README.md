# Boundary Manager · 边界管理器

给「会用电脑的 AI」装的边界防火墙：规定 AI 能碰什么、碰的时候留下什么证据、越界时如何被拦住。

> 状态：**M0 工程骨架已完成**（基于计划书 v0.2，7 项产品决策已闭环）。下一步 M1（W1：策略内核 + 审计链 + daemon 宿主 + 证据包），里程碑见 [`docs/PROJECT-PLAN.md`](docs/PROJECT-PLAN.md) §11。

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
| [`docs/PROJECT-PLAN.md`](docs/PROJECT-PLAN.md) | 项目计划书 v0.2：威胁模型、架构、6 大功能设计、证据包规格、验收标准、里程碑（M0–M7）与 v2 路线 |
| [`docs/WORKSTREAMS.md`](docs/WORKSTREAMS.md) | 会话分工约束表：冻结层、独占目录、追加式扩展点、W0–W7 启动卡 |
| [`docs/PROGRESS.md`](docs/PROGRESS.md) | 进度与验收台账：里程碑看板、AC 证据、冻结层回归检查 |
| [`AGENTS.md`](AGENTS.md) | 仓库会话须知（每个新会话开工前必读） |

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
