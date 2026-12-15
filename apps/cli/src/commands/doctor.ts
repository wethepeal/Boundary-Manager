import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { release } from 'node:os';
import { PROTOCOL_VERSION } from '@boundary-manager/core';
import {
  BoundaryConfigError,
  DSH_ENGINES_RANGE,
  DshAdapter,
  compileBoundaryPolicy,
  loadBoundaryConfigFile,
  resolveBoundaryConfig,
  type BoundaryConfig,
} from '@boundary-manager/adapter-dsh';
import {
  AuditStore,
  SnapshotService,
  databaseFilePath,
  deviceKeyFilePath,
  hmacKeyBytes,
  isProcessAlive,
  loadDeviceKeys,
  readRuntime,
  resolveDataDir,
  runtimeFilePath,
  type RuntimeInfo,
} from '@boundary-manager/daemon';
import { canonicalJson, isSnapshotExpired, verifySnapshot } from '@boundary-manager/policy';
import { SCAN_RULES_VERSION, listBuiltinScanRules } from '@boundary-manager/scan';
import { MCP_TOOL_NAMES } from '@boundary-manager/vault';
import type { CliCommand } from './index.js';

const USAGE = `用法: bm doctor [选项]

能力自检：Node/.NET/PowerShell、DPAPI、bmd 运行状态与端口、DSH 版本与能力位
（审批 / 取消 hook / MCP / 会话中断）、配置与策略快照、审计链健康、vault KEK/2FA、
scan 可用性等。任何缺失能力都会以 FAIL 明确报出，不会静默降级。

选项:
  --data-dir <dir>   bmd 数据目录（缺省取 BM_DATA_DIR 或平台标准目录）
  --config <file>    配置文件（缺省依次尝试 <data-dir>/boundary.config.yaml、
                     当前目录 boundary.config.yaml）
  --json             输出 JSON（适合脚本/CI）
  --help             显示此帮助

退出码: 0 = 没有 FAIL（允许 WARN/SKIP）；1 = 至少一项 FAIL 或自身出错。`;

export type DoctorStatus = 'ok' | 'warn' | 'fail' | 'skipped';

export interface DoctorCheck {
  readonly id: string;
  readonly title: string;
  readonly status: DoctorStatus;
  readonly detail: string;
  readonly code?: string;
  readonly hint?: string;
}

export interface DoctorSummary {
  readonly ok: number;
  readonly warn: number;
  readonly fail: number;
  readonly skipped: number;
}

export interface DoctorReport {
  readonly ok: boolean;
  readonly generatedAt: string;
  readonly platform: string;
  readonly osRelease: string;
  readonly node: string;
  readonly dataDir: string;
  readonly configPath?: string;
  readonly summary: DoctorSummary;
  readonly checks: readonly DoctorCheck[];
}

export interface DoctorContext {
  readonly dataDir: string;
  readonly configPath?: string;
  readonly configCandidates: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly cwd: string;
  readonly now: Date;
}

export type DoctorCheckFn = (context: DoctorContext) => DoctorCheck | Promise<DoctorCheck>;

export interface DoctorProbes {
  readonly platform: DoctorCheckFn;
  readonly node: DoctorCheckFn;
  readonly powershell: DoctorCheckFn;
  readonly dotnet: DoctorCheckFn;
  readonly dpapi: DoctorCheckFn;
  readonly bmd: DoctorCheckFn;
  readonly dsh: DoctorCheckFn;
  readonly dshCapabilities: DoctorCheckFn;
  readonly config: DoctorCheckFn;
  readonly snapshot: DoctorCheckFn;
  readonly audit: DoctorCheckFn;
  readonly vault: DoctorCheckFn;
  readonly twofa: DoctorCheckFn;
  readonly mcp: DoctorCheckFn;
  readonly scan: DoctorCheckFn;
  readonly git: DoctorCheckFn;
}

export interface DoctorOptions {
  readonly dataDir?: string;
  readonly config?: string;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly now?: Date;
}

const CHECK_ORDER: readonly {
  readonly key: keyof DoctorProbes;
  readonly id: string;
  readonly title: string;
}[] = [
  { key: 'platform', id: 'platform', title: '平台' },
  { key: 'node', id: 'node', title: 'Node.js' },
  { key: 'powershell', id: 'powershell', title: 'PowerShell' },
  { key: 'dotnet', id: 'dotnet', title: '.NET' },
  { key: 'dpapi', id: 'dpapi', title: 'DPAPI' },
  { key: 'bmd', id: 'bmd', title: 'bmd' },
  { key: 'dsh', id: 'dsh', title: 'DSH 版本' },
  { key: 'dshCapabilities', id: 'dsh.capabilities', title: 'DSH 能力位' },
  { key: 'config', id: 'config', title: '配置' },
  { key: 'snapshot', id: 'snapshot', title: '策略快照' },
  { key: 'audit', id: 'audit', title: '审计链' },
  { key: 'vault', id: 'vault.kek', title: 'vault KEK' },
  { key: 'twofa', id: 'twofa', title: '双因素认证' },
  { key: 'mcp', id: 'mcp', title: 'MCP 工具面' },
  { key: 'scan', id: 'scan', title: '脱敏扫描' },
  { key: 'git', id: 'git', title: 'git' },
];

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pass(id: string, title: string, detail: string): DoctorCheck {
  return { id, title, status: 'ok', detail };
}

function warn(id: string, title: string, code: string, detail: string, hint?: string): DoctorCheck {
  return { id, title, status: 'warn', code, detail, ...(hint === undefined ? {} : { hint }) };
}

function fail(id: string, title: string, code: string, detail: string, hint?: string): DoctorCheck {
  return { id, title, status: 'fail', code, detail, ...(hint === undefined ? {} : { hint }) };
}

function skip(id: string, title: string, code: string, detail: string): DoctorCheck {
  return { id, title, status: 'skipped', code, detail };
}

