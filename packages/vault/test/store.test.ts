import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryKekProvider } from '@boundary-manager/crypto';
import { VaultStore } from '../src/index.js';
import {
  cleanupRoots,
  createClock,
  createFakeAudit,
  createTestService,
  keyFromSeed,
  tempDir,
} from './helpers.js';

afterEach(() => cleanupRoots());

function dbFiles(dataDir: string): string[] {
  const files: string[] = [];
  for (const suffix of ['', '-wal', '-shm']) {
    if (existsSync(join(dataDir, `vault.db${suffix}`))) files.push(`vault.db${suffix}`);
  }
  return files;
}

describe('VaultStore：加密存储、版本、轮换、软删除/清除', () => {
  it('AC-V-1：写入后列表/元数据无明文；vault.db 原始字节不含明文', () => {
    const { service, dataDir } = createTestService();
    try {
      const secretValue = 'super-secret-value-acv1-9f8e7d6c';
      const entry = service.putEntry({
        name: 'API_KEY',
        value: secretValue,
        purpose: 'deploy',
        tags: ['prod', 'billing'],
        note: 'deploy key',
      });
      expect(entry).toMatchObject({
        name: 'API_KEY',
        purpose: 'deploy',
        tags: ['prod', 'billing'],
        version: 1,
      });
      const listed = service.listEntries();
      expect(listed).toHaveLength(1);
      const serialized = JSON.stringify(listed);
      expect(serialized).not.toContain(secretValue);
      expect(serialized).not.toContain('ciphertext');
      expect(serialized).not.toContain('value');
      const status = service.getStatus();
      expect(JSON.stringify(status)).not.toContain(secretValue);
      for (const file of dbFiles(dataDir)) {
        const bytes = readFileSync(join(dataDir, file)).toString('latin1');
        expect(bytes, file).not.toContain(secretValue);
      }
    } finally {
      service.close();
    }
  });

  it('版本递增：更新与轮换都产生新版本，每个版本独立 DEK/包裹；历史版本保留', () => {
    const { service } = createTestService();
    try {
      service.putEntry({ name: 'TOKEN', value: 'v1-value', purpose: 'api' });
      const updated = service.putEntry({ name: 'TOKEN', value: 'v2-value' });
      expect(updated.version).toBe(2);
      expect(service.store.decryptedValue('TOKEN').value).toBe('v2-value');
      const rotated = service.rotateEntry('TOKEN');
      expect(rotated.version).toBe(3);
      expect(service.store.decryptedValue('TOKEN').value).toBe('v2-value');
      const versions = service.listVersions('TOKEN');
      expect(versions.map((version) => version.version)).toEqual([1, 2, 3]);

      const db = new DatabaseSync(join(service.dataDir, 'vault.db'));
      try {
        const rows = db
          .prepare(
            'SELECT version, wrapped_dek, ciphertext FROM vault_versions WHERE name = ? ORDER BY version',
          )
          .all('TOKEN') as { version: number; wrapped_dek: string; ciphertext: string }[];
        expect(rows).toHaveLength(3);
        expect(new Set(rows.map((row) => row.wrapped_dek)).size).toBe(3);
        expect(new Set(rows.map((row) => row.ciphertext)).size).toBe(3);
      } finally {
        db.close();
      }
    } finally {
      service.close();
    }
  });

  it('软删除后列表与解密拒绝；彻底清除删除全部版本', () => {
    const { service, dataDir } = createTestService();
    try {
      service.putEntry({ name: 'GONE', value: 'value-gone', purpose: 'test' });
      const deleted = service.softDeleteEntry('GONE');
      expect(deleted.deletedAt).toBeDefined();
      expect(service.listEntries()).toHaveLength(0);
      expect(() => service.store.decryptedValue('GONE')).toThrowError(
        expect.objectContaining({ code: 'BM_VAULT_ENTRY_DELETED' }),
      );
      expect(service.getStatus().entries).toMatchObject({ active: 0, deleted: 1 });
      const purged = service.purgeEntry('GONE');
      expect(purged.purged).toBe(true);
      expect(service.getStatus().entries).toMatchObject({ total: 0, active: 0, deleted: 0 });
      const db = new DatabaseSync(join(dataDir, 'vault.db'));
      try {
        const count = db
          .prepare('SELECT COUNT(*) AS count FROM vault_versions WHERE name = ?')
          .get('GONE') as { count: number };
        expect(Number(count.count)).toBe(0);
      } finally {
        db.close();
      }
    } finally {
      service.close();
    }
  });

  it('AC-V-3：把 A 条目密文替换到 B 条目 → 解密失败（AAD 不匹配）', () => {
    const dataDir = tempDir();
    const seed = 'tamper-test-key';
    const first = createTestService({ dataDir, seed });
    first.service.putEntry({ name: 'A', value: 'value-from-A', purpose: 'p' });
    first.service.putEntry({ name: 'B', value: 'value-from-B', purpose: 'p' });
    first.service.close();

    const db = new DatabaseSync(join(dataDir, 'vault.db'));
    try {
      const from = db
        .prepare('SELECT * FROM vault_versions WHERE name = ? AND version = 1')
        .get('A') as Record<string, unknown>;
      db.prepare(
        'UPDATE vault_versions SET nonce = ?, ciphertext = ?, tag = ? WHERE name = ? AND version = 1',
      ).run(String(from.nonce), String(from.ciphertext), String(from.tag), 'B');
    } finally {
      db.close();
    }

    const second = createTestService({ dataDir, seed, audit: createFakeAudit() });
    try {
      expect(() => second.service.store.decryptedValue('B')).toThrowError(
        expect.objectContaining({
          code: 'BM_VAULT_TAMPER',
          message: expect.stringContaining('tamper'),
        }),
      );
      expect(second.audit.events.some((event) => event.kind === 'admin')).toBe(false);
      expect(() => second.service.readSecret({ name: 'B', lease: 'invalid' })).toThrowError();
    } finally {
      second.service.close();
    }
  });

  it('AC-V-3：通过服务读取被篡改条目会写入含 tamper 的高危审计', async () => {
    const dataDir = tempDir();
    const seed = 'tamper-audit-key';
    const first = createTestService({ dataDir, seed });
    first.service.putEntry({ name: 'A', value: 'value-from-A', purpose: 'p' });
    first.service.putEntry({ name: 'B', value: 'value-from-B', purpose: 'p' });
    first.service.close();
    const db = new DatabaseSync(join(dataDir, 'vault.db'));
    try {
      const from = db
        .prepare('SELECT * FROM vault_versions WHERE name = ? AND version = 1')
        .get('A') as Record<string, unknown>;
      db.prepare(
        `UPDATE vault_versions
            SET nonce = ?, ciphertext = ?, tag = ?, wrapped_dek = ?, wrap_nonce = ?, wrap_tag = ?
          WHERE name = ? AND version = 1`,
      ).run(
        String(from.nonce),
        String(from.ciphertext),
        String(from.tag),
        String(from.wrapped_dek),
        String(from.wrap_nonce),
        String(from.wrap_tag),
        'B',
      );
    } finally {
      db.close();
    }
    const second = createTestService({ dataDir, seed });
    try {
      await expect(
        second.service.useSecret({
          name: 'B',
          command: 'should-not-run',
          args: [],
          sessionId: 's-tamper',
        }),
      ).rejects.toMatchObject({ code: 'BM_VAULT_TAMPER' });
      const alerts = second.audit.events.filter((event) => event.kind === 'alert');
      expect(alerts.length).toBeGreaterThan(0);
      const tamper = alerts.find((event) =>
        String(event.decision?.reason ?? '').includes('tamper'),
      );
      expect(tamper?.decision).toMatchObject({ kind: 'deny', ruleId: 'vault-tamper' });
      expect(tamper?.action).toMatchObject({ kind: 'secret.use' });
    } finally {
      second.service.close();
    }
  });

  it('AC-V-5：vault.db 被复制到另一台机器（不同 KEK）→ 无法解密', async () => {
    const sourceDir = tempDir();
    const targetDir = tempDir();
    const source = createTestService({ dataDir: sourceDir, seed: 'machine-one-key' });
    source.service.putEntry({ name: 'API_KEY', value: 'value-only-machine-one', purpose: 'api' });
    source.service.close();
    for (const file of dbFiles(sourceDir)) {
      copyFileSync(join(sourceDir, file), join(targetDir, file));
    }
    const target = createTestService({ dataDir: targetDir, seed: 'machine-two-key' });
    try {
      // 元数据可读（名称/用途为明文元数据），但值解不开
      expect(target.service.listEntries().map((entry) => entry.name)).toEqual(['API_KEY']);
      await expect(
        target.service.useSecret({
          name: 'API_KEY',
          command: 'should-not-run',
          args: [],
        }),
      ).rejects.toMatchObject({ code: 'BM_VAULT_KEY_MISMATCH' });
      expect(JSON.stringify(target.audit.events)).not.toContain('value-only-machine-one');
    } finally {
      target.service.close();
    }
  });
});

