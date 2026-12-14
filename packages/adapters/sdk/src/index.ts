import type { AdapterId, NormalizedAction, PlatformInfo } from '@boundary-manager/core';

/**
 * 平台适配器 SPI（M0 冻结）。
 * generate / install 由 W2 在 M2 设计后回填，不在此处提前定型。
 */
export interface Adapter {
  readonly id: AdapterId;
  detect(): Promise<PlatformInfo>;
  normalize(tool: string, args: unknown): readonly NormalizedAction[];
}
