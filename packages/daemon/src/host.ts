import { timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { join } from 'node:path';
import { PROTOCOL_VERSION } from '@boundary-manager/core';
import { AuditStore } from './audit-store.js';
import { hmacKeyBytes, loadOrCreateDeviceKeys } from './device.js';
import { DaemonError, HttpError } from './errors.js';
import type { DaemonLogger, DaemonModule, DaemonModuleContext } from './module.js';
import { daemonModules } from './modules.js';
import {
  databaseFilePath,
  generateToken,
  isProcessAlive,
  readRuntime,
  removeRuntime,
  resolveDataDir,
  writeRuntime,
  type RuntimeInfo,
} from './runtime.js';
import { Router, type HttpMethod, type RouteRequest, type RouteResponse } from './router.js';
import { registerBuiltinRoutes } from './routes.js';
import { SnapshotService } from './snapshots.js';

const DEFAULT_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_ANCHOR_INTERVAL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;

/**
 * Fetch 标准禁止请求的端口：Node 的 fetch（undici）会以 "bad port" 拒绝。
 * 守护进程的随机端口必须避开它们，否则 Studio / CLI 的 fetch 可能随机失败。
 */
const FETCH_BAD_PORTS: ReadonlySet<number> = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102,
  103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465,
  512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993,
  995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668,
  6669, 6679, 6697, 10080,
]);

export function isFetchBlockedPort(port: number): boolean {
  return FETCH_BAD_PORTS.has(port);
}

export interface DaemonOptions {
  /** 数据目录；缺省用 resolveDataDir()（%LOCALAPPDATA%\\BoundaryManager 或 BM_DATA_DIR）。 */
  readonly dataDir?: string;
  readonly modules?: readonly DaemonModule[];
  /** 启动令牌轮换周期，默认 24h。 */
  readonly tokenTtlMs?: number;
  /** 每日锚点写入周期，默认 24h（本地 SQLite + mirror 文件）。 */
  readonly anchorIntervalMs?: number;
  /** 锚点 mirror 目录，缺省 <dataDir>/anchors（anchors.jsonl）。 */
  readonly anchorMirrorDir?: string;
  /** 新签发快照的默认有效期，默认 24h。 */
  readonly snapshotTtlMs?: number;
  readonly maxBodyBytes?: number;
  readonly log?: DaemonLogger;
  readonly now?: () => Date;
}

export interface DaemonHandle {
  readonly pid: number;
  readonly dataDir: string;
  readonly host: '127.0.0.1';
  readonly port: number;
  readonly baseUrl: string;
  readonly protocolVersion: number;
  readonly startedAt: string;
  readonly runtimePath: string;
  readonly audit: AuditStore;
  readonly snapshots: SnapshotService;
  readonly router: Router;
  getToken(): string;
  rotateToken(): Promise<string>;
  stop(): Promise<void>;
}

export function anchorMirrorFilePath(dataDir: string, mirrorDir?: string): string {
  return join(mirrorDir ?? join(dataDir, 'anchors'), 'anchors.jsonl');
}

const defaultLogger: DaemonLogger = (level, message, meta) => {
  if (level === 'warn' || level === 'error') {
    const suffix = meta === undefined ? '' : ` ${JSON.stringify(meta)}`;
    console.error(`[bmd] ${level}: ${message}${suffix}`);
  }
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function bearerToken(headers: IncomingHttpHeaders): string | undefined {
  const raw = headers.authorization;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(value.trim());
  return match?.[1];
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders: Readonly<Record<string, string>> = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    ...extraHeaders,
  });
  res.end(payload);
}

function sendError(
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
  extraHeaders: Readonly<Record<string, string>> = {},
): void {
  sendJson(res, status, { error: { code, message } }, extraHeaders);
}

type BodyReadResult =
  | { readonly ok: true; readonly body: unknown }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly message: string;
    };

function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<BodyReadResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        resolve({
          ok: false,
          status: 413,
          code: 'BM_PAYLOAD_TOO_LARGE',
          message: `请求体超过上限 ${maxBytes} 字节`,
        });
        return;
      }
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.trim() === '') {
        resolve({ ok: true, body: undefined });
        return;
      }
      try {
        resolve({ ok: true, body: JSON.parse(text) as unknown });
      } catch {
        resolve({
          ok: false,
          status: 400,
          code: 'BM_INVALID_JSON',
          message: '请求体不是合法 JSON',
        });
      }
    });
    req.on('error', () => {
      resolve({
        ok: false,
        status: 400,
        code: 'BM_REQUEST_ERROR',
        message: '读取请求体失败',
      });
    });
  });
}

interface RequestListenerDeps {
  readonly router: Router;
  readonly getToken: () => string;
  readonly maxBodyBytes: number;
  readonly log: DaemonLogger;
}

