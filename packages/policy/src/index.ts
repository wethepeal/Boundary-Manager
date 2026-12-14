import type { Evaluation, NormalizedAction, PolicySnapshot } from '@boundary-manager/core';

export type { RuleHit, RuleModule } from '@boundary-manager/core';

/**
 * 契约（M0 冻结）：纯函数、同步、无副作用、不读文件、不发网络。
 * 实现由 W1 在 M1 完成；在此之前调用会抛出 BM_NOT_IMPLEMENTED。
 */
export function evaluate(_snapshot: PolicySnapshot, _action: NormalizedAction): Evaluation {
  throw new Error('BM_NOT_IMPLEMENTED: policy.evaluate（W1 / M1）');
}
