import { describe, expect, it } from 'vitest';
import type { InstallPlan } from '@boundary-manager/core';
import {
  KekProviderError,
  createFakeAutostartDriver,
  createFakeBrowserOpener,
  createFakeHostInfoProvider,
  createFakeHostPaths,
  createFakeInstallDriver,
  createFakeKekProvider,
  createFakePackageInventoryProvider,
  createFakePlatformProviders,
  createFakeProcessBackend,
  type PlatformProviders,
} from '../src/index.js';

describe('HostInfo / HostPaths fake', () => {
  it('HostInfo provider 返回显式探测结果（不写盘）', async () => {
    const provider = createFakeHostInfoProvider({
      platform: 'linux',
      distro: 'Ubuntu 24.04',
      distroVersion: '24.04',
      arch: 'x64',
      session: { kind: 'xdg-session', hasDesktop: true, hasDisplay: true, hasSystemdUser: true },
    });
    const info = await provider.detect();
    expect(info.platform).toBe('linux');
    expect(info.distro).toBe('Ubuntu 24.04');
    expect(info.session.hasSystemdUser).toBe(true);
    expect(info.writable).toBe(true);
  });

  it('HostPaths 内存 fake：安全目录/原子写/权限/符号链接拒绝', async () => {
    const paths = createFakeHostPaths({ platform: 'linux', layout: 'xdg' });
    expect(paths.roots).toEqual({
      config: '/fake/config',
      data: '/fake/data',
      state: '/fake/state',
      runtime: '/fake/runtime',
    });
    expect(paths.configPath('boundary-manager', 'config.yaml')).toBe(
      '/fake/config/boundary-manager/config.yaml',
    );
    expect(paths.runtimePath('runtime.json')).toBe('/fake/runtime/runtime.json');
    const dir = paths.dataPath('private');
    await paths.ensurePrivateDirectory(dir);
    const dirStat = await paths.stat(dir);
    expect(dirStat).toMatchObject({ mode: 0o700, isDirectory: true, modeOk: true });
    const file = paths.dataPath('private', 'state.json');
    await paths.writeFileAtomic(file, '{"ok":true}');
    expect(await paths.readFile(file)).toBe('{"ok":true}');
    expect(paths.writes).toEqual([file]);
    expect(await paths.stat(file)).toMatchObject({ mode: 0o600, modeOk: true });
    paths.setFileMode(file, 0o644);
    expect((await paths.stat(file))?.modeOk).toBe(false);
    await expect(
      paths.writeFileAtomic(paths.dataPath('private', 'mode.json'), Buffer.from('x')),
    ).resolves.toBeUndefined();
    paths.setSymlink(paths.dataPath('private', 'link'), '/etc/passwd');
    await expect(paths.readFile(paths.dataPath('private', 'link'))).rejects.toThrow(/符号链接/);
    await expect(paths.writeFileAtomic(paths.dataPath('private', 'link'), 'x')).rejects.toThrow(
      /符号链接/,
    );
    expect(await paths.removeFile(file)).toBe(true);
    expect(await paths.exists(file)).toBe(false);
  });
});