function createRequestListener(
  deps: RequestListenerDeps,
): (req: IncomingMessage, res: ServerResponse) => void {
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      sendError(res, 400, 'BM_INVALID_URL', '请求 URL 非法');
      return;
    }
    const method = (req.method ?? 'GET').toUpperCase();
    const match = deps.router.match(method, url.pathname);
    if (match === undefined) {
      const allowed = deps.router.allowedMethods(url.pathname);
      if (allowed.length > 0) {
        sendError(res, 405, 'BM_METHOD_NOT_ALLOWED', `方法 ${method} 不被允许`, {
          Allow: allowed.join(', '),
        });
      } else {
        sendError(res, 404, 'BM_NOT_FOUND', '未找到路由');
      }
      return;
    }
    if (match.route.auth !== false) {
      const provided = bearerToken(req.headers);
      if (provided === undefined || !constantTimeEqual(provided, deps.getToken())) {
        sendError(res, 401, 'BM_UNAUTHORIZED', '缺少或无效的 Bearer 令牌', {
          'WWW-Authenticate': 'Bearer',
        });
        return;
      }
    }
    let body: unknown;
    if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
      const result = await readJsonBody(req, deps.maxBodyBytes);
      if (!result.ok) {
        sendError(res, result.status, result.code, result.message);
        return;
      }
      body = result.body;
    }
    const request: RouteRequest = {
      method: method as HttpMethod,
      path: url.pathname,
      params: match.params,
      query: url.searchParams,
      headers: req.headers,
      body,
    };
    let response: RouteResponse;
    try {
      response = await match.route.handler(request);
    } catch (error) {
      if (error instanceof HttpError) {
        sendError(res, error.status, error.code, error.message);
        return;
      }
      deps.log('error', '路由处理失败', {
        method,
        path: url.pathname,
        error: errorMessage(error),
      });
      sendError(res, 500, 'BM_INTERNAL', '内部错误');
      return;
    }
    if (response.body === undefined) {
      res.writeHead(response.status ?? 204, { ...(response.headers ?? {}) });
      res.end();
      return;
    }
    sendJson(res, response.status ?? 200, response.body, response.headers ?? {});
  };
  return (req, res) => {
    void handle(req, res).catch((error: unknown) => {
      deps.log('error', '未处理的请求异常', { error: errorMessage(error) });
      try {
        if (!res.headersSent) {
          sendError(res, 500, 'BM_INTERNAL', '内部错误');
        } else {
          res.end();
        }
      } catch {
        // ignore
      }
    });
  };
}

function requirePositiveInteger(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value <= 0) {
    throw new DaemonError('BM_INVALID_ARGUMENT', `${name} 必须是正整数`);
  }
  return value;
}

/**
 * 启动 bmd 宿主：打开 SQLite、加载/生成设备密钥、注册内建与扩展模块路由、
 * 监听 127.0.0.1 随机端口、写 runtime.json（0600）、启动令牌轮换与每日锚点定时器。
 */
