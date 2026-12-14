import type { NormalizedAction } from './action.js';
import type { Decision } from './decision.js';

export type AuditEventKind = 'decision' | 'action' | 'alert' | 'admin' | 'scan';

export interface AuditDecision {
  readonly kind: Decision['kind'];
  readonly ruleId?: string;
  readonly reason?: string;
  readonly latencyUs?: number;
}

export interface AuditHuman {
  readonly challengeId?: string;
  readonly approvedBy?: 'totp' | 'confirm';
}

/** 审计事件信封（§5.5）。hash 覆盖除自身外的全部字段。 */
export interface AuditEvent {
  readonly id: string;
  readonly ts: string;
  readonly seq: number;
  readonly prevHash: string;
  readonly kind: AuditEventKind;
  readonly action?: NormalizedAction;
  readonly decision?: AuditDecision;
  readonly human?: AuditHuman;
  readonly hash: string;
}
