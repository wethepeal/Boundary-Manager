import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { CryptoError } from './errors.js';

/**
 * KEK 提供器：主密钥只在本进程内以 Buffer 形式出现，不写日志/审计/证据包。
 * Windows 默认使用 DPAPI（CurrentUser）；非 Windows 提供文件兜底与可注入的测试 provider。
 */
export interface KekProvider {
  readonly id: string;
  /** 是否与 OS 用户身份绑定（DPAPI=true）。 */
  readonly osBound: boolean;
  readonly description: string;
  loadOrCreate(): Buffer;
}

export interface KekProviderOptions {
  readonly dataDir: string;
  readonly filePath?: string;
  readonly platform?: NodeJS.Platform;
}

export interface KekProviderInfo {
  readonly id: string;
  readonly osBound: boolean;
  readonly description: string;
}

export function kekProviderInfo(provider: KekProvider): KekProviderInfo {
  return { id: provider.id, osBound: provider.osBound, description: provider.description };
}

function readKeyFile(filePath: string): Buffer | undefined {
  if (!existsSync(filePath)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    throw new CryptoError('BM_KEK_CORRUPT', `KEK 文件无法解析：${filePath}`);
  }
  const value = (parsed as { key?: unknown } | null)?.key;
  if (typeof value !== 'string' || value.trim() === '') {
    throw new CryptoError('BM_KEK_CORRUPT', 'KEK 文件缺少 key 字段');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length !== 32) throw new CryptoError('BM_KEK_CORRUPT', 'KEK 长度必须为 32 字节');
  return bytes;
}

function writeKeyFile(filePath: string, key: Buffer): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  writeFileSync(filePath, `${JSON.stringify({ v: 1, key: key.toString('base64') })}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Windows 上 chmod 能力有限
  }
}

/** 测试/CI 用：进程内固定 KEK，不写盘、不依赖 DPAPI。 */
export function createMemoryKekProvider(key: Buffer | Uint8Array): KekProvider {
  const bytes = Buffer.from(key);
  if (bytes.length !== 32) {
    throw new CryptoError('BM_KEK_INVALID', '测试 KEK 必须是 32 字节');
  }
  return {
    id: 'memory',
    osBound: false,
    description: '进程内测试 KEK 提供器（仅测试/CI）',
    loadOrCreate: () => Buffer.from(bytes),
  };
}

/** 非 Windows 开发兜底：文件中的 32 字节随机 KEK（0600，不绑定 OS 用户）。 */
export function createFileKekProvider(options: KekProviderOptions): KekProvider {
  const filePath = options.filePath ?? join(options.dataDir, 'kek.key');
  let cached: Buffer | undefined;
  return {
    id: 'file-degraded',
    osBound: false,
    description: '非 Windows 降级 KEK（本地 0600 文件，不绑定 OS 用户）',
    loadOrCreate: () => {
      if (cached !== undefined) return Buffer.from(cached);
      const existing = readKeyFile(filePath);
      if (existing !== undefined) {
        cached = existing;
        return Buffer.from(existing);
      }
      const key = randomBytes(32);
      writeKeyFile(filePath, key);
      cached = key;
      return Buffer.from(key);
    },
  };
}

const DPAPI_PROTECT_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.Security',
  '$bytes = [Convert]::FromBase64String($env:BM_DPAPI_INPUT)',
  '$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser',
  '$protected = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, $scope)',
  '[Console]::Out.Write([Convert]::ToBase64String($protected))',
].join('; ');

const DPAPI_UNPROTECT_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.Security',
  '$bytes = [Convert]::FromBase64String($env:BM_DPAPI_INPUT)',
  '$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser',
  '$plain = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, $scope)',
  '[Console]::Out.Write([Convert]::ToBase64String($plain))',
].join('; ');

function runDpapi(script: string, inputBase64: string): string {
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    {
      env: { ...process.env, BM_DPAPI_INPUT: inputBase64 },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    },
  );
  if (result.error !== undefined || result.status !== 0) {
    throw new CryptoError('BM_KEK_DPAPI_UNAVAILABLE', '无法调用 Windows DPAPI 保护 KEK');
  }
  const output = (result.stdout ?? '').trim();
  if (output === '') throw new CryptoError('BM_KEK_DPAPI_UNAVAILABLE', 'DPAPI 返回空结果');
  return output;
}

/**
 * Windows DPAPI（CurrentUser）KEK：磁盘上只有 DPAPI 密文块，复制到另一台机器/其他用户
 * 无法解开。仅在真正需要 KEK 时才调用 PowerShell，避免测试/启动阶段触碰真实 DPAPI。
 */
export function createDpapiKekProvider(options: KekProviderOptions): KekProvider {
  const platform = options.platform ?? process.platform;
  // 使用 .key 后缀（已被仓库 .gitignore 的 *.key 规则覆盖），内容为 DPAPI 密文块。
  const filePath = options.filePath ?? join(options.dataDir, 'kek.key');
  let cached: Buffer | undefined;
  return {
    id: 'windows-dpapi',
    osBound: true,
    description: 'Windows DPAPI（CurrentUser）保护的 KEK（绑定当前 OS 用户）',
    loadOrCreate: () => {
      if (platform !== 'win32') {
        throw new CryptoError('BM_KEK_UNSUPPORTED_PLATFORM', 'DPAPI KEK 仅在 Windows 可用');
      }
      if (cached !== undefined) return Buffer.from(cached);
      if (existsSync(filePath)) {
        let blob: string;
        try {
          const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as { blob?: unknown };
          if (typeof parsed.blob !== 'string' || parsed.blob === '') {
            throw new Error('missing blob');
          }
          blob = parsed.blob;
        } catch {
          throw new CryptoError('BM_KEK_CORRUPT', 'DPAPI KEK 文件损坏');
        }
        const plainBase64 = runDpapi(DPAPI_UNPROTECT_SCRIPT, blob);
        const key = Buffer.from(plainBase64, 'base64');
        if (key.length !== 32) throw new CryptoError('BM_KEK_CORRUPT', 'DPAPI KEK 长度非法');
        cached = key;
        return Buffer.from(key);
      }
      const key = randomBytes(32);
      const protectedBlob = runDpapi(DPAPI_PROTECT_SCRIPT, key.toString('base64'));
      mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
      writeFileSync(filePath, `${JSON.stringify({ v: 1, blob: protectedBlob })}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      try {
        chmodSync(filePath, 0o600);
      } catch {
        // ignore
      }
      cached = key;
      return Buffer.from(key);
    },
  };
}

export function resolveDefaultKekProvider(options: KekProviderOptions): KekProvider {
  const platform = options.platform ?? process.platform;
  return platform === 'win32'
    ? createDpapiKekProvider({ ...options, platform })
    : createFileKekProvider(options);
}
