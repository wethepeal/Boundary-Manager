import type {
  CompiledNetPolicy,
  CompiledNetRule,
  CompiledNetUrlRuleParams,
  NetConfigIssue,
  NetPolicyConfig,
  NormalizedNetPolicy,
  NormalizedUrlRule,
  UrlRuleConfig,
  UrlRuleKind,
  UrlRuleMode,
} from './types.js';
import {
  DEFAULT_EXFIL_MAX_BODY_BYTES,
  DEFAULT_NET_CDP_HOST,
  DEFAULT_NET_CDP_PORT,
  DEFAULT_NET_LIST_MODE,
  DEFAULT_NET_SENSITIVITY,
  DEFAULT_REDIRECT_MAX_HOPS,
  NET_SETTINGS_RULE_ID,
  NetConfigError,
} from './types.js';
import {
  compilePathRulePattern,
  compileRegexRulePattern,
  normalizeHostPattern,
  NetUrlError,
} from './url.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const URL_KINDS: readonly UrlRuleKind[] = ['host', 'path', 'regex'];
const URL_MODES: readonly UrlRuleMode[] = ['black', 'white'];
const LIST_MODES: readonly NetPolicyConfig['mode'][] = ['blacklist', 'whitelist'];
const BROWSER_MODES = ['cdp', 'args-only'] as const;

function issue(issues: NetConfigIssue[], code: string, path: string, message: string): void {
  issues.push({ code, path, message });
}

function validateSensitivity(value: unknown, field: string, issues: NetConfigIssue[]): void {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
    issue(issues, 'BM_NET_INVALID_POLICY', field, '敏感度必须是 0–100 的数字');
  }
}

