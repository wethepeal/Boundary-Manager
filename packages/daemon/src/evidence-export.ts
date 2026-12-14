import { existsSync } from 'node:fs';
import { createDeclaration, EvidenceError, writeEvidenceBundle } from '@boundary-manager/evidence';
import { AuditStore } from './audit-store.js';
import {
  deviceKeyFilePath,
  evidenceSigningKeyFromDevice,
  hmacKeyBytes,
  loadDeviceKeys,
} from './device.js';
import { DaemonError } from './errors.js';
import { databaseFilePath, resolveDataDir } from './runtime.js';
import { SnapshotService } from './snapshots.js';

export interface ExportEvidenceOptions {
  readonly dataDir?: string;
  readonly sessionId: string;
  readonly from: string | number | Date;
  readonly to: string | number | Date;
  readonly outDir: string;
  readonly protectionMode?: 'soft' | 'hard';
  readonly platform?: string;
  readonly adapterVersion?: string;
  readonly execAllowlist?: readonly { readonly exePath: string; readonly isShell: boolean }[];
  readonly now?: Date;
  readonly generatorVersion?: string;
}

export interface ExportEvidenceResult {
  readonly dir: string;
  readonly manifestSha256: string;
  readonly eventCount: number;
  readonly sessionId: string;
  readonly range: { readonly from: string; readonly to: string };
  readonly snapshotVersion: number;
  readonly bundleId: string;
  readonly files: readonly string[];
}

function toDate(value: string | number | Date, field: string): Date {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new DaemonError('BM_INVALID_RANGE', `${field} 不是合法时间`);
  }
  return date;
}

/**
 * 从本地数据目录导出证据包（CLI `bm evidence export` 的编排层）：
 * 读取审计库内时间范围对应的完整链段、当前签名快照、设备密钥，生成并写出证据包，
 * 同时在 evidence_bundles 表登记记录。
 */
export function exportEvidenceFromStore(options: ExportEvidenceOptions): ExportEvidenceResult {
  const dataDir = resolveDataDir(options.dataDir);
  const dbPath = databaseFilePath(dataDir);
  if (!existsSync(dbPath)) {
    throw new DaemonError('BM_DB_MISSING', `审计数据库不存在：${dbPath}`);
  }
  const deviceKeys = loadDeviceKeys(dataDir);
  if (deviceKeys === undefined) {
    throw new DaemonError(
      'BM_DEVICE_KEY_MISSING',
      `设备密钥不存在：${deviceKeyFilePath(dataDir)}（请先启动 bmd）`,
    );
  }
  const from = toDate(options.from, 'from');
  const to = toDate(options.to, 'to');
  if (from.getTime() > to.getTime()) {
    throw new DaemonError('BM_INVALID_RANGE', 'from 不能晚于 to');
  }
  if (typeof options.sessionId !== 'string' || options.sessionId.trim() === '') {
    throw new DaemonError('BM_INVALID_ARGUMENT', 'sessionId 不能为空');
  }

  const audit = new AuditStore(dbPath);
  let snapshots: SnapshotService | undefined;
  try {
    snapshots = new SnapshotService(dbPath, hmacKeyBytes(deviceKeys));
    const snapshot = snapshots.getActive();
    if (snapshot === undefined) {
      throw new DaemonError('BM_NO_SNAPSHOT', '当前没有生效的策略快照，请先通过 bmd 签发快照');
    }
    const events = audit.listContiguousEventsInRange(from, to);
    const declaration = createDeclaration({
      protectionMode: options.protectionMode ?? 'soft',
      platform: options.platform ?? process.platform,
      adapterVersion: options.adapterVersion ?? 'unconfigured',
      rulesVersion: snapshot.version,
      ...(options.execAllowlist === undefined ? {} : { execAllowlist: options.execAllowlist }),
    });
    const createdAt = (options.now ?? new Date()).toISOString();
    let writeResult;
    try {
      writeResult = writeEvidenceBundle(options.outDir, {
        sessionId: options.sessionId,
        from: from.toISOString(),
        to: to.toISOString(),
        events,
        snapshot,
        declaration,
        signingKey: evidenceSigningKeyFromDevice(deviceKeys),
        createdAt,
        ...(options.generatorVersion === undefined
          ? {}
          : { generatorVersion: options.generatorVersion }),
      });
    } catch (error) {
      if (error instanceof EvidenceError) {
        throw new DaemonError(error.code, error.message);
      }
      throw error;
    }
    const compact = `${createdAt.slice(0, 10).replace(/-/g, '')}-${createdAt
      .slice(11, 16)
      .replace(':', '')}`;
    const bundleId = `evidence-${compact}-${writeResult.manifestSha256.slice(-8)}`;
    audit.recordEvidenceBundle({
      id: bundleId,
      range: writeResult.range,
      path: writeResult.dir,
      manifestHash: writeResult.manifestSha256,
      generatedAt: createdAt,
    });
    return {
      dir: writeResult.dir,
      manifestSha256: writeResult.manifestSha256,
      eventCount: writeResult.eventCount,
      sessionId: writeResult.sessionId,
      range: writeResult.range,
      snapshotVersion: snapshot.version,
      bundleId,
      files: writeResult.files,
    };
  } finally {
    try {
      snapshots?.close();
    } catch {
      // ignore
    }
    audit.close();
  }
}
