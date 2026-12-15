import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { AuditEvent, NormalizedAction, PolicySnapshot } from '@boundary-manager/core';
import { normalizeAppPolicy, validateAppPolicy } from './config.js';
import { findMatchingAppRule, type AppMatchInput } from './matching.js';
import { appRulesNeedingMetadata } from './rule-module.js';
import type {
  AppPolicyConfig,
  AppRuleConfig,
  NormalizedAppPolicy,
  NormalizedAppRule,
} from './types.js';
import { AppConfigError, APP_SETTINGS_RULE_ID } from './types.js';
import {
  buildParentChain,
  createNodeProcessKiller,
  createUnsupportedProcessSampler,
  createWindowsProcessBackend,
  diffNewProcesses,
  formatProcessChain,
  type AppMetadataNeeds,
  type AppMetadataProvider,
  type ParentChainEntry,
  type ProcessInfo,
  type ProcessKiller,
  type ProcessSampler,
} from './process.js';
import {
  listInstalledApps,
  type AppInventoryOptions,
  type AppInventoryResult,
} from './inventory.js';

export type { AppInventoryResult } from './inventory.js';
export type { AppInventorySource, AppInventorySourceStatus } from './inventory.js';
export {
  appDisplayNameFromExe,
  listInstalledApps,
  type AppInventoryOptions,
  type AppInventoryResult as AppInventory,
  type InstalledApp,
} from './inventory.js';
export {
  createNodeProcessKiller,
  createWindowsProcessBackend,
  diffNewProcesses,
  buildParentChain,
  formatProcessChain,
  WindowsProcessBridge,
  WindowsProcessSampler,
  type AppMetadataNeeds,
  type AppMetadataProvider,
  type AppProcessMetadata,
  type ProcessBackend,
  type ProcessInfo,
  type ProcessKillOutcome,
  type ProcessKiller,
  type ProcessSample,
  type ProcessSampler,
} from './process.js';

type AuditDraft = Omit<AuditEvent, 'seq' | 'prevHash' | 'hash'>;

export interface AppAuditSink {
  appendEvent(draft: AuditDraft): {
    readonly id: string;
    readonly seq: number;
    readonly hash: string;
  };
}

export interface AppRouteRequest {
  readonly method: string;
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
  readonly query: { get(name: string): string | null };
  readonly headers: unknown;
  readonly body: unknown;
}

export interface AppRouteResponse {
  readonly status?: number;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

export type AppRouteHandler = (
  req: AppRouteRequest,
) => AppRouteResponse | Promise<AppRouteResponse>;

export interface AppRouteSpec {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly path: string;
  readonly handler: AppRouteHandler;
  readonly auth?: boolean;
}

export interface AppRouterLike {
  add(route: AppRouteSpec): void;
}

export interface AppSnapshotsLike {
  getActive(): PolicySnapshot | undefined;
}

export interface AppDaemonContextLike {
  readonly dataDir: string;
  readonly audit: AppAuditSink;
  readonly router: AppRouterLike;
  readonly snapshots?: AppSnapshotsLike;
  readonly log?: (
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    meta?: Record<string, unknown>,
  ) => void;
}

export interface AppDaemonModuleLike {
  readonly id: 'app';
  register(context: AppDaemonContextLike): void | Promise<void>;
  dispose?(): void | Promise<void>;
}

export interface AppDaemonModuleOptions {
  /** 默认 <dataDir>/app-policy.json。 */
  readonly configPath?: string;
  /** 测试注入：进程采样器（替代 Windows NtQuerySystemInformation 桥）。 */
  readonly sampler?: ProcessSampler;
  /** 测试注入：进程终止器。 */
  readonly killer?: ProcessKiller;
  /** 测试注入：签名者 / 哈希元数据。 */
  readonly metadataProvider?: AppMetadataProvider;
  /** 测试注入：软件清单（GET /v1/app/inventory）。 */
  readonly inventory?: (options?: AppInventoryOptions) => Promise<AppInventoryResult>;
  readonly now?: () => Date;
  /** 默认 true。false 时不启动定时轮询（POST /v1/app/sample 仍可用；测试用）。 */
  readonly autoMonitor?: boolean;
  /** agent 进程注册的 TTL（毫秒，默认 60000）。 */
  readonly agentTtlMs?: number;
}

export interface AppProcessEvent {
  readonly id: string;
  readonly ts: string;
  readonly type: 'background-killed' | 'kill-failed' | 'manual-kill' | 'manual-kill-failed';
  readonly pid: number;
  readonly ppid: number;
  readonly name: string;
  readonly exe?: string;
  readonly parentChain: readonly ParentChainEntry[];
  readonly ruleId: string;
  readonly matchBy?: string;
  readonly value?: string;
  readonly origin: 'ai-ancestor' | 'ai-session' | 'human' | 'manual';
  readonly originSessionIds: readonly string[];
  readonly killed: boolean;
  readonly killFailed: boolean;
  readonly error?: string;
  readonly auditEventId?: string;
  readonly auditSeq?: number;
}

export interface AppInterrupt {
  readonly seq: number;
  readonly id: string;
  readonly ts: string;
  readonly sessionId: string;
  readonly sessionIds: readonly string[];
  readonly ruleId: string;
  readonly pid: number;
  readonly name: string;
  readonly exe?: string;
  readonly reason: string;
  readonly killFailed: boolean;
}

interface SampleOutcome {
  readonly ok: boolean;
  readonly baseline?: boolean;
  readonly total: number;
  readonly added: readonly { readonly pid: number; readonly name: string; readonly exe?: string }[];
  readonly events: readonly AppProcessEvent[];
  readonly error?: string;
}

interface MonitorStats {
  samples: number;
  failures: number;
  lastSampleMs: number;
  lastAnalysisMs: number;
  lastSampleAt?: string;
  lastError?: string;
  humanIgnored: number;
}

class AppRouteError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'AppRouteError';
    this.status = status;
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function requireRecord(value: unknown, message: string): Record<string, unknown> {
  if (!isRecord(value)) throw new AppRouteError(400, 'BM_INVALID_REQUEST', message);
  return value;
}

function requireString(
  value: unknown,
  field: string,
  options: { allowEmpty?: boolean } = {},
): string {
  if (typeof value !== 'string' || (options.allowEmpty !== true && value.trim() === '')) {
    throw new AppRouteError(400, 'BM_INVALID_REQUEST', `${field} 必须是非空字符串`);
  }
  return value;
}

function optionalStringArray(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new AppRouteError(400, 'BM_INVALID_REQUEST', `${field} 必须是字符串数组`);
  }
  return value as string[];
}

