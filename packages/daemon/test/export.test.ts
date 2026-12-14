import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuditEvent, AuditEventDraft } from '@boundary-manager/core';
import {
  canonicalJson,
  REQUIRED_KNOWN_GAP_IDS,
  sha256Tagged,
  verifyEvidenceBundle,
  verifyEvidenceBundles,
} from '@boundary-manager/evidence';
import {
  AuditStore,
  databaseFilePath,
  deviceKeyFilePath,
  evidenceSigningKeyFromDevice,
  exportEvidenceFromStore,
  hmacKeyBytes,
  loadOrCreateDeviceKeys,
  SnapshotService,
  type ExportEvidenceOptions,
} from '../src/index.js';
import { makeDraft, tempDir } from './helpers.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Fixture {
  readonly root: string;
  readonly dataDir: string;
  readonly draftList: readonly AuditEventDraft[];
}

function setup(events: readonly AuditEventDraft[]): Fixture {
  const root = tempDir('bm-export-');
  roots.push(root);
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  loadOrCreateDeviceKeys(dataDir);
  const dbPath = databaseFilePath(dataDir);
  const audit = new AuditStore(dbPath);
  const snapshots = new SnapshotService(dbPath, hmacKeyBytes(loadOrCreateDeviceKeys(dataDir)));
  snapshots.issue({
    rules: [{ id: 'guard-1', kind: 'guard', params: { level: 0 } }],
    defaults: { unknownTool: 'allow', degraded: 'deny' },
  });
  for (const event of events) audit.appendEvent(event);
  audit.close();
  snapshots.close();
  return { root, dataDir, draftList: events };
}

function exportOptions(
  fixture: Fixture,
  name: string,
  overrides: Partial<ExportEvidenceOptions> = {},
): ExportEvidenceOptions {
  return {
    dataDir: fixture.dataDir,
    sessionId: 'session-1',
    from: '2026-12-14T00:00:00.000Z',
    to: '2026-12-14T00:00:10.000Z',
    outDir: join(fixture.root, name),
    platform: 'win32',
    adapterVersion: 'test-adapter',
    protectionMode: 'soft',
    now: new Date('2026-12-14T02:00:00.000Z'),
    ...overrides,
  };
}

function listFilesRecursive(dir: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...listFilesRecursive(join(dir, entry.name), rel));
    else out.push(rel);
  }
  return out;
}

function makeEvents(count = 5): AuditEventDraft[] {
  return Array.from({ length: count }, (_value, index) => makeDraft(index + 1));
}

