import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PolicySnapshot } from '@boundary-manager/core';
import { canonicalJson } from './canonical.js';
import { PolicyConfigError } from './types.js';

export type DeviceKey = string | Uint8Array;

export const SNAPSHOT_SIGNATURE_PREFIX = 'hmac-sha256:';

export interface SignSnapshotOptions {
  readonly version: number;
  readonly issuedAt: string;
  readonly expiresAt: string;
}

export type SnapshotVerifyReason =
  'BM_SNAPSHOT_MALFORMED' | 'BM_SNAPSHOT_SIGNATURE_MISMATCH' | 'BM_INVALID_DEVICE_KEY';

export interface SnapshotVerification {
  readonly valid: boolean;
  readonly reason?: SnapshotVerifyReason;
}

function keyBytes(key: DeviceKey): Buffer {
  const bytes = typeof key === 'string' ? Buffer.from(key, 'utf8') : Buffer.from(key);
  if (bytes.length === 0) {
    throw new PolicyConfigError('BM_INVALID_DEVICE_KEY', '设备密钥不能为空');
  }
  return bytes;
}

function parseTime(value: string): number | undefined {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/** 签名覆盖的规范字节（不含 signature 字段）。 */
export function snapshotSigningPayload(
  snapshot: Pick<PolicySnapshot, 'version' | 'issuedAt' | 'expiresAt' | 'body'>,
): string {
  return canonicalJson({
    version: snapshot.version,
    issuedAt: snapshot.issuedAt,
    expiresAt: snapshot.expiresAt,
    body: snapshot.body,
  });
}

export function computeSnapshotSignature(
  snapshot: Pick<PolicySnapshot, 'version' | 'issuedAt' | 'expiresAt' | 'body'>,
  key: DeviceKey,
): string {
  const payload = snapshotSigningPayload(snapshot);
  const digest = createHmac('sha256', keyBytes(key)).update(payload, 'utf8').digest('hex');
  return `${SNAPSHOT_SIGNATURE_PREFIX}${digest}`;
}

/** 签发策略快照（HMAC-SHA256，设备密钥）。纯函数：只依赖入参与密钥。 */
export function signSnapshot(
  body: unknown,
  key: DeviceKey,
  options: SignSnapshotOptions,
): PolicySnapshot {
  if (typeof options !== 'object' || options === null) {
    throw new PolicyConfigError('BM_INVALID_SNAPSHOT_WINDOW', '签发参数缺失');
  }
  const { version, issuedAt, expiresAt } = options;
  if (!Number.isInteger(version) || version < 0) {
    throw new PolicyConfigError('BM_INVALID_SNAPSHOT_VERSION', '快照 version 须为非负整数');
  }
  const issuedMs = parseTime(issuedAt);
  const expiresMs = parseTime(expiresAt);
  if (issuedMs === undefined || expiresMs === undefined) {
    throw new PolicyConfigError(
      'BM_INVALID_SNAPSHOT_WINDOW',
      'issuedAt / expiresAt 必须是合法时间字符串',
    );
  }
  if (expiresMs < issuedMs) {
    throw new PolicyConfigError('BM_INVALID_SNAPSHOT_WINDOW', 'expiresAt 不能早于 issuedAt');
  }
  if (body === undefined) {
    throw new PolicyConfigError('BM_INVALID_POLICY_BODY', '快照 body 不能为空');
  }
  const base = { version, issuedAt, expiresAt, body };
  const signature = computeSnapshotSignature(base, key);
  return Object.freeze({ ...base, signature });
}

function isSnapshotShape(value: unknown): value is PolicySnapshot {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.version !== 'number' || !Number.isInteger(record.version)) return false;
  if (record.version < 0) return false;
  if (typeof record.issuedAt !== 'string' || typeof record.expiresAt !== 'string') return false;
  if (typeof record.signature !== 'string' || record.signature.length === 0) return false;
  if (!('body' in record) || record.body === undefined) return false;
  return true;
}

/** 验签（常量时间比较）。只校验结构、签名；body 结构由 evaluate 再校验。 */
export function verifySnapshot(snapshot: unknown, key: DeviceKey): SnapshotVerification {
  if (!isSnapshotShape(snapshot)) {
    return { valid: false, reason: 'BM_SNAPSHOT_MALFORMED' };
  }
  let expected: string;
  try {
    expected = computeSnapshotSignature(snapshot, key);
  } catch {
    return { valid: false, reason: 'BM_INVALID_DEVICE_KEY' };
  }
  const expectedBytes = Buffer.from(expected, 'utf8');
  const actualBytes = Buffer.from(snapshot.signature, 'utf8');
  if (expectedBytes.length !== actualBytes.length) {
    return { valid: false, reason: 'BM_SNAPSHOT_SIGNATURE_MISMATCH' };
  }
  if (!timingSafeEqual(expectedBytes, actualBytes)) {
    return { valid: false, reason: 'BM_SNAPSHOT_SIGNATURE_MISMATCH' };
  }
  return { valid: true };
}

export function verifySnapshotOrThrow(snapshot: unknown, key: DeviceKey): PolicySnapshot {
  const result = verifySnapshot(snapshot, key);
  if (!result.valid) {
    throw new PolicyConfigError(result.reason ?? 'BM_SNAPSHOT_MALFORMED', '策略快照验签失败');
  }
  return snapshot as PolicySnapshot;
}

/** 快照是否已过期（时间无法解析按过期处理，fail-closed）。 */
export function isSnapshotExpired(
  snapshot: Pick<PolicySnapshot, 'expiresAt'>,
  now: string | number | Date = Date.now(),
): boolean {
  const expiresMs = parseTime(snapshot.expiresAt);
  if (expiresMs === undefined) return true;
  const nowMs =
    now instanceof Date ? now.getTime() : typeof now === 'number' ? now : Date.parse(now);
  if (!Number.isFinite(nowMs)) return true;
  return nowMs >= expiresMs;
}
