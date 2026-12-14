import type { NormalizedAction } from './action.js';
import type { Decision } from './decision.js';

/** 下发给插件的签名策略快照（§5.2）。 */
export interface PolicySnapshot {
  readonly version: number;
  readonly issuedAt: string;
  readonly expiresAt: string;
  /** 对快照规范序列化体的 HMAC-SHA256（设备密钥）。 */
  readonly signature: string;
  /** 规则体：由 @boundary-manager/policy 编译与解释的不透明载体。 */
  readonly body: unknown;
}

export interface PolicyDefaults {
  readonly unknownTool: 'allow' | 'deny' | 'audit';
  readonly degraded: 'deny' | 'audit';
}

/** 一次判定的完整结果（引擎产出的契约形状）。 */
export interface Evaluation {
  readonly decision: Decision;
  readonly snapshotVersion: number;
  readonly latencyUs?: number;
}

/**
 * 规则扩展点（M0 冻结）：功能包实现 RuleModule，W1 在 policy 的注册表里登记。
 * evaluate 必须是纯函数：同步、无副作用、不读文件、不发网络。
 */
export interface RuleHit {
  readonly ruleId: string;
  readonly decision: Decision;
}

export interface RuleModule {
  readonly kind: string;
  evaluate(action: NormalizedAction): RuleHit | undefined;
}
