import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CryptoError,
  createDpapiKekProvider,
  createFileKekProvider,
  createMemoryKekProvider,
  dekWrapAad,
  deriveLeaseSigningKey,
  deriveSubkey,
  generateDek,
  openValue,
  sealValue,
  secretEntryAad,
  unwrapDek,
  wrapDek,
} from '../src/index.js';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bm-crypto-'));
  roots.push(dir);
  return dir;
}

describe('crypto: KEK provider（CI 不依赖真实 DPAPI）', () => {
  it('memory KEK provider 可注入、返回 32 字节且不落盘', () => {
    const key = randomBytes(32);
    const provider = createMemoryKekProvider(key);
    expect(provider.id).toBe('memory');
    expect(provider.osBound).toBe(false);
    expect(provider.loadOrCreate().equals(key)).toBe(true);
    expect(() => createMemoryKekProvider(randomBytes(16))).toThrowError(CryptoError);
  });

  it('DPAPI provider 仅在 Windows 可用；跨平台调用不触发真实 DPAPI', () => {
    const provider = createDpapiKekProvider({
      dataDir: tempDir(),
      platform: 'linux',
    });
    expect(provider.id).toBe('windows-dpapi');
    expect(provider.osBound).toBe(true);
    expect(() => provider.loadOrCreate()).toThrowError(/DPAPI/);
  });

  it('file provider（非 Windows 降级）持久化 32 字节 KEK，重启后一致', () => {
    const dir = tempDir();
    const first = createFileKekProvider({ dataDir: dir }).loadOrCreate();
    const second = createFileKekProvider({ dataDir: dir }).loadOrCreate();
    expect(first.length).toBe(32);
    expect(second.equals(first)).toBe(true);
    const file = JSON.parse(readFileSync(join(dir, 'kek.key'), 'utf8')) as { key: string };
    expect(Buffer.from(file.key, 'base64').equals(first)).toBe(true);
    writeFileSync(join(dir, 'kek.key'), '{broken', 'utf8');
    expect(() => createFileKekProvider({ dataDir: dir }).loadOrCreate()).toThrowError(/无法解析/);
  });
});

describe('crypto: AES-256-GCM + AAD', () => {
  const kek = randomBytes(32);
  const aadFields = {
    name: 'API_KEY',
    version: 1,
    purpose: 'deploy',
    ownerUserSid: 'S-1-5-21-test',
  };

  it('DEK 由 KEK 包裹并可用相同 AAD 解包；DEK 每代独立', () => {
    const dek = generateDek();
    const wrapped = wrapDek(dek, kek, dekWrapAad(aadFields));
    const unwrapped = unwrapDek(wrapped, kek, dekWrapAad(aadFields));
    expect(unwrapped.equals(dek)).toBe(true);
    expect(generateDek().equals(dek)).toBe(false);
    expect(() => unwrapDek(wrapped, randomBytes(32), dekWrapAad(aadFields))).toThrowError(
      /认证加密校验失败/,
    );
  });

  it('条目密文使用独立 nonce；AAD 绑定 name/version/purpose/ownerUserSid', () => {
    const dek = generateDek();
    const aad = secretEntryAad(aadFields);
    expect(aad).toBe('API_KEY|1|deploy|S-1-5-21-test');
    const first = sealValue('super-secret', dek, aad);
    const second = sealValue('super-secret', dek, aad);
    expect(first.iv).not.toBe(second.iv);
    expect(openValue(first, dek, aad).toString('utf8')).toBe('super-secret');

    const variants = [
      { ...aadFields, name: 'OTHER' },
      { ...aadFields, version: 2 },
      { ...aadFields, purpose: 'other' },
      { ...aadFields, ownerUserSid: 'S-1-5-21-other' },
    ];
    for (const variant of variants) {
      expect(() => openValue(first, dek, secretEntryAad(variant))).toThrowError(/认证加密校验失败/);
    }
  });

  it('密文/标签被篡改时解密失败', () => {
    const dek = generateDek();
    const aad = secretEntryAad(aadFields);
    const sealed = sealValue('value-1', dek, aad);
    const tampered = {
      ...sealed,
      ciphertext: Buffer.from(
        Buffer.from(sealed.ciphertext, 'base64').map((byte, index) =>
          index === 0 ? byte ^ 0xff : byte,
        ),
      ).toString('base64'),
    };
    expect(() => openValue(tampered, dek, aad)).toThrowError(/认证加密校验失败/);
    const badTag = { ...sealed, tag: Buffer.alloc(16, 0).toString('base64') };
    expect(() => openValue(badTag, dek, aad)).toThrowError(/认证加密校验失败/);
  });

  it('从 KEK 派生用途隔离子密钥（租约 HMAC 密钥），确定性且不同标签不同', () => {
    const lease = deriveLeaseSigningKey(kek);
    expect(lease.length).toBe(32);
    expect(lease.equals(deriveLeaseSigningKey(kek))).toBe(true);
    expect(lease.equals(deriveSubkey(kek, 'other-label'))).toBe(false);
    expect(deriveSubkey(kek, 'a').equals(deriveSubkey(kek, 'b'))).toBe(false);
    expect(deriveSubkey(kek, 'a').equals(deriveSubkey(randomBytes(32), 'a'))).toBe(false);
  });
});
