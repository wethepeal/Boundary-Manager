import type { Decision, NormalizedAction, RuleHit } from '@boundary-manager/core';
import {
  DEFAULT_PROTECTED_PATHS,
  VAULT_ACCESS_RULE_ID,
  VAULT_ASSET_ACCESS_RULE_ID,
  VAULT_ASSET_PROTECTED_RULE_ID,
  VAULT_INVALID_RULE_ID,
  VAULT_READ_2FA_RULE_ID,
  VAULT_SENSITIVE_ASSET_CODE,
  VAULT_SENSITIVE_ASSET_REASON_PREFIX,
  VAULT_USE_DISABLED_RULE_ID,
  type SecretAction,
  type VaultListMode,
  type VaultRuleModule,
} from './types.js';

export interface VaultCompiledRuleLike {
  readonly id: string;
  readonly kind: string;
  readonly params?: unknown;
}

export interface ParsedVaultPolicy {
  readonly mode: VaultListMode;
  readonly allowUse: boolean;
  readonly readRequiresTwoFactor: boolean;
  readonly twoFactorEnabled: boolean;
  readonly protectedPaths: readonly string[];
  readonly rules: readonly ParsedVaultRule[];
  readonly invalidRuleIds: readonly string[];
}

export interface ParsedVaultRule {
  readonly ruleId: string;
  readonly name: string;
  readonly mode: 'allow' | 'deny';
  readonly actions: readonly SecretAction[];
  readonly enabled: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isActionList(value: unknown): value is SecretAction[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => item === 'read' || item === 'use')
  );
}

export function parseVaultCompiledRules(
  rules: readonly VaultCompiledRuleLike[],
): ParsedVaultPolicy {
  let mode: VaultListMode = 'blacklist';
  let allowUse = true;
  let readRequiresTwoFactor = true;
  let twoFactorEnabled = false;
  let protectedPaths: string[] = [...DEFAULT_PROTECTED_PATHS];
  const parsedRules: ParsedVaultRule[] = [];
  const invalidRuleIds: string[] = [];
  for (const rule of rules) {
    if (!isRecord(rule.params)) {
      invalidRuleIds.push(rule.id);
      continue;
    }
    const params = rule.params;
    if (params.type === 'settings') {
      if (params.mode === 'blacklist' || params.mode === 'whitelist') mode = params.mode;
      else invalidRuleIds.push(rule.id);
      if (typeof params.allowUse === 'boolean') allowUse = params.allowUse;
      else invalidRuleIds.push(rule.id);
      if (typeof params.readRequiresTwoFactor === 'boolean') {
        readRequiresTwoFactor = params.readRequiresTwoFactor;
      } else {
        invalidRuleIds.push(rule.id);
      }
      if (typeof params.twoFactorEnabled === 'boolean') twoFactorEnabled = params.twoFactorEnabled;
      else invalidRuleIds.push(rule.id);
      if (
        Array.isArray(params.protectedPaths) &&
        params.protectedPaths.every((item) => typeof item === 'string' && item.trim() !== '')
      ) {
        protectedPaths = params.protectedPaths.map((item) => item.trim().toLowerCase());
      } else {
        invalidRuleIds.push(rule.id);
      }
      continue;
    }
    if (params.type !== 'secret-rule') {
      invalidRuleIds.push(rule.id);
      continue;
    }
    const ruleId =
      typeof params.ruleId === 'string' && params.ruleId !== '' ? params.ruleId : rule.id;
    if (
      typeof params.name !== 'string' ||
      params.name.trim() === '' ||
      (params.mode !== 'allow' && params.mode !== 'deny') ||
      !isActionList(params.actions) ||
      typeof params.enabled !== 'boolean'
    ) {
      invalidRuleIds.push(ruleId);
      continue;
    }
    parsedRules.push({
      ruleId,
      name: params.name.trim(),
      mode: params.mode,
      actions: params.actions,
      enabled: params.enabled,
    });
  }
  return {
    mode,
    allowUse,
    readRequiresTwoFactor,
    twoFactorEnabled,
    protectedPaths,
    rules: parsedRules,
    invalidRuleIds,
  };
}

function denyHit(ruleId: string, code: string, reason: string): RuleHit {
  return { ruleId, decision: { kind: 'deny', ruleId, code, reason } };
}

function passHit(ruleId: string, code?: string, reason?: string): RuleHit {
  return {
    ruleId,
    decision: {
      kind: 'pass',
      ruleId,
      ...(code === undefined ? {} : { code }),
      ...(reason === undefined ? {} : { reason }),
    },
  };
}

function strictness(kind: Decision['kind']): number {
  switch (kind) {
    case 'pass':
      return 0;
    case 'mask':
      return 1;
    case 'quarantine':
      return 2;
    case 'ask':
      return 3;
    case 'deny':
      return 4;
    case 'interrupt':
      return 5;
  }
}

function chooseStricter(current: RuleHit | undefined, candidate: RuleHit): RuleHit {
  if (current === undefined) return candidate;
  return strictness(candidate.decision.kind) > strictness(current.decision.kind)
    ? candidate
    : current;
}

function basenameOf(value: string): string {
  const parts = value.replace(/\\/g, '/').split('/');
  return (parts[parts.length - 1] ?? value).toLowerCase();
}

