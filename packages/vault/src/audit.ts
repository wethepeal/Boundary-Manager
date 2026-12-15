import type { AuditEvent } from '@boundary-manager/core';

export type VaultAuditDraft = Omit<AuditEvent, 'seq' | 'prevHash' | 'hash'>;

export interface VaultAuditSink {
  appendEvent(draft: VaultAuditDraft): {
    readonly id: string;
    readonly seq: number;
    readonly hash: string;
  };
}

export function createNoopAuditSink(): VaultAuditSink {
  return {
    appendEvent: () => ({ id: 'noop', seq: 0, hash: 'noop' }),
  };
}