function validateStringArray(
  value: unknown,
  field: string,
  issues: NetConfigIssue[],
  options: { readonly nonEmpty?: boolean; readonly hostPatterns?: boolean } = {},
): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    issue(issues, 'BM_NET_INVALID_POLICY', field, '必须是字符串数组');
    return;
  }
  value.forEach((item, index) => {
    if (typeof item !== 'string' || item.trim() === '') {
      issue(issues, 'BM_NET_INVALID_POLICY', `${field}[${index}]`, '必须是非空字符串');
      return;
    }
    if (options.hostPatterns === true) {
      try {
        normalizeHostPattern(item);
      } catch (error) {
        issue(
          issues,
          'BM_NET_INVALID_POLICY',
          `${field}[${index}]`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  });
  if (options.nonEmpty === true && value.length === 0) {
    // 空数组本身合法，由调用方决定是否提示（当前不提示）。
  }
}

function validateUrlRule(rule: unknown, index: number, issues: NetConfigIssue[]): void {
  const field = `net.rules[${index}]`;
  if (!isRecord(rule)) {
    issue(issues, 'BM_NET_INVALID_RULE', field, '规则必须是对象');
    return;
  }
  if (rule.id !== undefined) {
    if (typeof rule.id !== 'string' || rule.id.trim() === '') {
      issue(issues, 'BM_NET_INVALID_RULE', `${field}.id`, 'id 若存在必须是非空字符串');
    } else if (rule.id.trim() === NET_SETTINGS_RULE_ID) {
      issue(
        issues,
        'BM_NET_INVALID_RULE',
        `${field}.id`,
        `id 不能使用保留值：${NET_SETTINGS_RULE_ID}`,
      );
    }
  }
  if (typeof rule.pattern !== 'string' || rule.pattern.trim() === '') {
    issue(issues, 'BM_NET_INVALID_RULE', `${field}.pattern`, 'pattern 必填且必须是非空字符串');
  }
  const kind = (rule.kind ?? 'host') as UrlRuleKind;
  if (!URL_KINDS.includes(kind)) {
    issue(issues, 'BM_NET_INVALID_RULE', `${field}.kind`, 'kind 必须是 host | path | regex');
  }
  const mode = (rule.mode ?? 'black') as UrlRuleMode;
  if (!URL_MODES.includes(mode)) {
    issue(issues, 'BM_NET_INVALID_RULE', `${field}.mode`, 'mode 必须是 black | white');
  }
  if (rule.flags !== undefined && typeof rule.flags !== 'string') {
    issue(issues, 'BM_NET_INVALID_RULE', `${field}.flags`, 'flags 必须是字符串');
  }
  if (rule.enabled !== undefined && typeof rule.enabled !== 'boolean') {
    issue(issues, 'BM_NET_INVALID_RULE', `${field}.enabled`, 'enabled 必须是布尔值');
  }
  if (rule.note !== undefined && typeof rule.note !== 'string') {
    issue(issues, 'BM_NET_INVALID_RULE', `${field}.note`, 'note 必须是字符串');
  }
  validateStringArray(rule.tags, `${field}.tags`, issues);

  if (typeof rule.pattern === 'string' && rule.pattern.trim() !== '' && URL_KINDS.includes(kind)) {
    try {
      if (kind === 'host') {
        normalizeHostPattern(rule.pattern);
      } else if (kind === 'path') {
        compilePathRulePattern(rule.pattern);
      } else {
        const flags = typeof rule.flags === 'string' ? rule.flags : undefined;
        compileRegexRulePattern(rule.pattern, flags);
      }
    } catch (error) {
      if (error instanceof NetUrlError) {
        issue(issues, 'BM_NET_INVALID_RULE', `${field}.pattern`, error.message);
      } else {
        throw error;
      }
    }
  }
}

/** 逐字段校验网络配置；不抛异常，供 Studio / CLI / daemon 收集全部字段级错误。 */
export function validateNetPolicy(input: unknown): NetConfigIssue[] {
  const issues: NetConfigIssue[] = [];
  if (input === undefined) return issues;
  if (!isRecord(input)) {
    issue(issues, 'BM_NET_INVALID_POLICY', 'net', '网络配置必须是对象');
    return issues;
  }
  if (input.mode !== undefined && !LIST_MODES.includes(input.mode as NetPolicyConfig['mode'])) {
    issue(issues, 'BM_NET_INVALID_POLICY', 'net.mode', 'mode 必须是 blacklist | whitelist');
  }

  if (input.rules !== undefined && !Array.isArray(input.rules)) {
    issue(issues, 'BM_NET_INVALID_POLICY', 'net.rules', 'rules 必须是数组');
  } else {
    const rules = (input.rules as unknown[] | undefined) ?? [];
    const seen = new Set<string>();
    rules.forEach((rule, index) => {
      validateUrlRule(rule, index, issues);
      if (isRecord(rule) && typeof rule.id === 'string' && rule.id.trim() !== '') {
        if (seen.has(rule.id.trim())) {
          issue(
            issues,
            'BM_NET_DUPLICATE_RULE_ID',
            `net.rules[${index}].id`,
            `规则 id 重复：${rule.id.trim()}`,
          );
        }
        seen.add(rule.id.trim());
      }
    });
  }

  if (input.payment !== undefined) {
    if (!isRecord(input.payment)) {
      issue(issues, 'BM_NET_INVALID_POLICY', 'net.payment', 'payment 必须是对象');
    } else {
      validateSensitivity(input.payment.sensitivity, 'net.payment.sensitivity', issues);
      validateStringArray(input.payment.providerDomains, 'net.payment.providerDomains', issues, {
        hostPatterns: true,
      });
    }
  }

  if (input.exfil !== undefined) {
    if (!isRecord(input.exfil)) {
      issue(issues, 'BM_NET_INVALID_POLICY', 'net.exfil', 'exfil 必须是对象');
    } else {
      validateSensitivity(input.exfil.sensitivity, 'net.exfil.sensitivity', issues);
      if (input.exfil.maxUnknownBodyBytes !== undefined) {
        const value = input.exfil.maxUnknownBodyBytes;
        if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
          issue(
            issues,
            'BM_NET_INVALID_POLICY',
            'net.exfil.maxUnknownBodyBytes',
            'maxUnknownBodyBytes 必须是正整数（字节）',
          );
        }
      }
      validateStringArray(input.exfil.canaries, 'net.exfil.canaries', issues);
      validateStringArray(input.exfil.knownDomains, 'net.exfil.knownDomains', issues, {
        hostPatterns: true,
      });
    }
  }

  if (input.browser !== undefined) {
    if (!isRecord(input.browser)) {
      issue(issues, 'BM_NET_INVALID_POLICY', 'net.browser', 'browser 必须是对象');
    } else {
      if (
        input.browser.mode !== undefined &&
        !BROWSER_MODES.includes(input.browser.mode as (typeof BROWSER_MODES)[number])
      ) {
        issue(issues, 'BM_NET_INVALID_POLICY', 'net.browser.mode', 'mode 必须是 cdp | args-only');
      }
      if (
        input.browser.cdpHost !== undefined &&
        (typeof input.browser.cdpHost !== 'string' || input.browser.cdpHost.trim() === '')
      ) {
        issue(issues, 'BM_NET_INVALID_POLICY', 'net.browser.cdpHost', 'cdpHost 必须是非空字符串');
      }
      if (input.browser.cdpPort !== undefined) {
        const port = input.browser.cdpPort;
        if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
          issue(
            issues,
            'BM_NET_INVALID_POLICY',
            'net.browser.cdpPort',
            'cdpPort 必须是 1–65535 的整数',
          );
        }
      }
    }
  }

  if (input.redirects !== undefined) {
    if (!isRecord(input.redirects)) {
      issue(issues, 'BM_NET_INVALID_POLICY', 'net.redirects', 'redirects 必须是对象');
    } else if (input.redirects.maxHops !== undefined) {
      const hops = input.redirects.maxHops;
      if (typeof hops !== 'number' || !Number.isInteger(hops) || hops < 1 || hops > 50) {
        issue(
          issues,
          'BM_NET_INVALID_POLICY',
          'net.redirects.maxHops',
          'maxHops 必须是 1–50 的整数',
        );
      }
    }
  }
  return issues;
}

