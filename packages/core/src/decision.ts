export type DecisionKind = 'pass' | 'deny' | 'interrupt' | 'ask' | 'mask' | 'quarantine';

/** 策略引擎产出的判定（§5.3）。 */
export interface Decision {
  readonly kind: DecisionKind;
  /** 给 AI 与人类看的拒绝 / 询问理由。 */
  readonly reason?: string;
  /** 命中的规则 id，用于解释与反馈。 */
  readonly ruleId?: string;
  /** 机器可读错误码，例如 BM_GUARD_DENIED。 */
  readonly code?: string;
}

export const PASS: Decision = Object.freeze({ kind: 'pass' });
