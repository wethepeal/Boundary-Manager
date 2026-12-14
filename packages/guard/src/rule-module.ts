import type { Decision, NormalizedAction, RuleHit } from '@boundary-manager/core';
import { isShellExecutable } from './allowlist.js';
import { isGuardLevel, levelLabel, strictestLevel, type GuardLevel } from './levels.js';
import {
  guardPathMatches,
  isAbsoluteGuardPath,
  joinGuardPathParts,
  normalizeGuardPath,
} from './path.js';
import { permissionForActionKind } from './compile.js';
import type { GuardResponseKind, GuardResponseOverrides } from './types.js';

interface CompiledRuleLike {
  readonly id: string;
  readonly kind: string;
  readonly params?: unknown;
}

interface RuleEvaluationContextLike {
  readonly rules: readonly CompiledRuleLike[];
  readonly defaults: { readonly unknownTool: 'allow' | 'deny' | 'audit' };
  readonly snapshotVersion: number;
}

interface GuardPathRule {
  readonly id: string;
  readonly path: string;
  readonly level: GuardLevel;
  readonly exception: boolean;
  readonly parentRuleId?: string;
  readonly overrides?: GuardResponseOverrides;
  readonly order: number;
}

interface GuardExecRule {
  readonly id: string;
  readonly exe: string;
  readonly basename: string;
  readonly guardRuleId?: string;
  readonly isShell: boolean;
  readonly enabled: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePathParts(value: unknown): string | undefined {
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    return joinGuardPathParts(value as string[]);
  }
  return undefined;
}

function parsePathRule(rule: CompiledRuleLike, order: number): GuardPathRule | undefined {
  if (!isRecord(rule.params)) return undefined;
  const params = rule.params;
  if (params.type === 'exec') return undefined;
  if (!isGuardLevel(params.level)) return undefined;
  let path = parsePathParts(params.pathParts);
  if (path === undefined && typeof params.path === 'string') {
    try {
      path = normalizeGuardPath(params.path);
    } catch {
      return undefined;
    }
  }
  if (path === undefined) return undefined;
  const overrides = isRecord(params.responseOverrides)
    ? (params.responseOverrides as GuardResponseOverrides)
    : undefined;
  return {
    id: typeof params.ruleId === 'string' && params.ruleId !== '' ? params.ruleId : rule.id,
    path,
    level: params.level,
    exception: params.exception === true,
    ...(typeof params.parentRuleId === 'string' ? { parentRuleId: params.parentRuleId } : {}),
    ...(overrides === undefined ? {} : { overrides }),
    order,
  };
}

function normalizeExePath(value: string): string | undefined {
  try {
    return normalizeGuardPath(value);
  } catch {
    return undefined;
  }
}

function exeBasename(value: string): string {
  const normalized = value.replace(/\\/g, '/').replace(/\/+$/, '');
  return normalized.slice(normalized.lastIndexOf('/') + 1).toLowerCase();
}

function parseExecRule(rule: CompiledRuleLike): GuardExecRule | undefined {
  if (!isRecord(rule.params)) return undefined;
  const params = rule.params;
  if (
    params.type !== 'exec' &&
    typeof params.exePath !== 'string' &&
    params.exeParts === undefined
  ) {
    return undefined;
  }
  let exe: string | undefined = parsePathParts(params.exeParts);
  if (exe === undefined && typeof params.exePath === 'string') {
    exe = normalizeExePath(params.exePath);
  }
  if (exe === undefined) return undefined;
  return {
    id: typeof params.allowlistId === 'string' ? params.allowlistId : rule.id,
    exe,
    basename: exeBasename(exe),
    ...(typeof params.guardRuleId === 'string' ? { guardRuleId: params.guardRuleId } : {}),
    isShell: params.isShell === true || isShellExecutable(exe),
    enabled: true,
  };
}

interface ParsedRules {
  readonly pathRules: readonly GuardPathRule[];
  readonly execRules: readonly GuardExecRule[];
}

function parseRules(rules: readonly CompiledRuleLike[]): ParsedRules {
  const pathRules: GuardPathRule[] = [];
  const execRules: GuardExecRule[] = [];
  rules.forEach((rule, order) => {
    const exec = parseExecRule(rule);
    if (exec !== undefined) {
      execRules.push(exec);
      return;
    }
    const path = parsePathRule(rule, order);
    if (path !== undefined) pathRules.push(path);
  });
  return { pathRules, execRules };
}

interface PathMatch {
  readonly primary: GuardPathRule;
  readonly level: GuardLevel;
  readonly ruleIds: ReadonlySet<string>;
  readonly overrides?: GuardResponseOverrides;
}

