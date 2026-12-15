import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemoryKekProvider, type KekProvider } from '@boundary-manager/crypto';
import type { VaultAuditDraft, VaultAuditSink } from '../src/audit.js';
import type { CommandRunner } from '../src/command-runner.js';
import { VaultService, type VaultServiceConfigInput } from '../src/service.js';

export const ROOTS: string[] = [];

export function tempDir(prefix = 'bm-vault-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  ROOTS.push(dir);
  return dir;
}

export function cleanupRoots(): void {
  for (const root of ROOTS.splice(0)) rmSync(root, { recursive: true, force: true });
}

export function keyFromSeed(seed: string): Buffer {
  return createHash('sha256').update(seed, 'utf8').digest();
}

export interface FakeAudit extends VaultAuditSink {
  readonly events: VaultAuditDraft[];
}

export function createFakeAudit(): FakeAudit {
  const events: VaultAuditDraft[] = [];
  return {
    events,
    appendEvent(draft) {
      events.push(draft);
      return { id: draft.id, seq: events.length, hash: `hash-${events.length}` };
    },
  };
}

export interface TestClock {
  readonly now: () => Date;
  advance(ms: number): void;
  set(ms: number): void;
  currentMs(): number;
}

export function createClock(startIso = '2026-12-15T10:00:00.000Z'): TestClock {
  let current = Date.parse(startIso);
  return {
    now: () => new Date(current),
    advance(ms: number) {
      current += ms;
    },
    set(ms: number) {
      current = ms;
    },
    currentMs: () => current,
  };
}

export interface TestServiceHandle {
  readonly service: VaultService;
  readonly audit: FakeAudit;
  readonly clock: TestClock;
  readonly dataDir: string;
  readonly kek: Buffer;
}

export function createTestService(
  options: {
    readonly dataDir?: string;
    readonly seed?: string;
    readonly kek?: Buffer;
    readonly config?: VaultServiceConfigInput;
    readonly commandRunner?: CommandRunner;
    readonly clock?: TestClock;
    readonly ownerUserSid?: string;
    readonly audit?: FakeAudit;
  } = {},
): TestServiceHandle {
  const dataDir = options.dataDir ?? tempDir();
  const kek = options.kek ?? keyFromSeed(options.seed ?? 'vault-test-ke');
  const audit = options.audit ?? createFakeAudit();
  const clock = options.clock ?? createClock();
  const provider: KekProvider = createMemoryKekProvider(kek);
  const service = new VaultService({
    dataDir,
    kekProvider: provider,
    ownerUserSid: options.ownerUserSid ?? 'S-1-5-21-vault-test',
    audit,
    now: clock.now,
    ...(options.config === undefined ? {} : { config: options.config }),
    ...(options.commandRunner === undefined ? {} : { commandRunner: options.commandRunner }),
  });
  return { service, audit, clock, dataDir, kek };
}

export function randomKek(): Buffer {
  return randomBytes(32);
}
