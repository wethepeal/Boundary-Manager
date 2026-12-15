import type { Decision, NormalizedAction, RuleHit, RuleModule } from '@boundary-manager/core';
import { compileAppPolicy } from './config.js';
import { findMatchingAppRule, toolAppMatchInput, type AppMatchInput } from './matching.js';
import type {
  AppHumanLaunchPolicy,
  AppMatchBy,
  AppPolicyConfig,
  NormalizedAppRule,
} from './types.js';
import { APP_HUMAN_LAUNCH_VALUES, APP_MATCH_BY_VALUES, APP_RULE_INVALID_RULE_ID } from './types.js';

export interface AppCompiledRuleLike {
  readonly id: string;
  readonly kind: string;
  readonly params?: unknown;
}

/** 与 policy.RuleEvaluationContext 结构兼容的求值上下文（app 不依赖 policy 包）。 */
export interface AppEvaluationContextLike {
  readonly rules: readonly AppCompiledRuleLike[];
  readonly defaults?: {
    readonly unknownTool?: string;
    readonly degraded?: string;
  };
  readonly snapshotVersion?: number;
}

export interface ParsedAppRule {
  readonly ruleId: string;
  readonly matchBy: AppMatchBy;
  readonly value: string;
  readonly blockLaunch: boolean;
  readonly blockBackground: boolean;
  readonly humanLaunch: AppHumanLaunchPolicy;
}

