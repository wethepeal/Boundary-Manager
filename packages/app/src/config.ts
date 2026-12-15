import {
  APP_HUMAN_LAUNCH_VALUES,
  APP_MATCH_BY_VALUES,
  APP_SETTINGS_RULE_ID,
  AppConfigError,
  DEFAULT_APP_POLL_INTERVAL_MS,
  DEFAULT_APP_SESSION_WINDOW_MS,
  type AppConfigIssue,
  type AppMatchBy,
  type AppPolicyConfig,
  type AppRuleConfig,
  type CompiledAppPolicy,
  type CompiledAppRule,
  type CompiledAppRuleParams,
  type NormalizedAppPolicy,
  type NormalizedAppRule,
} from './types.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function issue(issues: AppConfigIssue[], code: string, path: string, message: string): void {
  issues.push({ code, path, message });
}

const MIN_POLL_INTERVAL_MS = 50;
const MAX_POLL_INTERVAL_MS = 600_000;
const MAX_SESSION_WINDOW_MS = 3_600_000;

function validateRule(rule: unknown, index: number, issues: AppConfigIssue[]): void {
  const field = `app.rules[${index}]`;
  if (!isRecord(rule)) {
    issue(issues, 'BM_APP_INVALID_RULE', field, '规则必须是对象');
    return;
  }
  if (rule.id !== undefined) {
    if (typeof rule.id !== 'string' || rule.id.trim() === '') {
      issue(issues, 'BM_APP_INVALID_RULE', `${field}.id`, 'id 若存在必须是非空字符串');
    } else if (rule.id.trim() === APP_SETTINGS_RULE_ID) {
      issue(
        issues,
        'BM_APP_INVALID_RULE',
        `${field}.id`,
        `id 不能使用保留值：${APP_SETTINGS_RULE_ID}`,
      );
    }
  }
  const matchBy = (rule.matchBy ?? 'exe') as AppMatchBy;
  if (!APP_MATCH_BY_VALUES.includes(matchBy)) {
    issue(
      issues,
      'BM_APP_INVALID_RULE',
      `${field}.matchBy`,
      'matchBy 必须是 exe | name | signer | hash',
    );
  }
  if (typeof rule.value !== 'string' || rule.value.trim() === '') {
    issue(issues, 'BM_APP_INVALID_RULE', `${field}.value`, 'value 必填且必须是非空字符串');
  } else if (matchBy === 'hash' && !/^[0-9a-fA-F]{64}$/.test(rule.value.trim())) {
    issue(
      issues,
      'BM_APP_INVALID_RULE',
      `${field}.value`,
      'hash 匹配值必须是 64 位十六进制 SHA256',
    );
  }
  for (const key of ['blockLaunch', 'blockBackground', 'enabled'] as const) {
    if (rule[key] !== undefined && typeof rule[key] !== 'boolean') {
      issue(issues, 'BM_APP_INVALID_RULE', `${field}.${key}`, `${key} 必须是布尔值`);
    }
  }
  if (
    rule.humanLaunch !== undefined &&
    !APP_HUMAN_LAUNCH_VALUES.includes(rule.humanLaunch as (typeof APP_HUMAN_LAUNCH_VALUES)[number])
  ) {
    issue(
      issues,
      'BM_APP_INVALID_RULE',
      `${field}.humanLaunch`,
      'humanLaunch 必须是 allow | block',
    );
  }
  if (rule.note !== undefined && typeof rule.note !== 'string') {
    issue(issues, 'BM_APP_INVALID_RULE', `${field}.note`, 'note 必须是字符串');
  }
  if (rule.tags !== undefined) {
    if (!Array.isArray(rule.tags)) {
      issue(issues, 'BM_APP_INVALID_RULE', `${field}.tags`, 'tags 必须是字符串数组');
    } else {
      rule.tags.forEach((tag, tagIndex) => {
        if (typeof tag !== 'string' || tag.trim() === '') {
          issue(
            issues,
            'BM_APP_INVALID_RULE',
            `${field}.tags[${tagIndex}]`,
            'tag 必须是非空字符串',
          );
        }
      });
    }
  }
}

/** 逐字段校验软件禁用配置；不抛异常，供 Studio / CLI / daemon 收集全部字段级错误。 */
export function validateAppPolicy(input: unknown): AppConfigIssue[] {
  const issues: AppConfigIssue[] = [];
  if (input === undefined) return issues;
  if (!isRecord(input)) {
    issue(issues, 'BM_APP_INVALID_POLICY', 'app', '软件禁用配置必须是对象');
    return issues;
  }
  if (input.monitor !== undefined && typeof input.monitor !== 'boolean') {
    issue(issues, 'BM_APP_INVALID_POLICY', 'app.monitor', 'monitor 必须是布尔值');
  }
  if (input.pollIntervalMs !== undefined) {
    const value = input.pollIntervalMs;
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < MIN_POLL_INTERVAL_MS ||
      value > MAX_POLL_INTERVAL_MS
    ) {
      issue(
        issues,
        'BM_APP_INVALID_POLICY',
        'app.pollIntervalMs',
        `pollIntervalMs 必须是 ${MIN_POLL_INTERVAL_MS}–${MAX_POLL_INTERVAL_MS} 的整数（毫秒，默认 2000）`,
      );
    }
  }
  if (input.sessionWindowMs !== undefined) {
    const value = input.sessionWindowMs;
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > MAX_SESSION_WINDOW_MS
    ) {
      issue(
        issues,
        'BM_APP_INVALID_POLICY',
        'app.sessionWindowMs',
        `sessionWindowMs 必须是 0–${MAX_SESSION_WINDOW_MS} 的整数（毫秒，0 表示只按父进程链归因）`,
      );
    }
  }
  if (input.rules !== undefined && !Array.isArray(input.rules)) {
    issue(issues, 'BM_APP_INVALID_POLICY', 'app.rules', 'rules 必须是数组');
  } else {
    const rules = (input.rules as unknown[] | undefined) ?? [];
    const seen = new Set<string>();
    rules.forEach((rule, index) => {
      validateRule(rule, index, issues);
      if (isRecord(rule) && typeof rule.id === 'string' && rule.id.trim() !== '') {
        const id = rule.id.trim();
        if (seen.has(id)) {
          issue(
            issues,
            'BM_APP_DUPLICATE_RULE_ID',
            `app.rules[${index}].id`,
            `规则 id 重复：${id}`,
          );
        }
        seen.add(id);
      }
    });
  }
  return issues;
}

