import { performance } from 'node:perf_hooks';
import {
  PASS,
  type Decision,
  type DecisionKind,
  type Evaluation,
  type NormalizedAction,
  type PolicySnapshot,
  type RuleHit,
} from '@boundary-manager/core';
import { validatePolicyBody } from './compile.js';
import { isDecisionKind, decisionStrictness, type PolicyRuleModule } from './module.js';
import { ruleModules as defaultRuleModules } from './rules/index.js';
import { isSnapshotExpired, verifySnapshot, type DeviceKey } from './snapshot.js';
import type { CompiledPolicy, CompiledRule } from './types.js';
import type { PolicyDefaults } from '@boundary-manager/core';

export interface EvaluateOptions {
  /** 覆盖默认注册表（测试 / 插件内嵌用）。 */
  readonly modules?: readonly PolicyRuleModule[];
  /** 守护进程不可用的降级判定（§4.4）。 */
  readonly degraded?: boolean;
  /** 用于快照过期判断；缺省取当前时钟。 */
  readonly now?: string | number | Date;
}

/** W1 在 core Evaluation 形状上附加的诊断位（结构兼容 core Evaluation）。 */
export interface PolicyEvaluation extends Evaluation {
  readonly decision: Decision;
  readonly snapshotVersion: number;
  readonly latencyUs: number;
  /** 快照已过 TTL：继续用旧策略，但调用方应提升日志等级（§4.4）。 */
  readonly expired: boolean;
  /** 本次按降级模式（守护进程不可用）求值。 */
  readonly degraded: boolean;
}

function deny(code: string, reason: string, ruleId?: string): Decision {
  return ruleId === undefined
    ? { kind: 'deny', code, reason }
    : { kind: 'deny', code, reason, ruleId };
}

function defaultDecision(defaults: PolicyDefaults): Decision {
  switch (defaults.unknownTool) {
    case 'allow':
      return PASS;
    case 'deny':
      return deny('BM_DEFAULT_DENY', '未命中任何规则，按默认策略拒绝');
    case 'audit':
      return {
        kind: 'pass',
        code: 'BM_DEFAULT_AUDIT',
        reason: '未命中任何规则，按默认策略放行并审计',
      };
  }
}

function normalizeHit(module: PolicyRuleModule, raw: unknown): RuleHit {
  if (typeof raw !== 'object' || raw === null) {
    return {
      ruleId: module.kind,
      decision: deny('BM_RULE_INVALID_HIT', `规则模块 ${module.kind} 返回了非法命中`),
    };
  }
  const hit = raw as { ruleId?: unknown; decision?: unknown };
  const ruleId = typeof hit.ruleId === 'string' && hit.ruleId.length > 0 ? hit.ruleId : module.kind;
  const decision = hit.decision as { kind?: unknown } | undefined;
  if (typeof decision !== 'object' || decision === null || !isDecisionKind(decision.kind)) {
    return {
      ruleId,
      decision: deny('BM_RULE_INVALID_HIT', `规则模块 ${module.kind} 返回了非法判定`, ruleId),
    };
  }
  return { ruleId, decision: decision as Decision };
}

function hitDecision(hit: RuleHit): Decision {
  const decision = hit.decision;
  if (decision.ruleId !== undefined && decision.ruleId !== '') return decision;
  return { ...decision, ruleId: hit.ruleId };
}

/**
 * 策略求值（§5.2）：纯函数、同步、无副作用、不读文件、不发网络。
 * - 快照体非法 → fail-closed deny（BM_SNAPSHOT_INVALID）
 * - 降级模式下 defaults.degraded=deny → deny（BM_DEGRADED）
 * - 快照含未注册 kind 的规则 → fail-closed deny（BM_RULE_MODULE_MISSING）
 * - 多模块命中冲突时取更严格决策；同级保持注册顺序（先到者）
 * - 无命中 → defaults.unknownTool（allow=pass / deny / audit=pass+标记）
 */
