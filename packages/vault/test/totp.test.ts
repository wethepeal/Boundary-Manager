import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  buildOtpAuthUri,
  generateTotpSecret,
  totpCode,
  verifyTotpCode,
} from '../src/totp.js';

describe('TOTP（RFC 6238 / SHA1）', () => {
  it('base32 编解码往返', () => {
    const raw = Buffer.from('12345678901234567890', 'ascii');
    const encoded = base32Encode(raw);
    expect(encoded).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode(encoded).equals(raw)).toBe(true);
    expect(() => base32Decode('not-base32!')).toThrowError();
  });

  it('RFC 6238 附录 B 测试向量（SHA1，8 位）', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890', 'ascii'));
    const vectors: Array<[number, string]> = [
      [59, '94287082'],
      [1111111109, '07081804'],
      [1111111111, '14050471'],
      [1234567890, '89005924'],
      [2000000000, '69279037'],
    ];
    for (const [timeSeconds, expected] of vectors) {
      expect(totpCode(secret, timeSeconds * 1000, { digits: 8 })).toBe(expected);
      expect(verifyTotpCode(secret, expected, timeSeconds * 1000, { digits: 8 })).toBe(true);
    }
  });

  it('窗口校验：前/后一个时间步有效，错误格式直接拒绝', () => {
    const secret = generateTotpSecret();
    const nowMs = Date.parse('2026-12-15T10:00:00.000Z');
    const code = totpCode(secret, nowMs);
    expect(verifyTotpCode(secret, code, nowMs)).toBe(true);
    expect(verifyTotpCode(secret, code, nowMs + 30_000)).toBe(true);
    expect(verifyTotpCode(secret, code, nowMs + 120_000)).toBe(false);
    expect(verifyTotpCode(secret, 'abcdef', nowMs)).toBe(false);
    expect(verifyTotpCode(secret, '12345678', nowMs)).toBe(false);
  });

  it('生成 otpauth URI 含 issuer/secret/algorithm/period/digits', () => {
    const uri = buildOtpAuthUri({
      secret: 'JBSWY3DPEHPK3PXP',
      accountName: 'alice',
      issuer: 'BoundaryManager',
      digits: 6,
      periodSeconds: 30,
    });
    expect(uri).toMatch(/^otpauth:\/\/totp\//);
    expect(uri).toContain('secret=JBSWY3DPEHPK3PXP');
    expect(uri).toContain('issuer=BoundaryManager');
    expect(uri).toContain('digits=6');
    expect(uri).toContain('period=30');
  });
});
