import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { normalizeScanPolicy, ScanConfigError, validateScanPolicy } from './config.js';
import {
  scanProject,
  ScanError,
  summarizeReportForAudit,
  type ScanProjectOptions,
} from './engine.js';
import type { GitCommandRunner } from './git-runner.js';
import { renderScanReport, isScanReportFormat, type ScanReportFormat } from './render.js';
import { listBuiltinScanRules } from './rules.js';
import {
  SCAN_RULES_VERSION,
  SCAN_TOOL_NAME,
  SCAN_TOOL_VERSION,
  type ScanPolicyConfig,
  type ScanProgress,
  type ScanReport,
  type ScanRunStatus,
  type ScanRunSummary,
  type ScanSummary,
} from './types.js';

export interface ScanAuditSinkLike {
  appendEvent(draft: {
    readonly id: string;
    readonly ts: string;
    readonly kind: 'decision' | 'action' | 'alert' | 'admin' | 'scan';
    readonly decision?: unknown;
  }): { readonly id: string; readonly seq: number; readonly hash: string };
}

export interface ScanRouteRequest {
  readonly method: string;
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
  readonly query: { get(name: string): string | null };
  readonly headers: unknown;
  readonly body: unknown;
}

export interface ScanRouteResponse {
  readonly status?: number;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

export type ScanRouteHandler = (
  req: ScanRouteRequest,
) => ScanRouteResponse | Promise<ScanRouteResponse>;

export interface ScanRouteSpec {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly path: string;
  readonly handler: ScanRouteHandler;
  readonly auth?: boolean;
}

export interface ScanRouterLike {
  add(route: ScanRouteSpec): void;
}

export interface ScanDaemonContextLike {
  readonly dataDir: string;
  readonly audit: ScanAuditSinkLike;
  readonly router: ScanRouterLike;
  readonly log?: (
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    meta?: Record<string, unknown>,
  ) => void;
}

export interface ScanDaemonModuleLike {
  readonly id: 'scan';
  register(context: ScanDaemonContextLike): void | Promise<void>;
  dispose?(): void | Promise<void>;
}

export interface ScanDaemonModuleOptions {
  readonly now?: () => Date;
  readonly gitRunner?: GitCommandRunner;
  readonly maxRuns?: number;
  readonly runTtlMs?: number;
  /** 测试注入：替换实际扫描实现。 */
  readonly scanImpl?: (options: ScanProjectOptions) => Promise<ScanReport>;
}

const DEFAULT_MAX_RUNS = 20;
const DEFAULT_RUN_TTL_MS = 30 * 60 * 1000;
const MAX_ACTIVE_RUNS = 4;

class ScanRouteError extends Error {
  readonly status: number;
  readonly code: string;
  readonly extra?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.name = 'ScanRouteError';
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, message: string): Record<string, unknown> {
  if (!isRecord(value)) throw new ScanRouteError(400, 'BM_SCAN_INVALID_REQUEST', message);
  return value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface StoredScanConfig {
  readonly config: ScanPolicyConfig;
  readonly features: { readonly scan: boolean };
  readonly updatedAt?: string;
}

interface RunRecord {
  readonly id: string;
  readonly root: string;
  status: ScanRunStatus;
  readonly createdAt: string;
  readonly startedAt: string;
  finishedAt?: string;
  readonly showSecrets: boolean;
  readonly historyRequested: boolean;
  progress: ScanProgress;
  error?: string;
  summary?: ScanSummary;
  report?: ScanReport;
  readonly controller: AbortController;
}

function emptyProgress(): ScanProgress {
  return {
    phase: 'collect',
    filesScanned: 0,
    filesTotal: 0,
    linesScanned: 0,
    bytesScanned: 0,
    gitObjectsScanned: 0,
  };
}

function runSummary(record: RunRecord, includeReport: boolean): Record<string, unknown> {
  const summary: Record<string, unknown> = {
    id: record.id,
    root: record.root,
    status: record.status,
    createdAt: record.createdAt,
    startedAt: record.startedAt,
    ...(record.finishedAt === undefined ? {} : { finishedAt: record.finishedAt }),
    showSecrets: record.showSecrets,
    historyRequested: record.historyRequested,
    progress: record.progress,
    ...(record.error === undefined ? {} : { error: record.error }),
    ...(record.summary === undefined ? {} : { summary: record.summary }),
  };
  if (includeReport && record.report !== undefined) summary.report = record.report;
  return summary;
}

/**
 * 守护进程脱敏扫描模块（id='scan'）：
 * - 所有路由默认要求 Bearer 设备令牌（由 daemon 宿主鉴权）；
 * - 扫描任务在 bmd 进程内异步执行，进度可查询、可取消；
 * - 默认不联网；报告默认不含明文值；显式 showSecrets 需要 confirm 且写入审计；
 * - 不新增独立进程/端口。
 */
export function createScanDaemonModule(
  options: ScanDaemonModuleOptions = {},
): ScanDaemonModuleLike {
  const now = options.now ?? (() => new Date());
  const maxRuns = Math.max(1, options.maxRuns ?? DEFAULT_MAX_RUNS);
  const runTtlMs = Math.max(1000, options.runTtlMs ?? DEFAULT_RUN_TTL_MS);
  const runs = new Map<string, RunRecord>();
  let context: ScanDaemonContextLike | undefined;
  let stored: StoredScanConfig = { config: {}, features: { scan: false } };
  let configPath: string | undefined;

  const log = (
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    meta?: Record<string, unknown>,
  ): void => {
    context?.log?.(level, message, meta);
  };

  const pruneRuns = (): void => {
    const cutoff = now().getTime() - runTtlMs;
    const finished = [...runs.values()]
      .filter((record) => record.status !== 'running')
      .sort((a, b) => (a.finishedAt ?? a.createdAt).localeCompare(b.finishedAt ?? b.createdAt));
    for (const record of finished) {
      const ended = Date.parse(record.finishedAt ?? record.createdAt);
      if (Number.isFinite(ended) && ended < cutoff) runs.delete(record.id);
    }
    while (runs.size > maxRuns) {
      const oldest = [...runs.values()]
        .filter((record) => record.status !== 'running')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
      if (oldest === undefined) break;
      runs.delete(oldest.id);
    }
  };

  const appendAudit = (draft: Parameters<ScanAuditSinkLike['appendEvent']>[0]): void => {
    if (context === undefined) return;
    try {
      context.audit.appendEvent(draft);
    } catch (error) {
      log('error', 'scan 审计事件写入失败', { error: errorMessage(error) });
    }
  };

  const loadStoredConfig = (): void => {
    if (configPath === undefined || !existsSync(configPath)) return;
    try {
      const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as unknown;
      if (!isRecord(parsed)) return;
      const rawConfig = isRecord(parsed.config) ? parsed.config : {};
      const issues = validateScanPolicy(rawConfig);
      if (issues.length > 0) {
        log('warn', '忽略非法的 scan 持久配置', { issues: issues.length });
        return;
      }
      stored = {
        config: rawConfig as ScanPolicyConfig,
        features: {
          scan: isRecord(parsed.features) && parsed.features.scan === true,
        },
        ...(typeof parsed.updatedAt === 'string' ? { updatedAt: parsed.updatedAt } : {}),
      };
    } catch (error) {
      log('warn', '读取 scan 持久配置失败', { error: errorMessage(error) });
    }
  };

  const persistStoredConfig = (): void => {
    if (configPath === undefined) return;
    mkdirSync(join(configPath, '..'), { recursive: true });
    writeFileSync(configPath, `${JSON.stringify(stored, null, 2)}\n`, 'utf8');
  };

  const buildRoutes = (): ScanRouteSpec[] => [
    {
      method: 'GET',
      path: '/v1/scan/status',
      handler: () => {
        pruneRuns();
        const active = [...runs.values()].filter((record) => record.status === 'running').length;
        return {
          body: {
            ok: true,
            module: 'scan',
            rulesVersion: SCAN_RULES_VERSION,
            tool: { name: SCAN_TOOL_NAME, version: SCAN_TOOL_VERSION },
            ruleCount: listBuiltinScanRules().length,
            rules: listBuiltinScanRules(),
            config: stored.config,
            features: stored.features,
            configPath: configPath ?? null,
            activeRuns: active,
            totalRuns: runs.size,
          },
        };
      },
    },
    {
      method: 'PUT',
      path: '/v1/scan/config',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        const rawConfig = body.config === undefined ? {} : body.config;
        const issues = validateScanPolicy(rawConfig);
        if (issues.length > 0) {
          throw new ScanRouteError(
            400,
            issues[0]?.code ?? 'BM_SCAN_INVALID_POLICY',
            issues[0]?.message ?? '扫描配置非法',
            { issues },
          );
        }
        const features = isRecord(body.features) ? body.features : {};
        stored = {
          config: JSON.parse(JSON.stringify(rawConfig)) as ScanPolicyConfig,
          features: { scan: features.scan === true },
          updatedAt: now().toISOString(),
        };
        try {
          persistStoredConfig();
        } catch (error) {
          throw new ScanRouteError(
            500,
            'BM_SCAN_CONFIG_WRITE_FAILED',
            `保存扫描配置失败：${errorMessage(error)}`,
          );
        }
        return { body: { config: stored.config, features: stored.features } };
      },
    },
    {
      method: 'POST',
      path: '/v1/scan/runs',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        const rawPath = body.path;
        if (typeof rawPath !== 'string' || rawPath.trim() === '') {
          throw new ScanRouteError(400, 'BM_SCAN_INVALID_REQUEST', 'path 必填且必须是非空字符串');
        }
        const root = resolve(rawPath);
        if (!existsSync(root)) {
          throw new ScanRouteError(400, 'BM_SCAN_TARGET_NOT_FOUND', `扫描目标不存在：${root}`);
        }
        let stats;
        try {
          stats = statSync(root);
        } catch (error) {
          throw new ScanRouteError(
            400,
            'BM_SCAN_TARGET_UNREADABLE',
            `无法读取扫描目标：${errorMessage(error)}`,
          );
        }
        if (!stats.isDirectory() && !stats.isFile()) {
          throw new ScanRouteError(
            400,
            'BM_SCAN_INVALID_TARGET',
            `扫描目标必须是目录或文件：${root}`,
          );
        }
        const configInput = body.config === undefined ? stored.config : body.config;
        if (!isRecord(configInput)) {
          throw new ScanRouteError(400, 'BM_SCAN_INVALID_POLICY', 'config 必须是对象');
        }
        const merged: Record<string, unknown> = JSON.parse(JSON.stringify(configInput));
        if (body.history !== undefined) {
          if (typeof body.history !== 'boolean') {
            throw new ScanRouteError(400, 'BM_SCAN_INVALID_REQUEST', 'history 必须是布尔值');
          }
          merged.history = body.history;
        }
        if (body.minLevel !== undefined) merged.minLevel = body.minLevel;
        const issues = validateScanPolicy(merged);
        if (issues.length > 0) {
          throw new ScanRouteError(
            400,
            issues[0]?.code ?? 'BM_SCAN_INVALID_POLICY',
            issues[0]?.message ?? '扫描配置非法',
            { issues },
          );
        }
        let policy;
        try {
          policy = normalizeScanPolicy(merged as ScanPolicyConfig);
        } catch (error) {
          if (error instanceof ScanConfigError) {
            throw new ScanRouteError(400, error.code, error.message, { issues: error.issues });
          }
          throw error;
        }
        const showSecrets = body.showSecrets === true;
        if (showSecrets && body.confirmShowSecrets !== true) {
          throw new ScanRouteError(
            400,
            'BM_SCAN_CONFIRM_REQUIRED',
            '显示明文值需要显式确认（confirmShowSecrets: true），且该行为会写入审计',
          );
        }
        pruneRuns();
        const active = [...runs.values()].filter((record) => record.status === 'running').length;
        if (active >= MAX_ACTIVE_RUNS) {
          throw new ScanRouteError(
            409,
            'BM_SCAN_TOO_MANY_RUNS',
            '同时运行的扫描任务过多，请稍后再试',
          );
        }
        const id = `scan-${randomUUID()}`;
        const timestamp = now().toISOString();
        const record: RunRecord = {
          id,
          root,
          status: 'running',
          createdAt: timestamp,
          startedAt: timestamp,
          showSecrets,
          historyRequested: policy.history,
          progress: emptyProgress(),
          controller: new AbortController(),
        };
        runs.set(id, record);
        if (showSecrets) {
          appendAudit({
            id: `scan-show-secrets-${randomUUID()}`,
            ts: timestamp,
            kind: 'scan',
            decision: {
              kind: 'pass',
              ruleId: 'scan.show-secrets',
              reason: `扫描 ${root}（run=${id}）显式开启 showSecrets：报告包含明文命中值（明文不写入审计）`,
            },
          });
        }
        const impl = options.scanImpl ?? scanProject;
        const scanOptions: ScanProjectOptions = {
          root,
          config: merged as ScanPolicyConfig,
          showSecrets,
          signal: record.controller.signal,
          now,
          ...(options.gitRunner === undefined ? {} : { gitRunner: options.gitRunner }),
          onProgress: (progress) => {
            record.progress = progress;
          },
        };
        void impl(scanOptions)
          .then((report) => {
            record.report = report;
            record.summary = report.summary;
            record.status = report.status === 'cancelled' ? 'cancelled' : 'completed';
            record.finishedAt = now().toISOString();
            record.progress = {
              ...record.progress,
              phase: 'done',
              filesScanned: report.summary.filesScanned,
              linesScanned: report.summary.linesScanned,
              bytesScanned: report.summary.bytesScanned,
            };
            appendAudit({
              id: `scan-run-${randomUUID()}`,
              ts: record.finishedAt,
              kind: 'scan',
              decision: {
                kind: 'pass',
                ruleId: 'scan.run',
                reason: `${summarizeReportForAudit(report)} run=${id}`,
              },
            });
          })
          .catch((error: unknown) => {
            const message = errorMessage(error);
            record.error = message;
            record.finishedAt = now().toISOString();
            record.status =
              record.controller.signal.aborted || message === 'BM_SCAN_ABORTED'
                ? 'cancelled'
                : 'failed';
            appendAudit({
              id: `scan-run-${randomUUID()}`,
              ts: record.finishedAt,
              kind: 'scan',
              decision: {
                kind: 'pass',
                ruleId: 'scan.run',
                reason: `扫描失败/中断：${message} run=${id}`,
              },
            });
          });
        return { status: 201, body: { run: runSummary(record, false) } };
      },
    },
    {
      method: 'GET',
      path: '/v1/scan/runs',
      handler: () => {
        pruneRuns();
        const list = [...runs.values()]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map((record) => runSummary(record, false));
        return { body: { runs: list } };
      },
    },
    {
      method: 'GET',
      path: '/v1/scan/runs/:id',
      handler: (req) => {
        pruneRuns();
        const record = runs.get(req.params.id ?? '');
        if (record === undefined) {
          throw new ScanRouteError(
            404,
            'BM_SCAN_RUN_NOT_FOUND',
            `未找到扫描任务：${req.params.id ?? ''}`,
          );
        }
        return { body: { run: runSummary(record, true) } };
      },
    },
    {
      method: 'POST',
      path: '/v1/scan/runs/:id/cancel',
      handler: (req) => {
        const record = runs.get(req.params.id ?? '');
        if (record === undefined) {
          throw new ScanRouteError(
            404,
            'BM_SCAN_RUN_NOT_FOUND',
            `未找到扫描任务：${req.params.id ?? ''}`,
          );
        }
        if (record.status === 'running') {
          record.controller.abort();
          return { status: 202, body: { run: runSummary(record, false) } };
        }
        return { body: { run: runSummary(record, false) } };
      },
    },
    {
      method: 'POST',
      path: '/v1/scan/runs/:id/report',
      handler: (req) => {
        const record = runs.get(req.params.id ?? '');
        if (record === undefined) {
          throw new ScanRouteError(
            404,
            'BM_SCAN_RUN_NOT_FOUND',
            `未找到扫描任务：${req.params.id ?? ''}`,
          );
        }
        const body =
          req.body === undefined || req.body === null
            ? {}
            : requireRecord(req.body, '请求体必须是对象');
        const rawFormat = body.format ?? 'json';
        if (!isScanReportFormat(rawFormat)) {
          throw new ScanRouteError(
            400,
            'BM_SCAN_INVALID_FORMAT',
            'format 必须是 json | md | sarif',
          );
        }
        const format: ScanReportFormat = rawFormat;
        if (record.report === undefined) {
          if (record.status === 'failed') {
            throw new ScanRouteError(
              409,
              'BM_SCAN_RUN_FAILED',
              `扫描任务失败：${record.error ?? '未知错误'}`,
            );
          }
          throw new ScanRouteError(
            409,
            'BM_SCAN_RUN_NOT_READY',
            `扫描任务尚未完成（status=${record.status}）`,
          );
        }
        return {
          body: {
            format,
            content: renderScanReport(record.report, format),
          },
        };
      },
    },
    {
      method: 'POST',
      path: '/v1/scan/audit',
      handler: (req) => {
        const draft = requireRecord(req.body, '请求体必须是对象');
        if (context === undefined) {
          throw new ScanRouteError(503, 'BM_SCAN_MODULE_NOT_READY', '扫描模块尚未注册');
        }
        try {
          const event = context.audit.appendEvent(draft as never);
          return { status: 201, body: { event } };
        } catch (error) {
          throw new ScanRouteError(400, 'BM_INVALID_AUDIT_EVENT', errorMessage(error));
        }
      },
    },
  ];

