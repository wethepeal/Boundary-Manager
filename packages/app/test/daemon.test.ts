import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it } from 'vitest';
import { daemonModules, startDaemon, type DaemonHandle } from '@boundary-manager/daemon';
import {
  createAppDaemonModule,
  type AppMetadataProvider,
  type ProcessInfo,
  type ProcessKillOutcome,
  type ProcessKiller,
  type ProcessSample,
  type ProcessSampler,
} from '../src/daemon.js';
import type { AppPolicyConfig } from '../src/index.js';

class FakeSampler implements ProcessSampler {
  processes: ProcessInfo[] = [];
  samples = 0;

  async sample(): Promise<ProcessSample> {
    this.samples += 1;
    return {
      processes: this.processes.map((proc) => ({ ...proc })),
      source: 'fake',
      durationMs: 0.1,
    };
  }
}

class FakeKiller implements ProcessKiller {
  readonly killed: number[] = [];
  readonly failures = new Map<number, string>();

  async kill(pid: number): Promise<ProcessKillOutcome> {
    const failure = this.failures.get(pid);
    if (failure !== undefined) return { ok: false, code: 'EPERM', error: failure };
    this.killed.push(pid);
    return { ok: true };
  }
}

const BASE_PROCESSES: ProcessInfo[] = [
  { pid: 100, ppid: 0, name: 'services.exe', createTime: 1 },
  {
    pid: 900,
    ppid: 100,
    name: 'dsh.exe',
    exe: 'C:\\Program Files\\dsh\\dsh.exe',
    createTime: 2,
  },
  { pid: 4321, ppid: 100, name: 'explorer.exe', exe: 'C:\\Windows\\explorer.exe', createTime: 3 },
];

const NOTEPAD_RULE: AppPolicyConfig = {
  pollIntervalMs: 50,
  sessionWindowMs: 1000,
  rules: [{ id: 'app-notepad', matchBy: 'exe', value: 'notepad.exe' }],
};

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

interface AppDaemonHandle {
  readonly handle: DaemonHandle;
  readonly dataDir: string;
  readonly sampler: FakeSampler;
  readonly killer: FakeKiller;
}

