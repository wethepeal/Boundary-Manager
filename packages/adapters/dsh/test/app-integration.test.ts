import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PolicySnapshot } from '@boundary-manager/core';
import { evaluate, signSnapshot } from '@boundary-manager/policy';
import { hmacKeyBytes, loadDeviceKeys, startDaemon } from '@boundary-manager/daemon';
import {
  createAppDaemonModule,
  type ProcessInfo,
  type ProcessKillOutcome,
  type ProcessKiller,
  type ProcessSampler,
} from '@boundary-manager/app/daemon';
import { validateAppPolicy, type AppPolicyConfig } from '@boundary-manager/app';
import {
  ShieldRuntime,
  compileBoundaryPolicy,
  normalizeDshTool,
  resolveBoundaryConfig,
  validateBoundaryConfig,
  type BoundaryConfig,
} from '../src/index.js';
import { apply } from '../src/plugin.js';

const KEY = Buffer.from('m4-app-integration-test-device-key', 'utf8');

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    try {
      await cleanup();
    } catch {
      // ignore
    }
  }
});

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => {
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function appPolicy(): AppPolicyConfig {
  return {
    monitor: true,
    pollIntervalMs: 2000,
    rules: [
      { id: 'app-notepad', matchBy: 'exe', value: 'notepad.exe' },
      { id: 'app-chrome', matchBy: 'name', value: 'Google Chrome' },
      { id: 'app-launch-allowed', matchBy: 'exe', value: 'mspaint.exe', blockLaunch: false },
    ],
  };
}

function config(overrides: Partial<BoundaryConfig> = {}): BoundaryConfig {
  return {
    version: 1,
    profile: 'm4-app',
    target: 'dsh',
    guard: {
      defaults: { unmatched: 'allow', degradedMode: 'allow' },
      rules: [{ id: 'secret', path: 'D:/secret', level: 0 }],
      execAllowlist: [],
    },
    net: {
      mode: 'blacklist',
      rules: [{ id: 'net-evil', pattern: 'evil.example', mode: 'black', kind: 'host' }],
    },
    app: appPolicy(),
    features: {
      guard: true,
      net: true,
      app: true,
      vault: false,
      twoFactor: false,
      scan: false,
    },
    ...overrides,
  };
}

function signedSnapshot(cfg: BoundaryConfig, key: typeof KEY = KEY): PolicySnapshot {
  return signSnapshot(compileBoundaryPolicy(cfg).body, key, {
    version: 1,
    issuedAt: '2026-12-15T00:00:00.000Z',
    expiresAt: '2099-01-01T00:00:00.000Z',
  });
}

function computerAppsLaunch(query: string) {
  return normalizeDshTool(
    'computer_apps',
    { action: 'launch', query, wait_ms: 5000 },
    { sessionId: 's-app', cwd: 'D:/work' },
  )[0]!;
}

describe('M4 软件禁用规则接入 adapter-dsh', () => {
  it('配置模型接受 app 段与 features.app=true；非法 app 复用 validateAppPolicy', () => {
    const valid = config();
    expect(validateBoundaryConfig(valid)).toEqual([]);
    const resolved = resolveBoundaryConfig(valid);
    expect(resolved.features.app).toBe(true);
    expect(resolved.app).toEqual(appPolicy());

    const invalidApp = { pollIntervalMs: 1, rules: [{ value: '', matchBy: 'nope' }] };
    const issues = validateBoundaryConfig({ ...valid, app: invalidApp });
    for (const issue of validateAppPolicy(invalidApp)) {
      expect(issues).toContainEqual(issue);
    }
    expect(issues.map((issue) => issue.path)).toContain('app.pollIntervalMs');
  });

  it('features.app=true 时编译出 app 规则，与 guard / net 规则共存', () => {
    const compiled = compileBoundaryPolicy(config());
    const kinds = compiled.body.rules.map((rule) => rule.kind);
    expect(kinds).toContain('guard');
    expect(kinds).toContain('net');
    expect(kinds).toContain('app');
    expect(
      compiled.body.rules.filter((rule) => rule.kind === 'app').map((rule) => rule.id),
    ).toEqual(['app-policy-settings', 'app-notepad', 'app-chrome', 'app-launch-allowed']);
    expect(compiled.policyInput.rules).toEqual(compiled.body.rules);
  });

  it('最小联调：配置 → 编译 → 签名快照 → evaluate(computer_apps launch) 得 deny，其他规则照常生效', () => {
    const snapshot = signedSnapshot(config());
    const launch = computerAppsLaunch('notepad.exe');
    expect(launch).toMatchObject({
      kind: 'app.launch',
      confidence: 'exact',
      targets: [{ type: 'process', value: 'notepad.exe' }],
    });
    const result = evaluate(snapshot, launch);
    expect(result.decision.kind).toBe('deny');
    expect(result.decision.ruleId).toBe('app-notepad');
    expect(result.decision.code).toBe('BM_APP_DISABLED');
    expect(result.decision.reason).toContain('notepad.exe');

    const byName = evaluate(snapshot, computerAppsLaunch('Google Chrome'));
    expect(byName.decision.kind).toBe('deny');
    expect(byName.decision.ruleId).toBe('app-chrome');

    const allowedByRule = evaluate(snapshot, computerAppsLaunch('mspaint.exe'));
    expect(allowedByRule.decision.kind).toBe('pass');

    // 同快照中 guard 与 net 规则仍生效（三个模块共存）
    const netDenied = evaluate(
      snapshot,
      normalizeDshTool('web_fetch', { url: 'https://evil.example/x' }, { sessionId: 's-app' })[0]!,
    );
    expect(netDenied.decision).toMatchObject({ kind: 'deny', ruleId: 'net-evil' });
    const guardDenied = evaluate(
      snapshot,
      normalizeDshTool(
        'read',
        { file_path: 'D:/secret/a.txt' },
        {
          sessionId: 's-app',
          cwd: 'D:/work',
          resolvePath: (value) => value.replace(/\\/g, '/').toLowerCase(),
        },
      )[0]!,
    );
    expect(guardDenied.decision.kind).toBe('deny');
    expect(guardDenied.decision.ruleId).toBe('secret');
  });

  it('features.app=false 时快照不含 app 规则，computer_apps launch 不被拦截', () => {
    const disabled = config({
      features: { ...config().features, app: false },
    });
    const compiled = compileBoundaryPolicy(disabled);
    expect(compiled.body.rules.some((rule) => rule.kind === 'app')).toBe(false);
    const result = evaluate(signedSnapshot(disabled), computerAppsLaunch('notepad.exe'));
    expect(result.decision.kind).toBe('pass');
  });

  it('computer_apps 非 launch 动作映射为 app.attach；Start-Process / start 命令推断为 app.launch', () => {
    const find = normalizeDshTool(
      'computer_apps',
      { action: 'find', query: 'notepad' },
      { sessionId: 's-app' },
    );
    expect(find[0]).toMatchObject({
      kind: 'app.attach',
      targets: [{ type: 'process', value: 'notepad' }],
    });
    const snapshot = signedSnapshot(config());
    expect(evaluate(snapshot, find[0]!).decision.kind).toBe('deny');

    const startProcess = normalizeDshTool(
      'pwsh',
      { command: 'Start-Process -FilePath "C:\\Windows\\System32\\notepad.exe"' },
      { sessionId: 's-app', cwd: 'D:/work' },
    );
    const launchAction = startProcess.find((item) => item.kind === 'app.launch');
    expect(launchAction).toMatchObject({
      kind: 'app.launch',
      confidence: 'inferred',
    });
    expect(launchAction?.targets[0]?.value.toLowerCase()).toContain('notepad.exe');
    const inferred = evaluate(snapshot, launchAction!);
    expect(inferred.decision).toMatchObject({ kind: 'deny', ruleId: 'app-notepad' });

    const cmdStart = normalizeDshTool(
      'bash',
      { command: 'start notepad.exe' },
      { sessionId: 's-app', cwd: 'D:/work' },
    );
    expect(cmdStart.some((item) => item.kind === 'app.launch')).toBe(true);
  });

  it('插件 evaluate（ShieldRuntime）：guard / net / app 模块共存，computer_apps launch 被 deny', () => {
    const runtime = new ShieldRuntime({ snapshot: signedSnapshot(config()), deviceKey: KEY });
    expect(runtime.isVerified).toBe(true);
    const appResult = runtime.evaluateToolCall(
      'computer_apps',
      { action: 'launch', query: 'notepad.exe', wait_ms: 5000 },
      { sessionId: 's-plugin', cwd: 'D:/work' },
    );
    expect(appResult.evaluation?.decision).toMatchObject({
      kind: 'deny',
      ruleId: 'app-notepad',
      code: 'BM_APP_DISABLED',
    });
    // net 模块也必须在插件运行时注册（否则含 net 规则的快照会因模块缺失 fail-closed）
    const netResult = runtime.evaluateToolCall(
      'web_fetch',
      { url: 'https://evil.example/x' },
      { sessionId: 's-plugin', cwd: 'D:/work' },
    );
    expect(netResult.evaluation?.decision).toMatchObject({ kind: 'deny', ruleId: 'net-evil' });
  });
});

class FakeCtx {
  readonly handlers = new Map<string, Array<(...args: any[]) => any>>();
  readonly guards: Array<(exec: any) => unknown> = [];
  readonly disposers: Array<() => void> = [];
  readonly warnings: string[] = [];
  readonly cancelCalls: Array<{ sessionId: string; cause: unknown }> = [];
  cwd = 'D:/work';

  readonly tools = {
    guard: (handler: (exec: any) => unknown) => {
      this.guards.push(handler);
      return () => {};
    },
  };

  on(event: string, handler: (...args: any[]) => any): unknown {
    const list = this.handlers.get(event) ?? [];
    list.push(handler);
    this.handlers.set(event, list);
    return () => {};
  }

  effect(callback: () => () => void): unknown {
    this.disposers.push(callback());
    return () => {};
  }

  get(name: string): unknown {
    if (name === 'workingDirectory') return { get: () => this.cwd };
    if (name === 'agents') {
      return {
        get: (id: string) => ({
          cancel: (cause: unknown) => this.cancelCalls.push({ sessionId: id, cause }),
        }),
      };
    }
    return undefined;
  }

  readonly logger = {
    warn: (...args: unknown[]) => this.warnings.push(args.map(String).join(' ')),
  };

  async run(event: string, ...args: any[]): Promise<any[]> {
    const results: any[] = [];
    for (const handler of this.handlers.get(event) ?? []) {
      results.push(await handler(...args));
    }
    return results;
  }

  close(): void {
    for (const dispose of this.disposers) dispose();
  }
}

describe('M4 插件拦截（计算机应用工具）与后台进程中断联动', () => {
  it('AC-A-1：computer_apps launch 经插件 pre-execute 被 deny，下一步不被执行', async () => {
    const dataDir = tempRoot('bm-app-plugin-');
    writeFileSync(
      join(dataDir, 'device-key.json'),
      JSON.stringify({ hmacKey: KEY.toString('base64') }),
      'utf8',
    );
    const ctx = new FakeCtx();
    apply(ctx as never, {
      dataDir,
      snapshot: signedSnapshot(config()),
      healthIntervalMs: 60000,
    });
    cleanups.push(() => ctx.close());
    let nextCalled = false;
    const exec = {
      name: 'computer_apps',
      arguments: { action: 'launch', query: 'notepad.exe', wait_ms: 5000 },
      agent: { id: 's1', session: { id: 's1' } },
    };
    const results = await ctx.run('tools/pre-execute', exec, () => {
      nextCalled = true;
      return Promise.resolve({ kind: 'allow' });
    });
    expect(results[0]).toMatchObject({
      kind: 'deny',
      info: { name: 'BoundaryManagerGuardError', code: 'BM_APP_DISABLED' },
    });
    expect((results[0] as { reason?: string }).reason).toContain('app-notepad');
    expect(nextCalled).toBe(false);
    const guarded = ctx.guards[0]?.(exec) as { info?: { code?: string } } | undefined;
    expect(guarded?.info?.code).toBe('BM_APP_DISABLED');
  });

  it('后台进程命中禁用表 → 守护进程终止并入队中断 → 插件取消活跃会话', async () => {
    const dataDir = tempRoot('bm-app-interrupt-');
    writeFileSync(
      join(dataDir, 'app-policy.json'),
      JSON.stringify({
        monitor: true,
        pollIntervalMs: 50,
        rules: [{ id: 'app-notepad', matchBy: 'exe', value: 'notepad.exe' }],
      }),
      'utf8',
    );
    const baseProcesses: ProcessInfo[] = [
      { pid: 100, ppid: 0, name: 'services.exe', createTime: 1 },
      { pid: process.pid, ppid: 100, name: 'node.exe', createTime: 2 },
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
      async kill(pid: number): Promise<ProcessKillOutcome> {
        killed.push(pid);
        return { ok: true };
      },
    };
    const handle = await startDaemon({
      dataDir,
      modules: [createAppDaemonModule({ sampler, killer })],
      log: () => {},
    });
    cleanups.push(async () => {
      await handle.stop();
    });

    const keys = loadDeviceKeys(dataDir);
    expect(keys).toBeDefined();
    const deviceKey = hmacKeyBytes(keys!);
    const snapshot = signSnapshot(compileBoundaryPolicy(config()).body, deviceKey, {
      version: 1,
      issuedAt: '2026-12-15T00:00:00.000Z',
      expiresAt: '2099-01-01T00:00:00.000Z',
    });
    const ctx = new FakeCtx();
    apply(ctx as never, { dataDir, snapshot, healthIntervalMs: 30 });
    cleanups.push(() => ctx.close());

    // 触发一次工具调用：插件会把当前会话活跃状态上报给 daemon
    await ctx.run(
      'tools/pre-execute',
      {
        name: 'read',
        arguments: { file_path: 'D:/work/a.txt' },
        agent: { id: 's-interrupt', session: { id: 's-interrupt' } },
      },
      () => Promise.resolve({ kind: 'allow' }),
    );
    // 等待插件注册 agent 进程与小段会话窗口
    await new Promise((resolve) => setTimeout(resolve, 150));

    processes = [
      ...baseProcesses,
      {
        pid: 5000,
        ppid: process.pid,
        name: 'notepad.exe',
        exe: 'C:\\Windows\\System32\\notepad.exe',
        createTime: 3,
      },
    ];
    const startedAt = Date.now();
    for (;;) {
      if (ctx.cancelCalls.length > 0) break;
      if (Date.now() - startedAt > 2500) throw new Error('等待插件取消会话超时');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(killed).toEqual([5000]);
    expect(ctx.cancelCalls[0]?.sessionId).toBe('s-interrupt');
    expect(ctx.cancelCalls[0]?.cause).toMatchObject({
      kind: 'hook',
      reason: expect.stringContaining('app-notepad'),
    });
    const alerts = handle.audit
      .listEvents({ limit: 100 })
      .filter((event) => event.kind === 'alert');
    expect(alerts[0]?.decision).toMatchObject({ kind: 'interrupt', ruleId: 'app-notepad' });
    expect(alerts[0]?.decision?.reason).toContain('pid=5000');
  });
});
