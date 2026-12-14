import { describe, expect, it } from 'vitest';
import {
  PASS,
  type DecisionKind,
  type NormalizedAction,
  type PolicySnapshot,
} from '@boundary-manager/core';
import {
  canonicalJson,
  compilePolicy,
  createPolicyEvaluator,
  DECISION_STRICTNESS,
  evaluate,
  failClosedEvaluation,
  isSnapshotExpired,
  PolicyConfigError,
  signSnapshot,
  verifySnapshot,
  verifySnapshotOrThrow,
  type CompiledPolicy,
  type PolicyRuleModule,
} from '../src/index.js';

const NOW = Date.parse('2026-12-14T00:00:00.000Z');
const KEY = 'test-device-key-0123456789abcdef';

function makeAction(overrides: Partial<NormalizedAction> = {}): NormalizedAction {
  return {
    kind: 'fs.read',
    targets: [{ type: 'path', value: 'D:/work/project-a/readme.md' }],
    confidence: 'exact',
    raw: { tool: 'read', argsDigest: 'sha256:aaa' },
    origin: { sessionId: 's1', cwd: 'D:/work/project-a' },
    ...overrides,
  };
}

function makeSnapshot(
  body: unknown = compilePolicy({ rules: [] }),
  expiresAt = '2099-01-01T00:00:00.000Z',
  version = 1,
): PolicySnapshot {
  return {
    version,
    issuedAt: '2026-01-01T00:00:00.000Z',
    expiresAt,
    signature: 'test-signature',
    body,
  };
}

function staticModule(
  kind: string,
  kindOfDecision: DecisionKind,
  ruleId = `${kind}-rule`,
): PolicyRuleModule {
  return {
    kind,
    evaluate: () => ({ ruleId, decision: { kind: kindOfDecision } }),
  };
}

describe('canonicalJson', () => {
  it('sorts nested object keys deterministically', () => {
    expect(canonicalJson({ b: 1, a: { z: true, y: null } })).toBe(
      '{"a":{"y":null,"z":true},"b":1}',
    );
  });

  it('preserves array order and encodes strings/numbers', () => {
    expect(canonicalJson({ list: [3, 1, 'x', true, null] })).toBe('{"list":[3,1,"x",true,null]}');
  });

  it('omits undefined object properties', () => {
    expect(canonicalJson({ a: 1, b: undefined, c: 'x' })).toBe('{"a":1,"c":"x"}');
  });

  it('serializes undefined array items as null', () => {
    expect(canonicalJson([1, undefined, 2])).toBe('[1,null,2]');
  });

  it('rejects NaN and Infinity', () => {
    expect(() => canonicalJson({ n: Number.NaN })).toThrow(/non-finite/);
    expect(() => canonicalJson({ n: Number.POSITIVE_INFINITY })).toThrow(/non-finite/);
  });

  it('rejects cyclic structures', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => canonicalJson(cyclic)).toThrow(/cyclic/);
  });

  it('rejects non-plain objects such as Date', () => {
    expect(() => canonicalJson({ at: new Date() })).toThrow(/plain objects/);
  });

  it('rejects top-level undefined', () => {
    expect(() => canonicalJson(undefined)).toThrow(/not JSON-serializable/);
  });
});

