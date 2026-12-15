import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type Server,
} from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadBoundaryConfigFile, type BoundaryConfig } from '@boundary-manager/adapter-dsh';
import { isFetchBlockedPort, writeRuntime } from '@boundary-manager/daemon';
import {
  createStudioApi,
  createStudioAuth,
  createStudioRequestHandler,
  directoryAncestors,
  parseDirectoryLookup,
} from '../server/api.mjs';
import { configWithAppEnabled, configWithNetEnabled } from '../src/shared/api';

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

interface FakeNetDaemon {
  readonly port: number;
  readonly token: string;
  readonly requests: readonly {
    readonly method?: string;
    readonly url?: string;
    readonly authorization?: string;
    readonly body: unknown;
  }[];
}

async function startFakeNetDaemon(
  options: { readonly status?: number } = {},
): Promise<FakeNetDaemon> {
  const requests: Array<{
    method?: string;
    url?: string;
    authorization?: string;
    body: unknown;
  }> = [];
  const token = 'fake-daemon-token';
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
      const status = options.status ?? 200;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify(
          status >= 400
            ? { error: { code: 'BM_NET_MOCK', message: 'mock daemon rejected' } }
            : {
                config: (body as { config?: unknown } | undefined)?.config ?? {},
                adminEvent: { id: 'mock-admin' },
              },
        ),
      );
    });
  });
  servers.push(server);
  for (let attempt = 0; ; attempt += 1) {
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    if (!isFetchBlockedPort(port)) return { port, token, requests };
    await new Promise<void>((resolveClose, rejectClose) => {
      server.close((error) => (error === undefined ? resolveClose() : rejectClose(error)));
    });
    if (attempt >= 20) {
      throw new Error('无法为测试守护进程分配到 fetch 可用的本地端口');
    }
  }
}

