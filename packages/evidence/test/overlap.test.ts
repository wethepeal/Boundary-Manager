import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuditEvent } from '@boundary-manager/core';
import {
  generateEvidenceSigningKey,
  hashAuditEvent,
  verifyEvidenceBundle,
  verifyEvidenceBundles,
  writeEvidenceBundle,
  type EvidenceExportInput,
} from '../src/index.js';
import { makeChainedEvents, makeDeclaration, makeSnapshot, tempDir } from './helpers.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function newRoot(): string {
  const root = tempDir('bm-overlap-');
  roots.push(root);
  return root;
}

function inputFor(
  events: readonly AuditEvent[],
  from: string,
  to: string,
  key: ReturnType<typeof generateEvidenceSigningKey>,
): EvidenceExportInput {
  const snapshot = makeSnapshot(1);
  return {
    sessionId: 'session-1',
    from,
    to,
    events,
    snapshot,
    declaration: makeDeclaration({ rulesVersion: snapshot.version }),
    signingKey: key,
    createdAt: '2026-12-14T02:00:00.000Z',
  };
}

function forkFrom(events: readonly AuditEvent[], fromSeq: number, reason: string): AuditEvent[] {
  const result: AuditEvent[] = [];
  let prevHash: string | undefined;
  for (const event of events) {
    if (event.seq < fromSeq) {
      result.push({ ...event });
      prevHash = event.hash;
      continue;
    }
    const base: Omit<AuditEvent, 'hash'> = {
      ...event,
      ...(event.seq === fromSeq
        ? {
            decision: { ...(event.decision ?? { kind: 'pass' }), reason },
            prevHash: prevHash ?? event.prevHash,
          }
        : { prevHash: prevHash ?? event.prevHash }),
    };
    const hash = hashAuditEvent(base);
    result.push({ ...base, hash });
    prevHash = hash;
  }
  return result;
}

describe('AC-EV-3 overlapping evidence bundles', () => {
  it('verifies two overlapping bundles and aligns shared seqs', () => {
    const key = generateEvidenceSigningKey();
    const events = makeChainedEvents(10);
    const root = newRoot();
    const dirA = join(root, 'a');
    const dirB = join(root, 'b');
    writeEvidenceBundle(
      dirA,
      inputFor(events.slice(0, 7), '2026-12-14T00:00:00.000Z', '2026-12-14T00:00:06.000Z', key),
    );
    writeEvidenceBundle(
      dirB,
      inputFor(events.slice(3), '2026-12-14T00:00:03.000Z', '2026-12-14T00:00:09.000Z', key),
    );
    expect(verifyEvidenceBundle(dirA).ok).toBe(true);
    expect(verifyEvidenceBundle(dirB).ok).toBe(true);
    const result = verifyEvidenceBundles([dirA, dirB]);
    expect(result.ok).toBe(true);
    expect(result.bundles.map((bundle) => bundle.dir)).toEqual([dirA, dirB]);
    expect(result.overlaps).toHaveLength(1);
    expect(result.overlaps[0]).toMatchObject({
      rangesOverlap: true,
      commonSeqCount: 4,
      ok: true,
    });
    expect(result.overlaps[0]?.issues).toEqual([]);
  });

  it('reports a contradiction when two individually valid bundles fork at a seq', () => {
    const key = generateEvidenceSigningKey();
    const events = makeChainedEvents(10);
    const forked = forkFrom(events, 6, 'FORKED DECISION');
    const root = newRoot();
    const dirA = join(root, 'a');
    const dirB = join(root, 'b');
    const dirFork = join(root, 'fork');
    writeEvidenceBundle(
      dirA,
      inputFor(events.slice(0, 7), '2026-12-14T00:00:00.000Z', '2026-12-14T00:00:06.000Z', key),
    );
    writeEvidenceBundle(
      dirB,
      inputFor(events.slice(3), '2026-12-14T00:00:03.000Z', '2026-12-14T00:00:09.000Z', key),
    );
    writeEvidenceBundle(
      dirFork,
      inputFor(forked.slice(3), '2026-12-14T00:00:03.000Z', '2026-12-14T00:00:09.000Z', key),
    );
    expect(verifyEvidenceBundle(dirFork).ok).toBe(true);
    expect(verifyEvidenceBundles([dirA, dirB]).ok).toBe(true);
    const result = verifyEvidenceBundles([dirA, dirFork]);
    expect(result.ok).toBe(false);
    const overlap = result.overlaps[0];
    expect(overlap?.rangesOverlap).toBe(true);
    expect(overlap?.ok).toBe(false);
    expect(overlap?.commonSeqCount).toBe(4);
    expect(
      overlap?.issues.some((issue) => issue.code === 'OVERLAP_EVENT_MISMATCH' && issue.seq === 6),
    ).toBe(true);
  });

  it('does not run overlap checks for disjoint time ranges', () => {
    const key = generateEvidenceSigningKey();
    const events = makeChainedEvents(6);
    const root = newRoot();
    const dirA = join(root, 'a');
    const dirB = join(root, 'b');
    writeEvidenceBundle(
      dirA,
      inputFor(events.slice(0, 3), '2026-12-14T00:00:00.000Z', '2026-12-14T00:00:02.000Z', key),
    );
    writeEvidenceBundle(
      dirB,
      inputFor(events.slice(3), '2026-12-14T00:00:03.000Z', '2026-12-14T00:00:05.000Z', key),
    );
    const result = verifyEvidenceBundles([dirA, dirB]);
    expect(result.ok).toBe(true);
    expect(result.overlaps[0]?.rangesOverlap).toBe(false);
  });

  it('fails overall when either bundle fails verification', () => {
    const key = generateEvidenceSigningKey();
    const events = makeChainedEvents(4);
    const root = newRoot();
    const dir = join(root, 'a');
    writeEvidenceBundle(
      dir,
      inputFor(events, '2026-12-14T00:00:00.000Z', '2026-12-14T00:00:03.000Z', key),
    );
    const missing = join(root, 'missing');
    const result = verifyEvidenceBundles([dir, missing]);
    expect(result.ok).toBe(false);
    expect(result.bundles[1]?.result.ok).toBe(false);
  });
});
