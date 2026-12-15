import { createHash, createHmac, randomUUID } from 'node:crypto';
import type {
  AuditEvent,
  Decision,
  NormalizedAction,
  PolicySnapshot,
} from '@boundary-manager/core';
import { canonicalizeGuardPath, guardRuleModule } from '@boundary-manager/guard';
import { netRuleModule } from '@boundary-manager/net';
import { appRuleModule } from '@boundary-manager/app';
import { secretRuleModule } from '@boundary-manager/vault';
import {
  canonicalJson,
  createPolicyEvaluator,
  failClosedEvaluation,
  ruleModules,
  type PolicyEvaluation,
  type PolicyEvaluator,
} from '@boundary-manager/policy';
import { normalizeDshTool, type DshNormalizeContext } from './normalize.js';

// 加密库/2FA 规则模块（kind='secret'）：登记进 policy 默认注册表，
// 使不使用显式 modules 的 evaluate(snapshot, action) 也能识别 secret 规则。
if (!ruleModules.some((module) => module.kind === secretRuleModule.kind)) {
  ruleModules.push(secretRuleModule);
}

type AuditDraft = Omit<AuditEvent, 'seq' | 'prevHash' | 'hash'>;

export interface AuditSink {
  enqueue(draft: AuditDraft): void;
}

export interface ShieldRuntimeOptions {
  readonly snapshot?: PolicySnapshot;
  readonly deviceKey?: Uint8Array | string;
  readonly audit?: AuditSink;
  readonly now?: () => Date;
}

export interface ToolCallContext {
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly turn?: number;
  readonly cwd?: string;
  readonly resolvePath?: (value: string, base?: string) => string;
}

export interface ShieldToolEvaluation {
  readonly actions: readonly NormalizedAction[];
  readonly decisions: readonly PolicyEvaluation[];
  readonly evaluation?: PolicyEvaluation;
}

const DECISION_RANK: Readonly<Record<Decision['kind'], number>> = Object.freeze({
  pass: 0,
  mask: 1,
  quarantine: 2,
  ask: 3,
  deny: 4,
  interrupt: 5,
});

function stricter(left: Decision, right: Decision): Decision {
  return DECISION_RANK[right.kind] > DECISION_RANK[left.kind] ? right : left;
}

function aggregate(decisions: readonly PolicyEvaluation[]): PolicyEvaluation | undefined {
  const first = decisions[0];
  if (first === undefined) return undefined;
  let best = first;
  for (const evaluation of decisions.slice(1)) {
    if (DECISION_RANK[evaluation.decision.kind] > DECISION_RANK[best.decision.kind]) {
      best = evaluation;
    }
  }
  let decision = first.decision;
  for (const evaluation of decisions.slice(1)) {
    decision = stricter(decision, evaluation.decision);
  }
  return {
    decision,
    snapshotVersion: Math.max(...decisions.map((evaluation) => evaluation.snapshotVersion)),
    latencyUs: Math.max(0, ...decisions.map((evaluation) => evaluation.latencyUs)),
    expired: decisions.some((evaluation) => evaluation.expired),
    degraded: decisions.some((evaluation) => evaluation.degraded),
  };
}

/**
 * Shield 运行时（插件端）：
 * - 用本机设备 HMAC 密钥验签策略快照；
 * - 同步求值（策略内核 + guard 规则模块）；
 * - 生成 HMAC 参数摘要与审计事件，交给 AuditSink（daemon 或 spool）；
 * - 守护进程不可达时按快照的 defaults.degraded 降级。
 */
export class ShieldRuntime {
  private readonly audit?: AuditSink;
  private readonly now: () => Date;
  private readonly deviceKeyBytes?: Buffer;
  private evaluator?: PolicyEvaluator;
  private snapshotVersion = -1;
  private failureCode?: string;
  private failureReason?: string;
  private degraded = true;
  private verified = false;

  constructor(options: ShieldRuntimeOptions = {}) {
    this.audit = options.audit;
    this.now = options.now ?? (() => new Date());
    if (options.deviceKey !== undefined) {
      const bytes =
        typeof options.deviceKey === 'string'
          ? Buffer.from(options.deviceKey, 'utf8')
          : Buffer.from(options.deviceKey);
      if (bytes.length > 0) this.deviceKeyBytes = bytes;
    }
    if (options.snapshot !== undefined) this.setSnapshot(options.snapshot);
    else this.markMissing('BM_SNAPSHOT_MISSING', '策略快照缺失，拒绝所有动作（fail-closed）');
  }