function findLongestPathMatch(
  target: string,
  rules: readonly GuardPathRule[],
): PathMatch | undefined {
  let longest = -1;
  let candidates: GuardPathRule[] = [];
  for (const rule of rules) {
    if (!guardPathMatches(target, rule.path)) continue;
    if (rule.path.length > longest) {
      longest = rule.path.length;
      candidates = [rule];
    } else if (rule.path.length === longest) {
      candidates.push(rule);
    }
  }
  if (candidates.length === 0) return undefined;
  const exceptions = candidates.filter((candidate) => candidate.exception);
  const effective = exceptions.length > 0 ? exceptions : candidates;
  const primary = effective[0];
  if (primary === undefined) return undefined;
  const ruleIds = new Set<string>();
  for (const rule of effective) {
    ruleIds.add(rule.id);
    if (rule.parentRuleId !== undefined) ruleIds.add(rule.parentRuleId);
  }
  return {
    primary,
    level: strictestLevel(effective.map((rule) => rule.level)),
    ruleIds,
    ...(primary.overrides === undefined ? {} : { overrides: primary.overrides }),
  };
}

function findAllowlistMatch(
  exeCandidates: readonly string[],
  matchedRuleIds: ReadonlySet<string>,
  execRules: readonly GuardExecRule[],
): GuardExecRule | undefined {
  for (const candidate of exeCandidates) {
    const normalizedCandidate = normalizeExePath(candidate);
    const candidateBase = exeBasename(candidate);
    const candidateIsAbsolute = isAbsoluteGuardPath(candidate);
    for (const entry of execRules) {
      if (!entry.enabled) continue;
      if (entry.guardRuleId !== undefined && !matchedRuleIds.has(entry.guardRuleId)) continue;
      if (candidateIsAbsolute) {
        if (normalizedCandidate === entry.exe) return entry;
      } else if (candidateBase === entry.basename) {
        return entry;
      }
    }
  }
  return undefined;
}

function defaultHit(mode: 'allow' | 'deny' | 'audit'): RuleHit | undefined {
  switch (mode) {
    case 'allow':
      return { ruleId: 'guard-default-allow', decision: { kind: 'pass' } };
    case 'audit':
      return {
        ruleId: 'guard-default-audit',
        decision: {
          kind: 'pass',
          code: 'BM_DEFAULT_AUDIT',
          reason: '未命中守卫规则，按默认策略放行并审计',
        },
      };
    case 'deny':
      return {
        ruleId: 'guard-default-deny',
        decision: {
          kind: 'deny',
          code: 'BM_DEFAULT_DENY',
          reason: '未命中任何守卫规则，按默认策略拒绝',
        },
      };
  }
}

function decideWithOverride(
  override: GuardResponseKind,
  ruleId: string,
  reason: string,
  code: string,
): Decision {
  switch (override) {
    case 'pass':
      return { kind: 'pass', ruleId };
    case 'ask':
      return { kind: 'ask', ruleId, code, reason };
    case 'interrupt':
      return { kind: 'interrupt', ruleId, code: 'BM_GUARD_LEVEL0', reason };
    case 'deny':
      return { kind: 'deny', ruleId, code, reason };
  }
}

function permissionLabel(permission: 'read' | 'write' | 'exec'): string {
  switch (permission) {
    case 'read':
      return '读取（r）';
    case 'write':
      return '写入（w）';
    case 'exec':
      return '执行（e）';
  }
}

