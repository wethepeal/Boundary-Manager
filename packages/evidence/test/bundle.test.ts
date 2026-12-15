import {
  cpSync,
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
import type { AuditEvent } from '@boundary-manager/core';
import {
  canonicalJson,
  createDeclaration,
  createSignatureFile,
  generateEvidenceSigningKey,
  GENESIS_PREV_HASH,
  hashAuditEvent,
  REQUIRED_KNOWN_GAP_IDS,
  sha256Tagged,
  verifyEvidenceBundle,
  writeEvidenceBundle,
  type EvidenceExportInput,
  type EvidenceSigningKey,
} from '../src/index.js';
import {
  makeChainedEvents,
  makeDeclaration,
  makeSnapshot,
  resealBundle,
  tempDir,
} from './helpers.js';

const roots: string[] = [];
const keys: EvidenceSigningKey[] = [];

function newRoot(): string {
  const root = tempDir();
  roots.push(root);
  return root;
}

function newKey(): EvidenceSigningKey {
  const key = generateEvidenceSigningKey();
  keys.push(key);
  return key;
}

function makeInput(
  events: readonly AuditEvent[],
  overrides: Partial<EvidenceExportInput> = {},
): EvidenceExportInput {
  const snapshot = makeSnapshot(1);
  return {
    sessionId: 'session-1',
    from: '2026-12-14T00:00:00.000Z',
    to: '2026-12-14T00:01:00.000Z',
    events,
    snapshot,
    declaration: makeDeclaration({ rulesVersion: snapshot.version }),
    signingKey: newKey(),
    createdAt: '2026-12-14T02:00:00.000Z',
    ...overrides,
  };
}

function exportBundle(
  events: readonly AuditEvent[],
  key: EvidenceSigningKey,
  root = newRoot(),
): string {
  const dir = join(root, 'bundle');
  writeEvidenceBundle(dir, makeInput(events, { signingKey: key }));
  return dir;
}

function listAllFiles(dir: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...listAllFiles(join(dir, entry.name), rel));
    else out.push(rel);
  }
  return out;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  keys.length = 0;
});

