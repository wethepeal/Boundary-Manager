import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { arch, homedir, release } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import {
  BoundaryConfigError,
  DSH_ADAPTER_VERSION,
  DshAdapter,
  compileBoundaryPolicy,
  createDefaultBoundaryConfig,
  createDshInstallPlan,
  generateDshArtifact,
  loadBoundaryConfigFile,
  resolveBoundaryConfig,
  stringifyBoundaryConfig,
  validateBoundaryConfig,
} from '@boundary-manager/adapter-dsh';
import {
  AuditStore,
  databaseFilePath,
  exportEvidenceFromStore,
  loadDeviceKeys,
  hmacKeyBytes,
  readRuntime,
  resolveDataDir,
  SnapshotService,
} from '@boundary-manager/daemon';
import { verifyEvidenceBundle } from '@boundary-manager/evidence';
import {
  GuardConfigError,
  appendExecAllowlistEntry,
  execAllowlistForDeclaration,
  normalizeGuardPath,
} from '@boundary-manager/guard';
import { canonicalJson, isSnapshotExpired } from '@boundary-manager/policy';

export class HttpError extends Error {
  constructor(status, code, message, extra = undefined) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

function sha256Tagged(data) {
  return `sha256:${createHash('sha256').update(data).digest('hex')}`;
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

const STUDIO_SESSION_COOKIE = 'bm_studio_session';
const STUDIO_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function constantTimeEqual(a, b) {
  const left = Buffer.from(String(a), 'utf8');
  const right = Buffer.from(String(b), 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function requestLocalPort(req) {
  const port = req.socket?.localPort;
  return typeof port === 'number' && Number.isInteger(port) && port > 0 ? port : undefined;
}

function hostAllowed(req) {
  const port = requestLocalPort(req);
  const host = req.headers.host;
  if (port === undefined || typeof host !== 'string') return false;
  const value = host.toLowerCase();
  return (
    value === `127.0.0.1:${port}` ||
    value === `localhost:${port}` ||
    (port === 80 && (value === '127.0.0.1' || value === 'localhost'))
  );
}

function originAllowed(origin, port) {
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
}

function parseCookieHeader(header) {
  const cookies = new Map();
  if (typeof header !== 'string') return cookies;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name !== '') cookies.set(name, value);
  }
  return cookies;
}

function sendStudioRejection(res, pathname, status, code, message) {
  if (pathname.startsWith('/api/')) {
    sendJson(res, status, { error: { code, message } });
    return;
  }
  const payload = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Boundary Manager Studio</title></head>
<body><h1>Boundary Manager Studio</h1><p>${message}</p></body>
</html>
`;
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(payload);
}

/**
 * Studio 本机入口鉴权（F-5）：
 * - 一次性 token（`/?token=...`）换取 HttpOnly + SameSite=Strict 的 HMAC 签名 cookie；
 * - Host 只接受 127.0.0.1 / localhost（含监听端口），拒绝 DNS rebinding；
 * - 校验 Origin；非只读请求必须带同源 Origin（防跨站写请求）；
 * - 未认证的 /api/* 返回 401 JSON，未认证的页面请求返回 401 HTML。
 */
export function createStudioAuth(options = {}) {
  const token =
    typeof options.token === 'string' && options.token !== ''
      ? options.token
      : randomBytes(32).toString('base64url');
  const secret = options.secret instanceof Buffer ? options.secret : randomBytes(32);
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const sessionTtlMs =
    typeof options.sessionTtlMs === 'number' && options.sessionTtlMs > 0
      ? options.sessionTtlMs
      : STUDIO_SESSION_TTL_MS;
  const cookieName =
    typeof options.cookieName === 'string' && options.cookieName !== ''
      ? options.cookieName
      : STUDIO_SESSION_COOKIE;
  let tokenUsed = false;

  function signature(payload) {
    return createHmac('sha256', secret).update(payload).digest('base64url');
  }

  function issueCookie() {
    const payload = String(now() + sessionTtlMs);
    const maxAge = Math.max(1, Math.floor(sessionTtlMs / 1000));
    return [
      `${cookieName}=${payload}.${signature(payload)}`,
      'HttpOnly',
      'SameSite=Strict',
      'Path=/',
      `Max-Age=${maxAge}`,
    ].join('; ');
  }

  function hasValidSession(req) {
    const value = parseCookieHeader(req.headers.cookie).get(cookieName);
    if (value === undefined) return false;
    const dot = value.lastIndexOf('.');
    if (dot <= 0) return false;
    const payload = value.slice(0, dot);
    if (!/^\d+$/.test(payload)) return false;
    const expiresAt = Number(payload);
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= now()) return false;
    return constantTimeEqual(value.slice(dot + 1), signature(payload));
  }

  function entryUrl(port) {
    return `http://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`;
  }

  function handle(req, res, url) {
    const port = requestLocalPort(req);
    if (!hostAllowed(req)) {
      sendStudioRejection(
        res,
        url.pathname,
        403,
        'BM_HOST_NOT_ALLOWED',
        '请求的 Host 不被允许：只接受 127.0.0.1 或 localhost。',
      );
      return true;
    }
    const method = (req.method ?? 'GET').toUpperCase();
    const origin = req.headers.origin;
    if (origin !== undefined) {
      if (typeof origin !== 'string' || port === undefined || !originAllowed(origin, port)) {
        sendStudioRejection(
          res,
          url.pathname,
          403,
          'BM_ORIGIN_NOT_ALLOWED',
          '请求的 Origin 不被允许：只接受本机同源请求。',
        );
        return true;
      }
    } else if (method !== 'GET' && method !== 'HEAD') {
      sendStudioRejection(
        res,
        url.pathname,
        403,
        'BM_ORIGIN_REQUIRED',
        '非只读请求缺少 Origin，已拒绝。',
      );
      return true;
    }
    if (method === 'GET' && url.pathname === '/' && url.searchParams.has('token')) {
      const provided = url.searchParams.get('token') ?? '';
      if (!tokenUsed && constantTimeEqual(provided, token)) {
        tokenUsed = true;
        res.writeHead(302, {
          Location: '/',
          'Set-Cookie': issueCookie(),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
        });
        res.end();
        return true;
      }
      sendStudioRejection(
        res,
        url.pathname,
        401,
        'BM_TOKEN_INVALID',
        '一次性入口令牌无效或已被使用，请重新启动 Studio 获取新的入口地址。',
      );
      return true;
    }
    if (!hasValidSession(req)) {
      sendStudioRejection(
        res,
        url.pathname,
        401,
        'BM_UNAUTHORIZED',
        '未认证：请使用启动 Studio 时打印的一次性入口地址（含 ?token=）打开页面。',
      );
      return true;
    }
    return false;
  }

  function canUpgrade(req) {
    if (!hostAllowed(req)) return false;
    const port = requestLocalPort(req);
    const origin = req.headers.origin;
    if (typeof origin !== 'string' || port === undefined || !originAllowed(origin, port)) {
      return false;
    }
    return hasValidSession(req);
  }

  return {
    token,
    cookieName,
    entryUrl,
    handle,
    canUpgrade,
    isAuthenticated: hasValidSession,
  };
}

/**
 * Studio 统一请求管线：先过鉴权（Host/Origin/一次性 token/cookie），再分流 /api/* 或页面。
 * server.mjs 与测试共用同一管线，保证 401/Host/Origin 行为一致。
 */
export function createStudioRequestHandler(options) {
  const api = options?.api;
  const auth = options?.auth;
  const serveApp = options?.serveApp;
  if (typeof api?.handle !== 'function') {
    throw new TypeError('createStudioRequestHandler 需要 api.handle');
  }
  if (typeof auth?.handle !== 'function') {
    throw new TypeError('createStudioRequestHandler 需要 auth.handle');
  }
  if (typeof serveApp !== 'function') {
    throw new TypeError('createStudioRequestHandler 需要 serveApp');
  }
  return async function handleStudioRequest(req, res) {
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad request');
      return;
    }
    if (auth.handle(req, res, url)) return;
    if (url.pathname.startsWith('/api/')) {
      const handled = await api.handle(req, res, url);
      if (!handled) {
        sendJson(res, 404, { error: { code: 'BM_NOT_FOUND', message: '未找到 API 路由' } });
      }
      return;
    }
    await serveApp(req, res, url);
  };
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new HttpError(413, 'BM_PAYLOAD_TOO_LARGE', '请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.trim() === '') {
        resolveBody(undefined);
        return;
      }
      const contentType = String(req.headers['content-type'] ?? '');
      if (!contentType.toLowerCase().includes('application/json')) {
        reject(new HttpError(415, 'BM_UNSUPPORTED_MEDIA_TYPE', 'API 只接受 application/json'));
        return;
      }
      try {
        resolveBody(JSON.parse(text));
      } catch {
        reject(new HttpError(400, 'BM_INVALID_JSON', '请求体不是合法 JSON'));
      }
    });
    req.on('error', () => reject(new HttpError(400, 'BM_REQUEST_ERROR', '读取请求体失败')));
  });
}

