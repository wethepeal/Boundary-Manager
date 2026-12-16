# Boundary Manager — 仓库会话须知

> 若你的宿主会自动读取项目根目录的 `AGENTS.md`，本文件就是给每个新会话的**第一道约束**。

## 这是什么项目

Boundary Manager（边界管理器）：给会用电脑的 AI 装边界防火墙。v1 场景是 **AI 交付测试时的合规留证**，仅 Windows + DSH。
v1 的需求与已验收标准是 `docs/PROJECT-PLAN-PHASE1.md`（原 v0.2；M0–M7 已验收，tag `m7`）。**二阶段（v0.3.0：Linux + Codex + WorkBuddy）范围已由用户于 2026-12-16 确认并冻结（DEC-P2-1…6）；M8/W10 契约层已于 2026-12-17 验收，但 Linux/Codex/WorkBuddy 尚未实现，二阶段整体未验收**；需求以 `docs/PROJECT-PLAN-PHASE2.md` §15–§28 为准，分工/ownership 以 `docs/WORKSTREAMS.md` §10–§16 为准。`docs/PROJECT-PLAN.md` 是轻量总入口/拆分索引；不要把它当长篇正文。

## 开工前必须做

1. v1 会话读 `docs/WORKSTREAMS.md` §2–§5 和启动卡 §6；二阶段会话读 §10–§16 和启动卡 §14。
2. 回复第一句声明身份：「我是 Wx（主题），做 Mx」。
3. 只写自己独占目录；冻结文件只读；追加式共享文件只允许末尾追加。
4. 需要改冻结文件 → 不改，写进汇报的「契约变更请求」。
5. 二阶段会话先读 `WORKSTREAMS.md` §10–§16、`docs/PROJECT-PLAN-PHASE2.md` §15–§28，以及 `packages/core/CONTRACT-P2.md`；范围已确认，但前置里程碑未过时不得越序开工，不得沿用 v1 W1–W9 的 ownership 写二阶段文件。**M8/W10 已验收，下一个可启动的是 W11（M9 Linux 运行基座）**；W15/W16 起点分别钉住精确 Codex CLI / WorkBuddy Code CLI 版本。

## 硬性规则

- 不实现本流里程碑以外的功能；不重排 / 删除追加式文件已有内容。
- 不跨包深路径导入；依赖方向见 `docs/WORKSTREAMS.md` §5。
- 仓库内不得出现任何真实密钥、令牌、凭证。
- 交付前跑 `npm run verify`，汇报按 `WORKSTREAMS.md` §7 的格式；没有证据的 AC 只能写「未验证」。

## 当前进度

