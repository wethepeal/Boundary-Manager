import type { Decision, NormalizedAction, RuleHit, RuleModule } from '@boundary-manager/core';
import { compileNetPolicy } from './config.js';
import type { NetListMode, NetPolicyConfig, UrlRuleKind, UrlRuleMode } from './types.js';
import {
  DEFAULT_NET_LIST_MODE,
  NET_BLOCKED_SCHEME_RULE_ID,
  NET_DEFAULT_WHITELIST_RULE_ID,
  NET_INVALID_URL_RULE_ID,
} from './types.js';
import {
  classifyNetTarget,
  compileUrlRuleMatcher,
  selectBestUrlRule,
  type CompiledUrlMatcher,
  type NormalizedUrl,
} from './url.js';

export interface NetCompiledRuleLike {
  readonly id: string;
  readonly kind: string;
  readonly params?: unknown;
}

/** 与 policy.RuleEvaluationContext 结构兼容的求值上下文（net 不依赖 policy 包）。 */
export interface NetEvaluationContextLike {
  readonly rules: readonly NetCompiledRuleLike[];
  readonly defaults?: {
    readonly unknownTool?: string;
    readonly degraded?: string;
  };
  readonly snapshotVersion?: number;
}

export interface ParsedNetPolicy {
  readonly mode: NetListMode;
  readonly matchers: readonly CompiledUrlMatcher[];
  /** 快照中出现非法 net 规则时记录其 id，判定走 fail-closed。 */
  readonly invalidRuleIds: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isKind(value: unknown): value is UrlRuleKind {
  return value === 'host' || value === 'path' || value === 'regex';
}

function isMode(value: unknown): value is UrlRuleMode {
  return value === 'black' || value === 'white';
}

/** 解析编译进快照的 net 规则；非法规则记入 invalidRuleIds（由求值 fail-closed）。 */
export function parseNetCompiledRules(rules: readonly NetCompiledRuleLike[]): ParsedNetPolicy {
  let mode: NetListMode = DEFAULT_NET_LIST_MODE;
  const matchers: CompiledUrlMatcher[] = [];
  const invalidRuleIds: string[] = [];
  for (const rule of rules) {
    if (!isRecord(rule.params)) continue;
    const params = rule.params;
    if (params.type === 'settings') {
      if (params.mode === 'blacklist' || params.mode === 'whitelist') {
        mode = params.mode;
      } else {
        invalidRuleIds.push(rule.id);
      }
      continue;
    }
    if (params.type !== undefined && params.type !== 'url') continue;
    const pattern = params.pattern;
    const kind = params.kind;
    const ruleMode = params.mode;
    const id = typeof params.ruleId === 'string' && params.ruleId !== '' ? params.ruleId : rule.id;
    if (typeof pattern !== 'string' || !isKind(kind) || !isMode(ruleMode)) {
      invalidRuleIds.push(id);
      continue;
    }
    const flags = typeof params.flags === 'string' ? params.flags : undefined;
    try {
      matchers.push(
        compileUrlRuleMatcher({
          id,
          kind,
          mode: ruleMode,
          pattern,
          ...(flags === undefined ? {} : { flags }),
        }),
      );
    } catch {
      invalidRuleIds.push(id);
    }
  }
  return { mode, matchers, invalidRuleIds };
}

export interface NetUrlOutcome {
  readonly status: 'pass' | 'deny' | 'skip' | 'no-match';
  readonly ruleId?: string;
  readonly code?: string;
  readonly reason?: string;
  readonly matchedRule?: {
    readonly id: string;
    readonly kind: UrlRuleKind;
    readonly mode: UrlRuleMode;
    readonly pattern: string;
  };
}

/** 对单个已规范化 URL 套用网络名单：黑名单命中阻断；白名单模式未命中阻断。 */
export function evaluateNormalizedNetUrl(
  url: NormalizedUrl,
  parsed: ParsedNetPolicy,
): NetUrlOutcome {
  const selection = selectBestUrlRule(url, parsed.matchers);
  if (selection !== undefined) {
    const { matcher } = selection;
    const matchedRule = {
      id: matcher.id,
      kind: matcher.kind,
      mode: matcher.mode,
      pattern: matcher.pattern,
    };
    if (matcher.mode === 'black') {
      return {
        status: 'deny',
        ruleId: matcher.id,
        code: 'BM_NET_BLACKLIST',
        reason: `Boundary Manager 网络规则 ${matcher.id}：域名 ${url.host} 命中黑名单（${matcher.kind}: ${matcher.pattern}），阻断访问 ${url.canonical}。`,
        matchedRule,
      };
    }
    return {
      status: 'pass',
      ruleId: matcher.id,
      matchedRule,
    };
  }
  if (parsed.mode === 'whitelist') {
    return {
      status: 'deny',
      ruleId: NET_DEFAULT_WHITELIST_RULE_ID,
      code: 'BM_NET_NOT_WHITELISTED',
      reason: `Boundary Manager 网络规则（白名单模式）：域名 ${url.host} 未命中任何白名单规则，阻断访问 ${url.canonical}。`,
    };
  }
  return { status: 'no-match' };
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
 * 网络名单求值（纯函数）：只处理 net.request / net.navigate 的 url 目标。
 * - 黑名单命中 → deny（理由含域名与规则 id）
 * - 白名单规则命中 → pass（更具体的规则覆盖黑名单，如 host 黑 + path 白例外）
 * - 白名单模式未命中 → deny；黑名单模式未命中 → 返回 undefined（交由默认策略）
 * - 非法/不支持协议 URL → fail-closed deny；DSH web_search 的 search: 伪目标跳过
 */
export function evaluateNetRules(
  action: NormalizedAction,
  rules: readonly NetCompiledRuleLike[],
): RuleHit | undefined {
  if (action.kind !== 'net.request' && action.kind !== 'net.navigate') return undefined;
  const urlTargets = action.targets.filter((target) => target.type === 'url');
  if (urlTargets.length === 0) return undefined;
  const parsed = parseNetCompiledRules(rules);
  if (parsed.invalidRuleIds.length > 0) {
    return denyHit(
      'net-rule-invalid',
      'BM_NET_RULE_INVALID',
      `Boundary Manager 网络规则非法（${parsed.invalidRuleIds.join(', ')}），按 fail-closed 拒绝。`,
    );
  }
  if (parsed.matchers.length === 0 && parsed.mode === 'blacklist') {
    // 没有名单规则且为黑名单模式：不干预（交回默认策略）。
    return undefined;
  }
  let best: RuleHit | undefined;
  for (const target of urlTargets) {
    const classification = classifyNetTarget(target.value);
    if (classification.kind === 'skip') continue;
    if (classification.kind === 'error') {
      const blockedScheme = classification.code === 'BM_NET_BLOCKED_SCHEME';
      const ruleId = blockedScheme ? NET_BLOCKED_SCHEME_RULE_ID : NET_INVALID_URL_RULE_ID;
      best = chooseStricter(
        best,
        denyHit(
          ruleId,
          classification.code,
          `Boundary Manager 网络规则：${classification.message}，按 fail-closed 拒绝。`,
        ),
      );
      continue;
    }
    const outcome = evaluateNormalizedNetUrl(classification.url, parsed);
    if (outcome.status === 'deny') {
      best = chooseStricter(
        best,
        denyHit(
          outcome.ruleId ?? NET_INVALID_URL_RULE_ID,
          outcome.code ?? 'BM_NET_DENIED',
          outcome.reason ?? '命中网络规则',
        ),
      );
    } else if (outcome.status === 'pass') {
      const ruleId = outcome.ruleId ?? 'net-allow';
      best = chooseStricter(best, { ruleId, decision: { kind: 'pass', ruleId } });
    }
  }
  return best;
}

export interface NetRuleModule extends RuleModule {
  readonly kind: 'net';
  evaluate(action: NormalizedAction): RuleHit | undefined;
  evaluateWithContext(
    action: NormalizedAction,
    context: NetEvaluationContextLike,
  ): RuleHit | undefined;
}

/**
 * 网络规则模块（在 policy 的规则注册表末尾登记）。
 * 约束：纯函数、同步、不读文件、不联网；规范化只依赖 WHATWG URL 解析。
 */
export const netRuleModule: NetRuleModule = {
  kind: 'net',
  evaluate() {
    return undefined;
  },
  evaluateWithContext(action, context) {
    return evaluateNetRules(action, context.rules);
  },
};

export interface NetUrlEvaluation {
  readonly input: string;
  readonly status: 'pass' | 'deny' | 'skip';
  readonly decision: Decision;
  readonly canonical?: string;
  readonly host?: string;
  readonly port?: number | null;
  readonly scheme?: string;
  readonly hadUserinfo?: boolean;
  readonly hadTrailingDot?: boolean;
  readonly ruleId?: string;
  readonly matchedRule?: {
    readonly id: string;
    readonly kind: UrlRuleKind;
    readonly mode: UrlRuleMode;
    readonly pattern: string;
  };
  readonly reason?: string;
}

/**
 * 面向 Studio「URL 试算」/ CLI 离线检查的便捷入口：
 * 直接把 NetPolicyConfig 编译后判定一个 URL（不依赖守护进程，也可在浏览器中使用）。
 */
export function evaluateNetUrl(
  config: NetPolicyConfig | undefined,
  input: string,
): NetUrlEvaluation {
  const compiled = compileNetPolicy(config);
  const parsed = parseNetCompiledRules(compiled.rules);
  if (parsed.invalidRuleIds.length > 0) {
    return {
      input,
      status: 'deny',
      decision: {
        kind: 'deny',
        ruleId: 'net-rule-invalid',
        code: 'BM_NET_RULE_INVALID',
        reason: `Boundary Manager 网络规则非法（${parsed.invalidRuleIds.join(', ')}），按 fail-closed 拒绝。`,
      },
      reason: '非法规则',
    };
  }
  const classification = classifyNetTarget(input);
  if (classification.kind === 'skip') {
    return {
      input,
      status: 'skip',
      decision: { kind: 'pass', code: 'BM_NET_SKIPPED', reason: classification.reason },
      reason: classification.reason,
    };
  }
  if (classification.kind === 'error') {
    const blockedScheme = classification.code === 'BM_NET_BLOCKED_SCHEME';
    const ruleId = blockedScheme ? NET_BLOCKED_SCHEME_RULE_ID : NET_INVALID_URL_RULE_ID;
    return {
      input,
      status: 'deny',
      decision: {
        kind: 'deny',
        ruleId,
        code: classification.code,
        reason: `Boundary Manager 网络规则：${classification.message}，按 fail-closed 拒绝。`,
      },
      ruleId,
      reason: classification.message,
    };
  }
  const url = classification.url;
  const outcome = evaluateNormalizedNetUrl(url, parsed);
  const base = {
    input,
    canonical: url.canonical,
    host: url.host,
    port: url.port,
    scheme: url.scheme,
    hadUserinfo: url.hadUserinfo,
    hadTrailingDot: url.hadTrailingDot,
  };
  if (outcome.status === 'deny') {
    return {
      ...base,
      status: 'deny',
      decision: {
        kind: 'deny',
        ...(outcome.ruleId === undefined ? {} : { ruleId: outcome.ruleId }),
        ...(outcome.code === undefined ? {} : { code: outcome.code }),
        ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
      },
      ...(outcome.ruleId === undefined ? {} : { ruleId: outcome.ruleId }),
      ...(outcome.matchedRule === undefined ? {} : { matchedRule: outcome.matchedRule }),
      ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
    };
  }
  if (outcome.status === 'pass') {
    return {
      ...base,
      status: 'pass',
      decision: {
        kind: 'pass',
        ...(outcome.ruleId === undefined ? {} : { ruleId: outcome.ruleId }),
      },
      ...(outcome.ruleId === undefined ? {} : { ruleId: outcome.ruleId }),
      ...(outcome.matchedRule === undefined ? {} : { matchedRule: outcome.matchedRule }),
    };
  }
  return { ...base, status: 'pass', decision: { kind: 'pass' } };
}