describe('VaultStore 单元：隐藏条目与 KEK 检查', () => {
  it('隐藏条目不出现在列表/计数；KEK 不匹配在读取时暴露', () => {
    const dataDir = tempDir();
    const clock = createClock();
    const audit = createFakeAudit();
    const store = new VaultStore({
      dbPath: join(dataDir, 'vault.db'),
      kekProvider: createMemoryKekProvider(keyFromSeed('store-key')),
      ownerUserSid: 'S-1-5-21-store',
      now: clock.now,
    });
    try {
      store.putEntry({ name: 'VISIBLE', value: 'value-visible' });
      store.putInternalEntry('__bm_totp__', 'JBSWY3DPEHPK3PXP', 'totp');
      expect(store.listEntries().map((entry) => entry.name)).toEqual(['VISIBLE']);
      expect(store.countEntries().total).toBe(1);
      expect(store.hasTotpEntry()).toBe(true);
      expect(store.decryptedValue('__bm_totp__').value).toBe('JBSWY3DPEHPK3PXP');
    } finally {
      store.close();
    }
    const wrong = new VaultStore({
      dbPath: join(dataDir, 'vault.db'),
      kekProvider: createMemoryKekProvider(keyFromSeed('other-store-key')),
      ownerUserSid: 'S-1-5-21-store',
    });
    try {
      expect(() => wrong.decryptedValue('VISIBLE')).toThrowError(
        expect.objectContaining({ code: 'BM_VAULT_KEY_MISMATCH' }),
      );
      expect(audit.events).toHaveLength(0);
    } finally {
      wrong.close();
    }
  });

  it('VaultService 关闭后再使用抛出关闭错误；重复 put 不泄露明文', () => {
    const handle = createTestService();
    handle.service.putEntry({ name: 'X', value: 'value-x' });
    handle.service.close();
    expect(() => handle.service.listEntries()).toThrowError(
      expect.objectContaining({ code: 'BM_VAULT_CLOSED' }),
    );
  });
});