function normalizedToConfig(policy: NormalizedAppPolicy): AppPolicyConfig {
  return {
    monitor: policy.monitor,
    pollIntervalMs: policy.pollIntervalMs,
    sessionWindowMs: policy.sessionWindowMs,
    rules: policy.rules.map((rule) => ({
      id: rule.id,
      matchBy: rule.matchBy,
      value: rule.value,
      blockLaunch: rule.blockLaunch,
      blockBackground: rule.blockBackground,
      humanLaunch: rule.humanLaunch,
      enabled: rule.enabled,
      tags: [...rule.tags],
      ...(rule.note === undefined ? {} : { note: rule.note }),
    })),
  };
}

function parseRuleBody(body: Record<string, unknown>): AppRuleConfig {
  const value = requireString(body.value, 'value');
  const record: Record<string, unknown> = { value };
  if (body.id !== undefined) record.id = requireString(body.id, 'id');
  if (body.matchBy !== undefined) record.matchBy = body.matchBy;
  if (body.blockLaunch !== undefined) record.blockLaunch = body.blockLaunch;
  if (body.blockBackground !== undefined) record.blockBackground = body.blockBackground;
  if (body.humanLaunch !== undefined) record.humanLaunch = body.humanLaunch;
  if (body.tags !== undefined) record.tags = body.tags;
  if (body.enabled !== undefined) record.enabled = body.enabled;
  if (body.note !== undefined) record.note = body.note;
  return record as unknown as AppRuleConfig;
}

/**
 * 创建软件禁用守护进程模块（id='app'）：
 * - 每 pollIntervalMs 采样进程表（Windows v1：持久 PowerShell + NtQuerySystemInformation），维护新增进程事件流；
 * - 新增进程命中 blockBackground 规则且可归因于 AI（父进程链包含已注册 agent 进程，或在 AI 会话窗口内）
 *   → 终止进程 + 入队中断请求 + 写高危审计事件（含 pid / exe / 父进程链 / 命中规则）；
 * - 人类自行启动（会话窗口外且不在 AI 进程树下）默认不终止、不告警；
 * - 终止失败标 killFailed 并升级为高危（不谎报成功）；
 * - 配置 / 规则 CRUD、状态、最近采样、手动终止、中断队列、软件清单路由。
 */