function netBoundaryConfig(netEnabled = true): BoundaryConfig {
  return {
    version: 1,
    profile: 'p2-net',
    target: 'dsh',
    guard: {
      defaults: { unmatched: 'allow', degradedMode: 'allow' },
      rules: [],
      execAllowlist: [],
    },
    net: {
      mode: 'blacklist',
      rules: [{ id: 'net-evil', pattern: 'evil.example', mode: 'black', kind: 'host' }],
    },
    features: {
      guard: true,
      net: netEnabled,
      app: false,
      vault: false,
      twoFactor: false,
      scan: false,
    },
  };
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

describe('AC-G-9 路径直达', () => {
  it('服务端解析：容忍空格、引号、混用分隔符与尾随分隔符，只接受绝对路径', () => {
    expect(parseDirectoryLookup('  "C:/Users\\wethe/"  ')).toEqual({
      ok: true,
      kind: 'windows',
      path: 'C:\\Users\\wethe',
    });
    expect(parseDirectoryLookup("  'C:\\Users\\wethe\\'  ")).toEqual({
      ok: true,
      kind: 'windows',
      path: 'C:\\Users\\wethe',
    });
    expect(parseDirectoryLookup(' "\\\\server\\share\\" ')).toEqual({
      ok: true,
      kind: 'windows',
      path: '\\\\server\\share',
    });
    expect(parseDirectoryLookup(' /tmp/demo/ ')).toEqual({
      ok: true,
      kind: 'posix',
      path: '/tmp/demo',
    });
    expect(parseDirectoryLookup('   ').ok).toBe(false);
    expect(parseDirectoryLookup('relative/path').ok).toBe(false);
    expect(parseDirectoryLookup('C:').ok).toBe(false);
    expect(parseDirectoryLookup('C:\\bad\0path').ok).toBe(false);
  });

  it('祖先链覆盖盘符根、UNC 根与 POSIX 根', () => {
    expect(directoryAncestors('C:\\Users\\Name\\Project')).toEqual([
      'C:\\',
      'C:\\Users',
      'C:\\Users\\Name',
      'C:\\Users\\Name\\Project',
    ]);
    expect(directoryAncestors('C:\\')).toEqual(['C:\\']);
    expect(directoryAncestors('\\\\server\\share\\dir')).toEqual([
      '\\\\server\\share',
      '\\\\server\\share\\dir',
    ]);
    expect(directoryAncestors('/tmp/demo')).toEqual(['/', '/tmp', '/tmp/demo']);
    expect(directoryAncestors('/')).toEqual(['/']);
  });

  it('已存在目录可定位并返回祖先链；非法、不存在、文件与空输入给中文错误且不改配置', async () => {
    const studio = await startStudio();
    const { cookie } = await login(studio);
    const target = join(studio.dataDir, 'path-target', 'alpha', 'beta');
    mkdirSync(join(target, 'child'), { recursive: true });
    writeFileSync(join(target, 'note.txt'), 'not a directory', 'utf8');
    const targetWithSlashes = target.replaceAll('\\', '/');
    const query = encodeURIComponent(`  "${targetWithSlashes}/"  `);
    const found = await httpCall(`${studio.baseUrl}/api/fs/resolve?path=${query}`, {
      headers: { Cookie: cookie },
    });
    expect(found.status).toBe(200);
    const body = JSON.parse(found.body);
    expect(body.path).toBe(resolve(target));
    expect(body.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'child', path: join(resolve(target), 'child') }),
      ]),
    );
    const expectedAncestors: string[] = [];
    let current = resolve(target);
    for (;;) {
      expectedAncestors.unshift(current);
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
    expect(body.ancestors).toEqual(expectedAncestors);

    const filePath = join(studio.dataDir, 'not-a-directory.txt');
    writeFileSync(filePath, 'x', 'utf8');
    const notDirectory = await httpCall(
      `${studio.baseUrl}/api/fs/resolve?path=${encodeURIComponent(filePath)}`,
      { headers: { Cookie: cookie } },
    );
    expect(notDirectory.status).toBe(400);
    expect(errorCode(notDirectory.body)).toBe('BM_INVALID_PATH');
    expect(JSON.parse(notDirectory.body).error.message).toContain('不是可读目录');

    const missing = await httpCall(
      `${studio.baseUrl}/api/fs/resolve?path=${encodeURIComponent(join(studio.dataDir, 'missing'))}`,
      { headers: { Cookie: cookie } },
    );
    expect(missing.status).toBe(400);
    expect(errorCode(missing.body)).toBe('BM_INVALID_PATH');
    expect(JSON.parse(missing.body).error.message).toContain('不是可读目录');

    const empty = await httpCall(`${studio.baseUrl}/api/fs/resolve?path=%20%20`, {
      headers: { Cookie: cookie },
    });
    expect(empty.status).toBe(400);
    expect(errorCode(empty.body)).toBe('BM_INVALID_PATH');
    expect(JSON.parse(empty.body).error.message).toContain('请输入');

    const relative = await httpCall(`${studio.baseUrl}/api/fs/resolve?path=relative`, {
      headers: { Cookie: cookie },
    });
    expect(relative.status).toBe(400);
    expect(errorCode(relative.body)).toBe('BM_INVALID_PATH');
    expect(JSON.parse(relative.body).error.message).toContain('绝对');

    expect(existsSync(studio.configPath)).toBe(false);
  });

  it('新增只读路由仍受 W8 鉴权保护', async () => {
    const studio = await startStudio();
    const response = await httpCall(`${studio.baseUrl}/api/fs/resolve?path=%2F`);
    expect(response.status).toBe(401);
    expect(errorCode(response.body)).toBe('BM_UNAUTHORIZED');
  });
});

