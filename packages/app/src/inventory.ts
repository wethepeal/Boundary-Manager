import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { performance } from 'node:perf_hooks';

export type AppInventorySource = 'registry' | 'appx' | 'directory';

export interface InstalledApp {
  readonly id: string;
  readonly name: string;
  readonly exe?: string;
  readonly publisher?: string;
  readonly version?: string;
  readonly installLocation?: string;
  readonly source: AppInventorySource;
  readonly hash?: string;
}

export interface AppInventorySourceStatus {
  readonly source: AppInventorySource;
  readonly ok: boolean;
  readonly count: number;
  readonly error?: string;
}

export interface AppInventoryResult {
  readonly apps: readonly InstalledApp[];
  readonly sources: readonly AppInventorySourceStatus[];
  readonly durationMs: number;
  readonly platform: string;
}

export interface AppInventoryOptions {
  readonly sources?: readonly AppInventorySource[];
  /** 测试注入：执行 PowerShell 脚本并返回 stdout；默认启动 powershell.exe。 */
  readonly runPowerShell?: (script: string) => Promise<string>;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly dirs?: readonly string[];
  readonly includeHashes?: boolean;
  readonly maxDirectoryEntries?: number;
}

const DEFAULT_SOURCES: readonly AppInventorySource[] = ['registry', 'appx', 'directory'];

const REGISTRY_SCRIPT = String.raw`$ErrorActionPreference = 'SilentlyContinue'
$paths = @(
  'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
$items = @()
foreach ($p in $paths) {
  $items += Get-ItemProperty -Path $p -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName } |
    ForEach-Object {
      [pscustomobject]@{
        DisplayName = [string]$_.DisplayName
        Publisher = [string]$_.Publisher
        DisplayVersion = [string]$_.DisplayVersion
        InstallLocation = [string]$_.InstallLocation
        DisplayIcon = [string]$_.DisplayIcon
      }
    }
}
ConvertTo-Json -InputObject @($items) -Depth 3 -Compress`;

const APPX_SCRIPT = String.raw`$ErrorActionPreference = 'SilentlyContinue'
$items = @()
$items += Get-AppxPackage -ErrorAction SilentlyContinue | ForEach-Object {
  [pscustomobject]@{
    Name = [string]$_.Name
    Publisher = [string]$_.Publisher
    Version = [string]$_.Version
    InstallLocation = [string]$_.InstallLocation
  }
}
ConvertTo-Json -InputObject @($items) -Depth 3 -Compress`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function defaultRunPowerShell(script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: 20_000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error !== null) {
          reject(
            new Error(
              `${error.message}${stderr.trim() === '' ? '' : `：${stderr.trim().slice(0, 300)}`}`,
            ),
          );
          return;
        }
        resolve(stdout);
      },
    );
  });
}

function parsePowerShellArray(output: string): Record<string, unknown>[] {
  const cleaned = output.replace(/^\uFEFF/, '').trim();
  if (cleaned === '') return [];
  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  let parsed: unknown;
  if (start !== -1 && end > start) {
    parsed = JSON.parse(cleaned.slice(start, end + 1)) as unknown;
  } else {
    const objectStart = cleaned.indexOf('{');
    const objectEnd = cleaned.lastIndexOf('}');
    if (objectStart === -1 || objectEnd <= objectStart) return [];
    parsed = [JSON.parse(cleaned.slice(objectStart, objectEnd + 1)) as unknown];
  }
  if (!Array.isArray(parsed)) return isRecord(parsed) ? [parsed] : [];
  return parsed.filter(isRecord);
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function exeFromDisplayIcon(value: unknown): string | undefined {
  const icon = text(value);
  if (icon === undefined) return undefined;
  const quoted = /^"([^"]+\.exe)"/i.exec(icon);
  if (quoted?.[1] !== undefined) return quoted[1];
  const plain = /^(.+?\.exe)(?:,.*)?$/i.exec(icon);
  return plain?.[1];
}