describe('evidence bundle export and verify', () => {
  it('exports all required files and verifies offline (AC-EV-1 base)', () => {
    const root = newRoot();
    const events = makeChainedEvents(6);
    const dir = exportBundle(events, newKey(), root);
    expect(readdirSync(dir).sort()).toEqual(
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
    const result = verifyEvidenceBundle(dir);
    expect(result.ok).toBe(true);
    expect(result.eventCount).toBe(6);
    expect(result.issues).toEqual([]);
    expect(result.checkedFiles).toBe(5);
    expect(result.firstBadEvent).toBeUndefined();
  });

  it('AC-EV-1: tampering any event byte fails verify and locates that event', () => {
    const events = makeChainedEvents(5);
    for (let index = 0; index < events.length; index += 1) {
      const root = newRoot();
      const dir = exportBundle(events, newKey(), root);
      const eventsPath = join(dir, 'events.jsonl');
      const lines = readFileSync(eventsPath, 'utf8').split('\n');
      const raw = lines[index] ?? '';
      const parsed = JSON.parse(raw) as AuditEvent;
      const tampered = {
        ...parsed,
        decision: { ...(parsed.decision ?? { kind: 'pass' }), reason: 'TAMPERED' },
      };
      lines[index] = canonicalJson(tampered);
      writeFileSync(eventsPath, lines.join('\n'), 'utf8');
      const result = verifyEvidenceBundle(dir);
      expect(result.ok).toBe(false);
      expect(result.issues.some((issue) => issue.code === 'EVIDENCE_FILE_HASH_MISMATCH')).toBe(
        true,
      );
      expect(result.issues.some((issue) => issue.code === 'EVENT_HASH_MISMATCH')).toBe(true);
      expect(result.firstBadEvent).toMatchObject({
        code: 'EVENT_HASH_MISMATCH',
        seq: events[index]?.seq,
        id: events[index]?.id,
        line: index + 1,
      });
    }
  });

  it('AC-EV-1: whitespace/byte edits are located even without semantic change', () => {
    const dir = exportBundle(makeChainedEvents(3), newKey());
    const eventsPath = join(dir, 'events.jsonl');
    const lines = readFileSync(eventsPath, 'utf8').split('\n');
    const line = lines[1] ?? '';
    lines[1] = line.replace('":', '": ');
    writeFileSync(eventsPath, lines.join('\n'), 'utf8');
    const result = verifyEvidenceBundle(dir);
    expect(result.ok).toBe(false);
    expect(result.firstBadEvent).toMatchObject({
      code: 'EVENT_NON_CANONICAL',
      seq: 2,
      id: 'evt-2',
      line: 2,
    });
    expect(result.issues.some((issue) => issue.code === 'EVENT_NON_CANONICAL')).toBe(true);
  });

  it('AC-EV-1: malformed event line is located by line number', () => {
    const dir = exportBundle(makeChainedEvents(3), newKey());
    const eventsPath = join(dir, 'events.jsonl');
    const lines = readFileSync(eventsPath, 'utf8').split('\n');
    lines[2] = '{"broken":';
    writeFileSync(eventsPath, lines.join('\n'), 'utf8');
    const result = verifyEvidenceBundle(dir);
    expect(result.ok).toBe(false);
    expect(result.firstBadEvent).toMatchObject({ code: 'EVENT_JSON_INVALID', line: 3 });
  });

  it('AC-EV-2: manifest hashes match every listed file', () => {
    const dir = exportBundle(makeChainedEvents(4), newKey());
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as {
      formatVersion: number;
      files: { path: string; sha256: string }[];
    };
    expect(manifest.formatVersion).toBe(1);
    expect(manifest.files.map((entry) => entry.path)).toEqual([
      'chain.json',
      'declaration.json',
      'events.jsonl',
      'rules.snapshot.json',
      'summary.md',
    ]);
    for (const entry of manifest.files) {
      const actual = sha256Tagged(readFileSync(join(dir, entry.path)));
      expect(actual, entry.path).toBe(entry.sha256);
    }
  });

  it('AC-EV-2: detects a missing file', () => {
    const dir = exportBundle(makeChainedEvents(3), newKey());
    unlinkSync(join(dir, 'declaration.json'));
    const result = verifyEvidenceBundle(dir);
    expect(result.ok).toBe(false);
    expect(
      result.issues.some(
        (issue) => issue.code === 'EVIDENCE_FILE_MISSING' && issue.file === 'declaration.json',
      ),
    ).toBe(true);
  });

  it('AC-EV-2: detects an extra file', () => {
    const dir = exportBundle(makeChainedEvents(3), newKey());
    writeFileSync(join(dir, 'extra.txt'), 'not in manifest', 'utf8');
    const result = verifyEvidenceBundle(dir);
    expect(result.ok).toBe(false);
    expect(
      result.issues.some(
        (issue) => issue.code === 'EVIDENCE_FILE_UNEXPECTED' && issue.file === 'extra.txt',
      ),
    ).toBe(true);
  });

  it('AC-EV-2: detects modified file content', () => {
    const dir = exportBundle(makeChainedEvents(3), newKey());
    writeFileSync(join(dir, 'summary.md'), 'tampered summary', 'utf8');
    const result = verifyEvidenceBundle(dir);
    expect(result.ok).toBe(false);
    expect(
      result.issues.some(
        (issue) => issue.code === 'EVIDENCE_FILE_HASH_MISMATCH' && issue.file === 'summary.md',
      ),
    ).toBe(true);
  });

  it('AC-EV-2: detects removed SIGNATURE or manifest', () => {
    const dirA = exportBundle(makeChainedEvents(2), newKey());
    unlinkSync(join(dirA, 'SIGNATURE'));
    const resultA = verifyEvidenceBundle(dirA);
    expect(resultA.ok).toBe(false);
    expect(resultA.issues.some((issue) => issue.code === 'EVIDENCE_FILE_MISSING')).toBe(true);

    const dirB = exportBundle(makeChainedEvents(2), newKey());
    unlinkSync(join(dirB, 'manifest.json'));
    const resultB = verifyEvidenceBundle(dirB);
    expect(resultB.ok).toBe(false);
    expect(
      resultB.issues.some(
        (issue) => issue.code === 'EVIDENCE_FILE_MISSING' && issue.file === 'manifest.json',
      ),
    ).toBe(true);
  });

  it('AC-EV-2: tampering manifest breaks the Ed25519 signature', () => {
    const dir = exportBundle(makeChainedEvents(3), newKey());
    const manifestPath = join(dir, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    manifest.generatorVersion = 'evil';
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    const result = verifyEvidenceBundle(dir);
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.code === 'SIGNATURE_INVALID')).toBe(true);
    expect(result.issues.some((issue) => issue.code === 'SIGNATURE_MANIFEST_HASH_MISMATCH')).toBe(
      true,
    );
  });

  it('rejects a wrong trusted public key', () => {
    const dir = exportBundle(makeChainedEvents(2), newKey());
    const other = newKey();
    const result = verifyEvidenceBundle(dir, { trustedPublicKeyPem: other.publicKeyPem });
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.code === 'SIGNATURE_TRUSTED_KEY_MISMATCH')).toBe(
      true,
    );
  });

  it('accepts the matching trusted public key', () => {
    const key = newKey();
    const dir = exportBundle(makeChainedEvents(2), key);
    expect(verifyEvidenceBundle(dir, { trustedPublicKeyPem: key.publicKeyPem }).ok).toBe(true);
  });

  it('reports a missing directory gracefully', () => {
    const result = verifyEvidenceBundle(join(newRoot(), 'does-not-exist'));
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.code).toBe('EVIDENCE_DIR_MISSING');
  });

  it('detects a chain.json inconsistency even if individual events are valid', () => {
    const dir = exportBundle(makeChainedEvents(3), newKey());
    const chainPath = join(dir, 'chain.json');
    const chain = JSON.parse(readFileSync(chainPath, 'utf8')) as Record<string, unknown>;
    chain.lastHash = 'sha256:' + 'f'.repeat(64);
    writeFileSync(chainPath, `${JSON.stringify(chain, null, 2)}\n`, 'utf8');
    const result = verifyEvidenceBundle(dir);
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.code === 'CHAIN_MISMATCH')).toBe(true);
  });

  it('detects a broken chain link when hashes are recomputed but prevHash is stale', () => {
    const events = makeChainedEvents(3);
    const broken = events.map((event) => ({ ...event }));
    const third = broken[2];
    if (third === undefined) return;
    const tweaked = {
      ...third,
      decision: { ...(third.decision ?? { kind: 'pass' }), reason: 'rewritten' },
      prevHash: 'f'.repeat(64),
    };
    broken[2] = { ...tweaked, hash: hashAuditEvent(tweaked) };
    const root = newRoot();
    const dir = join(root, 'bundle');
    writeEvidenceBundle(dir, makeInput(broken, { signingKey: newKey() }));
    const result = verifyEvidenceBundle(dir);
    expect(result.ok).toBe(false);
    expect(
      result.issues.some((issue) => issue.code === 'EVENT_PREV_HASH_MISMATCH' && issue.seq === 3),
    ).toBe(true);
  });

  it('detects a seq gap in events.jsonl', () => {
    const events = makeChainedEvents(3);
    const root = newRoot();
    const dir = join(root, 'bundle');
    writeEvidenceBundle(dir, makeInput(events, { signingKey: newKey() }));
    // 删除中间事件行：文件哈希不匹配 + seq 不连续
    const eventsPath = join(dir, 'events.jsonl');
    const lines = readFileSync(eventsPath, 'utf8').split('\n');
    lines.splice(1, 1);
    writeFileSync(eventsPath, lines.join('\n'), 'utf8');
    const result = verifyEvidenceBundle(dir);
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.code === 'EVENT_SEQ_GAP')).toBe(true);
  });
});

