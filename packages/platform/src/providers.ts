import type { AutostartDriver } from './autostart.js';
import type { BrowserOpener } from './browser.js';
import type { HostInfoProvider, HostPaths, HostPlatform } from './host.js';
import type { InstallDriver } from './install.js';
import type { PackageInventoryProvider } from './inventory.js';
import type { KekProviderV2 } from './kek.js';
import type { ProcessBackend } from './process.js';

/**
 * 平台 provider 聚合：功能包只通过该接口获取平台差异，
 * 不得绕过 provider 直接硬编码 /proc、HOME 或系统命令。
 * Windows/Linux 默认实现由 W11 提供；Linux KEK provider 由 W12 提供。
 */
export interface PlatformProviders {
  readonly platform: HostPlatform;
  readonly host: HostInfoProvider;
  readonly paths: HostPaths;
  readonly kek: KekProviderV2;
  readonly process: ProcessBackend;
  readonly inventory: PackageInventoryProvider;
  readonly autostart: AutostartDriver;
  readonly browser: BrowserOpener;
  readonly installer: InstallDriver;
  close?(): Promise<void>;
}
