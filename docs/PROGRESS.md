# 进度与验收台账

> 维护者：W0 / lead 会话（本文件与 `docs/PROJECT-PLAN.md`、`docs/WORKSTREAMS.md` 同属 W0 维护；功能会话只读）。
> 用法：每轮功能会话结束后，你回到 lead 会话；lead 按 §4 检查 → 更新 §1–§3 → 给出下一个功能大类的启动提示词。

---

## 1. 里程碑看板

状态图例：⬜ 未开始 / ⏳ 进行中 / 🔍 待验收（会话已交回）/ ✅ 已验收 / ❌ 验收未通过

| 里程碑 | 工作流 | 状态 | 验收日期 | 验收结论 | 证据 / 备注 |
|---|---|---|---|---|---|
| M0 工程骨架 | W0 | ✅ 已验收 | 2026-12-14 | 通过 | commit `b59b922`；CI run #1 success；本地 `verify` 通过；tag `m0` |
| M1 策略内核 + 审计链 + 证据包 | W1 | ⏳ 进行中 | — | — | 启动卡见 `WORKSTREAMS.md` §6-W1 |
| M2 生成器 + DSH 适配 + 守卫目录 | W2 | ⬜ 未开始 | — | — | 依赖 W1 接口（UI/模板可与 W1 并行） |
| M3 网络与浏览器 | W3 | ⬜ 未开始 | — | — | 依赖 W1、W2 |
| M4 软件禁用 | W4 | ⬜ 未开始 | — | — | 依赖 W1、W2 |
| M5 加密库 + 2FA | W5 | ⬜ 未开始 | — | — | 依赖 W1、W2 |
| M6 脱敏扫描 | W6 | ⬜ 未开始 | — | — | 依赖 W0、W1（daemon 记录模块） |
| M7 硬化与交付 | W7 | ⬜ 未开始 | — | — | 依赖 M0–M6 |

---

## 2. AC 验收台账

**规则**：只有拿到可复现证据（测试文件/命令 + 输出摘要）才能标 ✅；没有证据一律记「未验证」，不能靠汇报文本自证。

| AC 组 | 验收项 | 归属 | 状态 | 证据 |
|---|---|---|---|---|
| 守卫目录 | AC-G-1…8 | W2 | ⬜ | — |
| 网络与浏览器 | AC-N-1…6 | W3 | ⬜ | — |
| 软件禁用 | AC-A-1…5 | W4 | ⬜ | — |
| 加密库 | AC-V-1…6 | W5 | ⬜ | — |
| 双因素认证 | AC-2-1…5 | W5 | ⬜ | — |
| 脱敏扫描 | AC-S-1…6 | W6 | ⬜ | — |
| 审计 | AC-AU-1、AC-AU-2 | W1 | ⬜ | — |
| 证据包 | AC-EV-1…5 | W1（W2 参与 AC-EV-1/4 联调） | ⬜ | — |
| 生成器 | AC-ST-1…4 | W2 | ⬜ | — |

---

## 3. 契约变更记录

| 日期 | 变更 | 原因 | 影响范围 | 落地提交 |
|---|---|---|---|---|
| — | — | — | — | — |

---

## 4. 每轮回归检查（lead 执行）

```powershell
git status --short
git log --oneline <上一验收tag>..HEAD
git diff --stat <上一验收tag>..HEAD

# 冻结层是否被动过（输出应为空；除 W0 已备案的变更）
git diff <上一验收tag>..HEAD -- packages/core packages/adapters/sdk/src/index.ts `
  package.json pnpm-workspace.yaml tsconfig.base.json tsconfig.json vitest.config.ts `
  .npmrc .gitattributes .prettierrc.json .github docs/PROJECT-PLAN.md docs/WORKSTREAMS.md AGENTS.md README.md

# 追加式共享文件只允许新增行，不允许改写已有行
git diff <上一验收tag>..HEAD -- apps/cli/src/commands/index.ts packages/policy/src/rules/index.ts `
  packages/daemon/src/modules.ts apps/studio/src/features/index.ts

node .local\pnpm\package\bin\pnpm.cjs install --frozen-lockfile
npm run verify
git fetch origin; git status -sb
```

**判定要点**

1. 冻结层 diff 必须为空（或仅为 W0 已备案的变更）；追加式文件只允许末尾新增。
2. `npm run verify` 全绿；对应 commit 的 CI 应为 success。
3. 汇报里的每条 AC 必须能在仓库里找到证据；缺证据 = 未验证。
4. 超出本流里程碑范围的功能改动 = 退回，不入账。
5. 契约变更请求 → 由 lead/W0 落地并记入 §3；破坏性变更同时 `PROTOCOL_VERSION + 1`。
6. 已验收的里程碑用 tag 标记（`m1`、`m2`…），后续 diff 以最近一个 tag 为基准。

---

## 5. 每轮回流时你给我什么

至少包含这三样（可直接贴回本会话，或说「W1 做完了，看仓库」）：

1. 新会话的**最终汇报**（`WORKSTREAMS.md` §7 格式：身份、改动、AC 清单 + 证据、verify 结果、未完成、契约变更请求、遗留风险）。
2. 是否已 push 到远端 / 在哪个 commit。
3. 任何需要 lead 判断的问题。

---

## 6. 验收通过后 lead 的动作

1. 更新 §1 看板与 §2 AC 台账（状态 + 证据）。
2. 打验收 tag（`m1`、`m2`…）并 push。
3. 按依赖关系确定下一个可开工的流（`WORKSTREAMS.md` §8），给出该流的启动提示词。
4. 若产出影响分工（新增包/扩展点/冻结契约），由 lead 更新 `WORKSTREAMS.md` 并记变更历史。
5. 全部里程碑完成后：出总验收报告（每个 AC 的证据索引、已知洞、v2 路线对照）。

---

## 7. 当前下一棒

**W1（M1）**：启动卡见 [`docs/WORKSTREAMS.md`](WORKSTREAMS.md) §6-W1。