describe('exportEvidenceFromStore (daemon \u2192 evidence package)', () => {
  it('exports a signed bundle from SQLite and verifies offline (AC-EV-1/2/4/5 base)', () => {
    const fixture = setup(makeEvents(5));
    const result = exportEvidenceFromStore(
      exportOptions(fixture, 'bundle', {
        execAllowlist: [
          { exePath: 'C:/Windows/System32/pwsh.exe', isShell: true },
          { exePath: 'C:/Program Files/nodejs/node.exe', isShell: false },
        ],
      }),
    );
    expect(result.dir).toBe(join(fixture.root, 'bundle'));
    expect(result.eventCount).toBe(5);
    expect(result.snapshotVersion).toBe(1);
    expect(result.files.sort()).toEqual(
      [
        'SIGNATURE',
        'chain.json',
        'declaration.json',
        'events.jsonl',
        'manifest.json',
        'rules.snapshot.json',
        'summary.md',
      ].sort(),
    );
    expect(result.bundleId).toMatch(/^evidence-20261214-0200-/);
    const verification = verifyEvidenceBundle(result.dir);
    expect(verification.ok).toBe(true);
    expect(verification.eventCount).toBe(5);
    expect(verification.issues).toEqual([]);

    const manifest = JSON.parse(readFileSync(join(result.dir, 'manifest.json'), 'utf8')) as {
      range: { from: string; to: string };
      files: { path: string; sha256: string }[];
      deviceFingerprint: string;
      sessionId: string;
    };
    expect(manifest.range).toEqual({
      from: '2026-12-14T00:00:00.000Z',
      to: '2026-12-14T00:00:10.000Z',
    });
    expect(manifest.sessionId).toBe('session-1');
    expect(manifest.deviceFingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    for (const entry of manifest.files) {
      expect(sha256Tagged(readFileSync(join(result.dir, entry.path))), entry.path).toBe(
        entry.sha256,
      );
    }

    const declaration = JSON.parse(readFileSync(join(result.dir, 'declaration.json'), 'utf8')) as {
      formatVersion: number;
      protectionMode: string;
      platform: string;
      adapterVersion: string;
      rulesVersion: number;
      execAllowlist: { exePath: string; isShell: boolean }[];
      knownGaps: string[];
    };
    expect(declaration).toMatchObject({
      formatVersion: 1,
      protectionMode: 'soft',
      platform: 'win32',
      adapterVersion: 'test-adapter',
      rulesVersion: 1,
    });
    expect(declaration.knownGaps).toEqual(REQUIRED_KNOWN_GAP_IDS);
    expect(declaration.execAllowlist).toHaveLength(2);

    const snapshot = JSON.parse(readFileSync(join(result.dir, 'rules.snapshot.json'), 'utf8')) as {
      version: number;
      signature: string;
    };
    expect(snapshot.version).toBe(1);
    expect(snapshot.signature).toMatch(/^hmac-sha256:[0-9a-f]{64}$/);

    const summary = readFileSync(join(result.dir, 'summary.md'), 'utf8');
    expect(summary).toContain('能证明');
    expect(summary).toContain('不能证明');
    expect(summary).toContain('isShell');
    expect(summary).toContain('pwsh.exe');
    expect(summary).toContain('已知空洞');

    const verifyStore = new AuditStore(databaseFilePath(fixture.dataDir), { readOnly: true });
    try {
      const records = verifyStore.listEvidenceBundles();
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        id: result.bundleId,
        path: result.dir,
        manifestHash: result.manifestSha256,
      });
    } finally {
      verifyStore.close();
    }
  });

  it('AC-EV-1: tampered exported event fails verify and locates the event', () => {
    const fixture = setup(makeEvents(4));
    const result = exportEvidenceFromStore(exportOptions(fixture, 'bundle'));
    const eventsPath = join(result.dir, 'events.jsonl');
    const lines = readFileSync(eventsPath, 'utf8').split('\n');
    const parsed = JSON.parse(lines[1] ?? '') as AuditEvent;
    lines[1] = canonicalJson({
      ...parsed,
      decision: { ...(parsed.decision ?? { kind: 'pass' }), reason: 'TAMPERED' },
    });
    writeFileSync(eventsPath, lines.join('\n'), 'utf8');
    const verification = verifyEvidenceBundle(result.dir);
    expect(verification.ok).toBe(false);
    expect(verification.firstBadEvent).toMatchObject({
      code: 'EVENT_HASH_MISMATCH',
      seq: 2,
      id: 'evt-2',
      line: 2,
    });
  });

  it('AC-EV-2: missing or extra files are detected', () => {
    const fixture = setup(makeEvents(3));
    const result = exportEvidenceFromStore(exportOptions(fixture, 'bundle'));
    writeFileSync(join(result.dir, 'rogue.txt'), 'rogue', 'utf8');
    let verification = verifyEvidenceBundle(result.dir);
    expect(verification.ok).toBe(false);
    expect(verification.issues.some((issue) => issue.code === 'EVIDENCE_FILE_UNEXPECTED')).toBe(
      true,
    );
    unlinkSync(join(result.dir, 'rogue.txt'));
    unlinkSync(join(result.dir, 'chain.json'));
    verification = verifyEvidenceBundle(result.dir);
    expect(verification.ok).toBe(false);
    expect(
      verification.issues.some(
        (issue) => issue.code === 'EVIDENCE_FILE_MISSING' && issue.file === 'chain.json',
      ),
    ).toBe(true);
  });

  it('AC-EV-3: two exported bundles with overlapping ranges align by seq', () => {
    const fixture = setup(makeEvents(5));
    const first = exportEvidenceFromStore(
      exportOptions(fixture, 'bundle-a', {
        from: '2026-12-14T00:00:00.000Z',
        to: '2026-12-14T00:00:03.000Z',
      }),
    );
    const second = exportEvidenceFromStore(
      exportOptions(fixture, 'bundle-b', {
        from: '2026-12-14T00:00:02.000Z',
        to: '2026-12-14T00:00:05.000Z',
      }),
    );
    expect(first.eventCount).toBe(3);
    expect(second.eventCount).toBe(4);
    expect(verifyEvidenceBundle(first.dir).ok).toBe(true);
    expect(verifyEvidenceBundle(second.dir).ok).toBe(true);
    const result = verifyEvidenceBundles([first.dir, second.dir]);
    expect(result.ok).toBe(true);
    expect(result.overlaps[0]).toMatchObject({
      rangesOverlap: true,
      commonSeqCount: 2,
      ok: true,
    });
  });

  it('AC-EV-4/5: exported declaration includes allowlist state and leaks no device key or canary', () => {
    const canary = 'BM_CANARY_EXPORT_9c8b7a6f5e4d';
    const base = makeDraft(1);
    const events: AuditEventDraft[] = [
      makeDraft(1),
      makeDraft(2, {
        decision: { kind: 'ask', ruleId: 'rule-2', reason: 'needs approval' },
        human: { challengeId: 'challenge-2', approvedBy: 'totp' },
        action: {
          ...base.action!,
          raw: { tool: 'vault.use', argsDigest: sha256Tagged(canary) },
        },
      }),
      makeDraft(3),
    ];
    const fixture = setup(events);
    const token = 'bm-runtime-token-canary-do-not-export';
    writeFileSync(
      join(fixture.dataDir, 'runtime.json'),
      JSON.stringify({
        pid: 1234,
        port: 5555,
        token,
        startedAt: '2026-12-14T00:00:00.000Z',
        protocolVersion: 1,
      }),
      'utf8',
    );
    const result = exportEvidenceFromStore(
      exportOptions(fixture, 'bundle', {
        execAllowlist: [{ exePath: 'C:/Windows/System32/pwsh.exe', isShell: true }],
      }),
    );
    const verification = verifyEvidenceBundle(result.dir);
    expect(verification.ok).toBe(true);
    const declaration = JSON.parse(readFileSync(join(result.dir, 'declaration.json'), 'utf8')) as {
      execAllowlist: { exePath: string; isShell: boolean }[];
    };
    expect(declaration.execAllowlist).toEqual([
      { exePath: 'C:/Windows/System32/pwsh.exe', isShell: true },
    ]);
    const keys = loadOrCreateDeviceKeys(fixture.dataDir);
    const privateKey = evidenceSigningKeyFromDevice(keys).privateKeyPem;
    const files = listFilesRecursive(result.dir);
    expect(files).toHaveLength(7);
    for (const file of files) {
      const content = readFileSync(join(result.dir, file), 'utf8');
      expect(content.includes(canary), `${file} contains canary`).toBe(false);
      expect(content.includes(keys.hmacKey), `${file} contains HMAC key`).toBe(false);
      expect(content.includes(privateKey), `${file} contains private key`).toBe(false);
      expect(content.includes(token), `${file} contains runtime token`).toBe(false);
    }
    const exportedEvents = readFileSync(join(result.dir, 'events.jsonl'), 'utf8');
    expect(exportedEvents).toContain(sha256Tagged(canary));
    expect(exportedEvents).toContain('approvedBy');
    const summary = readFileSync(join(result.dir, 'summary.md'), 'utf8');
    expect(summary).toContain('approvedBy=totp');
    expect(summary).toContain('challenge-2');
  });

  it('fails clearly when the database or snapshot is missing', () => {
    const root = tempDir('bm-export-errors-');
    roots.push(root);
    const emptyDir = join(root, 'empty');
    mkdirSync(emptyDir, { recursive: true });
    expect(() =>
      exportEvidenceFromStore({
        dataDir: emptyDir,
        sessionId: 'session-1',
        from: '2026-12-14T00:00:00.000Z',
        to: '2026-12-14T00:00:10.000Z',
        outDir: join(root, 'out'),
      }),
    ).toThrow(/不存在/);

    const dataDir = join(root, 'data');
    mkdirSync(dataDir, { recursive: true });
    loadOrCreateDeviceKeys(dataDir);
    const audit = new AuditStore(databaseFilePath(dataDir));
    audit.close();
    try {
      exportEvidenceFromStore({
        dataDir,
        sessionId: 'session-1',
        from: '2026-12-14T00:00:00.000Z',
        to: '2026-12-14T00:00:10.000Z',
        outDir: join(root, 'out2'),
      });
      throw new Error('should have thrown');
    } catch (error) {
      expect((error as { code?: string }).code).toBe('BM_NO_SNAPSHOT');
    }
  });

  it('rejects invalid ranges and non-empty output directories', () => {
    const fixture = setup(makeEvents(2));
    expect(() =>
      exportEvidenceFromStore(
        exportOptions(fixture, 'bad-range', {
          from: '2026-12-14T00:00:10.000Z',
          to: '2026-12-14T00:00:00.000Z',
        }),
      ),
    ).toThrow(/from/);
    const outDir = join(fixture.root, 'nonempty');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'x.txt'), 'x', 'utf8');
    try {
      exportEvidenceFromStore(exportOptions(fixture, 'nonempty'));
      throw new Error('should have thrown');
    } catch (error) {
      expect((error as { code?: string }).code).toBe('BM_EVIDENCE_OUT_NOT_EMPTY');
    }
  });

  it('exports an empty range (no events) as a valid bundle', () => {
    const fixture = setup(makeEvents(2));
    const result = exportEvidenceFromStore(
      exportOptions(fixture, 'empty', {
        from: '2026-12-14T03:00:00.000Z',
        to: '2026-12-14T04:00:00.000Z',
      }),
    );
    expect(result.eventCount).toBe(0);
    expect(verifyEvidenceBundle(result.dir).ok).toBe(true);
  });

  it('reports device key presence without exporting it', () => {
    const fixture = setup(makeEvents(1));
    expect(existsSync(deviceKeyFilePath(fixture.dataDir))).toBe(true);
    const keys = loadOrCreateDeviceKeys(fixture.dataDir);
    expect(existsSync(join(fixture.root, 'data'))).toBe(true);
    const raw = readFileSync(deviceKeyFilePath(fixture.dataDir), 'utf8');
    expect(raw).toContain(keys.hmacKey);
  });
});