export async function startDaemon(options: DaemonOptions = {}): Promise<DaemonHandle> {
  const dataDir = resolveDataDir(options.dataDir);
  const log = options.log ?? defaultLogger;
  const modules = options.modules ?? daemonModules;
  const now = options.now ?? (() => new Date());
  const tokenTtlMs = requirePositiveInteger(options.tokenTtlMs, DEFAULT_TOKEN_TTL_MS, 'tokenTtlMs');
  const anchorIntervalMs = requirePositiveInteger(
    options.anchorIntervalMs,
    DEFAULT_ANCHOR_INTERVAL_MS,
    'anchorIntervalMs',
  );
  const snapshotTtlMs = requirePositiveInteger(
    options.snapshotTtlMs,
    DEFAULT_SNAPSHOT_TTL_MS,
    'snapshotTtlMs',
  );
  const maxBodyBytes = requirePositiveInteger(
    options.maxBodyBytes,
    DEFAULT_MAX_BODY_BYTES,
    'maxBodyBytes',
  );

  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const existing = readRuntime(dataDir);
  if (existing !== undefined && existing.pid !== process.pid && isProcessAlive(existing.pid)) {
    throw new DaemonError(
      'BM_DAEMON_ALREADY_RUNNING',
      `数据目录 ${dataDir} 已有运行中的 bmd（pid ${existing.pid}）`,
    );
  }

  const deviceKeys = loadOrCreateDeviceKeys(dataDir);
  const dbPath = databaseFilePath(dataDir);
  const router = new Router();
  let audit: AuditStore | undefined;
  let snapshots: SnapshotService | undefined;
  let server: Server | undefined;
  const startedModules: DaemonModule[] = [];
  let runtimeWritten = false;
  const startedAt = now().toISOString();
  let token = generateToken();
  let port = 0;

  const closeServer = async (): Promise<void> => {
    if (server === undefined) return;
    const active = server;
    server = undefined;
    await new Promise<void>((resolve) => {
      try {
        active.close(() => resolve());
        active.closeAllConnections();
      } catch {
        resolve();
      }
    });
  };

  const disposeModules = async (): Promise<void> => {
    for (const module of [...startedModules].reverse()) {
      try {
        await module.dispose?.();
      } catch (error) {
        log('error', '模块 dispose 失败', { module: module.id, error: errorMessage(error) });
      }
    }
    startedModules.length = 0;
  };

  try {
    audit = new AuditStore(dbPath);
    snapshots = new SnapshotService(dbPath, hmacKeyBytes(deviceKeys), { ttlMs: snapshotTtlMs });
    const auditStore = audit;
    const snapshotService = snapshots;

    registerBuiltinRoutes(router, auditStore, snapshotService, {
      pid: process.pid,
      startedAt,
    });

    const seenIds = new Set<string>();
    for (const module of modules) {
      if (
        typeof module !== 'object' ||
        module === null ||
        typeof module.id !== 'string' ||
        module.id.trim() === '' ||
        typeof module.register !== 'function'
      ) {
        throw new DaemonError('BM_MODULE_INVALID', '模块必须是带 id/register 的对象');
      }
      if (seenIds.has(module.id)) {
        throw new DaemonError('BM_MODULE_DUPLICATE', `模块 id 重复：${module.id}`);
      }
      seenIds.add(module.id);
      const context: DaemonModuleContext = {
        dataDir,
        protocolVersion: PROTOCOL_VERSION,
        audit: auditStore,
        snapshots: snapshotService,
        router,
        log,
      };
      await module.register(context);
      startedModules.push(module);
    }

    const listener = createRequestListener({
      router,
      getToken: () => token,
      maxBodyBytes,
      log,
    });
    server = createServer(listener);
    for (let attempt = 0; ; attempt += 1) {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => reject(error);
        server?.once('error', onError);
        server?.listen(0, '127.0.0.1', () => {
          server?.off('error', onError);
          resolve();
        });
      });
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new DaemonError('BM_HOST_LISTEN_FAILED', '无法获取监听端口');
      }
      port = address.port;
      if (!isFetchBlockedPort(port)) break;
      await new Promise<void>((resolve, reject) => {
        server?.close((error) => (error === undefined ? resolve() : reject(error)));
      });
      if (attempt >= 20) {
        throw new DaemonError('BM_HOST_LISTEN_FAILED', '未能分配到可被 fetch 使用的本地随机端口');
      }
    }
    const runtimeInfo: RuntimeInfo = {
      pid: process.pid,
      port,
      token,
      startedAt,
      protocolVersion: PROTOCOL_VERSION,
    };
    writeRuntime(dataDir, runtimeInfo);
    runtimeWritten = true;

    const rotateToken = async (): Promise<string> => {
      const next = generateToken();
      writeRuntime(dataDir, { ...runtimeInfo, token: next });
      token = next;
      return next;
    };
    const tokenTimer = setInterval(() => {
      void rotateToken().catch((error: unknown) => {
        log('error', '启动令牌轮换失败', { error: errorMessage(error) });
      });
    }, tokenTtlMs);
    tokenTimer.unref();

    const mirrorPath = anchorMirrorFilePath(dataDir, options.anchorMirrorDir);
    const anchorTimer = setInterval(() => {
      try {
        auditStore.createAnchor('daily', { mirrorPath, now: now() });
      } catch (error) {
        log('error', '每日锚点写入失败', { error: errorMessage(error) });
      }
    }, anchorIntervalMs);
    anchorTimer.unref();

    let stopped = false;
    const stop = async (): Promise<void> => {
      if (stopped) return;
      stopped = true;
      clearInterval(tokenTimer);
      clearInterval(anchorTimer);
      await disposeModules();
      await closeServer();
      try {
        removeRuntime(dataDir, { pid: process.pid, token });
      } catch (error) {
        log('warn', '清理 runtime.json 失败', { error: errorMessage(error) });
      }
      try {
        snapshotService.close();
      } catch (error) {
        log('warn', '关闭快照存储失败', { error: errorMessage(error) });
      }
      try {
        auditStore.close();
      } catch (error) {
        log('warn', '关闭审计存储失败', { error: errorMessage(error) });
      }
    };

    const handle: DaemonHandle = {
      pid: process.pid,
      dataDir,
      host: '127.0.0.1',
      port,
      baseUrl: `http://127.0.0.1:${port}`,
      protocolVersion: PROTOCOL_VERSION,
      startedAt,
      runtimePath: join(dataDir, 'runtime.json'),
      audit: auditStore,
      snapshots: snapshotService,
      router,
      getToken: () => token,
      rotateToken,
      stop,
    };
    return handle;
  } catch (error) {
    await disposeModules();
    await closeServer();
    if (runtimeWritten) {
      try {
        removeRuntime(dataDir, { pid: process.pid });
      } catch {
        // ignore
      }
    }
    try {
      snapshots?.close();
    } catch {
      // ignore
    }
    try {
      audit?.close();
    } catch {
      // ignore
    }
    throw error;
  }
}