export function createAppDaemonModule(options: AppDaemonModuleOptions = {}): AppDaemonModuleLike {
  let context: AppDaemonContextLike | undefined;
  let configPath = '';
  // F-10：全新数据目录（没有 app-policy.json）且功能未启用/未同步时，默认不后台采样。
  // 显式启用由 Studio 保存（software app 段 monitor:true）或 PUT /v1/app/config 写入。
  let policy: NormalizedAppPolicy = normalizeAppPolicy({ monitor: false });
  let sampler: ProcessSampler;
  let metadataProvider: AppMetadataProvider;
  let killer: ProcessKiller;
  let closeBackend: () => Promise<void> = async () => {};
  let samplerKind: 'injected' | 'windows-nt' | 'unsupported' = 'unsupported';
  let currentSample: Promise<SampleOutcome> | undefined;
  let monitorTimer: NodeJS.Timeout | undefined;
  let baseline: ProcessInfo[] = [];
  let baselineReady = false;
  const agents = new Map<number, number>();
  const sessions = new Map<string, number>();
  const events: AppProcessEvent[] = [];
  const interrupts: AppInterrupt[] = [];
  let interruptSeq = 0;
  let monitoringError: string | undefined;
  const stats: MonitorStats = {
    samples: 0,
    failures: 0,
    lastSampleMs: 0,
    lastAnalysisMs: 0,
    humanIgnored: 0,
  };

  const now = (): Date => (options.now === undefined ? new Date() : options.now());
  const nowMs = (): number => now().getTime();
  const agentTtlMs = options.agentTtlMs ?? 60_000;
  const log = (
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    meta?: Record<string, unknown>,
  ): void => {
    context?.log?.(level, message, meta);
  };
  const makeId = (prefix: string): string => `${prefix}-${randomUUID()}`;

  if (options.sampler !== undefined) {
    sampler = options.sampler;
    metadataProvider = options.metadataProvider ?? (() => ({}));
    samplerKind = 'injected';
    closeBackend = async () => {
      await options.sampler?.close?.();
    };
  } else if (process.platform === 'win32') {
    const backend = createWindowsProcessBackend();
    sampler = backend.sampler;
    metadataProvider = options.metadataProvider ?? backend.metadataProvider;
    samplerKind = 'windows-nt';
    closeBackend = () => backend.close();
  } else {
    sampler = createUnsupportedProcessSampler();
    metadataProvider = options.metadataProvider ?? (() => ({}));
    samplerKind = 'unsupported';
  }
  killer = options.killer ?? createNodeProcessKiller();

  const appendAudit = (draft: AuditDraft): { id: string; seq: number; hash: string } => {
    if (context === undefined) throw new AppRouteError(503, 'BM_APP_NOT_READY', 'app 模块尚未注册');
    const event = context.audit.appendEvent(draft);
    return { id: event.id, seq: event.seq, hash: event.hash };
  };

  const appendAdmin = (reason: string): { id: string; seq: number; hash: string } =>
    appendAudit({
      id: makeId('app-admin'),
      ts: now().toISOString(),
      kind: 'admin',
      decision: { kind: 'pass', ruleId: 'app-config', reason },
    });

  const applyConfig = (next: NormalizedAppPolicy): void => {
    policy = next;
  };

  const setConfig = (next: AppPolicyConfig): NormalizedAppPolicy => {
    const normalized = normalizeAppPolicy(next);
    applyConfig(normalized);
    if (context !== undefined) {
      mkdirSync(context.dataDir, { recursive: true });
      writeFileSync(configPath, `${JSON.stringify(normalizedToConfig(normalized), null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
    }
    restartMonitorTimer();
    return normalized;
  };

  const loadConfig = (): NormalizedAppPolicy => {
    if (configPath === '' || !existsSync(configPath)) return normalizeAppPolicy({ monitor: false });
    try {
      const raw = JSON.parse(readFileSync(configPath, 'utf8')) as unknown;
      const issues = validateAppPolicy(raw);
      if (issues.length > 0) {
        log('warn', 'app 配置文件校验失败，使用默认配置', { issues: issues.length });
        return normalizeAppPolicy({ monitor: false });
      }
      return normalizeAppPolicy(raw as AppPolicyConfig);
    } catch (error) {
      log('warn', 'app 配置文件无法读取，使用默认配置', { error: errorMessage(error) });
      return normalizeAppPolicy({ monitor: false });
    }
  };

  const publicConfig = (): AppPolicyConfig => normalizedToConfig(policy);

  const pruneContext = (at: number): void => {
    for (const [pid, seenAt] of agents) {
      if (at - seenAt > agentTtlMs) agents.delete(pid);
    }
    if (policy.sessionWindowMs <= 0) {
      sessions.clear();
      return;
    }
    for (const [sessionId, seenAt] of sessions) {
      if (at - seenAt > policy.sessionWindowMs) sessions.delete(sessionId);
    }
  };

  const activeSessionIds = (): string[] => {
    pruneContext(nowMs());
    return [...sessions.keys()];
  };

  const classifyOrigin = (
    proc: ProcessInfo,
    chain: readonly ParentChainEntry[],
  ): {
    readonly origin: 'ai-ancestor' | 'ai-session' | 'human';
    readonly sessionIds: string[];
  } => {
    const at = nowMs();
    pruneContext(at);
    const agentPids = new Set(agents.keys());
    const isAgentTree = chain.some((entry) => agentPids.has(entry.pid));
    if (isAgentTree) {
      return { origin: 'ai-ancestor', sessionIds: [...sessions.keys()] };
    }
    if (policy.sessionWindowMs > 0 && sessions.size > 0) {
      return { origin: 'ai-session', sessionIds: [...sessions.keys()] };
    }
    return { origin: 'human', sessionIds: [] };
  };

  const recordEvent = (event: AppProcessEvent): void => {
    events.push(event);
    if (events.length > 200) events.splice(0, events.length - 200);
  };

  const enqueueInterrupt = (input: {
    readonly sessionIds: readonly string[];
    readonly ruleId: string;
    readonly pid: number;
    readonly name: string;
    readonly exe?: string;
    readonly reason: string;
    readonly killFailed: boolean;
  }): AppInterrupt => {
    interruptSeq += 1;
    const interrupt: AppInterrupt = {
      seq: interruptSeq,
      id: `app-interrupt-${interruptSeq}`,
      ts: now().toISOString(),
      sessionId: input.sessionIds[0] ?? 'process-monitor',
      sessionIds: [...input.sessionIds],
      ruleId: input.ruleId,
      pid: input.pid,
      name: input.name,
      ...(input.exe === undefined ? {} : { exe: input.exe }),
      reason: input.reason,
      killFailed: input.killFailed,
    };
    interrupts.push(interrupt);
    if (interrupts.length > 100) interrupts.splice(0, interrupts.length - 100);
    return interrupt;
  };

  const buildAuditAction = (
    proc: ProcessInfo,
    parentChain: readonly ParentChainEntry[],
    chainText: string,
    tool: string,
    details: string,
    sessionId: string,
  ): NormalizedAction => ({
    kind: 'app.launch',
    targets: [
      { type: 'process', value: proc.exe ?? proc.name },
      { type: 'process', value: `pid:${proc.pid}` },
      { type: 'process', value: `parentChain:${chainText}` },
    ],
    confidence: 'inferred',
    raw: { tool, argsDigest: `sha256:${sha256Hex(details)}` },
    origin: { sessionId },
  });

  const selectBackgroundRule = (
    input: AppMatchInput,
    rules: readonly NormalizedAppRule[],
  ): NormalizedAppRule | undefined => {
    const candidates = rules.filter((rule) => rule.blockBackground);
    return findMatchingAppRule(candidates, input);
  };

  const handleBackgroundProcess = async (
    proc: ProcessInfo,
    current: readonly ProcessInfo[],
  ): Promise<AppProcessEvent | undefined> => {
    const blockRules = policy.rules.filter((rule) => rule.enabled && rule.blockBackground);
    if (blockRules.length === 0) return undefined;
    let exe = proc.exe;
    if (exe === undefined && sampler.executablePath !== undefined) {
      try {
        exe = await sampler.executablePath(proc.pid);
      } catch {
        exe = undefined;
      }
    }
    const effective: ProcessInfo = exe === undefined ? proc : { ...proc, exe };
    const parentChain = buildParentChain(effective, current);
    const originInfo = classifyOrigin(effective, parentChain);
    let rule = selectBackgroundRule({ name: effective.name, exe: effective.exe }, blockRules);
    if (rule === undefined) {
      const needs: AppMetadataNeeds = appRulesNeedingMetadata(policy.rules);
      if (needs.signer || needs.hash) {
        let meta: { productName?: string; signer?: string; hash?: string } = {};
        try {
          meta = await metadataProvider(
            {
              ...(effective.exe === undefined ? {} : { exe: effective.exe }),
              name: effective.name,
            },
            needs,
          );
        } catch (error) {
          log('debug', 'app 进程元数据解析失败', {
            pid: effective.pid,
            error: errorMessage(error),
          });
        }
        rule = selectBackgroundRule(
          {
            name: effective.name,
            ...(effective.exe === undefined ? {} : { exe: effective.exe }),
            ...(meta.productName === undefined ? {} : { productName: meta.productName }),
            ...(meta.signer === undefined ? {} : { signer: meta.signer }),
            ...(meta.hash === undefined ? {} : { hash: meta.hash }),
          },
          blockRules,
        );
      }
    }
    if (rule === undefined) return undefined;
    if (originInfo.origin === 'human' && rule.humanLaunch !== 'block') {
      stats.humanIgnored += 1;
      return undefined;
    }
    const chainText = formatProcessChain(effective, parentChain);
    const matched = rule;
    const resolvedRuleId = matched.id;
    const outcome = await killProcess(effective.pid);
    const killFailed = !outcome.ok;
    const sessionIds = originInfo.sessionIds;
    const primarySession = sessionIds[0] ?? 'process-monitor';
    const matchedDescription = `${matched.matchBy}=${matched.value}`;
    const reason = killFailed
      ? `[BM_APP_KILL_FAILED] killFailed=true 后台进程命中禁用软件规则 ${resolvedRuleId}（${matchedDescription}）：pid=${effective.pid} exe=${effective.exe ?? effective.name} parentChain=${chainText}；终止失败：${outcome.error ?? '未知错误'}`
      : `[BM_APP_KILLED] 后台进程命中禁用软件规则 ${resolvedRuleId}（${matchedDescription}）：pid=${effective.pid} exe=${effective.exe ?? effective.name} parentChain=${chainText}；已终止进程。`;
    const tool = killFailed ? 'app:kill-failed' : 'app:process-monitor';
    const action = buildAuditAction(
      effective,
      parentChain,
      chainText,
      tool,
      `${resolvedRuleId}|${effective.pid}|${chainText}|${killFailed ? 'failed' : 'killed'}`,
      primarySession,
    );
    let auditEvent: { id: string; seq: number } | undefined;
    try {
      const event = appendAudit({
        id: makeId(killFailed ? 'app-kill-failed' : 'app-killed'),
        ts: now().toISOString(),
        kind: 'alert',
        action,
        decision: { kind: 'interrupt', ruleId: resolvedRuleId, reason },
      });
      auditEvent = { id: event.id, seq: event.seq };
    } catch (error) {
      log('error', 'app 审计事件写入失败', { error: errorMessage(error) });
    }
    enqueueInterrupt({
      sessionIds,
      ruleId: resolvedRuleId,
      pid: effective.pid,
      name: effective.name,
      ...(effective.exe === undefined ? {} : { exe: effective.exe }),
      reason,
      killFailed,
    });
    const record: AppProcessEvent = {
      id: makeId('app-event'),
      ts: now().toISOString(),
      type: killFailed ? 'kill-failed' : 'background-killed',
      pid: effective.pid,
      ppid: effective.ppid,
      name: effective.name,
      ...(effective.exe === undefined ? {} : { exe: effective.exe }),
      parentChain,
      ruleId: resolvedRuleId,
      matchBy: matched.matchBy,
      value: matched.value,
      origin: originInfo.origin,
      originSessionIds: sessionIds,
      killed: !killFailed,
      killFailed,
      ...(outcome.error === undefined ? {} : { error: outcome.error }),
      ...(auditEvent === undefined
        ? {}
        : { auditEventId: auditEvent.id, auditSeq: auditEvent.seq }),
    };
    recordEvent(record);
    log(
      killFailed ? 'error' : 'warn',
      killFailed ? 'app 后台进程终止失败' : 'app 已终止被禁用的后台进程',
      {
        pid: effective.pid,
        exe: effective.exe ?? effective.name,
        ruleId: resolvedRuleId,
        killFailed,
      },
    );
    return record;
  };

  const killProcess = async (
    pid: number,
  ): Promise<{ readonly ok: boolean; readonly error?: string }> => {
    try {
      const outcome = await killer.kill(pid);
      return outcome.ok ? { ok: true } : { ok: false, error: outcome.error ?? '终止失败' };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  };

  const sampleOnce = (): Promise<SampleOutcome> => {
    if (currentSample !== undefined) return currentSample;
    const run = (async (): Promise<SampleOutcome> => {
      const startedAt = performance.now();
      try {
        const sample = await sampler.sample();
        stats.samples += 1;
        stats.lastSampleMs = sample.durationMs;
        stats.lastSampleAt = now().toISOString();
        monitoringError = undefined;
        const current = sample.processes;
        if (!baselineReady) {
          baseline = [...current];
          baselineReady = true;
          stats.lastAnalysisMs = Math.max(0, performance.now() - startedAt - sample.durationMs);
          return { ok: true, baseline: true, total: current.length, added: [], events: [] };
        }
        const added = diffNewProcesses(baseline, current);
        const processed: AppProcessEvent[] = [];
        for (const proc of added) {
          try {
            const result = await handleBackgroundProcess(proc, current);
            if (result !== undefined) processed.push(result);
          } catch (error) {
            log('warn', 'app 新增进程处理失败', {
              pid: proc.pid,
              error: errorMessage(error),
            });
          }
        }
        baseline = [...current];
        stats.lastAnalysisMs = Math.max(0, performance.now() - startedAt - sample.durationMs);
        return {
          ok: true,
          baseline: false,
          total: current.length,
          added: added.map((proc) => ({
            pid: proc.pid,
            name: proc.name,
            ...(proc.exe === undefined ? {} : { exe: proc.exe }),
          })),
          events: processed,
        };
      } catch (error) {
        stats.failures += 1;
        stats.lastError = errorMessage(error);
        monitoringError = stats.lastError;
        log('warn', 'app 进程采样失败', { error: stats.lastError });
        return {
          ok: false,
          total: baseline.length,
          added: [],
          events: [],
          error: stats.lastError,
        };
      }
    })();
    currentSample = run;
    void run.finally(() => {
      if (currentSample === run) currentSample = undefined;
    });
    return run;
  };

  function restartMonitorTimer(): void {
    if (monitorTimer !== undefined) {
      clearInterval(monitorTimer);
      monitorTimer = undefined;
    }
    if (context === undefined) return;
    if (options.autoMonitor === false || !policy.monitor) return;
    monitorTimer = setInterval(() => {
      void sampleOnce();
    }, policy.pollIntervalMs);
    if (typeof monitorTimer.unref === 'function') monitorTimer.unref();
  }

  const buildStatus = (): Record<string, unknown> => {
    const cpuEstimatePercent =
      policy.pollIntervalMs > 0
        ? ((stats.lastSampleMs + stats.lastAnalysisMs) / policy.pollIntervalMs) * 100
        : null;
    return {
      ok: true,
      module: 'app',
      monitor: {
        enabled: policy.monitor,
        running: monitorTimer !== undefined,
        sampler: samplerKind,
        baseline: baselineReady,
        totalProcesses: baseline.length,
        pollIntervalMs: policy.pollIntervalMs,
        sessionWindowMs: policy.sessionWindowMs,
        lastSampleAt: stats.lastSampleAt,
        lastSampleMs: Number(stats.lastSampleMs.toFixed(2)),
        lastAnalysisMs: Number(stats.lastAnalysisMs.toFixed(2)),
        cpuEstimatePercent:
          cpuEstimatePercent === null ? null : Number(cpuEstimatePercent.toFixed(3)),
        samples: stats.samples,
        failures: stats.failures,
        ...(stats.lastError === undefined ? {} : { lastError: stats.lastError }),
        ...(monitoringError === undefined ? {} : { monitoringError }),
      },
      rules: {
        total: policy.rules.length,
        enabled: policy.rules.filter((rule) => rule.enabled).length,
        blockLaunch: policy.rules.filter((rule) => rule.enabled && rule.blockLaunch).length,
        blockBackground: policy.rules.filter((rule) => rule.enabled && rule.blockBackground).length,
      },
      agents: [...agents.keys()],
      activeSessions: [...sessions.keys()],
      interrupts: { pending: interrupts.length, latestSeq: interruptSeq },
      humanIgnored: stats.humanIgnored,
      events: events.length,
      configPath,
    };
  };

  const handleManualKill = async (
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    const pid = body.pid;
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
      throw new AppRouteError(400, 'BM_INVALID_REQUEST', 'pid 必须是正整数');
    }
    const ruleId =
      body.ruleId === undefined ? 'app-manual-kill' : requireString(body.ruleId, 'ruleId');
    const note =
      body.reason === undefined ? '' : requireString(body.reason, 'reason', { allowEmpty: true });
    const known =
      baseline.find((proc) => proc.pid === pid) ??
      ({ pid, ppid: 0, name: 'unknown' } satisfies ProcessInfo);
    const parentChain = buildParentChain(known, baseline);
    const chainText = formatProcessChain(known, parentChain);
    const outcome = await killProcess(pid);
    const killFailed = !outcome.ok;
    const reason = killFailed
      ? `[BM_APP_KILL_FAILED] killFailed=true 手动终止进程失败（ruleId=${ruleId}）：pid=${pid} exe=${known.exe ?? known.name} parentChain=${chainText}；失败原因：${outcome.error ?? '未知错误'}${note === '' ? '' : `；备注：${note}`}`
      : `手动终止进程（ruleId=${ruleId}）：pid=${pid} exe=${known.exe ?? known.name} parentChain=${chainText}${note === '' ? '' : `；备注：${note}`}`;
    const action = buildAuditAction(
      known,
      parentChain,
      chainText,
      killFailed ? 'app:manual-kill-failed' : 'app:manual-kill',
      `${pid}|${chainText}|${killFailed ? 'failed' : 'killed'}`,
      'app-manual',
    );
    const audit = appendAudit({
      id: makeId(killFailed ? 'app-manual-kill-failed' : 'app-manual-kill'),
      ts: now().toISOString(),
      kind: killFailed ? 'alert' : 'admin',
      action,
      decision: {
        kind: killFailed ? 'interrupt' : 'pass',
        ruleId,
        reason,
      },
    });
    const record: AppProcessEvent = {
      id: makeId('app-event'),
      ts: now().toISOString(),
      type: killFailed ? 'manual-kill-failed' : 'manual-kill',
      pid,
      ppid: known.ppid,
      name: known.name,
      ...(known.exe === undefined ? {} : { exe: known.exe }),
      parentChain,
      ruleId,
      origin: 'manual',
      originSessionIds: [],
      killed: !killFailed,
      killFailed,
      ...(outcome.error === undefined ? {} : { error: outcome.error }),
      auditEventId: audit.id,
      auditSeq: audit.seq,
    };
    recordEvent(record);
    return {
      ok: outcome.ok,
      killFailed,
      ...(outcome.error === undefined ? {} : { error: outcome.error }),
      event: record,
      auditEvent: audit,
    };
  };

  const buildRoutes = (): AppRouteSpec[] => [
    { method: 'GET', path: '/v1/app/status', handler: () => ({ body: buildStatus() }) },
    {
      method: 'GET',
      path: '/v1/app/config',
      handler: () => ({ body: { config: publicConfig() } }),
    },
    {
      method: 'PUT',
      path: '/v1/app/config',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        if (!isRecord(body.config)) {
          throw new AppRouteError(400, 'BM_INVALID_REQUEST', '请求体需要 { config }');
        }
        const next = setConfig(body.config as AppPolicyConfig);
        const adminEvent = appendAdmin(
          `软件禁用配置已更新：规则 ${next.rules.length} 条，monitor=${next.monitor}，pollIntervalMs=${next.pollIntervalMs}，sessionWindowMs=${next.sessionWindowMs}`,
        );
        return { body: { config: normalizedToConfig(next), adminEvent } };
      },
    },
    {
      method: 'POST',
      path: '/v1/app/rules',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        const rule = parseRuleBody(body);
        const base = normalizedToConfig(policy);
        const existing = [...(base.rules ?? [])];
        const ids = new Set(
          existing.map((item) => item.id).filter((id): id is string => id !== undefined),
        );
        let ruleId = rule.id;
        if (ruleId === undefined) {
          let counter = existing.length + 1;
          while (ids.has(`app-rule-${counter}`) || `app-rule-${counter}` === APP_SETTINGS_RULE_ID) {
            counter += 1;
          }
          ruleId = `app-rule-${counter}`;
        }
        const nextRule: AppRuleConfig = { ...rule, id: ruleId };
        const index = existing.findIndex((item) => item.id === ruleId);
        const nextRules = [...existing];
        if (index === -1) nextRules.push(nextRule);
        else nextRules[index] = nextRule;
        const next = setConfig({ ...base, rules: nextRules });
        const saved = next.rules.find((item) => item.id === ruleId);
        const adminEvent = appendAdmin(
          `软件禁用规则${index === -1 ? '新增' : '更新'}：${ruleId}（${saved?.matchBy ?? rule.matchBy ?? 'exe'}=${saved?.value ?? rule.value}）`,
        );
        return { body: { config: normalizedToConfig(next), rule: saved, adminEvent } };
      },
    },
    {
      method: 'POST',
      path: '/v1/app/rules/delete',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        const id = requireString(body.id, 'id');
        const base = normalizedToConfig(policy);
        const existing = base.rules ?? [];
        const removed = existing.find((item) => item.id === id);
        if (removed === undefined) {
          throw new AppRouteError(404, 'BM_APP_RULE_NOT_FOUND', `未找到软件禁用规则：${id}`);
        }
        const next = setConfig({ ...base, rules: existing.filter((item) => item.id !== id) });
        const adminEvent = appendAdmin(`软件禁用规则删除：${id}`);
        return { body: { config: normalizedToConfig(next), removed, adminEvent } };
      },
    },
    {
      method: 'POST',
      path: '/v1/app/sample',
      handler: async () => {
        const result = await sampleOnce();
        return {
          status: result.ok ? 200 : 502,
          body: {
            ...result,
            stats: {
              lastSampleMs: Number(stats.lastSampleMs.toFixed(2)),
              lastAnalysisMs: Number(stats.lastAnalysisMs.toFixed(2)),
              pollIntervalMs: policy.pollIntervalMs,
              cpuEstimatePercent:
                policy.pollIntervalMs > 0
                  ? Number(
                      (
                        ((stats.lastSampleMs + stats.lastAnalysisMs) / policy.pollIntervalMs) *
                        100
                      ).toFixed(3),
                    )
                  : null,
            },
            status: buildStatus(),
          },
        };
      },
    },
    {
      method: 'GET',
      path: '/v1/app/events',
      handler: (req) => {
        const limitRaw = req.query.get('limit');
        const limit = limitRaw === null ? 50 : Math.min(Math.max(1, Number(limitRaw) || 0), 200);
        return { body: { events: events.slice(-limit).reverse(), total: events.length } };
      },
    },
    {
      method: 'POST',
      path: '/v1/app/kill',
      handler: async (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        return { body: await handleManualKill(body) };
      },
    },
    {
      method: 'POST',
      path: '/v1/app/agent',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        const pid = body.pid;
        if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
          throw new AppRouteError(400, 'BM_INVALID_REQUEST', 'pid 必须是正整数');
        }
        const at = nowMs();
        agents.set(pid, at);
        pruneContext(at);
        if (body.sessionId !== undefined) {
          const sessionId = requireString(body.sessionId, 'sessionId');
          sessions.set(sessionId, at);
        }
        return {
          body: { ok: true, agents: [...agents.keys()], activeSessions: [...sessions.keys()] },
        };
      },
    },
    {
      method: 'POST',
      path: '/v1/app/activity',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        const sessionId = requireString(body.sessionId, 'sessionId');
        const at = nowMs();
        sessions.set(sessionId, at);
        pruneContext(at);
        return { body: { ok: true, activeSessions: [...sessions.keys()] } };
      },
    },
    {
      method: 'GET',
      path: '/v1/app/interrupts',
      handler: (req) => {
        const sinceRaw = req.query.get('since');
        const since = sinceRaw === null ? 0 : Number(sinceRaw);
        const threshold = Number.isInteger(since) && since >= 0 ? since : 0;
        return {
          body: {
            interrupts: interrupts.filter((item) => item.seq > threshold),
            latestSeq: interruptSeq,
            activeSessions: activeSessionIds(),
          },
        };
      },
    },
    {
      method: 'GET',
      path: '/v1/app/inventory',
      handler: async () => {
        const inventory = options.inventory ?? listInstalledApps;
        const result = await inventory();
        return { body: result };
      },
    },
  ];

  const wrap =
    (handler: AppRouteHandler): AppRouteHandler =>
    async (req) => {
      try {
        return await handler(req);
      } catch (error) {
        if (error instanceof AppRouteError) {
          return {
            status: error.status,
            body: { error: { code: error.code, message: error.message } },
          };
        }
        if (error instanceof AppConfigError) {
          return {
            status: 400,
            body: { error: { code: error.code, message: error.message }, issues: error.issues },
          };
        }
        log('error', 'app 模块路由处理失败', { error: errorMessage(error) });
        throw error;
      }
    };

  return {
    id: 'app',
    async register(ctx) {
      context = ctx;
      configPath = options.configPath ?? join(ctx.dataDir, 'app-policy.json');
      applyConfig(loadConfig());
      for (const route of buildRoutes()) {
        ctx.router.add({ ...route, handler: wrap(route.handler) });
      }
      if (policy.monitor && options.autoMonitor !== false) {
        // 不阻塞 bmd 启动：Windows 采样器首次启动需编译 C# 助手（约 1–2s），
        // 基线采样在后台完成；首次成功采样前所有现存进程都只作为基线，不会误杀。
        void sampleOnce();
      }
      restartMonitorTimer();
      log('info', 'app 模块已注册', {
        sampler: samplerKind,
        rules: policy.rules.length,
        monitor: policy.monitor,
        pollIntervalMs: policy.pollIntervalMs,
      });
    },
    async dispose() {
      if (monitorTimer !== undefined) {
        clearInterval(monitorTimer);
        monitorTimer = undefined;
      }
      await closeBackend();
      agents.clear();
      sessions.clear();
      interrupts.length = 0;
      context = undefined;
    },
  };
}

/** 默认单例：注册进 packages/daemon/src/modules.ts。 */
export const appDaemonModule: AppDaemonModuleLike = createAppDaemonModule();
