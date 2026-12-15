import { readFileSync } from 'node:fs';
import type { Decision, PolicySnapshot } from '@boundary-manager/core';
import { AuditReporter } from './audit-reporter.js';
import {
  loadBoundaryHmacKey,
  localBoundaryBaseUrl,
  readBoundaryRuntime,
  resolveBoundaryDataDir,
  type BoundaryRuntimeInfo,
} from './local-env.js';
import { ShieldRuntime, type ShieldToolEvaluation, type ToolCallContext } from './runtime.js';

export const inject = ['tools'];

interface ToolExecutionLike {
  readonly name: string;
  readonly arguments: unknown;
  readonly agent?: {
    readonly id?: unknown;
    readonly session?: { readonly id?: unknown };
    readonly cancel?: (cause: { readonly kind: 'hook'; readonly reason: string }) => void;
  };
  readonly host?: unknown;
}

interface ContentBlockLike {
  readonly type?: string;
  readonly text?: string;
}

interface ToolResultLike {
  readonly content?: readonly ContentBlockLike[];
  readonly isError?: boolean;
}

interface PostToolDecisionLike {
  readonly kind: 'accept' | 'block';
  readonly content?: readonly ContentBlockLike[];
  readonly value?: unknown;
  readonly additionalContexts?: unknown;
  readonly feedback?: unknown;
}

interface PluginConfig {
  /** 显式数据目录；正常产物不写死路径，缺省从环境/平台标准目录解析。 */
  readonly dataDir?: string;
  readonly healthIntervalMs?: number;
  readonly redactOutputs?: boolean;
  /** 高级/测试覆盖；正常产物从同目录 policy.snapshot.json 读取。 */
  readonly snapshot?: PolicySnapshot;
}

interface DshPluginContext {
  readonly tools: {
    guard(
      guard: (execution: Readonly<ToolExecutionLike>) =>
        | string
        | {
            readonly reason: string;
            readonly info?: { readonly name: string; readonly code: string };
          }
        | undefined,
    ): unknown;
  };
  on(event: string, handler: (...args: any[]) => unknown, options?: { prepend?: boolean }): unknown;
  effect?(callback: () => () => void): unknown;
  get?(name: string): unknown;
  readonly logger?: { warn?: (...args: unknown[]) => void };
}

function logWarn(ctx: DshPluginContext, message: string): void {
  try {
    if (typeof ctx.logger?.warn === 'function') ctx.logger.warn(message);
  } catch {
    // ignore logger failures
  }
}

function reasonOf(
  decision: Decision,
  fallback = 'Boundary Manager policy denied the call',
): string {
  return typeof decision.reason === 'string' && decision.reason !== '' ? decision.reason : fallback;
}

function guardErrorInfo(decision: Decision): { readonly name: string; readonly code: string } {
  return { name: 'BoundaryManagerGuardError', code: decision.code ?? 'BM_GUARD_DENIED' };
}

function intentError(decision: Decision): Error {
  const error = new Error(reasonOf(decision, 'Boundary Manager fs-intent denied')) as Error & {
    code?: string;
  };
  error.name = 'BoundaryManagerGuardError';
  error.code = decision.code ?? 'BM_GUARD_DENIED';
  return error;
}

function readSnapshotFile(): PolicySnapshot | undefined {
  try {
    const text = readFileSync(new URL('./policy.snapshot.json', import.meta.url), 'utf8');
    return JSON.parse(text) as PolicySnapshot;
  } catch {
    return undefined;
  }
}

function agentIdOf(exec: ToolExecutionLike): string | undefined {
  const raw = exec.agent?.session?.id ?? exec.agent?.id;
  return raw === undefined || raw === null ? undefined : String(raw);
}

function resolveCwd(ctx: DshPluginContext, exec: ToolExecutionLike): string | undefined {
  try {
    const workingDirectory = ctx.get?.('workingDirectory') as
      { get?: (session: unknown) => string } | undefined;
    if (
      workingDirectory !== undefined &&
      typeof workingDirectory.get === 'function' &&
      exec.agent?.session !== undefined
    ) {
      const cwd = workingDirectory.get(exec.agent.session);
      if (typeof cwd === 'string' && cwd !== '') return cwd;
    }
  } catch {
    // 没有 workingDirectory 服务时退回进程 cwd
  }
  return typeof process !== 'undefined' && typeof process.cwd === 'function'
    ? process.cwd()
    : undefined;
}