describe('P-2 网络配置保存与 daemon 同步', () => {
  it('保存含 net 的配置后 features.net=true，并 best-effort 同步到运行中的 bmd', async () => {
    const studio = await startStudio();
    const fake = await startFakeNetDaemon();
    writeRuntime(studio.dataDir, {
      pid: process.pid,
      port: fake.port,
      token: fake.token,
      startedAt: new Date().toISOString(),
      protocolVersion: 1,
    });
    const { cookie } = await login(studio);
    const desired = configWithNetEnabled(netBoundaryConfig(false), {
      mode: 'blacklist',
      rules: [{ id: 'net-evil', pattern: 'evil.example', mode: 'black', kind: 'host' }],
    });
    expect(desired.features?.net).toBe(true);

    const response = await httpCall(`${studio.baseUrl}/api/config`, {
      method: 'PUT',
      headers: { Cookie: cookie, Origin: studio.baseUrl },
      body: { config: desired },
    });
    expect(response.status).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.config.features.net).toBe(true);
    expect(body.netSync).toMatchObject({ status: 'synced' });
    expect(body.netSync.message).toContain('同步');
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]).toMatchObject({
      method: 'PUT',
      url: '/v1/net/config',
      authorization: `Bearer ${fake.token}`,
    });
    expect(fake.requests[0]?.body).toEqual({
      config: desired.net,
      preserveCanaries: true,
    });

    const saved = loadBoundaryConfigFile(studio.configPath);
    expect(saved.features?.net).toBe(true);
    expect(saved.net).toEqual(desired.net);
  });

  it('daemon 未运行时仍保存配置，但返回可见的未同步提示', async () => {
    const studio = await startStudio();
    const { cookie } = await login(studio);
    const response = await httpCall(`${studio.baseUrl}/api/config`, {
      method: 'PUT',
      headers: { Cookie: cookie, Origin: studio.baseUrl },
      body: { config: netBoundaryConfig() },
    });
    expect(response.status).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.netSync).toMatchObject({ status: 'unavailable' });
    expect(body.netSync.message).toContain('守护进程未运行');
    expect(existsSync(studio.configPath)).toBe(true);
  });

  it('bmd 同步失败时配置文件仍保存，错误详情可见', async () => {
    const studio = await startStudio();
    const fake = await startFakeNetDaemon({ status: 500 });
    writeRuntime(studio.dataDir, {
      pid: process.pid,
      port: fake.port,
      token: fake.token,
      startedAt: new Date().toISOString(),
      protocolVersion: 1,
    });
    const { cookie } = await login(studio);
    const response = await httpCall(`${studio.baseUrl}/api/config`, {
      method: 'PUT',
      headers: { Cookie: cookie, Origin: studio.baseUrl },
      body: { config: netBoundaryConfig() },
    });
    expect(response.status).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.netSync).toMatchObject({ status: 'failed' });
    expect(body.netSync.message).toContain('HTTP 500');
    expect(body.netSync.message).toContain('mock daemon rejected');
    expect(existsSync(studio.configPath)).toBe(true);
  });

  it('配置没有 net 段时不同步 bmd', async () => {
    const studio = await startStudio();
    const fake = await startFakeNetDaemon();
    writeRuntime(studio.dataDir, {
      pid: process.pid,
      port: fake.port,
      token: fake.token,
      startedAt: new Date().toISOString(),
      protocolVersion: 1,
    });
    const { cookie } = await login(studio);
    const noNet = netBoundaryConfig();
    delete (noNet as { net?: unknown }).net;
    const response = await httpCall(`${studio.baseUrl}/api/config`, {
      method: 'PUT',
      headers: { Cookie: cookie, Origin: studio.baseUrl },
      body: { config: noNet },
    });
    expect(response.status).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.netSync).toMatchObject({ status: 'skipped' });
    expect(fake.requests).toHaveLength(0);
  });
});

describe('M4 软件禁用配置保存与 daemon 同步', () => {
  function appBoundaryConfig(appEnabled = false): BoundaryConfig {
    return {
      version: 1,
      profile: 'm4-app',
      target: 'dsh',
      guard: {
        defaults: { unmatched: 'allow', degradedMode: 'allow' },
        rules: [],
        execAllowlist: [],
      },
      app: {
        monitor: true,
        pollIntervalMs: 2000,
        rules: [{ id: 'app-notepad', matchBy: 'exe', value: 'notepad.exe' }],
      },
      features: {
        guard: true,
        net: false,
        app: appEnabled,
        vault: false,
        twoFactor: false,
        scan: false,
      },
    };
  }

  it('保存含 app 的配置后 features.app=true，并 best-effort 同步到运行中的 bmd', async () => {
    const studio = await startStudio();
    const fake = await startFakeNetDaemon();
    writeRuntime(studio.dataDir, {
      pid: process.pid,
      port: fake.port,
      token: fake.token,
      startedAt: new Date().toISOString(),
      protocolVersion: 1,
    });
    const { cookie } = await login(studio);
    const desired = configWithAppEnabled(appBoundaryConfig(false), {
      monitor: true,
      pollIntervalMs: 2000,
      rules: [{ id: 'app-notepad', matchBy: 'exe', value: 'notepad.exe' }],
    });
    expect(desired.features?.app).toBe(true);
    const response = await httpCall(`${studio.baseUrl}/api/config`, {
      method: 'PUT',
      headers: { Cookie: cookie, Origin: studio.baseUrl },
      body: { config: desired },
    });
    expect(response.status).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.config.features.app).toBe(true);
    expect(body.appSync).toMatchObject({ status: 'synced' });
    expect(body.appSync.message).toContain('同步');
    const request = fake.requests.find((item) => item.url === '/v1/app/config');
    expect(request).toMatchObject({
      method: 'PUT',
      authorization: `Bearer ${fake.token}`,
    });
    expect(request?.body).toEqual({ config: desired.app });
    const saved = loadBoundaryConfigFile(studio.configPath);
    expect(saved.features?.app).toBe(true);
    expect(saved.app).toEqual(desired.app);
  });

  it('daemon 未运行时仍保存配置，但 appSync 返回可见的未同步提示', async () => {
    const studio = await startStudio();
    const { cookie } = await login(studio);
    const response = await httpCall(`${studio.baseUrl}/api/config`, {
      method: 'PUT',
      headers: { Cookie: cookie, Origin: studio.baseUrl },
      body: { config: appBoundaryConfig(false) },
    });
    expect(response.status).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.appSync).toMatchObject({ status: 'unavailable' });
    expect(body.appSync.message).toContain('守护进程未运行');
    expect(existsSync(studio.configPath)).toBe(true);
  });

  it('features.app=false 时同步到 bmd 的 app 配置强制 monitor=false（关闭后台采样）', async () => {
    const studio = await startStudio();
    const fake = await startFakeNetDaemon();
    writeRuntime(studio.dataDir, {
      pid: process.pid,
      port: fake.port,
      token: fake.token,
      startedAt: new Date().toISOString(),
      protocolVersion: 1,
    });
    const { cookie } = await login(studio);
    const desired = appBoundaryConfig(false);
    const response = await httpCall(`${studio.baseUrl}/api/config`, {
      method: 'PUT',
      headers: { Cookie: cookie, Origin: studio.baseUrl },
      body: { config: desired },
    });
    expect(response.status).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.appSync).toMatchObject({ status: 'synced' });
    const request = fake.requests.find((item) => item.url === '/v1/app/config');
    expect(request?.body).toEqual({
      config: { ...desired.app, monitor: false },
    });
  });

  it('新增 app 状态 / 事件 / 清单路由仍受 W8 鉴权保护', async () => {
    const studio = await startStudio();
    for (const path of ['/api/app/status', '/api/app/events', '/api/app/inventory']) {
      const response = await httpCall(`${studio.baseUrl}${path}`);
      expect(response.status).toBe(401);
      expect(errorCode(response.body)).toBe('BM_UNAUTHORIZED');
    }
    const { cookie } = await login(studio);
    const unavailable = await httpCall(`${studio.baseUrl}/api/app/status`, {
      headers: { Cookie: cookie },
    });
    expect(unavailable.status).toBe(200);
    const body = JSON.parse(unavailable.body);
    expect(body.available).toBe(false);
    expect(body.reason).toContain('守护进程未运行');
  });
});

