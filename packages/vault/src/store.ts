import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  dekWrapAad,
  deriveSubkey,
  generateDek,
  openValue,
  sealValue,
  secretEntryAad,
  unwrapDek,
  wrapDek,
  zeroize,
  type KekProvider,
  type SealedValue,
} from '@boundary-manager/crypto';
import {
  VaultError,
  TOTP_ENTRY_NAME,
  type VaultEntryInput,
  type VaultEntryMetadata,
  type VaultVersionMetadata,
} from './types.js';

const KEK_CHECK_META_KEY = 'kek_check';
const KEK_CHECK_AAD = 'bm:kek-check:v1';
const KEK_CHECK_PLAINTEXT = 'boundary-manager-vault-v1';
const RESERVED_PREFIX = '__bm_';

type Row = Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string') return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function rowToMetadata(row: Row): VaultEntryMetadata {
  const tags = parseJson<unknown>(row.tags_json, []);
  return {
    name: String(row.name),
    purpose: String(row.purpose),
    tags: Array.isArray(tags)
      ? tags.filter((item): item is string => typeof item === 'string')
      : [],
    version: Number(row.current_version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    ...(row.deleted_at === null || row.deleted_at === undefined
      ? {}
      : { deletedAt: String(row.deleted_at) }),
    ...(typeof row.note === 'string' && row.note !== '' ? { note: row.note } : {}),
  };
}

function sealedFromRow(row: Row): SealedValue {
  return {
    iv: String(row.nonce),
    tag: String(row.tag),
    ciphertext: String(row.ciphertext),
  };
}

function wrappedFromRow(row: Row): SealedValue {
  return {
    iv: String(row.wrap_nonce),
    tag: String(row.wrap_tag),
    ciphertext: String(row.wrapped_dek),
  };
}

export interface VaultStoreOptions {
  readonly dbPath: string;
  readonly kekProvider: KekProvider;
  readonly ownerUserSid: string;
  readonly now?: () => Date;
}

/**
 * 加密库存储（vault.db，SQLite）：
 * - 每条目每个版本独立 DEK（AES-256-GCM 由 KEK 包裹）+ 独立 nonce；
 * - AAD = name | version | purpose | ownerUserSid，阻止密文跨条目/跨版本挪用；
 * - 支持版本递增（put/rotate）、软删除与显式彻底清除。
 */
export class VaultStore {
  readonly dbPath: string;
  readonly ownerUserSid: string;
  private readonly kekProvider: KekProvider;
  private readonly now: () => Date;
  private readonly db: DatabaseSync;
  private kek?: Buffer;
  private closed = false;