export interface ParsedAppPolicy {
  readonly monitor: boolean;
  readonly rules: readonly ParsedAppRule[];
  /** 快照中出现非法 app 规则时记录其 id，判定走 fail-closed。 */
  readonly invalidRuleIds: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMatchBy(value: unknown): value is AppMatchBy {
  return typeof value === 'string' && APP_MATCH_BY_VALUES.includes(value as AppMatchBy);
}

function isHumanLaunch(value: unknown): value is AppHumanLaunchPolicy {
  return (
    typeof value === 'string' && APP_HUMAN_LAUNCH_VALUES.includes(value as AppHumanLaunchPolicy)
  );
}

/** 解析编译进快照的 app 规则；非法规则记入 invalidRuleIds（由求值 fail-closed）。 */
export function parseAppCompiledRules(rules: readonly AppCompiledRuleLike[]): ParsedAppPolicy {
  let monitor = true;
  const parsedRules: ParsedAppRule[] = [];
  const invalidRuleIds: string[] = [];
  for (const rule of rules) {
    if (!isRecord(rule.params)) {
      invalidRuleIds.push(rule.id);
      continue;
    }
    const params = rule.params;
    if (params.type === 'settings') {
      if (typeof params.monitor === 'boolean') {
        monitor = params.monitor;
      } else {
        invalidRuleIds.push(rule.id);
      }
      continue;
    }
    if (params.type !== 'rule') {
      invalidRuleIds.push(rule.id);
      continue;
    }
    const ruleId =
      typeof params.ruleId === 'string' && params.ruleId !== '' ? params.ruleId : rule.id;
    const matchBy = params.matchBy;
    const value = params.value;
    const blockLaunch = params.blockLaunch;
    const blockBackground = params.blockBackground;
    const humanLaunch = params.humanLaunch;
    if (
      !isMatchBy(matchBy) ||
      typeof value !== 'string' ||
      value.trim() === '' ||
      typeof blockLaunch !== 'boolean' ||
      typeof blockBackground !== 'boolean' ||
      !isHumanLaunch(humanLaunch)
    ) {
      invalidRuleIds.push(ruleId);
      continue;
    }
    parsedRules.push({
      ruleId,
      matchBy,
      value: value.trim(),
      blockLaunch,
      blockBackground,
      humanLaunch,
    });
  }
  return { monitor, rules: parsedRules, invalidRuleIds };
}

function denyHit(ruleId: string, code: string, reason: string): RuleHit {
  return { ruleId, decision: { kind: 'deny', ruleId, code, reason } };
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

/**
 * 软件禁用规则求值（纯函数）：只处理 app.launch / app.attach 的 process 目标。
 * - 命中 blockLaunch 规则 → deny（理由含规则 id、匹配维度与值）
 * - 快照含非法 app 规则 → fail-closed deny
 * - 未命中 → undefined（交由默认策略与其他模块）
 * 约束：同步、不读文件、不联网；signer/hash 维度在工具参数级无法取得，不命中。
 */
export function evaluateAppRules(
  action: NormalizedAction,
  rules: readonly AppCompiledRuleLike[],
): RuleHit | undefined {
  if (action.kind !== 'app.launch' && action.kind !== 'app.attach') return undefined;
  const parsed = parseAppCompiledRules(rules);
  if (parsed.invalidRuleIds.length > 0) {
    return denyHit(
      APP_RULE_INVALID_RULE_ID,
      'BM_APP_RULE_INVALID',
      `Boundary Manager 软件禁用规则非法（${parsed.invalidRuleIds.join(', ')}），按 fail-closed 拒绝。`,
    );
  }
  const targets = action.targets.filter((target) => target.type === 'process');
  if (targets.length === 0) return undefined;
  let best: RuleHit | undefined;
  for (const target of targets) {
    const input = toolAppMatchInput(target.value);
    const matched = findMatchingAppRule(
      parsed.rules.filter((rule) => rule.blockLaunch),
      input,
    );
    if (matched === undefined) continue;
    const verb = action.kind === 'app.launch' ? '启动' : '附着到';
    best = chooseStricter(
      best,
      denyHit(
        matched.ruleId,
        'BM_APP_DISABLED',
        `Boundary Manager 软件禁用规则 ${matched.ruleId}：${verb} ${target.value} 命中禁用软件（${matched.matchBy}: ${matched.value}），已拒绝。`,
      ),
    );
  }
  return best;
}

export interface AppRuleModule extends RuleModule {
  readonly kind: 'app';
  evaluate(action: NormalizedAction): RuleHit | undefined;
  evaluateWithContext(
    action: NormalizedAction,
    context: AppEvaluationContextLike,
  ): RuleHit | undefined;
}

/**
 * 软件禁用规则模块（在 policy 的规则注册表末尾登记）。
 * 约束：纯函数、同步、不读文件、不联网。
 */
export const appRuleModule: AppRuleModule = {
  kind: 'app',
  evaluate() {
    return undefined;
  },
  evaluateWithContext(action, context) {
    return evaluateAppRules(action, context.rules);
  },
};

export interface AppLaunchEvaluation {
  readonly target: string;
  readonly kind: 'app.launch' | 'app.attach';
  readonly status: 'allow' | 'deny';
  readonly ruleId?: string;
  readonly code?: string;
  readonly reason?: string;
  readonly decision?: Decision;
}

/**
 * 面向 Studio「目标试算」/ CLI 离线检查的便捷入口：
 * 直接把 AppPolicyConfig 编译后判定一次 app.launch / app.attach（不依赖守护进程，也可在浏览器中使用）。
 */
export function evaluateAppLaunch(
  config: AppPolicyConfig | undefined,
  target: string,
  kind: 'app.launch' | 'app.attach' = 'app.launch',
): AppLaunchEvaluation {
  const compiled = compileAppPolicy(config);
  const action: NormalizedAction = {
    kind,
    targets: [{ type: 'process', value: target }],
    confidence: 'inferred',
    raw: { tool: 'app:check', argsDigest: 'sha256:app-check' },
    origin: { sessionId: 'app-check' },
  };
  const hit = evaluateAppRules(action, compiled.rules);
  if (hit === undefined) {
    return { target, kind, status: 'allow' };
  }
  const decision = hit.decision;
  return {
    target,
    kind,
    status: 'deny',
    ...(hit.ruleId === undefined ? {} : { ruleId: hit.ruleId }),
    ...(decision.code === undefined ? {} : { code: decision.code }),
    ...(decision.reason === undefined ? {} : { reason: decision.reason }),
    decision,
  };
}

/** 供 daemon 使用：把规范化规则转成匹配形状并判断是否需要签名者/哈希元数据。 */
export function appRulesNeedingMetadata(rules: readonly NormalizedAppRule[]): {
  readonly signer: boolean;
  readonly hash: boolean;
} {
  let signer = false;
  let hash = false;
  for (const rule of rules) {
    if (!rule.enabled || !rule.blockBackground) continue;
    if (rule.matchBy === 'signer') signer = true;
    if (rule.matchBy === 'hash') hash = true;
  }
  return { signer, hash };
}

export type { AppMatchInput };
