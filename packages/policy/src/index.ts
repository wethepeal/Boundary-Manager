import type { RuleHit, RuleModule } from '@boundary-manager/core';

export type { RuleHit, RuleModule };
export * from './types.js';
export { canonicalJson } from './canonical.js';
export { compilePolicy, validatePolicyBody } from './compile.js';
export {
  DECISION_STRICTNESS,
  decisionStrictness,
  isDecisionKind,
  isStricterDecision,
  type PolicyRuleModule,
  type RuleEvaluationContext,
} from './module.js';
export {
  SNAPSHOT_SIGNATURE_PREFIX,
  computeSnapshotSignature,
  isSnapshotExpired,
  signSnapshot,
  snapshotSigningPayload,
  verifySnapshot,
  verifySnapshotOrThrow,
  type DeviceKey,
  type SignSnapshotOptions,
  type SnapshotVerification,
  type SnapshotVerifyReason,
} from './snapshot.js';
export {
  createPolicyEvaluator,
  evaluate,
  failClosedEvaluation,
  type EvaluateOptions,
  type PolicyEvaluator,
  type PolicyEvaluatorOptions,
  type PolicyEvaluation,
} from './engine.js';
export { ruleModules } from './rules/index.js';
