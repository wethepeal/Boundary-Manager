# Boundary Manager v0.3.0-demo.1 — 可体验测试快照

> 日期：2026-12-17 · Tag：`v0.3.0-demo.1`（GitHub prerelease）· 里程碑 tag：`m8`
> Release：https://github.com/wethepeal/Boundary-Manager/releases/tag/v0.3.0-demo.1
> 状态：**W10 / M8 契约层已验收；M9–M13 未开始，二阶段整体尚未实现/验收。**

## 这是什么

- 这是 **M8（W10）验收通过后**的源码快照，供体验、评审与测试使用；不是二阶段完成版，也没有新的用户侧 Linux / Codex / WorkBuddy 功能。
- 可体验的是已经验收的 **v1 Windows + DSH** 能力（M0–M7）：守卫目录、网络与浏览器、软件禁用、加密库与 2FA、脱敏扫描、证据包与离线校验等。
- W10 只落地了二阶段契约与平台抽象：扩展后的 `AdapterId`、结构化能力报告、additive `AdapterV2` SPI、`packages/platform` 接口/fake、`ActionOrigin` 可选适配器字段、Evidence v2 类型与版本策略。详见 `packages/core/CONTRACT-P2.md`。
- 本快照为**源码部署形态**；GitHub Release 自带源码压缩包，不是签名安装包，也不是独立应用商店版本。

## 验收与验证

| 项目 | 结果 |
|---|---|
| 实现提交 | `8048869`（feat(m8): 落地二阶段契约与平台抽象） |
| W0 复跑 `npm run verify` | 全绿：**62 files / 573 tests**（v1 基线 56 files / 527 tests；W10 新增 6 files / 46 tests） |
| 定向合同测试 | `packages/core/test/contract-p2.test.ts`(12)、`packages/adapters/sdk/test/adapter-sdk.test.ts`(7)、`packages/platform/test/platform.test.ts`(11)、`tests/contract/{adapter-v2,platform-boundary,version-policy}.test.ts`(7/4/5) |
| CI | GitHub Actions `CI` success：https://github.com/wethepeal/Boundary-Manager/actions/runs/49842863507 |
| AC 范围 | **AC-P2-C-1…5** 通过（仅契约层）；v1 配置/9 项证据声明/canonical hash 回归通过 |
| 未验证 | M9–M13（Linux 原生运行、KEK/vault、/proc 软件禁用、Codex、WorkBuddy、证据 v2 实现、红队/性能/交付等）均未开始、未验收 |

## 如何体验

1. 从 Release 下载对应源码压缩包（或克隆 `v0.3.0-demo.1` tag）。
2. 在 **Windows 10 22H2 / Windows 11** 上准备 Node `>=24`、pnpm `10.34.10`、DSH `0.3.0-rc.1`。
3. 按 [`docs/USER-GUIDE.md`](USER-GUIDE.md) 的 v1 流程使用隔离数据目录与专用 DSH profile；优先从 `npm run verify`、`npm run dev -- --no-open` 或 `docs/USER-GUIDE.md` 的首次安装步骤开始。
4. 体验时不要使用真实密码/TOTP/令牌做测试，不要直接改自己的 live DSH profile；本快照不要求、也不包含任何真实凭据。

## 边界与注意事项

- **不是二阶段完成版**：Linux、Codex、WorkBuddy 适配尚未实现；看到 AC-P2/计划条目是目标，不是可体验功能。
- W10 没有改变 v1 的用户界面与运行流程；`M2.6/W9` 前端打磨仍未开始。
- v1 按「软约束 + 可审计」定位，不是内核级 EDR；9 项已知空洞仍适用，详见 `docs/PROJECT-PLAN-PHASE1.md` §9.4 与 `docs/OFFLINE-REVIEW.md`。不要把本 demo 宣传成绝对防绕过/合规证明。
- 本快照仍是源码部署，尚未提供 Linux 安装包、独立 Windows 安装器或签名发布二进制；这些不在本 demo 的承诺范围内。
- 下一个验收目标是 **W11 / M9（Linux 运行基座与系统集成）**；其提示词见 `docs/WORKSTREAMS.md` §14 的 W11 卡。
