import { createHmac, randomBytes } from 'node:crypto';
import { VaultError } from './types.js';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(data: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of data) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31] ?? '';
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31] ?? '';
  }
  return output;
}

export function base32Decode(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/[=\s]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of cleaned) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) throw new VaultError('BM_TOTP_INVALID_SECRET', 'TOTP 种子不是合法 base32');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(bytes = 20): string {
  return base32Encode(randomBytes(bytes));
}

export interface TotpOptions {
  readonly periodSeconds?: number;
  readonly digits?: number;
}

export function totpCode(secretBase32: string, timeMs: number, options: TotpOptions = {}): string {
  const periodSeconds = options.periodSeconds ?? 30;
  const digits = options.digits ?? 6;
  const counter = Math.floor(timeMs / 1000 / periodSeconds);
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  counterBuffer.writeUInt32BE(counter >>> 0, 4);
  const hmac = createHmac('sha1', base32Decode(secretBase32)).update(counterBuffer).digest();
  const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f;
  const binary =
    (((hmac[offset] ?? 0) & 0x7f) << 24) |
    ((hmac[offset + 1] ?? 0) << 16) |
    ((hmac[offset + 2] ?? 0) << 8) |
    (hmac[offset + 3] ?? 0);
  const otp = binary % 10 ** digits;
  return String(otp).padStart(digits, '0');
}

export function verifyTotpCode(
  secretBase32: string,
  code: string,
  timeMs: number,
  options: TotpOptions & { readonly window?: number } = {},
): boolean {
  const digits = options.digits ?? 6;
  if (typeof code !== 'string' || !new RegExp(`^\\d{${digits}}$`).test(code)) return false;
  const periodMs = (options.periodSeconds ?? 30) * 1000;
  const window = options.window ?? 1;
  for (let step = -window; step <= window; step += 1) {
    const candidate = totpCode(secretBase32, timeMs + step * periodMs, {
      ...(options.periodSeconds === undefined ? {} : { periodSeconds: options.periodSeconds }),
      ...(options.digits === undefined ? {} : { digits: options.digits }),
    });
    if (candidate === code) return true;
  }
  return false;
}

export function buildOtpAuthUri(input: {
  readonly secret: string;
  readonly accountName: string;
  readonly issuer?: string;
  readonly periodSeconds?: number;
  readonly digits?: number;
}): string {
  const issuer = input.issuer ?? 'BoundaryManager';
  const label = encodeURIComponent(`${issuer}:${input.accountName}`);
  const params = new URLSearchParams({
    secret: input.secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(input.digits ?? 6),
    period: String(input.periodSeconds ?? 30),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}