function stringList(value: readonly string[] | undefined): string[] {
  return (value ?? []).map((item) => item.trim()).filter((item) => item !== '');
}

function normalizeRule(
  rule: UrlRuleConfig,
  index: number,
  usedIds: Set<string>,
  issues: NetConfigIssue[],
): NormalizedUrlRule {
  const baseId = rule.id?.trim() || `net-rule-${index + 1}`;
  if (baseId === NET_SETTINGS_RULE_ID) {
    throw new NetConfigError({
      code: 'BM_NET_INVALID_RULE',
      path: `net.rules[${index}].id`,
      message: `id 不能使用保留值：${NET_SETTINGS_RULE_ID}`,
    });
  }
  if (usedIds.has(baseId)) {
    throw new NetConfigError({
      code: 'BM_NET_DUPLICATE_RULE_ID',
      path: `net.rules[${index}].id`,
      message: `规则 id 重复：${baseId}`,
    });
  }
  usedIds.add(baseId);
  const kind = rule.kind ?? 'host';
  const mode = rule.mode ?? 'black';
  let normalizedPattern: string;
  try {
    if (kind === 'host') {
      normalizedPattern = normalizeHostPattern(rule.pattern);
    } else if (kind === 'path') {
      normalizedPattern = compilePathRulePattern(rule.pattern).normalizedPattern;
    } else {
      normalizedPattern = compileRegexRulePattern(rule.pattern, rule.flags).normalizedPattern;
    }
  } catch (error) {
    if (error instanceof NetUrlError) {
      const ruleIssue: NetConfigIssue = {
        code: 'BM_NET_INVALID_RULE',
        path: `net.rules[${index}].pattern`,
        message: error.message,
      };
      issues.push(ruleIssue);
      throw new NetConfigError(ruleIssue, issues);
    }
    throw error;
  }
  const tags = stringList(rule.tags);
  const normalized: NormalizedUrlRule = {
    id: baseId,
    pattern: rule.pattern.trim(),
    kind,
    mode,
    enabled: rule.enabled !== false,
    tags,
    normalizedPattern,
    ...(rule.flags === undefined || rule.flags === '' ? {} : { flags: rule.flags }),
    ...(rule.note === undefined ? {} : { note: rule.note }),
  };
  return normalized;
}

