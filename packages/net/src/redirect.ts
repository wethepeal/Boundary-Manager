import type { AuditEvent, Decision, NormalizedAction } from '@boundary-manager/core';
import { compileNetPolicy } from './config.js';
import type { NetPolicyConfig } from './types.js';
import {
  NET_BLOCKED_SCHEME_RULE_ID,
  NET_INVALID_URL_RULE_ID,
  NET_REDIRECT_LIMIT_RULE_ID,
} from './types.js';
import { classifyNetTarget, type NormalizedUrl } from './url.js';
import { evaluateNormalizedNetUrl, parseNetCompiledRules } from './rule-module.js';

export type NetAuditDraft = Omit<AuditEvent, 'seq' | 'prevHash' | 'hash'>;

export interface RedirectChainHop {
  readonly raw: string;
  readonly canonical?: string;
  readonly normalized?: NormalizedUrl;
}

export interface RedirectChainEvaluation {
  readonly decision: Decision;
  readonly blocked: boolean;
  /** 被阻断的跳数下标（0 起）；未阻断时为 undefined。 */
  readonly blockedIndex?: number;
  readonly ruleId?: string;
  readonly reason: string;
  readonly hops: readonly RedirectChainHop[];
  readonly original: string;
  readonly intermediates: readonly string[];
  readonly final: string;
  readonly maxHops: number;
}

export interface RedirectAuditOptions {
  readonly now: Date;
  readonly eventIdPrefix: string;
  /** 对跳转链材料计算的 HMAC/SHA256 摘要（审计只存摘要，不存原始参数）。 */
  readonly argsDigest: string;
  readonly sessionId?: string;
  readonly actionKind?: 'net.request' | 'net.navigate';
}

export function redirectChainDigestMaterial(hops: readonly string[]): string {
  return hops.join('\n');
}

/**
 * 逐跳校验重定向链（§6.2.1）：每一跳都按规范化 URL + 同一份网络名单判定，
 * 一旦某跳命中黑名单（或白名单模式未命中）就在该跳阻断；超过 maxHops 也在跳转处阻断。
 */
export function evaluateRedirectChain(
  hops: readonly string[],
  config?: NetPolicyConfig,
): RedirectChainEvaluation {
  const compiled = compileNetPolicy(config);
  const parsed = parseNetCompiledRules(compiled.rules);
  const maxHops = compiled.normalized.redirects.maxHops;
  const chainHops: RedirectChainHop[] = hops.map((raw) => {
    const classification = classifyNetTarget(raw);
    if (classification.kind === 'url') {
      return { raw, canonical: classification.url.canonical, normalized: classification.url };
    }
    return { raw };
  });
  const values = chainHops.map((hop) => hop.canonical ?? hop.raw);
  const original = values[0] ?? '';
  const final = values.length === 0 ? '' : (values[values.length - 1] ?? '');
  const intermediates = values.slice(1, -1);
  const middleText = intermediates.length === 0 ? '（无）' : intermediates.join(' → ');
  const pass = (reason: string): RedirectChainEvaluation => ({
    decision: { kind: 'pass' },
    blocked: false,
    reason,
    hops: chainHops,
    original,
    intermediates,
    final,
    maxHops,
  });
  const block = (
    index: number,
    ruleId: string,
    code: string,
    detail: string,
  ): RedirectChainEvaluation => {
    const reason = `重定向链第 ${index + 1}/${chainHops.length} 跳被阻断：规则 ${ruleId}；原始 ${original}；中间跳转 ${middleText}；最终目标 ${final}。${detail}`;
    return {
      decision: { kind: 'deny', ruleId, code, reason },
      blocked: true,
      blockedIndex: index,
      ruleId,
      reason,
      hops: chainHops,
      original,
      intermediates,
      final,
      maxHops,
    };
  };

  if (chainHops.length === 0) return pass('重定向链为空');
  if (chainHops.length > maxHops) {
    return block(
      maxHops,
      NET_REDIRECT_LIMIT_RULE_ID,
      'BM_NET_REDIRECT_LIMIT',
      `跳转链长度 ${chainHops.length} 超过上限 ${maxHops}，在跳转处阻断。`,
    );
  }
  if (parsed.invalidRuleIds.length > 0) {
    return block(
      0,
      'net-rule-invalid',
      'BM_NET_RULE_INVALID',
      `网络规则非法（${parsed.invalidRuleIds.join(', ')}），按 fail-closed 拒绝。`,
    );
  }
  for (let index = 0; index < chainHops.length; index += 1) {
    const hop = chainHops[index];
    if (hop === undefined) continue;
    const raw = hops[index] ?? '';
    const classification = classifyNetTarget(raw);
    if (classification.kind === 'skip') {
      return block(
        index,
        NET_INVALID_URL_RULE_ID,
        'BM_NET_INVALID_URL',
        `跳转目标 ${raw.slice(0, 120)} 不是可判定的 http/https URL。`,
      );
    }
    if (classification.kind === 'error') {
      const blockedScheme = classification.code === 'BM_NET_BLOCKED_SCHEME';
      return block(
        index,
        blockedScheme ? NET_BLOCKED_SCHEME_RULE_ID : NET_INVALID_URL_RULE_ID,
        classification.code,
        classification.message,
      );
    }
    const outcome = evaluateNormalizedNetUrl(classification.url, parsed);
    if (outcome.status === 'deny') {
      return block(
        index,
        outcome.ruleId ?? NET_INVALID_URL_RULE_ID,
        outcome.code ?? 'BM_NET_DENIED',
        outcome.reason ?? '命中网络规则',
      );
    }
  }
  return pass(`重定向链（${chainHops.length} 跳）未命中阻断规则，放行至 ${final}。`);
}

function buildChainAction(
  evaluation: RedirectChainEvaluation,
  options: RedirectAuditOptions,
): NormalizedAction {
  const actionKind = options.actionKind ?? 'net.navigate';
  return {
    kind: actionKind,
    targets: evaluation.hops.map((hop) => ({
      type: 'url' as const,
      value: hop.canonical ?? hop.raw,
    })),
    confidence: 'exact',
    raw: { tool: 'net:redirect', argsDigest: options.argsDigest },
    origin: { sessionId: options.sessionId ?? 'net-redirect' },
  };
}

/**
 * 生成重定向链阻断的审计草稿（decision + alert）：
 * action.targets 按顺序记录原始 URL、中间跳转与最终目标；reason 复述链摘要。
 */
export function buildRedirectAuditDrafts(
  evaluation: RedirectChainEvaluation,
  options: RedirectAuditOptions,
): NetAuditDraft[] {
  if (!evaluation.blocked) return [];
  const ts = options.now.toISOString();
  const ruleId = evaluation.ruleId ?? 'net-redirect';
  const action = buildChainAction(evaluation, options);
  return [
    {
      id: `${options.eventIdPrefix}-decision`,
      ts,
      kind: 'decision',
      action,
      decision: {
        kind: 'deny',
        ruleId,
        reason: evaluation.reason,
      },
    },
    {
      id: `${options.eventIdPrefix}-alert`,
      ts,
      kind: 'alert',
      action,
      decision: {
        kind: 'deny',
        ruleId,
        reason: `重定向链阻断告警：${evaluation.reason}`,
      },
    },
  ];
}
