import { mkdtempSync, rmSync } from 'node:fs';
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type Server,
} from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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
  readonly port: number;
  readonly dataDir: string;
  readonly configPath: string;
  readonly token: string;
}

async function startStudio(options: { readonly token?: string } = {}): Promise<StudioHandle> {
  const root = mkdtempSync(join(tmpdir(), 'bm-studio-api-'));
  roots.push(root);
  const configPath = join(root, 'config.yaml');
  const dataDir = join(root, 'data');
  const api = createStudioApi({
    configPath,
    dataDir,
    artifactsDir: join(root, 'artifacts'),
    log: () => {},
  });
  const token = options.token ?? 'test-entry-token';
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
  return { baseUrl: `http://127.0.0.1:${port}`, port, dataDir, configPath, token };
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

interface LoginResult {
  readonly response: HttpResult;
  readonly cookie: string;
  readonly setCookie: string;
}

async function login(studio: StudioHandle): Promise<LoginResult> {
  const response = await httpCall(`${studio.baseUrl}/?token=${encodeURIComponent(studio.token)}`);
  const raw = response.headers['set-cookie'];
  const setCookie = Array.isArray(raw) ? (raw[0] ?? '') : (raw ?? '');
  return { response, cookie: setCookie.split(';')[0] ?? '', setCookie };
}

function errorCode(body: string): string | undefined {
  try {
    return (JSON.parse(body) as { error?: { code?: string } }).error?.code;
  } catch {
    return undefined;
  }
}

describe('Studio 本机 API 鉴权（F-5 / AC-L-4）', () => {
  it('未认证 /api/* 返回 401；Host 只接受 127.0.0.1/localhost', async () => {
    const studio = await startStudio();
    const anonymous = await httpCall(`${studio.baseUrl}/api/config`);
    expect(anonymous.status).toBe(401);
    expect(errorCode(anonymous.body)).toBe('BM_UNAUTHORIZED');

    const page = await httpCall(`${studio.baseUrl}/`);
    expect(page.status).toBe(401);

    const badHost = await httpCall(`${studio.baseUrl}/api/config`, {
      headers: { Host: 'evil.example' },
    });
    expect(badHost.status).toBe(403);
    expect(errorCode(badHost.body)).toBe('BM_HOST_NOT_ALLOWED');

    const wrongPort = await httpCall(`${studio.baseUrl}/api/config`, {
      headers: { Host: `127.0.0.1:${studio.port + 1}` },
    });
    expect(wrongPort.status).toBe(403);

    const { cookie } = await login(studio);
    const viaLocalhost = await httpCall(`${studio.baseUrl}/api/config`, {
      headers: { Cookie: cookie, Host: `localhost:${studio.port}` },
    });
    expect(viaLocalhost.status).toBe(200);
  });

  it('token 换 HttpOnly + SameSite=Strict 签名 cookie；token 一次性；伪造 cookie 被拒', async () => {
    const studio = await startStudio();
    const wrong = await httpCall(`${studio.baseUrl}/?token=wrong-token`);
    expect(wrong.status).toBe(401);
    expect(wrong.headers['set-cookie']).toBeUndefined();

    const { response, cookie, setCookie } = await login(studio);
    expect(response.status).toBe(302);
    expect(response.headers.location).toBe('/');
    expect(setCookie).toContain('bm_studio_session=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain('Path=/');
    expect(cookie).not.toContain(studio.token);

    const authenticated = await httpCall(`${studio.baseUrl}/api/config`, {
      headers: { Cookie: cookie },
    });
    expect(authenticated.status).toBe(200);

    const page = await httpCall(`${studio.baseUrl}/`, { headers: { Cookie: cookie } });
    expect(page.status).toBe(200);
    expect(page.body).toBe('studio-app');

    const reused = await httpCall(`${studio.baseUrl}/?token=${encodeURIComponent(studio.token)}`);
    expect(reused.status).toBe(401);
    expect(reused.headers['set-cookie']).toBeUndefined();

    const tampered = `${cookie.slice(0, -1)}${cookie.endsWith('A') ? 'B' : 'A'}`;
    const forged = await httpCall(`${studio.baseUrl}/api/config`, {
      headers: { Cookie: tampered },
    });
    expect(forged.status).toBe(401);
    expect(errorCode(forged.body)).toBe('BM_UNAUTHORIZED');
  });

  it('Origin 校验：拒绝陌生 Origin；非只读请求必须带同源 Origin', async () => {
    const studio = await startStudio();
    const { cookie } = await login(studio);

    const forgedGet = await httpCall(`${studio.baseUrl}/api/config`, {
      headers: { Cookie: cookie, Origin: 'http://evil.example' },
    });
    expect(forgedGet.status).toBe(403);
    expect(errorCode(forgedGet.body)).toBe('BM_ORIGIN_NOT_ALLOWED');

    const missingOrigin = await httpCall(`${studio.baseUrl}/api/guard/rules/delete`, {
      method: 'POST',
      headers: { Cookie: cookie },
      body: {},
    });
    expect(missingOrigin.status).toBe(403);
    expect(errorCode(missingOrigin.body)).toBe('BM_ORIGIN_REQUIRED');

    const forgedOrigin = await httpCall(`${studio.baseUrl}/api/guard/rules/delete`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: 'http://evil.example' },
      body: {},
    });
    expect(forgedOrigin.status).toBe(403);
    expect(errorCode(forgedOrigin.body)).toBe('BM_ORIGIN_NOT_ALLOWED');

    const allowed = await httpCall(`${studio.baseUrl}/api/guard/rules/delete`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: studio.baseUrl },
      body: {},
    });
    expect(allowed.status).toBe(200);
  });
});

describe('Studio 本机 API', () => {
  it('AC-G-8：加 shell 条目需二次确认，确认后更新配置并写 admin 审计', async () => {
    const studio = await startStudio();
    const { cookie } = await login(studio);
    const headers = {
      Cookie: cookie,
      Origin: studio.baseUrl,
      'Content-Type': 'application/json',
    };
    const first = await httpCall(`${studio.baseUrl}/api/guard/allowlist`, {
      method: 'POST',
      headers,
      body: { exePath: 'C:/Windows/System32/pwsh.exe' },
    });
    expect(first.status).toBe(409);
    expect(errorCode(first.body)).toBe('BM_SHELL_CONFIRM_REQUIRED');

    const confirmed = await httpCall(`${studio.baseUrl}/api/guard/allowlist`, {
      method: 'POST',
      headers,
      body: { exePath: 'C:/Windows/System32/pwsh.exe', confirmShell: true },
    });
    expect(confirmed.status).toBe(200);
    const confirmedBody = JSON.parse(confirmed.body);
    expect(confirmedBody.config.guard.execAllowlist[0]).toMatchObject({
      exePath: 'C:/Windows/System32/pwsh.exe',
      isShell: true,
      shellConfirmed: true,
    });
    expect(confirmedBody.adminEvent.kind).toBe('admin');
    const { AuditStore, databaseFilePath } = await import('@boundary-manager/daemon');
    const store = new AuditStore(databaseFilePath(studio.dataDir), { readOnly: true });
    try {
      const events = store.tailEvents(10);
      expect(
        events.some(
          (event: { kind: string; decision?: { ruleId?: string; reason?: string } }) =>
            event.kind === 'admin' &&
            event.decision?.ruleId === 'exec-allowlist' &&
            event.decision.reason?.includes('isShell=true'),
        ),
      ).toBe(true);
    } finally {
      store.close();
    }
  });
});