  constructor(options: VaultStoreOptions) {
    this.dbPath = options.dbPath;
    this.kekProvider = options.kekProvider;
    this.ownerUserSid = options.ownerUserSid;
    this.now = options.now ?? (() => new Date());
    if (!existsSync(dirname(this.dbPath))) {
      mkdirSync(dirname(this.dbPath), { recursive: true, mode: 0o700 });
    }
    this.db = new DatabaseSync(this.dbPath, { timeout: 5000 });
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;');
    try {
      chmodSync(this.dbPath, 0o600);
    } catch {
      // Windows 上 chmod 能力有限
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS vault_entries (
        name TEXT PRIMARY KEY,
        purpose TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        note TEXT,
        owner_sid TEXT NOT NULL,
        current_version INTEGER NOT NULL,
        hidden INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS vault_versions (
        name TEXT NOT NULL REFERENCES vault_entries(name) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        nonce TEXT NOT NULL,
        ciphertext TEXT NOT NULL,
        tag TEXT NOT NULL,
        wrapped_dek TEXT NOT NULL,
        wrap_nonce TEXT NOT NULL,
        wrap_tag TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (name, version)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS vault_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS twofa_used_leases (
        lease_id TEXT PRIMARY KEY,
        used_at TEXT NOT NULL
      ) STRICT;
    `);
  }

  private assertOpen(): void {
    if (this.closed) throw new VaultError('BM_VAULT_CLOSED', '加密库已关闭', 503);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    zeroize(this.kek);
    this.kek = undefined;
    this.db.close();
  }

  private ensureKek(): Buffer {
    this.assertOpen();
    if (this.kek !== undefined) return this.kek;
    const provided = this.kekProvider.loadOrCreate();
    if (!Buffer.isBuffer(provided) || provided.length !== 32) {
      throw new VaultError('BM_VAULT_KEK_INVALID', 'KEK 提供器返回的密钥不是 32 字节', 500);
    }
    const sentinelRow = this.db
      .prepare('SELECT value FROM vault_meta WHERE key = ?')
      .get(KEK_CHECK_META_KEY) as Row | undefined;
    if (sentinelRow !== undefined) {
      try {
        const sealed = JSON.parse(String(sentinelRow.value)) as SealedValue;
        const plain = openValue(sealed, provided, KEK_CHECK_AAD).toString('utf8');
        if (plain !== KEK_CHECK_PLAINTEXT) throw new Error('mismatch');
      } catch {
        zeroize(provided);
        throw new VaultError(
          'BM_VAULT_KEY_MISMATCH',
          'KEK 与保险库不匹配（vault.db 可能复制自其他用户/机器），无法解密',
          409,
        );
      }
    } else {
      const sealed = sealValue(KEK_CHECK_PLAINTEXT, provided, KEK_CHECK_AAD);
      this.db
        .prepare('INSERT OR REPLACE INTO vault_meta (key, value) VALUES (?, ?)')
        .run(KEK_CHECK_META_KEY, JSON.stringify(sealed));
    }
    this.kek = provided;
    return provided;
  }

  /** 从已解锁 KEK 派生用途隔离子密钥（如租约 HMAC 密钥）。 */
  deriveSubkey(label: string): Buffer {
    return deriveSubkey(this.ensureKek(), label);
  }

  getKekInfo(): { readonly id: string; readonly osBound: boolean; readonly description: string } {
    return {
      id: this.kekProvider.id,
      osBound: this.kekProvider.osBound,
      description: this.kekProvider.description,
    };
  }

  private entryRow(name: string): Row | undefined {
    this.assertOpen();
    return this.db.prepare('SELECT * FROM vault_entries WHERE name = ?').get(name) as
      Row | undefined;
  }

  private versionRow(name: string, version: number): Row | undefined {
    this.assertOpen();
    return this.db
      .prepare('SELECT * FROM vault_versions WHERE name = ? AND version = ?')
      .get(name, version) as Row | undefined;
  }

  private insertVersionRow(
    name: string,
    version: number,
    value: string,
    purpose: string,
    createdAt: string,
  ): void {
    const kek = this.ensureKek();
    const aadFields = { name, version, purpose, ownerUserSid: this.ownerUserSid };
    const dek = generateDek();
    try {
      const wrapped = wrapDek(dek, kek, dekWrapAad(aadFields));
      const sealed = sealValue(value, dek, secretEntryAad(aadFields));
      this.db
        .prepare(
          `INSERT INTO vault_versions
            (name, version, nonce, ciphertext, tag, wrapped_dek, wrap_nonce, wrap_tag, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          name,
          version,
          sealed.iv,
          sealed.ciphertext,
          sealed.tag,
          wrapped.ciphertext,
          wrapped.iv,
          wrapped.tag,
          createdAt,
        );
    } finally {
      zeroize(dek);
    }
  }

  private decryptRow(entry: Row, versionRow: Row): string {
    const kek = this.ensureKek();
    const name = String(entry.name);
    const purpose = String(entry.purpose);
    const version = Number(versionRow.version);
    const aadFields = {
      name,
      version,
      purpose,
      ownerUserSid: String(entry.owner_sid),
    };
    let dek: Buffer;
    try {
      dek = unwrapDek(wrappedFromRow(versionRow), kek, dekWrapAad(aadFields));
    } catch {
      throw new VaultError(
        'BM_VAULT_TAMPER',
        `tamper: 条目 ${name} 的 DEK 解包失败（AAD 或密钥不匹配）`,
        409,
      );
    }
    try {
      const plain = openValue(sealedFromRow(versionRow), dek, secretEntryAad(aadFields));
      return plain.toString('utf8');
    } catch {
      throw new VaultError(
        'BM_VAULT_TAMPER',
        `tamper: 条目 ${name} 密文认证失败（AAD 不匹配或密文被篡改）`,
        409,
      );
    } finally {
      zeroize(dek);
    }
  }

  private activeEntryForDecrypt(name: string): { readonly entry: Row; readonly version: Row } {
    const entry = this.entryRow(name);
    if (entry === undefined) {
      throw new VaultError('BM_VAULT_ENTRY_NOT_FOUND', `未找到加密条目：${name}`, 404);
    }
    if (entry.deleted_at !== null && entry.deleted_at !== undefined) {
      throw new VaultError('BM_VAULT_ENTRY_DELETED', `条目已软删除：${name}`, 410);
    }
    const version = this.versionRow(name, Number(entry.current_version));
    if (version === undefined) {
      throw new VaultError('BM_VAULT_CORRUPT', `条目 ${name} 缺少当前版本密文`, 500);
    }
    return { entry, version };
  }

  private validateExternalName(name: string): string {
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (trimmed === '') {
      throw new VaultError('BM_VAULT_INVALID_NAME', '条目 name 不能为空', 400);
    }
    if (trimmed.length > 256) {
      throw new VaultError('BM_VAULT_INVALID_NAME', '条目 name 不能超过 256 字符', 400);
    }
    if (trimmed.startsWith(RESERVED_PREFIX)) {
      throw new VaultError('BM_VAULT_INVALID_NAME', '条目 name 不能以保留前缀 __bm_ 开头', 400);
    }
    return trimmed;
  }

  putEntry(input: VaultEntryInput): VaultEntryMetadata {
    this.assertOpen();
    const name = this.validateExternalName(input.name);
    if (typeof input.value !== 'string') {
      throw new VaultError('BM_VAULT_INVALID_VALUE', '条目 value 必须是字符串', 400);
    }
    if (input.value === '') {
      throw new VaultError('BM_VAULT_INVALID_VALUE', '条目 value 不能为空', 400);
    }
    const tags = (input.tags ?? [])
      .map((tag) => tag.trim())
      .filter((tag) => tag !== '')
      .slice(0, 32);
    const purpose = (input.purpose ?? 'general').trim() || 'general';
    this.ensureKek();
    const nowIso = this.now().toISOString();
    const existing = this.entryRow(name);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (existing === undefined) {
        this.db
          .prepare(
            `INSERT INTO vault_entries
              (name, purpose, tags_json, note, owner_sid, current_version, hidden, created_at, updated_at, deleted_at)
             VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, NULL)`,
          )
          .run(
            name,
            purpose,
            JSON.stringify(tags),
            input.note ?? null,
            this.ownerUserSid,
            1,
            nowIso,
            nowIso,
          );
        this.insertVersionRow(name, 1, input.value, purpose, nowIso);
      } else {
        if (existing.deleted_at !== null && existing.deleted_at !== undefined) {
          throw new VaultError(
            'BM_VAULT_ENTRY_DELETED',
            `条目已软删除：${name}；请先彻底清除后重新创建`,
            409,
          );
        }
        const nextVersion = Number(existing.current_version) + 1;
        const nextPurpose = input.purpose === undefined ? String(existing.purpose) : purpose;
        const nextTags =
          input.tags === undefined
            ? typeof existing.tags_json === 'string'
              ? existing.tags_json
              : '[]'
            : JSON.stringify(tags);
        const nextNote =
          input.note === undefined
            ? typeof existing.note === 'string'
              ? existing.note
              : null
            : input.note;
        this.db
          .prepare(
            `UPDATE vault_entries
                SET purpose = ?, tags_json = ?, note = ?, current_version = ?, updated_at = ?
              WHERE name = ?`,
          )
          .run(nextPurpose, nextTags, nextNote, nextVersion, nowIso, name);
        this.insertVersionRow(name, nextVersion, input.value, nextPurpose, nowIso);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw error;
    }
    return this.requireMetadata(name);
  }

  /** 内部隐藏条目（如 TOTP 种子）：不出现在列表与状态计数中。 */
  putInternalEntry(name: string, value: string, purpose: string): VaultEntryMetadata {
    this.assertOpen();
    this.ensureKek();
    const nowIso = this.now().toISOString();
    const existing = this.entryRow(name);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (existing === undefined) {
        this.db
          .prepare(
            `INSERT INTO vault_entries
              (name, purpose, tags_json, note, owner_sid, current_version, hidden, created_at, updated_at, deleted_at)
             VALUES (?, ?, '[]', NULL, ?, 1, 1, ?, ?, NULL)`,
          )
          .run(name, purpose, this.ownerUserSid, nowIso, nowIso);
        this.insertVersionRow(name, 1, value, purpose, nowIso);
      } else {
        const nextVersion = Number(existing.current_version) + 1;
        this.db
          .prepare(
            'UPDATE vault_entries SET purpose = ?, current_version = ?, updated_at = ? WHERE name = ?',
          )
          .run(purpose, nextVersion, nowIso, name);
        this.insertVersionRow(name, nextVersion, value, purpose, nowIso);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw error;
    }
    return rowToMetadata(this.entryRow(name) ?? {});
  }

  decryptedValue(name: string): { readonly value: string; readonly metadata: VaultEntryMetadata } {
    const { entry, version } = this.activeEntryForDecrypt(name);
    const value = this.decryptRow(entry, version);
    return { value, metadata: rowToMetadata(entry) };
  }

  hasEntry(name: string, options: { readonly includeDeleted?: boolean } = {}): boolean {
    const entry = this.entryRow(name);
    if (entry === undefined) return false;
    if (
      options.includeDeleted !== true &&
      entry.deleted_at !== null &&
      entry.deleted_at !== undefined
    ) {
      return false;
    }
    return true;
  }

  getEntryMetadata(name: string): VaultEntryMetadata | undefined {
    const entry = this.entryRow(name);
    return entry === undefined ? undefined : rowToMetadata(entry);
  }

  requireMetadata(name: string): VaultEntryMetadata {
    const metadata = this.getEntryMetadata(name);
    if (metadata === undefined) {
      throw new VaultError('BM_VAULT_ENTRY_NOT_FOUND', `未找到加密条目：${name}`, 404);
    }
    return metadata;
  }

  listEntries(options: { readonly includeDeleted?: boolean } = {}): VaultEntryMetadata[] {
    this.assertOpen();
    const rows = this.db
      .prepare(
        options.includeDeleted === true
          ? 'SELECT * FROM vault_entries WHERE hidden = 0 ORDER BY name ASC'
          : 'SELECT * FROM vault_entries WHERE hidden = 0 AND deleted_at IS NULL ORDER BY name ASC',
      )
      .all() as Row[];
    return rows.map(rowToMetadata);
  }

  countEntries(): { readonly total: number; readonly active: number; readonly deleted: number } {
    this.assertOpen();
    const row = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END) AS active,
           SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS deleted
         FROM vault_entries WHERE hidden = 0`,
      )
      .get() as Row;
    return {
      total: Number(row.total ?? 0),
      active: Number(row.active ?? 0),
      deleted: Number(row.deleted ?? 0),
    };
  }

  listVersions(name: string): VaultVersionMetadata[] {
    this.assertOpen();
    const entry = this.entryRow(name);
    if (entry === undefined) {
      throw new VaultError('BM_VAULT_ENTRY_NOT_FOUND', `未找到加密条目：${name}`, 404);
    }
    const rows = this.db
      .prepare(
        'SELECT name, version, created_at FROM vault_versions WHERE name = ? ORDER BY version ASC',
      )
      .all(name) as Row[];
    return rows.map((row) => ({
      name: String(row.name),
      version: Number(row.version),
      createdAt: String(row.created_at),
    }));
  }

  softDeleteEntry(name: string): VaultEntryMetadata {
    this.assertOpen();
    const entry = this.entryRow(name);
    if (entry === undefined) {
      throw new VaultError('BM_VAULT_ENTRY_NOT_FOUND', `未找到加密条目：${name}`, 404);
    }
    if (entry.deleted_at !== null && entry.deleted_at !== undefined) {
      return rowToMetadata(entry);
    }
    const nowIso = this.now().toISOString();
    this.db
      .prepare('UPDATE vault_entries SET deleted_at = ?, updated_at = ? WHERE name = ?')
      .run(nowIso, nowIso, name);
    return this.requireMetadata(name);
  }

  purgeEntry(name: string): { readonly name: string; readonly purged: boolean } {
    this.assertOpen();
    const entry = this.entryRow(name);
    if (entry === undefined) {
      throw new VaultError('BM_VAULT_ENTRY_NOT_FOUND', `未找到加密条目：${name}`, 404);
    }
    if (entry.hidden !== 0 && entry.hidden !== 1) {
      throw new VaultError('BM_VAULT_CORRUPT', '条目 hidden 字段非法', 500);
    }
    this.db.prepare('DELETE FROM vault_entries WHERE name = ?').run(name);
    return { name, purged: true };
  }

  rotateEntry(name: string): VaultEntryMetadata {
    this.assertOpen();
    const { entry, version } = this.activeEntryForDecrypt(name);
    const value = this.decryptRow(entry, version);
    const nextVersion = Number(entry.current_version) + 1;
    const nowIso = this.now().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare('UPDATE vault_entries SET current_version = ?, updated_at = ? WHERE name = ?')
        .run(nextVersion, nowIso, name);
      this.insertVersionRow(name, nextVersion, value, String(entry.purpose), nowIso);
      this.db.exec('COMMIT');
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw error;
    }
    return this.requireMetadata(name);
  }

  getMeta(key: string): string | undefined {
    this.assertOpen();
    const row = this.db.prepare('SELECT value FROM vault_meta WHERE key = ?').get(key) as
      Row | undefined;
    return row === undefined ? undefined : String(row.value);
  }

  setMeta(key: string, value: string): void {
    this.assertOpen();
    this.db.prepare('INSERT OR REPLACE INTO vault_meta (key, value) VALUES (?, ?)').run(key, value);
  }

  /** 登记一次性租约已使用；返回 false 表示此前已用过。 */
  markLeaseUsed(leaseId: string, usedAt: string): boolean {
    this.assertOpen();
    const info = this.db
      .prepare('INSERT OR IGNORE INTO twofa_used_leases (lease_id, used_at) VALUES (?, ?)')
      .run(leaseId, usedAt);
    return Number(info.changes) > 0;
  }

  isLeaseUsed(leaseId: string): boolean {
    this.assertOpen();
    const row = this.db
      .prepare('SELECT lease_id FROM twofa_used_leases WHERE lease_id = ?')
      .get(leaseId) as Row | undefined;
    return row !== undefined;
  }

  /** 测试/内部：当前隐藏 TOTP 条目是否存在。 */
  hasTotpEntry(): boolean {
    return this.entryRow(TOTP_ENTRY_NAME) !== undefined;
  }
}

export function isVaultRecord(value: unknown): value is Record<string, unknown> {
  return isRecord(value);
}