async function startAppDaemon(
  options: {
    readonly config?: AppPolicyConfig;
    readonly autoMonitor?: boolean;
    readonly initialProcesses?: readonly ProcessInfo[];
    readonly metadataProvider?: AppMetadataProvider;
    readonly now?: () => Date;
  } = {},
): Promise<AppDaemonHandle> {
  const dataDir = mkdtempSync(join(tmpdir(), 'bm-app-daemon-'));
  if (options.config !== undefined) {
    writeFileSync(join(dataDir, 'app-policy.json'), JSON.stringify(options.config), 'utf8');
  }
  const sampler = new FakeSampler();
  sampler.processes = [...(options.initialProcesses ?? [])];
  const killer = new FakeKiller();
  const module = createAppDaemonModule({
    sampler,
    killer,
    autoMonitor: options.autoMonitor ?? false,
    ...(options.metadataProvider === undefined
      ? {}
      : { metadataProvider: options.metadataProvider }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const handle = await startDaemon({ dataDir, modules: [module], log: () => {} });
  cleanups.push(async () => {
    await handle.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { handle, dataDir, sampler, killer };
}

async function call(
  handle: DaemonHandle,
  method: string,
  path: string,
  body?: unknown,
  token = handle.getToken(),
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${handle.baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = text === '' ? undefined : (JSON.parse(text) as unknown);
  } catch {
    parsed = undefined;
  }
  return { status: response.status, body: parsed };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor<T>(
  fn: () => T | undefined | Promise<T | undefined>,
  timeoutMs = 2000,
): Promise<T> {
  const startedAt = Date.now();
  for (;;) {
    const value = await fn();
    if (value !== undefined) return value;
    if (Date.now() - startedAt > timeoutMs) throw new Error('waitFor 超时');
    await delay(15);
  }
}

function alertEvents(handle: DaemonHandle): any[] {
  return handle.audit.listEvents({ limit: 200 }).filter((event) => event.kind === 'alert');
}

describe('app 守护进程模块：路由与配置', () => {
  it('已追加登记到 daemon 模块注册表（modules.ts 末尾）', () => {
    expect(daemonModules.some((module) => module.id === 'app')).toBe(true);
  });

  it('默认状态、未带令牌 401；规则与配置 CRUD 写入 admin 审计', async () => {
    const { handle } = await startAppDaemon();
    const unauth = await fetch(`${handle.baseUrl}/v1/app/status`);
    expect(unauth.status).toBe(401);

    const status = await call(handle, 'GET', '/v1/app/status');
    expect(status.status).toBe(200);
    expect(status.body.module).toBe('app');
    // F-10：全新数据目录（无 app-policy.json）默认不后台采样。
    expect(status.body.monitor.enabled).toBe(false);
    expect(status.body.monitor.running).toBe(false);
    expect(status.body.monitor.sampler).toBe('injected');
    expect(status.body.rules.total).toBe(0);
    expect(status.body.interrupts.latestSeq).toBe(0);

    const added = await call(handle, 'POST', '/v1/app/rules', {
      id: 'app-notepad',
      matchBy: 'exe',
      value: 'notepad.exe',
      humanLaunch: 'allow',
    });
    expect(added.status).toBe(200);
    expect(added.body.rule).toMatchObject({
      id: 'app-notepad',
      matchBy: 'exe',
      value: 'notepad.exe',
      blockLaunch: true,
      blockBackground: true,
    });

    const configured = await call(handle, 'PUT', '/v1/app/config', {
      config: { ...added.body.config, sessionWindowMs: 5000, rules: added.body.config.rules },
    });
    expect(configured.status).toBe(200);
    expect(configured.body.config.sessionWindowMs).toBe(5000);

    const listed = await call(handle, 'GET', '/v1/app/config');
    expect(listed.body.config.rules).toHaveLength(1);

    const removed = await call(handle, 'POST', '/v1/app/rules/delete', { id: 'app-notepad' });
    expect(removed.status).toBe(200);
    expect(removed.body.config.rules).toEqual([]);

    const adminEvents = handle.audit
      .listEvents({ limit: 100 })
      .filter((event) => event.kind === 'admin');
    expect(adminEvents.length).toBeGreaterThanOrEqual(3);
    expect(adminEvents.every((event) => event.decision?.ruleId === 'app-config')).toBe(true);
  });

  it('清单路由可使用注入的 inventory', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'bm-app-inv-'));
    const module = createAppDaemonModule({
      sampler: new FakeSampler(),
      killer: new FakeKiller(),
      autoMonitor: false,
      inventory: async () => ({
        apps: [
          { id: 'registry-1', name: '记事本', exe: 'C:\\Windows\\notepad.exe', source: 'registry' },
        ],
        sources: [{ source: 'registry', ok: true, count: 1 }],
        durationMs: 1,
        platform: 'win32',
      }),
    });
    const handle = await startDaemon({ dataDir, modules: [module], log: () => {} });
    cleanups.push(async () => {
      await handle.stop();
      rmSync(dataDir, { recursive: true, force: true });
    });
    const response = await call(handle, 'GET', '/v1/app/inventory');
    expect(response.body.apps[0]?.name).toBe('记事本');
    expect(response.body.platform).toBe('win32');
  });
});

describe('F-10：全新数据目录且未同步时 bmd 不默认后台采样', () => {
  it('无 app-policy.json 时即使 autoMonitor 未关闭也不启动采样；显式 PUT 后恢复', async () => {
    const started = await startAppDaemon({ autoMonitor: true });
    const { handle, sampler } = started;

    const status = await call(handle, 'GET', '/v1/app/status');
    expect(status.body.monitor.enabled).toBe(false);
    expect(status.body.monitor.running).toBe(false);

    await delay(250);
    expect(sampler.samples).toBe(0);

    // 显式启用（等价于 Studio features.app=true 保存后同步 monitor:true）。
    const updated = await call(handle, 'PUT', '/v1/app/config', {
      config: { monitor: true, pollIntervalMs: 50, rules: [] },
    });
    expect(updated.status).toBe(200);
    await waitFor(async () => {
      const current = await call(handle, 'GET', '/v1/app/status');
      return current.body.monitor.running === true ? true : undefined;
    });
    await waitFor(() => (sampler.samples > 0 ? true : undefined));
    expect(sampler.samples).toBeGreaterThan(0);
  });
});

describe('AC-A-2：脚本间接启动在 3s 内检测并终止，事件含 pid / exe / 父进程链 / 规则', () => {
  it('自动轮询（50ms）检测新增 AI 子进程 → 杀进程 + 高危事件 + 中断队列', async () => {
    const started = await startAppDaemon({
      config: NOTEPAD_RULE,
      autoMonitor: true,
      initialProcesses: BASE_PROCESSES,
    });
    const { handle, sampler, killer } = started;
    // 插件会注册 agent 进程 pid 与会话；这里模拟同样的注册
    const registered = await call(handle, 'POST', '/v1/app/agent', {
      pid: 900,
      sessionId: 's-app',
    });
    expect(registered.status).toBe(200);
    await waitFor(async () => {
      const status = await call(handle, 'GET', '/v1/app/status');
      return status.body.monitor.baseline === true ? true : undefined;
    });

    const addedAt = Date.now();
    sampler.processes = [
      ...BASE_PROCESSES,
      {
        pid: 5000,
        ppid: 900,
        name: 'notepad.exe',
        exe: 'C:\\Windows\\System32\\notepad.exe',
        createTime: 4,
      },
    ];

    const event = await waitFor(async () => {
      const response = await call(handle, 'GET', '/v1/app/events?limit=10');
      const events = response.body.events as any[];
      return events.find((item) => item.pid === 5000);
    }, 2500);
    const elapsed = Date.now() - addedAt;
    expect(elapsed).toBeLessThan(3000);
    expect(killer.killed).toEqual([5000]);
    expect(event).toMatchObject({
      type: 'background-killed',
      pid: 5000,
      ppid: 900,
      name: 'notepad.exe',
      exe: 'C:\\Windows\\System32\\notepad.exe',
      ruleId: 'app-notepad',
      matchBy: 'exe',
      value: 'notepad.exe',
      origin: 'ai-ancestor',
      killed: true,
      killFailed: false,
    });
    expect(event.parentChain).toEqual([
      expect.objectContaining({ pid: 900, name: 'dsh.exe' }),
      expect.objectContaining({ pid: 100, name: 'services.exe' }),
    ]);

    const alerts = alertEvents(handle);
    expect(alerts).toHaveLength(1);
    const audit = alerts[0]!;
    expect(audit.decision).toMatchObject({ kind: 'interrupt', ruleId: 'app-notepad' });
    expect(audit.action?.kind).toBe('app.launch');
    expect(audit.action?.raw.tool).toBe('app:process-monitor');
    expect(audit.action?.targets.map((target: any) => target.value)).toEqual(
      expect.arrayContaining([
        'C:\\Windows\\System32\\notepad.exe',
        'pid:5000',
        expect.stringContaining('parentChain:notepad.exe(5000) <- dsh.exe(900)'),
      ]),
    );
    expect(audit.decision?.reason).toContain('pid=5000');
    expect(audit.decision?.reason).toContain('exe=C:\\Windows\\System32\\notepad.exe');
    expect(audit.decision?.reason).toContain('parentChain=notepad.exe(5000) <- dsh.exe(900)');
    expect(audit.decision?.reason).toContain('app-notepad');

    const interrupts = await call(handle, 'GET', '/v1/app/interrupts?since=0');
    expect(interrupts.body.interrupts).toHaveLength(1);
    expect(interrupts.body.interrupts[0]).toMatchObject({
      sessionId: 's-app',
      sessionIds: ['s-app'],
      ruleId: 'app-notepad',
      pid: 5000,
      killFailed: false,
    });
    expect(interrupts.body.latestSeq).toBeGreaterThan(0);
  });
});

describe('AC-A-3：人类自行启动不告警、不误杀', () => {
  it('会话窗口外且不在 AI 进程树下：命中禁用规则也不终止、不写审计事件', async () => {
    let clock = 1_000_000;
    const started = await startAppDaemon({
      config: NOTEPAD_RULE,
      autoMonitor: false,
      now: () => new Date(clock),
    });
    const { handle, sampler, killer } = started;
    sampler.processes = [...BASE_PROCESSES];
    await call(handle, 'POST', '/v1/app/sample');
    await call(handle, 'POST', '/v1/app/agent', { pid: 900 });

    sampler.processes = [
      ...BASE_PROCESSES,
      {
        pid: 5001,
        ppid: 4321,
        name: 'notepad.exe',
        exe: 'C:\\Windows\\System32\\notepad.exe',
        createTime: 5,
      },
    ];
    const sampled = await call(handle, 'POST', '/v1/app/sample');
    expect(sampled.status).toBe(200);
    expect(sampled.body.events).toEqual([]);
    expect(killer.killed).toEqual([]);
    expect(alertEvents(handle)).toEqual([]);
    expect((await call(handle, 'GET', '/v1/app/events')).body.events).toEqual([]);
    const status = await call(handle, 'GET', '/v1/app/status');
    expect(status.body.humanIgnored).toBe(1);

    // AI 会话窗口内出现的新进程按会话归因；窗口过期后人类启动的同一软件再次放行
    await call(handle, 'POST', '/v1/app/activity', { sessionId: 's-app' });
    sampler.processes = [
      ...sampler.processes,
      {
        pid: 5002,
        ppid: 4321,
        name: 'notepad.exe',
        exe: 'C:\\Windows\\System32\\notepad.exe',
        createTime: 6,
      },
    ];
    const inWindow = await call(handle, 'POST', '/v1/app/sample');
    expect(inWindow.body.events[0]).toMatchObject({
      pid: 5002,
      origin: 'ai-session',
      killed: true,
    });
    expect(killer.killed).toEqual([5002]);

    clock += 5000;
    sampler.processes = [
      ...sampler.processes,
      {
        pid: 5003,
        ppid: 4321,
        name: 'notepad.exe',
        exe: 'C:\\Windows\\System32\\notepad.exe',
        createTime: 7,
      },
    ];
    const afterWindow = await call(handle, 'POST', '/v1/app/sample');
    expect(afterWindow.body.events).toEqual([]);
    expect(killer.killed).toEqual([5002]);
    expect(alertEvents(handle)).toHaveLength(1);
    expect((await call(handle, 'GET', '/v1/app/status')).body.humanIgnored).toBe(2);
  });

  it('humanLaunch=block 的规则按配置也终止人类启动（显式配置才生效）', async () => {
    const started = await startAppDaemon({
      config: {
        pollIntervalMs: 50,
        rules: [{ id: 'app-notepad', matchBy: 'exe', value: 'notepad.exe', humanLaunch: 'block' }],
      },
      autoMonitor: false,
    });
    const { handle, sampler, killer } = started;
    sampler.processes = [...BASE_PROCESSES];
    await call(handle, 'POST', '/v1/app/sample');
    sampler.processes = [
      ...BASE_PROCESSES,
      {
        pid: 5004,
        ppid: 4321,
        name: 'notepad.exe',
        exe: 'C:\\Windows\\System32\\notepad.exe',
        createTime: 8,
      },
    ];
    const sampled = await call(handle, 'POST', '/v1/app/sample');
    expect(sampled.body.events[0]).toMatchObject({ pid: 5004, origin: 'human', killed: true });
    expect(killer.killed).toEqual([5004]);
    expect(alertEvents(handle)).toHaveLength(1);
  });
});

describe('AC-A-4：杀进程失败如实上报并升级为高危', () => {
  it('TerminateProcess 失败 → 事件 killFailed=true、不谎报成功、审计为高危 interrupt', async () => {
    const started = await startAppDaemon({ config: NOTEPAD_RULE, autoMonitor: false });
    const { handle, sampler, killer } = started;
    killer.failures.set(5000, '模拟：权限不足 (EPERM)');
    sampler.processes = [...BASE_PROCESSES];
    await call(handle, 'POST', '/v1/app/sample');
    await call(handle, 'POST', '/v1/app/agent', { pid: 900, sessionId: 's-app' });
    sampler.processes = [
      ...BASE_PROCESSES,
      {
        pid: 5000,
        ppid: 900,
        name: 'notepad.exe',
        exe: 'C:\\Windows\\System32\\notepad.exe',
        createTime: 9,
      },
    ];
    const sampled = await call(handle, 'POST', '/v1/app/sample');
    expect(sampled.body.ok).toBe(true);
    expect(sampled.body.events[0]).toMatchObject({
      type: 'kill-failed',
      pid: 5000,
      killed: false,
      killFailed: true,
      error: '模拟：权限不足 (EPERM)',
    });
    expect(killer.killed).toEqual([]);

    const alerts = alertEvents(handle);
    expect(alerts).toHaveLength(1);
    const audit = alerts[0]!;
    expect(audit.decision?.kind).toBe('interrupt');
    expect(audit.decision?.ruleId).toBe('app-notepad');
    expect(audit.decision?.reason).toContain('killFailed=true');
    expect(audit.decision?.reason).toContain('终止失败');
    expect(audit.decision?.reason).toContain('模拟：权限不足 (EPERM)');
    expect(audit.action?.raw.tool).toBe('app:kill-failed');

    const interrupts = await call(handle, 'GET', '/v1/app/interrupts?since=0');
    expect(interrupts.body.interrupts[0]).toMatchObject({ killFailed: true, pid: 5000 });

    const events = await call(handle, 'GET', '/v1/app/events');
    expect(events.body.events[0]).toMatchObject({ killFailed: true, killed: false });
  });

  it('手动终止失败也如实返回 killFailed 并写高危审计；成功时为 admin 审计', async () => {
    const started = await startAppDaemon();
    const { handle, killer } = started;
    killer.failures.set(6000, '进程已退出 (ESRCH)');
    const failed = await call(handle, 'POST', '/v1/app/kill', { pid: 6000, reason: '测试' });
    expect(failed.status).toBe(200);
    expect(failed.body).toMatchObject({
      ok: false,
      killFailed: true,
      error: '进程已退出 (ESRCH)',
    });
    const failedAlerts = alertEvents(handle);
    expect(failedAlerts[0]?.decision?.kind).toBe('interrupt');
    expect(failedAlerts[0]?.decision?.reason).toContain('killFailed=true');

    const ok = await call(handle, 'POST', '/v1/app/kill', { pid: 6001, ruleId: 'manual-test' });
    expect(ok.body).toMatchObject({ ok: true, killFailed: false });
    expect(killer.killed).toEqual([6001]);
    const admin = handle.audit
      .listEvents({ limit: 50 })
      .filter((event) => event.kind === 'admin' && event.decision?.ruleId === 'manual-test');
    expect(admin).toHaveLength(1);
  });
});

describe('AC-A-5：1000 进程规模下采样/判定开销', () => {
  it('新增 10 个进程、20 条规则时单次分析 < 80ms，按 2s 间隔估算 CPU < 1%', async () => {
    const rules = Array.from({ length: 20 }, (_, index) => ({
      id: `rule-${index}`,
      matchBy: 'exe' as const,
      value: `blocked-${index}.exe`,
    }));
    const base: ProcessInfo[] = Array.from({ length: 1000 }, (_, index) => ({
      pid: 10_000 + index,
      ppid: index === 0 ? 0 : 10_000 + Math.floor(index / 2),
      name: `worker-${index}.exe`,
      createTime: 1_000 + index,
    }));
    const started = await startAppDaemon({
      config: { monitor: false, pollIntervalMs: 2000, rules },
      autoMonitor: false,
      initialProcesses: base,
    });
    const { handle, sampler } = started;
    await call(handle, 'POST', '/v1/app/sample');
    const measurements: number[] = [];
    let nextPid = 20_000;
    for (let round = 0; round < 5; round += 1) {
      const additions: ProcessInfo[] = Array.from({ length: 10 }, (_, index) => ({
        pid: nextPid + index,
        ppid: 10_000,
        name: `new-${round}-${index}.exe`,
        createTime: 2_000 + round * 10 + index,
      }));
      nextPid += 10;
      sampler.processes = [...sampler.processes, ...additions];
      const startedAt = performance.now();
      const response = await call(handle, 'POST', '/v1/app/sample');
      const wallMs = performance.now() - startedAt;
      expect(response.status).toBe(200);
      expect(response.body.events).toEqual([]);
      // 用接口返回值（服务端分析耗时）为主，wallMs 仅防止异常阻塞
      measurements.push(Number(response.body.stats.lastAnalysisMs));
      expect(wallMs).toBeLessThan(1000);
    }
    const maxAnalysis = Math.max(...measurements);
    expect(maxAnalysis).toBeLessThan(80);
    const status = await call(handle, 'GET', '/v1/app/status');
    const cpuEstimate = Number(status.body.monitor.cpuEstimatePercent);
    expect(cpuEstimate).toBeLessThan(1);
    expect(Number(status.body.monitor.lastAnalysisMs)).toBeLessThan(20);
  });
});

describe('元数据匹配（signer / hash）与中断联动数据', () => {
  it('signer 规则通过注入的元数据命中并终止；hash 规则亦然', async () => {
    const hash = 'b'.repeat(64);
    const metadataProvider: AppMetadataProvider = (input) => ({
      signer: 'CN=Acme Software, O=Acme',
      hash,
      productName: 'Acme Editor',
    });
    const started = await startAppDaemon({
      config: {
        pollIntervalMs: 50,
        rules: [
          { id: 'app-signer', matchBy: 'signer', value: 'acme software' },
          { id: 'app-hash', matchBy: 'hash', value: hash },
        ],
      },
      autoMonitor: false,
      metadataProvider,
    });
    const { handle, sampler, killer } = started;
    sampler.processes = [...BASE_PROCESSES];
    await call(handle, 'POST', '/v1/app/sample');
    await call(handle, 'POST', '/v1/app/agent', { pid: 900 });
    sampler.processes = [
      ...BASE_PROCESSES,
      {
        pid: 5005,
        ppid: 900,
        name: 'acme.exe',
        exe: 'C:\\Apps\\acme.exe',
        createTime: 10,
      },
    ];
    const sampled = await call(handle, 'POST', '/v1/app/sample');
    expect(sampled.body.events[0]).toMatchObject({
      pid: 5005,
      ruleId: 'app-signer',
      matchBy: 'signer',
      killed: true,
    });
    expect(killer.killed).toEqual([5005]);
  });
});