describe('KekProviderV2 扩展 fake', () => {
  it('可用时返回合成 32B key，inspect/calls 可观测', async () => {
    const key = Buffer.alloc(32, 0x41);
    const provider = createFakeKekProvider({ key, osBound: true, explicitDegradation: false });
    expect(provider.osBound).toBe(true);
    expect(provider.explicitDegradation).toBe(false);
    expect(await provider.inspect()).toEqual({ state: 'available' });
    const first = await provider.loadOrCreate();
    const second = provider.loadOrCreate() as Buffer;
    expect(first.length).toBe(32);
    expect(Buffer.compare(first as Buffer, key)).toBe(0);
    expect(Buffer.compare(second, key)).toBe(0);
    expect(provider.calls).toEqual({ inspect: 1, loadOrCreate: 2 });
  });

  it('locked/unavailable/corrupt 明确分类并抛带 code 的错误（不静默回退）', async () => {
    for (const [state, code] of [
      ['locked', 'BM_KEK_LOCKED'],
      ['unavailable', 'BM_KEK_UNAVAILABLE'],
      ['corrupt', 'BM_KEK_CORRUPT'],
    ] as const) {
      const provider = createFakeKekProvider({ state });
      const status = await provider.inspect();
      expect(status.state).toBe(state);
      expect(status.code).toBe(code);
      expect(() => provider.loadOrCreate()).toThrowError(KekProviderError);
      try {
        provider.loadOrCreate();
      } catch (error) {
        expect(error).toBeInstanceOf(KekProviderError);
        expect((error as KekProviderError).code).toBe(code);
        expect((error as KekProviderError).state).toBe(state);
      }
    }
    const degraded = createFakeKekProvider({
      state: 'unavailable',
      explicitDegradation: true,
      osBound: false,
      reason: '显式 file-degraded',
    });
    expect(degraded.explicitDegradation).toBe(true);
    expect(degraded.osBound).toBe(false);
    expect((await degraded.inspect()).reason).toBe('显式 file-degraded');
    const changed = createFakeKekProvider();
    changed.setState('locked', 'keyring 锁定');
    expect((await changed.inspect()).state).toBe('locked');
    expect(() => changed.loadOrCreate()).toThrowError(KekProviderError);
  });
});

describe('ProcessBackend fake', () => {
  it('采样返回身份字段与不完整状态；终止核验 pid+startTime', async () => {
    const backend = createFakeProcessBackend({
      processes: [
        {
          pid: 1234,
          ppid: 1,
          name: 'fixture app',
          exe: '/fake/bin/app',
          startTime: '98765',
          bootId: 'boot-fixture',
          exeState: 'ok',
        },
      ],
    });
    const sample = await backend.sampler.sample();
    expect(sample.complete).toBe(true);
    expect(sample.processes[0]).toMatchObject({
      pid: 1234,
      startTime: '98765',
      bootId: 'boot-fixture',
    });
    expect(backend.sampleCalls).toBe(1);
    const result = await backend.killer.kill(
      { pid: 1234, startTime: '98765', bootId: 'boot-fixture' },
      { includeDescendants: true, graceMs: 500 },
    );
    expect(result).toMatchObject({ ok: true, pid: 1234, stillRunning: false });
    expect(backend.killCalls[0]).toMatchObject({
      identity: { pid: 1234, startTime: '98765' },
      options: { includeDescendants: true, graceMs: 500 },
    });
    await expect(
      backend.killer.kill({ pid: 1234 } as unknown as { pid: number; startTime: string }),
    ).rejects.toThrow(/startTime/);
    backend.setKillResult({ ok: false, stillRunning: true, error: 'EPERM', code: 'EACCES' });
    const failed = await backend.killer.kill({ pid: 1234, startTime: '98765' });
    expect(failed.ok).toBe(false);
    expect(failed.stillRunning).toBe(true);
    const incomplete = createFakeProcessBackend({
      issues: [{ code: 'HIDEPID', message: 'proc 部分不可见' }],
    });
    const partial = await incomplete.sampler.sample();
    expect(partial.complete).toBe(false);
    expect(partial.issues[0]?.code).toBe('HIDEPID');
  });
});

describe('PackageInventoryProvider fake', () => {
  it('不可用来源标 unsupported（不是 ok 0 条），signer 能力位显式 false', async () => {
    const provider = createFakePackageInventoryProvider();
    const result = await provider.list();
    const packageSource = result.sources.find((source) => source.source === 'package');
    expect(packageSource?.status).toBe('unsupported');
    expect(packageSource?.error).toBeDefined();
    expect(result.sources.find((source) => source.source === 'desktop')?.status).toBe('ok');
    expect(result.capabilities.signer).toBe(false);
    expect(provider.calls).toBe(1);
    provider.setResult({
      entries: [
        {
          id: 'fixture.desktop',
          name: 'Fixture App',
          source: 'desktop',
          kind: 'desktop',
          argv: ['/fake/bin/app', '--flag'],
        },
      ],
    });
    expect((await provider.list()).entries).toHaveLength(1);
  });
});

