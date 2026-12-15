import type { StudioFeatureDefinition } from '../shared/studio-feature';

/**
 * Studio 功能页注册表（**追加式共享文件**，见 docs/WORKSTREAMS.md §3）。
 * 只允许在文件末尾追加「import + studioFeatures.push(...)」；不要改写已有行。
 * 示例（W3/W4/W5/W6 按需追加）：
 *   import { netFeature } from './net/index';
 *   studioFeatures.push(netFeature);
 */
export const studioFeatures: StudioFeatureDefinition[] = [];

// [追加式] 下方只允许在文件末尾继续追加 import 与 studioFeatures.push(...)
import { guardFeature } from './guard/index';
studioFeatures.push(guardFeature);
import { netFeature } from './net/index';
studioFeatures.push(netFeature);
import { appFeature } from './app/index';
studioFeatures.push(appFeature);
import { twoFactorFeature, vaultFeature } from './vault/index';
studioFeatures.push(vaultFeature, twoFactorFeature);
import { scanFeature } from './scan/index';
studioFeatures.push(scanFeature);
