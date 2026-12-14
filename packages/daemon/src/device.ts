import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fingerprintPublicKey, type EvidenceSigningKey } from '@boundary-manager/evidence';
import { DaemonError } from './errors.js';

/**
 * 设备密钥材料（仅存在于本地数据目录 device-key.json，绝不出现在日志或证据包中）：
 * - hmacKey：签策略快照（HMAC-SHA256）
 * - Ed25519 密钥对：签证据包 manifest（可离线验证）
 * 注意：M1 以 0600 文件权限保存；Windows DPAPI 保护由 W5（crypto/vault）后续接入。
 */
export interface DeviceKeyMaterial {
  /** base64 编码的 32 字节 HMAC 密钥。 */
  readonly hmacKey: string;
  readonly ed25519PrivateKeyPem: string;
  readonly ed25519PublicKeyPem: string;
  readonly deviceFingerprint: string;
}

interface DeviceKeyFile {
  readonly hmacKey: string;
  readonly ed25519PrivateKeyPem: string;
  readonly ed25519PublicKeyPem: string;
}

export function deviceKeyFilePath(dataDir: string): string {
  return join(dataDir, 'device-key.json');
}

function materialFromFile(file: DeviceKeyFile): DeviceKeyMaterial {
  if (
    typeof file.hmacKey !== 'string' ||
    typeof file.ed25519PrivateKeyPem !== 'string' ||
    typeof file.ed25519PublicKeyPem !== 'string'
  ) {
    throw new DaemonError('BM_DEVICE_KEY_CORRUPT', 'device-key.json 字段不完整');
  }
  let fingerprint: string;
  try {
    fingerprint = fingerprintPublicKey(file.ed25519PublicKeyPem);
  } catch {
    throw new DaemonError('BM_DEVICE_KEY_CORRUPT', 'device-key.json 中的 Ed25519 公钥非法');
  }
  return {
    hmacKey: file.hmacKey,
    ed25519PrivateKeyPem: file.ed25519PrivateKeyPem,
    ed25519PublicKeyPem: file.ed25519PublicKeyPem,
    deviceFingerprint: fingerprint,
  };
}

export function loadDeviceKeys(dataDir: string): DeviceKeyMaterial | undefined {
  const path = deviceKeyFilePath(dataDir);
  if (!existsSync(path)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new DaemonError('BM_DEVICE_KEY_CORRUPT', `device-key.json 无法解析：${path}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new DaemonError('BM_DEVICE_KEY_CORRUPT', 'device-key.json 不是对象');
  }
  return materialFromFile(parsed as DeviceKeyFile);
}

export function loadOrCreateDeviceKeys(dataDir: string): DeviceKeyMaterial {
  const existing = loadDeviceKeys(dataDir);
  if (existing !== undefined) return existing;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const file: DeviceKeyFile = {
    hmacKey: randomBytes(32).toString('base64'),
    ed25519PrivateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    ed25519PublicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
  const path = deviceKeyFilePath(dataDir);
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows 上 chmod 能力有限，忽略
  }
  return materialFromFile(file);
}

export function hmacKeyBytes(material: DeviceKeyMaterial): Buffer {
  const bytes = Buffer.from(material.hmacKey, 'base64');
  if (bytes.length === 0) {
    throw new DaemonError('BM_DEVICE_KEY_CORRUPT', 'device-key.json 中 hmacKey 为空');
  }
  return bytes;
}

export function evidenceSigningKeyFromDevice(material: DeviceKeyMaterial): EvidenceSigningKey {
  return {
    privateKeyPem: material.ed25519PrivateKeyPem,
    publicKeyPem: material.ed25519PublicKeyPem,
  };
}
