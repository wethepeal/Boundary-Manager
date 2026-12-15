/**
 * Boundary Manager 安装/卸载脚本共享工具（M7）。
 *
 * 设计目标：
 * - 只改指定 DSH profile 的 package.json / cordis.patch.yml / pnpm-lock.yaml（经 DSH 官方 plugin 命令），
 *   安装前先完整备份这些文件；任何失败都尝试回滚并保留备份供人工核对。
 * - 不写死机器相关路径到 bundle；bmd 自启用绝对路径的启动项（Windows 登录启动目录）。
 * - 所有输出为中文、可复现；不打印任何令牌/密钥。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const PACKAGE_NAME = '@boundary-manager/shield-dsh';
export const AUTOSTART_ENTRY_NAME = 'BoundaryManager-bmd.cmd';
export const AUTOSTART_MARKER = 'Boundary Manager bmd autostart';
export const BACKUP_DIR_NAME = 'install-backups';
export const PROFILE_FILES = Object.freeze([
  'package.json',
  'cordis.patch.yml',
  'cordis.yml',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
]);

export function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

export function parseArgs(argv, valueOptions, flagOptions) {
  const values = new Map();
  const flags = new Set();
  const valueSet = new Set(valueOptions);
  const flagSet = new Set(flagOptions);
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index] ?? '';
    if (!raw.startsWith('--')) {
      throw new Error(`未知参数：${raw}`);
    }
    const equals = raw.indexOf('=');
    const name = equals === -1 ? raw.slice(2) : raw.slice(2, equals);
    const inline = equals === -1 ? undefined : raw.slice(equals + 1);
    if (flagSet.has(name)) {
      if (inline !== undefined) throw new Error(`选项 --${name} 不接受值`);
      flags.add(name);
      continue;
    }
    if (!valueSet.has(name)) throw new Error(`未知选项：--${name}`);
    let value = inline;
    if (value === undefined) {
      value = argv[index + 1];
      if (value === undefined) throw new Error(`选项 --${name} 缺少值`);
      index += 1;
    }
    if (value.trim() === '') throw new Error(`选项 --${name} 缺少值`);
    values.set(name, value);
  }
  return {
    values,
    flags,
    has: (name) => flags.has(name),
    get: (name) => values.get(name),
  };
}

export function resolveDataDir(override, env = process.env) {
  if (override !== undefined && override.trim() !== '') return resolve(override);
  const envDir = env.BM_DATA_DIR;
  if (typeof envDir === 'string' && envDir.trim() !== '') return resolve(envDir);
  if (process.platform === 'win32') {
    const base = env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
    return join(base, 'BoundaryManager');
  }
  return join(env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'BoundaryManager');
}

export function resolveDshHome(override, env = process.env) {
  if (override !== undefined && override.trim() !== '') return resolve(override);
  const envHome = env.DSH_HOME;
  if (typeof envHome === 'string' && envHome.trim() !== '') return resolve(envHome);
  return join(homedir(), '.dsh');
}

export function resolveProfileDir(dshHome, profile) {
  if (!/^[A-Za-z0-9._-]+$/.test(profile)) {
    throw new Error(`profile 名称非法：${profile}（只允许字母、数字、点、下划线和短横线）`);
  }
  return join(dshHome, 'profiles', profile);
}

export function resolveStartupDir(override, env = process.env) {
  if (override !== undefined && override.trim() !== '') return resolve(override);
  const appData = env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
  return join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

export function readJsonFile(path) {
  try {
    return { ok: true, value: JSON.parse(readFileSync(path, 'utf8')) };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

export function writeJsonFile(path, value) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
}

export function sha256File(path) {
  return `sha256:${createHash('sha256').update(readFileSync(path)).digest('hex')}`;
}

function quoteCmdArg(value) {
  if (value === '') return '""';
  if (!/[\s"&|<>^()%!]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

/** 解析可执行文件（Windows 上 where.exe 会列出 dsh/dsh.cmd/dsh.ps1；优先 .cmd/.exe）。 */
export function resolveCommand(command) {
  if (/[\\/]/.test(command) || existsSync(command)) return command;
  const probe = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', [command], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  });
  if (probe.error !== undefined || probe.status !== 0) return command;
  const lines = (probe.stdout ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (lines.length === 0) return command;
  if (process.platform === 'win32') {
    const preferred = lines.find((line) => /\.(cmd|exe)$/i.test(line));
    if (preferred !== undefined) return preferred;
  }
  return lines[0] ?? command;
}

/**
 * 运行外部命令（dsh/pnpm/git 等）。
 * Windows 上 .cmd/.bat 需要一个 cmd.exe 壳；路径含空格时会正确加引号。
 */
export function runExternal(command, args, options = {}) {
  const resolved = resolveCommand(command);
  const isBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolved);
  const base = {
    encoding: 'utf8',
    windowsHide: true,
    timeout: options.timeoutMs ?? 180_000,
    env: options.env ?? process.env,
    cwd: options.cwd ?? repoRoot,
  };
  let result;
  if (isBatch || (process.platform === 'win32' && !/[\\/]/.test(command))) {
    const line = [resolved, ...args].map(quoteCmdArg).join(' ');
    result = spawnSync('cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
      ...base,
      windowsVerbatimArguments: true,
    });
  } else {
    result = spawnSync(resolved, [...args], base);
  }
  const errorCode = result.error?.code;
  return {
    ok: result.error === undefined && result.status === 0,
    status: result.status ?? null,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error:
      result.error === undefined
        ? result.status === 0
          ? undefined
          : `退出码 ${String(result.status)}`
        : `${errorCode ?? result.error.name}: ${result.error.message}`,
    command: resolved,
  };
}