describe('compilePolicy', () => {
  it('fills defaults and preserves rule order and params', () => {
    const compiled = compilePolicy({
      rules: [
        { id: 'r1', kind: 'guard', params: { path: 'D:/a', level: 0 } },
        { id: 'r2', kind: 'guard', params: { path: 'D:/b', level: 4 } },
      ],
    });
    expect(compiled.defaults).toEqual({ unknownTool: 'allow', degraded: 'deny' });
    expect(compiled.rules.map((r) => r.id)).toEqual(['r1', 'r2']);
    expect(compiled.rules[0]?.params).toEqual({ path: 'D:/a', level: 0 });
    expect(Object.isFrozen(compiled)).toBe(true);
    expect(Object.isFrozen(compiled.rules)).toBe(true);
  });

  it('merges partial defaults with built-in defaults', () => {
    const compiled = compilePolicy({ defaults: { unknownTool: 'deny' }, rules: [] });
    expect(compiled.defaults).toEqual({ unknownTool: 'deny', degraded: 'deny' });
  });

  it('rejects non-array rules', () => {
    expect(() => compilePolicy({ rules: {} } as never)).toThrow(PolicyConfigError);
  });

  it('rejects duplicate rule ids', () => {
    expect(() =>
      compilePolicy({
        rules: [
          { id: 'dup', kind: 'a' },
          { id: 'dup', kind: 'b' },
        ],
      }),
    ).toThrow(/重复/);
  });

  it('rejects empty rule id or kind', () => {
    expect(() => compilePolicy({ rules: [{ id: '', kind: 'a' }] })).toThrow(PolicyConfigError);
    expect(() => compilePolicy({ rules: [{ id: 'r', kind: '' }] })).toThrow(PolicyConfigError);
  });

  it('rejects invalid unknownTool', () => {
    expect(() => compilePolicy({ defaults: { unknownTool: 'maybe' as never }, rules: [] })).toThrow(
      PolicyConfigError,
    );
  });

  it('rejects invalid degraded mode', () => {
    expect(() => compilePolicy({ defaults: { degraded: 'allow' as never }, rules: [] })).toThrow(
      PolicyConfigError,
    );
  });

  it('rejects non-serializable rule params', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compilePolicy({ rules: [{ id: 'r', kind: 'a', params: cyclic }] })).toThrow(
      /params/,
    );
  });

  it('rejects null configuration', () => {
    expect(() => compilePolicy(null as never)).toThrow(PolicyConfigError);
  });
});

describe('snapshot signing and verification', () => {
  const body = compilePolicy({ rules: [{ id: 'r1', kind: 'guard', params: { level: 4 } }] });
  const window = {
    version: 3,
    issuedAt: '2026-12-14T00:00:00.000Z',
    expiresAt: '2026-12-15T00:00:00.000Z',
  };

  it('signs and verifies a valid snapshot', () => {
    const snapshot = signSnapshot(body, KEY, window);
    expect(snapshot.signature).toMatch(/^hmac-sha256:[0-9a-f]{64}$/);
    expect(verifySnapshot(snapshot, KEY)).toEqual({ valid: true });
    expect(verifySnapshotOrThrow(snapshot, KEY)).toBe(snapshot);
  });

  it('produces a stable signature regardless of object key order', () => {
    const a = signSnapshot({ b: 1, a: 2 }, KEY, window);
    const b = signSnapshot({ a: 2, b: 1 }, KEY, window);
    expect(a.signature).toBe(b.signature);
  });

  it('changes signature when the key changes', () => {
    const a = signSnapshot(body, KEY, window);
    const b = signSnapshot(body, 'another-device-key', window);
    expect(a.signature).not.toBe(b.signature);
  });

  it('detects tampered version', () => {
    const snapshot = signSnapshot(body, KEY, window);
    expect(verifySnapshot({ ...snapshot, version: 4 }, KEY)).toEqual({
      valid: false,
      reason: 'BM_SNAPSHOT_SIGNATURE_MISMATCH',
    });
  });

  it('detects tampered issuedAt', () => {
    const snapshot = signSnapshot(body, KEY, window);
    expect(verifySnapshot({ ...snapshot, issuedAt: '2026-12-14T00:00:01.000Z' }, KEY).valid).toBe(
      false,
    );
  });

  it('detects tampered expiresAt', () => {
    const snapshot = signSnapshot(body, KEY, window);
    expect(verifySnapshot({ ...snapshot, expiresAt: '2030-01-01T00:00:00.000Z' }, KEY).valid).toBe(
      false,
    );
  });

  it('detects tampered body', () => {
    const snapshot = signSnapshot(body, KEY, window);
    expect(
      verifySnapshot(
        {
          ...snapshot,
          body: compilePolicy({ rules: [{ id: 'r1', kind: 'guard', params: { level: 7 } }] }),
        },
        KEY,
      ).reason,
    ).toBe('BM_SNAPSHOT_SIGNATURE_MISMATCH');
  });

  it('detects tampered signature', () => {
    const snapshot = signSnapshot(body, KEY, window);
    const last = snapshot.signature.at(-1) === '0' ? '1' : '0';
    const forged = `${snapshot.signature.slice(0, -1)}${last}`;
    expect(verifySnapshot({ ...snapshot, signature: forged }, KEY).reason).toBe(
      'BM_SNAPSHOT_SIGNATURE_MISMATCH',
    );
  });

  it('rejects verification with the wrong key', () => {
    const snapshot = signSnapshot(body, KEY, window);
    expect(verifySnapshot(snapshot, 'other-key')).toEqual({
      valid: false,
      reason: 'BM_SNAPSHOT_SIGNATURE_MISMATCH',
    });
  });

  it('rejects malformed snapshot documents', () => {
    expect(verifySnapshot(null, KEY).reason).toBe('BM_SNAPSHOT_MALFORMED');
    expect(verifySnapshot({}, KEY).reason).toBe('BM_SNAPSHOT_MALFORMED');
    const snapshot = signSnapshot(body, KEY, window);
    expect(verifySnapshot({ ...snapshot, signature: '' }, KEY).reason).toBe(
      'BM_SNAPSHOT_MALFORMED',
    );
    expect(verifySnapshot({ ...snapshot, version: 1.5 }, KEY).reason).toBe('BM_SNAPSHOT_MALFORMED');
  });

  it('rejects empty device keys', () => {
    expect(() => signSnapshot(body, '', window)).toThrow(/设备密钥/);
    const snapshot = signSnapshot(body, KEY, window);
    expect(verifySnapshot(snapshot, '').reason).toBe('BM_INVALID_DEVICE_KEY');
  });

  it('rejects invalid signing windows and versions', () => {
    expect(() => signSnapshot(body, KEY, { ...window, version: -1 })).toThrow(/version/);
    expect(() => signSnapshot(body, KEY, { ...window, version: 1.2 })).toThrow(/version/);
    expect(() => signSnapshot(body, KEY, { ...window, issuedAt: 'not-a-date' })).toThrow(/时间/);
    expect(() =>
      signSnapshot(body, KEY, { ...window, expiresAt: '2026-12-13T00:00:00.000Z' }),
    ).toThrow(/不能早于/);
  });

  it('throws from verifySnapshotOrThrow on failure', () => {
    expect(() => verifySnapshotOrThrow({ version: 1 }, KEY)).toThrow(PolicyConfigError);
  });

  it('accepts Uint8Array device keys', () => {
    const bytes = Buffer.from(KEY, 'utf8');
    const snapshot = signSnapshot(body, bytes, window);
    expect(verifySnapshot(snapshot, bytes).valid).toBe(true);
    expect(verifySnapshot(snapshot, KEY).valid).toBe(true);
  });
});