function contextOf(ctx: DshPluginContext, exec: ToolExecutionLike): ToolCallContext {
  const sessionId = agentIdOf(exec);
  const cwd = resolveCwd(ctx, exec);
  return {
    ...(sessionId === undefined ? {} : { sessionId, agentId: sessionId }),
    ...(cwd === undefined ? {} : { cwd }),
  };
}

function redactText(text: string): string {
  let result = text;
  result = result.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    '[redacted:private-key]',
  );
  result = result.replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '[redacted:aws-access-key]');
  result = result.replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[redacted:github-token]');
  result = result.replace(
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    '[redacted:jwt]',
  );
  result = result.replace(
    /\bBearer\s+[A-Za-z0-9._~+/-]{20,}={0,2}/g,
    'Bearer [redacted:bearer-token]',
  );
  result = result.replace(
    /(\b(?:api[_-]?key|apikey|secret|password|passwd|token)\b\s*[:=]\s*["']?)[A-Za-z0-9_\-./+=]{16,}/gi,
    '$1[redacted:secret]',
  );
  return result;
}

function redactContent(
  content: readonly ContentBlockLike[] | undefined,
): readonly ContentBlockLike[] | undefined {
  if (!Array.isArray(content)) return undefined;
  let changed = false;
  const next = content.map((block) => {
    if (block.type !== 'text' || typeof block.text !== 'string') return block;
    const redacted = redactText(block.text);
    if (redacted === block.text) return block;
    changed = true;
    return { ...block, text: redacted };
  });
  return changed ? next : undefined;
}

/**
 * Shield DSH 插件入口。由生成器用 esbuild 打包进产物 bundle/index.js。
 * 拦截点：tools/pre-execute、ctx.tools.guard、fs/*-intent、cua/*、tools/post-execute。
 */
export function apply(ctx: DshPluginContext, config: PluginConfig = {}): void {
  const dataDir = resolveBoundaryDataDir(config.dataDir);
  const reporter = new AuditReporter({
    dataDir,
    onError: (message) => logWarn(ctx, `[boundary-shield] ${message}`),
  });
  const snapshot = config.snapshot ?? readSnapshotFile();
  const deviceKey = loadBoundaryHmacKey(dataDir);
  const runtime = new ShieldRuntime({
    ...(snapshot === undefined ? {} : { snapshot }),
    ...(deviceKey === undefined ? {} : { deviceKey }),
    audit: reporter,
  });
  if (snapshot === undefined) {
    logWarn(
      ctx,
      '[boundary-shield] policy.snapshot.json 缺失；将尝试从本机 daemon 拉取策略快照，在取得可信快照前 fail-closed',
    );
  } else if (deviceKey === undefined) {
    logWarn(
      ctx,
      `[boundary-shield] 未找到设备验签密钥（${dataDir}）；请确认 bmd 已完成初始化，插件将 fail-closed`,
    );
  } else if (!runtime.isVerified) {
    logWarn(ctx, `[boundary-shield] 策略快照验签失败：${runtime.reason ?? 'unknown'}`);
  }

  const recent = new WeakMap<object, ShieldToolEvaluation>();
  const activitySentAt = new Map<string, number>();
  let lastInterruptSeq = 0;
  let lastAgentRegistrationAt = 0;
  let lastDaemonStartedAt: string | undefined;

  /** 软件禁用中断联动：告知 daemon 当前 AI 会话活跃（节流，不阻塞工具热路径）。 */
  const notifyAppActivity = (sessionId: string | undefined): void => {
    if (sessionId === undefined || sessionId === '') return;
    const now = Date.now();
    if (now - (activitySentAt.get(sessionId) ?? 0) < 500) return;
    activitySentAt.set(sessionId, now);
    if (activitySentAt.size > 64) activitySentAt.clear();
    const info = readBoundaryRuntime(dataDir);
    if (info === undefined) return;
    void fetch(`${localBoundaryBaseUrl(info.port)}/v1/app/activity`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${info.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ sessionId }),
      signal: AbortSignal.timeout(1500),
    })
      .then((response) => {
        try {
          if (response.body !== null && typeof response.body.cancel === 'function') {
            void response.body.cancel();
          }
        } catch {
          // ignore
        }
      })
      .catch(() => {
        // daemon 不可达时忽略；会话窗口仅作降级归因通道
      });
  };

  const getEvaluation = (exec: ToolExecutionLike, audit: boolean): ShieldToolEvaluation => {
    const cached = recent.get(exec as unknown as object);
    if (cached !== undefined) return cached;
    const evaluation = runtime.evaluateToolCall(exec.name, exec.arguments, contextOf(ctx, exec), {
      audit,
    });
    if (audit) recent.set(exec as unknown as object, evaluation);
    return evaluation;
  };

  // 1) 工具调用总体拦截（waterfall）
  ctx.on(
    'tools/pre-execute',
    async (exec: ToolExecutionLike, next: () => Promise<unknown>): Promise<unknown> => {
      const evaluated = getEvaluation(exec, true);
      notifyAppActivity(agentIdOf(exec) ?? 'unknown');
      const evaluation = evaluated.evaluation;
      if (evaluation === undefined) return next();
      const decision = evaluation.decision;
      switch (decision.kind) {
        case 'pass':
        case 'mask':
          return next();
        case 'deny':
          return {
            kind: 'deny',
            reason: reasonOf(decision),
            info: guardErrorInfo(decision),
          };
        case 'ask':
          return {
            kind: 'ask',
            reason: reasonOf(decision),
            displayReason: {
              en: reasonOf(decision),
              zh: reasonOf(decision),
            },
          };
        case 'interrupt': {
          try {
            exec.agent?.cancel?.({ kind: 'hook', reason: reasonOf(decision) });
          } catch (error) {
            logWarn(
              ctx,
              `[boundary-shield] 请求中断当前轮失败：${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
          return { kind: 'cancel' };
        }
        case 'quarantine':
          return {
            kind: 'deny',
            reason: reasonOf(decision, 'Boundary Manager policy quarantined the call'),
            info: guardErrorInfo(decision),
          };
      }
    },
    { prepend: true },
  );

  // 2) 同步硬拒绝：monotonic guard，晚于 pre-execute 且不允许被后续监听者翻案
  ctx.tools.guard((exec) => {
    let evaluated: ShieldToolEvaluation;
    try {
      evaluated = getEvaluation(exec as unknown as ToolExecutionLike, false);
    } catch (error) {
      return {
        reason: `Boundary Manager guard 求值失败，按 fail-closed 拒绝：${
          error instanceof Error ? error.message : String(error)
        }`,
        info: { name: 'BoundaryManagerGuardError', code: 'BM_GUARD_ERROR' },
      };
    }
    const evaluation = evaluated.evaluation;
    if (evaluation === undefined) return undefined;
    if (
      evaluation.decision.kind === 'deny' ||
      evaluation.decision.kind === 'interrupt' ||
      evaluation.decision.kind === 'quarantine'
    ) {
      return {
        reason: reasonOf(evaluation.decision),
        info: guardErrorInfo(evaluation.decision),
      };
    }
    return undefined;
  });

  // 3) 文件写/改/删的独立闸（单槽 waterfall）：第一层 pre-execute 之外的补充
  const intentHandler =
    (kind: 'fs.write' | 'fs.edit' | 'fs.delete') =>
    async (
      target: { readonly displayPath?: string },
      actor: unknown,
      next: () => Promise<unknown>,
    ): Promise<unknown> => {
      const displayPath = typeof target?.displayPath === 'string' ? target.displayPath : '';
      if (displayPath === '') return next();
      const cacheKey = typeof actor === 'object' && actor !== null ? (actor as object) : undefined;
      const cached = cacheKey === undefined ? undefined : recent.get(cacheKey);
      if (cached?.evaluation !== undefined) {
        const decision = cached.evaluation.decision;
        if (decision.kind === 'pass' || decision.kind === 'mask' || decision.kind === 'ask') {
          // pre-execute 已判定；ask 能走到 fs-intent 说明人工批准已经通过
          return next();
        }
        throw intentError(decision);
      }
      const actorLike = actor as ToolExecutionLike | undefined;
      const context =
        actorLike !== undefined && typeof actorLike === 'object' && 'name' in actorLike
          ? contextOf(ctx, actorLike)
          : {};
      const evaluation = runtime.evaluateFileIntent(kind, displayPath, context);
      if (evaluation.decision.kind === 'pass' || evaluation.decision.kind === 'mask') {
        return next();
      }
      throw intentError(evaluation.decision);
    };

  ctx.on('fs/write-intent', intentHandler('fs.write'), { prepend: true });
  ctx.on('fs/edit-intent', intentHandler('fs.edit'), { prepend: true });
  ctx.on('fs/delete-intent', intentHandler('fs.delete'), { prepend: true });

  // 4) CUA：submit 观察并审计；prepare 尝试在动作前取消当前轮（DSH 0.3.0 该事件拒绝不会阻止操作）
  ctx.on('cua/operation-submit', (rawEvent: unknown) => {
    try {
      const event = rawEvent as {
        readonly sessionId?: unknown;
        readonly method?: unknown;
        readonly target?: {
          readonly appId?: string;
          readonly appName?: string;
          readonly windowId?: string;
        };
      };
      if (typeof event.method !== 'string') return;
      runtime.evaluateCuaOperation(
        event.method,
        event.target,
        String(event.sessionId ?? 'unknown'),
      );
    } catch (error) {
      logWarn(
        ctx,
        `[boundary-shield] cua/operation-submit 处理失败：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  });

  ctx.on('cua/operation-prepare', (rawEvent: unknown) => {
    try {
      const event = rawEvent as {
        readonly sessionId?: unknown;
        readonly method?: unknown;
        readonly windowId?: string;
      };
      if (typeof event.method !== 'string') return;
      const sessionId = String(event.sessionId ?? 'unknown');
      const evaluation = runtime.evaluateCuaOperation(
        event.method,
        event.windowId === undefined ? undefined : { windowId: event.windowId },
        sessionId,
        { audit: false },
      );
      if (
        evaluation.decision.kind === 'deny' ||
        evaluation.decision.kind === 'interrupt' ||
        evaluation.decision.kind === 'quarantine'
      ) {
        logWarn(
          ctx,
          `[boundary-shield] CUA 操作 ${event.method} 命中策略（${
            evaluation.decision.ruleId ?? 'unknown'
          }）；DSH 0.3.0 的 operation-prepare 不能拒绝操作，已请求取消当前轮`,
        );
        try {
          const agents = ctx.get?.('agents') as
            { get?: (id: string) => { cancel?: (cause: unknown) => void } | undefined } | undefined;
          agents
            ?.get?.(sessionId)
            ?.cancel?.({ kind: 'hook', reason: reasonOf(evaluation.decision) });
        } catch {
          // ignore
        }
      }
    } catch (error) {
      logWarn(
        ctx,
        `[boundary-shield] cua/operation-prepare 处理失败：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  });

  // 5) 结果脱敏：只在 accept 且未替换 value 时改写模型可见 content
  if (config.redactOutputs !== false) {
    ctx.on(
      'tools/post-execute',
      async (
        exec: ToolExecutionLike,
        result: ToolResultLike,
        next: () => Promise<PostToolDecisionLike>,
      ): Promise<PostToolDecisionLike> => {
        const decision = await next();
        if (decision.kind !== 'accept') return decision;
        if (Object.prototype.hasOwnProperty.call(decision, 'value')) return decision;
        const baseContent = decision.content ?? result.content;
        const redacted = redactContent(baseContent);
        if (redacted === undefined) return decision;
        logWarn(ctx, `[boundary-shield] 工具 ${exec.name} 的结果命中敏感模式，已脱敏后再交给模型`);
        return { ...decision, content: redacted };
      },
    );
  }

  // 6) daemon 连通性监测 + 离线快照补齐 + spool 重放
  let stopped = false;
  let inFlight: Promise<void> | undefined;
  const registerAppAgent = async (info: BoundaryRuntimeInfo): Promise<void> => {
    if (Date.now() - lastAgentRegistrationAt < 5000) return;
    lastAgentRegistrationAt = Date.now();
    try {
      const response = await fetch(`${localBoundaryBaseUrl(info.port)}/v1/app/agent`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${info.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ pid: process.pid }),
        signal: AbortSignal.timeout(1000),
      });
      try {
        if (response.body !== null && typeof response.body.cancel === 'function') {
          await response.body.cancel();
        }
      } catch {
        // ignore
      }
    } catch {
      // app 模块未启用或 daemon 不可达：忽略
    }
  };
  const pollAppInterrupts = async (info: BoundaryRuntimeInfo): Promise<void> => {
    let response: Response;
    try {
      response = await fetch(
        `${localBoundaryBaseUrl(info.port)}/v1/app/interrupts?since=${lastInterruptSeq}`,
        {
          headers: { Authorization: `Bearer ${info.token}` },
          signal: AbortSignal.timeout(1000),
        },
      );
    } catch {
      return;
    }
    if (!response.ok) return;
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return;
    }
    if (typeof body !== 'object' || body === null) return;
    const interrupts = (body as { interrupts?: unknown }).interrupts;
    if (!Array.isArray(interrupts)) return;
    const agentsService = ctx.get?.('agents') as
      { get?: (id: string) => { cancel?: (cause: unknown) => void } | undefined } | undefined;
    for (const entry of interrupts) {
      if (typeof entry !== 'object' || entry === null) continue;
      const item = entry as Record<string, unknown>;
      const seq = typeof item.seq === 'number' && Number.isFinite(item.seq) ? item.seq : 0;
      if (seq > lastInterruptSeq) lastInterruptSeq = seq;
      const sessionIds: string[] = [];
      if (Array.isArray(item.sessionIds)) {
        for (const candidate of item.sessionIds) {
          if (typeof candidate === 'string' && candidate !== '') sessionIds.push(candidate);
        }
      }
      if (
        typeof item.sessionId === 'string' &&
        item.sessionId !== '' &&
        item.sessionId !== 'process-monitor' &&
        !sessionIds.includes(item.sessionId)
      ) {
        sessionIds.push(item.sessionId);
      }
      const reason =
        typeof item.reason === 'string' && item.reason !== ''
          ? item.reason
          : 'Boundary Manager 软件禁用命中，请求中断当前会话';
      if (sessionIds.length === 0) {
        logWarn(ctx, `[boundary-shield] 后台进程命中软件禁用，但当前没有可中断的会话：${reason}`);
        continue;
      }
      for (const sessionId of sessionIds) {
        try {
          const target = agentsService?.get?.(sessionId);
          if (typeof target?.cancel === 'function') {
            target.cancel({ kind: 'hook', reason });
          }
        } catch (error) {
          logWarn(
            ctx,
            `[boundary-shield] 请求中断会话 ${sessionId} 失败：${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
    }
  };
  const checkDaemon = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (inFlight !== undefined) return inFlight;
    inFlight = (async () => {
      const info = readBoundaryRuntime(dataDir);
      if (info === undefined) {
        runtime.setDegraded(true);
        return;
      }
      try {
        const response = await fetch(`${localBoundaryBaseUrl(info.port)}/v1/health`, {
          headers: { Authorization: `Bearer ${info.token}` },
          signal: AbortSignal.timeout(1500),
        });
        if (!response.ok) {
          runtime.setDegraded(true);
          return;
        }
        runtime.setDegraded(false);
        await reporter.replaySpool();
        if (info.startedAt !== lastDaemonStartedAt) {
          lastDaemonStartedAt = info.startedAt;
          lastInterruptSeq = 0;
        }
        await registerAppAgent(info);
        await pollAppInterrupts(info);
        if (!runtime.isVerified) {
          const snapshotResponse = await fetch(
            `${localBoundaryBaseUrl(info.port)}/v1/policy/snapshot`,
            {
              headers: { Authorization: `Bearer ${info.token}` },
              signal: AbortSignal.timeout(1500),
            },
          );
          if (snapshotResponse.ok) {
            const body = (await snapshotResponse.json()) as PolicySnapshot;
            runtime.setSnapshot(body);
          }
        }
      } catch {
        runtime.setDegraded(true);
      }
    })().finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  };

  void checkDaemon();
  const intervalMs =
    typeof config.healthIntervalMs === 'number' && config.healthIntervalMs > 0
      ? config.healthIntervalMs
      : 1000;
  const timer = setInterval(() => {
    void checkDaemon();
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      stopped = true;
      clearInterval(timer);
      void reporter.flush();
    });
  }
}
