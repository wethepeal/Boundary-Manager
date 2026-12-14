import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuditEventDraft } from '../src/index.js';

export function tempDir(prefix = 'bm-daemon-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function makeDraft(seq: number, overrides: Partial<AuditEventDraft> = {}): AuditEventDraft {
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

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