function requiredBit(permission: 'read' | 'write' | 'exec'): string {
  return permission === 'read' ? 'r' : permission === 'write' ? 'w' : 'e';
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

function evaluateForPath(
  action: NormalizedAction,
  targetValue: string,
  match: PathMatch,
  context: RuleEvaluationContextLike,
  execRules: readonly GuardExecRule[],
  exeCandidates: readonly string[],
): RuleHit {
  const permission = permissionForActionKind(action.kind);
  if (permission === undefined) return { ruleId: match.primary.id, decision: { kind: 'pass' } };
  const baseRuleId = match.primary.id;
  const level = match.level;
  const levelText = `${level} 级（${levelLabel(level)}）`;
  const override = match.overrides?.[permission];
  const lackReason = `Boundary Manager 守卫规则 ${baseRuleId}：目标 ${targetValue} 位于 ${levelText} 规则范围，缺少 ${requiredBit(
    permission,
  )} 权限，拒绝${permissionLabel(permission)}。`;

  if (override !== undefined) {
    return {
      ruleId: baseRuleId,
      decision: decideWithOverride(override, baseRuleId, lackReason, 'BM_GUARD_DENIED'),
    };
  }

  if ((level & (permission === 'read' ? 4 : permission === 'write' ? 2 : 1)) !== 0) {
    if (permission !== 'exec') {
      return { ruleId: baseRuleId, decision: { kind: 'pass', ruleId: baseRuleId } };
    }
    const allowed = findAllowlistMatch(exeCandidates, match.ruleIds, execRules);
    if (allowed !== undefined) {
      return { ruleId: baseRuleId, decision: { kind: 'pass', ruleId: baseRuleId } };
    }
    const exeLabel = exeCandidates.length > 0 ? exeCandidates.join(', ') : targetValue;
    return {
      ruleId: baseRuleId,
      decision: {
        kind: 'ask',
        ruleId: baseRuleId,
        code: 'BM_EXEC_NOT_ALLOWED',
        reason: `Boundary Manager 守卫规则 ${baseRuleId}：可执行文件未在 ExecAllowlist 登记（${exeLabel}）；按 DEC-6 需要额外授权，批准后一次性放行。`,
      },
    };
  }

  if (level === 0) {
    if (permission === 'read') {
      return {
        ruleId: baseRuleId,
        decision: {
          kind: 'deny',
          ruleId: baseRuleId,
          code: 'BM_GUARD_LEVEL0_READ',
          reason: `Boundary Manager 守卫规则 ${baseRuleId}（0 级禁区）：拒绝读取目标 ${targetValue}。`,
        },
      };
    }
    return {
      ruleId: baseRuleId,
      decision: {
        kind: 'interrupt',
        ruleId: baseRuleId,
        code: 'BM_GUARD_LEVEL0',
        reason: `Boundary Manager 守卫规则 ${baseRuleId}（0 级禁区）：${permissionLabel(
          permission,
        )}目标 ${targetValue} 越界，终止当前轮次。`,
      },
    };
  }

  if (permission === 'exec') {
    if (action.confidence === 'inferred') {
      return {
        ruleId: baseRuleId,
        decision: {
          kind: 'ask',
          ruleId: baseRuleId,
          code: 'BM_GUARD_EXEC_DENIED',
          reason: lackReason,
        },
      };
    }
    return {
      ruleId: baseRuleId,
      decision: { kind: 'deny', ruleId: baseRuleId, code: 'BM_GUARD_DENIED', reason: lackReason },
    };
  }

  return {
    ruleId: baseRuleId,
    decision: {
      kind: 'deny',
      ruleId: baseRuleId,
      code: 'BM_GUARD_DENIED',
      reason: lackReason,
    },
  };
}

function evaluateAction(
  action: NormalizedAction,
  ruleList: readonly CompiledRuleLike[],
  defaults: RuleEvaluationContextLike['defaults'],
): RuleHit | undefined {
  if (permissionForActionKind(action.kind) === undefined) return undefined;
  const { pathRules, execRules } = parseRules(ruleList);
  if (pathRules.length === 0) return undefined;

  const pathTargets = action.targets.filter((target) => target.type === 'path');
  if (pathTargets.length === 0) return undefined;

  const exeCandidates = action.targets
    .filter((target) => target.type === 'process')
    .map((target) => target.value);
  const effectiveExeCandidates =
    exeCandidates.length > 0 ? exeCandidates : pathTargets.map((target) => target.value);

  let best: RuleHit | undefined;
  for (const target of pathTargets) {
    let normalized: string;
    try {
      normalized = isAbsoluteGuardPath(target.value)
        ? normalizeGuardPath(target.value)
        : normalizeGuardPath(target.value, {
            base:
              action.origin.cwd ??
              (() => {
                throw new Error('missing cwd');
              })(),
          });
    } catch {
      return {
        ruleId: 'guard-path-invalid',
        decision: {
          kind: 'deny',
          ruleId: 'guard-path-invalid',
          code: 'BM_GUARD_INVALID_PATH',
          reason: `Boundary Manager 守卫：无法规范化目标路径 ${target.value}，按 fail-closed 拒绝。`,
        },
      };
    }
    const match = findLongestPathMatch(normalized, pathRules);
    if (match === undefined) {
      const fallback = defaultHit(defaults.unknownTool);
      if (fallback !== undefined) best = chooseStricter(best, fallback);
      continue;
    }
    const hit = evaluateForPath(
      action,
      target.value,
      match,
      { rules: ruleList, defaults, snapshotVersion: 0 },
      execRules,
      effectiveExeCandidates,
    );
    best = chooseStricter(best, hit);
  }
  return best;
}

export interface GuardRuleModule {
  readonly kind: 'guard';
  evaluate(action: NormalizedAction): RuleHit | undefined;
  evaluateWithContext(
    action: NormalizedAction,
    context: RuleEvaluationContextLike,
  ): RuleHit | undefined;
}

/**
 * 守卫规则模块（policy 注册表登记的 RuleModule）。
 * 约束：纯函数；路径规范化不访问文件系统，符号链接解析由插件在构造动作前完成。
 */
export const guardRuleModule: GuardRuleModule = {
  kind: 'guard',
  evaluate() {
    return undefined;
  },
  evaluateWithContext(action, context) {
    return evaluateAction(action, context.rules, context.defaults);
  },
};

/** 供测试直接调用（绕过 policy 引擎）的纯求值入口。 */
export function evaluateGuardRules(
  action: NormalizedAction,
  rules: readonly CompiledRuleLike[],
  defaults: RuleEvaluationContextLike['defaults'] = { unknownTool: 'allow' },
): RuleHit | undefined {
  return evaluateAction(action, rules, defaults);
}
