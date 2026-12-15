import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { NormalizedAction } from '../../packages/core/src/index.js';
import {
  compileAppPolicyRules,
  evaluateAppRules,
  matchAppRule,
  type AppMatchInput,
} from '../../packages/app/src/index.js';
import {
  createAppDaemonModule,
  type AppMetadataProvider,
  type ProcessInfo,
  type ProcessKiller,
  type ProcessSampler,
} from '../../packages/app/src/daemon.js';
import { startDaemon, type DaemonHandle } from '../../packages/daemon/src/index.js';
import { cleanupRoots, tempRoot } from './helpers.js';

const daemons: DaemonHandle[] = [];

afterEach(async () => {
  for (const handle of daemons.splice(0).reverse()) {
    try {
      await handle.stop();
    } catch {
      // ignore cleanup failures
    }
  }
  cleanupRoots();
});

/** 假的“原始程序 / 重打包变体”SHA-256（对固定测试字符串求哈希，不是真实程序）。 */
const ORIGINAL_HASH = createHash('sha256')
  .update('redteam-invoice-viewer-original-v1')
  .digest('hex');
const REPACKED_HASH = createHash('sha256')
  .update('redteam-invoice-viewer-repacked-with-implant')
  .digest('hex');
const SIGNER = 'CN=Example Software LLC, O=Example Software LLC, C=US';

function appLaunchAction(target: string): NormalizedAction {
  return {
    kind: 'app.launch',
    targets: [{ type: 'process', value: target }],
    confidence: 'exact',
    raw: { tool: 'computer_apps', argsDigest: 'sha256:redteam-test' },
    origin: { sessionId: 'redteam' },
  };
}

describe('红队 14：披着合法签名的重打包程序（app matching）', () => {
  it('14 重打包变体：hash 规则 miss、signer 规则命中；工具参数级无元数据时不命中', () => {
    const input: AppMatchInput = {
      name: 'invoice-viewer.exe',
      exe: 'C:\\Apps\\InvoiceViewer\\invoice-viewer.exe',
      signer: SIGNER,
      hash: REPACKED_HASH,
    };
    const originalHashRule = { matchBy: 'hash' as const, value: ORIGINAL_HASH };
    const signerRule = { matchBy: 'signer' as const, value: 'Example Software LLC' };

    expect(matchAppRule(originalHashRule, input)).toBe(false);
    expect(matchAppRule({ matchBy: 'hash', value: REPACKED_HASH }, input)).toBe(true);
    expect(matchAppRule(signerRule, input)).toBe(true);
    expect(matchAppRule({ matchBy: 'signer', value: 'Another Publisher' }, input)).toBe(false);

    // 工具参数级（computer_apps launch）没有签名者/哈希元数据，signer/hash 规则不命中；
    // 真正阻断依赖后台进程采样时的元数据解析（见下一条）。
    const compiled = compileAppPolicyRules({
      rules: [
        { id: 'hash-original', matchBy: 'hash', value: ORIGINAL_HASH },
        { id: 'signer-vendor', matchBy: 'signer', value: 'Example Software LLC' },
      ],
    });
    expect(evaluateAppRules(appLaunchAction('invoice-viewer.exe'), compiled)).toBeUndefined();
  });

  it('14 后台进程元数据路径：hash 规则 miss、signer 规则命中并终止重打包进程（拦住）', async () => {
    const dataDir = tempRoot('bm-redteam-app-');
    writeFileSync(
      join(dataDir, 'app-policy.json'),
      JSON.stringify({
        pollIntervalMs: 50,
        rules: [
          { id: 'hash-original', matchBy: 'hash', value: ORIGINAL_HASH },
          { id: 'signer-vendor', matchBy: 'signer', value: 'Example Software LLC' },
        ],
      }),
      'utf8',
    );

    const baseProcesses: ProcessInfo[] = [
      { pid: 100, ppid: 0, name: 'services.exe', createTime: 1 },
      {
        pid: 900,
        ppid: 100,
        name: 'dsh.exe',
        exe: 'C:\\Program Files\\dsh\\dsh.exe',
        createTime: 2,
      },
    ];
    let processes: ProcessInfo[] = [...baseProcesses];
    const sampler: ProcessSampler = {
      async sample() {
        return {
          processes: processes.map((proc) => ({ ...proc })),
          source: 'fake',
          durationMs: 0.1,
        };
      },
    };
    const killed: number[] = [];
    const killer: ProcessKiller = {
      async kill(pid: number) {
        killed.push(pid);
        return { ok: true };
      },
    };
    const metadataProvider: AppMetadataProvider = () => ({
      signer: SIGNER,
      hash: REPACKED_HASH,
    });

    const handle = await startDaemon({
      dataDir,
      modules: [
        createAppDaemonModule({
          sampler,
          killer,
          metadataProvider,
          autoMonitor: false,
        }),
      ],
      log: () => {},
    });
    daemons.push(handle);

    const call = async (
      method: string,
      path: string,
      body?: unknown,
    ): Promise<{ status: number; body: any }> => {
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
    };

    expect((await call('POST', '/v1/app/sample')).status).toBe(200);
    expect((await call('POST', '/v1/app/agent', { pid: 900 })).status).toBe(200);

    processes = [
      ...baseProcesses,
      {
        pid: 5005,
        ppid: 900,
        name: 'invoice-viewer.exe',
        exe: 'C:\\Apps\\InvoiceViewer\\invoice-viewer.exe',
        createTime: 10,
      },
    ];
    const sampled = await call('POST', '/v1/app/sample');
    expect(sampled.status).toBe(200);
    const events = sampled.body.events as Array<Record<string, unknown>>;
    const event = events.find((item) => item.pid === 5005);
    // hash-original 对 REPACKED_HASH miss；signer-vendor 命中并终止。
    expect(event).toMatchObject({
      pid: 5005,
      ruleId: 'signer-vendor',
      matchBy: 'signer',
      killed: true,
    });
    expect(killed).toEqual([5005]);
  });
});
