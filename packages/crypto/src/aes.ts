import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { CryptoError } from './errors.js';

export interface SealedValue {
  readonly iv: string;
  readonly tag: string;
  readonly ciphertext: string;
}

export interface SecretEntryAadFields {
  readonly name: string;
  readonly version: number;
  readonly purpose: string;
  readonly ownerUserSid: string;
}

function requireKey(key: Buffer, label: string): Buffer {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new CryptoError('BM_CRYPTO_INVALID_KEY', `${label} 必须是 32 字节`);
  }
  return key;
}

export function generateKey(bytes = 32): Buffer {
  return randomBytes(bytes);
}

export function generateDek(): Buffer {
  return randomBytes(32);
}

/** AAD = name | version | purpose | ownerUserSid（§6.4.1）。 */
export function secretEntryAad(fields: SecretEntryAadFields): string {
  return `${fields.name}|${fields.version}|${fields.purpose}|${fields.ownerUserSid}`;
}

export function dekWrapAad(fields: SecretEntryAadFields): string {
  return `bm:dek:v1|${secretEntryAad(fields)}`;
}

function encryptGcm(plaintext: Buffer, key: Buffer, aad: string): SealedValue {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', requireKey(key, '密钥'), iv, {
    authTagLength: 16,
  });
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

function decryptGcm(sealed: SealedValue, key: Buffer, aad: string): Buffer {
  let iv: Buffer;
  let tag: Buffer;
  let ciphertext: Buffer;
  try {
    iv = Buffer.from(sealed.iv, 'base64');
    tag = Buffer.from(sealed.tag, 'base64');
    ciphertext = Buffer.from(sealed.ciphertext, 'base64');
  } catch {
    throw new CryptoError('BM_DECRYPT_FAILED', '密文编码非法');
  }
  if (iv.length !== 12 || tag.length !== 16) {
    throw new CryptoError('BM_DECRYPT_FAILED', '密文 nonce/tag 非法');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', requireKey(key, '密钥'), iv, {
      authTagLength: 16,
    });
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new CryptoError('BM_DECRYPT_FAILED', '认证加密校验失败（密钥或 AAD 不匹配）');
  }
}

export function wrapDek(dek: Buffer, kek: Buffer, aad: string): SealedValue {
  return encryptGcm(requireKey(dek, 'DEK'), requireKey(kek, 'KEK'), aad);
}

export function unwrapDek(wrapped: SealedValue, kek: Buffer, aad: string): Buffer {
  return decryptGcm(wrapped, requireKey(kek, 'KEK'), aad);
}

export function sealValue(plaintext: Buffer | string, dek: Buffer, aad: string): SealedValue {
  const data = typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext;
  return encryptGcm(data, requireKey(dek, 'DEK'), aad);
}

export function openValue(sealed: SealedValue, dek: Buffer, aad: string): Buffer {
  return decryptGcm(sealed, requireKey(dek, 'DEK'), aad);
}

/** 从 KEK 派生用途隔离的子密钥（HKDF-SHA256，master key 不出进程）。 */
export function deriveSubkey(kek: Buffer, label: string): Buffer {
  const derived = hkdfSync(
    'sha256',
    requireKey(kek, 'KEK'),
    Buffer.alloc(0),
    Buffer.from(label, 'utf8'),
    32,
  );
  return Buffer.from(derived);
}

export function deriveLeaseSigningKey(kek: Buffer): Buffer {
  return deriveSubkey(kek, 'boundary-manager:lease-key:v1');
}

export function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

export function hmacSha256Hex(key: Buffer | string, data: string | Buffer): string {
  return createHmac('sha256', key).update(data).digest('hex');
}

export function constantTimeEqualText(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** 尽力擦除内存中的密钥材料（不能保证 JS 引擎不保留副本）。 */
export function zeroize(buffer: Buffer | undefined): void {
  if (buffer !== undefined && Buffer.isBuffer(buffer)) buffer.fill(0);
}
