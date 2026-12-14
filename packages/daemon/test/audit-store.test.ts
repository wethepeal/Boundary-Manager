import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { GENESIS_PREV_HASH, hashAuditEvent } from '@boundary-manager/evidence';
import type { AuditEvent } from '@boundary-manager/core';
import { AuditStore, DaemonError, type AuditEventDraft } from '../src/index.js';
import { tempDir } from './helpers.js';

const roots: string[] = [];
const stores: AuditStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) {
    try {
      store.close();
    } catch {
      // ignore
    }
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function newStoreDir(): { root: string; dbPath: string } {
  const root = tempDir('bm-audit-');
  roots.push(root);
  return { root, dbPath: join(root, 'boundary.db') };
}

function openStore(dbPath: string, readOnly = false): AuditStore {
  const store = new AuditStore(dbPath, readOnly ? { readOnly } : {});
  stores.push(store);
  return store;
}

function draft(seq: number, overrides: Partial<AuditEventDraft> = {}): AuditEventDraft {
  return {
    id: `evt-${seq}`,
    ts: new Date(Date.UTC(2026, 11, 14, 0, 0, seq)).toISOString(),
    kind: 'decision',
    action: {
      kind: 'fs.read',
      targets: [{ type: 'path', value: `D:/work/project/file-${seq}.txt` }],
      confidence: 'exact',
      raw: { tool: 'read', argsDigest: `sha256:${String(seq).padStart(64, '0')}` },
      origin: { sessionId: 'session-1', agentId: 'agent-1', turn: seq, cwd: 'D:/work/project' },
    },
    decision: {
      kind: seq % 2 === 0 ? 'deny' : 'pass',
      ruleId: `rule-${seq}`,
      reason: `decision ${seq}`,
    },
    ...overrides,
  };
}

describe('AuditStore hash chain', () => {
  it('assigns monotonic seq, links prevHash and computes hashes', () => {
    const { dbPath } = newStoreDir();
    const store = openStore(dbPath);
    const first = store.appendEvent(draft(1));
    expect(first.seq).toBe(1);
    expect(first.prevHash).toBe(GENESIS_PREV_HASH);
    expect(first.hash).toBe(hashAuditEvent(first));
    const second = store.appendEvent(draft(2));
    expect(second.seq).toBe(2);
    expect(second.prevHash).toBe(first.hash);
    const third = store.appendEvent(draft(3));
    expect(third.prevHash).toBe(second.hash);
    expect(store.count()).toBe(3);
    const result = store.verifyChain();
    expect(result.ok).toBe(true);
    expect(result.checkedEvents).toBe(3);
    expect(result.firstSeq).toBe(1);
    expect(result.lastSeq).toBe(3);
    expect(result.breaks).toEqual([]);
    expect(store.getEvent(2)).toEqual(second);
    expect(store.getEventById('evt-3')).toEqual(third);
    expect(store.lastEvent()).toEqual(third);
  });

  it('treats an identical duplicate id as idempotent', () => {
    const { dbPath } = newStoreDir();
    const store = openStore(dbPath);
    const first = store.appendEvent(draft(1));
    const again = store.appendEvent(draft(1));
    expect(again).toEqual(first);
    expect(store.count()).toBe(1);
    expect(() => store.appendEvent(draft(1, { decision: { kind: 'allow' as never } }))).toThrow(
      /decision.kind/,
    );
    expect(() =>
      store.appendEvent(draft(1, { decision: { kind: 'deny', reason: 'changed' } })),
    ).toThrow(/内容不一致/);
    expect(store.count()).toBe(1);
  });

  it('appends batches atomically and idempotently', () => {
    const { dbPath } = newStoreDir();
    const store = openStore(dbPath);
    const first = store.appendEvents([draft(1), draft(2)]);
    expect(first.appended.map((event) => event.seq)).toEqual([1, 2]);
    expect(first.duplicates).toEqual([]);
    const retry = store.appendEvents([draft(1), draft(2)]);
    expect(retry.appended).toEqual([]);
    expect(retry.duplicates.map((event) => event.seq)).toEqual([1, 2]);
    expect(store.count()).toBe(2);
    const mixed = store.appendEvents([draft(2), draft(3)]);
    expect(mixed.duplicates.map((event) => event.seq)).toEqual([2]);
    expect(mixed.appended.map((event) => event.seq)).toEqual([3]);
  });

  it('rolls back a batch on conflicting duplicate', () => {
    const { dbPath } = newStoreDir();
    const store = openStore(dbPath);
    store.appendEvent(draft(1));
    expect(() =>
      store.appendEvents([draft(2), draft(1, { decision: { kind: 'deny', reason: 'different' } })]),
    ).toThrow(/内容不一致/);
    expect(store.count()).toBe(1);
    expect(store.verifyChain().ok).toBe(true);
  });

  it('rejects invalid drafts before writing anything', () => {
    const { dbPath } = newStoreDir();
    const store = openStore(dbPath);
    const invalidDraft = { ...draft(1), id: '' };
    expect(() => store.appendEvent(invalidDraft)).toThrow(DaemonError);
    expect(() => store.appendEvents([draft(1), { ...draft(2), kind: 'bogus' as never }])).toThrow(
      DaemonError,
    );
    expect(store.count()).toBe(0);
  });

  it('strips unknown fields and raw args before persisting', () => {
    const { dbPath } = newStoreDir();
    const store = openStore(dbPath);
    const canary = 'BM_CANARY_AUDIT_RAW_ARGS';
    const base = draft(1);
    const evil = {
      ...base,
      secretTopLevel: canary,
      seq: 999,
      hash: 'sha256:' + 'f'.repeat(64),
      action: {
        ...base.action,
        extra: canary,
        raw: { tool: 'bash', argsDigest: 'sha256:digest', args: canary },
        origin: { ...base.action!.origin, extra: canary },
      },
    };
    const event = store.appendEvent(evil as unknown as AuditEventDraft);
    expect(event.seq).toBe(1);
    expect(JSON.stringify(event)).not.toContain(canary);
    expect(event.action?.raw).toEqual({ tool: 'bash', argsDigest: 'sha256:digest' });
    expect(store.verifyChain().ok).toBe(true);
  });

  it('filters events by time, seq and session', () => {
    const { dbPath } = newStoreDir();
    const store = openStore(dbPath);
    store.appendEvent(draft(1));
    store.appendEvent(
      draft(2, { action: { ...draft(2).action!, origin: { sessionId: 'session-2' } } }),
    );
    store.appendEvent(draft(3));
    const range = store.listEvents({
      from: '2026-12-14T00:00:02.000Z',
      to: '2026-12-14T00:00:03.000Z',
    });
    expect(range.map((event) => event.seq)).toEqual([2, 3]);
    const after = store.listEvents({ afterSeq: 1, limit: 1 });
    expect(after.map((event) => event.seq)).toEqual([2]);
    const session = store.listEvents({ sessionId: 'session-2' });
    expect(session.map((event) => event.seq)).toEqual([2]);
    const tail = store.tailEvents(2);
    expect(tail.map((event) => event.seq)).toEqual([2, 3]);
    const contiguous = store.listContiguousEventsInRange(
      '2026-12-14T00:00:00.000Z',
      '2026-12-14T00:00:02.000Z',
    );
    expect(contiguous.map((event) => event.seq)).toEqual([1, 2]);
  });

  it('throws BM_DB_READ_ONLY on a read-only connection', () => {
    const { dbPath } = newStoreDir();
    const writer = new AuditStore(dbPath);
    writer.appendEvent(draft(1));
    writer.close();
    const reader = openStore(dbPath, true);
    expect(reader.count()).toBe(1);
    expect(reader.verifyChain().ok).toBe(true);
    expect(() => reader.appendEvent(draft(2))).toThrow(/只读/);
    expect(() => reader.createAnchor()).toThrow(/只读/);
    expect(() =>
      reader.recordEvidenceBundle({
        id: 'b1',
        range: { from: 'a', to: 'b' },
        path: 'p',
        manifestHash: 'h',
        generatedAt: 'g',
      }),
    ).toThrow(/只读/);
  });
});

describe('AC-AU-1 tamper detection', () => {
  it('locates the modified event for every position in the chain', () => {
    for (let targetSeq = 1; targetSeq <= 5; targetSeq += 1) {
      const { root, dbPath } = newStoreDir();
      const store = openStore(dbPath);
      for (let seq = 1; seq <= 5; seq += 1) store.appendEvent(draft(seq));
      const external = new DatabaseSync(dbPath);
      const row = external
        .prepare('SELECT decision_json FROM audit_events WHERE seq = ?')
        .get(targetSeq) as { decision_json: string };
      const decision = JSON.parse(row.decision_json) as { reason: string };
      decision.reason = 'TAMPERED';
      external
        .prepare('UPDATE audit_events SET decision_json = ? WHERE seq = ?')
        .run(JSON.stringify(decision), targetSeq);
      external.close();
      const result = store.verifyChain();
      expect(result.ok, `seq ${targetSeq}`).toBe(false);
      expect(result.firstBreak?.seq).toBe(targetSeq);
      expect(result.firstBreak?.id).toBe(`evt-${targetSeq}`);
      expect(result.firstBreak?.reason).toBe('HASH_MISMATCH');
      expect(result.checkedEvents).toBe(5);
      expect(existsSync(root)).toBe(true);
    }
  });

  it('detects deletion of a middle event', () => {
    const { dbPath } = newStoreDir();
    const store = openStore(dbPath);
    for (let seq = 1; seq <= 5; seq += 1) store.appendEvent(draft(seq));
    const external = new DatabaseSync(dbPath);
    external.exec('DELETE FROM audit_events WHERE seq = 3');
    external.close();
    const result = store.verifyChain();
    expect(result.ok).toBe(false);
    expect(result.firstBreak?.seq).toBe(4);
    expect(result.firstBreak?.reason).toBe('SEQ_GAP');
    expect(
      result.breaks.some((item) => item.reason === 'PREV_HASH_MISMATCH' && item.seq === 4),
    ).toBe(true);
  });

  it('detects deletion of the head event (chain no longer starts at 1)', () => {
    const { dbPath } = newStoreDir();
    const store = openStore(dbPath);
    store.appendEvent(draft(1));
    store.appendEvent(draft(2));
    const external = new DatabaseSync(dbPath);
    external.exec('DELETE FROM audit_events WHERE seq = 1');
    external.close();
    const result = store.verifyChain();
    expect(result.ok).toBe(false);
    expect(result.firstBreak?.seq).toBe(2);
    expect(result.breaks.map((item) => item.reason)).toContain('SEQ_GAP');
  });

  it('supports --since style verification and still validates the link to the predecessor', () => {
    const { dbPath } = newStoreDir();
    const store = openStore(dbPath);
    for (let seq = 1; seq <= 4; seq += 1) store.appendEvent(draft(seq));
    const sinceResult = store.verifyChain({ since: '2026-12-14T00:00:02.000Z' });
    expect(sinceResult.ok).toBe(true);
    expect(sinceResult.checkedEvents).toBe(3);
    expect(sinceResult.firstSeq).toBe(2);
    const future = store.verifyChain({ since: '2030-01-01T00:00:00.000Z' });
    expect(future.ok).toBe(true);
    expect(future.checkedEvents).toBe(0);
    const external = new DatabaseSync(dbPath);
    external.exec('DELETE FROM audit_events WHERE seq = 2');
    external.close();
    const tampered = store.verifyChain({ since: '2026-12-14T00:00:03.000Z' });
    expect(tampered.ok).toBe(false);
    expect(tampered.breaks.some((item) => item.reason === 'SEQ_GAP')).toBe(true);
  });

  it('detects anchors referencing missing or changed events', () => {
    const { dbPath } = newStoreDir();
    const store = openStore(dbPath);
    store.appendEvent(draft(1));
    store.appendEvent(draft(2));
    store.createAnchor('manual', { now: new Date('2026-12-14T01:00:00.000Z') });
    expect(store.verifyChain().ok).toBe(true);
    const external = new DatabaseSync(dbPath);
    external
      .prepare('UPDATE audit_events SET hash = ? WHERE seq = 2')
      .run(`sha256:${'f'.repeat(64)}`);
    external.close();
    const result = store.verifyChain();
    expect(result.ok).toBe(false);
    expect(result.breaks.some((item) => item.reason === 'ANCHOR_MISMATCH' && item.seq === 2)).toBe(
      true,
    );
    expect(result.checkedAnchors).toBe(1);
  });
});

describe('AC-AU-2 no delete surface', () => {
  it('AuditStore exposes no delete/update methods', () => {
    const names = Object.getOwnPropertyNames(AuditStore.prototype);
    const dangerous = names.filter((name) =>
      /delete|remove|update|edit|purge|drop|truncate/i.test(name),
    );
    expect(dangerous).toEqual([]);
  });

  it('keeps all events after attempted tampering is detected', () => {
    const { dbPath } = newStoreDir();
    const store = openStore(dbPath);
    for (let seq = 1; seq <= 3; seq += 1) store.appendEvent(draft(seq));
    const external = new DatabaseSync(dbPath);
    external.exec('DELETE FROM audit_events WHERE seq = 2');
    external.close();
    expect(store.verifyChain().ok).toBe(false);
    // 只读查询仍可看到剩余事件，链校验是发现手段
    expect(store.count()).toBe(2);
  });
});

describe('daily anchors', () => {
  it('writes an anchor to SQLite and a mirror JSONL file', () => {
    const { root, dbPath } = newStoreDir();
    const store = openStore(dbPath);
    for (let seq = 1; seq <= 3; seq += 1) store.appendEvent(draft(seq));
    const mirrorPath = join(root, 'mirror', 'anchors.jsonl');
    const anchor = store.createAnchor('daily', {
      mirrorPath,
      now: new Date('2026-12-14T01:00:00.000Z'),
    });
    expect(anchor.seq).toBe(3);
    expect(anchor.eventHash).toBe(store.lastEvent()?.hash);
    expect(anchor.createdAt).toBe('2026-12-14T01:00:00.000Z');
    expect(store.listAnchors()).toHaveLength(1);
    expect(existsSync(mirrorPath)).toBe(true);
    const lines = readFileSync(mirrorPath, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({
      seq: 3,
      eventHash: anchor.eventHash,
      reason: 'daily',
    });
    const verified = store.verifyChain();
    expect(verified.ok).toBe(true);
    expect(verified.checkedAnchors).toBe(1);
  });

  it('anchors the genesis head of an empty chain at seq 0', () => {
    const { dbPath } = newStoreDir();
    const store = openStore(dbPath);
    const anchor = store.createAnchor('genesis');
    expect(anchor.seq).toBe(0);
    expect(anchor.eventHash).toBe(GENESIS_PREV_HASH);
    expect(store.verifyChain().ok).toBe(true);
    store.appendEvent(draft(1));
    expect(store.verifyChain().ok).toBe(true);
  });

  it('detects an anchor whose event was deleted', () => {
    const { dbPath } = newStoreDir();
    const store = openStore(dbPath);
    store.appendEvent(draft(1));
    store.appendEvent(draft(2));
    store.createAnchor('daily');
    const external = new DatabaseSync(dbPath);
    external.exec('DELETE FROM audit_events WHERE seq = 2');
    external.close();
    const result = store.verifyChain();
    expect(result.ok).toBe(false);
    expect(
      result.breaks.some((item) => item.reason === 'ANCHOR_EVENT_MISSING' && item.seq === 2),
    ).toBe(true);
  });
});

describe('evidence bundle records', () => {
  it('records and lists exported bundles', () => {
    const { dbPath } = newStoreDir();
    const store = openStore(dbPath);
    store.recordEvidenceBundle({
      id: 'evidence-1',
      range: { from: '2026-12-14T00:00:00.000Z', to: '2026-12-14T01:00:00.000Z' },
      path: '/tmp/evidence-1',
      manifestHash: 'sha256:abc',
      generatedAt: '2026-12-14T02:00:00.000Z',
    });
    const records = store.listEvidenceBundles();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      id: 'evidence-1',
      path: '/tmp/evidence-1',
      manifestHash: 'sha256:abc',
      verifiedAt: null,
    });
  });
});

