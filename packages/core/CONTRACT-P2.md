# Boundary Manager P2（v0.3.0）契约层说明（M8 / W10）

> 仅落实 `docs/PROJECT-PLAN-PHASE2.md` v0.3.0 的 C-P2-01…07 与 M8 契约；
> 不代表 Linux / Codex / WorkBuddy 已实现或已验收。

## 版本结论（C-P2-06）

| 常量 | 值 | 结论 |
|---|---|---|
| `PROTOCOL_VERSION` | 1 | 未改变 HTTP 请求/响应/链格式；破坏性变更才 +1（需先出 ADR） |
| `CONFIG_SCHEMA_VERSION` | 1 | 配置仅允许 additive 可选字段；破坏性 schema 变更才升版 |
| `ADAPTER_CONTRACT_VERSION` | 2 | 新增 additive `AdapterV2`；v1 `Adapter`（detect/normalize）保留 |
| 证据声明格式 | 1 与 2 并行 | `formatVersion: 1` 及 9 项 `knownGaps` 冻结；`2` 由新 verifier 读 |

代码位置：`packages/core/src/version.ts`；契约测试：`tests/contract/version-policy.test.ts`。

## 契约变更索引

- **C-P2-01**：`AdapterId = 'dsh' | 'codex' | 'workbuddy' | 'claude-code'`；
  `SELECTABLE_ADAPTER_IDS` 不含 `claude-code`（保留占位但不可选）。
  文件：`packages/core/src/platform.ts`。
- **C-P2-02**：`AdapterCapabilityReport` / `CapabilityClaim` / `CapabilityLevel` /
  `CapabilityKey` / `HookTrustStatus`；`PlatformInfo.capabilities` 保留并新增可选
  `capabilityReport`。缺失能力为 `unknown`；非 `unknown` 声明必须有探测证据。
  文件：`packages/core/src/capabilities.ts`、`platform.ts`。
- **C-P2-03**：`AdapterV2`（probe/normalize/generate/installPlan/verify/uninstall）
  位于 `packages/adapters/sdk`；安装计划类型 `InstallPlan` 位于 `packages/core/src/install.ts`；
  执行由 `packages/platform` 的 `InstallDriver` 承担。v1 `Adapter` 导出不变。
- **C-P2-04**：`ActionOrigin` 新增可选 `adapterId` / `surface` / `toolCallId` /
  `productVersion`；旧事件不含这些字段时 canonical hash 不变。
  文件：`packages/core/src/action.ts`。
- **C-P2-05**：`EvidenceDeclaration = EvidenceDeclarationV1 | EvidenceDeclarationV2`；
  v1 字段保持原样；v2 增加 host/adapter/capabilities/kek/hookTrust 与 v2 `knownGaps`。
  W10 不改 `packages/evidence` 实现，v2 校验/清单保持/缺口 id 由 W17 实现并冻结。
  文件：`packages/core/src/evidence.ts`。
- **C-P2-07**：平台 `KekProviderV2` + `KekProviderStatus`（available/locked/unavailable/
  corrupt/unknown）与显式降级标记；保持 Windows DPAPI 行为与 v1 密文格式（实现由 W12 做）。
  文件：`packages/platform/src/kek.ts`。

## 平台抽象（`packages/platform`）

W10 只提供接口与测试 fake：`HostInfoProvider`、`HostPaths`、`KekProviderV2`、
`ProcessBackend`（`ProcessSampler` / `ProcessKiller`）、`PackageInventoryProvider`、
`AutostartDriver`、`BrowserOpener`、`InstallDriver`，以及 `PlatformProviders` 聚合与
`createFakePlatformProviders`。Linux/Windows 默认 provider 由 W11 实现，Linux KEK 由 W12 实现。

## 约束

- 依赖方向：`core ← platform ← 功能包`；`policy` 仍不依赖 fs/network/daemon/platform。
- 新适配器必须在 `ActionOrigin` 写 `adapterId`；能力报告未探测项只能为 `unknown`。
- 不确定/未实现的能力不得写成 `enforce`；`claude-code` 不可选。
- 后续需要修改上述契约签名，走新的 W10/W0 契约请求，不得静默改 v1 语义。