describe('AutostartDriver fake', () => {
  it('规划含回滚点；安装/检查/移除；异主条目不被覆盖或删除', async () => {
    const driver = createFakeAutostartDriver({ mechanism: 'systemd-user' });
    const target = { entryName: 'boundary-manager-bmd', exec: ['/opt/node', '/opt/bmd.js'] };
    const plan = await driver.planInstall(target);
    expect(plan.mechanism).toBe('systemd-user');
    expect(plan.rollbackSteps.length).toBeGreaterThan(0);
    expect(plan.commands.some((argv) => argv[0] === 'systemctl')).toBe(true);
    const installed = await driver.install(target);
    expect(installed.ok).toBe(true);
    expect(installed.installed).toBe(true);
    expect((await driver.inspect(target)).owned).toBe(true);
    const foreign = { entryName: 'foreign-unit', exec: ['/bin/true'] };
    driver.injectForeignEntry(foreign);
    expect((await driver.install(foreign)).code).toBe('AUTOSTART_NOT_OWNED');
    expect((await driver.remove(foreign)).code).toBe('AUTOSTART_NOT_OWNED');
    expect((await driver.inspect(foreign)).installed).toBe(true);
    const removed = await driver.remove(target);
    expect(removed.ok).toBe(true);
    expect((await driver.inspect(target)).installed).toBe(false);
    expect(driver.installCalls).toHaveLength(2);
    expect(driver.removeCalls).toHaveLength(2);
    const unsupported = createFakeAutostartDriver({ mechanism: 'none' });
    expect((await unsupported.install(target)).code).toBe('AUTOSTART_UNSUPPORTED');
  });
});

describe('BrowserOpener / InstallDriver fake', () => {
  it('浏览器只传 argv：shell 元字符 URL 作为单个参数，--no-open 只打印入口', async () => {
    const opener = createFakeBrowserOpener({ platform: 'linux' });
    expect(opener.candidates()[0]).toMatchObject({ command: 'xdg-open' });
    const url = 'http://127.0.0.1:41234/?token=x&next=$(id);echo hi';
    const opened = await opener.open(url);
    expect(opened.ok).toBe(true);
    expect(opened.command).toBe('xdg-open');
    expect(opened.args).toEqual([url]);
    expect(opened.args).toHaveLength(1);
    const disabled = await opener.open(url, { noOpen: true });
    expect(disabled).toMatchObject({ ok: true, opened: false, code: 'DISABLED', printedUrl: url });
    const failing = createFakeBrowserOpener({
      platform: 'linux',
      failWith: { code: 'NO_DISPLAY', error: '没有 DISPLAY' },
    });
    expect(await failing.open(url)).toMatchObject({
      ok: false,
      opened: false,
      code: 'NO_DISPLAY',
      printedUrl: url,
    });
    expect(opener.openCalls).toHaveLength(2);
  });

  it('安装驱动按可审阅计划执行、备份 ID、dry-run 与回滚', async () => {
    const installer = createFakeInstallDriver();
    const plan: InstallPlan = {
      adapterId: 'dsh',
      surface: 'fixture-surface',
      contractVersion: 2,
      profileRoot: '/fake/profile',
      operations: [
        { kind: 'ensureDirectory', path: '/fake/profile/plugin', mode: 0o700 },
        {
          kind: 'writeFile',
          path: '/fake/profile/plugin/plugin.json',
          content: '{"ok":true}',
          mode: 0o600,
        },
      ],
      backupPaths: [{ path: '/fake/profile/cordis.patch.yml', reason: '备份现有配置' }],
      rollbackSteps: ['restore backup', 'remove plugin dir'],
    };
    const dry = await installer.apply(plan, { dryRun: true });
    expect(dry).toMatchObject({ ok: true, appliedOperations: 0 });
    expect(installer.appliedPlans).toHaveLength(1);
    const applied = await installer.apply(plan);
    expect(applied.ok).toBe(true);
    expect(applied.backupId).toBeDefined();
    expect(applied.backupPaths).toEqual(['/fake/profile/cordis.patch.yml']);
    expect(installer.appliedFiles.get('/fake/profile/plugin/plugin.json')).toBe('{"ok":true}');
    const rolled = await installer.rollback(plan, applied.backupId);
    expect(rolled.ok).toBe(true);
    expect(rolled.removedPaths).toContain('/fake/profile/plugin/plugin.json');
    expect(installer.rollbackCalls[0]?.backupId).toBe(applied.backupId);
    installer.setFailApplyError('fixture apply failed');
    const failed = await installer.apply(plan);
    expect(failed).toMatchObject({ ok: false, rolledBack: false, error: 'fixture apply failed' });
    installer.setFailRollbackError('fixture rollback failed');
    expect((await installer.rollback(plan)).ok).toBe(false);
  });
});

