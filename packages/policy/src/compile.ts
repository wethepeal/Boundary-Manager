import type { PolicyDefaults } from '@boundary-manager/core';
import { canonicalJson } from './canonical.js';
import {
  DEFAULT_POLICY_DEFAULTS,
  DEGRADED_MODES,
  PolicyConfigError,
  UNKNOWN_TOOL_MODES,
  type CompiledPolicy,
  type CompiledRule,
  type PolicyConfigInput,
} from './types.js';

function isValidDefaults(value: unknown): value is PolicyDefaults {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  const forDefaults = record as Partial<Record<keyof PolicyDefaults, unknown>>;
  return (
    UNKNOWN_TOOL_MODES.includes(forDefaults.unknownTool as PolicyDefaults['unknownTool']) &&
    DEGRADED_MODES.includes(forDefaults.degraded as PolicyDefaults['degraded'])
  );
}

function isValidRule(value: unknown): value is CompiledRule {
  if (typeof value !== 'object' || value === null) return false;
  const rule = value as Record<string, unknown>;
  return (
    typeof rule.id === 'string' &&
    rule.id.length > 0 &&
    typeof rule.kind === 'string' &&
    rule.kind.length > 0
  );
}

/**
 * 编译并校验策略配置，产出可放入快照的 CompiledPolicy。
 * 纯函数：不读文件、不联网、不读时钟。
 */
export function compilePolicy(input: PolicyConfigInput | CompiledPolicy): CompiledPolicy {
  if (typeof input !== 'object' || input === null) {
    throw new PolicyConfigError('BM_INVALID_POLICY', '策略配置必须是对象');
  }
  const rawRules = (input as { rules?: unknown }).rules;
  if (!Array.isArray(rawRules)) {
    throw new PolicyConfigError('BM_INVALID_POLICY', '策略 rules 必须是数组');
  }

  const rawDefaults = (input as { defaults?: unknown }).defaults;
  let defaults: PolicyDefaults = DEFAULT_POLICY_DEFAULTS;
  if (rawDefaults !== undefined) {
    if (typeof rawDefaults !== 'object' || rawDefaults === null) {
      throw new PolicyConfigError('BM_INVALID_POLICY', '策略 defaults 必须是对象');
    }
    const partial = rawDefaults as { unknownTool?: unknown; degraded?: unknown };
    const merged = {
      unknownTool: partial.unknownTool ?? DEFAULT_POLICY_DEFAULTS.unknownTool,
      degraded: partial.degraded ?? DEFAULT_POLICY_DEFAULTS.degraded,
    };
    if (!isValidDefaults(merged)) {
      throw new PolicyConfigError(
        'BM_INVALID_POLICY',
        '策略 defaults 非法：unknownTool 须为 allow|deny|audit，degraded 须为 deny|audit',
      );
    }
    defaults = Object.freeze(merged);
  }

  const seenIds = new Set<string>();
  const rules: CompiledRule[] = [];
  for (let index = 0; index < rawRules.length; index += 1) {
    const rule: unknown = rawRules[index];
    if (!isValidRule(rule)) {
      throw new PolicyConfigError(
        'BM_INVALID_POLICY',
        `策略 rules[${index}] 非法：需要非空的 id 与 kind`,
      );
    }
    if (seenIds.has(rule.id)) {
      throw new PolicyConfigError('BM_INVALID_POLICY', `规则 id 重复：${rule.id}`);
    }
    seenIds.add(rule.id);
    if (rule.params !== undefined) {
      try {
        canonicalJson(rule.params);
      } catch (error) {
        throw new PolicyConfigError(
          'BM_INVALID_POLICY',
          `规则 ${rule.id} 的 params 不是可序列化的 JSON：${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    rules.push(
      Object.freeze(
        rule.params === undefined
          ? { id: rule.id, kind: rule.kind }
          : { id: rule.id, kind: rule.kind, params: rule.params },
      ),
    );
  }

  return Object.freeze({
    defaults,
    rules: Object.freeze(rules),
  });
}

/**
 * 校验来自快照（可能被篡改或版本不兼容）的 body。
 * 非法返回 undefined，由 evaluate 走 fail-closed 分支。
 */
export function validatePolicyBody(body: unknown): CompiledPolicy | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const record = body as Record<string, unknown>;
  if (!isValidDefaults(record.defaults)) return undefined;
  if (!Array.isArray(record.rules)) return undefined;
  for (const rule of record.rules) {
    if (!isValidRule(rule)) return undefined;
  }
  return body as CompiledPolicy;
}
