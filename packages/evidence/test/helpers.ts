import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuditEvent, PolicySnapshot } from '@boundary-manager/core';
import {
  createSignatureFile,
  GENESIS_PREV_HASH,
  hashAuditEvent,
  REQUIRED_KNOWN_GAP_IDS,
  sha256Tagged,
  type EvidenceDeclaration,
  type EvidenceSigningKey,
} from '../src/index.js';

export function tempDir(prefix = 'bm-evidence-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export interface ChainOptions {
  readonly startSeq?: number;
  readonly prevHash?: string;
  readonly startMs?: number;
  readonly sessionId?: string;
  readonly withHuman?: boolean;
}

/** 生成一条规范哈希链（可直接用作证据包输入，也可作为分叉测试的起点）。 */
export function makeChainedEvents(count: number, options: ChainOptions = {}): AuditEvent[] {
  const startSeq = options.startSeq ?? 1;
  const startMs = options.startMs ?? Date.UTC(2026, 11, 14, 0, 0, 0);
  const sessionId = options.sessionId ?? 'session-1';
  let prevHash = options.prevHash ?? GENESIS_PREV_HASH;
  const events: AuditEvent[] = [];
  for (let index = 0; index < count; index += 1) {
    const seq = startSeq + index;
    const decisionKind =
      index % 4 === 0 ? 'deny' : index % 4 === 1 ? 'ask' : index % 4 === 2 ? 'pass' : 'interrupt';
    const base: Omit<AuditEvent, 'hash'> = {
      id: `evt-${seq}`,
      ts: new Date(startMs + index * 1000).toISOString(),
      seq,
      prevHash,
      kind: index % 5 === 0 ? 'alert' : 'decision',
      action: {
        kind: 'fs.read',
        targets: [{ type: 'path', value: `D:/work/project/file-${seq}.txt` }],
        confidence: 'exact',
        raw: { tool: 'read', argsDigest: `sha256:${String(seq).padStart(64, '0')}` },
        origin: { sessionId, agentId: 'agent-1', turn: index + 1, cwd: 'D:/work/project' },
      },
      decision: {
        kind: decisionKind,
        ruleId: `rule-${seq}`,
        reason: `decision ${seq}`,
        latencyUs: 10 + index,
      },
    };
    const withHuman: Omit<AuditEvent, 'hash'> & {
      human?: { challengeId: string; approvedBy: 'totp' };
    } = base;
    if (decisionKind === 'ask' && options.withHuman !== false) {
      withHuman.human = { challengeId: `challenge-${seq}`, approvedBy: 'totp' };
    }
    const hash = hashAuditEvent(withHuman);
    events.push({ ...withHuman, hash });
    prevHash = hash;
  }
  return events;
}

export function makeSnapshot(version = 1): PolicySnapshot {
  return {
    version,
    issuedAt: '2026-12-14T00:00:00.000Z',
    expiresAt: '2026-12-15T00:00:00.000Z',
    signature: `hmac-sha256:${'a'.repeat(64)}`,
    body: { defaults: { unknownTool: 'allow', degraded: 'deny' }, rules: [] },
  };
}

export function makeDeclaration(overrides: Partial<EvidenceDeclaration> = {}): EvidenceDeclaration {
  return {
    formatVersion: 1,
    protectionMode: 'soft',
    platform: 'win32',
    adapterVersion: 'test-adapter',
    rulesVersion: 1,
    execAllowlist: [],
    knownGaps: [...REQUIRED_KNOWN_GAP_IDS],
    ...overrides,
  };
}

/** 改动包内文件后重写 manifest 哈希并用同一把密钥重新签名，用于隔离验证声明规则。 */
export function resealBundle(dir: string, key: EvidenceSigningKey): void {
  const manifestPath = join(dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    files: { path: string; sha256: string }[];
  };
  for (const entry of manifest.files) {
    entry.sha256 = sha256Tagged(readFileSync(join(dir, entry.path)));
  }
  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  writeFileSync(manifestPath, manifestJson, 'utf8');
  const signature = createSignatureFile(Buffer.from(manifestJson, 'utf8'), key);
  writeFileSync(join(dir, 'SIGNATURE'), `${JSON.stringify(signature, null, 2)}\n`, 'utf8');
}