describe('snapshot expiry', () => {
  const snapshot = makeSnapshot(compilePolicy({ rules: [] }), '2026-12-15T00:00:00.000Z');

  it('is not expired before expiresAt', () => {
    expect(isSnapshotExpired(snapshot, '2026-12-14T23:59:59.000Z')).toBe(false);
  });

  it('is expired at exactly expiresAt', () => {
    expect(isSnapshotExpired(snapshot, '2026-12-15T00:00:00.000Z')).toBe(true);
  });

  it('is expired after expiresAt', () => {
    expect(isSnapshotExpired(snapshot, Date.parse('2026-12-16T00:00:00.000Z'))).toBe(true);
  });

  it('treats unparseable expiry as expired', () => {
    expect(isSnapshotExpired({ expiresAt: 'garbage' }, NOW)).toBe(true);
  });
});

describe('evaluate defaults and fail-closed semantics', () => {
  it('returns pass when nothing matches and unknownTool=allow', () => {
    const result = evaluate(makeSnapshot(compilePolicy({ rules: [] })), makeAction(), {
      modules: [],
      now: NOW,
    });
    expect(result.decision).toEqual(PASS);
    expect(result.snapshotVersion).toBe(1);
    expect(result.expired).toBe(false);
    expect(result.degraded).toBe(false);
    expect(typeof result.latencyUs).toBe('number');
    expect(result.latencyUs).toBeGreaterThanOrEqual(0);
  });

  it('returns deny when defaults.unknownTool=deny', () => {
    const result = evaluate(
      makeSnapshot(compilePolicy({ defaults: { unknownTool: 'deny' }, rules: [] })),
      makeAction(),
      { modules: [], now: NOW },
    );
    expect(result.decision.kind).toBe('deny');
    expect(result.decision.code).toBe('BM_DEFAULT_DENY');
  });

  it('returns pass with audit marker when defaults.unknownTool=audit', () => {
    const result = evaluate(
      makeSnapshot(compilePolicy({ defaults: { unknownTool: 'audit' }, rules: [] })),
      makeAction(),
      { modules: [], now: NOW },
    );
    expect(result.decision.kind).toBe('pass');
    expect(result.decision.code).toBe('BM_DEFAULT_AUDIT');
  });

  it('uses unknownTool default for unknown action kinds', () => {
    const result = evaluate(
      makeSnapshot(compilePolicy({ defaults: { unknownTool: 'deny' }, rules: [] })),
      makeAction({ kind: 'unknown' }),
      { modules: [], now: NOW },
    );
    expect(result.decision.kind).toBe('deny');
  });

  it('fails closed when snapshot body is malformed', () => {
    const result = evaluate(makeSnapshot({ nonsense: true }), makeAction(), {
      modules: [],
      now: NOW,
    });
    expect(result.decision.kind).toBe('deny');
    expect(result.decision.code).toBe('BM_SNAPSHOT_INVALID');
  });

  it('fails closed when snapshot body defaults are invalid', () => {
    const result = evaluate(
      makeSnapshot({ defaults: { unknownTool: 'nope', degraded: 'deny' }, rules: [] }),
      makeAction(),
      { modules: [], now: NOW },
    );
    expect(result.decision.code).toBe('BM_SNAPSHOT_INVALID');
  });

  it('fails closed when snapshot version is missing or invalid', () => {
    const snapshot = { ...makeSnapshot(), version: 'x' } as unknown as PolicySnapshot;
    const result = evaluate(snapshot, makeAction(), { modules: [], now: NOW });
    expect(result.decision.kind).toBe('deny');
    expect(result.decision.code).toBe('BM_SNAPSHOT_INVALID');
    expect(result.snapshotVersion).toBe(-1);
  });

  it('fails closed when snapshot contains rules of an unregistered kind', () => {
    const snapshot = makeSnapshot(
      compilePolicy({ rules: [{ id: 'r1', kind: 'unregistered-kind-xyz' }] }),
    );
    const result = evaluate(snapshot, makeAction(), { modules: [], now: NOW });
    expect(result.decision.kind).toBe('deny');
    expect(result.decision.code).toBe('BM_RULE_MODULE_MISSING');
  });

  it('marks expired snapshots but still evaluates the old policy', () => {
    const snapshot = makeSnapshot(compilePolicy({ rules: [] }), '2026-12-13T00:00:00.000Z');
    const result = evaluate(snapshot, makeAction(), { modules: [], now: NOW });
    expect(result.expired).toBe(true);
    expect(result.decision.kind).toBe('pass');
  });

  it('denies everything in degraded mode when defaults.degraded=deny', () => {
    const modules = [staticModule('guard', 'pass')];
    const snapshot = makeSnapshot(
      compilePolicy({ defaults: { degraded: 'deny' }, rules: [{ id: 'r1', kind: 'guard' }] }),
    );
    const result = evaluate(snapshot, makeAction(), {
      modules,
      degraded: true,
      now: NOW,
    });
    expect(result.decision.kind).toBe('deny');
    expect(result.decision.code).toBe('BM_DEGRADED');
    expect(result.degraded).toBe(true);
  });

  it('evaluates normally in degraded mode when defaults.degraded=audit', () => {
    const modules = [staticModule('guard', 'pass')];
    const snapshot = makeSnapshot(
      compilePolicy({ defaults: { degraded: 'audit' }, rules: [{ id: 'r1', kind: 'guard' }] }),
    );
    const result = evaluate(snapshot, makeAction(), {
      modules,
      degraded: true,
      now: NOW,
    });
    expect(result.decision.kind).toBe('pass');
    expect(result.decision.ruleId).toBe('guard-rule');
    expect(result.degraded).toBe(true);
  });

  it('preserves a rule denial in degraded audit mode', () => {
    const modules = [staticModule('guard', 'deny')];
    const snapshot = makeSnapshot(
      compilePolicy({ defaults: { degraded: 'audit' }, rules: [{ id: 'r1', kind: 'guard' }] }),
    );
    const result = evaluate(snapshot, makeAction(), {
      modules,
      degraded: true,
      now: NOW,
    });
    expect(result.decision.kind).toBe('deny');
    expect(result.degraded).toBe(true);
  });
});

