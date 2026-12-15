import type { DaemonModule } from './module.js';

/**
 * 守护进程模块注册表（**追加式共享文件**，见 docs/WORKSTREAMS.md §3）。
 * 只允许在文件末尾追加「导入 + daemonModules.push(...)」；不要改写已有行、不要重排。
 * 示例（W3/W4/W5/W6 按需追加）：
 *   import { netDaemonModule } from '@boundary-manager/net';
 *   daemonModules.push(netDaemonModule);
 */
export const daemonModules: DaemonModule[] = [];

import { netDaemonModule } from '@boundary-manager/net/daemon';
daemonModules.push(netDaemonModule);
import { appDaemonModule } from '@boundary-manager/app/daemon';
daemonModules.push(appDaemonModule);
import { vaultDaemonModule } from '@boundary-manager/vault/daemon';
daemonModules.push(vaultDaemonModule);
import { scanDaemonModule } from '@boundary-manager/scan/daemon';
daemonModules.push(scanDaemonModule);
