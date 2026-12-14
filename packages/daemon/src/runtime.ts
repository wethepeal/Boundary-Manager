import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { PROTOCOL_VERSION } from '@boundary-manager/core';

/** 发现文件（§4.1）：%LOCALAPPDATA%\BoundaryManager\runtime.json，仅当前用户可读。 */
export interface RuntimeInfo {
  readonly pid: number;
  readonly port: number;
  readonly token: string;
  readonly startedAt: string;
  readonly protocolVersion: number;
}

/** 解析数据目录：显式参数 > BM_DATA_DIR > 平台标准目录。 */
export function resolveDataDir(override?: string): string {
  if (override !== undefined && override.trim() !== '') return resolve(override);
  const envDir = process.env.BM_DATA_DIR;
  if (typeof envDir === 'string' && envDir.trim() !== '') return resolve(envDir);
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
    return join(base, 'BoundaryManager');
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'BoundaryManager');
  }
  const base = process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state');
  return join(base, 'BoundaryManager');
}

export function runtimeFilePath(dataDir: string): string {
  return join(dataDir, 'runtime.json');
}

export function databaseFilePath(dataDir: string): string {
  return join(dataDir, 'boundary.db');
}

/** 启动令牌：32 字节随机数的 base64url（43 字符）。 */
export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

/** 原子写入 runtime.json（临时文件 + rename），权限 0600。 */
export function writeRuntime(dataDir: string, info: RuntimeInfo): string {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const target = runtimeFilePath(dataDir);
  const temp = `${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(temp, `${JSON.stringify(info, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(temp, 0o600);
  } catch {
    // ignore
  }
  try {
    renameSync(temp, target);
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // ignore
    }
    throw error;
  }
  try {
    chmodSync(target, 0o600);
  } catch {
    // ignore
  }
  return target;
}

/** 读取并校验 runtime.json；文件缺失或损坏返回 undefined。 */
export function readRuntime(dataDir: string): RuntimeInfo | undefined {
  const path = runtimeFilePath(dataDir);
  if (!existsSync(path)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const info = parsed as Record<string, unknown>;
  if (typeof info.pid !== 'number' || !Number.isInteger(info.pid) || info.pid <= 0)
    return undefined;
  if (
    typeof info.port !== 'number' ||
    !Number.isInteger(info.port) ||
    info.port < 1 ||
    info.port > 65535
  ) {
    return undefined;
  }
  if (typeof info.token !== 'string' || info.token === '') return undefined;
  if (typeof info.startedAt !== 'string' || !Number.isFinite(Date.parse(info.startedAt))) {
    return undefined;
  }
  if (typeof info.protocolVersion !== 'number' || !Number.isInteger(info.protocolVersion)) {
    return undefined;
  }
  return {
    pid: info.pid,
    port: info.port,
    token: info.token,
    startedAt: info.startedAt,
    protocolVersion: info.protocolVersion,
  };
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 删除 runtime.json；传入 expected 时只在 pid/token 匹配时删除（避免删掉新实例的文件）。 */
export function removeRuntime(
  dataDir: string,
  expected?: { readonly pid?: number; readonly token?: string },
): boolean {
  const path = runtimeFilePath(dataDir);
  if (!existsSync(path)) return false;
  const current = readRuntime(dataDir);
  if (expected !== undefined) {
    if (current === undefined) return false;
    if (expected.pid !== undefined && current.pid !== expected.pid) return false;
    if (expected.token !== undefined && current.token !== expected.token) return false;
  }
  try {
    rmSync(path, { force: true });
    return true;
  } catch {
    return false;
  }
}

export function currentProtocolVersion(): number {
  return PROTOCOL_VERSION;
}