describe('evaluate rule modules', () => {
  const snapshotWithRules = makeSnapshot(
    compilePolicy({
      rules: [
        { id: 'r1', kind: 'alpha', params: { order: 1 } },
        { id: 'r2', kind: 'beta' },
        { id: 'r3', kind: 'alpha', params: { order: 2 } },
      ],
    }),
  );
  const snapshotAlpha = makeSnapshot(
    compilePolicy({
      rules: [
        { id: 'r1', kind: 'alpha', params: { order: 1 } },
        { id: 'r3', kind: 'alpha', params: { order: 2 } },
      ],
    }),
  );
  const snapshotBeta = makeSnapshot(compilePolicy({ rules: [{ id: 'r2', kind: 'beta' }] }));

  const decisionKinds: DecisionKind[] = ['pass', 'mask', 'quarantine', 'ask', 'deny', 'interrupt'];

  it.each(decisionKinds)('propagates %s decisions with ruleId', (kind) => {
    const modules = [staticModule('alpha', kind, 'rule-xyz')];
    const result = evaluate(snapshotAlpha, makeAction(), { modules, now: NOW });
    expect(result.decision.kind).toBe(kind);
    expect(result.decision.ruleId).toBe('rule-xyz');
  });

  it('preserves a decision ruleId over the hit ruleId', () => {
    const modules: PolicyRuleModule[] = [
      {
        kind: 'alpha',
        evaluate: () => ({
          ruleId: 'outer',
          decision: { kind: 'deny', ruleId: 'inner', reason: 'blocked', code: 'BM_X' },
        }),
      },
    ];
    const result = evaluate(snapshotAlpha, makeAction(), { modules, now: NOW });
    expect(result.decision).toEqual({
      kind: 'deny',
      ruleId: 'inner',
      reason: 'blocked',
      code: 'BM_X',
    });
  });

  it('passes only the module kind rules, in snapshot order, via context', () => {
    const seen: Array<{ ids: string[]; defaults: unknown; version: number }> = [];
    const modules: PolicyRuleModule[] = [
      {
        kind: 'alpha',
        evaluate: () => undefined,
        evaluateWithContext: (_action, context) => {
          seen.push({
            ids: context.rules.map((rule) => rule.id),
            defaults: context.defaults,
            version: context.snapshotVersion,
          });
          return { ruleId: 'alpha-hit', decision: { kind: 'pass' } };
        },
      },
    ];
    const result = evaluate(snapshotAlpha, makeAction(), { modules, now: NOW });
    expect(result.decision.ruleId).toBe('alpha-hit');
    expect(seen).toEqual([
      {
        ids: ['r1', 'r3'],
        defaults: { unknownTool: 'allow', degraded: 'deny' },
        version: 1,
      },
    ]);
  });

  it('calls evaluateWithContext preferentially over evaluate', () => {
    let plainCalled = false;
    const modules: PolicyRuleModule[] = [
      {
        kind: 'alpha',
        evaluate: () => {
          plainCalled = true;
          return { ruleId: 'plain', decision: { kind: 'deny' } };
        },
        evaluateWithContext: () => ({ ruleId: 'ctx', decision: { kind: 'pass' } }),
      },
    ];
    const result = evaluate(snapshotAlpha, makeAction(), { modules, now: NOW });
    expect(plainCalled).toBe(false);
    expect(result.decision.ruleId).toBe('ctx');
    expect(result.decision.kind).toBe('pass');
  });

  it('calls plain core RuleModule implementations without context', () => {
    const modules: PolicyRuleModule[] = [staticModule('beta', 'ask', 'beta-rule')];
    const result = evaluate(snapshotBeta, makeAction(), { modules, now: NOW });
    expect(result.decision.kind).toBe('ask');
    expect(result.decision.ruleId).toBe('beta-rule');
  });

  it('calls modules with no matching rules with an empty context', () => {
    const seen: number[] = [];
    const modules: PolicyRuleModule[] = [
      {
        kind: 'gamma',
        evaluate: () => undefined,
        evaluateWithContext: (_action, context) => {
          seen.push(context.rules.length);
          return undefined;
        },
      },
    ];
    const result = evaluate(snapshotWithRules, makeAction(), { modules: [...modules], now: NOW });
    // alpha 规则已存在但缺模块 → fail-closed，不应静默跳过
    expect(result.decision.code).toBe('BM_RULE_MODULE_MISSING');
    // 上面的早退不会调用 gamma；用无规则快照再验证空上下文调用
    seen.length = 0;
    evaluate(makeSnapshot(compilePolicy({ rules: [] })), makeAction(), {
      modules,
      now: NOW,
    });
    expect(seen).toEqual([0]);
  });

  it('converts thrown module errors into fail-closed denial', () => {
    const modules: PolicyRuleModule[] = [
      {
        kind: 'alpha',
        evaluate: () => {
          throw new Error('boom');
        },
      },
    ];
    const result = evaluate(snapshotAlpha, makeAction(), { modules, now: NOW });
    expect(result.decision.kind).toBe('deny');
    expect(result.decision.code).toBe('BM_RULE_ERROR');
    expect(result.decision.ruleId).toBe('alpha');
  });

  it('rejects malformed rule hits', () => {
    const modules: PolicyRuleModule[] = [
      {
        kind: 'alpha',
        evaluate: () => ({ ruleId: 'x', decision: { kind: 'bogus' } }) as never,
      },
    ];
    const result = evaluate(snapshotAlpha, makeAction(), { modules, now: NOW });
    expect(result.decision.kind).toBe('deny');
    expect(result.decision.code).toBe('BM_RULE_INVALID_HIT');
    expect(result.decision.ruleId).toBe('x');
  });

  it('ignores undefined hits and lets other modules decide', () => {
    const modules: PolicyRuleModule[] = [
      { kind: 'alpha', evaluate: () => undefined },
      { kind: 'beta', evaluate: () => ({ ruleId: 'b', decision: { kind: 'deny' } }) },
    ];
    const result = evaluate(snapshotWithRules, makeAction(), { modules, now: NOW });
    expect(result.decision.kind).toBe('deny');
    expect(result.decision.ruleId).toBe('b');
  });

  it('keeps the first hit when strictness ties', () => {
    const modules: PolicyRuleModule[] = [
      staticModule('alpha', 'deny', 'first'),
      staticModule('beta', 'deny', 'second'),
    ];
    const result = evaluate(snapshotWithRules, makeAction(), { modules, now: NOW });
    expect(result.decision.ruleId).toBe('first');
  });

  it('fails closed when the registry contains an invalid module', () => {
    const modules = [{ kind: 'alpha' } as unknown as PolicyRuleModule];
    const result = evaluate(snapshotAlpha, makeAction(), { modules, now: NOW });
    expect(result.decision.kind).toBe('deny');
    expect(result.decision.code).toBe('BM_RULE_ERROR');
  });

  const pairs: Array<[DecisionKind, DecisionKind, DecisionKind]> = [
    ['pass', 'deny', 'deny'],
    ['deny', 'pass', 'deny'],
    ['ask', 'deny', 'deny'],
    ['deny', 'ask', 'deny'],
    ['deny', 'interrupt', 'interrupt'],
    ['interrupt', 'deny', 'interrupt'],
    ['mask', 'quarantine', 'quarantine'],
    ['quarantine', 'mask', 'quarantine'],
    ['pass', 'ask', 'ask'],
    ['ask', 'interrupt', 'interrupt'],
    ['mask', 'deny', 'deny'],
    ['pass', 'mask', 'mask'],
    ['pass', 'quarantine', 'quarantine'],
    ['interrupt', 'pass', 'interrupt'],
    ['deny', 'interrupt', 'interrupt'],
  ];

  it.each(pairs)('resolves conflict %s vs %s to %s', (first, second, expected) => {
    const modules: PolicyRuleModule[] = [
      staticModule('alpha', first, 'first'),
      staticModule('beta', second, 'second'),
    ];
    const result = evaluate(snapshotWithRules, makeAction(), { modules, now: NOW });
    expect(result.decision.kind).toBe(expected);
  });

  it('exposes a monotonic decision strictness table', () => {
    expect(DECISION_STRICTNESS.pass).toBeLessThan(DECISION_STRICTNESS.mask);
    expect(DECISION_STRICTNESS.mask).toBeLessThan(DECISION_STRICTNESS.quarantine);
    expect(DECISION_STRICTNESS.quarantine).toBeLessThan(DECISION_STRICTNESS.ask);
    expect(DECISION_STRICTNESS.ask).toBeLessThan(DECISION_STRICTNESS.deny);
    expect(DECISION_STRICTNESS.deny).toBeLessThan(DECISION_STRICTNESS.interrupt);
  });
});