function readActiveSnapshotSummary(dataDir, now = new Date()) {
  const dbPath = databaseFilePath(dataDir);
  if (!existsSync(dbPath)) return null;
  const keys = loadDeviceKeys(dataDir);
  if (keys === undefined) return null;
  const service = new SnapshotService(dbPath, hmacKeyBytes(keys), { readOnly: true });
  try {
    const active = service.getActive();
    if (active === undefined) return null;
    return {
      version: active.version,
      issuedAt: active.issuedAt,
      expiresAt: active.expiresAt,
      expired: isSnapshotExpired(active, now),
    };
  } catch {
    return null;
  } finally {
    service.close();
  }
}

function ensureSnapshotForConfig(config, dataDir, now = new Date()) {
  const resolved = resolveBoundaryConfig(config);
  const keys = loadDeviceKeys(dataDir);
  if (keys === undefined) {
    throw new HttpError(
      409,
      'BM_DEVICE_KEY_MISSING',
      `设备密钥不存在（${dataDir}）；请先运行 bmd 完成初始化`,
    );
  }
  const dbPath = databaseFilePath(dataDir);
  const compiled = compileBoundaryPolicy(config);
  const ttlMs = resolved.snapshot.ttlSeconds * 1000;
  const service = new SnapshotService(dbPath, hmacKeyBytes(keys), { ttlMs });
  try {
    const active = service.getActive();
    if (
      active !== undefined &&
      !isSnapshotExpired(active, now) &&
      canonicalJson(active.body) === canonicalJson(compiled.body)
    ) {
      return active;
    }
    return service.issue(compiled.body, { now, ttlMs });
  } finally {
    service.close();
  }
}

function appendAdminEvent(dataDir, draft) {
  const dbPath = databaseFilePath(dataDir);
  mkdirSync(dataDir, { recursive: true });
  const store = new AuditStore(dbPath);
  try {
    store.appendEvent(draft);
  } finally {
    store.close();
  }
}

function safeConfigPath(configPath) {
  return resolve(configPath);
}

function readConfig(configPath) {
  if (!existsSync(configPath)) {
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(configPath, stringifyBoundaryConfig(createDefaultBoundaryConfig()), 'utf8');
  }
  return loadBoundaryConfigFile(configPath);
}

function writeConfig(configPath, config) {
  const issues = validateBoundaryConfig(config);
  if (issues.length > 0) throw new BoundaryConfigError(issues);
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, stringifyBoundaryConfig(config), 'utf8');
}

