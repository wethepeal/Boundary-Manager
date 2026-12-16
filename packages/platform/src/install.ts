import type { InstallPlan } from '@boundary-manager/core';

export interface InstallApplyOptions {
  readonly dryRun?: boolean;
}

export interface InstallApplyResult {
  readonly ok: boolean;
  readonly appliedOperations: number;
  readonly appliedPaths?: readonly string[];
  readonly backupId?: string;
  readonly backupPaths?: readonly string[];
  readonly error?: string;
  readonly code?: string;
  /** 失败后是否已成功回滚（未回滚必须为 false 并披露 error）。 */
  readonly rolledBack?: boolean;
}

export interface InstallRollbackResult {
  readonly ok: boolean;
  readonly restoredPaths?: readonly string[];
  readonly removedPaths?: readonly string[];
  readonly error?: string;
  readonly code?: string;
}

/**
 * 安装驱动（计划 §17.4）：执行适配器给出的可审阅 `InstallPlan`。
 * 先备份、按序执行、失败回滚；只删除自己创建的（或哈希匹配）文件；
 * 应用后的“宿主真的加载 + hook 信任”由适配器 `verify()` 验证，不由本驱动代替。
 */
export interface InstallDriver {
  readonly id: string;
  apply(plan: InstallPlan, options?: InstallApplyOptions): Promise<InstallApplyResult>;
  rollback(plan: InstallPlan, backupId?: string): Promise<InstallRollbackResult>;
}
