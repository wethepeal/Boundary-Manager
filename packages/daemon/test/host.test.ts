import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PRODUCT_NAME, PROTOCOL_VERSION, type PolicySnapshot } from '@boundary-manager/core';
import { verifySnapshot } from '@boundary-manager/policy';
import {
  AuditStore,
  databaseFilePath,
  hmacKeyBytes,
  isFetchBlockedPort,
  loadDeviceKeys,
  readRuntime,
  runtimeFilePath,
  startDaemon,
  type DaemonHandle,
  type DaemonLogger,
  type DaemonModule,
  type DaemonOptions,
} from '../src/index.js';
import { delay, makeDraft, tempDir } from './helpers.js';

const silentLog: DaemonLogger = () => {};
const roots: string[] = [];
const handles: DaemonHandle[] = [];

afterEach(async () => {
  for (const handle of handles.splice(0)) {
    try {
      await handle.stop();
    } catch {
      // ignore
    }
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function start(options: Partial<DaemonOptions> = {}): Promise<{
  handle: DaemonHandle;
  root: string;
  dataDir: string;
}> {
  const root = tempDir('bm-host-');
  roots.push(root);
  const dataDir = options.dataDir ?? join(root, 'data');
  const handle = await startDaemon({ dataDir, log: silentLog, ...options });
  handles.push(handle);
  return { handle, root, dataDir };
}

function authHeaders(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return { Authorization: `Bearer ${token}`, ...extra };
}

async function getJson(
  handle: DaemonHandle,
  path: string,
  token?: string,
): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${handle.baseUrl}${path}`, {
    headers: token === undefined ? {} : authHeaders(token),
  });
  const text = await response.text();
  return { status: response.status, body: text === '' ? undefined : JSON.parse(text) };
}

async function postJson(
  handle: DaemonHandle,
  path: string,
  token: string | undefined,
  body: unknown,
): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${handle.baseUrl}${path}`, {
    method: 'POST',
    headers: authHeaders(token ?? '', { 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text === '' ? undefined : JSON.parse(text) };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout');
    await delay(10);
  }
}

describe('bmd runtime discovery', () => {
  it('writes runtime.json with pid, random 127.0.0.1 port, 32B token and protocol version', async () => {
    const { handle, dataDir } = await start({ modules: [] });
    const runtime = readRuntime(dataDir);
    expect(runtime).toBeDefined();
    expect(runtime?.pid).toBe(process.pid);
    expect(runtime?.port).toBe(handle.port);
    expect(runtime?.port).toBeGreaterThan(0);
    expect(runtime?.token).toBe(handle.getToken());
    expect(Buffer.from(runtime?.token ?? '', 'base64url')).toHaveLength(32);
    expect(runtime?.startedAt).toBe(handle.startedAt);
    expect(runtime?.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(handle.host).toBe('127.0.0.1');
    expect(handle.baseUrl).toBe(`http://127.0.0.1:${handle.port}`);
    const onDisk = JSON.parse(readFileSync(runtimeFilePath(dataDir), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(onDisk).toMatchObject({
      pid: process.pid,
      port: handle.port,
      token: handle.getToken(),
      protocolVersion: PROTOCOL_VERSION,
    });
  });

  it('uses a different random port when starting a second data dir', async () => {
    const first = await start({ modules: [] });
    const second = await start({ modules: [] });
    expect(first.handle.port).not.toBe(second.handle.port);
  });
});

describe('fetch-safe random port', () => {
  it('flags ports blocked by fetch and never picks one for the daemon', async () => {
    expect(isFetchBlockedPort(6000)).toBe(true);
    expect(isFetchBlockedPort(6667)).toBe(true);
    expect(isFetchBlockedPort(7221)).toBe(false);
    const handle = await startDaemon({ dataDir: tempDir(), log: silentLog });
    handles.push(handle);
    expect(isFetchBlockedPort(handle.port)).toBe(false);
    const response = await fetch(`${handle.baseUrl}/v1/health`, {
      headers: authHeaders(handle.getToken()),
    });
    expect(response.status).toBe(200);
    await handle.stop();
  });
});

describe('bmd auth and routing', () => {
  it('requires Bearer token and rejects missing/wrong tokens', async () => {
    const { handle } = await start({ modules: [] });
    const unauth = await getJson(handle, '/v1/health');
    expect(unauth.status).toBe(401);
    const wrong = await getJson(handle, '/v1/health', 'wrong-token');
    expect(wrong.status).toBe(401);
    const ok = await getJson(handle, '/v1/health', handle.getToken());
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      ok: true,
      product: PRODUCT_NAME,
      protocolVersion: PROTOCOL_VERSION,
      pid: process.pid,
      startedAt: handle.startedAt,
    });
  });

  it('returns 404 for unknown routes and 405 for disallowed methods', async () => {
    const { handle } = await start({ modules: [] });
    expect((await getJson(handle, '/v1/nope', handle.getToken())).status).toBe(404);
    const response = await fetch(`${handle.baseUrl}/v1/audit/events`, {
      method: 'DELETE',
      headers: authHeaders(handle.getToken()),
    });
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toContain('GET');
    expect(response.headers.get('allow')).toContain('POST');
  });

  it('rejects malformed JSON and oversized bodies', async () => {
    const { handle } = await start({ modules: [], maxBodyBytes: 128 });
    const badJson = await fetch(`${handle.baseUrl}/v1/audit/events`, {
      method: 'POST',
      headers: authHeaders(handle.getToken(), { 'Content-Type': 'application/json' }),
      body: '{broken',
    });
    expect(badJson.status).toBe(400);
    expect((await badJson.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'BM_INVALID_JSON' },
    });
    const huge = await postJson(handle, '/v1/audit/events', handle.getToken(), {
      events: [{ padding: 'x'.repeat(500) }],
    });
    expect(huge.status).toBe(413);
    expect(huge.body).toMatchObject({ error: { code: 'BM_PAYLOAD_TOO_LARGE' } });
  });
});

describe('DaemonModule extension point', () => {
  it('registers module routes and calls dispose on stop', async () => {
    const root = tempDir('bm-module-');
    roots.push(root);
    const dataDir = join(root, 'data');
    let registered = false;
    let disposed = false;
    let seenDataDir = '';
    const module: DaemonModule = {
      id: 'test-module',
      register(context) {
        registered = true;
        seenDataDir = context.dataDir;
        expect(context.protocolVersion).toBe(PROTOCOL_VERSION);
        expect(typeof context.audit.appendEvent).toBe('function');
        expect(typeof context.snapshots.issue).toBe('function');
        context.router.add({
          method: 'GET',
          path: '/v1/test/ping',
          handler: () => ({ body: { pong: true, module: 'test-module' } }),
        });
      },
      dispose() {
        disposed = true;
      },
    };
    const handle = await startDaemon({ dataDir, log: silentLog, modules: [module] });
    handles.push(handle);
    expect(registered).toBe(true);
    expect(seenDataDir).toBe(dataDir);
    const response = await getJson(handle, '/v1/test/ping', handle.getToken());
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ pong: true, module: 'test-module' });
    await handle.stop();
    expect(disposed).toBe(true);
    expect(existsSync(runtimeFilePath(dataDir))).toBe(false);
  });

  it('rejects duplicate module ids and cleans up startup state', async () => {
    const root = tempDir('bm-module-dup-');
    roots.push(root);
    const dataDir = join(root, 'data');
    await expect(
      startDaemon({
        dataDir,
        log: silentLog,
        modules: [
          { id: 'dup', register() {} },
          { id: 'dup', register() {} },
        ],
      }),
    ).rejects.toThrow(/模块 id 重复/);
    expect(existsSync(runtimeFilePath(dataDir))).toBe(false);
  });

  it('supports dynamic route params in module routes', async () => {
    const root = tempDir('bm-module-param-');
    roots.push(root);
    const dataDir = join(root, 'data');
    const module: DaemonModule = {
      id: 'param-module',
      register(context) {
        context.router.add({
          method: 'GET',
          path: '/v1/test/items/:id',
          handler: (req) => ({ body: { id: req.params.id, query: req.query.get('q') } }),
        });
      },
    };
    const handle = await startDaemon({ dataDir, log: silentLog, modules: [module] });
    handles.push(handle);
    const response = await getJson(handle, '/v1/test/items/abc?q=hello', handle.getToken());
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ id: 'abc', query: 'hello' });
  });
});