describe('audit event shape', () => {
  it('rejects malformed drafts with BM_INVALID_AUDIT_EVENT', () => {
    const { dbPath } = newStoreDir();
    const store = openStore(dbPath);
    const cases: unknown[] = [
      null,
      { ...draft(1), ts: 'not-a-date' },
      { ...draft(1), kind: 'nope' },
      { ...draft(1), action: { ...draft(1).action, confidence: 'guess' } },
      { ...draft(1), action: { ...draft(1).action, targets: 'x' } },
      { ...draft(1), decision: { kind: 'nope' } },
      { ...draft(1), human: { approvedBy: 'password' } },
    ];
    for (const input of cases) {
      try {
        store.appendEvent(input as AuditEventDraft);
        throw new Error('should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(DaemonError);
        expect((error as DaemonError).code).toBe('BM_INVALID_AUDIT_EVENT');
      }
    }
    expect(store.count()).toBe(0);
  });

  it('keeps the canonical audit event object free of undefined fields', () => {
    const { dbPath } = newStoreDir();
    const store = openStore(dbPath);
    const event: AuditEvent = store.appendEvent(draft(1));
    expect(Object.keys(event).sort()).toEqual(
      ['action', 'decision', 'hash', 'id', 'kind', 'prevHash', 'seq', 'ts'].sort(),
    );
    expect(event.human).toBeUndefined();
    expect(store.verifyChain().ok).toBe(true);
  });
});
