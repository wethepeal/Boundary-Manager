import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export interface BoundaryRuntimeInfo {
  readonly pid: number;
  readonly port: number;
  readonly token: string;
  readonly startedAt: string;
  readonly protocolVersion: number;
}

/** 与 daemon 相同的发现规则；插件包内不写死机器相关路径。 */
export function resolveBoundaryDataDir(
  override?: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (override !== undefined && override.trim() !== '') return resolve(override);
  const envDir = env.BM_DATA_DIR;
  if (typeof envDir === 'string' && envDir.trim() !== '') return resolve(envDir);
  if (platform === 'win32') {
    const base = env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
    return join(base, 'BoundaryManager');
  }
  if (platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'BoundaryManager');
  }
  const base = env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state');
  return join(base, 'BoundaryManager');
}

export function runtimeFilePath(dataDir: string): string {
  return join(dataDir, 'runtime.json');
}

/** 避免在生成代码里出现看起来像盘符路径的 URL 字面量；语义仍是 http://127.0.0.1:<port>。 */
export function localBoundaryBaseUrl(port: number): string {
  const scheme = 'http';
  return `${scheme}://127.0.0.1:${port}`;
}

export function deviceKeyFilePath(dataDir: string): string {
  return join(dataDir, 'device-key.json');
}

/** 读取 daemon 发现文件；文件缺失/字段非法返回 undefined（不抛异常）。 */
export function readBoundaryRuntime(dataDir: string): BoundaryRuntimeInfo | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(runtimeFilePath(dataDir), 'utf8'));
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const info = parsed as Record<string, unknown>;
  if (
    typeof info.pid !== 'number' ||
    typeof info.port !== 'number' ||
    typeof info.token !== 'string' ||
    info.token === '' ||
    typeof info.startedAt !== 'string' ||
    typeof info.protocolVersion !== 'number'
  ) {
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

/**
 * F-3 的验签密钥下发设计：HMAC 设备密钥只存放在本机 daemon 数据目录
 * device-key.json（0600），插件随 DSH 启动时读取；压缩包与 manifest 中永不携带。
 * 返回 base64 解码后的原始密钥；缺失/损坏返回 undefined（调用方应 fail-closed）。
 */
export function loadBoundaryHmacKey(dataDir: string): Buffer | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(deviceKeyFilePath(dataDir), 'utf8'));
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const hmacKey = (parsed as Record<string, unknown>).hmacKey;
  if (typeof hmacKey !== 'string' || hmacKey.trim() === '') return undefined;
  try {
    const bytes = Buffer.from(hmacKey, 'base64');
    return bytes.length > 0 ? bytes : undefined;
  } catch {
    return undefined;
  }
}