- M0 ✅：monorepo 骨架、core 契约、占位包、CLI 壳与命令注册表、CI。
- M1 ✅（tag `m1`）：策略内核 + 审计链 + daemon 宿主 + 证据包；验收遗留见 `docs/PROGRESS.md` §3.1。
- M2 ✅（tag `m2`）：生成器 + DSH 适配 + 守卫目录；遗留见 `docs/PROGRESS.md` §3.1（重点是 F-5 Studio 鉴权、F-7 真实 DSH 端到端未验证）。
- M2.5 ✅（tag `m2.5`）：本地启动器与隔离开发环境（`npm run dev` / `start-bm.cmd` / `bm studio` + Studio token 鉴权）。
- 补丁 P-1（W2）✅ 已验收：守卫目录页路径直达输入框（AC-G-9，commit `7f13a9e`）。
- 补丁 P-2（W2）✅、P-3（lead）✅：M3 网络规则已接入快照编译与 Studio/daemon；Playwright 浏览器导航映射完成（见 `docs/PROGRESS.md` §3.2）。
- M2.6 下一棒（按需）：W9（前端界面打磨，横向可多轮；只改 Studio 表现层，不改功能）。
- M3 ✅（tag `m3`）：网络与浏览器管理已验收（后置项见 `docs/PROGRESS.md` §3.1）。
- M4 ✅（tag `m4`）：软件禁用已验收；F-10 见 `docs/PROGRESS.md` §3.1。
- M5 ✅（tag `m5`）：加密库 + 双因素认证已验收（后置项见 `docs/PROGRESS.md` §3.1）。
- M6 ✅（tag `m6`）：项目脱敏扫描已验收（后置项见 `docs/PROGRESS.md` §3.1）。
- M7 ✅（tag `m7`）：硬化与交付已验收；F-1/F-7/F-10/F-11 已收口，F-12/F-13 已收尾。
- 收尾：F-12（W2）/F-13（W1）均已收口；使用指南已产出（`docs/USER-GUIDE.md`、`docs/TESTER-GUIDE.md`）；§9.4 已校正为与 declaration 一致的 9 项；**总验收报告仍未产出**；W9（M2.6）仍按需且未开始。
- **二阶段（v0.3.0，范围已冻结；M8 已验收，其余未开始）**：计划书已拆为 `PROJECT-PLAN-PHASE1.md` / `PROJECT-PLAN-PHASE2.md`，入口为 `PROJECT-PLAN.md`；`WORKSTREAMS.md` §10–§16、`PHASE2-RESEARCH.md` 已写入。用户接受全部推荐项（`DEC-P2-1…6`）：Linux Tier 1 = Ubuntu 24.04 LTS + Debian 13 x86_64；Codex CLI 先（Win+Linux）、WorkBuddy Code CLI（Win+Linux）与其 Windows Desktop 5.8.3 后；接受声明过的降级并强制披露；W15/W16 起点钉住精确版本。**M8/W10 已验收（commit `8048869`；仅契约与平台抽象；62 files / 573 tests；CI success）；M9–M13 / W11–W17 全为 ⬜ 未开始，下一棒 W11。** Linux、Codex、WorkBuddy 没有任何已验收的端到端支持；不得将 T/T? 写成已支持，不得改 live profile 或使用真实凭据做测试。可体验测试快照：tag `v0.3.0-demo.1`（仅 v1 Windows+DSH 功能）。

## 本机环境注意（Windows，2026-12-14 实测）

- **全局 pnpm 12 的可执行文件损坏**，不要直接敲 `pnpm`。可用：

  ```powershell
  node .local\pnpm\package\bin\pnpm.cjs <install|run ...>
  ```

  若 `.local/` 不存在（新克隆）：`npm install -g pnpm@10.34.10` 或按 README 重新放置本地 pnpm。
- 校验脚本用 npm 也行：`npm run build` / `npm run test` / `npm run format:check` / `npm run verify`。
- `.npmrc` 指向 npmmirror 镜像并使用 `node-linker=hoisted`（本机 Node 24 对 junction 入口的 ESM 解析异常，且只允许工作区可写）。
- vitest 固定 `pool: 'threads'`（沙箱禁止 fork 子进程）。
- 本机 `github.com` 直连不稳定；仓库 `.git/config` 已设本地代理 `http://127.0.0.1:7897`（不入库）。代理未开时 `git push` 会失败。

## 文档索引

| 文件 | 用途 |
|---|---|
| `docs/PROJECT-PLAN.md` | 项目计划书总入口（分册索引/阅读规则，无正文） |
| `docs/PROJECT-PLAN-PHASE1.md` | 第一阶段 v1 需求、架构、AC、M0–M7（已验收基线；原 v0.2） |
| `docs/PROJECT-PLAN-PHASE2.md` | 第二阶段 v0.3.0 已冻结实施基线（§15–§28；M8 已验收，M9–M13 未开始） |
| `docs/WORKSTREAMS.md` | 会话分工、目录所有权、启动卡（开工必读） |
| `docs/PROGRESS.md` | 进度与验收台账（lead 维护；功能会话只读） |
| `docs/PHASE2-RESEARCH.md` | 二阶段只读调研事实与官方来源（v0.3 规划输入；不是验收证据） |
| `docs/RELEASE-v0.3.0-demo.1.md` | W10/M8 验收后的可体验测试 demo 发布说明（仅 v1 Windows+DSH 可体验；二阶段未完成） |
| `docs/USER-GUIDE.md` | 生产环境用户使用指南（给日常使用者） |
| `docs/TESTER-GUIDE.md` | 开发/验收测试者指南（手工测试、隔离环境、CLI） |
| `README.md` | 项目简介 |
