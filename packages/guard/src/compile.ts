import { isShellExecutable } from './allowlist.js';
import { isGuardLevel, type GuardLevel } from './levels.js';
import { isAbsoluteGuardPath, normalizeGuardPath, splitGuardPath } from './path.js';
import {
  GuardConfigError,
  type CompiledGuardPolicy,
  type CompiledGuardRule,
  type GuardConfigIssue,
  type GuardExceptionConfig,
  type GuardPolicyConfig,
  type GuardPolicyDefaults,
  type GuardResponseKind,
  type GuardResponseOverrides,
  type GuardRuleConfig,
  type ExecAllowlistConfigEntry,
  type NormalizedExecAllowlistEntry,
  type NormalizedGuardException,
  type NormalizedGuardRule,
} from './types.js';

const RESPONSE_KINDS: readonly GuardResponseKind[] = Object.freeze([
  'pass',
  'deny',
  'ask',
  'interrupt',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateResponseOverrides(
  value: unknown,
  field: string,
  issues: GuardConfigIssue[],
): void {
  if (value === undefined) return;
  if (!isRecord(value)) {
    issues.push({
      code: 'BM_GUARD_INVALID_RESPONSE',
      path: field,
      message: 'responseOverrides 必须是对象',
    });
    return;
  }
  for (const key of ['read', 'write', 'exec'] as const) {
    const response = value[key];
    if (response === undefined) continue;
    if (!RESPONSE_KINDS.includes(response as GuardResponseKind)) {
      issues.push({
        code: 'BM_GUARD_INVALID_RESPONSE',
        path: `${field}.${key}`,
        message: `${key} 的响应必须是 pass|deny|ask|interrupt`,
      });
    }
  }
}

function validateRule(
  rule: unknown,
  index: number,
  issues: GuardConfigIssue[],
): GuardRuleConfig | undefined {
  const field = `guard.rules[${index}]`;
  if (!isRecord(rule)) {
    issues.push({
      code: 'BM_GUARD_INVALID_RULE',
      path: field,
      message: '规则必须是对象',
    });
    return undefined;
  }
  const record = rule as Record<string, unknown>;
  if (record.id !== undefined && (typeof record.id !== 'string' || record.id.trim() === '')) {
    issues.push({
      code: 'BM_GUARD_INVALID_RULE',
      path: `${field}.id`,
      message: 'id 若存在必须是非空字符串',
    });
  }
  if (typeof record.path !== 'string' || record.path.trim() === '') {
    issues.push({
      code: 'BM_GUARD_INVALID_RULE',
      path: `${field}.path`,
      message: 'path 必填且必须是非空字符串',
    });
  } else if (!isAbsoluteGuardPath(record.path)) {
    issues.push({
      code: 'BM_GUARD_INVALID_RULE',
      path: `${field}.path`,
      message: 'path 必须是绝对路径（盘符、UNC 或 POSIX 根）',
    });
  }
  if (!isGuardLevel(record.level)) {
    issues.push({
      code: 'BM_GUARD_INVALID_LEVEL',
      path: `${field}.level`,
      message: 'level 必须是 0 到 7 的整数（r=4, w=2, e=1）',
    });
  }
  if (record.inherit !== undefined && typeof record.inherit !== 'boolean') {
    issues.push({
      code: 'BM_GUARD_INVALID_RULE',
      path: `${field}.inherit`,
      message: 'inherit 必须是布尔值',
    });
  }
  if (record.enabled !== undefined && typeof record.enabled !== 'boolean') {
    issues.push({
      code: 'BM_GUARD_INVALID_RULE',
      path: `${field}.enabled`,
      message: 'enabled 必须是布尔值',
    });
  }
  validateResponseOverrides(record.responseOverrides, `${field}.responseOverrides`, issues);

  if (record.exceptions !== undefined) {
    if (!Array.isArray(record.exceptions)) {
      issues.push({
        code: 'BM_GUARD_INVALID_RULE',
        path: `${field}.exceptions`,
        message: 'exceptions 必须是数组',
      });
    } else {
      record.exceptions.forEach((exception, exceptionIndex) => {
        const exceptionField = `${field}.exceptions[${exceptionIndex}]`;
        if (!isRecord(exception)) {
          issues.push({
            code: 'BM_GUARD_INVALID_RULE',
            path: exceptionField,
            message: '例外规则必须是对象',
          });
          return;
        }
        if (typeof exception.path !== 'string' || exception.path.trim() === '') {
          issues.push({
            code: 'BM_GUARD_INVALID_RULE',
            path: `${exceptionField}.path`,
            message: '例外规则 path 必填',
          });
        } else if (!isAbsoluteGuardPath(exception.path)) {
          issues.push({
            code: 'BM_GUARD_INVALID_RULE',
            path: `${exceptionField}.path`,
            message: '例外规则 path 必须是绝对路径',
          });
        }
        if (!isGuardLevel(exception.level)) {
          issues.push({
            code: 'BM_GUARD_INVALID_LEVEL',
            path: `${exceptionField}.level`,
            message: '例外规则 level 必须是 0 到 7 的整数',
          });
        }
        validateResponseOverrides(
          exception.responseOverrides,
          `${exceptionField}.responseOverrides`,
          issues,
        );
      });
    }
  }
  return rule as unknown as GuardRuleConfig;
}

function validateAllowlistEntry(
  entry: unknown,
  index: number,
  issues: GuardConfigIssue[],
): ExecAllowlistConfigEntry | undefined {
  const field = `guard.execAllowlist[${index}]`;
  if (!isRecord(entry)) {
    issues.push({
      code: 'BM_GUARD_INVALID_ALLOWLIST',
      path: field,
      message: '登记表条目必须是对象',
    });
    return undefined;
  }
  if (typeof entry.exePath !== 'string' || entry.exePath.trim() === '') {
    issues.push({
      code: 'BM_GUARD_INVALID_ALLOWLIST',
      path: `${field}.exePath`,
      message: 'exePath 必填且必须是非空字符串',
    });
  } else if (!isAbsoluteGuardPath(entry.exePath)) {
    issues.push({
      code: 'BM_GUARD_INVALID_ALLOWLIST',
      path: `${field}.exePath`,
      message: 'exePath 必须是绝对路径',
    });
  }
  if (typeof entry.exePath === 'string' && isAbsoluteGuardPath(entry.exePath)) {
    const isShell = isShellExecutable(entry.exePath) || entry.isShell === true;
    if (isShell && entry.shellConfirmed !== true) {
      issues.push({
        code: 'BM_SHELL_CONFIRM_REQUIRED',
        path: `${field}.shellConfirmed`,
        message:
          '登记 shell 或脚本运行时可执行文件等价于放开任意执行；必须完成二次确认并写入 shellConfirmed: true',
      });
    }
  }
  if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') {
    issues.push({
      code: 'BM_GUARD_INVALID_ALLOWLIST',
      path: `${field}.enabled`,
      message: 'enabled 必须是布尔值',
    });
  }
  if (entry.isShell !== undefined && typeof entry.isShell !== 'boolean') {
    issues.push({
      code: 'BM_GUARD_INVALID_ALLOWLIST',
      path: `${field}.isShell`,
      message: 'isShell 必须是布尔值',
    });
  }
  if (entry.shellConfirmed !== undefined && typeof entry.shellConfirmed !== 'boolean') {
    issues.push({
      code: 'BM_GUARD_INVALID_ALLOWLIST',
      path: `${field}.shellConfirmed`,
      message: 'shellConfirmed 必须是布尔值',
    });
  }
  return entry as unknown as ExecAllowlistConfigEntry;
}

/** 逐字段校验守卫策略配置；不抛异常，供 Studio / CLI 收集全部字段级错误。 */
export function validateGuardPolicy(input: unknown): GuardConfigIssue[] {
  const issues: GuardConfigIssue[] = [];
  if (input === undefined) return issues;
  if (!isRecord(input)) {
    issues.push({
      code: 'BM_GUARD_INVALID_POLICY',
      path: 'guard',
      message: 'guard 配置必须是对象',
    });
    return issues;
  }
  const record = input as Record<string, unknown>;
  if (record.defaults !== undefined) {
    if (!isRecord(record.defaults)) {
      issues.push({
        code: 'BM_GUARD_INVALID_POLICY',
        path: 'guard.defaults',
        message: 'defaults 必须是对象',
      });
    } else {
      const defaults = record.defaults;
      if (
        defaults.unmatched !== undefined &&
        !['allow', 'deny', 'audit'].includes(defaults.unmatched as string)
      ) {
        issues.push({
          code: 'BM_GUARD_INVALID_POLICY',
          path: 'guard.defaults.unmatched',
          message: 'unmatched 必须是 allow|deny|audit',
        });
      }
      if (
        defaults.degradedMode !== undefined &&
        !['deny', 'allow'].includes(defaults.degradedMode as string)
      ) {
        issues.push({
          code: 'BM_GUARD_INVALID_POLICY',
          path: 'guard.defaults.degradedMode',
          message: 'degradedMode 必须是 deny|allow',
        });
      }
    }
  }

  if (record.rules !== undefined && !Array.isArray(record.rules)) {
    issues.push({
      code: 'BM_GUARD_INVALID_POLICY',
      path: 'guard.rules',
      message: 'rules 必须是数组',
    });
  } else {
    const rules = (record.rules as unknown[] | undefined) ?? [];
    rules.forEach((rule, index) => validateRule(rule, index, issues));
  }

  if (record.execAllowlist !== undefined && !Array.isArray(record.execAllowlist)) {
    issues.push({
      code: 'BM_GUARD_INVALID_POLICY',
      path: 'guard.execAllowlist',
      message: 'execAllowlist 必须是数组',
    });
  } else {
    const allowlist = (record.execAllowlist as unknown[] | undefined) ?? [];
    allowlist.forEach((entry, index) => validateAllowlistEntry(entry, index, issues));
  }
  return issues;
}

function mergeOverrides(
  parent: GuardResponseOverrides | undefined,
  child: GuardResponseOverrides | undefined,
): GuardResponseOverrides | undefined {
  if (parent === undefined && child === undefined) return undefined;
  return { ...(parent ?? {}), ...(child ?? {}) };
}

export interface CompileGuardPolicyOptions {
  /** 构建/插件侧可传入 canonicalizeGuardPath 以解析符号链接与 8.3 短名。 */
  readonly canonicalizePath?: (path: string) => string;
}

/**
 * 把 Studio/CLI 的守卫配置编译为 RuleModule 可消费的 CompiledRule 列表。
 * 规则 id 保留原值；例外规则编译为独立的高优先级路径规则。
 */
export function compileGuardPolicy(
  input: GuardPolicyConfig | undefined,
  options: CompileGuardPolicyOptions = {},
): CompiledGuardPolicy {
  const issues = validateGuardPolicy(input);
  if (issues.length > 0) {
    const first = issues[0];
    if (first !== undefined) throw new GuardConfigError(first);
  }
  const config = (input ?? {}) as GuardPolicyConfig;
  const canonicalize = options.canonicalizePath ?? ((value: string) => normalizeGuardPath(value));

  const defaults: GuardPolicyDefaults = {
    unknownTool: config.defaults?.unmatched ?? 'allow',
    degraded: config.defaults?.degradedMode === 'allow' ? 'audit' : 'deny',
  };

  const usedRuleIds = new Set<string>();
  const normalizedRules: NormalizedGuardRule[] = [];
  const compiled: CompiledGuardRule[] = [];

  (config.rules ?? []).forEach((rule, index) => {
    const baseId = rule.id ?? `guard-${index + 1}`;
    if (usedRuleIds.has(baseId)) {
      throw new GuardConfigError({
        code: 'BM_GUARD_DUPLICATE_RULE_ID',
        path: `guard.rules[${index}].id`,
        message: `规则 id 重复：${baseId}`,
      });
    }
    usedRuleIds.add(baseId);
    const enabled = rule.enabled !== false;
    const normalizedPath = canonicalize(rule.path);
    const normalizedExceptions: NormalizedGuardException[] = [];
    const exceptions: readonly GuardExceptionConfig[] = rule.exceptions ?? [];

    if (enabled) {
      compiled.push({
        id: baseId,
        kind: 'guard',
        params: {
          type: 'path',
          ruleId: baseId,
          pathParts: [...splitGuardPath(normalizedPath)],
          level: rule.level,
          inherit: rule.inherit !== false,
          exception: false,
          ...(rule.responseOverrides === undefined
            ? {}
            : { responseOverrides: rule.responseOverrides }),
          ...(rule.projectId === undefined ? {} : { projectId: rule.projectId }),
          ...(rule.note === undefined ? {} : { note: rule.note }),
        },
      });
    }

    exceptions.forEach((exception, exceptionIndex) => {
      const exceptionId = exception.id ?? `${baseId}~exception-${exceptionIndex + 1}`;
      if (usedRuleIds.has(exceptionId)) {
        throw new GuardConfigError({
          code: 'BM_GUARD_DUPLICATE_RULE_ID',
          path: `guard.rules[${index}].exceptions[${exceptionIndex}].id`,
          message: `规则 id 重复：${exceptionId}`,
        });
      }
      usedRuleIds.add(exceptionId);
      const exceptionEnabled = exception.enabled !== false;
      const exceptionPath = canonicalize(exception.path);
      const overrides = mergeOverrides(rule.responseOverrides, exception.responseOverrides);
      normalizedExceptions.push({
        id: exceptionId,
        path: exception.path,
        level: exception.level as GuardLevel,
        normalizedPath: exceptionPath,
        enabled: exceptionEnabled,
        ...(overrides === undefined ? {} : { responseOverrides: overrides }),
        ...(exception.note === undefined ? {} : { note: exception.note }),
      });
      if (enabled && exceptionEnabled) {
        compiled.push({
          id: exceptionId,
          kind: 'guard',
          params: {
            type: 'path',
            ruleId: exceptionId,
            pathParts: [...splitGuardPath(exceptionPath)],
            level: exception.level,
            inherit: false,
            exception: true,
            parentRuleId: baseId,
            ...(overrides === undefined ? {} : { responseOverrides: overrides }),
            ...(rule.projectId === undefined ? {} : { projectId: rule.projectId }),
            ...(exception.note === undefined ? {} : { note: exception.note }),
          },
        });
      }
    });

    normalizedRules.push({
      id: baseId,
      path: rule.path,
      level: rule.level as GuardLevel,
      inherit: rule.inherit !== false,
      enabled,
      normalizedPath,
      exceptions: normalizedExceptions,
      ...(rule.responseOverrides === undefined
        ? {}
        : { responseOverrides: rule.responseOverrides }),
      ...(rule.projectId === undefined ? {} : { projectId: rule.projectId }),
      ...(rule.note === undefined ? {} : { note: rule.note }),
    });
  });

  const normalizedAllowlist: NormalizedExecAllowlistEntry[] = [];
  (config.execAllowlist ?? []).forEach((entry, index) => {
    const id = `exec:${entry.id ?? index + 1}`;
    if (usedRuleIds.has(id)) {
      throw new GuardConfigError({
        code: 'BM_GUARD_DUPLICATE_RULE_ID',
        path: `guard.execAllowlist[${index}].id`,
        message: `登记表 id 与规则 id 冲突：${id}`,
      });
    }
    usedRuleIds.add(id);
    const enabled = entry.enabled !== false;
    const normalizedPath = canonicalize(entry.exePath);
    const isShell = isShellExecutable(entry.exePath) || entry.isShell === true;
    normalizedAllowlist.push({
      id,
      exePath: entry.exePath,
      normalizedPath,
      isShell,
      enabled,
      ...(entry.guardRuleId === undefined ? {} : { guardRuleId: entry.guardRuleId }),
      ...(entry.signer === undefined ? {} : { signer: entry.signer }),
      ...(entry.sha256 === undefined ? {} : { sha256: entry.sha256 }),
      ...(entry.authorizedBy === undefined ? {} : { authorizedBy: entry.authorizedBy }),
      ...(entry.note === undefined ? {} : { note: entry.note }),
    });
    if (enabled) {
      compiled.push({
        id,
        kind: 'guard',
        params: {
          type: 'exec',
          allowlistId: id,
          exeParts: [...splitGuardPath(normalizedPath)],
          ...(entry.guardRuleId === undefined ? {} : { guardRuleId: entry.guardRuleId }),
          ...(entry.sha256 === undefined ? {} : { sha256: entry.sha256 }),
          ...(entry.signer === undefined ? {} : { signer: entry.signer }),
          isShell,
          ...(entry.authorizedBy === undefined ? {} : { authorizedBy: entry.authorizedBy }),
          ...(entry.note === undefined ? {} : { note: entry.note }),
        },
      });
    }
  });

  return {
    rules: Object.freeze(compiled),
    defaults: Object.freeze(defaults),
    normalized: Object.freeze({
      defaults: Object.freeze({
        unmatched: defaults.unknownTool,
        degradedMode: defaults.degraded === 'deny' ? 'deny' : 'allow',
      }),
      rules: Object.freeze(normalizedRules),
      execAllowlist: Object.freeze(normalizedAllowlist),
    }),
  };
}

/** 角色映射到所需权限位（§6.1.2）。 */
export function permissionForActionKind(kind: string): 'read' | 'write' | 'exec' | undefined {
  switch (kind) {
    case 'fs.read':
    case 'secret.read':
      return 'read';
    case 'fs.write':
    case 'fs.edit':
    case 'fs.delete':
      return 'write';
    case 'fs.exec':
      return 'exec';
    default:
      return undefined;
  }
}
