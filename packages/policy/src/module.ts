import type {
  Decision,
  DecisionKind,
  NormalizedAction,
  PolicyDefaults,
  RuleHit,
  RuleModule,
} from '@boundary-manager/core';
import type { CompiledRule } from './types.js';

/**
 * 规则模块求值时可见的快照上下文。
 * W1 在 policy 层提供该扩展点，保持对 core RuleModule（单参数 evaluate）的向后兼容：
 * 需要读取快照规则的模块实现 evaluateWithContext；只做固定检查的模块实现 evaluate 即可。
 * （契约变更请求：希望 W0 在 core RuleModule 上正式补充 context 参数。）
 */
export interface RuleEvaluationContext {
  /** 仅本模块 kind 的已编译规则，保持快照中的原始顺序。 */
  readonly rules: readonly CompiledRule[];
  readonly defaults: PolicyDefaults;
  readonly snapshotVersion: number;
}

export interface PolicyRuleModule extends RuleModule {
  readonly kind: string;
  evaluate(action: NormalizedAction): RuleHit | undefined;
  /** 可选：优先于 evaluate 调用，可访问快照规则。必须是纯函数。 */
  evaluateWithContext?(
    action: NormalizedAction,
    context: RuleEvaluationContext,
  ): RuleHit | undefined;
}

/** 决策严格度：冲突时取更严格者。 */
export const DECISION_STRICTNESS: Readonly<Record<DecisionKind, number>> = Object.freeze({
  pass: 0,
  mask: 1,
  quarantine: 2,
  ask: 3,
  deny: 4,
  interrupt: 5,
});

export function isDecisionKind(value: unknown): value is DecisionKind {
  return (
    typeof value === 'string' && Object.prototype.hasOwnProperty.call(DECISION_STRICTNESS, value)
  );
}

export function decisionStrictness(kind: DecisionKind): number {
  return DECISION_STRICTNESS[kind];
}

export function isStricterDecision(kind: DecisionKind, than: DecisionKind): boolean {
  return DECISION_STRICTNESS[kind] > DECISION_STRICTNESS[than];
}

export type { Decision };
