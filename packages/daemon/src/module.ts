import type { AuditStore } from './audit-store.js';
import type { Router } from './router.js';
import type { SnapshotService } from './snapshots.js';

export type DaemonLogLevel = 'debug' | 'info' | 'warn' | 'error';

export type DaemonLogger = (
  level: DaemonLogLevel,
  message: string,
  meta?: Record<string, unknown>,
) => void;

export interface DaemonModuleContext {
  readonly dataDir: string;
  readonly protocolVersion: number;
  readonly audit: AuditStore;
  readonly snapshots: SnapshotService;
  readonly router: Router;
  readonly log: DaemonLogger;
}

/**
 * 守护进程能力扩展点（W1 建立的追加式接口）。
 * W3/W4/W5/W6 在 packages/daemon/src/modules.ts 末尾追加登记。
 * 约束：模块不得互相 import；register 中通过 context.router 注册自己的路由；
 * 不留删除/编辑审计事件的接口（AC-AU-2）。
 */
export interface DaemonModule {
  readonly id: string;
  register(context: DaemonModuleContext): void | Promise<void>;
  dispose?(): void | Promise<void>;
}
