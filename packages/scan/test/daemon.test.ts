import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { daemonModules, startDaemon, type DaemonHandle } from '@boundary-manager/daemon';
import { createScanDaemonModule, type ScanDaemonModuleLike } from '../src/daemon.js';
import type { ScanProjectOptions, ScanReport } from '../src/index.js';
import { cleanupTempRoots, tempDir, writeFile } from './helpers.js';

const TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';
const handles: DaemonHandle[] = [];

afterEach(async () => {
  for (const handle of handles.splice(0)) {
    try {
      await handle.stop();
    } catch {
      // ignore
    }
  }
  cleanupTempRoots();
});

async function startScanDaemon(
  module: ScanDaemonModuleLike,
  dataDir: string,
): Promise<DaemonHandle> {
  const handle = await startDaemon({
    dataDir,
    modules: [module],
    log: () => {},
  });
  handles.push(handle);
  return handle;
}

async function call(
  handle: DaemonHandle,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${handle.baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${handle.getToken()}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text === '' ? undefined : JSON.parse(text) };
}

async function waitForRun(
  handle: DaemonHandle,
  id: string,
  timeoutMs = 5000,
): Promise<{ status: number; body: any }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const reply = await call(handle, 'GET', `/v1/scan/runs/${id}`);
    if (reply.body?.run?.status !== 'running') return reply;
    if (Date.now() > deadline) throw new Error('等待扫描任务超时');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('scan 守护进程模块（/v1/scan/*）', () => {
  it('默认 daemonModules 已注册 scan 模块', () => {
    expect(daemonModules.some((module) => module.id === 'scan')).toBe(true);
  });

  it('状态/配置校验与持久化：排除项缺 reason 被拒绝，合法配置写入 scan-config.json', async () => {
    const dataDir = tempDir('bm-scan-daemon-data-');
    const handle = await startScanDaemon(createScanDaemonModule(), dataDir);
    const status = await call(handle, 'GET', '/v1/scan/status');
    expect(status.status).toBe(200);
    expect(status.body).toMatchObject({ ok: true, module: 'scan', rulesVersion: 'v1' });
    expect(status.body.ruleCount).toBeGreaterThanOrEqual(20);
    expect(status.body.features).toEqual({ scan: false });

    const invalid = await call(handle, 'PUT', '/v1/scan/config', {
      config: { mode: 'blacklist', exclude: [{ path: 'dist/' }] },
      features: { scan: true },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('BM_SCAN_EXCLUSION_REASON_REQUIRED');
    expect(invalid.body.issues[0].path).toBe('scan.exclude[0].reason');

    const valid = await call(handle, 'PUT', '/v1/scan/config', {
      config: {
        mode: 'blacklist',
        exclude: [{ path: 'dist/', reason: '构建产物，不审阅' }],
        minLevel: 'L2',
      },
      features: { scan: true },
    });
    expect(valid.status).toBe(200);
    expect(valid.body.features.scan).toBe(true);
    expect(existsSync(join(dataDir, 'scan-config.json'))).toBe(true);
    const persisted = JSON.parse(readFileSync(join(dataDir, 'scan-config.json'), 'utf8'));
    expect(persisted.config.exclude[0].reason).toBe('构建产物，不审阅');

    // 未认证请求仍被宿主拒绝。
    const unauthorized = await fetch(`${handle.baseUrl}/v1/scan/status`);
    expect(unauthorized.status).toBe(401);
  });

  it('异步扫描运行、进度/报告默认脱敏、报告三种格式与列表', async () => {
    const dataDir = tempDir('bm-scan-daemon-data-');
    const scanRoot = tempDir('bm-scan-daemon-target-');
    writeFile(scanRoot, 'src/config.ts', `export const token = "${TOKEN}";\n`);
    const handle = await startScanDaemon(createScanDaemonModule(), dataDir);

    const created = await call(handle, 'POST', '/v1/scan/runs', {
      path: scanRoot,
      config: { minLevel: 'L0' },
    });
    expect(created.status).toBe(201);
    const id = created.body.run.id as string;
    expect(id).toMatch(/^scan-/);
    const finished = await waitForRun(handle, id);
    expect(finished.body.run.status).toBe('completed');
    const report = finished.body.run.report;
    expect(report.showSecrets).toBe(false);
    expect(report.findings.some((finding: any) => finding.ruleId === 'github-token')).toBe(true);
    expect(JSON.stringify(finished.body)).not.toContain(TOKEN);
    expect(finished.body.run.summary.byLevel.L4).toBeGreaterThanOrEqual(1);

    const md = await call(handle, 'POST', `/v1/scan/runs/${id}/report`, { format: 'md' });
    expect(md.status).toBe(200);
    expect(md.body.content).toContain('# Boundary Manager 脱敏扫描报告');
    expect(md.body.content).not.toContain(TOKEN);
    const sarif = await call(handle, 'POST', `/v1/scan/runs/${id}/report`, { format: 'sarif' });
    expect(sarif.status).toBe(200);
    const sarifJson = JSON.parse(sarif.body.content);
    expect(sarifJson.version).toBe('2.1.0');
    expect(JSON.stringify(sarifJson)).not.toContain(TOKEN);
    const json = await call(handle, 'POST', `/v1/scan/runs/${id}/report`, { format: 'json' });
    expect(JSON.parse(json.body.content).showSecrets).toBe(false);
    const badFormat = await call(handle, 'POST', `/v1/scan/runs/${id}/report`, { format: 'xml' });
    expect(badFormat.status).toBe(400);

    const list = await call(handle, 'GET', '/v1/scan/runs');
    expect(list.body.runs.some((run: any) => run.id === id)).toBe(true);
    const badId = await call(handle, 'GET', '/v1/scan/runs/scan-missing');
    expect(badId.status).toBe(404);
  });

  it('showSecrets 需要显式确认并写入审计（scan.show-secrets + scan.run），审计不含明文', async () => {
    const dataDir = tempDir('bm-scan-daemon-data-');
    const scanRoot = tempDir('bm-scan-daemon-target-');
    writeFile(scanRoot, 'src/config.ts', `export const token = "${TOKEN}";\n`);
    const handle = await startScanDaemon(createScanDaemonModule(), dataDir);

    const refused = await call(handle, 'POST', '/v1/scan/runs', {
      path: scanRoot,
      showSecrets: true,
    });
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('BM_SCAN_CONFIRM_REQUIRED');

    const created = await call(handle, 'POST', '/v1/scan/runs', {
      path: scanRoot,
      showSecrets: true,
      confirmShowSecrets: true,
    });
    expect(created.status).toBe(201);
    const finished = await waitForRun(handle, created.body.run.id);
    expect(finished.body.run.report.showSecrets).toBe(true);
    expect(finished.body.run.report.findings.some((finding: any) => finding.value === TOKEN)).toBe(
      true,
    );

    const events = handle.audit.tailEvents(50);
    const showEvent = events.find((event) => event.decision?.ruleId === 'scan.show-secrets');
    expect(showEvent).toBeDefined();
    expect(showEvent?.kind).toBe('scan');
    const runEvent = events.find((event) => event.decision?.ruleId === 'scan.run');
    expect(runEvent).toBeDefined();
    expect(runEvent?.decision?.reason).toContain('showSecrets=true');
    for (const event of events) {
      expect(JSON.stringify(event)).not.toContain(TOKEN);
    }
  });

  it('运行中的扫描可取消（POST /v1/scan/runs/:id/cancel）', async () => {
    const dataDir = tempDir('bm-scan-daemon-data-');
    const scanRoot = tempDir('bm-scan-daemon-target-');
    writeFile(scanRoot, 'src/config.ts', 'export const n = 1;\n');
    let startedOptions: ScanProjectOptions | undefined;
    const module = createScanDaemonModule({
      scanImpl: (options) =>
        new Promise<ScanReport>((_resolve, reject) => {
          startedOptions = options;
          options.signal?.addEventListener('abort', () => {
            reject(new Error('BM_SCAN_ABORTED'));
          });
        }),
    });
    const handle = await startScanDaemon(module, dataDir);
    const created = await call(handle, 'POST', '/v1/scan/runs', { path: scanRoot });
    expect(created.status).toBe(201);
    const id = created.body.run.id as string;
    expect(created.body.run.status).toBe('running');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(startedOptions?.signal?.aborted).toBe(false);
    const cancelled = await call(handle, 'POST', `/v1/scan/runs/${id}/cancel`);
    expect(cancelled.status).toBe(202);
    const finished = await waitForRun(handle, id);
    expect(finished.body.run.status).toBe('cancelled');
    expect(startedOptions?.signal?.aborted).toBe(true);
    const notReady = await call(handle, 'POST', `/v1/scan/runs/${id}/report`, { format: 'json' });
    expect(notReady.status).toBe(409);
  });

  it('POST /v1/scan/audit 由模块追加审计事件（供 CLI 走 daemon 时使用）', async () => {
    const dataDir = tempDir('bm-scan-daemon-data-');
    const handle = await startScanDaemon(createScanDaemonModule(), dataDir);
    const created = await call(handle, 'POST', '/v1/scan/audit', {
      id: 'scan-cli-audit-test',
      ts: new Date().toISOString(),
      kind: 'scan',
      decision: { kind: 'pass', ruleId: 'scan.show-secrets', reason: 'CLI 显式开启 showSecrets' },
    });
    expect(created.status).toBe(201);
    const events = handle.audit.tailEvents(10);
    expect(events.some((event) => event.id === 'scan-cli-audit-test')).toBe(true);
  });
});