export function printCommandFailure(prefix, result) {
  console.error(`${prefix}（${result.error ?? '未知错误'}）`);
  const stdout = result.stdout.trim();
  const stderr = result.stderr.trim();
  if (stdout !== '') console.error(`--- stdout ---\n${stdout.slice(-4000)}`);
  if (stderr !== '') console.error(`--- stderr ---\n${stderr.slice(-4000)}`);
}

/** 读取 DSH profile 的 package.json 状态；profile 未初始化返回 exists=false。 */
export function readProfileState(profileDir) {
  const manifestPath = join(profileDir, 'package.json');
  if (!existsSync(manifestPath)) return { exists: false, profileDir };
  const parsed = readJsonFile(manifestPath);
  if (!parsed.ok || typeof parsed.value !== 'object' || parsed.value === null) {
    return {
      exists: true,
      profileDir,
      corrupt: true,
      error: parsed.ok ? 'package.json 不是对象' : parsed.error,
    };
  }
  const manifest = parsed.value;
  const dependencies = manifest.dependencies ?? {};
  const bundles = Array.isArray(manifest.dsh?.profile?.bundles) ? manifest.dsh.profile.bundles : [];
  const hasDependency = Object.prototype.hasOwnProperty.call(dependencies, PACKAGE_NAME);
  const hasBundle = bundles.includes(PACKAGE_NAME);
  return {
    exists: true,
    corrupt: false,
    profileDir,
    manifestPath,
    manifest,
    dependencySpec: hasDependency ? dependencies[PACKAGE_NAME] : undefined,
    bundles,
    hasDependency,
    hasBundle,
    installed: hasDependency || hasBundle,
  };
}

export function installedPackageVersion(profileDir) {
  const packagePath = join(profileDir, 'node_modules', ...PACKAGE_NAME.split('/'), 'package.json');
  const parsed = readJsonFile(packagePath);
  if (!parsed.ok || typeof parsed.value !== 'object' || parsed.value === null) return undefined;
  return typeof parsed.value.version === 'string' ? parsed.value.version : undefined;
}

/** 备份 profile 的配置文件到 <dataDir>/install-backups/<profile>-<时间戳>/。 */
export function backupProfileFiles(profileDir, dataDir, profile, extra = {}) {
  const stamp = `${new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z')}-${process.pid}`;
  const backupDir = join(dataDir, BACKUP_DIR_NAME, `${profile}-${stamp}`);
  mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const files = [];
  for (const name of PROFILE_FILES) {
    const source = join(profileDir, name);
    if (!existsSync(source)) continue;
    copyFileSync(source, join(backupDir, name));
    files.push(name);
  }
  const record = {
    formatVersion: 1,
    profile,
    profileDir,
    packageName: PACKAGE_NAME,
    createdAt: new Date().toISOString(),
    files,
    ...extra,
  };
  const recordPath = join(backupDir, 'record.json');
  writeJsonFile(recordPath, record);
  return { backupDir, recordPath, record, files };
}

export function updateRecord(recordPath, patch) {
  const parsed = readJsonFile(recordPath);
  if (!parsed.ok || typeof parsed.value !== 'object' || parsed.value === null) {
    throw new Error(`无法读取安装记录：${recordPath}`);
  }
  const next = { ...parsed.value, ...patch, updatedAt: new Date().toISOString() };
  writeJsonFile(recordPath, next);
  return next;
}