function runCommand(
  command: string,
  args: readonly string[],
  timeoutMs = 15000,
): {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: string;
} {
  try {
    const result = spawnSync(command, [...args], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: timeoutMs,
    });
    if (result.error !== undefined) {
      const code = (result.error as NodeJS.ErrnoException).code ?? result.error.name;
      return {
        ok: false,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        error: `${code}: ${result.error.message}`,
      };
    }
    return {
      ok: result.status === 0,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      ...(result.status === 0 ? {} : { error: `退出码 ${String(result.status)}` }),
    };
  } catch (error) {
    return { ok: false, stdout: '', stderr: '', error: errorMessage(error) };
  }
}

function parseSemver(
  value: string,
): { major: number; minor: number; patch: number; prerelease: readonly string[] } | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    value.trim(),
  );
  if (match === null) return undefined;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
  };
}

function compareSemver(
  left: { major: number; minor: number; patch: number; prerelease: readonly string[] },
  right: { major: number; minor: number; patch: number; prerelease: readonly string[] },
): number {
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
  if (left.prerelease.length === 0) return 1;
  if (right.prerelease.length === 0) return -1;
  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const a = left.prerelease[index];
    const b = right.prerelease[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    if (a === b) continue;
    const aNumeric = /^\d+$/.test(a);
    const bNumeric = /^\d+$/.test(b);
    if (aNumeric && bNumeric) return Number(a) < Number(b) ? -1 : 1;
    if (aNumeric) return -1;
    if (bNumeric) return 1;
    return a < b ? -1 : 1;
  }
  return 0;
}

/**
 * DSH 版本是否落在 `engines.dsh` 范围（当前仅 `^0.3.0-rc.1`，即 >=0.3.0-rc.1 且 <0.4.0）。
 * 独立实现避免为 CLI 增加 semver 依赖；范围语法不支持时按不满足处理（fail-closed）。
 */
export function dshVersionSatisfiesEngine(
  version: string,
  range: string = DSH_ENGINES_RANGE,
): boolean {
  const parsedVersion = parseSemver(version);
  const match = /^\^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(range.trim());
  if (parsedVersion === undefined || match === null) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const prerelease = match[4] === undefined ? [] : match[4].split('.');
  const lower = { major, minor, patch, prerelease };
  const upper =
    major === 0
      ? { major: 0, minor: minor + 1, patch: 0, prerelease: [] }
      : { major: major + 1, minor: 0, patch: 0, prerelease: [] };
  return compareSemver(parsedVersion, lower) >= 0 && compareSemver(parsedVersion, upper) < 0;
}

/** DSH 0.3.0-rc.1 的 engines.node 为 `^24.22.3 || >=26.13.1`。 */
export function dshNodeVersionSupported(version: string): boolean {
  const parsed = parseSemver(version);
  if (parsed === undefined) return false;
  const first = { major: 24, minor: 22, patch: 3, prerelease: [] };
  const second = { major: 26, minor: 13, patch: 1, prerelease: [] };
  const within24 = parsed.major === 24 && compareSemver(parsed, first) >= 0;
  const atLeast26 =
    parsed.major > 26 || (parsed.major === 26 && compareSemver(parsed, second) >= 0);
  return within24 || atLeast26;
}