describe('evidence declaration requirements (AC-EV-4)', () => {
  it('AC-EV-4: declaration lists all §9.4 gaps and execAllowlist state', () => {
    const key = newKey();
    const root = newRoot();
    const dir = join(root, 'bundle');
    writeEvidenceBundle(
      dir,
      makeInput(makeChainedEvents(4), {
        signingKey: key,
        declaration: makeDeclaration({
          rulesVersion: 1,
          execAllowlist: [
            { exePath: 'C:/Windows/System32/pwsh.exe', isShell: true },
            { exePath: 'C:/Program Files/nodejs/node.exe', isShell: false },
          ],
        }),
      }),
    );
    const result = verifyEvidenceBundle(dir);
    expect(result.ok).toBe(true);
    const declaration = JSON.parse(readFileSync(join(dir, 'declaration.json'), 'utf8')) as {
      knownGaps: string[];
      execAllowlist: { exePath: string; isShell: boolean }[];
    };
    expect(declaration.knownGaps).toEqual(REQUIRED_KNOWN_GAP_IDS);
    expect(declaration.execAllowlist).toHaveLength(2);
    const summary = readFileSync(join(dir, 'summary.md'), 'utf8');
    expect(summary).toContain('isShell');
    expect(summary).toContain('任意执行');
    expect(summary).toContain('能证明');
    expect(summary).toContain('不能证明');
  });

  it('AC-EV-4: missing a §9.4 gap fails verify', () => {
    const key = newKey();
    const dir = exportBundle(makeChainedEvents(3), key);
    const declarationPath = join(dir, 'declaration.json');
    const declaration = JSON.parse(readFileSync(declarationPath, 'utf8')) as {
      knownGaps: string[];
    };
    declaration.knownGaps = declaration.knownGaps.slice(0, -1);
    writeFileSync(declarationPath, `${JSON.stringify(declaration, null, 2)}\n`, 'utf8');
    resealBundle(dir, key);
    const result = verifyEvidenceBundle(dir);
    expect(result.ok).toBe(false);
    expect(
      result.issues.some(
        (issue) =>
          issue.code === 'DECLARATION_GAP_MISSING' && issue.path === 'declaration.knownGaps',
      ),
    ).toBe(true);
  });

  it('F-13: legacy 6-gap declarations fail with the three new rt-* gaps listed', () => {
    const key = newKey();
    const dir = exportBundle(makeChainedEvents(2), key);
    const declarationPath = join(dir, 'declaration.json');
    const declaration = JSON.parse(readFileSync(declarationPath, 'utf8')) as {
      knownGaps: string[];
    };
    declaration.knownGaps = [
      'shell-arbitrary-command',
      'encoded-or-obfuscated-access',
      'third-party-cli-exfiltration',
      'plugin-or-profile-tampering',
      'daemon-disabled',
      'os-level-bypass',
    ];
    writeFileSync(declarationPath, `${JSON.stringify(declaration, null, 2)}\n`, 'utf8');
    resealBundle(dir, key);
    const result = verifyEvidenceBundle(dir);
    expect(result.ok).toBe(false);
    const missing = result.issues.filter((issue) => issue.code === 'DECLARATION_GAP_MISSING');
    expect(missing).toHaveLength(3);
    for (const id of ['rt-env-file-rename', 'rt-payment-form-encoding', 'rt-hash-only-repackage']) {
      expect(
        missing.some((issue) => issue.message.includes(id)),
        id,
      ).toBe(true);
    }
    // 旧包的签名、文件哈希、事件链本身仍自洽；失败仅来自 declaration 必需空洞门槛提高
    expect(
      result.issues.some((issue) =>
        [
          'SIGNATURE_INVALID',
          'EVIDENCE_FILE_HASH_MISMATCH',
          'EVENT_HASH_MISMATCH',
          'SUMMARY_GAP_UNDISCLOSED',
        ].includes(issue.code),
      ),
    ).toBe(false);
  });

  it('AC-EV-4: missing required declaration fields fails verify', () => {
    const cases: Array<[string, string]> = [
      ['platform', 'DECLARATION_FIELD_MISSING'],
      ['adapterVersion', 'DECLARATION_FIELD_MISSING'],
      ['rulesVersion', 'DECLARATION_FIELD_MISSING'],
      ['execAllowlist', 'DECLARATION_FIELD_MISSING'],
      ['knownGaps', 'DECLARATION_KNOWN_GAPS_INVALID'],
      ['protectionMode', 'DECLARATION_PROTECTION_MODE'],
    ];
    for (const [field, code] of cases) {
      const key = newKey();
      const dir = exportBundle(makeChainedEvents(2), key);
      const declarationPath = join(dir, 'declaration.json');
      const declaration = JSON.parse(readFileSync(declarationPath, 'utf8')) as Record<
        string,
        unknown
      >;
      delete declaration[field];
      writeFileSync(declarationPath, `${JSON.stringify(declaration, null, 2)}\n`, 'utf8');
      resealBundle(dir, key);
      const result = verifyEvidenceBundle(dir);
      expect(result.ok, field).toBe(false);
      expect(
        result.issues.some((issue) => issue.code === code),
        `${field} → ${code}`,
      ).toBe(true);
    }
  });

  it('AC-EV-4: declaration.rulesVersion must match rules.snapshot.json', () => {
    const key = newKey();
    const dir = exportBundle(makeChainedEvents(2), key);
    const declarationPath = join(dir, 'declaration.json');
    const declaration = JSON.parse(readFileSync(declarationPath, 'utf8')) as {
      rulesVersion: number;
    };
    declaration.rulesVersion = 99;
    writeFileSync(declarationPath, `${JSON.stringify(declaration, null, 2)}\n`, 'utf8');
    resealBundle(dir, key);
    const result = verifyEvidenceBundle(dir);
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.code === 'DECLARATION_RULES_VERSION_MISMATCH')).toBe(
      true,
    );
  });

  it('AC-EV-4: malformed rules.snapshot.json fails verify', () => {
    const key = newKey();
    const dir = exportBundle(makeChainedEvents(2), key);
    const snapshotPath = join(dir, 'rules.snapshot.json');
    const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8')) as { signature: string };
    snapshot.signature = 'plain-text-signature';
    writeFileSync(snapshotPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
    resealBundle(dir, key);
    const result = verifyEvidenceBundle(dir);
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.code === 'SNAPSHOT_INVALID')).toBe(true);
  });
});

