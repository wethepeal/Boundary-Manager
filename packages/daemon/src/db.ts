import { DatabaseSync } from 'node:sqlite';

/**
 * 打开本地边界数据库 boundary.db（SQLite WAL）。
 * 表结构：审计事件（哈希链）、锚点、策略快照、证据包记录。
 */
export function openDaemonDb(dbPath: string, options: { readOnly?: boolean } = {}): DatabaseSync {
  const readOnly = options.readOnly === true;
  const db = new DatabaseSync(dbPath, { readOnly, timeout: 5000 });
  if (!readOnly) {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;');
    initSchema(db);
  }
  return db;
}

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS audit_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      ts TEXT NOT NULL,
      ts_ms INTEGER NOT NULL,
      prev_hash TEXT NOT NULL,
      kind TEXT NOT NULL,
      action_json TEXT,
      decision_json TEXT,
      human_json TEXT,
      hash TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_audit_events_ts_ms ON audit_events(ts_ms);

    CREATE TABLE IF NOT EXISTS audit_anchors (
      anchor_id INTEGER PRIMARY KEY AUTOINCREMENT,
      seq INTEGER NOT NULL,
      event_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      reason TEXT NOT NULL,
      mirror_path TEXT
    ) STRICT;

    CREATE TABLE IF NOT EXISTS policy_snapshots (
      version INTEGER PRIMARY KEY,
      issued_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      signature TEXT NOT NULL,
      body_json TEXT NOT NULL,
      snapshot_json TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS evidence_bundles (
      id TEXT PRIMARY KEY,
      range_from TEXT NOT NULL,
      range_to TEXT NOT NULL,
      path TEXT NOT NULL,
      manifest_hash TEXT NOT NULL,
      generated_at TEXT NOT NULL,
      verified_at TEXT
    ) STRICT;
  `);
}