async function syncNetSectionToDaemon(config, dataDir) {
  if (typeof config !== 'object' || config === null || config.net === undefined) {
    return { status: 'skipped', message: '配置中没有 net 段，无需同步到 bmd。' };
  }
  const runtime = readRuntime(dataDir);
  if (runtime === undefined) {
    return {
      status: 'unavailable',
      message: '网络配置已保存，但守护进程未运行，未同步到 bmd。启动 bmd 后请重新保存网络配置。',
    };
  }
  try {
    const response = await fetch(`http://127.0.0.1:${runtime.port}/v1/net/config`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${runtime.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ config: config.net, preserveCanaries: true }),
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) {
      let detail = '';
      try {
        const payload = await response.json();
        const issueText =
          Array.isArray(payload?.issues) && payload.issues.length > 0
            ? payload.issues
                .map((issue) => `${issue.path ?? 'net'} ${issue.message ?? ''}`.trim())
                .join('；')
            : '';
        detail =
          typeof payload?.error?.message === 'string' && payload.error.message !== ''
            ? payload.error.message
            : issueText;
      } catch {
        // 保留 HTTP 状态码提示即可。
      }
      return {
        status: 'failed',
        message: `网络配置已保存，但同步到 bmd 失败（HTTP ${response.status}）${
          detail === '' ? '。' : `：${detail}`
        }`,
      };
    }
    return { status: 'synced', message: '网络配置已同步到运行中的 bmd。' };
  } catch (error) {
    return {
      status: 'failed',
      message: `网络配置已保存，但无法连接 bmd：${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
}

async function syncAppSectionToDaemon(config, dataDir) {
  if (typeof config !== 'object' || config === null || config.app === undefined) {
    return { status: 'skipped', message: '配置中没有 app 段，无需同步到 bmd。' };
  }
  // features.app=false 时插件快照不含 app 规则；同时把守护进程的 monitor 关闭，
  // 避免功能开关关闭后后台仍在终止进程。重新启用时按 app 段原样同步回来。
  const appEnabled = config.features?.app === true;
  const appConfig = appEnabled ? config.app : { ...config.app, monitor: false };
  const runtime = readRuntime(dataDir);
  if (runtime === undefined) {
    return {
      status: 'unavailable',
      message:
        '软件禁用配置已保存，但守护进程未运行，未同步到 bmd。启动 bmd 后请重新保存软件禁用配置。',
    };
  }
  try {
    const response = await fetch(`http://127.0.0.1:${runtime.port}/v1/app/config`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${runtime.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ config: appConfig }),
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) {
      let detail = '';
      try {
        const payload = await response.json();
        const issueText =
          Array.isArray(payload?.issues) && payload.issues.length > 0
            ? payload.issues
                .map((issue) => `${issue.path ?? 'app'} ${issue.message ?? ''}`.trim())
                .join('；')
            : '';
        detail =
          typeof payload?.error?.message === 'string' && payload.error.message !== ''
            ? payload.error.message
            : issueText;
      } catch {
        // 保留 HTTP 状态码提示即可。
      }
      return {
        status: 'failed',
        message: `软件禁用配置已保存，但同步到 bmd 失败（HTTP ${response.status}）${
          detail === '' ? '。' : `：${detail}`
        }`,
      };
    }
    return { status: 'synced', message: '软件禁用配置已同步到运行中的 bmd。' };
  } catch (error) {
    return {
      status: 'failed',
      message: `软件禁用配置已保存，但无法连接 bmd：${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
}

async function syncVaultSectionToDaemon(config, dataDir) {
  const features = config?.features ?? {};
  const hasVault =
    config?.vault !== undefined ||
    config?.twoFactor !== undefined ||
    features.vault === true ||
    features.twoFactor === true;
  if (!hasVault) {
    return { status: 'skipped', message: '配置中没有 vault / twoFactor 段，无需同步到 bmd。' };
  }
  const runtime = readRuntime(dataDir);
  if (runtime === undefined) {
    return {
      status: 'unavailable',
      message: '加密库配置已保存，但守护进程未运行，未同步到 bmd。启动 bmd 后请重新保存配置。',
    };
  }
  try {
    const response = await fetch(`http://127.0.0.1:${runtime.port}/v1/vault/config`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${runtime.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        vault: config.vault ?? {},
        twoFactor: config.twoFactor ?? {},
        features: {
          vault: features.vault === true,
          twoFactor: features.twoFactor === true,
        },
      }),
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) {
      let detail = '';
      try {
        const payload = await response.json();
        const issueText =
          Array.isArray(payload?.issues) && payload.issues.length > 0
            ? payload.issues
                .map((issue) => `${issue.path ?? 'vault'} ${issue.message ?? ''}`.trim())
                .join('；')
            : '';
        detail =
          typeof payload?.error?.message === 'string' && payload.error.message !== ''
            ? payload.error.message
            : issueText;
      } catch {
        // 保留 HTTP 状态码提示即可。
      }
      return {
        status: 'failed',
        message: `加密库配置已保存，但同步到 bmd 失败（HTTP ${response.status}）${
          detail === '' ? '。' : `：${detail}`
        }`,
      };
    }
    return { status: 'synced', message: '加密库与 2FA 配置已同步到运行中的 bmd。' };
  } catch (error) {
    return {
      status: 'failed',
      message: `加密库配置已保存，但无法连接 bmd：${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
}

async function syncScanSectionToDaemon(config, dataDir) {
  const features = config?.features ?? {};
  const hasScan = config?.scan !== undefined || features.scan === true;
  if (!hasScan) {
    return { status: 'skipped', message: '配置中没有 scan 段，无需同步到 bmd。' };
  }
  const runtime = readRuntime(dataDir);
  if (runtime === undefined) {
    return {
      status: 'unavailable',
      message: '扫描配置已保存，但守护进程未运行，未同步到 bmd。启动 bmd 后请重新保存扫描配置。',
    };
  }
  try {
    const response = await fetch(`http://127.0.0.1:${runtime.port}/v1/scan/config`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${runtime.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        config: config.scan ?? {},
        features: { scan: features.scan === true },
      }),
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) {
      let detail = '';
      try {
        const payload = await response.json();
        const issueText =
          Array.isArray(payload?.issues) && payload.issues.length > 0
            ? payload.issues
                .map((issue) => `${issue.path ?? 'scan'} ${issue.message ?? ''}`.trim())
                .join('；')
            : '';
        detail =
          typeof payload?.error?.message === 'string' && payload.error.message !== ''
            ? payload.error.message
            : issueText;
      } catch {
        // 保留 HTTP 状态码提示即可。
      }
      return {
        status: 'failed',
        message: `扫描配置已保存，但同步到 bmd 失败（HTTP ${response.status}）${
          detail === '' ? '。' : `：${detail}`
        }`,
      };
    }
    return { status: 'synced', message: '扫描配置已同步到运行中的 bmd。' };
  } catch (error) {
    return {
      status: 'failed',
      message: `扫描配置已保存，但无法连接 bmd：${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
}

async function proxyDaemonJson(res, dataDir, method, path, body, timeoutMs = 8000) {
  const runtime = readRuntime(dataDir);
  if (runtime === undefined) {
    sendJson(res, 503, {
      error: { code: 'BM_DAEMON_UNAVAILABLE', message: '守护进程未运行' },
    });
    return;
  }
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${runtime.port}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${runtime.token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    sendJson(res, 502, {
      error: {
        code: 'BM_DAEMON_UNREACHABLE',
        message: `无法连接 bmd：${error instanceof Error ? error.message : String(error)}`,
      },
    });
    return;
  }
  let payload;
  try {
    const text = await response.text();
    payload = text === '' ? undefined : JSON.parse(text);
  } catch {
    payload = undefined;
  }
  if (payload === undefined) {
    if (response.ok) sendJson(res, response.status, {});
    else
      sendJson(res, response.status, {
        error: { code: 'BM_DAEMON_ERROR', message: `bmd 返回 HTTP ${response.status}` },
      });
    return;
  }
  sendJson(res, response.status, payload);
}

async function requestDaemonJson(dataDir, method, path, options = {}) {
  const runtime = readRuntime(dataDir);
  if (runtime === undefined) {
    return { available: false, reason: '守护进程未运行' };
  }
  try {
    const response = await fetch(`http://127.0.0.1:${runtime.port}${path}`, {
      method,
      headers: { Authorization: `Bearer ${runtime.token}` },
      signal: AbortSignal.timeout(options.timeoutMs ?? 3000),
    });
    let payload;
    try {
      payload = await response.json();
    } catch {
      payload = undefined;
    }
    if (!response.ok) {
      const detail =
        typeof payload?.error?.message === 'string' ? `：${payload.error.message}` : '';
      return { available: false, reason: `bmd 返回 HTTP ${response.status}${detail}` };
    }
    return { available: true, body: payload };
  } catch (error) {
    return {
      available: false,
      reason: `无法连接 bmd：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

async function probeDaemon(dataDir) {
  const runtime = readRuntime(dataDir);
  if (runtime === undefined) {
    return { running: false, dataDir };
  }
  try {
    const response = await fetch(`http://127.0.0.1:${runtime.port}/v1/health`, {
      headers: { Authorization: `Bearer ${runtime.token}` },
      signal: AbortSignal.timeout(1200),
    });
    if (!response.ok) return { running: false, dataDir, port: runtime.port };
    const body = await response.json();
    return {
      running: true,
      dataDir,
      port: runtime.port,
      protocolVersion: body.protocolVersion,
      pid: body.pid,
      startedAt: body.startedAt,
    };
  } catch {
    return { running: false, dataDir, port: runtime.port };
  }
}