describe('bmd audit routes', () => {
  it('accepts audit event batches, chains them and is idempotent on retry', async () => {
    const { handle } = await start({ modules: [] });
    const token = handle.getToken();
    const drafts = [makeDraft(1), makeDraft(2), makeDraft(3)];
    const first = await postJson(handle, '/v1/audit/events', token, { events: drafts });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      accepted: 3,
      appended: [
        { id: 'evt-1', seq: 1 },
        { id: 'evt-2', seq: 2 },
        { id: 'evt-3', seq: 3 },
      ],
      duplicates: [],
    });
    const second = await postJson(handle, '/v1/audit/events', token, { events: drafts });
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({
      accepted: 3,
      appended: [],
      duplicates: [{ seq: 1 }, { seq: 2 }, { seq: 3 }],
    });
    expect(handle.audit.count()).toBe(3);
    const listed = await getJson(handle, '/v1/audit/events?limit=10', token);
    expect(listed.status).toBe(200);
    expect(listed.body).toMatchObject({ count: 3, lastSeq: 3 });
    const after = await getJson(handle, '/v1/audit/events?afterSeq=1&limit=10', token);
    expect((after.body as { events: { seq: number }[] }).events.map((event) => event.seq)).toEqual([
      2, 3,
    ]);
    expect(handle.audit.verifyChain().ok).toBe(true);
  });

  it('rejects invalid audit events with 400', async () => {
    const { handle } = await start({ modules: [] });
    const response = await postJson(handle, '/v1/audit/events', handle.getToken(), {
      events: [{ ...makeDraft(1), id: '' }],
    });
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ error: { code: 'BM_INVALID_AUDIT_EVENT' } });
    expect(handle.audit.count()).toBe(0);
  });

  it('strips extra fields from HTTP-submitted events', async () => {
    const { handle } = await start({ modules: [] });
    const canary = 'BM_CANARY_HTTP_RAW_ARGS';
    const base = makeDraft(1);
    const evil = {
      ...base,
      extra: canary,
      action: {
        ...base.action,
        raw: { ...base.action?.raw, args: canary },
      },
    };
    const response = await postJson(handle, '/v1/audit/events', handle.getToken(), {
      events: [evil],
    });
    expect(response.status).toBe(201);
    const stored = handle.audit.lastEvent();
    expect(JSON.stringify(stored)).not.toContain(canary);
    expect(stored?.action?.raw).toEqual(base.action?.raw);
  });

  it('AC-AU-2: no HTTP route can delete or modify audit events', async () => {
    const { handle } = await start({ modules: [] });
    const token = handle.getToken();
    await postJson(handle, '/v1/audit/events', token, {
      events: [makeDraft(1), makeDraft(2)],
    });
    expect(handle.router.list().some((route) => route.method === 'DELETE')).toBe(false);
    for (const method of ['DELETE', 'PUT', 'PATCH']) {
      const response = await fetch(`${handle.baseUrl}/v1/audit/events`, {
        method,
        headers: authHeaders(token),
      });
      expect(response.status, method).toBe(405);
    }
    expect((await getJson(handle, '/v1/audit/events/1', token)).status).toBe(404);
    expect(handle.audit.count()).toBe(2);
    expect(handle.audit.verifyChain().ok).toBe(true);
  });

  it('returns 404 BM_NO_SNAPSHOT before any snapshot is issued', async () => {
    const { handle } = await start({ modules: [] });
    const response = await getJson(handle, '/v1/policy/snapshot', handle.getToken());
    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ error: { code: 'BM_NO_SNAPSHOT' } });
  });
});