function findDshInstallDir(context: DoctorContext): string | undefined {
  const explicit = context.env.DSH_INSTALL_DIR;
  if (typeof explicit === 'string' && explicit.trim() !== '') {
    const dir = resolve(explicit.trim());
    if (existsSync(join(dir, 'package.json'))) return dir;
  }
  const probe = runCommand(context.platform === 'win32' ? 'where.exe' : 'which', ['dsh'], 4000);
  if (!probe.ok) return undefined;
  for (const rawLine of probe.stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '') continue;
    let current = dirname(line);
    for (let depth = 0; depth < 8; depth += 1) {
      for (const candidate of [
        join(current, '@deepseek-ai', 'dsh', 'package.json'),
        join(current, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
      ]) {
        if (!existsSync(candidate)) continue;
        try {
          const manifest = JSON.parse(readFileSync(candidate, 'utf8')) as { name?: unknown };
          if (manifest.name === '@deepseek-ai/dsh') return dirname(candidate);
        } catch {
          // 忽略损坏的 package.json
        }
      }
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return undefined;
}

function findDshPackagesDir(installDir: string): string | undefined {
  for (const candidate of [
    dirname(installDir),
    join(installDir, 'node_modules', '@deepseek-ai'),
    join(dirname(installDir), '..', '..', 'node_modules', '@deepseek-ai'),
  ]) {
    if (existsSync(join(candidate, 'dsh-tools', 'package.json'))) return resolve(candidate);
  }
  return undefined;
}

function readTextIfExists(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

interface DshCapabilityProbe {
  readonly id: string;
  readonly label: string;
  readonly files: readonly string[];
  readonly markers: readonly string[];
}

const DSH_CAPABILITY_PROBES: readonly DshCapabilityProbe[] = [
  {
    id: 'tool.preExecute',
    label: 'tools/pre-execute 前置拦截',
    files: ['dsh-tools/lib/index.js', 'dsh-cordis-host-runner/lib/index.js'],
    markers: ['tools/pre-execute'],
  },
  {
    id: 'tool.guard',
    label: 'ctx.tools.guard 同步守卫',
    files: ['dsh-tools/lib/index.js'],
    markers: ['tools.guard()'],
  },
  {
    id: 'fs.intent',
    label: 'fs/*-intent 文件意图闸',
    files: [
      'dsh-tool-fs/lib/index.js',
      'dsh-fs-observation-policy/lib/index.js',
      'dsh-cordis-host-runner/lib/index.js',
    ],
    markers: ['fs/write-intent'],
  },
  {
    id: 'cua.prepare',
    label: 'cua/operation-prepare 观察钩子',
    files: ['dsh-cua/lib/index.js'],
    markers: ['cua/operation-prepare'],
  },
  {
    id: 'approval',
    label: '人工审批（dsh-user-approval，ask 判定）',
    files: ['dsh-user-approval/lib/index.js'],
    markers: [],
  },
  {
    id: 'postExecute',
    label: 'tools/post-execute 结果脱敏',
    files: [
      'dsh-tool-fs-search/lib/index.js',
      'dsh-spill-policy/lib/index.js',
      'dsh-repeat-tool-reminder/lib/index.js',
      'dsh-cordis-host-runner/lib/index.js',
    ],
    markers: ['tools/post-execute'],
  },
  {
    id: 'mcp',
    label: 'MCP 客户端（dsh-mcp-client）',
    files: ['dsh-mcp-client/lib/index.js'],
    markers: [],
  },
  {
    id: 'sessionInterrupt',
    label: '会话中断（agent.cancel hook）',
    files: ['dsh-agent-loop/lib/index.js'],
    markers: ['kind: "hook"'],
  },
];

function probeDshCapabilities(packagesDir: string): {
  readonly present: string[];
  readonly missing: string[];
} {
  const present: string[] = [];
  const missing: string[] = [];
  for (const probe of DSH_CAPABILITY_PROBES) {
    let satisfied = false;
    for (const relative of probe.files) {
      const text = readTextIfExists(join(packagesDir, relative));
      if (text === undefined) continue;
      if (probe.markers.length === 0 || probe.markers.some((marker) => text.includes(marker))) {
        satisfied = true;
        break;
      }
    }
    if (satisfied) present.push(probe.id);
    else missing.push(probe.id);
  }
  return { present, missing };
}

async function daemonRequest(
  runtime: RuntimeInfo,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<
  | { readonly ok: true; readonly status: number; readonly body: unknown }
  | { readonly ok: false; readonly status?: number; readonly error: string }
> {
  try {
    const response = await fetch(`http://127.0.0.1:${runtime.port}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${runtime.token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(3000),
    });
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = undefined;
    }
    if (!response.ok) {
      const message =
        isRecord(payload) && isRecord(payload.error) && typeof payload.error.message === 'string'
          ? payload.error.message
          : undefined;
      return {
        ok: false,
        status: response.status,
        error:
          message === undefined ? `HTTP ${response.status}` : `HTTP ${response.status}：${message}`,
      };
    }
    return { ok: true, status: response.status, body: payload };
  } catch (error) {
    return { ok: false, error: `无法连接 bmd：${errorMessage(error)}` };
  }
}

function runningRuntime(context: DoctorContext): RuntimeInfo | undefined {
  const runtime = readRuntime(context.dataDir);
  if (runtime === undefined || !isProcessAlive(runtime.pid)) return undefined;
  return runtime;
}

function loadConfigForContext(
  context: DoctorContext,
):
  | { readonly ok: true; readonly config: BoundaryConfig }
  | { readonly ok: false; readonly message: string } {
  if (context.configPath === undefined || !existsSync(context.configPath)) {
    return {
      ok: false,
      message: `未找到配置文件（已尝试：${context.configCandidates.join('、')}）`,
    };
  }
  try {
    return { ok: true, config: loadBoundaryConfigFile(context.configPath) };
  } catch (error) {
    if (error instanceof BoundaryConfigError) {
      return {
        ok: false,
        message: error.issues
          .map((issue) => `[${issue.code}] ${issue.path}: ${issue.message}`)
          .join('；'),
      };
    }
    return { ok: false, message: errorMessage(error) };
  }
}

const defaultProbes: DoctorProbes = {
  platform(context) {
    if (context.platform !== 'win32') {
      return fail(
        'platform',
        '平台',
        'BM_DOCTOR_UNSUPPORTED_PLATFORM',
        `当前平台 ${context.platform}；v1 只承诺 Windows 10 22H2 / Windows 11`,
        '在 Windows 上运行 bm doctor；macOS/Linux 不在 v1 范围',
      );
    }
    return pass('platform', '平台', `Windows ${release()}（win32）`);
  },
  node() {
    const version = process.versions.node;
    const semver = parseSemver(version);
    if (semver === undefined || semver.major < 24) {
      return fail(
        'node',
        'Node.js',
        'BM_DOCTOR_NODE_VERSION',
        `Node v${version} 不满足仓库要求（>=24）`,
        '升级 Node 到 >=24（DSH 0.3.0 需要满足其 engines.node 的版本）',
      );
    }
    const supported = dshNodeVersionSupported(version);
    if (!supported) {
      return warn(
        'node',
        'Node.js',
        'BM_DOCTOR_NODE_DSH_ENGINE',
        `v${version}（仓库要求 >=24；但 DSH 0.3.0-rc.1 的 engines.node 为 ^24.22.3 || >=26.13.1）`,
        '请用满足 DSH engines.node 的 Node 启动 DSH（本机启动器固定 node 24.22.3，见 AGENTS.md）',
      );
    }
    return pass('node', 'Node.js', `v${version}（满足仓库 >=24 与 DSH ^24.22.3 || >=26.13.1）`);
  },
  powershell(context) {
    if (context.platform !== 'win32') {
      return skip('powershell', 'PowerShell', 'BM_DOCTOR_SKIPPED_PLATFORM', '非 Windows，跳过');
    }
    const result = runCommand('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      '$PSVersionTable.PSVersion.ToString()',
    ]);
    if (!result.ok) {
      return fail(
        'powershell',
        'PowerShell',
        'BM_DOCTOR_POWERSHELL_UNAVAILABLE',
        `无法运行 Windows PowerShell：${result.error ?? result.stderr.trim() ?? '未知错误'}`,
        'DPAPI、WMI 进程采样与部分扫描能力依赖 Windows PowerShell 5.1',
      );
    }
    const version = result.stdout.trim();
    if (version === '') {
      return fail(
        'powershell',
        'PowerShell',
        'BM_DOCTOR_POWERSHELL_UNAVAILABLE',
        'PowerShell 未输出版本号',
      );
    }
    return pass('powershell', 'PowerShell', `PowerShell ${version}`);
  },
  dotnet(context) {
    if (context.platform !== 'win32') {
      return skip('dotnet', '.NET', 'BM_DOCTOR_SKIPPED_PLATFORM', '非 Windows，跳过');
    }
    const result = runCommand('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      '$v=[Environment]::Version.ToString(); [Console]::Out.Write($v)',
    ]);
    if (!result.ok) {
      return fail(
        'dotnet',
        '.NET',
        'BM_DOCTOR_DOTNET_UNAVAILABLE',
        `无法探测 .NET：${result.error ?? result.stderr.trim() ?? '未知错误'}`,
        'DPAPI（ProtectedData）与 WMI 采样依赖 Windows PowerShell 自带 .NET Framework',
      );
    }
    const framework = result.stdout.trim();
    // .NET Framework 的 [Environment]::Version 是四段版本号（如 4.0.30319.42000），
    // 不能用三段 SemVer 解析器；这里只需要确认主版本 >= 4。
    const frameworkMajor = /^(\d+)\./.exec(framework);
    if (frameworkMajor === null || Number(frameworkMajor[1]) < 4) {
      return fail(
        'dotnet',
        '.NET',
        'BM_DOCTOR_DOTNET_VERSION',
        `.NET Framework CLR 版本 ${framework || '未知'} 不满足要求（>=4.0）`,
      );
    }
    const dotnetCli = runCommand('dotnet.exe', ['--version'], 8000);
    const cliNote = dotnetCli.ok ? `；dotnet CLI ${dotnetCli.stdout.trim()}` : '';
    return pass(
      'dotnet',
      '.NET',
      `.NET Framework CLR ${framework}（Windows PowerShell 宿主）${cliNote}`,
    );
  },
  dpapi(context) {
    if (context.platform !== 'win32') {
      return skip('dpapi', 'DPAPI', 'BM_DOCTOR_SKIPPED_PLATFORM', '非 Windows，跳过');
    }
    const marker = `bm-doctor-dpapi-${process.pid}-${context.now.getTime()}`;
    const script = [
      "$ErrorActionPreference='Stop'",
      'Add-Type -AssemblyName System.Security',
      `$bytes=[Text.Encoding]::UTF8.GetBytes('${marker}')`,
      '$scope=[Security.Cryptography.DataProtectionScope]::CurrentUser',
      '$protected=[Security.Cryptography.ProtectedData]::Protect($bytes,$null,$scope)',
      '$plain=[Security.Cryptography.ProtectedData]::Unprotect($protected,$null,$scope)',
      '[Console]::Out.Write([Text.Encoding]::UTF8.GetString($plain))',
    ].join('; ');
    const result = runCommand('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      script,
    ]);
    if (!result.ok) {
      return fail(
        'dpapi',
        'DPAPI',
        'BM_DOCTOR_DPAPI_UNAVAILABLE',
        `DPAPI Protect/Unprotect 往返失败：${result.error ?? result.stderr.trim() ?? '未知错误'}`,
        'KEK 依赖 Windows DPAPI（CurrentUser）；在当前用户会话下重试',
      );
    }
    if (result.stdout.trim() !== marker) {
      return fail(
        'dpapi',
        'DPAPI',
        'BM_DOCTOR_DPAPI_ROUNDTRIP_MISMATCH',
        'DPAPI 往返结果与探针不一致',
      );
    }
    return pass('dpapi', 'DPAPI', 'Protect/Unprotect 往返成功（CurrentUser）');
  },
  async bmd(context) {
    const runtime = readRuntime(context.dataDir);
    if (runtime === undefined) {
      if (!existsSync(runtimeFilePath(context.dataDir))) {
        return fail(
          'bmd',
          'bmd',
          'BM_DOCTOR_DAEMON_NOT_RUNNING',
          `bmd 未运行：未找到 ${runtimeFilePath(context.dataDir)}`,
          '先启动 bmd（node packages/daemon/dist/bin.js 或 npm run dev），确认数据目录一致（--data-dir / BM_DATA_DIR）',
        );
      }
      return fail(
        'bmd',
        'bmd',
        'BM_DOCTOR_RUNTIME_INVALID',
        `runtime.json 无法解析或字段非法：${runtimeFilePath(context.dataDir)}`,
        '删除陈旧的 runtime.json 后重新启动 bmd',
      );
    }
    if (!isProcessAlive(runtime.pid)) {
      return fail(
        'bmd',
        'bmd',
        'BM_DOCTOR_DAEMON_STALE_RUNTIME',
        `runtime.json 指向的进程 ${runtime.pid} 不存在（陈旧发现文件）`,
        '删除陈旧的 runtime.json 后重新启动 bmd',
      );
    }
    const health = await daemonRequest(runtime, 'GET', '/v1/health');
    if (!health.ok) {
      return fail(
        'bmd',
        'bmd',
        'BM_DOCTOR_DAEMON_UNREACHABLE',
        `无法访问 bmd（127.0.0.1:${runtime.port}）：${health.error}`,
        '检查 bmd 进程与端口；必要时重启 bmd',
      );
    }
    const protocol = isRecord(health.body) ? health.body.protocolVersion : undefined;
    if (typeof protocol === 'number' && protocol !== PROTOCOL_VERSION) {
      return fail(
        'bmd',
        'bmd',
        'BM_DOCTOR_PROTOCOL_MISMATCH',
        `bmd protocol=${protocol} 与 CLI protocol=${PROTOCOL_VERSION} 不一致`,
        '重启 bmd 或更新 CLI 到同一版本',
      );
    }
    return pass(
      'bmd',
      'bmd',
      `运行中 pid=${runtime.pid} · 127.0.0.1:${runtime.port} · protocol=${
        typeof protocol === 'number' ? protocol : '?'
      } · startedAt=${runtime.startedAt}`,
    );
  },
  async dsh() {
    let info;
    try {
      info = await new DshAdapter().detect();
    } catch (error) {
      return fail(
        'dsh',
        'DSH 版本',
        'BM_DOCTOR_DSH_PROBE_FAILED',
        `DSH 探测失败：${errorMessage(error)}`,
      );
    }
    if (!info.installed) {
      return fail(
        'dsh',
        'DSH 版本',
        'BM_DOCTOR_DSH_NOT_FOUND',
        '未检测到 DSH（dsh --version 不可用，且 DSH_INSTALL_DIR 未指向有效安装）',
        '安装 DSH 0.3.0-rc.1 并确保 dsh 在 PATH 中，或设置 DSH_INSTALL_DIR 指向 @deepseek-ai/dsh 安装目录',
      );
    }
    if (info.version === undefined) {
      return fail(
        'dsh',
        'DSH 版本',
        'BM_DOCTOR_DSH_VERSION_UNKNOWN',
        '已检测到 DSH 但无法识别版本号',
        '设置 DSH_INSTALL_DIR 指向 @deepseek-ai/dsh 安装目录，或确保 dsh --version 输出语义化版本',
      );
    }
    if (!dshVersionSatisfiesEngine(info.version)) {
      return fail(
        'dsh',
        'DSH 版本',
        'BM_DOCTOR_DSH_VERSION_UNSUPPORTED',
        `DSH ${info.version} 不满足 engines.dsh ${DSH_ENGINES_RANGE}`,
        '使用 DSH 0.3.0-rc.1（0.3.x）；升级 DSH 前按 dsh-upgrade-plugin 流程复核适配器',
      );
    }
    return pass('dsh', 'DSH 版本', `DSH ${info.version}（满足 engines.dsh ${DSH_ENGINES_RANGE}）`);
  },
  dshCapabilities(context) {
    const installDir = findDshInstallDir(context);
    if (installDir === undefined) {
      return fail(
        'dsh.capabilities',
        'DSH 能力位',
        'BM_DOCTOR_DSH_DIR_UNKNOWN',
        '无法定位 DSH 安装目录，不能探测钩子能力位（缺失能力会静默降级，因此按失败处理）',
        '设置 DSH_INSTALL_DIR 指向 @deepseek-ai/dsh 安装目录后重试',
      );
    }
    const packagesDir = findDshPackagesDir(installDir);
    if (packagesDir === undefined) {
      return fail(
        'dsh.capabilities',
        'DSH 能力位',
        'BM_DOCTOR_DSH_DIR_UNKNOWN',
        `无法定位 DSH 依赖包目录（安装目录 ${installDir} 同级的 @deepseek-ai 包）`,
        '确认 DSH 安装完整（npm/pnpm 安装，不是残缺拷贝）',
      );
    }
    const { present, missing } = probeDshCapabilities(packagesDir);
    if (missing.length > 0) {
      return fail(
        'dsh.capabilities',
        'DSH 能力位',
        'BM_DOCTOR_DSH_CAPABILITY_MISSING',
        `缺少能力位：${missing.join('、')}（已探测到：${present.join('、') || '无'}）`,
        '当前 DSH 版本可能与本适配器不兼容；不要继续安装 shield，先按 dsh-upgrade-plugin 流程复核',
      );
    }
    return pass(
      'dsh.capabilities',
      'DSH 能力位',
      `已探测到：${present.join(' / ')}（含审批、取消 hook / 会话中断、MCP 客户端）`,
    );
  },
  config(context) {
    if (context.configPath === undefined || !existsSync(context.configPath)) {
      return fail(
        'config',
        '配置',
        'BM_DOCTOR_CONFIG_MISSING',
        `未找到配置文件（已尝试：${context.configCandidates.join('、')}）`,
        '用 Studio 生成/保存配置，或通过 --config 指定配置文件',
      );
    }
    try {
      const config = loadBoundaryConfigFile(context.configPath);
      const resolved = resolveBoundaryConfig(config);
      const enabled = Object.entries(resolved.features)
        .filter(([, value]) => value)
        .map(([key]) => key);
      return pass(
        'config',
        '配置',
        `有效：${context.configPath}；features=[${enabled.join(', ') || '无'}]；guard 规则 ${
          resolved.guard.rules.length
        } 条；execAllowlist ${resolved.guard.execAllowlist.length} 条`,
      );
    } catch (error) {
      const detail =
        error instanceof BoundaryConfigError
          ? error.issues
              .map((issue) => `[${issue.code}] ${issue.path}: ${issue.message}`)
              .join('；')
          : errorMessage(error);
      return fail(
        'config',
        '配置',
        'BM_DOCTOR_CONFIG_INVALID',
        `配置校验失败：${detail}`,
        '修正配置后重新生成产物；配置校验失败不会进入半成品状态',
      );
    }
  },
  snapshot(context) {
    const dbPath = databaseFilePath(context.dataDir);
    if (!existsSync(dbPath)) {
      return fail(
        'snapshot',
        '策略快照',
        'BM_DOCTOR_DB_MISSING',
        `审计/快照数据库不存在：${dbPath}（bmd 尚未初始化）`,
        '启动 bmd 初始化数据目录，并用 Studio/bm build 签发策略快照',
      );
    }
    const keyPath = deviceKeyFilePath(context.dataDir);
    if (!existsSync(keyPath)) {
      return fail(
        'snapshot',
        '策略快照',
        'BM_DOCTOR_DEVICE_KEY_MISSING',
        `设备密钥不存在：${keyPath}`,
        '设备密钥由 bmd 首次启动生成；请先启动 bmd',
      );
    }
    let keys;
    try {
      keys = loadDeviceKeys(context.dataDir);
    } catch (error) {
      return fail(
        'snapshot',
        '策略快照',
        'BM_DOCTOR_DEVICE_KEY_CORRUPT',
        `设备密钥不可用：${errorMessage(error)}`,
      );
    }
    if (keys === undefined) {
      return fail(
        'snapshot',
        '策略快照',
        'BM_DOCTOR_DEVICE_KEY_MISSING',
        `设备密钥不存在：${keyPath}`,
      );
    }
    let active;
    try {
      const service = new SnapshotService(dbPath, hmacKeyBytes(keys), { readOnly: true });
      try {
        active = service.getActive();
      } finally {
        service.close();
      }
    } catch (error) {
      return fail(
        'snapshot',
        '策略快照',
        'BM_DOCTOR_SNAPSHOT_STORE_CORRUPT',
        `读取策略快照失败：${errorMessage(error)}`,
        '快照存储损坏或密钥不匹配；导出证据包保留现场后重新初始化/签发',
      );
    }
    if (active === undefined) {
      return fail(
        'snapshot',
        '策略快照',
        'BM_DOCTOR_SNAPSHOT_MISSING',
        '当前没有生效的策略快照',
        '在 Studio 生成产物或运行 bm build 以签发快照',
      );
    }
    const verification = verifySnapshot(active, hmacKeyBytes(keys));
    if (!verification.valid) {
      return fail(
        'snapshot',
        '策略快照',
        'BM_DOCTOR_SNAPSHOT_SIGNATURE_INVALID',
        `策略快照签名无效：${verification.reason ?? 'unknown'}`,
      );
    }
    if (isSnapshotExpired(active, context.now)) {
      return fail(
        'snapshot',
        '策略快照',
        'BM_DOCTOR_SNAPSHOT_EXPIRED',
        `策略快照 v${active.version} 已过期（expiresAt=${active.expiresAt}）；插件将按降级策略处理`,
        '重新运行 bm build（会在 TTL 外签发新快照）或由 bmd 重新签发',
      );
    }
    const configResult = loadConfigForContext(context);
    if (configResult.ok) {
      try {
        const compiled = compileBoundaryPolicy(configResult.config);
        if (canonicalJson(compiled.body) !== canonicalJson(active.body)) {
          return warn(
            'snapshot',
            '策略快照',
            'BM_DOCTOR_SNAPSHOT_DRIFT',
            `v${active.version} 有效（${active.issuedAt} ~ ${active.expiresAt}），但与当前配置编译结果不一致`,
            '配置已变更：重新运行 bm build / 在 Studio 生成产物以签发新快照',
          );
        }
      } catch {
        // 配置编译失败由 config 检查报出，这里不重复报错。
      }
    }
    return pass(
      'snapshot',
      '策略快照',
      `v${active.version} 有效（${active.issuedAt} ~ ${active.expiresAt}），HMAC 验签通过，与当前配置一致`,
    );
  },
  audit(context) {
    const dbPath = databaseFilePath(context.dataDir);
    if (!existsSync(dbPath)) {
      return warn(
        'audit',
        '审计链',
        'BM_DOCTOR_AUDIT_DB_MISSING',
        `审计数据库尚不存在（${dbPath}；bmd 尚未初始化，不视为链损坏）`,
      );
    }
    let store: AuditStore | undefined;
    try {
      store = new AuditStore(dbPath, { readOnly: true });
      const result = store.verifyChain();
      if (!result.ok) {
        const firstBreak = result.firstBreak;
        return fail(
          'audit',
          '审计链',
          'BM_DOCTOR_AUDIT_CHAIN_BROKEN',
          `审计哈希链校验失败：首个断点 seq=${firstBreak?.seq ?? '?'}（${
            firstBreak?.reason ?? 'unknown'
          }）${firstBreak?.message === undefined ? '' : `：${firstBreak.message}`}`,
          '立即导出证据包并保留现场（bm evidence export / bm audit verify --since ...）；不要继续改写审计库',
        );
      }
      return pass(
        'audit',
        '审计链',
        `哈希链完整：事件 ${result.checkedEvents} 条（seq ${
          result.firstSeq ?? '-'
        }–${result.lastSeq ?? '-'}），锚点 ${result.checkedAnchors} 个`,
      );
    } catch (error) {
      return fail(
        'audit',
        '审计链',
        'BM_DOCTOR_AUDIT_UNAVAILABLE',
        `无法读取审计数据库：${errorMessage(error)}`,
      );
    } finally {
      store?.close();
    }
  },
  async vault(context) {
    const runtime = runningRuntime(context);
    if (runtime === undefined) {
      return skip(
        'vault.kek',
        'vault KEK',
        'BM_DOCTOR_SKIPPED_DAEMON',
        'bmd 未运行，无法查询 vault 状态（先启动 bmd）',
      );
    }
    const status = await daemonRequest(runtime, 'GET', '/v1/vault/status');
    if (!status.ok) {
      return fail(
        'vault.kek',
        'vault KEK',
        'BM_DOCTOR_VAULT_UNAVAILABLE',
        `无法查询 vault 状态：${status.error}`,
        '确认 bmd 的 vault 模块已注册（/v1/vault/status）',
      );
    }
    const body = isRecord(status.body) ? status.body : {};
    const kek = isRecord(body.kekProvider) ? body.kekProvider : {};
    const entries = isRecord(body.entries) ? body.entries : {};
    const providerId = typeof kek.id === 'string' ? kek.id : 'unknown';
    const osBound = kek.osBound === true;
    if (context.platform === 'win32' && (providerId !== 'windows-dpapi' || !osBound)) {
      return fail(
        'vault.kek',
        'vault KEK',
        'BM_DOCTOR_KEK_NOT_OS_BOUND',
        `KEK provider=${providerId}，osBound=${osBound}；未使用 Windows DPAPI`,
        'Windows v1 必须使用 windows-dpapi；不要以 file-degraded 运行',
      );
    }
    return pass(
      'vault.kek',
      'vault KEK',
      `provider=${providerId}（osBound=${osBound}）· 条目 ${String(entries.total ?? '?')}（活跃 ${String(
        entries.active ?? '?',
      )}）`,
    );
  },
  async twofa(context) {
    const runtime = runningRuntime(context);
    if (runtime === undefined) {
      return skip(
        'twofa',
        '双因素认证',
        'BM_DOCTOR_SKIPPED_DAEMON',
        'bmd 未运行，无法查询 2FA 状态（先启动 bmd）',
      );
    }
    const status = await daemonRequest(runtime, 'GET', '/v1/2fa/status');
    if (!status.ok) {
      return fail(
        'twofa',
        '双因素认证',
        'BM_DOCTOR_TWOFA_UNAVAILABLE',
        `无法查询 2FA 状态：${status.error}`,
      );
    }
    const body = isRecord(status.body) ? status.body : {};
    const enrolled = body.totpEnrolled === true;
    const pending = typeof body.pendingChallenges === 'number' ? body.pendingChallenges : 0;
    const configResult = loadConfigForContext(context);
    const featureEnabled =
      configResult.ok && resolveBoundaryConfig(configResult.config).features.twoFactor;
    if (featureEnabled && !enrolled) {
      return warn(
        'twofa',
        '双因素认证',
        'BM_DOCTOR_TOTP_NOT_ENROLLED',
        `features.twoFactor=true 但 TOTP 尚未登记（pending=${pending}）`,
        '先登记 TOTP（Studio 2FA 页或 bm twofa enroll），否则读取密钥类挑战无法用 TOTP 批准',
      );
    }
    return pass(
      'twofa',
      '双因素认证',
      `模块可用：totpEnrolled=${enrolled} · pendingChallenges=${pending} · totpLocked=${
        body.totpLocked === true
      }`,
    );
  },
  async mcp(context) {
    const runtime = runningRuntime(context);
    if (runtime === undefined) {
      return skip(
        'mcp',
        'MCP 工具面',
        'BM_DOCTOR_SKIPPED_DAEMON',
        'bmd 未运行，无法探测 /mcp（先启动 bmd）',
      );
    }
    const response = await daemonRequest(runtime, 'POST', '/mcp', {
      jsonrpc: '2.0',
      id: 'bm-doctor',
      method: 'tools/list',
      params: {},
    });
    if (!response.ok) {
      return fail(
        'mcp',
        'MCP 工具面',
        'BM_DOCTOR_MCP_UNAVAILABLE',
        `MCP 端点 /mcp 不可用：${response.error}`,
      );
    }
    const result =
      isRecord(response.body) && isRecord(response.body.result) ? response.body.result : {};
    const tools = Array.isArray(result.tools) ? result.tools : [];
    const names = tools
      .map((tool) => (isRecord(tool) && typeof tool.name === 'string' ? tool.name : undefined))
      .filter((name): name is string => name !== undefined);
    const missing = MCP_TOOL_NAMES.filter((name) => !names.includes(name));
    if (missing.length > 0) {
      return fail(
        'mcp',
        'MCP 工具面',
        'BM_DOCTOR_MCP_TOOLS_MISSING',
        `MCP tools/list 缺少工具：${missing.join('、')}`,
      );
    }
    return pass('mcp', 'MCP 工具面', `POST /mcp tools/list 可用：${names.join(' / ')}`);
  },
  async scan(context) {
    let ruleCount: number;
    try {
      ruleCount = listBuiltinScanRules().length;
    } catch (error) {
      return fail(
        'scan',
        '脱敏扫描',
        'BM_DOCTOR_SCAN_UNAVAILABLE',
        `扫描规则包不可用：${errorMessage(error)}`,
      );
    }
    if (ruleCount === 0) {
      return fail('scan', '脱敏扫描', 'BM_DOCTOR_SCAN_EMPTY', '扫描规则包为空');
    }
    const runtime = runningRuntime(context);
    if (runtime === undefined) {
      return warn(
        'scan',
        '脱敏扫描',
        'BM_DOCTOR_SCAN_MODULE_UNCHECKED',
        `静态规则包 ${SCAN_RULES_VERSION} 可用（${ruleCount} 条内置规则）；bmd 未运行，无法确认 daemon scan 模块`,
      );
    }
    const status = await daemonRequest(runtime, 'GET', '/v1/scan/status');
    if (!status.ok) {
      return fail(
        'scan',
        '脱敏扫描',
        'BM_DOCTOR_SCAN_MODULE_UNAVAILABLE',
        `bmd 的 scan 模块不可用（GET /v1/scan/status）：${status.error}`,
        '确认 daemon 模块注册表包含 scan（packages/daemon/src/modules.ts）并重启 bmd',
      );
    }
    const body = isRecord(status.body) ? status.body : {};
    const tool = isRecord(body.tool) ? body.tool : {};
    return pass(
      'scan',
      '脱敏扫描',
      `静态规则包 ${SCAN_RULES_VERSION}：${ruleCount} 条；bmd 模块可用（${
        typeof tool.name === 'string' ? tool.name : 'scan'
      } v${typeof tool.version === 'string' ? tool.version : '?'}，daemon 规则数 ${String(
        body.ruleCount ?? '?',
      )}）`,
    );
  },
  git() {
    const result = runCommand('git', ['--version'], 6000);
    if (!result.ok) {
      return warn(
        'git',
        'git',
        'BM_DOCTOR_GIT_UNAVAILABLE',
        `未检测到 git（${result.error ?? '未知错误'}）；工作树扫描仍可用，git 历史扫描不可用`,
      );
    }
    return pass('git', 'git', result.stdout.trim());
  },
};

function createContext(options: DoctorOptions): DoctorContext {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const dataDir = resolveDataDir(
    options.dataDir === undefined ? undefined : resolve(cwd, options.dataDir),
  );
  const candidates: string[] = [];
  if (options.config !== undefined) {
    candidates.push(resolve(cwd, options.config));
  } else {
    candidates.push(join(dataDir, 'boundary.config.yaml'));
    candidates.push(join(cwd, 'boundary.config.yaml'));
  }
  const configPath = candidates.find((candidate) => existsSync(candidate));
  return {
    dataDir,
    ...(configPath === undefined ? {} : { configPath }),
    configCandidates: candidates,
    env,
    platform: options.platform ?? process.platform,
    cwd,
    now: options.now ?? new Date(),
  };
}

/** 汇总所有探测得到报告。测试可注入 DoctorProbes 覆盖真实外部探测。 */
export async function collectDoctorReport(
  options: DoctorOptions = {},
  probes: DoctorProbes = defaultProbes,
): Promise<DoctorReport> {
  const context = createContext(options);
  const checks: DoctorCheck[] = [];
  for (const spec of CHECK_ORDER) {
    let check: DoctorCheck;
    try {
      const raw = await probes[spec.key](context);
      check = {
        ...raw,
        id: spec.id,
        title: spec.title,
      };
    } catch (error) {
      check = fail(
        spec.id,
        spec.title,
        'BM_DOCTOR_PROBE_ERROR',
        `探测异常：${errorMessage(error)}`,
      );
    }
    checks.push(check);
  }
  const summary: DoctorSummary = {
    ok: checks.filter((check) => check.status === 'ok').length,
    warn: checks.filter((check) => check.status === 'warn').length,
    fail: checks.filter((check) => check.status === 'fail').length,
    skipped: checks.filter((check) => check.status === 'skipped').length,
  };
  return {
    ok: summary.fail === 0,
    generatedAt: context.now.toISOString(),
    platform: context.platform,
    osRelease: release(),
    node: process.versions.node,
    dataDir: context.dataDir,
    ...(context.configPath === undefined ? {} : { configPath: context.configPath }),
    summary,
    checks,
  };
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = [];
  lines.push('Boundary Manager 能力自检（bm doctor）');
  lines.push(`平台：${report.platform} · ${report.osRelease} · Node v${report.node}`);
  lines.push(`数据目录：${report.dataDir}`);
  lines.push(`配置文件：${report.configPath ?? '（未找到）'}`);
  lines.push('');
  const tag: Readonly<Record<DoctorStatus, string>> = {
    ok: ' OK ',
    warn: 'WARN',
    fail: 'FAIL',
    skipped: 'SKIP',
  };
  for (const check of report.checks) {
    lines.push(`[${tag[check.status]}] ${check.title}：${check.detail}`);
    if (check.code !== undefined) {
      lines.push(`       code=${check.code}`);
    }
    if (check.hint !== undefined) {
      lines.push(`       → ${check.hint}`);
    }
  }
  lines.push('');
  lines.push(
    `结果：通过 ${report.summary.ok} · 警告 ${report.summary.warn} · 失败 ${report.summary.fail} · 跳过 ${report.summary.skipped} —— ${
      report.ok ? '通过' : '未通过（存在 FAIL）'
    }`,
  );
  lines.push(
    '说明：能力缺失会以 FAIL 明确报出，不会静默降级；SKIP 仅表示因前置失败（如 bmd 未运行）或非 Windows 无法探测。',
  );
  return lines.join('\n');
}

function parseArgs(argv: readonly string[]):
  | {
      readonly ok: true;
      readonly options: {
        readonly dataDir?: string;
        readonly config?: string;
        readonly json: boolean;
        readonly help: boolean;
      };
    }
  | { readonly ok: false; readonly message: string } {
  const options: {
    dataDir?: string;
    config?: string;
    json: boolean;
    help: boolean;
  } = { json: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index] ?? '';
    if (raw === '--help' || raw === '-h') {
      options.help = true;
      continue;
    }
    if (raw === '--json') {
      options.json = true;
      continue;
    }
    if (!raw.startsWith('--')) return { ok: false, message: `多余参数 ${raw}` };
    const equals = raw.indexOf('=');
    const name = equals === -1 ? raw.slice(2) : raw.slice(2, equals);
    const inline = equals === -1 ? undefined : raw.slice(equals + 1);
    const takeValue = (): string | undefined => {
      if (inline !== undefined) return inline;
      const next = argv[index + 1];
      if (next === undefined) return undefined;
      index += 1;
      return next;
    };
    if (name === 'data-dir' || name === 'config') {
      const value = takeValue();
      if (value === undefined || value.trim() === '') {
        return { ok: false, message: `选项 --${name} 缺少值` };
      }
      if (name === 'data-dir') options.dataDir = value;
      else options.config = value;
      continue;
    }
    return { ok: false, message: `未知选项 --${name}` };
  }
  return { ok: true, options };
}

async function runDoctor(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    console.error(`bm doctor: ${parsed.message}`);
    return 1;
  }
  const { options } = parsed;
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  try {
    const report = await collectDoctorReport({
      ...(options.dataDir === undefined ? {} : { dataDir: options.dataDir }),
      ...(options.config === undefined ? {} : { config: options.config }),
    });
    if (options.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatDoctorReport(report));
    }
    return report.ok ? 0 : 1;
  } catch (error) {
    console.error(`bm doctor: ${errorMessage(error)}`);
    return 1;
  }
}

export const doctorCommand: CliCommand = {
  name: 'doctor',
  describe: '能力自检（Node/PowerShell/DPAPI/bmd/DSH/配置/审计/vault/scan）',
  run(argv: readonly string[]): Promise<number> {
    return runDoctor(argv);
  },
};

export { defaultProbes as doctorProbes };