describe('平台服务注入（fake providers）', () => {
  it('createFakePlatformProviders 聚合所有服务，无需真实系统调用', async () => {
    const providers = createFakePlatformProviders({
      host: {
        platform: 'linux',
        arch: 'x64',
        session: { kind: 'xdg-session', hasDesktop: true, hasDisplay: true },
      },
      process: {
        processes: [
          { pid: 42, ppid: 1, name: 'fixture', startTime: '100', bootId: 'boot-fixture' },
        ],
      },
    });
    const host = await providers.host.detect();
    expect(host.platform).toBe('linux');
    expect(providers.paths.platform).toBe('linux');
    expect(providers.browser.platform).toBe('linux');
    await providers.paths.ensurePrivateDirectory(providers.paths.dataPath('run'));
    await providers.paths.writeFileAtomic(providers.paths.dataPath('run', 'state'), 'ok');
    expect(await providers.paths.readFile(providers.paths.dataPath('run', 'state'))).toBe('ok');
    expect((await providers.kek.loadOrCreate()).length).toBe(32);
    expect((await providers.process.sampler.sample()).processes[0]?.startTime).toBe('100');
    expect((await providers.inventory.list()).capabilities.signer).toBe(false);
    const plan = await providers.autostart.planInstall({
      entryName: 'boundary-manager-bmd',
      exec: ['/fake/node', '/fake/bmd.js'],
    });
    expect(plan.rollbackSteps.length).toBeGreaterThan(0);
    const open = await providers.browser.open('http://127.0.0.1:1/?token=synthetic', {
      noOpen: true,
    });
    expect(open.opened).toBe(false);
    const install = await providers.installer.apply({
      adapterId: 'workbuddy',
      surface: 'code-cli',
      contractVersion: 2,
      profileRoot: '/fake/profile',
      operations: [
        {
          kind: 'writeFile',
          path: '/fake/profile/plugin.json',
          content: '{"fixture":true}',
          mode: 0o600,
        },
      ],
      backupPaths: [],
      rollbackSteps: ['remove fixture plugin'],
    });
    expect(install.ok).toBe(true);
    expect(providers.installer.appliedFiles.has('/fake/profile/plugin.json')).toBe(true);
  });

  it('锁定/不可用 KEK 经注入后 fail-closed（不静默回退明文）', async () => {
    const providers: PlatformProviders = createFakePlatformProviders({
      kek: { state: 'locked', reason: 'keyring 锁定', osBound: true },
    });
    expect(() => providers.kek.loadOrCreate()).toThrowError(KekProviderError);
    expect((await providers.kek.inspect()).state).toBe('locked');
  });
});
