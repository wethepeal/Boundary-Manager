import type { AuditEvent } from '@boundary-manager/core';
import { canonicalJson } from './canonical.js';
import { sha256Hex } from './hash.js';

/** 链首 prevHash：64 个 0（不是 sha256 标签格式，与后续 hash 区分）。 */
export const GENESIS_PREV_HASH = '0'.repeat(64);

export const AUDIT_HASH_PREFIX = 'sha256:';

export const AUDIT_EVENT_KINDS: readonly AuditEvent['kind'][] = Object.freeze([
  'decision',
  'action',
  'alert',
  'admin',
  'scan',
]);

export type AuditEventWithoutHash = Omit<AuditEvent, 'hash'>;

/** 事件哈希的规范输入：除 hash 外的全部字段。 */
export function auditEventHashInput(event: AuditEventWithoutHash | AuditEvent): string {
  const record = event as unknown as Record<string, unknown>;
  const { hash: _hash, ...rest } = record;
  return canonicalJson(rest);
}

/** 事件哈希：sha256(canonical(除 hash 外全部字段))，带 sha256: 前缀。 */
export function hashAuditEvent(event: AuditEventWithoutHash | AuditEvent): string {
  return `${AUDIT_HASH_PREFIX}${sha256Hex(auditEventHashInput(event))}`;
}

export function verifyAuditEventHash(event: AuditEvent): boolean {
  return event.hash === hashAuditEvent(event);
}

/** 事件规范 JSON 行（events.jsonl 的一行；也是逐字节篡改定位的基准）。 */
export function canonicalAuditEventLine(event: AuditEvent): string {
  return canonicalJson(event);
}

export interface EvidenceChainFile {
  readonly formatVersion: 1;
  readonly algorithm: 'sha256';
  readonly eventCount: number;
  readonly firstSeq: number | null;
  readonly lastSeq: number | null;
  readonly firstPrevHash: string | null;
  readonly lastHash: string | null;
}

export function buildChainFile(events: readonly AuditEvent[]): EvidenceChainFile {
  const first = events[0];
  const last = events[events.length - 1];
  return {
    formatVersion: 1,
    algorithm: 'sha256',
    eventCount: events.length,
    firstSeq: first === undefined ? null : first.seq,
    lastSeq: last === undefined ? null : last.seq,
    firstPrevHash: first === undefined ? null : first.prevHash,
    lastHash: last === undefined ? null : last.hash,
  };
}