describe('bmd policy snapshot routes', () => {
  it('signs snapshots with the device HMAC key and increments version monotonically', async () => {
    const { handle, dataDir } = await start({ modules: [] });
    const token = handle.getToken();
    const created = await postJson(handle, '/v1/policy/snapshot', token, {
      rules: [{ id: 'g1', kind: 'guard', params: { level: 0 } }],
      defaults: { unknownTool: 'deny' },
      ttlSeconds: 120,
    });
    expect(created.status).toBe(201);
    const snapshot = created.body as PolicySnapshot;
    expect(snapshot.version).toBe(1);
    expect(snapshot.signature).toMatch(/^hmac-sha256:[0-9a-f]{64}$/);
    expect(snapshot.body).toMatchObject({ defaults: { unknownTool: 'deny', degraded: 'deny' } });
    const keys = loadDeviceKeys(dataDir);
    expect(keys).toBeDefined();
    expect(verifySnapshot(snapshot, hmacKeyBytes(keys!))).toEqual({ valid: true });
    const fetched = await getJson(handle, '/v1/policy/snapshot', token);
    expect(fetched.status).toBe(200);
    expect(fetched.body).toEqual(snapshot);
    const second = await postJson(handle, '/v1/policy/snapshot', token, { rules: [] });
    expect(second.status).toBe(201);
    expect((second.body as PolicySnapshot).version).toBe(2);
    expect((second.body as PolicySnapshot).signature).not.toBe(snapshot.signature);
    expect((await getJson(handle, '/v1/policy/snapshot', token)).body).toEqual(second.body);
  });

  it('rejects invalid snapshot requests with 400', async () => {
    const { handle } = await start({ modules: [] });
    const token = handle.getToken();
    const noRules = await postJson(handle, '/v1/policy/snapshot', token, {});
    expect(noRules.status).toBe(400);
    const badDefaults = await postJson(handle, '/v1/policy/snapshot', token, {
      rules: [],
      defaults: { unknownTool: 'maybe' },
    });
    expect(badDefaults.status).toBe(400);
    expect(badDefaults.body).toMatchObject({ error: { code: 'BM_INVALID_POLICY' } });
    const badTtl = await postJson(handle, '/v1/policy/snapshot', token, {
      rules: [],
      ttlSeconds: -1,
    });
    expect(badTtl.status).toBe(400);
  });
});