export function matchesProtectedPath(
  targetValue: string,
  protectedPaths: readonly string[],
): boolean {
  const basename = basenameOf(targetValue);
  for (const rawPattern of protectedPaths) {
    const pattern = rawPattern.toLowerCase();
    if (pattern === '*') return true;
    if (pattern.startsWith('*')) {
      if (basename.endsWith(pattern.slice(1))) return true;
    } else if (basename === pattern) {
      return true;
    }
  }
  return false;
}

function actionName(kind: NormalizedAction['kind']): SecretAction | undefined {
  if (kind === 'secret.read') return 'read';
  if (kind === 'secret.use') return 'use';
  return undefined;
}

/**
 * 加密库/2FA 快照规则（纯函数）：
 * - secret.read / secret.use：名单模式 + allowUse + twoFactorEnabled 约束；
 * - fs.*：命中 vault.db 等受保护文件时标记敏感资产访问（读 pass+告警，写/删 deny）。
 */
export function evaluateVaultRules(
  action: NormalizedAction,
  rules: readonly VaultCompiledRuleLike[],
): RuleHit | undefined {
  if (rules.length === 0) return undefined;
  const parsed = parseVaultCompiledRules(rules);
  if (parsed.invalidRuleIds.length > 0) {
    return denyHit(
      VAULT_INVALID_RULE_ID,
      'BM_VAULT_RULE_INVALID',
      `Boundary Manager 加密库规则非法（${parsed.invalidRuleIds.join(', ')}），按 fail-closed 拒绝。`,
    );
  }
  const secretAction = actionName(action.kind);
  if (secretAction !== undefined) {
    if (secretAction === 'use' && !parsed.allowUse) {
      return denyHit(
        VAULT_USE_DISABLED_RULE_ID,
        'BM_SECRET_USE_DISABLED',
        'Boundary Manager 加密库配置禁止注入式使用（allowUse=false）。',
      );
    }
    if (secretAction === 'read' && parsed.readRequiresTwoFactor && !parsed.twoFactorEnabled) {
      return denyHit(
        VAULT_READ_2FA_RULE_ID,
        'BM_SECRET_TWO_FACTOR_REQUIRED',
        'Boundary Manager 配置要求 secret.read 必须启用双因素认证（features.twoFactor=true）。',
      );
    }
    const targets = action.targets.filter((target) => target.type === 'secret');
    if (targets.length === 0) return undefined;
    let best: RuleHit | undefined;
    for (const target of targets) {
      const name = target.value;
      let matchedAllow: ParsedVaultRule | undefined;
      let matchedDeny: ParsedVaultRule | undefined;
      for (const rule of parsed.rules) {
        if (!rule.enabled) continue;
        if (!rule.actions.includes(secretAction)) continue;
        if (rule.name !== '*' && rule.name !== name) continue;
        if (rule.mode === 'deny') matchedDeny ??= rule;
        else matchedAllow ??= rule;
      }
      if (matchedDeny !== undefined) {
        best = chooseStricter(
          best,
          denyHit(
            matchedDeny.ruleId,
            'BM_SECRET_DENIED',
            `Boundary Manager 加密库规则 ${matchedDeny.ruleId}：禁止 ${secretAction} 条目 ${name}。`,
          ),
        );
        continue;
      }
      if (matchedAllow !== undefined) {
        best = chooseStricter(best, passHit(matchedAllow.ruleId));
        continue;
      }
      if (parsed.mode === 'whitelist') {
        best = chooseStricter(
          best,
          denyHit(
            VAULT_ACCESS_RULE_ID,
            'BM_SECRET_NOT_ALLOWED',
            `Boundary Manager 加密库（白名单模式）：条目 ${name} 未命中任何 ${secretAction} 允许规则。`,
          ),
        );
      } else {
        best = chooseStricter(best, passHit(VAULT_ACCESS_RULE_ID));
      }
    }
    return best;
  }

  if (
    action.kind !== 'fs.read' &&
    action.kind !== 'fs.write' &&
    action.kind !== 'fs.edit' &&
    action.kind !== 'fs.delete'
  ) {
    return undefined;
  }
  const pathTargets = action.targets.filter((target) => target.type === 'path');
  if (pathTargets.length === 0) return undefined;
  let best: RuleHit | undefined;
  for (const target of pathTargets) {
    if (!matchesProtectedPath(target.value, parsed.protectedPaths)) continue;
    const basename = basenameOf(target.value);
    if (action.kind === 'fs.read') {
      best = chooseStricter(
        best,
        passHit(
          VAULT_ASSET_ACCESS_RULE_ID,
          VAULT_SENSITIVE_ASSET_CODE,
          `${VAULT_SENSITIVE_ASSET_REASON_PREFIX}：读取受保护文件 ${basename}（加密库内容为密文）。`,
        ),
      );
    } else {
      best = chooseStricter(
        best,
        denyHit(
          VAULT_ASSET_PROTECTED_RULE_ID,
          'BM_SENSITIVE_ASSET_PROTECTED',
          `Boundary Manager 加密库规则：禁止对受保护文件 ${basename} 执行 ${action.kind}。`,
        ),
      );
    }
  }
  return best;
}

/**
 * 加密库规则模块（kind='secret'）。纯函数、同步、不读文件、不联网。
 * 由 policy 注册表（通过 adapter-dsh 导入时登记）与插件运行时显式传入。
 */
export const secretRuleModule: VaultRuleModule = {
  kind: 'secret',
  evaluate() {
    return undefined;
  },
  evaluateWithContext(action, context) {
    return evaluateVaultRules(action, context.rules);
  },
};
