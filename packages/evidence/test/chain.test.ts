import { describe, expect, it } from 'vitest';
import {
  createDeclaration,
  createSignatureFile,
  fingerprintPublicKey,
  generateEvidenceSigningKey,
  GENESIS_PREV_HASH,
  hashAuditEvent,
  publicKeysEqual,
  REQUIRED_KNOWN_GAP_IDS,
  sha256Tagged,
  validateDeclaration,
  verifyAuditEventHash,
  verifyManifestBytes,
} from '../src/index.js';
import { makeChainedEvents, makeDeclaration } from './helpers.js';

describe('audit chain hash', () => {
  it('is deterministic and includes seq/prevHash/content', () => {
    const event = makeChainedEvents(1)[0];
    expect(event).toBeDefined();
    if (event === undefined) return;
    const hash = hashAuditEvent(event);
    expect(hash).toBe(event.hash);
    expect(hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(verifyAuditEventHash(event)).toBe(true);
    expect(hashAuditEvent({ ...event, reason: 'x' } as never)).not.toBe(hash);
  });

  it('changes when any covered field changes', () => {
    const event = makeChainedEvents(2)[1];
    if (event === undefined) return;
    const base = hashAuditEvent(event);
    expect(hashAuditEvent({ ...event, seq: 99 })).not.toBe(base);
    expect(hashAuditEvent({ ...event, id: 'other' })).not.toBe(base);
    expect(hashAuditEvent({ ...event, kind: 'admin' })).not.toBe(base);
    expect(hashAuditEvent({ ...event, prevHash: 'f'.repeat(64) })).not.toBe(base);
    expect(hashAuditEvent({ ...event, decision: { ...event.decision, kind: 'pass' } })).not.toBe(
      base,
    );
  });

  it('links prevHash across consecutive events', () => {
    const events = makeChainedEvents(4);
    expect(events[0]?.prevHash).toBe(GENESIS_PREV_HASH);
    expect(events[1]?.prevHash).toBe(events[0]?.hash);
    expect(events[2]?.prevHash).toBe(events[1]?.hash);
    expect(events[3]?.prevHash).toBe(events[2]?.hash);
  });
});

describe('declaration validation', () => {
  it('accepts a complete declaration listing all §9.4 gaps', () => {
    const declaration = makeDeclaration();
    expect(validateDeclaration(declaration)).toEqual([]);
    expect(declaration.knownGaps).toEqual(REQUIRED_KNOWN_GAP_IDS);
    expect(declaration.protectionMode).toBe('soft');
  });

  it('accepts explicit execAllowlist including shell entries', () => {
    const declaration = createDeclaration({
      platform: 'win32',
      adapterVersion: 'dsh@0.3.0-rc.1',
      rulesVersion: 2,
      protectionMode: 'hard',
      execAllowlist: [
        { exePath: 'C:/Program Files/nodejs/node.exe', isShell: false },
        { exePath: 'C:/Windows/System32/pwsh.exe', isShell: true },
      ],
    });
    expect(validateDeclaration(declaration)).toEqual([]);
    expect(declaration.execAllowlist).toHaveLength(2);
  });

  it('reports missing required fields', () => {
    const base = makeDeclaration() as unknown as Record<string, unknown>;
    const cases: Array<[string, string]> = [
      ['formatVersion', 'DECLARATION_FORMAT_VERSION'],
      ['protectionMode', 'DECLARATION_PROTECTION_MODE'],
      ['platform', 'DECLARATION_FIELD_MISSING'],
      ['adapterVersion', 'DECLARATION_FIELD_MISSING'],
      ['rulesVersion', 'DECLARATION_FIELD_MISSING'],
      ['execAllowlist', 'DECLARATION_FIELD_MISSING'],
      ['knownGaps', 'DECLARATION_KNOWN_GAPS_INVALID'],
    ];
    for (const [field, code] of cases) {
      const copy = { ...base };
      delete copy[field];
      const issues = validateDeclaration(copy);
      expect(
        issues.some((issue) => issue.code === code),
        `${field} → ${code}`,
      ).toBe(true);
    }
  });

  it('requires every §9.4 gap id in knownGaps', () => {
    for (const gap of REQUIRED_KNOWN_GAP_IDS) {
      const declaration = makeDeclaration({
        knownGaps: REQUIRED_KNOWN_GAP_IDS.filter((id) => id !== gap),
      });
      const issues = validateDeclaration(declaration);
      expect(
        issues.some(
          (issue) => issue.code === 'DECLARATION_GAP_MISSING' && issue.message.includes(gap),
        ),
        gap,
      ).toBe(true);
    }
  });

  it('rejects malformed execAllowlist entries', () => {
    const declaration = makeDeclaration({
      execAllowlist: [{ exePath: '', isShell: 'yes' as unknown as boolean }],
    });
    const issues = validateDeclaration(declaration);
    expect(issues.map((issue) => issue.code)).toContain('DECLARATION_EXEC_ALLOWLIST_INVALID');
  });

  it('rejects non-object declarations', () => {
    expect(validateDeclaration(null)[0]?.code).toBe('DECLARATION_NOT_OBJECT');
    expect(validateDeclaration([])[0]?.code).toBe('DECLARATION_NOT_OBJECT');
  });
});

describe('manifest signature helpers', () => {
  it('signs and verifies manifest bytes with Ed25519', () => {
    const key = generateEvidenceSigningKey();
    const bytes = Buffer.from('{"manifest":true}\n', 'utf8');
    const signature = createSignatureFile(bytes, key);
    expect(signature.algorithm).toBe('ed25519');
    expect(signature.manifestSha256).toBe(sha256Tagged(bytes));
    expect(verifyManifestBytes(bytes, signature.signature, signature.publicKeyPem)).toBe(true);
    expect(
      verifyManifestBytes(
        Buffer.from('{"manifest":false}\n'),
        signature.signature,
        signature.publicKeyPem,
      ),
    ).toBe(false);
  });

  it('derives a stable device fingerprint from the public key', () => {
    const key = generateEvidenceSigningKey();
    const a = fingerprintPublicKey(key.publicKeyPem);
    const b = fingerprintPublicKey(key.publicKeyPem);
    expect(a).toBe(b);
    expect(a).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('compares public keys structurally', () => {
    const keyA = generateEvidenceSigningKey();
    const keyB = generateEvidenceSigningKey();
    expect(publicKeysEqual(keyA.publicKeyPem, keyA.publicKeyPem)).toBe(true);
    expect(publicKeysEqual(keyA.publicKeyPem, keyB.publicKeyPem)).toBe(false);
    expect(publicKeysEqual('not-a-key', keyA.publicKeyPem)).toBe(false);
  });
});