/** 校验并补全默认值，得到规范化网络配置。非法配置抛 NetConfigError。 */
export function normalizeNetPolicy(input?: NetPolicyConfig): NormalizedNetPolicy {
  const issues = validateNetPolicy(input);
  if (issues.length > 0) {
    const first = issues[0] as NetConfigIssue;
    throw new NetConfigError(first, issues);
  }
  const config = (input ?? {}) as NetPolicyConfig;
  const usedIds = new Set<string>();
  const rules: NormalizedUrlRule[] = [];
  (config.rules ?? []).forEach((rule, index) => {
    rules.push(normalizeRule(rule, index, usedIds, issues));
  });
  const providerDomains = stringList(config.payment?.providerDomains).map((domain) =>
    normalizeHostPattern(domain),
  );
  const knownDomains = stringList(config.exfil?.knownDomains).map((domain) =>
    normalizeHostPattern(domain),
  );
  return {
    mode: config.mode ?? DEFAULT_NET_LIST_MODE,
    rules,
    payment: {
      sensitivity: config.payment?.sensitivity ?? DEFAULT_NET_SENSITIVITY,
      providerDomains,
    },
    exfil: {
      sensitivity: config.exfil?.sensitivity ?? DEFAULT_NET_SENSITIVITY,
      maxUnknownBodyBytes: config.exfil?.maxUnknownBodyBytes ?? DEFAULT_EXFIL_MAX_BODY_BYTES,
      canaries: stringList(config.exfil?.canaries),
      knownDomains,
    },
    browser: {
      mode: config.browser?.mode ?? 'args-only',
      cdpHost: config.browser?.cdpHost?.trim() || DEFAULT_NET_CDP_HOST,
      cdpPort: config.browser?.cdpPort ?? DEFAULT_NET_CDP_PORT,
    },
    redirects: {
      maxHops: config.redirects?.maxHops ?? DEFAULT_REDIRECT_MAX_HOPS,
    },
  };
}

/**
 * 把网络配置编译为策略快照中的 net 规则：
 * - 一条 `net-policy-settings` 规则携带名单模式（whitelist 模式下未命中即拒绝，需要进入快照）；
 * - 每条启用的 URL 规则编译为一条 `type:'url'` 规则。
 * 配置为 undefined 时不产出任何规则（保持与未接入 net 的快照字节一致）。
 */
export function compileNetPolicy(input?: NetPolicyConfig): CompiledNetPolicy {
  if (input === undefined) {
    return { rules: [], normalized: normalizeNetPolicy(undefined) };
  }
  const normalized = normalizeNetPolicy(input);
  const compiled: CompiledNetRule[] = [
    {
      id: NET_SETTINGS_RULE_ID,
      kind: 'net',
      params: { type: 'settings', mode: normalized.mode },
    },
  ];
  for (const rule of normalized.rules) {
    if (!rule.enabled) continue;
    const params: CompiledNetUrlRuleParams = {
      type: 'url',
      ruleId: rule.id,
      mode: rule.mode,
      kind: rule.kind,
      pattern: rule.pattern,
      normalizedPattern: rule.normalizedPattern,
      ...(rule.flags === undefined ? {} : { flags: rule.flags }),
      ...(rule.tags.length === 0 ? {} : { tags: rule.tags }),
      ...(rule.note === undefined ? {} : { note: rule.note }),
    };
    compiled.push({ id: rule.id, kind: 'net', params });
  }
  return { rules: compiled, normalized };
}

export interface NetPolicyRuleLike {
  readonly id: string;
  readonly kind: 'net';
  readonly params: unknown;
}

/** 供 policy.compilePolicy 直接拼接的规则数组（与 policy 的 CompiledRule 形状兼容）。 */
export function compileNetPolicyRules(input?: NetPolicyConfig): NetPolicyRuleLike[] {
  return compileNetPolicy(input).rules.map((rule) => ({
    id: rule.id,
    kind: rule.kind,
    params: rule.params,
  }));
}
