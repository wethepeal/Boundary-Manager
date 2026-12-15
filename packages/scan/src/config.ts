import {
  SCAN_LEVELS,
  type ResolvedScanPolicy,
  type ScanConfigIssue,
  type ScanCustomRuleConfig,
  type ScanExclusionConfig,
  type ScanLevel,
  type ScanMode,
  type ScanPolicyConfig,
} from './types.js';

export const DEFAULT_SCAN_ENTROPY_THRESHOLD = 4.0;
export const DEFAULT_SCAN_MAX_FILE_BYTES = 4 * 1024 * 1024;
export const DEFAULT_SCAN_MAX_BLOB_BYTES = 1024 * 1024;
export const MIN_SCAN_ENTROPY_THRESHOLD = 1;
export const MAX_SCAN_ENTROPY_THRESHOLD = 8;
export const MAX_SCAN_FILE_BYTES = 1024 * 1024 * 1024;

export class ScanConfigError extends Error {
  readonly code: string;
  readonly issues: readonly ScanConfigIssue[];

  constructor(issues: readonly ScanConfigIssue[]) {
    const first = issues[0] ?? {
      code: 'BM_SCAN_INVALID_POLICY',
      path: 'scan',
      message: '扫描配置非法',
    };
    super(`${first.path}: ${first.message}`);
    this.name = 'ScanConfigError';
    this.code = first.code;
    this.issues = Object.freeze([...issues]);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function issue(issues: ScanConfigIssue[], code: string, path: string, message: string): void {
  issues.push({ code, path, message });
}

function isLevel(value: unknown): value is ScanLevel {
  return typeof value === 'string' && (SCAN_LEVELS as readonly string[]).includes(value);
}

function validateCustomRule(
  rule: unknown,
  index: number,
  issues: ScanConfigIssue[],
  seenIds: Set<string>,
): void {
  const base = `scan.rules.custom[${index}]`;
  if (!isRecord(rule)) {
    issue(issues, 'BM_SCAN_INVALID_RULE', base, '自定义规则必须是对象');
    return;
  }
  if (rule.id !== undefined) {
    if (typeof rule.id !== 'string' || rule.id.trim() === '') {
      issue(issues, 'BM_SCAN_INVALID_RULE', `${base}.id`, 'id 若存在必须是非空字符串');
    } else if (!/^[A-Za-z0-9._-]+$/.test(rule.id.trim())) {
      issue(
        issues,
        'BM_SCAN_INVALID_RULE',
        `${base}.id`,
        'id 只能包含字母、数字、点、下划线与连字符',
      );
    } else if (seenIds.has(rule.id.trim())) {
      issue(issues, 'BM_SCAN_DUPLICATE_RULE_ID', `${base}.id`, `规则 id 重复：${rule.id.trim()}`);
    } else {
      seenIds.add(rule.id.trim());
    }
  }
  if (typeof rule.name !== 'string' || rule.name.trim() === '') {
    issue(issues, 'BM_SCAN_INVALID_RULE', `${base}.name`, 'name 必填且必须是非空字符串');
  }
  if (rule.type !== 'keyword' && rule.type !== 'regex') {
    issue(issues, 'BM_SCAN_INVALID_RULE', `${base}.type`, 'type 必须是 keyword 或 regex');
  }
  if (typeof rule.pattern !== 'string' || rule.pattern === '') {
    issue(issues, 'BM_SCAN_INVALID_RULE', `${base}.pattern`, 'pattern 必填且必须是非空字符串');
  }
  if (rule.flags !== undefined) {
    if (typeof rule.flags !== 'string' || !/^[ims]*$/.test(rule.flags)) {
      issue(issues, 'BM_SCAN_INVALID_RULE', `${base}.flags`, 'flags 只能包含 i / m / s');
    }
  }
  if (rule.level !== undefined && !isLevel(rule.level)) {
    issue(issues, 'BM_SCAN_INVALID_RULE', `${base}.level`, 'level 必须是 L0–L4');
  }
  if (rule.caseSensitive !== undefined && typeof rule.caseSensitive !== 'boolean') {
    issue(issues, 'BM_SCAN_INVALID_RULE', `${base}.caseSensitive`, 'caseSensitive 必须是布尔值');
  }
  if (rule.description !== undefined && typeof rule.description !== 'string') {
    issue(issues, 'BM_SCAN_INVALID_RULE', `${base}.description`, 'description 必须是字符串');
  }
  if (rule.type === 'regex' && typeof rule.pattern === 'string' && rule.pattern !== '') {
    const flags = typeof rule.flags === 'string' && /^[ims]*$/.test(rule.flags) ? rule.flags : '';
    if (rule.flags === undefined || /^[ims]*$/.test(String(rule.flags))) {
      try {
        // 仅做语法校验；实际匹配时再加 g 标志。
        new RegExp(rule.pattern, flags);
      } catch (error) {
        issue(
          issues,
          'BM_SCAN_INVALID_REGEX',
          `${base}.pattern`,
          `正则无法编译：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
}

/**
 * 逐字段校验 scan 配置；不抛异常，供 adapter-dsh / Studio / CLI / daemon 收集字段级错误。
 * 路径前缀使用 `scan.*`。
 */
export function validateScanPolicy(input: unknown): ScanConfigIssue[] {
  const issues: ScanConfigIssue[] = [];
  if (input === undefined) return issues;
  if (!isRecord(input)) {
    issue(issues, 'BM_SCAN_INVALID_POLICY', 'scan', '扫描配置必须是对象');
    return issues;
  }
  const mode = (input.mode ?? 'blacklist') as ScanMode;
  if (mode !== 'blacklist' && mode !== 'whitelist') {
    issue(issues, 'BM_SCAN_INVALID_POLICY', 'scan.mode', 'mode 必须是 blacklist 或 whitelist');
  }
  if (input.include !== undefined) {
    if (!Array.isArray(input.include)) {
      issue(issues, 'BM_SCAN_INVALID_POLICY', 'scan.include', 'include 必须是字符串数组');
    } else {
      input.include.forEach((pattern, index) => {
        if (typeof pattern !== 'string' || pattern.trim() === '') {
          issue(
            issues,
            'BM_SCAN_INVALID_POLICY',
            `scan.include[${index}]`,
            'include 项必须是非空字符串',
          );
        }
      });
      if (mode === 'whitelist' && input.include.length === 0) {
        issue(
          issues,
          'BM_SCAN_WHITELIST_EMPTY',
          'scan.include',
          '白名单模式至少需要一条 include（路径或 glob）',
        );
      }
    }
  } else if (mode === 'whitelist') {
    issue(
      issues,
      'BM_SCAN_WHITELIST_EMPTY',
      'scan.include',
      '白名单模式至少需要一条 include（路径或 glob）',
    );
  }
  if (input.exclude !== undefined) {
    if (!Array.isArray(input.exclude)) {
      issue(issues, 'BM_SCAN_INVALID_POLICY', 'scan.exclude', 'exclude 必须是数组');
    } else {
      input.exclude.forEach((item, index) => {
        const base = `scan.exclude[${index}]`;
        if (!isRecord(item)) {
          issue(issues, 'BM_SCAN_INVALID_POLICY', base, '排除项必须是对象');
          return;
        }
        if (typeof item.path !== 'string' || item.path.trim() === '') {
          issue(issues, 'BM_SCAN_INVALID_POLICY', `${base}.path`, '排除项 path 必填且非空');
        }
        if (typeof item.reason !== 'string' || item.reason.trim() === '') {
          issue(
            issues,
            'BM_SCAN_EXCLUSION_REASON_REQUIRED',
            `${base}.reason`,
            '排除项必须写明非空 reason（审计要求，否则不允许保存）',
          );
        }
      });
    }
  }
  if (input.excludedRules !== undefined) {
    if (!Array.isArray(input.excludedRules)) {
      issue(issues, 'BM_SCAN_INVALID_POLICY', 'scan.excludedRules', 'excludedRules 必须是数组');
    } else {
      input.excludedRules.forEach((item, index) => {
        const base = `scan.excludedRules[${index}]`;
        if (!isRecord(item)) {
          issue(issues, 'BM_SCAN_INVALID_POLICY', base, '规则排除项必须是对象');
          return;
        }
        if (typeof item.id !== 'string' || item.id.trim() === '') {
          issue(issues, 'BM_SCAN_INVALID_POLICY', `${base}.id`, '规则排除项 id 必填且非空');
        }
        if (typeof item.reason !== 'string' || item.reason.trim() === '') {
          issue(
            issues,
            'BM_SCAN_EXCLUSION_REASON_REQUIRED',
            `${base}.reason`,
            '规则排除项必须写明非空 reason（审计要求，否则不允许保存）',
          );
        }
      });
    }
  }
  if (input.entropyEnabled !== undefined && typeof input.entropyEnabled !== 'boolean') {
    issue(issues, 'BM_SCAN_INVALID_POLICY', 'scan.entropyEnabled', 'entropyEnabled 必须是布尔值');
  }
  if (input.entropyThreshold !== undefined) {
    const value = input.entropyThreshold;
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < MIN_SCAN_ENTROPY_THRESHOLD ||
      value > MAX_SCAN_ENTROPY_THRESHOLD
    ) {
      issue(
        issues,
        'BM_SCAN_INVALID_POLICY',
        'scan.entropyThreshold',
        `entropyThreshold 必须是 ${MIN_SCAN_ENTROPY_THRESHOLD}–${MAX_SCAN_ENTROPY_THRESHOLD} 的数字（bits/char，默认 ${DEFAULT_SCAN_ENTROPY_THRESHOLD}）`,
      );
    }
  }
  for (const key of ['maxFileBytes', 'maxBlobBytes'] as const) {
    if (input[key] !== undefined) {
      const value = input[key];
      if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        value < 1 ||
        value > MAX_SCAN_FILE_BYTES
      ) {
        issue(
          issues,
          'BM_SCAN_INVALID_POLICY',
          `scan.${key}`,
          `${key} 必须是 1–${MAX_SCAN_FILE_BYTES} 的整数（字节）`,
        );
      }
    }
  }
  if (input.history !== undefined && typeof input.history !== 'boolean') {
    issue(issues, 'BM_SCAN_INVALID_POLICY', 'scan.history', 'history 必须是布尔值');
  }
  if (input.minLevel !== undefined && !isLevel(input.minLevel)) {
    issue(issues, 'BM_SCAN_INVALID_POLICY', 'scan.minLevel', 'minLevel 必须是 L0–L4');
  }
  if (input.llmReview !== undefined) {
    if (!isRecord(input.llmReview)) {
      issue(issues, 'BM_SCAN_INVALID_POLICY', 'scan.llmReview', 'llmReview 必须是对象');
    } else if (
      input.llmReview.enabled !== undefined &&
      typeof input.llmReview.enabled !== 'boolean'
    ) {
      issue(
        issues,
        'BM_SCAN_INVALID_POLICY',
        'scan.llmReview.enabled',
        'llmReview.enabled 必须是布尔值（默认 false，且必须先脱敏）',
      );
    }
  }
  if (input.rules !== undefined) {
    if (!isRecord(input.rules)) {
      issue(issues, 'BM_SCAN_INVALID_POLICY', 'scan.rules', 'rules 必须是对象');
    } else if (input.rules.custom !== undefined) {
      if (!Array.isArray(input.rules.custom)) {
        issue(issues, 'BM_SCAN_INVALID_POLICY', 'scan.rules.custom', 'custom 必须是数组');
      } else {
        const seen = new Set<string>();
        input.rules.custom.forEach((rule, index) => {
          validateCustomRule(rule, index, issues, seen);
        });
      }
    }
  }
  return issues;
}

/** 校验并补全默认值；非法时抛出 ScanConfigError（含字段级 issues）。 */
export function normalizeScanPolicy(input: ScanPolicyConfig | undefined): ResolvedScanPolicy {
  const issues = validateScanPolicy(input);
  if (issues.length > 0) throw new ScanConfigError(issues);
  const value = input ?? {};
  const exclude: ScanExclusionConfig[] = (value.exclude ?? []).map((item) => ({
    path: item.path.trim(),
    reason: item.reason.trim(),
  }));
  const excludedRules = (value.excludedRules ?? []).map((item) => ({
    id: item.id.trim(),
    reason: item.reason.trim(),
  }));
  const usedIds = new Set<string>();
  const customRules: (ScanCustomRuleConfig & { id: string })[] = (value.rules?.custom ?? []).map(
    (rule, index) => {
      const id = rule.id?.trim() || `custom-${index + 1}`;
      if (usedIds.has(id)) {
        throw new ScanConfigError([
          {
            code: 'BM_SCAN_DUPLICATE_RULE_ID',
            path: `scan.rules.custom[${index}].id`,
            message: `规则 id 重复：${id}`,
          },
        ]);
      }
      usedIds.add(id);
      return { ...rule, id };
    },
  );
  return {
    mode: value.mode ?? 'blacklist',
    include: (value.include ?? []).map((pattern) => pattern.trim()).filter((item) => item !== ''),
    exclude,
    excludedRules,
    entropyEnabled: value.entropyEnabled !== false,
    entropyThreshold: value.entropyThreshold ?? DEFAULT_SCAN_ENTROPY_THRESHOLD,
    maxFileBytes: value.maxFileBytes ?? DEFAULT_SCAN_MAX_FILE_BYTES,
    maxBlobBytes: value.maxBlobBytes ?? DEFAULT_SCAN_MAX_BLOB_BYTES,
    history: value.history === true,
    minLevel: value.minLevel ?? 'L0',
    llmReviewEnabled: value.llmReview?.enabled === true,
    customRules,
  };
}

/** 返回扫描配置的深拷贝形态（用于保存/同步时不污染调用方对象）。 */
export function cloneScanPolicyConfig(input: ScanPolicyConfig | undefined): ScanPolicyConfig {
  if (input === undefined) return {};
  const issues = validateScanPolicy(input);
  if (issues.length > 0) throw new ScanConfigError(issues);
  return JSON.parse(JSON.stringify(input)) as ScanPolicyConfig;
}
