import {
  compilePolicy,
  type CompiledPolicy,
  type PolicyConfigInput,
} from '@boundary-manager/policy';
import { compileNetPolicyRules } from '@boundary-manager/net';
import { compileAppPolicyRules } from '@boundary-manager/app';
import { compileVaultPolicyRules } from '@boundary-manager/vault';
import {
  canonicalizeGuardPath,
  compileGuardPolicy,
  type CompiledGuardPolicy,
  type CompileGuardPolicyOptions,
} from '@boundary-manager/guard';
import { resolveBoundaryConfig } from './config.js';
import type { BoundaryConfig, ResolvedBoundaryConfig } from './types.js';

export interface CompiledBoundaryPolicy {
  readonly resolved: ResolvedBoundaryConfig;
  readonly guard: CompiledGuardPolicy;
  readonly policyInput: PolicyConfigInput;
  readonly body: CompiledPolicy;
}

/**
 * 把 Studio/CLI 配置编译为签名快照 body。
 * 生成/守护进程侧可传 null 关闭真实路径解析（纯词法，用于离线测试）。
 */
export function compileBoundaryPolicy(
  config: BoundaryConfig,
  options: {
    readonly canonicalizePath?: ((path: string) => string) | null;
  } & CompileGuardPolicyOptions = {},
): CompiledBoundaryPolicy {
  const resolved = resolveBoundaryConfig(config);
  const canonicalizePath =
    options.canonicalizePath === null
      ? (path: string) => path
      : (options.canonicalizePath ?? ((path: string) => canonicalizeGuardPath(path)));
  const guardInput = resolved.features.guard
    ? resolved.guard
    : {
        defaults: resolved.guard.defaults,
        rules: [],
        execAllowlist: [],
      };
  const guard = compileGuardPolicy(guardInput, {
    canonicalizePath,
  });
  const policyInput: PolicyConfigInput = {
    defaults: guard.defaults,
    rules: [
      ...guard.rules,
      ...(resolved.features.net ? compileNetPolicyRules(resolved.net) : []),
      ...(resolved.features.app ? compileAppPolicyRules(resolved.app) : []),
      ...(resolved.features.vault
        ? compileVaultPolicyRules(resolved.vault, {
            twoFactorEnabled: resolved.features.twoFactor,
          })
        : []),
    ],
  };
  return {
    resolved,
    guard,
    policyInput,
    body: compilePolicy(policyInput),
  };
}