describe('failClosedEvaluation', () => {
  it('produces a frozen-mode denial for signature failures', () => {
    const result = failClosedEvaluation(7);
    expect(result.decision.kind).toBe('deny');
    expect(result.decision.code).toBe('BM_SNAPSHOT_SIGNATURE_INVALID');
    expect(result.snapshotVersion).toBe(7);
    expect(result.latencyUs).toBe(0);
    expect(result.expired).toBe(false);
    expect(result.degraded).toBe(false);
  });

  it('accepts a custom fail-closed code', () => {
    expect(failClosedEvaluation(0, 'BM_CUSTOM').decision.code).toBe('BM_CUSTOM');
  });
});

describe('compiled policy body validation', () => {
  it('accepts a compiled body produced by compilePolicy', () => {
    const body: CompiledPolicy = compilePolicy({
      rules: [{ id: 'x', kind: 'alpha', params: { a: 1 } }],
    });
    const result = evaluate(makeSnapshot(body), makeAction(), {
      modules: [staticModule('alpha', 'pass')],
      now: NOW,
    });
    expect(result.decision.kind).toBe('pass');
  });

  it('rejects rules with missing kinds', () => {
    const result = evaluate(
      makeSnapshot({ defaults: { unknownTool: 'allow', degraded: 'deny' }, rules: [{ id: 'x' }] }),
      makeAction(),
      { modules: [], now: NOW },
    );
    expect(result.decision.code).toBe('BM_SNAPSHOT_INVALID');
  });
});