function appId(source: AppInventorySource, name: string, exe?: string): string {
  const digest = createHash('sha1')
    .update(`${source}|${name.toLowerCase()}|${(exe ?? '').toLowerCase()}`, 'utf8')
    .digest('hex')
    .slice(0, 12);
  return `${source}-${digest}`;
}

function pushUnique(apps: InstalledApp[], keys: Set<string>, app: InstalledApp): void {
  const key = `${app.name.toLowerCase()}|${(app.exe ?? app.installLocation ?? '').toLowerCase()}`;
  if (keys.has(key)) return;
  keys.add(key);
  apps.push(app);
}

function defaultDirectories(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'win32') {
    const dirs: string[] = [];
    for (const key of ['ProgramFiles', 'ProgramFiles(x86)'] as const) {
      const value = env[key];
      if (typeof value === 'string' && value.trim() !== '') dirs.push(value);
    }
    const local = env.LOCALAPPDATA;
    if (typeof local === 'string' && local.trim() !== '') dirs.push(join(local, 'Programs'));
    return dirs;
  }
  if (platform === 'darwin') return ['/Applications'];
  return ['/usr/share/applications'];
}

function parseDesktopFile(filePath: string): { name?: string; exe?: string } {
  try {
    const content = readFileSync(filePath, 'utf8');
    let name: string | undefined;
    let exe: string | undefined;
    for (const line of content.split(/\r?\n/)) {
      if (name === undefined) {
        const nameMatch = /^Name=(.+)$/.exec(line);
        if (nameMatch?.[1] !== undefined) name = nameMatch[1].trim();
      }
      if (exe === undefined) {
        const execMatch = /^Exec=(.+)$/.exec(line);
        if (execMatch?.[1] !== undefined) {
          const first = /^"([^"]+)"|^(\S+)/.exec(execMatch[1].trim());
          exe = first?.[1] ?? first?.[2];
        }
      }
    }
    return { ...(name === undefined ? {} : { name }), ...(exe === undefined ? {} : { exe }) };
  } catch {
    return {};
  }
}

function scanDirectories(
  platform: NodeJS.Platform,
  dirs: readonly string[],
  maxEntries: number,
): InstalledApp[] {
  const apps: InstalledApp[] = [];
  for (const dir of dirs) {
    let entries;
    try {
      if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (apps.length >= maxEntries) return apps;
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const location = join(dir, entry.name);
      if (platform === 'win32') {
        let exeNames: string[] = [];
        try {
          exeNames = readdirSync(location, { withFileTypes: true })
            .filter((item) => item.isFile() && item.name.toLowerCase().endsWith('.exe'))
            .map((item) => item.name)
            .sort((left, right) => left.localeCompare(right));
        } catch {
          continue;
        }
        const preferred =
          exeNames.find((name) => name.toLowerCase() === `${entry.name.toLowerCase()}.exe`) ??
          exeNames.find((name) => !/unins|setup|update|crash|helper|service/i.test(name)) ??
          exeNames[0];
        if (preferred === undefined) continue;
        const exe = join(location, preferred);
        apps.push({
          id: appId('directory', entry.name, exe),
          name: entry.name,
          exe,
          installLocation: location,
          source: 'directory',
        });
      } else if (platform === 'darwin' && entry.name.endsWith('.app')) {
        apps.push({
          id: appId('directory', entry.name, location),
          name: entry.name.replace(/\.app$/i, ''),
          installLocation: location,
          source: 'directory',
        });
      }
    }
  }
  if (platform !== 'win32' && platform !== 'darwin') {
    for (const dir of dirs) {
      let files: string[] = [];
      try {
        if (!existsSync(dir)) continue;
        files = readdirSync(dir).filter((name) => name.endsWith('.desktop'));
      } catch {
        continue;
      }
      for (const file of files) {
        if (apps.length >= maxEntries) return apps;
        const parsed = parseDesktopFile(join(dir, file));
        if (parsed.name === undefined) continue;
        apps.push({
          id: appId('directory', parsed.name, parsed.exe),
          name: parsed.name,
          ...(parsed.exe === undefined ? {} : { exe: parsed.exe }),
          installLocation: join(dir, file),
          source: 'directory',
        });
      }
    }
  }
  return apps;
}

