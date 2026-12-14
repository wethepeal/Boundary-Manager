import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioApi } from '../server/api.mjs';

const roots: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function startApi(): Promise<{
  readonly baseUrl: string;
  readonly configPath: string;
  readonly dataDir: string;
}> {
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
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    void api.handle(req, res, url).then((handled) => {
      if (!handled) {
        res.writeHead(404).end();
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return { baseUrl: `http://127.0.0.1:${port}`, configPath, dataDir };
}

async function postJson(
  url: string,
  body: unknown,
): Promise<{ readonly status: number; readonly body: any }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text === '' ? undefined : JSON.parse(text) };
}

describe('Studio 本机 API', () => {
  it('AC-G-8：加 shell 条目需二次确认，确认后更新配置并写 admin 审计', async () => {
    const { baseUrl, dataDir } = await startApi();
    const first = await postJson(`${baseUrl}/api/guard/allowlist`, {
      exePath: 'C:/Windows/System32/pwsh.exe',
    });
    expect(first.status).toBe(409);
    expect(first.body.error.code).toBe('BM_SHELL_CONFIRM_REQUIRED');

    const confirmed = await postJson(`${baseUrl}/api/guard/allowlist`, {
      exePath: 'C:/Windows/System32/pwsh.exe',
      confirmShell: true,
    });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.config.guard.execAllowlist[0]).toMatchObject({
      exePath: 'C:/Windows/System32/pwsh.exe',
      isShell: true,
      shellConfirmed: true,
    });
    expect(confirmed.body.adminEvent.kind).toBe('admin');
    const { AuditStore, databaseFilePath } = await import('@boundary-manager/daemon');
    const store = new AuditStore(databaseFilePath(dataDir), { readOnly: true });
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
