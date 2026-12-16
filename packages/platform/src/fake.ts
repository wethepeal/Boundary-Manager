import type { InstallPlan } from '@boundary-manager/core';
import type {
  AutostartBackup,
  AutostartDriver,
  AutostartMechanism,
  AutostartOperationResult,
  AutostartPlan,
  AutostartStatus,
  AutostartTarget,
} from './autostart.js';
import type {
  BrowserCommandCandidate,
  BrowserOpenOptions,
  BrowserOpenResult,
  BrowserOpener,
} from './browser.js';
import type {
  HostFileReadOptions,
  HostFileWriteOptions,
  HostInfo,
  HostInfoProvider,
  HostPathLayout,
  HostPathRoots,
  HostPathStat,
  HostPaths,
  HostPlatform,
  HostSessionInfo,
} from './host.js';
import type {
  InstallApplyOptions,
  InstallApplyResult,
  InstallDriver,
  InstallRollbackResult,
} from './install.js';
import type { PackageInventoryProvider, PackageInventoryResult } from './inventory.js';
import {
  KekProviderError,
  kekStatusErrorCode,
  type KekProviderState,
  type KekProviderStatus,
  type KekProviderV2,
} from './kek.js';
import type {
  PlatformProcessInfo,
  ProcessBackend,
  ProcessIdentity,
  ProcessKillOptions,
  ProcessKillResult,
  ProcessSample,
  ProcessSampleIssue,
} from './process.js';
import type { PlatformProviders } from './providers.js';

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function joinFakePath(base: string, segments: readonly string[]): string {
  const parts = [base.replace(/\/+$/, '').replace(/^\/*/, '')];
  for (const segment of segments) {
    const cleaned = segment.replace(/^\/+/, '').replace(/\/+$/, '');
    if (cleaned !== '') parts.push(cleaned);
  }
  return `/${parts.filter((part) => part !== '').join('/')}`;
}

export type FakeHostInfoOptions = Partial<Omit<HostInfo, 'session'>> & {
  readonly session?: Partial<HostSessionInfo>;
};

export interface FakeHostInfoProvider extends HostInfoProvider {
  readonly info: HostInfo;
}

export function createFakeHostInfo(overrides: FakeHostInfoOptions = {}): HostInfo {
  const { session, ...rest } = overrides;
  return Object.freeze({
    platform: rest.platform ?? 'win32',
    ...(rest.distro === undefined ? {} : { distro: rest.distro }),
    ...(rest.distroVersion === undefined ? {} : { distroVersion: rest.distroVersion }),
    arch: rest.arch ?? 'x64',
    session: Object.freeze({
      kind: session?.kind ?? (rest.platform === 'linux' ? 'none' : 'windows'),
      hasDesktop: session?.hasDesktop ?? false,
      hasSystemdUser: session?.hasSystemdUser ?? false,
      hasDisplay: session?.hasDisplay ?? false,
    }),
    writable: rest.writable ?? true,
    probedAt: rest.probedAt ?? '2026-12-16T00:00:00.000Z',
  });
}

export function createFakeHostInfoProvider(
  overrides: FakeHostInfoOptions = {},
): FakeHostInfoProvider {
  const info = createFakeHostInfo(overrides);
  return {
    id: 'fake-host-info',
    info,
    detect: async () => info,
  };
}

export interface FakeHostPathsOptions {
  readonly platform?: HostPlatform;
  readonly layout?: HostPathLayout;
  readonly roots?: Partial<HostPathRoots>;
  readonly dirMode?: number;
  readonly fileMode?: number;
}

export interface FakeHostFileRecord {
  readonly content: string;
  readonly mode: number;
}

export interface FakeHostPaths extends HostPaths {
  readonly writes: readonly string[];
  readonly files: ReadonlyMap<string, FakeHostFileRecord>;
  readonly directories: ReadonlyMap<string, { readonly mode: number }>;
  readonly symlinks: ReadonlyMap<string, string>;
  setSymlink(path: string, target: string): void;
  readFakeFile(path: string): string | undefined;
  setFileMode(path: string, mode: number): void;
}

/** 内存 fake：不触碰真实文件系统；用于注入式契约/功能测试。 */
export function createFakeHostPaths(options: FakeHostPathsOptions = {}): FakeHostPaths {
  const platform = options.platform ?? 'win32';
  const layout = options.layout ?? 'portable';
  const dirMode = options.dirMode ?? 0o700;
  const fileMode = options.fileMode ?? 0o600;
  const roots: HostPathRoots = Object.freeze({
    config: options.roots?.config ?? '/fake/config',
    data: options.roots?.data ?? '/fake/data',
    state: options.roots?.state ?? '/fake/state',
    runtime: options.roots?.runtime ?? '/fake/runtime',
  });
  const files = new Map<string, FakeHostFileRecord>();
  const directories = new Map<string, { readonly mode: number }>();
  const symlinks = new Map<string, string>();
  const writes: string[] = [];

  const hasSymlinkComponent = (path: string): boolean => {
    if (symlinks.has(path)) return true;
    const parts = path.split('/').filter((part) => part !== '');
    let current = '';
    for (const part of parts) {
      current = `${current}/${part}`;
      if (symlinks.has(current)) return true;
    }
    return false;
  };

  const rejectSymlink = (path: string, flag: boolean | undefined, action: string): void => {
    if ((flag ?? true) && hasSymlinkComponent(path)) {
      throw new Error(`fake HostPaths: 拒绝符号链接路径（${action}）：${path}`);
    }
  };

  const ensureAncestors = (path: string): void => {
    const parts = path.split('/').filter((part) => part !== '');
    let current = '';
    for (const part of parts.slice(0, -1)) {
      current = `${current}/${part}`;
      if (!directories.has(current)) directories.set(current, { mode: dirMode });
    }
  };

  const hostPaths: FakeHostPaths = {
    platform,
    layout,
    roots,
    dirMode,
    fileMode,
    writes,
    files,
    directories,
    symlinks,
    configPath: (...segments) => joinFakePath(roots.config, segments),
    dataPath: (...segments) => joinFakePath(roots.data, segments),
    statePath: (...segments) => joinFakePath(roots.state, segments),
    runtimePath: (...segments) => joinFakePath(roots.runtime, segments),
    setSymlink: (path, target) => {
      symlinks.set(path, target);
    },
    readFakeFile: (path) => files.get(path)?.content,
    setFileMode: (path, mode) => {
      const record = files.get(path);
      if (record !== undefined) files.set(path, { content: record.content, mode });
    },
    ensurePrivateDirectory: async (path, ensureOptions) => {
      rejectSymlink(path, true, 'ensurePrivateDirectory');
      ensureAncestors(path);
      directories.set(path, { mode: ensureOptions?.mode ?? dirMode });
    },
    writeFileAtomic: async (path, data, writeOptions?: HostFileWriteOptions) => {
      rejectSymlink(path, writeOptions?.rejectSymlink, 'writeFileAtomic');
      if (writeOptions?.createParents !== false) ensureAncestors(path);
      const content = typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
      files.set(path, { content, mode: writeOptions?.mode ?? fileMode });
      writes.push(path);
    },
    readFile: async (path, readOptions?: HostFileReadOptions) => {
      rejectSymlink(path, readOptions?.rejectSymlink, 'readFile');
      const record = files.get(path);
      if (record === undefined) throw new Error(`fake HostPaths: 文件不存在：${path}`);
      return record.content;
    },
    removeFile: async (path) => {
      if (files.delete(path)) return true;
      return symlinks.delete(path);
    },
    exists: async (path) => files.has(path) || directories.has(path) || symlinks.has(path),
    stat: async (path): Promise<HostPathStat | undefined> => {
      const directory = directories.get(path);
      if (directory !== undefined) {
        return {
          mode: directory.mode,
          isDirectory: true,
          isSymlink: false,
          modeOk: (directory.mode & 0o077) === 0,
        };
      }
      const file = files.get(path);
      if (file !== undefined) {
        return {
          mode: file.mode,
          isDirectory: false,
          isSymlink: false,
          modeOk: (file.mode & 0o077) === 0,
        };
      }
      if (symlinks.has(path)) {
        return { mode: 0, isDirectory: false, isSymlink: true, modeOk: false };
      }
      return undefined;
    },
  };
  return hostPaths;
}

export interface FakeKekProviderOptions {
  readonly id?: string;
  readonly key?: Buffer | Uint8Array;
  readonly state?: KekProviderState;
  readonly reason?: string;
  readonly code?: string;
  readonly osBound?: boolean;
  readonly explicitDegradation?: boolean;
  readonly description?: string;
}

export interface FakeKekProvider extends KekProviderV2 {
  readonly calls: { inspect: number; loadOrCreate: number };
  setState(state: KekProviderState, reason?: string, code?: string): void;
}

/** 合成 KEK fake（不是真实凭据）；可模拟 available/locked/unavailable/corrupt。 */
export function createFakeKekProvider(options: FakeKekProviderOptions = {}): FakeKekProvider {
  const keyBytes = Buffer.from(options.key ?? Buffer.alloc(32, 0x5a));
  if (keyBytes.length !== 32) throw new Error('fake KekProvider: 合成 key 必须是 32 字节');
  let state: KekProviderState = options.state ?? 'available';
  let reason = options.reason;
  let code = options.code ?? kekStatusErrorCode(state);
  const calls = { inspect: 0, loadOrCreate: 0 };
  return {
    id: options.id ?? 'fake-kek',
    osBound: options.osBound ?? false,
    description: options.description ?? '测试用合成 KEK provider（非真实凭据）',
    ...(options.explicitDegradation === undefined
      ? {}
      : { explicitDegradation: options.explicitDegradation }),
    calls,
    inspect: async (): Promise<KekProviderStatus> => {
      calls.inspect += 1;
      return {
        state,
        ...(reason === undefined ? {} : { reason }),
        ...(code === undefined ? {} : { code }),
      };
    },
    loadOrCreate: (): Buffer => {
      calls.loadOrCreate += 1;
      if (state !== 'available') {
        const errorCode =
          code ??
          kekStatusErrorCode(state) ??
          (state === 'corrupt' ? 'BM_KEK_CORRUPT' : 'BM_KEK_UNAVAILABLE');
        throw new KekProviderError(errorCode, state, reason);
      }
      return Buffer.from(keyBytes);
    },
    setState: (next, nextReason, nextCode) => {
      state = next;
      reason = nextReason;
      code = nextCode ?? kekStatusErrorCode(next);
    },
  };
}

export interface FakeProcessBackendOptions {
  readonly id?: string;
  readonly processes?: readonly PlatformProcessInfo[];
  readonly issues?: readonly ProcessSampleIssue[];
  readonly complete?: boolean;
  readonly source?: string;
  readonly sampleDurationMs?: number;
  readonly killResult?: Partial<ProcessKillResult>;
}

export interface FakeProcessBackend extends ProcessBackend {
  readonly sampleCalls: number;
  readonly killCalls: readonly {
    readonly identity: ProcessIdentity;
    readonly options?: ProcessKillOptions;
  }[];
  setProcesses(processes: readonly PlatformProcessInfo[]): void;
  setKillResult(result: Partial<ProcessKillResult>): void;
}

export function createFakeProcessBackend(
  options: FakeProcessBackendOptions = {},
): FakeProcessBackend {
  let processes = [...(options.processes ?? [])];
  let issues = [...(options.issues ?? [])];
  let complete = options.complete ?? issues.length === 0;
  let sampleCalls = 0;
  let killResult: Partial<ProcessKillResult> = { ...(options.killResult ?? {}) };
  const killCalls: { identity: ProcessIdentity; options?: ProcessKillOptions }[] = [];
  const backend: FakeProcessBackend = {
    id: options.id ?? 'fake-process-backend',
    get sampleCalls() {
      return sampleCalls;
    },
    killCalls,
    sampler: {
      sample: async (): Promise<ProcessSample> => {
        sampleCalls += 1;
        return {
          processes: [...processes],
          source: options.source ?? 'fake',
          durationMs: options.sampleDurationMs ?? 0,
          complete,
          issues: [...issues],
        };
      },
    },
    killer: {
      id: 'fake-process-killer',
      kill: async (identity, killOptions): Promise<ProcessKillResult> => {
        killCalls.push({
          identity,
          ...(killOptions === undefined ? {} : { options: killOptions }),
        });
        if (
          !Number.isInteger(identity.pid) ||
          identity.pid <= 0 ||
          !isNonEmptyString(identity.startTime)
        ) {
          throw new Error('fake ProcessKiller: 必须提供 pid 与 startTime 身份（不得只靠 pid）');
        }
        return {
          ok: true,
          pid: identity.pid,
          stillRunning: false,
          signalsSent: ['TERM'],
          terminated: [identity.pid],
          ...killResult,
        };
      },
    },
    setProcesses: (next) => {
      processes = [...next];
      complete = issues.length === 0;
    },
    setKillResult: (result) => {
      killResult = { ...result };
    },
  };
  return backend;
}

export interface FakePackageInventoryProvider extends PackageInventoryProvider {
  readonly calls: number;
  setResult(result: Partial<PackageInventoryResult>): void;
}

export function createFakePackageInventoryProvider(
  overrides: Partial<PackageInventoryResult> = {},
): FakePackageInventoryProvider {
  let result: PackageInventoryResult = {
    entries: [],
    sources: [
      { source: 'desktop', kind: 'desktop', status: 'ok', count: 0 },
      {
        source: 'package',
        kind: 'package',
        status: 'unsupported',
        count: 0,
        error: 'fake provider 未实现包管理器来源',
      },
    ],
    capabilities: { signer: false, hash: true, exe: true, name: true },
    durationMs: 0,
    platform: 'linux',
    ...overrides,
  };
  let calls = 0;
  const provider: FakePackageInventoryProvider = {
    id: 'fake-package-inventory',
    get calls() {
      return calls;
    },
    list: async () => {
      calls += 1;
      return result;
    },
    setResult: (next) => {
      result = { ...result, ...next };
    },
  };
  return provider;
}

export interface FakeAutostartDriverOptions {
  readonly id?: string;
  readonly mechanism?: AutostartMechanism;
}

interface FakeAutostartEntry {
  readonly target: AutostartTarget;
  readonly mechanism: AutostartMechanism;
  readonly owned: boolean;
}

export interface FakeAutostartDriver extends AutostartDriver {
  readonly installCalls: readonly AutostartTarget[];
  readonly removeCalls: readonly AutostartTarget[];
  readonly entries: ReadonlyMap<string, FakeAutostartEntry>;
  injectForeignEntry(target: AutostartTarget): void;
}

export function createFakeAutostartDriver(
  options: FakeAutostartDriverOptions = {},
): FakeAutostartDriver {
  const mechanism = options.mechanism ?? 'xdg-autostart';
  const entries = new Map<string, FakeAutostartEntry>();
  const installCalls: AutostartTarget[] = [];
  const removeCalls: AutostartTarget[] = [];
  const targetPathFor = (target: AutostartTarget, active: AutostartMechanism): string => {
    if (active === 'systemd-user') return `/fake/config/systemd/user/${target.entryName}.service`;
    if (active === 'windows-startup') return `C:/fake/startup/${target.entryName}.cmd`;
    if (active === 'xdg-autostart') return `/fake/config/autostart/${target.entryName}.desktop`;
    return '';
  };
  const driver: FakeAutostartDriver = {
    id: options.id ?? 'fake-autostart',
    installCalls,
    removeCalls,
    entries,
    injectForeignEntry: (target) => {
      entries.set(target.entryName, { target, mechanism, owned: false });
    },
    detectMechanism: async () => mechanism,
    inspect: async (target): Promise<AutostartStatus> => {
      const entry = entries.get(target.entryName);
      if (entry === undefined) {
        return { installed: false, mechanism, owned: false };
      }
      const targetPath = targetPathFor(entry.target, entry.mechanism);
      return {
        installed: true,
        mechanism: entry.mechanism,
        ...(targetPath === '' ? {} : { targetPath }),
        owned: entry.owned,
      };
    },
    planInstall: async (target): Promise<AutostartPlan> => {
      const targetPath = targetPathFor(target, mechanism);
      const commands: readonly (readonly string[])[] =
        mechanism === 'systemd-user'
          ? [
              ['systemctl', '--user', 'daemon-reload'],
              [
                'systemctl',
                '--user',
                'enable',
                '--now',
                `boundary-manager-${target.entryName}.service`,
              ],
            ]
          : [];
      return {
        mechanism,
        targetPath,
        filePaths: targetPath === '' ? [] : [targetPath],
        commands,
        backupPaths: [],
        rollbackSteps:
          mechanism === 'systemd-user'
            ? ['systemctl --user disable --now <unit>', 'remove owned unit file']
            : ['remove owned autostart entry'],
      };
    },
    install: async (target): Promise<AutostartOperationResult> => {
      installCalls.push(target);
      if (mechanism === 'none') {
        return {
          ok: false,
          mechanism,
          installed: false,
          error: 'fake autostart: 无可用自启机制',
          code: 'AUTOSTART_UNSUPPORTED',
        };
      }
      if (!isNonEmptyString(target.entryName) || target.exec.length === 0) {
        return {
          ok: false,
          mechanism,
          installed: false,
          error: 'fake autostart: entryName/exec 必填',
          code: 'AUTOSTART_INVALID_TARGET',
        };
      }
      const existing = entries.get(target.entryName);
      if (existing !== undefined && !existing.owned) {
        return {
          ok: false,
          mechanism,
          installed: true,
          error: 'fake autostart: 同名条目非本安装所有，拒绝覆盖',
          code: 'AUTOSTART_NOT_OWNED',
        };
      }
      entries.set(target.entryName, { target, mechanism, owned: true });
      const targetPath = targetPathFor(target, mechanism);
      return {
        ok: true,
        mechanism,
        installed: true,
        ...(targetPath === '' ? {} : { targetPath }),
        changedPaths: targetPath === '' ? [] : [targetPath],
      };
    },
    remove: async (target): Promise<AutostartOperationResult> => {
      removeCalls.push(target);
      const existing = entries.get(target.entryName);
      if (existing === undefined) {
        return { ok: true, mechanism, installed: false };
      }
      if (!existing.owned) {
        return {
          ok: false,
          mechanism,
          installed: true,
          error: 'fake autostart: 同名条目非本安装所有，拒绝删除',
          code: 'AUTOSTART_NOT_OWNED',
        };
      }
      entries.delete(target.entryName);
      const targetPath = targetPathFor(existing.target, existing.mechanism);
      return {
        ok: true,
        mechanism,
        installed: false,
        ...(targetPath === '' ? {} : { targetPath }),
        changedPaths: targetPath === '' ? [] : [targetPath],
      };
    },
    rollback: async (target, backups?: readonly AutostartBackup[]) => {
      const existing = entries.get(target.entryName);
      if (existing === undefined) {
        return { ok: true, mechanism, installed: false };
      }
      if (!existing.owned) {
        return {
          ok: false,
          mechanism,
          installed: true,
          error: 'fake autostart: 同名条目非本安装所有，拒绝回滚',
          code: 'AUTOSTART_NOT_OWNED',
        };
      }
      entries.delete(target.entryName);
      const targetPath = targetPathFor(existing.target, existing.mechanism);
      return {
        ok: true,
        mechanism,
        installed: false,
        ...(targetPath === '' ? {} : { targetPath }),
        changedPaths: targetPath === '' ? [] : [targetPath],
        ...(backups === undefined || backups.length === 0 ? {} : { backups }),
      };
    },
  };
  return driver;
}

export interface FakeBrowserOpenerOptions {
  readonly id?: string;
  readonly platform?: HostPlatform;
  readonly candidates?: readonly BrowserCommandCandidate[];
  readonly result?: Partial<BrowserOpenResult>;
  readonly failWith?: { readonly code: string; readonly error: string };
}

export interface FakeBrowserOpener extends BrowserOpener {
  readonly openCalls: readonly { readonly url: string; readonly options?: BrowserOpenOptions }[];
  readonly candidatesCalls: number;
}

export function createFakeBrowserOpener(options: FakeBrowserOpenerOptions = {}): FakeBrowserOpener {
  const platform = options.platform ?? 'linux';
  const candidates: readonly BrowserCommandCandidate[] =
    options.candidates ??
    (platform === 'linux'
      ? [{ label: 'xdg-open', command: 'xdg-open', args: [] }]
      : [{ label: 'rundll32', command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler'] }]);
  const openCalls: { url: string; options?: BrowserOpenOptions }[] = [];
  let candidatesCalls = 0;
  const opener: FakeBrowserOpener = {
    id: options.id ?? 'fake-browser',
    platform,
    openCalls,
    get candidatesCalls() {
      return candidatesCalls;
    },
    candidates: () => {
      candidatesCalls += 1;
      return candidates;
    },
    open: async (url, openOptions): Promise<BrowserOpenResult> => {
      openCalls.push({ url, ...(openOptions === undefined ? {} : { options: openOptions }) });
      if (openOptions?.noOpen === true) {
        return {
          ok: true,
          opened: false,
          url,
          code: 'DISABLED',
          printedUrl: url,
          ...options.result,
        };
      }
      if (options.failWith !== undefined) {
        return {
          ok: false,
          opened: false,
          url,
          code: options.failWith.code,
          error: options.failWith.error,
          printedUrl: url,
          ...options.result,
        };
      }
      const candidate = candidates[0];
      if (candidate === undefined) {
        return {
          ok: false,
          opened: false,
          url,
          code: 'NO_BROWSER',
          error: '没有浏览器打开候选',
          printedUrl: url,
          ...options.result,
        };
      }
      return {
        ok: true,
        opened: true,
        url,
        command: candidate.command,
        args: [...candidate.args, url],
        ...options.result,
      };
    },
  };
  return opener;
}

export interface FakeInstallDriverOptions {
  readonly id?: string;
  readonly failApplyError?: string;
  readonly failRollbackError?: string;
}

export interface FakeInstallDriver extends InstallDriver {
  readonly appliedPlans: readonly InstallPlan[];
  readonly rollbackCalls: readonly {
    readonly plan: InstallPlan;
    readonly backupId?: string;
  }[];
  readonly appliedFiles: ReadonlyMap<string, string>;
  setFailApplyError(error?: string): void;
  setFailRollbackError(error?: string): void;
}

export function createFakeInstallDriver(options: FakeInstallDriverOptions = {}): FakeInstallDriver {
  const appliedPlans: InstallPlan[] = [];
  const rollbackCalls: { plan: InstallPlan; backupId?: string }[] = [];
  const appliedFiles = new Map<string, string>();
  let failApplyError = options.failApplyError;
  let failRollbackError = options.failRollbackError;
  let backupCounter = 0;
  return {
    id: options.id ?? 'fake-installer',
    appliedPlans,
    rollbackCalls,
    appliedFiles,
    setFailApplyError: (error) => {
      failApplyError = error;
    },
    setFailRollbackError: (error) => {
      failRollbackError = error;
    },
    apply: async (plan, applyOptions?: InstallApplyOptions): Promise<InstallApplyResult> => {
      appliedPlans.push(plan);
      if (applyOptions?.dryRun === true) {
        return { ok: true, appliedOperations: 0, appliedPaths: [], rolledBack: false };
      }
      if (failApplyError !== undefined) {
        return {
          ok: false,
          appliedOperations: 0,
          error: failApplyError,
          code: 'FAKE_INSTALL_FAILED',
          rolledBack: false,
        };
      }
      const appliedPaths: string[] = [];
      for (const operation of plan.operations) {
        if (operation.kind === 'writeFile') {
          appliedFiles.set(operation.path, operation.content);
          appliedPaths.push(operation.path);
        } else if (operation.kind === 'deleteFile') {
          appliedFiles.delete(operation.path);
          appliedPaths.push(operation.path);
        } else if (operation.kind === 'ensureDirectory') {
          appliedPaths.push(operation.path);
        }
      }
      backupCounter += 1;
      return {
        ok: true,
        appliedOperations: plan.operations.length,
        appliedPaths,
        backupId: `fake-backup-${backupCounter}`,
        backupPaths: plan.backupPaths.map((entry) => entry.path),
        rolledBack: false,
      };
    },
    rollback: async (plan, backupId): Promise<InstallRollbackResult> => {
      rollbackCalls.push({ plan, ...(backupId === undefined ? {} : { backupId }) });
      if (failRollbackError !== undefined) {
        return { ok: false, error: failRollbackError, code: 'FAKE_ROLLBACK_FAILED' };
      }
      const removedPaths: string[] = [];
      for (const operation of plan.operations) {
        if (operation.kind === 'writeFile' && appliedFiles.delete(operation.path)) {
          removedPaths.push(operation.path);
        }
      }
      return { ok: true, removedPaths };
    },
  };
}

export interface FakePlatformProvidersOptions {
  readonly host?: FakeHostInfoOptions;
  readonly paths?: FakeHostPathsOptions;
  readonly kek?: FakeKekProviderOptions;
  readonly process?: FakeProcessBackendOptions;
  readonly inventory?: Partial<PackageInventoryResult>;
  readonly autostart?: FakeAutostartDriverOptions;
  readonly browser?: FakeBrowserOpenerOptions;
  readonly installer?: FakeInstallDriverOptions;
}

export interface FakePlatformProviders extends PlatformProviders {
  readonly host: FakeHostInfoProvider;
  readonly paths: FakeHostPaths;
  readonly kek: FakeKekProvider;
  readonly process: FakeProcessBackend;
  readonly inventory: FakePackageInventoryProvider;
  readonly autostart: FakeAutostartDriver;
  readonly browser: FakeBrowserOpener;
  readonly installer: FakeInstallDriver;
}

/** 聚合 fake：所有平台服务都不触碰真实系统；可注入到消费者函数/模块。 */
export function createFakePlatformProviders(
  options: FakePlatformProvidersOptions = {},
): FakePlatformProviders {
  const host = createFakeHostInfoProvider(options.host);
  const paths = createFakeHostPaths({
    platform: options.host?.platform ?? host.info.platform,
    ...options.paths,
  });
  const kek = createFakeKekProvider(options.kek);
  const process = createFakeProcessBackend(options.process);
  const inventory = createFakePackageInventoryProvider(options.inventory);
  const autostart = createFakeAutostartDriver(options.autostart);
  const browser = createFakeBrowserOpener({
    platform: paths.platform,
    ...options.browser,
  });
  const installer = createFakeInstallDriver(options.installer);
  return {
    platform: paths.platform,
    host,
    paths,
    kek,
    process,
    inventory,
    autostart,
    browser,
    installer,
  };
}
