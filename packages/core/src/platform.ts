import type { AdapterCapabilityReport } from './capabilities.js';

/**
 * 适配器族 id（C-P2-01）。
 * - dsh：v1 已验收支持；
 * - codex / workbuddy：P2 目标实现（W15/W16），本契约不表示已实现；
 * - claude-code：保留的历史占位，不可被选择为受支持目标。
 */
export const ADAPTER_IDS = Object.freeze(['dsh', 'codex', 'workbuddy', 'claude-code'] as const);

export type AdapterId = (typeof ADAPTER_IDS)[number];

/** 可被选择为目标的适配器（claude-code 不在其中）。 */
export const SELECTABLE_ADAPTER_IDS = Object.freeze(['dsh', 'codex', 'workbuddy'] as const);

export type SelectableAdapterId = (typeof SELECTABLE_ADAPTER_IDS)[number];

/** 保留但不可选的适配器占位。 */
export const RESERVED_ADAPTER_IDS = Object.freeze(['claude-code'] as const);

/**
 * 穷尽映射：AdapterId 每增加/重命名成员都必须同时更新这里（Record 由 tsc 检查）。
 */
export const ADAPTER_METADATA: Readonly<
  Record<AdapterId, { readonly selectable: boolean; readonly note: string }>
> = Object.freeze({
  dsh: Object.freeze({ selectable: true, note: 'v1 已验收；P2 保持' }),
  codex: Object.freeze({ selectable: true, note: 'P2 目标（W15 实现），契约不代表已实现' }),
  workbuddy: Object.freeze({ selectable: true, note: 'P2 目标（W16 实现），契约不代表已实现' }),
  'claude-code': Object.freeze({ selectable: false, note: '历史占位；不可选择为受支持目标' }),
});

export function isAdapterId(value: unknown): value is AdapterId {
  return typeof value === 'string' && (ADAPTER_IDS as readonly string[]).includes(value);
}

export function isSelectableAdapterId(value: unknown): value is SelectableAdapterId {
  return typeof value === 'string' && (SELECTABLE_ADAPTER_IDS as readonly string[]).includes(value);
}

/**
 * P2 通用适配器选择形状（v1 dsh 的 config.target: 'dsh' 保持不变）。
 * claude-code 可出现在 AdapterId 类型中，但被 isSelectableAdapterId 拒绝。
 */
export interface AdapterSelectionConfig {
  readonly adapterId: AdapterId;
  readonly surface?: string;
}

export type Capability =
  | 'tool.preExecute'
  | 'tool.guard'
  | 'fs.intent'
  | 'cua.prepare'
  | 'approval'
  | 'postExecute'
  | 'mcp';

export interface PlatformInfo {
  readonly adapter: AdapterId;
  readonly installed: boolean;
  readonly version?: string;
  readonly capabilities: readonly Capability[];
  /**
   * P2 additive：结构化能力报告（host/surface/version/level/evidence）。
   * 旧消费者继续读 capabilities；新消费者不得仅凭旧数组断言完整能力。
   */
  readonly capabilityReport?: AdapterCapabilityReport;
}