describe('M5 加密库 / 2FA 配置保存、代理路由与 W8 鉴权', () => {
  function vaultBoundaryConfig(): BoundaryConfig {
    return {
      version: 1,
      profile: 'm5-vault',
      target: 'dsh',
      guard: {
        defaults: { unmatched: 'allow', degradedMode: 'allow' },
        rules: [],
        execAllowlist: [],
      },
      vault: {
        mode: 'whitelist',
        allowUse: true,
        readRequiresTwoFactor: true,
        rules: [
          { id: 'vault-allow-api', name: 'API_KEY', mode: 'allow', actions: ['read', 'use'] },
        ],
      },
      twoFactor: { challengeTtlMs: 120000, readLeaseTtlMs: 30000 },
      features: {
        guard: true,
        net: false,
        app: false,
        vault: true,
        twoFactor: true,
        scan: false,
      },
    };
  }

  it('保存含 vault/twoFactor 的配置后 best-effort 同步到 bmd 的 /v1/vault/config', async () => {
    const studio = await startStudio();
    const fake = await startFakeNetDaemon();
    writeRuntime(studio.dataDir, {
      pid: process.pid,
      port: fake.port,
      token: fake.token,
      startedAt: new Date().toISOString(),
      protocolVersion: 1,
    });
    const { cookie } = await login(studio);
    const desired = vaultBoundaryConfig();
    const response = await httpCall(`${studio.baseUrl}/api/config`, {
      method: 'PUT',
      headers: { Cookie: cookie, Origin: studio.baseUrl },
      body: { config: desired },
    });
    expect(response.status).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.vaultSync).toMatchObject({ status: 'synced' });
    const request = fake.requests.find((item) => item.url === '/v1/vault/config');
    expect(request).toMatchObject({
      method: 'PUT',
      authorization: `Bearer ${fake.token}`,
    });
    expect(request?.body).toEqual({
      vault: desired.vault,
      twoFactor: desired.twoFactor,
      features: { vault: true, twoFactor: true },
    });
    const saved = loadBoundaryConfigFile(studio.configPath);
    expect(saved.features?.vault).toBe(true);
    expect(saved.features?.twoFactor).toBe(true);
    expect(saved.vault).toEqual(desired.vault);
    expect(saved.twoFactor).toEqual(desired.twoFactor);
  });

  it('daemon 未运行时仍保存配置，vaultSync 返回可见的未同步提示', async () => {
    const studio = await startStudio();
    const { cookie } = await login(studio);
    const response = await httpCall(`${studio.baseUrl}/api/config`, {
      method: 'PUT',
      headers: { Cookie: cookie, Origin: studio.baseUrl },
      body: { config: vaultBoundaryConfig() },
    });
    expect(response.status).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.vaultSync).toMatchObject({ status: 'unavailable' });
    expect(body.vaultSync.message).toContain('守护进程未运行');
  });

  it('新增 vault / 2FA 路由仍受 W8 鉴权保护（未认证 401）', async () => {
    const studio = await startStudio();
    const paths = [
      '/api/vault/status',
      '/api/vault/entries',
      '/api/2fa/status',
      '/api/2fa/challenges',
    ];
    for (const path of paths) {
      const response = await httpCall(`${studio.baseUrl}${path}`);
      expect(response.status, path).toBe(401);
      expect(errorCode(response.body), path).toBe('BM_UNAUTHORIZED');
    }
    const postResponse = await httpCall(`${studio.baseUrl}/api/vault/entries`, {
      method: 'POST',
      headers: { Origin: studio.baseUrl },
      body: { name: 'X', value: 'v' },
    });
    expect(postResponse.status).toBe(401);
    const { cookie } = await login(studio);
    const unavailable = await httpCall(`${studio.baseUrl}/api/vault/entries`, {
      headers: { Cookie: cookie },
    });
    expect(unavailable.status).toBe(503);
    expect(errorCode(unavailable.body)).toBe('BM_DAEMON_UNAVAILABLE');
  });

  it('代理 /api/vault/entries 与 /api/2fa/challenges（含过期状态）并透传 daemon 错误', async () => {
    const studio = await startStudio();
    const token = 'fake-vault-daemon-token';
    const requests: Array<{ method?: string; url?: string; authorization?: string }> = [];
    const fake = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        requests.push({
          method: req.method,
          url: req.url,
          authorization: req.headers.authorization,
        });
        let payload: unknown = { error: { code: 'BM_NOT_FOUND', message: 'not found' } };
        let status = 404;
        if (req.url === '/v1/vault/entries') {
          status = 200;
          payload = {
            entries: [
              {
                name: 'API_KEY',
                purpose: 'deploy',
                tags: [],
                version: 2,
                createdAt: '2026-12-15T00:00:00.000Z',
                updatedAt: '2026-12-15T01:00:00.000Z',
              },
            ],
          };
        } else if (req.url === '/v1/2fa/challenges') {
          status = 200;
          payload = {
            challenges: [
              {
                id: 'bmch-expired',
                intentDigest: 'sha256:abc',
                nonce: 'n',
                status: 'expired',
                createdAt: '2026-12-15T00:00:00.000Z',
                expiresAt: '2026-12-15T00:02:00.000Z',
                scopeKey: 'test:demo',
              },
            ],
          };
        } else if (req.url === '/v1/2fa/challenges/missing/approve') {
          status = 404;
          payload = { error: { code: 'BM_CHALLENGE_NOT_FOUND', message: '未找到挑战' } };
        } else if (req.url === '/v1/vault/status') {
          status = 200;
          payload = { ok: true, module: 'vault' };
        }
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      });
    });
    servers.push(fake);
    await new Promise<void>((resolveListen) => fake.listen(0, '127.0.0.1', resolveListen));
    const address = fake.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    writeRuntime(studio.dataDir, {
      pid: process.pid,
      port,
      token,
      startedAt: new Date().toISOString(),
      protocolVersion: 1,
    });
    const { cookie } = await login(studio);
    const entriesResponse = await httpCall(`${studio.baseUrl}/api/vault/entries`, {
      headers: { Cookie: cookie },
    });
    expect(entriesResponse.status).toBe(200);
    const entriesBody = JSON.parse(entriesResponse.body);
    expect(entriesBody.entries[0]).toMatchObject({ name: 'API_KEY', version: 2 });
    expect(entriesResponse.body).not.toContain('"value"');

    const challengesResponse = await httpCall(`${studio.baseUrl}/api/2fa/challenges`, {
      headers: { Cookie: cookie },
    });
    expect(challengesResponse.status).toBe(200);
    expect(JSON.parse(challengesResponse.body).challenges[0].status).toBe('expired');

    const deniedResponse = await httpCall(`${studio.baseUrl}/api/2fa/challenges/missing/approve`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: studio.baseUrl },
      body: { method: 'confirm' },
    });
    expect(deniedResponse.status).toBe(404);
    expect(errorCode(deniedResponse.body)).toBe('BM_CHALLENGE_NOT_FOUND');
    expect(requests.every((request) => request.authorization === `Bearer ${token}`)).toBe(true);
  });
});