  const wrap =
    (handler: ScanRouteHandler): ScanRouteHandler =>
    async (req) => {
      try {
        return await handler(req);
      } catch (error) {
        if (error instanceof ScanRouteError) {
          return {
            status: error.status,
            body: {
              error: { code: error.code, message: error.message },
              ...(error.extra ?? {}),
            },
          };
        }
        if (error instanceof ScanConfigError) {
          return {
            status: 400,
            body: { error: { code: error.code, message: error.message }, issues: error.issues },
          };
        }
        if (error instanceof ScanError) {
          return {
            status: 400,
            body: { error: { code: error.code, message: error.message } },
          };
        }
        log('error', 'scan 模块路由处理失败', { error: errorMessage(error) });
        return {
          status: 500,
          body: { error: { code: 'BM_SCAN_INTERNAL', message: errorMessage(error) } },
        };
      }
    };

  return {
    id: 'scan',
    register(registerContext) {
      context = registerContext;
      configPath = join(registerContext.dataDir, 'scan-config.json');
      loadStoredConfig();
      for (const route of buildRoutes()) {
        registerContext.router.add({ ...route, handler: wrap(route.handler) });
      }
      log('info', 'scan 模块已注册', {
        rulesVersion: SCAN_RULES_VERSION,
        ruleCount: listBuiltinScanRules().length,
      });
    },
    dispose() {
      for (const record of runs.values()) {
        if (record.status === 'running') {
          try {
            record.controller.abort();
          } catch {
            // ignore
          }
        }
      }
      runs.clear();
      context = undefined;
    },
  };
}

/** 默认单例：注册进 packages/daemon/src/modules.ts。 */
export const scanDaemonModule: ScanDaemonModuleLike = createScanDaemonModule();