function appendHash(apps: InstalledApp[]): InstalledApp[] {
  return apps.map((app) => {
    if (app.exe === undefined) return app;
    try {
      if (!existsSync(app.exe) || !statSync(app.exe).isFile()) return app;
      const hash = createHash('sha256').update(readFileSync(app.exe)).digest('hex');
      return { ...app, hash };
    } catch {
      return app;
    }
  });
}

/**
 * 软件清单：Windows 注册表 Uninstall 键 + AppX/Get-AppxPackage + 常用安装目录扫描
 * （macOS / Linux 为最小目录扫描，v1 只承诺 Windows）。
 * 单个来源失败不会让整体失败，问题记录在 sources[].error 里。
 */
export async function listInstalledApps(
  options: AppInventoryOptions = {},
): Promise<AppInventoryResult> {
  const startedAt = performance.now();
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const sources = options.sources ?? DEFAULT_SOURCES;
  const runPowerShell = options.runPowerShell ?? defaultRunPowerShell;
  const statuses: AppInventorySourceStatus[] = [];
  const apps: InstalledApp[] = [];
  const keys = new Set<string>();

  for (const source of sources) {
    let added = 0;
    try {
      if (source === 'registry') {
        if (platform !== 'win32') {
          statuses.push({ source, ok: true, count: 0 });
          continue;
        }
        const rows = parsePowerShellArray(await runPowerShell(REGISTRY_SCRIPT));
        for (const row of rows) {
          const name = text(row.DisplayName);
          if (name === undefined) continue;
          const exe = exeFromDisplayIcon(row.DisplayIcon);
          const before = apps.length;
          pushUnique(apps, keys, {
            id: appId('registry', name, exe),
            name,
            ...(exe === undefined ? {} : { exe }),
            ...(text(row.Publisher) === undefined ? {} : { publisher: text(row.Publisher) }),
            ...(text(row.DisplayVersion) === undefined
              ? {}
              : { version: text(row.DisplayVersion) }),
            ...(text(row.InstallLocation) === undefined
              ? {}
              : { installLocation: text(row.InstallLocation) }),
            source: 'registry',
          });
          if (apps.length > before) added += 1;
        }
      } else if (source === 'appx') {
        if (platform !== 'win32') {
          statuses.push({ source, ok: true, count: 0 });
          continue;
        }
        const rows = parsePowerShellArray(await runPowerShell(APPX_SCRIPT));
        for (const row of rows) {
          const name = text(row.Name);
          if (name === undefined) continue;
          const before = apps.length;
          pushUnique(apps, keys, {
            id: appId('appx', name),
            name,
            ...(text(row.Publisher) === undefined ? {} : { publisher: text(row.Publisher) }),
            ...(text(row.Version) === undefined ? {} : { version: text(row.Version) }),
            ...(text(row.InstallLocation) === undefined
              ? {}
              : { installLocation: text(row.InstallLocation) }),
            source: 'appx',
          });
          if (apps.length > before) added += 1;
        }
      } else {
        const scanned = scanDirectories(
          platform,
          options.dirs ?? defaultDirectories(platform, env),
          options.maxDirectoryEntries ?? 200,
        );
        for (const app of scanned) {
          const before = apps.length;
          pushUnique(apps, keys, app);
          if (apps.length > before) added += 1;
        }
      }
      statuses.push({ source, ok: true, count: added });
    } catch (error) {
      statuses.push({ source, ok: false, count: 0, error: errorMessage(error) });
    }
  }

  const finalApps = options.includeHashes === true ? appendHash(apps) : apps;
  return {
    apps: finalApps,
    sources: statuses,
    durationMs: Math.max(0, performance.now() - startedAt),
    platform,
  };
}

/** 从可执行文件路径提取可读的应用名（去掉目录与 .exe）。 */
export function appDisplayNameFromExe(exe: string): string {
  const base = basename(exe.replace(/\\/g, '/'));
  return base.replace(/\.exe$/i, '');
}