  get isVerified(): boolean {
    return this.verified;
  }

  get isDegraded(): boolean {
    return this.degraded;
  }

  get reason(): string | undefined {
    return this.failureReason;
  }

  get version(): number {
    return this.snapshotVersion;
  }

  private markMissing(code: string, reason: string): void {
    this.evaluator = undefined;
    this.verified = false;
    this.failureCode = code;
    this.failureReason = reason;
  }

  /** 重新加载快照并验签；返回是否可信。验签/结构失败同样保留 fail-closed 求值器。 */
  setSnapshot(snapshot: PolicySnapshot): boolean {
    const rawVersion = (snapshot as unknown as { version?: unknown } | null)?.version;
    this.snapshotVersion =
      typeof rawVersion === 'number' && Number.isFinite(rawVersion) ? rawVersion : -1;
    if (this.deviceKeyBytes === undefined) {
      this.markMissing('BM_SNAPSHOT_KEY_MISSING', '缺少设备验签密钥，拒绝所有动作（fail-closed）');
      return false;
    }
    try {
      this.evaluator = createPolicyEvaluator(snapshot, this.deviceKeyBytes, {
        modules: [guardRuleModule, netRuleModule, appRuleModule, secretRuleModule],
      });
    } catch (error) {
      this.markMissing(
        'BM_SNAPSHOT_INVALID',
        `策略快照无法加载：${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
    this.verified = this.evaluator.verified;
    if (!this.verified) {
      this.failureCode = this.evaluator.reason ?? 'BM_SNAPSHOT_SIGNATURE_INVALID';
      this.failureReason = `策略快照验签失败（${this.failureCode}），拒绝所有动作（fail-closed）`;
    } else {
      this.failureCode = undefined;
      this.failureReason = undefined;
    }
    return this.verified;
  }

  setDegraded(degraded: boolean): void {
    this.degraded = degraded;
  }

  private digestArgs(args: unknown): string {
    let payload: string;
    try {
      payload = canonicalJson(args);
    } catch {
      payload = JSON.stringify(args ?? null);
    }
    if (this.deviceKeyBytes !== undefined) {
      const digest = createHmac('sha256', this.deviceKeyBytes)
        .update(payload, 'utf8')
        .digest('hex');
      return `hmac-sha256:${digest}`;
    }
    return `sha256:${createHash('sha256').update(payload, 'utf8').digest('hex')}`;
  }

  private failClosedEvaluation(): PolicyEvaluation {
    if (this.evaluator !== undefined) {
      return this.evaluator.evaluate(
        {
          kind: 'unknown',
          targets: [],
          confidence: 'inferred',
          raw: { tool: 'runtime', argsDigest: this.digestArgs({}) },
          origin: { sessionId: 'runtime' },
        },
        { degraded: this.degraded },
      );
    }
    const base = failClosedEvaluation(
      this.snapshotVersion,
      this.failureCode ?? 'BM_SNAPSHOT_SIGNATURE_INVALID',
    );
    return {
      ...base,
      decision: {
        kind: 'deny',
        code: this.failureCode ?? 'BM_SNAPSHOT_SIGNATURE_INVALID',
        reason: this.failureReason ?? '策略快照不可信，拒绝所有动作',
      },
      degraded: this.degraded,
    };
  }

  evaluateAction(action: NormalizedAction): PolicyEvaluation {
    if (this.evaluator === undefined) return this.failClosedEvaluation();
    return this.evaluator.evaluate(action, {
      degraded: this.degraded,
      now: this.now(),
    });
  }

  normalizeToolCall(
    tool: string,
    args: unknown,
    context: ToolCallContext = {},
  ): readonly NormalizedAction[] {
    const cwd = context.cwd ?? process.cwd();
    const normalizeContext: DshNormalizeContext = {
      ...(context.sessionId === undefined ? {} : { sessionId: context.sessionId }),
      ...(context.agentId === undefined ? {} : { agentId: context.agentId }),
      ...(context.turn === undefined ? {} : { turn: context.turn }),
      cwd,
      resolvePath:
        context.resolvePath ??
        ((value, base) => canonicalizeGuardPath(value, { cwd: base ?? cwd })),
      argsDigest: (value) => this.digestArgs(value),
    };
    return normalizeDshTool(tool, args, normalizeContext);
  }

  private enqueueDecision(
    action: NormalizedAction,
    evaluation: PolicyEvaluation,
    ts: string,
  ): void {
    if (this.audit === undefined) return;
    const decision = evaluation.decision;
    const eventKind: AuditEvent['kind'] =
      typeof decision.code === 'string' && decision.code.startsWith('BM_SENSITIVE_ASSET')
        ? 'alert'
        : 'decision';
    const draft: AuditDraft = {
      id: randomUUID(),
      ts,
      kind: eventKind,
      action,
      decision: {
        kind: decision.kind,
        ...(decision.ruleId === undefined ? {} : { ruleId: decision.ruleId }),
        ...(decision.reason === undefined ? {} : { reason: decision.reason }),
        latencyUs: evaluation.latencyUs,
      },
    };
    try {
      this.audit.enqueue(draft);
    } catch {
      // 审计失败不能破坏判定热路径
    }
  }

  evaluateToolCall(
    tool: string,
    args: unknown,
    context: ToolCallContext = {},
    options: { readonly audit?: boolean } = {},
  ): ShieldToolEvaluation {
    const actions = this.normalizeToolCall(tool, args, context);
    const decisions = actions.map((item) => this.evaluateAction(item));
    const evaluation = aggregate(decisions);
    if (options.audit !== false) {
      const ts = this.now().toISOString();
      actions.forEach((item, index) => {
        const decision = decisions[index];
        if (decision !== undefined) this.enqueueDecision(item, decision, ts);
      });
    }
    return { actions, decisions, ...(evaluation === undefined ? {} : { evaluation }) };
  }

  private evaluateSynthetic(
    action: NormalizedAction,
    options: { readonly audit?: boolean } = {},
  ): PolicyEvaluation {
    const evaluation = this.evaluateAction(action);
    if (options.audit !== false) {
      this.enqueueDecision(action, evaluation, this.now().toISOString());
    }
    return evaluation;
  }

  /** fs/*-intent 二次闸；路径由调用方先规范化到真实路径。 */
  evaluateFileIntent(
    kind: 'fs.write' | 'fs.edit' | 'fs.delete',
    targetPath: string,
    context: ToolCallContext = {},
    options: { readonly audit?: boolean } = {},
  ): PolicyEvaluation {
    const normalized = canonicalizeGuardPath(targetPath, { cwd: context.cwd ?? process.cwd() });
    const action: NormalizedAction = {
      kind,
      targets: [{ type: 'path', value: normalized }],
      confidence: 'exact',
      raw: {
        tool:
          kind === 'fs.write'
            ? 'fs/write-intent'
            : kind === 'fs.edit'
              ? 'fs/edit-intent'
              : 'fs/delete-intent',
        argsDigest: this.digestArgs({ target: normalized, kind }),
      },
      origin: {
        sessionId: context.sessionId ?? 'unknown',
        ...(context.agentId === undefined ? {} : { agentId: context.agentId }),
        ...(context.turn === undefined ? {} : { turn: context.turn }),
        ...(context.cwd === undefined ? {} : { cwd: context.cwd }),
      },
    };
    return this.evaluateSynthetic(action, options);
  }

  /** cua/operation-* 事件映射（通知面；真正的硬拦截在 tools/pre-execute）。 */
  evaluateCuaOperation(
    method: string,
    target:
      | { readonly appId?: string; readonly appName?: string; readonly windowId?: string }
      | undefined,
    sessionId: string,
    options: { readonly audit?: boolean } = {},
  ): PolicyEvaluation {
    const kind = method === 'launchApp' || method === 'getApp' ? 'app.launch' : 'app.attach';
    const app = target?.appName ?? target?.appId ?? target?.windowId ?? 'desktop';
    const action: NormalizedAction = {
      kind,
      targets: [{ type: 'process', value: app }],
      confidence: 'inferred',
      raw: { tool: `cua/${method}`, argsDigest: this.digestArgs({ method, target }) },
      origin: { sessionId },
    };
    return this.evaluateSynthetic(action, options);
  }
}
