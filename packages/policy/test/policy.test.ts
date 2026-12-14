import { describe, expect, it } from 'vitest';
import type { NormalizedAction, PolicySnapshot } from '@boundary-manager/core';
import { evaluate } from '../src/index.js';

const snapshot: PolicySnapshot = {
  version: 0,
  issuedAt: '',
  expiresAt: '',
  signature: '',
  body: {},
};

const action: NormalizedAction = {
  kind: 'fs.read',
  targets: [{ type: 'path', value: 'x' }],
  confidence: 'exact',
  raw: { tool: 'read', argsDigest: 'sha256:x' },
  origin: { sessionId: 's1' },
};

describe('policy kernel contract', () => {
  it('is not implemented in M0', () => {
    expect(() => evaluate(snapshot, action)).toThrow(/BM_NOT_IMPLEMENTED/);
  });
});
