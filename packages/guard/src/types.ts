import type { GuardPermission, GuardLevel } from './levels.js';

export type GuardResponseKind = 'pass' | 'deny' | 'ask' | 'interrupt';

export interface GuardResponseOverrides {
  readonly read?: GuardResponseKind;
  readonly write?: GuardResponseKind;
  readonly exec?: GuardResponseKind;
}

export interface GuardExceptionConfig {
  readonly id?: string;
  readonly path: string;
  readonly level: number;
  readonly responseOverrides?: GuardResponseOverrides;
  readonly note?: string;
  readonly enabled?: boolean;
}

export interface GuardRuleConfig {
  readonly id?: string;
  readonly path: string;
  readonly level: number;
  /** UI 层继承语义说明；判定使用最长前缀，子规则天然覆盖父规则。 */
  readonly inherit?: boolean;
  readonly exceptions?: readonly GuardExceptionConfig[];
  readonly responseOverrides?: GuardResponseOverrides;
  readonly projectId?: string;
  readonly note?: string;
  readonly enabled?: boolean;
}

export interface ExecAllowlistConfigEntry {
  readonly id?: string;
  readonly exePath: string;
  readonly guardRuleId?: string;
  readonly signer?: string;
  readonly sha256?: string;
  readonly isShell?: boolean;
  readonly authorizedBy?: string;
  readonly enabled?: boolean;
  /** 登记 shell / 运行时类可执行文件时必须显式为 true，表示已完成二次确认。 */
  readonly shellConfirmed?: boolean;
  readonly note?: string;
}

export interface GuardPolicyConfig {
  readonly defaults?: {
    readonly unmatched?: 'allow' | 'deny' | 'audit';
    readonly degradedMode?: 'deny' | 'allow';
  };
  readonly rules?: readonly GuardRuleConfig[];
  readonly execAllowlist?: readonly ExecAllowlistConfigEntry[];
}

export interface GuardPolicyDefaults {
  readonly unknownTool: 'allow' | 'deny' | 'audit';
  readonly degraded: 'deny' | 'audit';
}

export interface CompiledGuardPathParams {
  readonly type: 'path';
  readonly ruleId: string;
  /** 规范路径分段（不把整条绝对路径作为单一字符串写入产物）。 */
  readonly pathParts: readonly string[];
  readonly level: number;
  readonly inherit: boolean;
  readonly exception: boolean;
  readonly parentRuleId?: string;
  readonly responseOverrides?: GuardResponseOverrides;
  readonly projectId?: string;
  readonly note?: string;
}

export interface CompiledGuardExecParams {
  readonly type: 'exec';
  readonly allowlistId: string;
  readonly exeParts: readonly string[];
  readonly guardRuleId?: string;
  readonly sha256?: string;
  readonly signer?: string;
  readonly isShell: boolean;
  readonly authorizedBy?: string;
  readonly note?: string;
}

export type CompiledGuardRuleParams = CompiledGuardPathParams | CompiledGuardExecParams;

export interface CompiledGuardRule {
  readonly id: string;
  readonly kind: 'guard';
  readonly params: CompiledGuardRuleParams;
}

export interface NormalizedGuardException {
  readonly id: string;
  readonly path: string;
  readonly level: GuardLevel;
  readonly normalizedPath: string;
  readonly responseOverrides?: GuardResponseOverrides;
  readonly enabled: boolean;
  readonly note?: string;
}

export interface NormalizedGuardRule {
  readonly id: string;
  readonly path: string;
  readonly level: GuardLevel;
  readonly inherit: boolean;
  readonly enabled: boolean;
  readonly normalizedPath: string;
  readonly exceptions: readonly NormalizedGuardException[];
  readonly responseOverrides?: GuardResponseOverrides;
  readonly projectId?: string;
  readonly note?: string;
}

export interface NormalizedExecAllowlistEntry {
  readonly id: string;
  readonly exePath: string;
  readonly normalizedPath: string;
  readonly isShell: boolean;
  readonly guardRuleId?: string;
  readonly signer?: string;
  readonly sha256?: string;
  readonly authorizedBy?: string;
  readonly enabled: boolean;
  readonly note?: string;
}

export interface NormalizedGuardPolicy {
  readonly defaults: {
    readonly unmatched: 'allow' | 'deny' | 'audit';
    readonly degradedMode: 'deny' | 'allow';
  };
  readonly rules: readonly NormalizedGuardRule[];
  readonly execAllowlist: readonly NormalizedExecAllowlistEntry[];
}

export interface CompiledGuardPolicy {
  readonly rules: readonly CompiledGuardRule[];
  readonly defaults: GuardPolicyDefaults;
  readonly normalized: NormalizedGuardPolicy;
}

export interface GuardConfigIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export class GuardConfigError extends Error {
  readonly code: string;
  readonly field: string;
  readonly issues: readonly GuardConfigIssue[];

  constructor(issue: GuardConfigIssue) {
    super(`${issue.path}: ${issue.message}`);
    this.name = 'GuardConfigError';
    this.code = issue.code;
    this.field = issue.path;
    this.issues = Object.freeze([issue]);
  }
}

export type RequiredGuardPermission = GuardPermission;