describe('policy evaluator loading (signature verified before use)', () => {
  const body = compilePolicy({ defaults: { unknownTool: 'deny' }, rules: [] });

  it('evaluates with a verified snapshot', () => {
    const snapshot = signSnapshot(body, KEY, {
      version: 4,
      issuedAt: '2026-12-14T00:00:00.000Z',
      expiresAt: '2026-12-15T00:00:00.000Z',
    });
    const evaluator = createPolicyEvaluator(snapshot, KEY, {
      modules: [],
      now: '2026-12-14T12:00:00.000Z',
    });
    expect(evaluator.verified).toBe(true);
    const result = evaluator.evaluate(makeAction());
    expect(result.decision.code).toBe('BM_DEFAULT_DENY');
    expect(result.snapshotVersion).toBe(4);
    expect(result.expired).toBe(false);
  });

  it('fails closed for every action when the signature is invalid', () => {
    const snapshot = signSnapshot(body, KEY, {
      version: 4,
      issuedAt: '2026-12-14T00:00:00.000Z',
      expiresAt: '2026-12-15T00:00:00.000Z',
    });
    const tampered = {
      ...snapshot,
      body: {
        ...(snapshot.body as object),
        defaults: { unknownTool: 'allow', degraded: 'deny' },
      },
    };
    const evaluator = createPolicyEvaluator(tampered, KEY);
    expect(evaluator.verified).toBe(false);
    expect(evaluator.reason).toBe('BM_SNAPSHOT_SIGNATURE_MISMATCH');
    for (const action of [
      makeAction(),
      makeAction({ kind: 'fs.delete' }),
      makeAction({ kind: 'unknown' }),
    ]) {
      const result = evaluator.evaluate(action);
      expect(result.decision.kind).toBe('deny');
      expect(result.decision.code).toBe('BM_SNAPSHOT_SIGNATURE_INVALID');
    }
  });

  it('keeps evaluating an expired verified snapshot with expired=true', () => {
    const snapshot = signSnapshot(body, KEY, {
      version: 5,
      issuedAt: '2026-12-14T00:00:00.000Z',
      expiresAt: '2026-12-15T00:00:00.000Z',
    });
    const evaluator = createPolicyEvaluator(snapshot, KEY, { modules: [] });
    const result = evaluator.evaluate(makeAction(), { now: '2026-12-16T00:00:00.000Z' });
    expect(result.expired).toBe(true);
    expect(result.decision.code).toBe('BM_DEFAULT_DENY');
  });

  it('propagates degraded mode through the evaluator', () => {
    const degradedBody = compilePolicy({
      defaults: { degraded: 'deny' },
      rules: [{ id: 'r1', kind: 'guard' }],
    });
    const snapshot = signSnapshot(degradedBody, KEY, {
      version: 6,
      issuedAt: '2026-12-14T00:00:00.000Z',
      expiresAt: '2026-12-15T00:00:00.000Z',
    });
    const evaluator = createPolicyEvaluator(snapshot, KEY, {
      modules: [staticModule('guard', 'pass')],
      degraded: true,
      now: NOW,
    });
    const result = evaluator.evaluate(makeAction());
    expect(result.decision.code).toBe('BM_DEGRADED');
    expect(result.degraded).toBe(true);
  });
});