describe('bmd token rotation and timers', () => {
  it('rotates the Bearer token in runtime.json and invalidates the old token', async () => {
    const { handle, dataDir } = await start({ modules: [], tokenTtlMs: 30 });
    const oldToken = handle.getToken();
    expect(readRuntime(dataDir)?.token).toBe(oldToken);
    await waitFor(() => readRuntime(dataDir)?.token !== oldToken);
    const newToken = readRuntime(dataDir)?.token ?? '';
    expect(newToken).not.toBe(oldToken);
    expect(newToken).toBe(handle.getToken());
    expect(readRuntime(dataDir)?.port).toBe(handle.port);
    const oldResponse = await getJson(handle, '/v1/health', oldToken);
    expect(oldResponse.status).toBe(401);
    const newResponse = await getJson(handle, '/v1/health', newToken);
    expect(newResponse.status).toBe(200);
    await handle.stop();
    expect(existsSync(runtimeFilePath(dataDir))).toBe(false);
  });

  it('writes daily anchors locally and to the configured mirror directory', async () => {
    const root = tempDir('bm-anchor-timer-');
    roots.push(root);
    const dataDir = join(root, 'data');
    const mirrorDir = join(root, 'mirror');
    const handle = await startDaemon({
      dataDir,
      log: silentLog,
      modules: [],
      anchorIntervalMs: 25,
      anchorMirrorDir: mirrorDir,
    });
    handles.push(handle);
    await postJson(handle, '/v1/audit/events', handle.getToken(), { events: [makeDraft(1)] });
    await waitFor(() => handle.audit.listAnchors().length > 0);
    await waitFor(() => existsSync(join(mirrorDir, 'anchors.jsonl')));
    const anchors = handle.audit.listAnchors();
    expect(anchors.length).toBeGreaterThan(0);
    expect(anchors[anchors.length - 1]?.reason).toBe('daily');
    expect(handle.audit.verifyChain().ok).toBe(true);
    const mirrorLines = readFileSync(join(mirrorDir, 'anchors.jsonl'), 'utf8').trim().split('\n');
    expect(mirrorLines.length).toBeGreaterThan(0);
    expect(JSON.parse(mirrorLines[0] ?? '')).toMatchObject({ formatVersion: 1, reason: 'daily' });
  });
});

describe('bmd shutdown', () => {
  it('removes runtime.json, closes the server and is idempotent', async () => {
    const { handle, dataDir } = await start({ modules: [] });
    const token = handle.getToken();
    expect(readRuntime(dataDir)?.token).toBe(token);
    await handle.stop();
    expect(existsSync(runtimeFilePath(dataDir))).toBe(false);
    await expect(
      fetch(`${handle.baseUrl}/v1/health`, { headers: authHeaders(token) }),
    ).rejects.toThrow();
    await handle.stop();
    expect(existsSync(runtimeFilePath(dataDir))).toBe(false);
    const store = new AuditStore(databaseFilePath(dataDir), { readOnly: true });
    try {
      expect(store.verifyChain().ok).toBe(true);
    } finally {
      store.close();
    }
  });
});
