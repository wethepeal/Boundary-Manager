import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type Server,
} from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadBoundaryConfigFile, type BoundaryConfig } from '@boundary-manager/adapter-dsh';
import { writeRuntime } from '@boundary-manager/daemon';
import { createStudioApi, createStudioAuth, createStudioRequestHandler } from '../server/api.mjs';

const roots: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface StudioHandle {
  readonly baseUrl: string;
  readonly dataDir: string;
  readonly configPath: string;
  readonly token: string;
}

async function startStudio(): Promise<StudioHandle> {
  const root = mkdtempSync(join(tmpdir(), 'bm-studio-scan-'));
  roots.push(root);
  const configPath = join(root, 'config.yaml');
  const dataDir = join(root, 'data');
  const api = createStudioApi({
    configPath,
    dataDir,
    artifactsDir: join(root, 'artifacts'),
    log: () => {},
  });
  const token = 'test-scan-entry-token';
  const auth = createStudioAuth({ token });
  const handler = createStudioRequestHandler({
    api,
    auth,
    serveApp: async (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('studio-app');
    },
  });
  const server = createServer((req, res) => {
    void handler(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('internal error');
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return { baseUrl: `http://127.0.0.1:${port}`, dataDir, configPath, token };
}

interface HttpResult {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

async function httpCall(
  url: string,
  options: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly body?: unknown;
  } = {},
): Promise<HttpResult> {
  const target = new URL(url);
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  let body: string | undefined;
  if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers['Content-Type'] = headers['Content-Type'] ?? 'application/json';
    headers['Content-Length'] = String(Buffer.byteLength(body));
  }
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: options.method ?? 'GET',
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function login(studio: StudioHandle): Promise<string> {
  const response = await httpCall(`${studio.baseUrl}/?token=${encodeURIComponent(studio.token)}`);
  const raw = response.headers['set-cookie'];
  const setCookie = Array.isArray(raw) ? (raw[0] ?? '') : (raw ?? '');
  return setCookie.split(';')[0] ?? '';
}

interface FakeDaemon {
  readonly port: number;
  readonly token: string;
  readonly requests: readonly {
    readonly method?: string;
    readonly url?: string;
    readonly authorization?: string;
    readonly body: unknown;
  }[];
}

async function startFakeScanDaemon(): Promise<FakeDaemon> {
  const requests: Array<{
    method?: string;
    url?: string;
    authorization?: string;
    body: unknown;
  }> = [];
  const token = 'fake-scan-daemon-token';
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      let body: unknown;
      try {
        body = text === '' ? undefined : JSON.parse(text);
      } catch {
        body = text;
      }
      requests.push({
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization,
        body,
      });
      const url = req.url ?? '';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (url === '/v1/scan/status') {
        res.end(
          JSON.stringify({
            ok: true,
            module: 'scan',
            rulesVersion: 'v1',
            ruleCount: 25,
            rules: [
              {
                id: 'github-token',
                name: 'GitHub Token',
                category: 'credential',
                level: 'L4',
                kind: 'pattern',
              },
            ],
            config: {},
            features: { scan: true },
            configPath: null,
            activeRuns: 0,
            totalRuns: 0,
          }),
        );
        return;
      }
      if (url === '/v1/scan/runs' && req.method === 'POST') {
        res.end(
          JSON.stringify({
            run: {
              id: 'scan-run-1',
              root: '/tmp/project',
              status: 'running',
              createdAt: new Date().toISOString(),
              startedAt: new Date().toISOString(),
              showSecrets: false,
              historyRequested: false,
              progress: {
                phase: 'collect',
                filesScanned: 0,
                filesTotal: 0,
                linesScanned: 0,
                bytesScanned: 0,
                gitObjectsScanned: 0,
              },
            },
          }),
        );
        return;
      }
      if (url === '/v1/scan/runs/scan-run-1') {
        res.end(
          JSON.stringify({
            run: {
              id: 'scan-run-1',
              root: '/tmp/project',
              status: 'completed',
              createdAt: new Date().toISOString(),
              startedAt: new Date().toISOString(),
              showSecrets: false,
              historyRequested: false,
              progress: {
                phase: 'done',
                filesScanned: 1,
                filesTotal: 1,
                linesScanned: 1,
                bytesScanned: 10,
                gitObjectsScanned: 0,
              },
            },
          }),
        );
        return;
      }
      if (url === '/v1/scan/runs/scan-run-1/cancel') {
        res.end(JSON.stringify({ run: { id: 'scan-run-1', status: 'cancelled' } }));
        return;
      }
      if (url === '/v1/scan/runs/scan-run-1/report') {
        res.end(JSON.stringify({ format: 'md', content: '# report' }));
        return;
      }
      if (url === '/v1/scan/runs') {
        res.end(JSON.stringify({ runs: [{ id: 'scan-run-1', status: 'completed' }] }));
        return;
      }
      res.end(JSON.stringify({}));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return { port, token, requests };
}

function scanBoundaryConfig(): BoundaryConfig {
  return {
    version: 1,
    profile: 'm6-scan',
    target: 'dsh',
    guard: {
      defaults: { unmatched: 'allow', degradedMode: 'allow' },
      rules: [],
      execAllowlist: [],
    },
    scan: {
      mode: 'blacklist',
      exclude: [{ path: 'vendor/', reason: '外部代码' }],
      minLevel: 'L1',
    },
    features: { guard: true, net: false, app: false, vault: false, twoFactor: false, scan: true },
  };
}

describe('M6 Studio 扫描 API 与配置同步', () => {
  it('保存含 scan 的配置后 best-effort 同步到 bmd 的 /v1/scan/config', async () => {
    const studio = await startStudio();
    const fake = await startFakeScanDaemon();
    writeRuntime(studio.dataDir, {
      pid: process.pid,
      port: fake.port,
      token: fake.token,
      startedAt: new Date().toISOString(),
      protocolVersion: 1,
    });
    const cookie = await login(studio);
    const desired = scanBoundaryConfig();
    const response = await httpCall(`${studio.baseUrl}/api/config`, {
      method: 'PUT',
      headers: { Cookie: cookie, Origin: studio.baseUrl },
      body: { config: desired },
    });
    expect(response.status).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.config.features.scan).toBe(true);
    expect(body.scanSync).toMatchObject({ status: 'synced' });
    const request = fake.requests.find((item) => item.url === '/v1/scan/config');
    expect(request).toMatchObject({
      method: 'PUT',
      authorization: `Bearer ${fake.token}`,
    });
    expect(request?.body).toEqual({
      config: desired.scan,
      features: { scan: true },
    });
    const saved = loadBoundaryConfigFile(studio.configPath);
    expect(saved.features?.scan).toBe(true);
    expect(saved.scan).toEqual(desired.scan);
  });

  it('非法 scan 配置（排除项缺 reason）保存返回 400 且不写配置文件', async () => {
    const studio = await startStudio();
    const cookie = await login(studio);
    const invalid = scanBoundaryConfig();
    invalid.scan = { mode: 'blacklist', exclude: [{ path: 'vendor/', reason: '  ' }] } as never;
    const response = await httpCall(`${studio.baseUrl}/api/config`, {
      method: 'PUT',
      headers: { Cookie: cookie, Origin: studio.baseUrl },
      body: { config: invalid },
    });
    expect(response.status).toBe(400);
    const body = JSON.parse(response.body);
    expect(body.error.code).toBe('BM_SCAN_EXCLUSION_REASON_REQUIRED');
    expect(body.issues.map((issue: { path: string }) => issue.path)).toContain(
      'scan.exclude[0].reason',
    );
    expect(existsSync(studio.configPath)).toBe(false);
  });

  it('daemon 未运行时仍保存配置，scanSync 返回可见的未同步提示', async () => {
    const studio = await startStudio();
    const cookie = await login(studio);
    const response = await httpCall(`${studio.baseUrl}/api/config`, {
      method: 'PUT',
      headers: { Cookie: cookie, Origin: studio.baseUrl },
      body: { config: scanBoundaryConfig() },
    });
    expect(response.status).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.scanSync).toMatchObject({ status: 'unavailable' });
    expect(body.scanSync.message).toContain('守护进程未运行');
    expect(existsSync(studio.configPath)).toBe(true);
  });

  it('扫描运行/状态/取消/报告代理路由：携带配置文件中的 scan 段与显式确认', async () => {
    const studio = await startStudio();
    const fake = await startFakeScanDaemon();
    writeRuntime(studio.dataDir, {
      pid: process.pid,
      port: fake.port,
      token: fake.token,
      startedAt: new Date().toISOString(),
      protocolVersion: 1,
    });
    const cookie = await login(studio);
    const saved = scanBoundaryConfig();
    const save = await httpCall(`${studio.baseUrl}/api/config`, {
      method: 'PUT',
      headers: { Cookie: cookie, Origin: studio.baseUrl },
      body: { config: saved },
    });
    expect(save.status).toBe(200);

    const headers = { Cookie: cookie, Origin: studio.baseUrl };
    const started = await httpCall(`${studio.baseUrl}/api/scan/runs`, {
      method: 'POST',
      headers,
      body: { path: '/tmp/project', showSecrets: true, confirmShowSecrets: true },
    });
    expect(started.status).toBe(200);
    expect(JSON.parse(started.body).run.id).toBe('scan-run-1');
    const runRequest = fake.requests.find(
      (item) => item.url === '/v1/scan/runs' && item.method === 'POST',
    );
    expect(runRequest?.body).toEqual({
      path: '/tmp/project',
      config: saved.scan,
      showSecrets: true,
      confirmShowSecrets: true,
    });

    const detail = await httpCall(`${studio.baseUrl}/api/scan/runs/scan-run-1`, {
      headers: { Cookie: cookie },
    });
    expect(detail.status).toBe(200);
    expect(JSON.parse(detail.body).run.status).toBe('completed');

    const cancelled = await httpCall(`${studio.baseUrl}/api/scan/runs/scan-run-1/cancel`, {
      method: 'POST',
      headers,
      body: {},
    });
    expect(cancelled.status).toBe(200);
    expect(JSON.parse(cancelled.body).run.status).toBe('cancelled');

    const report = await httpCall(`${studio.baseUrl}/api/scan/runs/scan-run-1/report`, {
      method: 'POST',
      headers,
      body: { format: 'md' },
    });
    expect(report.status).toBe(200);
    expect(JSON.parse(report.body)).toEqual({ format: 'md', content: '# report' });

    const status = await httpCall(`${studio.baseUrl}/api/scan/status`, {
      headers: { Cookie: cookie },
    });
    expect(status.status).toBe(200);
    expect(JSON.parse(status.body)).toMatchObject({ available: true });
    expect(JSON.parse(status.body).status.ruleCount).toBe(25);

    const list = await httpCall(`${studio.baseUrl}/api/scan/runs`, {
      headers: { Cookie: cookie },
    });
    expect(JSON.parse(list.body).runs).toHaveLength(1);
  });

  it('daemon 未运行时 /api/scan/status 返回 available:false（可见降级）', async () => {
    const studio = await startStudio();
    const cookie = await login(studio);
    const response = await httpCall(`${studio.baseUrl}/api/scan/status`, {
      headers: { Cookie: cookie },
    });
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({ available: false });
    const run = await httpCall(`${studio.baseUrl}/api/scan/runs`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: studio.baseUrl },
      body: { path: '/tmp/x' },
    });
    expect(run.status).toBe(503);
  });

  it('新增扫描路由仍受 W8 鉴权保护（未认证 401）', async () => {
    const studio = await startStudio();
    for (const [method, path] of [
      ['GET', '/api/scan/status'],
      ['GET', '/api/scan/runs'],
      ['POST', '/api/scan/runs'],
      ['POST', '/api/scan/runs/scan-1/report'],
    ] as const) {
      const response = await httpCall(`${studio.baseUrl}${path}`, {
        method,
        ...(method === 'GET' ? {} : { headers: { Origin: studio.baseUrl } }),
      });
      expect(response.status).toBe(401);
      expect(JSON.parse(response.body).error.code).toBe('BM_UNAUTHORIZED');
    }
    // 不存在的任务路径同样走鉴权（不会绕过到代理）。
    const missing = await httpCall(`${studio.baseUrl}/api/scan/runs/missing/report`, {
      method: 'POST',
      headers: { Origin: studio.baseUrl },
    });
    expect(missing.status).toBe(401);
  });
});