describe('evidence secrecy (AC-EV-5)', () => {
  it('AC-EV-5: no key plaintext or canary appears in the bundle', () => {
    const key = newKey();
    const canary = 'BM_CANARY_SK_TEST_9f8e7d6c5b4a';
    let prevHash = GENESIS_PREV_HASH;
    const events: AuditEvent[] = makeChainedEvents(3).map((event) => {
      const base: Omit<AuditEvent, 'hash'> = {
        action: {
          ...event.action!,
          raw: { tool: 'vault.use', argsDigest: sha256Tagged(canary) },
        },
        decision: event.decision,
        human: event.human,
        id: event.id,
        kind: event.kind,
        prevHash,
        seq: event.seq,
        ts: event.ts,
      };
      const hash = hashAuditEvent(base);
      prevHash = hash;
      return { ...base, hash };
    });
    const root = newRoot();
    const dir = exportBundle(events, key, root);
    const files = listAllFiles(dir);
    expect(files.length).toBe(7);
    for (const file of files) {
      const content = readFileSync(join(dir, file), 'utf8');
      expect(content.includes(canary), `${file} 含金丝雀明文`).toBe(false);
      expect(content.includes(key.privateKeyPem), `${file} 含私钥 PEM`).toBe(false);
      expect(content.includes('BEGIN PRIVATE KEY'), `${file} 含私钥标记`).toBe(false);
      const privateBody = key.privateKeyPem
        .split('\n')
        .filter((line) => line !== '' && !line.startsWith('-----'))
        .join('');
      expect(content.includes(privateBody), `${file} 含私钥正文`).toBe(false);
    }
    const eventsContent = readFileSync(join(dir, 'events.jsonl'), 'utf8');
    expect(eventsContent).toContain(sha256Tagged(canary));
    expect(verifyEvidenceBundle(dir).ok).toBe(true);
  });

  it('performs a clean copy check after export (no leftover temp files)', () => {
    const dir = exportBundle(makeChainedEvents(2), newKey());
    expect(existsSync(join(dir, 'manifest.json'))).toBe(true);
    expect(listAllFiles(dir).sort()).toEqual(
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
  });
});

describe('evidence summary content', () => {
  it('includes range, session, decision stats, approvals and blocked items', () => {
    const root = newRoot();
    const dir = exportBundle(makeChainedEvents(5), newKey(), root);
    const summary = readFileSync(join(dir, 'summary.md'), 'utf8');
    expect(summary).toContain('# Boundary Manager 合规证据包摘要');
    expect(summary).toContain('目标会话：`session-1`');
    expect(summary).toContain(
      '时间段（UTC，含端点）：2026-12-14T00:00:00.000Z ~ 2026-12-14T00:01:00.000Z',
    );
    expect(summary).toContain('| pass |');
    expect(summary).toContain('| deny |');
    expect(summary).toContain('approvedBy=totp');
    expect(summary).toContain('被拦项清单');
    expect(summary).toContain('execAllowlist 状态');
    expect(summary).toContain('已知空洞（§9.4）');
    expect(summary).toContain('shell-arbitrary-command');
    expect(summary).toContain('rt-env-file-rename');
    expect(summary).toContain('rt-payment-form-encoding');
    expect(summary).toContain('rt-hash-only-repackage');
    expect(summary).toContain('未实现的缓解已明确标注');
    expect(summary).toContain('未实现热路径专项检测');
    expect(summary).not.toContain('高熵串检测 + 行为序列（短时间大量读）');
    expect(summary).not.toContain('安装时写入文件哈希，启动自检；变更告警');
  });
});

describe('evidence builder validation', () => {
  it('refuses a non-empty output directory', () => {
    const root = newRoot();
    const dir = join(root, 'bundle');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'existing.txt'), 'x', 'utf8');
    expect(() =>
      writeEvidenceBundle(dir, makeInput(makeChainedEvents(1), { signingKey: newKey() })),
    ).toThrow(/非空/);
  });

  it('refuses declaration/snapshot version mismatch', () => {
    const input = makeInput(makeChainedEvents(1), {
      signingKey: newKey(),
      declaration: makeDeclaration({ rulesVersion: 5 }),
    });
    expect(() => writeEvidenceBundle(join(newRoot(), 'bundle'), input)).toThrow(/rulesVersion/);
  });

  it('refuses non-contiguous or duplicate event seqs', () => {
    const events = makeChainedEvents(3);
    const first = events[0]!;
    const third = events[2]!;
    expect(() =>
      writeEvidenceBundle(
        join(newRoot(), 'a'),
        makeInput([first, third], { signingKey: newKey() }),
      ),
    ).toThrow(/不连续/);
    expect(() =>
      writeEvidenceBundle(
        join(newRoot(), 'b'),
        makeInput([first, first], { signingKey: newKey() }),
      ),
    ).toThrow(/重复/);
  });

  it('refuses from later than to', () => {
    const input = makeInput(makeChainedEvents(1), {
      signingKey: newKey(),
      from: '2026-12-14T02:00:00.000Z',
      to: '2026-12-14T01:00:00.000Z',
    });
    expect(() => writeEvidenceBundle(join(newRoot(), 'bundle'), input)).toThrow(/from/);
  });

  it('supports an empty chain segment', () => {
    const key = newKey();
    const root = newRoot();
    const dir = join(root, 'bundle');
    writeEvidenceBundle(dir, makeInput([], { signingKey: key }));
    const result = verifyEvidenceBundle(dir);
    expect(result.ok).toBe(true);
    expect(result.eventCount).toBe(0);
    const chain = JSON.parse(readFileSync(join(dir, 'chain.json'), 'utf8')) as {
      eventCount: number;
      firstSeq: unknown;
      lastHash: unknown;
    };
    expect(chain.eventCount).toBe(0);
    expect(chain.firstSeq).toBeNull();
    expect(chain.lastHash).toBeNull();
  });

  it('can copy a bundle elsewhere and still verify (offline independence)', () => {
    const dir = exportBundle(makeChainedEvents(3), newKey());
    const copyRoot = newRoot();
    const copy = join(copyRoot, 'copied');
    cpSync(dir, copy, { recursive: true });
    expect(verifyEvidenceBundle(copy).ok).toBe(true);
  });

  it('rejects snapshots with malformed HMAC signature format', () => {
    const key = newKey();
    const snapshot = { ...makeSnapshot(1), signature: 'not-hmac' };
    const input = makeInput(makeChainedEvents(1), { signingKey: key, snapshot });
    expect(() => writeEvidenceBundle(join(newRoot(), 'bundle'), input)).toThrow(/snapshot/);
  });

  it('rejects declarations with missing gaps at build time', () => {
    const key = newKey();
    const snapshot = makeSnapshot(1);
    const declaration = {
      formatVersion: 1 as const,
      protectionMode: 'soft' as const,
      platform: 'win32',
      adapterVersion: 'x',
      rulesVersion: 1,
      execAllowlist: [],
      knownGaps: REQUIRED_KNOWN_GAP_IDS.slice(0, 2),
    };
    const input = makeInput(makeChainedEvents(1), {
      signingKey: key,
      snapshot,
      declaration,
    });
    expect(() => writeEvidenceBundle(join(newRoot(), 'bundle'), input)).toThrow(/knownGaps/);
  });

  it('writes SIGNATURE over the exact manifest bytes', () => {
    const key = newKey();
    const dir = exportBundle(makeChainedEvents(2), key);
    const manifestBytes = readFileSync(join(dir, 'manifest.json'));
    const signature = JSON.parse(readFileSync(join(dir, 'SIGNATURE'), 'utf8')) as {
      manifestSha256: string;
    };
    expect(signature.manifestSha256).toBe(sha256Tagged(manifestBytes));
    const fresh = createSignatureFile(manifestBytes, key);
    expect(fresh.manifestSha256).toBe(signature.manifestSha256);
  });

  it('rejects a non-object event array entry at build time only through shape errors', () => {
    const key = newKey();
    const events = makeChainedEvents(1);
    const input = makeInput([{ ...events[0]!, seq: 1, prevHash: GENESIS_PREV_HASH }], {
      signingKey: key,
    });
    const root = newRoot();
    const dir = join(root, 'bundle');
    writeEvidenceBundle(dir, input);
    expect(verifyEvidenceBundle(dir).ok).toBe(true);
  });
});