/** 列出某 profile 的安装记录（按目录名升序 = 时间升序）。 */
export function listInstallRecords(dataDir, profile) {
  const root = join(dataDir, BACKUP_DIR_NAME);
  if (!existsSync(root)) return [];
  const out = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    const recordPath = join(dir, 'record.json');
    if (!existsSync(recordPath)) continue;
    const parsed = readJsonFile(recordPath);
    if (!parsed.ok || typeof parsed.value !== 'object' || parsed.value === null) continue;
    if (parsed.value.profile !== profile) continue;
    out.push({ dir, recordPath, record: parsed.value, name: entry.name });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

export function restoreProfileFiles(record, backupDir) {
  const restored = [];
  for (const name of record.files ?? []) {
    const source = join(backupDir, name);
    if (!existsSync(source)) continue;
    const target = join(record.profileDir, name);
    copyFileSync(source, target);
    restored.push(name);
  }
  return restored;
}

/**
 * 查找 bundle 产物目录：显式 --bundle > 仓库 dist/ > <dataDir>/studio/artifacts 中最新的。
 * 返回 { artifactDir, payloadDir, manifest }。
 */
export function resolveBundleArtifact(dataDir, explicit) {
  const candidates = [];
  if (explicit !== undefined) {
    candidates.push(resolve(explicit));
  } else {
    const roots = [join(repoRoot, 'dist'), join(dataDir, 'studio', 'artifacts')];
    for (const root of roots) {
      if (!existsSync(root)) continue;
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const dir = join(root, entry.name);
        if (existsSync(join(dir, 'bundle', 'package.json'))) candidates.push(dir);
      }
    }
  }
  const inspected = [];
  for (const artifactDir of candidates) {
    const payloadDir = existsSync(join(artifactDir, 'bundle', 'package.json'))
      ? join(artifactDir, 'bundle')
      : artifactDir;
    const manifestPath = join(artifactDir, 'MANIFEST.json');
    const manifestParsed = existsSync(manifestPath) ? readJsonFile(manifestPath) : undefined;
    let stamp = 0;
    try {
      stamp = statSync(join(artifactDir, 'bundle', 'package.json')).mtimeMs;
    } catch {
      try {
        stamp = statSync(join(payloadDir, 'package.json')).mtimeMs;
      } catch {
        stamp = 0;
      }
    }
    inspected.push({
      artifactDir: resolve(artifactDir),
      payloadDir: resolve(payloadDir),
      manifest: manifestParsed?.ok ? manifestParsed.value : undefined,
      manifestSha256: manifestParsed?.ok ? sha256File(manifestPath) : undefined,
      stamp,
    });
  }
  inspected.sort((a, b) => b.stamp - a.stamp);
  const chosen = inspected[0];
  if (chosen === undefined) {
    throw new Error(
      '未找到 DSH 产物（boundary-manager-dsh-*）。请先运行 `bm build --target dsh --out dist` 或在 Studio 生成产物，或显式传入 --bundle <产物目录>。',
    );
  }
  return chosen;
}

export function validateBundle(payloadDir) {
  const packagePath = join(payloadDir, 'package.json');
  const parsed = readJsonFile(packagePath);
  if (!parsed.ok) throw new Error(`bundle 损坏：无法读取 ${packagePath}（${parsed.error}）`);
  const pkg = parsed.value;
  if (pkg.name !== PACKAGE_NAME) {
    throw new Error(`bundle 损坏：package.json name=${String(pkg.name)}，期望 ${PACKAGE_NAME}`);
  }
  if (typeof pkg.version !== 'string' || pkg.version.trim() === '') {
    throw new Error('bundle 损坏：package.json 缺少 version');
  }
  const patch = pkg.dsh?.bundle?.patch;
  if (typeof patch !== 'string' || patch.trim() === '') {
    throw new Error('bundle 损坏：package.json 缺少 dsh.bundle.patch');
  }
  const patchPath = join(payloadDir, patch.replace(/^\.\//, ''));
  if (!existsSync(patchPath)) {
    throw new Error(`bundle 损坏：缺少 patch 文件 ${patchPath}`);
  }
  for (const required of ['index.js', 'plugin.js']) {
    if (!existsSync(join(payloadDir, required))) {
      throw new Error(`bundle 损坏：缺少 ${required}`);
    }
  }
  return { packagePath, packageJson: pkg, patchFile: patch };
}

export function parseSemver(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    String(value).trim(),
  );
  if (match === null) return undefined;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
  };
}

function compareSemver(left, right) {
  for (const key of ['major', 'minor', 'patch']) {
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

/** 简化的 `^x.y.z[-pre]` 判定（仅用于提示/预检；最终由 DSH 插件管理器裁决）。 */
export function satisfiesCaretRange(version, range) {
  const parsedVersion = parseSemver(version);
  const match = /^\^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(range).trim());
  if (parsedVersion === undefined || match === null) return undefined;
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

export function buildAutostartEntry(dataDir) {
  const nodeExe = process.execPath;
  const bin = join(repoRoot, 'packages', 'daemon', 'dist', 'bin.js');
  if (!existsSync(bin)) {
    throw new Error(`未找到 bmd 入口 ${bin}；请先运行 npm run build 再安装自启。`);
  }
  return [
    '@echo off',
    `rem ${AUTOSTART_MARKER} (installed by scripts/install.mjs)`,
    `set "BM_DATA_DIR=${dataDir}"`,
    `start "" /min "${nodeExe}" "${bin}"`,
    '',
  ].join('\r\n');
}
