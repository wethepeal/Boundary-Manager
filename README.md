# Boundary Manager · 边界管理器

给「会用电脑的 AI」装的边界防火墙：规定 AI 能碰什么、碰的时候留下什么证据、越界时如何被拦住。

> 状态：**架构设计阶段（v0.2，7 项产品决策已闭环）**。代码尚未开始，按 [`docs/PROJECT-PLAN.md`](docs/PROJECT-PLAN.md) 的里程碑推进。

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

## 仓库结构（规划）

```
apps/studio     本地生成器网页（Vite + React）
apps/cli        bm 命令
packages/core   类型与审计信封
packages/policy 纯函数策略引擎（插件/守护进程共用）
packages/daemon 本地守护进程 bmd
packages/crypto 密钥层级与加密
packages/vault  加密库
packages/scan   脱敏扫描器
packages/adapters/{sdk,dsh,codex,claude-code}
templates/      生成产物模板
docs/           设计与计划
tests/          单测 / 集成 / 端到端 / 红队
```

## 明确不承诺

不是内核级 EDR：不防提权、驱动、其他用户；shell 里的任意命令只能靠文本推断，拦不彻底；同 OS 用户下 AI 理论上可读到密文文件 —— 我们承诺的是**密文不可用**、**高危动作需人工批准**与**判定记录可验证**，而不是文件不可读或绝对不可绕过。完整清单见计划书 §9.4，它会被强制写进每份证据包的 `declaration.json`。

## 开发

```powershell
pnpm install
pnpm build
pnpm test
```

Node `>= 24`，pnpm workspace，Conventional Commits。