function stringList(value: readonly string[] | undefined): string[] {
  return (value ?? []).map((item) => item.trim()).filter((item) => item !== '');
}

function normalizeRule(
  rule: AppRuleConfig,
  index: number,
  usedIds: Set<string>,
  issues: AppConfigIssue[],
): NormalizedAppRule {
  const baseId = rule.id?.trim() || `app-rule-${index + 1}`;
  if (baseId === APP_SETTINGS_RULE_ID) {
    throw new AppConfigError({
      code: 'BM_APP_INVALID_RULE',
      path: `app.rules[${index}].id`,
      message: `id 不能使用保留值：${APP_SETTINGS_RULE_ID}`,
    });
  }
  if (usedIds.has(baseId)) {
    throw new AppConfigError({
      code: 'BM_APP_DUPLICATE_RULE_ID',
      path: `app.rules[${index}].id`,
      message: `规则 id 重复：${baseId}`,
    });
  }
  usedIds.add(baseId);
  const matchBy = rule.matchBy ?? 'exe';
  if (rule.value.trim() === '') {
    const ruleIssue: AppConfigIssue = {
      code: 'BM_APP_INVALID_RULE',
      path: `app.rules[${index}].value`,
      message: 'value 必填且必须是非空字符串',
    };
    issues.push(ruleIssue);
    throw new AppConfigError(ruleIssue, issues);
  }
  const tags = stringList(rule.tags);
  return {
    id: baseId,
    matchBy,
    value: rule.value.trim(),
    blockLaunch: rule.blockLaunch !== false,
    blockBackground: rule.blockBackground !== false,
    humanLaunch: rule.humanLaunch ?? 'allow',
    enabled: rule.enabled !== false,
    tags,
    ...(rule.note === undefined ? {} : { note: rule.note }),
  };
}

/** 校验并补全默认值，得到规范化软件禁用配置。非法配置抛 AppConfigError。 */
export function normalizeAppPolicy(input?: AppPolicyConfig): NormalizedAppPolicy {
  const issues = validateAppPolicy(input);
  if (issues.length > 0) {
    const first = issues[0] as AppConfigIssue;
    throw new AppConfigError(first, issues);
  }
  const config = (input ?? {}) as AppPolicyConfig;
  const usedIds = new Set<string>();
  const rules: NormalizedAppRule[] = [];
  (config.rules ?? []).forEach((rule, index) => {
    rules.push(normalizeRule(rule, index, usedIds, issues));
  });
  return {
    monitor: config.monitor !== false,
    pollIntervalMs: config.pollIntervalMs ?? DEFAULT_APP_POLL_INTERVAL_MS,
    sessionWindowMs: config.sessionWindowMs ?? DEFAULT_APP_SESSION_WINDOW_MS,
    rules,
  };
}

/**
 * 把软件禁用配置编译为策略快照中的 app 规则：
 * - 一条 `app-policy-settings` 规则标记 app 段存在；
 * - 每条启用的 AppRule 编译为一条 `type:'rule'` 规则（blockLaunch 决定工具参数级判定）。
 * 配置为 undefined 时不产出任何规则（保持与未接入 app 的快照字节一致）。
 */
export function compileAppPolicy(input?: AppPolicyConfig): CompiledAppPolicy {
  if (input === undefined) {
    return { rules: [], normalized: normalizeAppPolicy(undefined) };
  }
  const normalized = normalizeAppPolicy(input);
  const compiled: CompiledAppRule[] = [
    {
      id: APP_SETTINGS_RULE_ID,
      kind: 'app',
      params: { type: 'settings', monitor: normalized.monitor },
    },
  ];
  for (const rule of normalized.rules) {
    if (!rule.enabled) continue;
    const params: CompiledAppRuleParams = {
      type: 'rule',
      ruleId: rule.id,
      matchBy: rule.matchBy,
      value: rule.value,
      blockLaunch: rule.blockLaunch,
      blockBackground: rule.blockBackground,
      humanLaunch: rule.humanLaunch,
      ...(rule.tags.length === 0 ? {} : { tags: rule.tags }),
      ...(rule.note === undefined ? {} : { note: rule.note }),
    };
    compiled.push({ id: rule.id, kind: 'app', params });
  }
  return { rules: compiled, normalized };
}

export interface AppPolicyRuleLike {
  readonly id: string;
  readonly kind: 'app';
  readonly params: unknown;
}

/** 供 policy.compilePolicy 直接拼接的规则数组（与 policy 的 CompiledRule 形状兼容）。 */
export function compileAppPolicyRules(input?: AppPolicyConfig): AppPolicyRuleLike[] {
  return compileAppPolicy(input).rules.map((rule) => ({
    id: rule.id,
    kind: rule.kind,
    params: rule.params,
  }));
}
