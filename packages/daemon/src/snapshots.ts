import type { DatabaseSync } from 'node:sqlite';
import type { PolicySnapshot } from '@boundary-manager/core';
import {
  compilePolicy,
  signSnapshot,
  verifySnapshot,
  type CompiledPolicy,
  type PolicyConfigInput,
} from '@boundary-manager/policy';
import { openDaemonDb } from './db.js';
import { DaemonError } from './errors.js';

export interface SnapshotServiceOptions {
  readonly readOnly?: boolean;
  readonly ttlMs?: number;
}

export interface IssueSnapshotOptions {
  readonly version?: number;
  readonly now?: Date;
  readonly ttlMs?: number;
}

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

type Row = Record<string, unknown>;

function rowToSnapshot(row: Row): PolicySnapshot {
  return JSON.parse(String(row.snapshot_json)) as PolicySnapshot;
}

/**
 * 策略快照存储与签发（§5.2：「快照生成、签名在守护进程」）。
 * version 单调递增；签名使用设备 HMAC 密钥（policy.signSnapshot）。
 */
export class SnapshotService {
  private readonly db: DatabaseSync;
  private readonly readOnly: boolean;
  private readonly hmacKey: Buffer;
  private readonly defaultTtlMs: number;
  private closed = false;

  constructor(dbPath: string, hmacKey: Uint8Array | string, options: SnapshotServiceOptions = {}) {
    this.readOnly = options.readOnly === true;
    this.defaultTtlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.hmacKey =
      typeof hmacKey === 'string' ? Buffer.from(hmacKey, 'base64') : Buffer.from(hmacKey);
    if (this.hmacKey.length === 0) {
      throw new DaemonError('BM_INVALID_DEVICE_KEY', '快照签名密钥不能为空');
    }
    this.db = openDaemonDb(dbPath, { readOnly: this.readOnly });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  private assertOpen(): void {
    if (this.closed) throw new DaemonError('BM_DB_CLOSED', '快照数据库已关闭');
  }

  private assertWritable(): void {
    this.assertOpen();
    if (this.readOnly) throw new DaemonError('BM_DB_READ_ONLY', '只读连接不能签发快照');
  }

  maxVersion(): number {
    this.assertOpen();
    const row = this.db
      .prepare('SELECT MAX(version) AS max_version FROM policy_snapshots')
      .get() as Row | undefined;
    if (row === undefined || row.max_version === null || row.max_version === undefined) return 0;
    return Number(row.max_version);
  }

  issue(
    input: PolicyConfigInput | CompiledPolicy,
    options: IssueSnapshotOptions = {},
  ): PolicySnapshot {
    this.assertWritable();
    const compiled = compilePolicy(input);
    const maxVersion = this.maxVersion();
    const version = options.version ?? maxVersion + 1;
    if (!Number.isInteger(version) || version <= maxVersion) {
      throw new DaemonError(
        'BM_SNAPSHOT_VERSION_CONFLICT',
        `快照 version 必须大于当前最大版本 ${maxVersion} 的整数`,
      );
    }
    const ttlMs = options.ttlMs ?? this.defaultTtlMs;
    if (!Number.isFinite(ttlMs) || ttlMs < 0) {
      throw new DaemonError('BM_INVALID_ARGUMENT', 'ttlMs 必须是非负数');
    }
    const now = options.now ?? new Date();
    const issuedAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
    const snapshot = signSnapshot(compiled, this.hmacKey, { version, issuedAt, expiresAt });
    this.db
      .prepare(
        `INSERT INTO policy_snapshots
          (version, issued_at, expires_at, signature, body_json, snapshot_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        snapshot.version,
        snapshot.issuedAt,
        snapshot.expiresAt,
        snapshot.signature,
        JSON.stringify(compiled),
        JSON.stringify(snapshot),
      );
    return snapshot;
  }

  get(version: number): PolicySnapshot | undefined {
    this.assertOpen();
    const row = this.db.prepare('SELECT * FROM policy_snapshots WHERE version = ?').get(version) as
      Row | undefined;
    return row === undefined ? undefined : rowToSnapshot(row);
  }

  getActive(): PolicySnapshot | undefined {
    this.assertOpen();
    const row = this.db
      .prepare('SELECT * FROM policy_snapshots ORDER BY version DESC LIMIT 1')
      .get() as Row | undefined;
    if (row === undefined) return undefined;
    const snapshot = rowToSnapshot(row);
    const verification = verifySnapshot(snapshot, this.hmacKey);
    if (!verification.valid) {
      throw new DaemonError(
        'BM_SNAPSHOT_STORE_CORRUPT',
        `已存储快照验签失败：${verification.reason ?? 'unknown'}`,
      );
    }
    return snapshot;
  }

  listVersions(): number[] {
    this.assertOpen();
    const rows = this.db
      .prepare('SELECT version FROM policy_snapshots ORDER BY version ASC')
      .all() as Row[];
    return rows.map((row) => Number(row.version));
  }
}
