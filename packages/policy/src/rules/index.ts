import type { PolicyRuleModule } from '../module.js';

/**
 * 规则模块注册表（**追加式共享文件**，见 docs/WORKSTREAMS.md §3）。
 * 只允许在文件末尾追加「导入 + ruleModules.push(...)」；不要改写已有行、不要重排。
 * 示例（W2/W3/W4 按需追加）：
 *   import { guardRuleModule } from '@boundary-manager/guard';
 *   ruleModules.push(guardRuleModule);
 */
export const ruleModules: PolicyRuleModule[] = [];

import { guardRuleModule } from '@boundary-manager/guard';
ruleModules.push(guardRuleModule);
import { netRuleModule } from '@boundary-manager/net';
ruleModules.push(netRuleModule);
import { appRuleModule } from '@boundary-manager/app';
ruleModules.push(appRuleModule);
