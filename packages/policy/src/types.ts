import type { PolicyDefaults } from '@boundary-manager/core';

/** 快照内单条已编译规则（W1 定义的不透明载体结构，规则语义由各 RuleModule 解释）。 */
export interface CompiledRule {
  readonly id: string;
  readonly kind: string;
  /** 规则模块私有数据；必须是 JSON 可序列化值（会进入快照签名）。 */
  readonly params?: unknown;
}

/** 策略快照体（PolicySnapshot.body 的具体结构）。 */
export interface CompiledPolicy {
  readonly defaults: PolicyDefaults;
  readonly rules: readonly CompiledRule[];
}

export interface PolicyConfigInput {
  readonly defaults?: Partial<PolicyDefaults>;
  readonly rules: readonly CompiledRule[];
}

export const DEFAULT_POLICY_DEFAULTS: PolicyDefaults = Object.freeze({
  unknownTool: 'allow' as const,
  degraded: 'deny' as const,
});

export const UNKNOWN_TOOL_MODES: readonly PolicyDefaults['unknownTool'][] = Object.freeze([
  'allow',
  'deny',
  'audit',
]);

export const DEGRADED_MODES: readonly PolicyDefaults['degraded'][] = Object.freeze([
  'deny',
  'audit',
]);

export class PolicyConfigError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'PolicyConfigError';
    this.code = code;
  }
}