export function evaluate(
  snapshot: PolicySnapshot,
  action: NormalizedAction,
  options: EvaluateOptions = {},
): PolicyEvaluation {
  const startedAt = performance.now();
  const snapshotRecord = snapshot as unknown as Record<string, unknown> | null | undefined;
  const rawVersion = snapshotRecord?.version;
  const snapshotVersion =
    typeof rawVersion === 'number' && Number.isFinite(rawVersion) ? rawVersion : -1;

  const build = (decision: Decision, flags: { expired?: boolean; degraded?: boolean } = {}) => {
    const latencyUs = Math.max(0, Math.round((performance.now() - startedAt) * 1000));
    const result: PolicyEvaluation = {
      decision,
      snapshotVersion,
      latencyUs,
      expired: flags.expired === true,
      degraded: flags.degraded === true,
    };
    return result;
  };

  if (
    typeof snapshot !== 'object' ||
    snapshot === null ||
    !Number.isInteger(rawVersion) ||
    snapshotVersion < 0
  ) {
    return build(deny('BM_SNAPSHOT_INVALID', '策略快照结构非法'));
  }

  const body: CompiledPolicy | undefined = validatePolicyBody(
    (snapshot as unknown as { body?: unknown }).body,
  );
  if (body === undefined) {
    return build(deny('BM_SNAPSHOT_INVALID', '策略快照体非法或版本不兼容'));
  }

  const now = options.now ?? Date.now();
  const expired = isSnapshotExpired(snapshot, now);
  const degraded = options.degraded === true;

  if (degraded && body.defaults.degraded === 'deny') {
    return build(
      deny(
        'BM_DEGRADED',
        '守护进程不可用，按降级策略拒绝（defaults.degraded=deny）；请启动 bmd 或等待恢复',
      ),
      { expired, degraded: true },
    );
  }

  const modules: readonly PolicyRuleModule[] = options.modules ?? defaultRuleModules;
  const rulesByKind = new Map<string, CompiledRule[]>();
  for (const rule of body.rules) {
    const bucket = rulesByKind.get(rule.kind);
    if (bucket === undefined) {
      rulesByKind.set(rule.kind, [rule]);
    } else {
      bucket.push(rule);
    }
  }
  const moduleKinds = new Set<string>();
  for (const module of modules) {
    if (module !== null && typeof module === 'object' && typeof module.kind === 'string') {
      moduleKinds.add(module.kind);
    }
  }
  for (const kind of rulesByKind.keys()) {
    if (!moduleKinds.has(kind)) {
      return build(
        deny(
          'BM_RULE_MODULE_MISSING',
          `策略快照包含未注册的规则类型：${kind}（拒绝执行以避免漏判）`,
        ),
        { expired, degraded },
      );
    }
  }

  let best: RuleHit | undefined;
  for (const module of modules) {
    if (typeof module !== 'object' || module === null || typeof module.kind !== 'string') {
      best = chooseStricter(best, {
        ruleId: 'invalid-module',
        decision: deny('BM_RULE_ERROR', '注册表包含非法的规则模块'),
      });
      continue;
    }
    const contextRules = rulesByKind.get(module.kind) ?? [];
    let rawHit: unknown;
    try {
      if (typeof module.evaluateWithContext === 'function') {
        rawHit = module.evaluateWithContext(action, {
          rules: contextRules,
          defaults: body.defaults,
          snapshotVersion,
        });
      } else if (typeof module.evaluate === 'function') {
        rawHit = module.evaluate(action);
      } else {
        throw new Error('missing evaluate');
      }
    } catch {
      rawHit = {
        ruleId: module.kind,
        decision: deny('BM_RULE_ERROR', `规则模块 ${module.kind} 求值异常`),
      };
    }
    if (rawHit === undefined || rawHit === null) continue;
    best = chooseStricter(best, normalizeHit(module, rawHit));
  }

  if (best === undefined) {
    return build(defaultDecision(body.defaults), { expired, degraded });
  }
  return build(hitDecision(best), { expired, degraded });
}

function chooseStricter(current: RuleHit | undefined, candidate: RuleHit): RuleHit {
  if (current === undefined) return candidate;
  const candidateKind = candidate.decision.kind as DecisionKind;
  const currentKind = current.decision.kind as DecisionKind;
  if (
    isDecisionKind(candidateKind) &&
    isDecisionKind(currentKind) &&
    decisionStrictness(candidateKind) > decisionStrictness(currentKind)
  ) {
    return candidate;
  }
  return current;
}

/** 签名校验失败等不可恢复场景的 fail-closed 判定（供插件加载器使用）。 */
export function failClosedEvaluation(
  snapshotVersion: number,
  code = 'BM_SNAPSHOT_SIGNATURE_INVALID',
): PolicyEvaluation {
  return {
    decision: deny(code, '策略快照不可信，拒绝所有动作'),
    snapshotVersion,
    latencyUs: 0,
    expired: false,
    degraded: false,
  };
}

export interface PolicyEvaluatorOptions {
  readonly modules?: readonly PolicyRuleModule[];
  readonly degraded?: boolean;
  readonly now?: string | number | Date;
}

/**
 * 插件加载器入口：先验签再求值。
 * - 验签失败：拒绝加载快照，后续所有判定 fail-closed deny（§4.4，不可关闭）
 * - 验签通过：返回 evaluate 包装（过期快照继续用旧策略，由结果 expired 位提示提升日志等级）
 */
export interface PolicyEvaluator {
  readonly verified: boolean;
  readonly reason?: string;
  evaluate(action: NormalizedAction, overrides?: EvaluateOptions): PolicyEvaluation;
}

export function createPolicyEvaluator(
  snapshot: PolicySnapshot,
  deviceKey: DeviceKey,
  options: PolicyEvaluatorOptions = {},
): PolicyEvaluator {
  const verification = verifySnapshot(snapshot, deviceKey);
  if (!verification.valid) {
    const rawVersion = (snapshot as unknown as { version?: unknown } | null)?.version;
    const version = typeof rawVersion === 'number' && Number.isFinite(rawVersion) ? rawVersion : -1;
    return {
      verified: false,
      reason: verification.reason ?? 'BM_SNAPSHOT_MALFORMED',
      evaluate: (_action, overrides = {}) => ({
        ...failClosedEvaluation(version, 'BM_SNAPSHOT_SIGNATURE_INVALID'),
        degraded: overrides.degraded ?? options.degraded ?? false,
        expired: false,
      }),
    };
  }
  return {
    verified: true,
    evaluate: (action, overrides = {}) =>
      evaluate(snapshot, action, {
        ...(options.modules === undefined ? {} : { modules: options.modules }),
        ...(options.degraded === undefined ? {} : { degraded: options.degraded }),
        ...(options.now === undefined ? {} : { now: options.now }),
        ...overrides,
      }),
  };
}