function listRoots() {
  if (process.platform !== 'win32') return [{ path: '/', label: '根目录' }];
  const roots = [];
  for (let code = 65; code <= 90; code += 1) {
    const letter = String.fromCharCode(code);
    const path = `${letter}:\\`;
    if (existsSync(path)) roots.push({ path, label: `本地磁盘 ${letter}:` });
  }
  const home = homedir();
  if (home !== '' && existsSync(home)) roots.push({ path: home, label: '用户目录' });
  return roots;
}

function listDirectories(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.trim() === '') {
    throw new HttpError(400, 'BM_INVALID_PATH', 'path 不能为空');
  }
  const target = resolve(rawPath);
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    throw new HttpError(400, 'BM_INVALID_PATH', `不是可读目录：${target}`);
  }
  let names;
  try {
    names = readdirSync(target, { withFileTypes: true });
  } catch (error) {
    throw new HttpError(
      403,
      'BM_PATH_UNREADABLE',
      `无法读取目录 ${target}：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const entries = [];
  for (const entry of names) {
    let isDirectory = entry.isDirectory();
    if (!isDirectory && entry.isSymbolicLink()) {
      try {
        isDirectory = statSync(join(target, entry.name)).isDirectory();
      } catch {
        isDirectory = false;
      }
    }
    if (!isDirectory) continue;
    entries.push({ name: entry.name, path: join(target, entry.name) });
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const parent = dirname(target);
  return {
    path: target,
    parent: parent === target ? null : parent,
    entries,
  };
}

function normalizeWindowsLookupPath(value) {
  const slashes = value.replace(/\//g, '\\');
  if (slashes.startsWith('\\\\')) {
    const parts = slashes
      .slice(2)
      .split('\\')
      .filter((part) => part !== '');
    return `\\\\${parts.join('\\')}`;
  }
  const drive = slashes.slice(0, 2);
  const parts = slashes
    .slice(2)
    .split('\\')
    .filter((part) => part !== '');
  return parts.length === 0 ? `${drive}\\` : `${drive}\\${parts.join('\\')}`;
}

function normalizePosixLookupPath(value) {
  const parts = value.split('/').filter((part) => part !== '');
  return parts.length === 0 ? '/' : `/${parts.join('/')}`;
}

/**
 * 解析路径直达输入：容忍首尾空格/引号、混用分隔符与尾随分隔符；
 * 只返回语法上绝对的路径，不访问文件系统，可读性由 listDirectories 判定。
 */
export function parseDirectoryLookup(raw) {
  let value = typeof raw === 'string' ? raw.trim() : '';
  while (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' || first === "'") && last === first) {
      value = value.slice(1, -1).trim();
    } else {
      break;
    }
  }
  if (value === '') {
    return { ok: false, message: '请输入要定位的目录路径。' };
  }
  if (value.includes('\0')) {
    return { ok: false, message: '路径包含非法字符，请重新输入。' };
  }
  if (/^[A-Za-z]:[\\/]/.test(value) || /^\\\\/.test(value) || /^\/\/[^/]/.test(value)) {
    return { ok: true, kind: 'windows', path: normalizeWindowsLookupPath(value) };
  }
  if (value.startsWith('/')) {
    return { ok: true, kind: 'posix', path: normalizePosixLookupPath(value) };
  }
  return {
    ok: false,
    message: '只支持绝对目录路径，例如 C:\\Users\\name 或 /path。',
  };
}

export function directoryAncestors(target) {
  if (typeof target !== 'string' || target === '') return [];
  if (/^\\\\/.test(target)) {
    const parts = target
      .slice(2)
      .split('\\')
      .filter((part) => part !== '');
    if (parts.length >= 2) {
      const root = `\\\\${parts[0]}\\${parts[1]}`;
      const out = [root];
      let current = root;
      for (const part of parts.slice(2)) {
        current = `${current}\\${part}`;
        out.push(current);
      }
      return out;
    }
  }
  const drive = /^([A-Za-z]:)[\\/]/.exec(target);
  if (drive !== null) {
    const root = `${drive[1]}\\`;
    const parts = target
      .slice(3)
      .split(/[\\/]/)
      .filter((part) => part !== '');
    const out = [root];
    let current = root;
    for (const part of parts) {
      current = current.endsWith('\\') ? `${current}${part}` : `${current}\\${part}`;
      out.push(current);
    }
    return out;
  }
  if (target.startsWith('/')) {
    const parts = target.split('/').filter((part) => part !== '');
    const out = ['/'];
    let current = '/';
    for (const part of parts) {
      current = current === '/' ? `/${part}` : `${current}/${part}`;
      out.push(current);
    }
    return out;
  }
  return [target];
}

function sameRulePath(a, b) {
  try {
    return normalizeGuardPath(a) === normalizeGuardPath(b);
  } catch {
    return a.toLowerCase() === b.toLowerCase();
  }
}

function upsertRule(config, body) {
  if (typeof body !== 'object' || body === null) {
    throw new HttpError(400, 'BM_INVALID_REQUEST', '请求体必须是对象');
  }
  const path = body.path;
  if (typeof path !== 'string' || path.trim() === '') {
    throw new HttpError(400, 'BM_INVALID_RULE', 'path 必填');
  }
  const level = body.level;
  if (!Number.isInteger(level) || level < 0 || level > 7) {
    throw new HttpError(400, 'BM_INVALID_LEVEL', 'level 必须是 0-7 的整数');
  }
  const rules = [...config.guard.rules];
  const index = rules.findIndex((rule) => sameRulePath(rule.path, path));
  const existing = index === -1 ? undefined : rules[index];
  if (existing === undefined) {
    // 子路径树节点已有例外时，更新例外本身而不是再叠一条顶层规则。
    for (let ruleIndex = 0; ruleIndex < rules.length; ruleIndex += 1) {
      const rule = rules[ruleIndex];
      const exceptions = rule.exceptions ?? [];
      const exceptionIndex = exceptions.findIndex((item) => sameRulePath(item.path, path));
      if (exceptionIndex === -1) continue;
      const nextExceptions = exceptions.map((item, current) =>
        current === exceptionIndex
          ? {
              ...item,
              level,
              ...(body.note === undefined ? {} : { note: String(body.note) }),
              ...(body.responseOverrides === undefined
                ? {}
                : { responseOverrides: body.responseOverrides }),
            }
          : item,
      );
      rules[ruleIndex] = {
        ...rule,
        exceptions: nextExceptions,
      };
      const candidate = { ...config, guard: { ...config.guard, rules } };
      writeConfigCandidate(candidate);
      return candidate;
    }
  }
  const next = {
    ...(existing ?? {}),
    id: existing?.id ?? `guard-${rules.length + 1}-${Date.now().toString(36)}`,
    path,
    level,
    inherit: body.inherit !== false,
    ...(body.note === undefined ? {} : { note: String(body.note) }),
    ...(body.responseOverrides === undefined ? {} : { responseOverrides: body.responseOverrides }),
    ...(body.exceptions === undefined ? {} : { exceptions: body.exceptions }),
  };
  if (existing !== undefined) rules[index] = next;
  else rules.push(next);
  const candidate = { ...config, guard: { ...config.guard, rules } };
  writeConfigCandidate(candidate);
  return candidate;
}

function writeConfigCandidate(config) {
  const issues = validateBoundaryConfig(config);
  if (issues.length > 0) throw new BoundaryConfigError(issues);
}

function deleteRule(config, body) {
  const path = typeof body?.path === 'string' ? body.path : undefined;
  const id = typeof body?.id === 'string' ? body.id : undefined;
  const rules = config.guard.rules
    .filter((rule) => {
      if (path !== undefined) return !sameRulePath(rule.path, path);
      if (id !== undefined) return rule.id !== id;
      return true;
    })
    .map((rule) => {
      if (path === undefined || rule.exceptions === undefined) return rule;
      const exceptions = rule.exceptions.filter((item) => !sameRulePath(item.path, path));
      return exceptions.length === rule.exceptions.length ? rule : { ...rule, exceptions };
    });
  const candidate = { ...config, guard: { ...config.guard, rules } };
  writeConfigCandidate(candidate);
  return candidate;
}

function deleteAllowlist(config, body, dataDir) {
  const exePath = typeof body?.exePath === 'string' ? body.exePath : '';
  if (exePath === '') throw new HttpError(400, 'BM_INVALID_REQUEST', 'exePath 必填');
  const execAllowlist = config.guard.execAllowlist.filter(
    (entry) => !sameRulePath(entry.exePath, exePath),
  );
  const candidate = { ...config, guard: { ...config.guard, execAllowlist } };
  writeConfigCandidate(candidate);
  const adminEvent = {
    id: `admin-exec-allowlist-remove-${randomUUID()}`,
    ts: new Date().toISOString(),
    kind: 'admin',
    decision: {
      kind: 'pass',
      ruleId: 'exec-allowlist',
      reason: `ExecAllowlist remove: ${exePath}`,
    },
  };
  appendAdminEvent(dataDir, adminEvent);
  return { config: candidate, adminEvent };
}

function listArtifacts(artifactsDir) {
  if (!existsSync(artifactsDir)) return [];
  const out = [];
  for (const entry of readdirSync(artifactsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('boundary-manager-dsh-')) continue;
    const artifactDir = join(artifactsDir, entry.name);
    const manifestPath = join(artifactDir, 'MANIFEST.json');
    if (!existsSync(manifestPath)) continue;
    try {
      const manifestText = readFileSync(manifestPath, 'utf8');
      const manifest = JSON.parse(manifestText);
      const zipPath = join(artifactsDir, `${entry.name}.zip`);
      const zipSha256 = existsSync(zipPath) ? sha256Tagged(readFileSync(zipPath)) : undefined;
      out.push({
        artifactName: entry.name,
        packageName: manifest.packageName,
        packageVersion: manifest.packageVersion,
        artifactDir,
        zipPath: existsSync(zipPath) ? zipPath : null,
        zipSha256: zipSha256 ?? null,
        manifestSha256: sha256Tagged(Buffer.from(manifestText, 'utf8')),
        generatedAt: manifest.generatedAt,
        snapshotVersion: manifest.snapshot?.version,
        snapshotExpiresAt: manifest.snapshot?.expiresAt,
        fileCount: manifest.files?.length ?? 0,
        engines: manifest.engines,
        installPlan: createDshInstallPlan('web'),
      });
    } catch {
      // skip malformed directory
    }
  }
  return out.sort((a, b) => String(b.generatedAt).localeCompare(String(a.generatedAt)));
}

function listAuditEvents(dataDir, limit) {
  const dbPath = databaseFilePath(dataDir);
  if (!existsSync(dbPath)) return [];
  const store = new AuditStore(dbPath, { readOnly: true });
  try {
    return store.tailEvents(limit);
  } catch {
    return [];
  } finally {
    store.close();
  }
}

function safeDirName(value) {
  return value.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80) || 'bundle';
}

export function createStudioApi(options) {
  const configPath = safeConfigPath(options.configPath);
  const dataDir = resolveDataDir(options.dataDir);
  const artifactsDir = resolve(options.artifactsDir ?? join(dataDir, 'studio', 'artifacts'));
  const adapter = new DshAdapter();
  const log = options.log ?? (() => {});

  async function handle(req, res, url) {
    if (!url.pathname.startsWith('/api/')) return false;
    const method = (req.method ?? 'GET').toUpperCase();
    try {
      if (method === 'GET' && url.pathname === '/api/environment') {
        let dsh;
        try {
          dsh = await adapter.detect();
        } catch (error) {
          dsh = { adapter: 'dsh', installed: false, capabilities: [], error: String(error) };
        }
        sendJson(res, 200, {
          platform: process.platform,
          arch: arch(),
          node: process.version,
          osRelease: release(),
          cwd: process.cwd(),
          dsh,
          daemon: await probeDaemon(dataDir),
          snapshot: readActiveSnapshotSummary(dataDir),
          dataDir,
          artifactsDir,
          configPath,
          configExists: existsSync(configPath),
          deviceKeyExists: existsSync(join(dataDir, 'device-key.json')),
        });
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/config') {
        sendJson(res, 200, { config: readConfig(configPath), path: configPath });
        return true;
      }

      if (method === 'PUT' && url.pathname === '/api/config') {
        const body = await readJsonBody(req);
        if (typeof body !== 'object' || body === null || typeof body.config !== 'object') {
          throw new HttpError(400, 'BM_INVALID_REQUEST', '请求体需要 { config }');
        }
        writeConfig(configPath, body.config);
        const netSync = await syncNetSectionToDaemon(body.config, dataDir);
        const appSync = await syncAppSectionToDaemon(body.config, dataDir);
        const vaultSync = await syncVaultSectionToDaemon(body.config, dataDir);
        const scanSync = await syncScanSectionToDaemon(body.config, dataDir);
        sendJson(res, 200, {
          config: body.config,
          path: configPath,
          netSync,
          appSync,
          vaultSync,
          scanSync,
        });
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/app/status') {
        const result = await requestDaemonJson(dataDir, 'GET', '/v1/app/status');
        if (!result.available) {
          sendJson(res, 200, { available: false, reason: result.reason });
          return true;
        }
        sendJson(res, 200, { available: true, status: result.body });
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/app/events') {
        const raw = Number(url.searchParams.get('limit') ?? '20');
        const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 20;
        const result = await requestDaemonJson(dataDir, 'GET', `/v1/app/events?limit=${limit}`);
        if (!result.available) {
          sendJson(res, 200, { available: false, events: [], total: 0, reason: result.reason });
          return true;
        }
        sendJson(res, 200, {
          available: true,
          events: Array.isArray(result.body?.events) ? result.body.events : [],
          total: typeof result.body?.total === 'number' ? result.body.total : 0,
        });
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/app/inventory') {
        const result = await requestDaemonJson(dataDir, 'GET', '/v1/app/inventory', {
          timeoutMs: 30_000,
        });
        if (!result.available) {
          sendJson(res, 200, {
            available: false,
            apps: [],
            sources: [],
            durationMs: 0,
            platform: process.platform,
            reason: result.reason,
          });
          return true;
        }
        sendJson(res, 200, {
          available: true,
          apps: Array.isArray(result.body?.apps) ? result.body.apps : [],
          sources: Array.isArray(result.body?.sources) ? result.body.sources : [],
          durationMs: typeof result.body?.durationMs === 'number' ? result.body.durationMs : 0,
          platform:
            typeof result.body?.platform === 'string' ? result.body.platform : process.platform,
        });
        return true;
      }

      if (method === 'POST' && url.pathname === '/api/guard/rules') {
        const body = await readJsonBody(req);
        const current = readConfig(configPath);
        const next = upsertRule(current, body);
        writeConfig(configPath, next);
        sendJson(res, 200, { config: next });
        return true;
      }

      if (method === 'POST' && url.pathname === '/api/guard/rules/delete') {
        const body = await readJsonBody(req);
        const current = readConfig(configPath);
        const next = deleteRule(current, body);
        writeConfig(configPath, next);
        sendJson(res, 200, { config: next });
        return true;
      }

      if (method === 'POST' && url.pathname === '/api/guard/allowlist') {
        const body = await readJsonBody(req);
        if (typeof body !== 'object' || body === null || typeof body.exePath !== 'string') {
          throw new HttpError(400, 'BM_INVALID_REQUEST', 'exePath 必填');
        }
        const current = readConfig(configPath);
        let result;
        try {
          result = appendExecAllowlistEntry(
            current.guard,
            {
              exePath: body.exePath,
              ...(body.guardRuleId === undefined ? {} : { guardRuleId: String(body.guardRuleId) }),
              ...(body.note === undefined ? {} : { note: String(body.note) }),
            },
            {
              confirmShell: body.confirmShell === true,
              authorizedBy: 'studio-user',
              eventId: `admin-exec-allowlist-${randomUUID()}`,
            },
          );
        } catch (error) {
          if (error instanceof GuardConfigError && error.code === 'BM_SHELL_CONFIRM_REQUIRED') {
            throw new HttpError(
              409,
              error.code,
              '登记 shell/脚本运行时等价于放开任意执行；需要二次确认',
            );
          }
          throw error;
        }
        const next = { ...current, guard: result.config };
        writeConfigCandidate(next);
        appendAdminEvent(dataDir, result.adminEvent);
        writeConfig(configPath, next);
        sendJson(res, 200, {
          config: next,
          entry: result.entry,
          adminEvent: result.adminEvent,
        });
        return true;
      }

      if (method === 'POST' && url.pathname === '/api/guard/allowlist/delete') {
        const body = await readJsonBody(req);
        const current = readConfig(configPath);
        const result = deleteAllowlist(current, body, dataDir);
        writeConfig(configPath, result.config);
        sendJson(res, 200, result);
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/fs/roots') {
        sendJson(res, 200, { roots: listRoots() });
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/fs/resolve') {
        const parsed = parseDirectoryLookup(url.searchParams.get('path') ?? '');
        if (!parsed.ok) {
          throw new HttpError(400, 'BM_INVALID_PATH', parsed.message);
        }
        if (parsed.kind === 'windows' && process.platform !== 'win32') {
          throw new HttpError(400, 'BM_INVALID_PATH', '当前主机不支持 Windows 目录路径。');
        }
        const listing = listDirectories(resolve(parsed.path));
        sendJson(res, 200, { ...listing, ancestors: directoryAncestors(listing.path) });
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/fs/list') {
        sendJson(res, 200, listDirectories(url.searchParams.get('path') ?? ''));
        return true;
      }

      if (method === 'POST' && url.pathname === '/api/build') {
        const config = readConfig(configPath);
        const snapshot = ensureSnapshotForConfig(config, dataDir);
        const result = await generateDshArtifact({ config, snapshot, outDir: artifactsDir });
        sendJson(res, 200, {
          result,
          installPlan: createDshInstallPlan('web'),
          artifacts: listArtifacts(artifactsDir),
        });
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/artifacts') {
        sendJson(res, 200, { artifacts: listArtifacts(artifactsDir), artifactsDir });
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/audit/events') {
        const raw = Number(url.searchParams.get('limit') ?? '50');
        const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 50;
        sendJson(res, 200, { events: listAuditEvents(dataDir, limit), dataDir });
        return true;
      }

      if (method === 'POST' && url.pathname === '/api/evidence/export') {
        const body = await readJsonBody(req);
        if (typeof body !== 'object' || body === null) {
          throw new HttpError(400, 'BM_INVALID_REQUEST', '请求体必须是对象');
        }
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
        if (sessionId === '') throw new HttpError(400, 'BM_INVALID_REQUEST', 'sessionId 标签必填');
        const from = new Date(body.from);
        const to = new Date(body.to);
        if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime())) {
          throw new HttpError(400, 'BM_INVALID_RANGE', 'from/to 必须是合法时间');
        }
        if (from.getTime() > to.getTime()) {
          throw new HttpError(400, 'BM_INVALID_RANGE', 'from 不能晚于 to');
        }
        const config = readConfig(configPath);
        const outDir =
          typeof body.outDir === 'string' && body.outDir.trim() !== ''
            ? resolve(body.outDir)
            : join(
                dataDir,
                'studio',
                'evidence',
                `evidence-${new Date().toISOString().replace(/[:.]/g, '-')}`,
              );
        const result = exportEvidenceFromStore({
          dataDir,
          sessionId,
          from,
          to,
          outDir,
          protectionMode: body.protectionMode === 'hard' ? 'hard' : 'soft',
          platform: process.platform,
          adapterVersion: DSH_ADAPTER_VERSION,
          execAllowlist: execAllowlistForDeclaration(config.guard),
          now: new Date(),
        });
        const verification = verifyEvidenceBundle(outDir);
        sendJson(res, 200, { result, verification, outDir });
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/vault/status') {
        await proxyDaemonJson(res, dataDir, 'GET', '/v1/vault/status');
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/vault/entries') {
        await proxyDaemonJson(res, dataDir, 'GET', '/v1/vault/entries');
        return true;
      }

      if (method === 'POST' && url.pathname === '/api/vault/entries') {
        const body = await readJsonBody(req);
        await proxyDaemonJson(res, dataDir, 'POST', '/v1/vault/entries', body ?? {});
        return true;
      }

      if (
        method === 'POST' &&
        (url.pathname === '/api/vault/entries/delete' ||
          url.pathname === '/api/vault/entries/purge' ||
          url.pathname === '/api/vault/entries/rotate')
      ) {
        const body = await readJsonBody(req);
        const suffix = url.pathname.slice('/api/vault/entries/'.length);
        await proxyDaemonJson(res, dataDir, 'POST', `/v1/vault/entries/${suffix}`, body ?? {});
        return true;
      }

      if (method === 'GET' && /^\/api\/vault\/entries\/[^/]+\/versions$/.test(url.pathname)) {
        const name = url.pathname.split('/')[4] ?? '';
        await proxyDaemonJson(
          res,
          dataDir,
          'GET',
          `/v1/vault/entries/${encodeURIComponent(decodeURIComponent(name))}/versions`,
        );
        return true;
      }

      if (method === 'POST' && url.pathname === '/api/vault/use') {
        const body = await readJsonBody(req);
        await proxyDaemonJson(res, dataDir, 'POST', '/v1/vault/use', body ?? {}, 130_000);
        return true;
      }

      if (method === 'POST' && url.pathname === '/api/vault/read') {
        const body = await readJsonBody(req);
        await proxyDaemonJson(res, dataDir, 'POST', '/v1/vault/read', body ?? {});
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/2fa/status') {
        await proxyDaemonJson(res, dataDir, 'GET', '/v1/2fa/status');
        return true;
      }

      if (method === 'POST' && url.pathname === '/api/2fa/totp/enroll') {
        const body = await readJsonBody(req);
        await proxyDaemonJson(res, dataDir, 'POST', '/v1/2fa/totp/enroll', body ?? {});
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/2fa/challenges') {
        await proxyDaemonJson(res, dataDir, 'GET', '/v1/2fa/challenges');
        return true;
      }

      if (method === 'POST' && url.pathname === '/api/2fa/challenges') {
        const body = await readJsonBody(req);
        await proxyDaemonJson(res, dataDir, 'POST', '/v1/2fa/challenges', body ?? {});
        return true;
      }

      if (
        method === 'POST' &&
        /^\/api\/2fa\/challenges\/[^/]+\/(?:approve|deny)$/.test(url.pathname)
      ) {
        const parts = url.pathname.split('/');
        const id = decodeURIComponent(parts[4] ?? '');
        const action = parts[5] ?? '';
        const body = await readJsonBody(req);
        await proxyDaemonJson(
          res,
          dataDir,
          'POST',
          `/v1/2fa/challenges/${encodeURIComponent(id)}/${action}`,
          body ?? {},
        );
        return true;
      }

      if (method === 'POST' && url.pathname === '/api/2fa/leases/verify') {
        const body = await readJsonBody(req);
        await proxyDaemonJson(res, dataDir, 'POST', '/v1/2fa/leases/verify', body ?? {});
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/scan/status') {
        const result = await requestDaemonJson(dataDir, 'GET', '/v1/scan/status');
        if (!result.available) {
          sendJson(res, 200, { available: false, reason: result.reason });
          return true;
        }
        sendJson(res, 200, { available: true, status: result.body });
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/scan/runs') {
        await proxyDaemonJson(res, dataDir, 'GET', '/v1/scan/runs');
        return true;
      }

      if (method === 'POST' && url.pathname === '/api/scan/runs') {
        const body = await readJsonBody(req);
        if (
          typeof body !== 'object' ||
          body === null ||
          typeof body.path !== 'string' ||
          body.path.trim() === ''
        ) {
          throw new HttpError(400, 'BM_INVALID_REQUEST', 'path 必填且必须是非空字符串');
        }
        const config = readConfig(configPath);
        const payload = {
          path: body.path,
          config: config.scan ?? {},
          ...(body.showSecrets === true
            ? { showSecrets: true, confirmShowSecrets: body.confirmShowSecrets === true }
            : {}),
          ...(body.history === undefined ? {} : { history: body.history === true }),
          ...(body.minLevel === undefined ? {} : { minLevel: body.minLevel }),
        };
        await proxyDaemonJson(res, dataDir, 'POST', '/v1/scan/runs', payload);
        return true;
      }

      if (method === 'GET' && /^\/api\/scan\/runs\/[^/]+$/.test(url.pathname)) {
        const parts = url.pathname.split('/');
        const id = decodeURIComponent(parts[4] ?? '');
        await proxyDaemonJson(res, dataDir, 'GET', `/v1/scan/runs/${encodeURIComponent(id)}`);
        return true;
      }

      if (method === 'POST' && /^\/api\/scan\/runs\/[^/]+\/cancel$/.test(url.pathname)) {
        const parts = url.pathname.split('/');
        const id = decodeURIComponent(parts[4] ?? '');
        await proxyDaemonJson(
          res,
          dataDir,
          'POST',
          `/v1/scan/runs/${encodeURIComponent(id)}/cancel`,
          {},
        );
        return true;
      }

      if (method === 'POST' && /^\/api\/scan\/runs\/[^/]+\/report$/.test(url.pathname)) {
        const parts = url.pathname.split('/');
        const id = decodeURIComponent(parts[4] ?? '');
        const body = await readJsonBody(req);
        const format =
          typeof body === 'object' && body !== null && typeof body.format === 'string'
            ? body.format
            : 'json';
        await proxyDaemonJson(
          res,
          dataDir,
          'POST',
          `/v1/scan/runs/${encodeURIComponent(id)}/report`,
          { format },
        );
        return true;
      }

      throw new HttpError(404, 'BM_NOT_FOUND', `未找到 API 路由：${method} ${url.pathname}`);
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(res, error.status, {
          error: { code: error.code, message: error.message },
          ...(error.extra ?? {}),
        });
        return true;
      }
      if (error instanceof BoundaryConfigError) {
        sendJson(res, 400, {
          error: { code: error.code, message: error.message },
          issues: error.issues,
        });
        return true;
      }
      if (error instanceof GuardConfigError) {
        sendJson(res, 400, {
          error: { code: error.code, message: error.message },
          issues: error.issues ?? [],
        });
        return true;
      }
      log(`API error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      sendJson(res, 500, {
        error: {
          code: 'BM_STUDIO_INTERNAL',
          message: error instanceof Error ? error.message : String(error),
        },
      });
      return true;
    }
  }

  return {
    handle,
    configPath,
    dataDir,
    artifactsDir,
  };
}

export function safeJoin(root, requestPath) {
  const rootResolved = resolve(root);
  const relativePath = requestPath.replace(/^\/+/, '');
  const target = resolve(rootResolved, relativePath);
  if (target !== rootResolved && !target.startsWith(`${rootResolved}${sep}`)) return undefined;
  return target;
}

export function staticFileFor(distDir, pathname) {
  if (pathname === '/') return join(distDir, 'index.html');
  if (pathname.includes('\0')) return undefined;
  const target = safeJoin(distDir, pathname);
  if (target === undefined) return undefined;
  return existsSync(target) && statSync(target).isFile() ? target : join(distDir, 'index.html');
}

export function contentTypeFor(filePath) {
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();
  switch (ext) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.js':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.ico':
      return 'image/x-icon';
    default:
      return 'application/octet-stream';
  }
}
