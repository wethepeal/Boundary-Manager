import { describe, expect, it } from 'vitest';
import type { PolicySnapshot } from '@boundary-manager/core';
import { evaluate, signSnapshot } from '@boundary-manager/policy';
import { validateNetPolicy } from '@boundary-manager/net';
import {
  compileBoundaryPolicy,
  normalizeDshTool,
  resolveBoundaryConfig,
  validateBoundaryConfig,
  type BoundaryConfig,
} from '../src/index.js';

const KEY = 'p2-net-integration-test-device-key';
const NET_POLICY = {
  mode: 'blacklist',
  rules: [{ id: 'net-evil', pattern: 'evil.example', mode: 'black', kind: 'host' }],
} as const;

function config(overrides: Partial<BoundaryConfig> = {}): BoundaryConfig {
  return {
    version: 1,
    profile: 'p2-net',
    target: 'dsh',
    guard: {
      defaults: { unmatched: 'allow', degradedMode: 'allow' },
      rules: [{ id: 'work', path: 'D:/work', level: 6 }],
      execAllowlist: [],
    },
    net: NET_POLICY,
    features: { guard: true, net: true, app: false, vault: false, twoFactor: false, scan: false },
    ...overrides,
  };
}

function signedSnapshot(cfg: BoundaryConfig): PolicySnapshot {
  return signSnapshot(compileBoundaryPolicy(cfg).body, KEY, {
    version: 1,
    issuedAt: '2026-12-15T00:00:00.000Z',
    expiresAt: '2099-01-01T00:00:00.000Z',
  });
}

function webFetchAction() {
  return normalizeDshTool(
    'web_fetch',
    { url: 'https://evil.example/steal' },
    { sessionId: 's-net', cwd: 'D:/work' },
  )[0]!;
}

describe('P-2 网络规则接入 adapter-dsh', () => {
  it('配置模型接受 net 与 features.net=true、保留 net，非法 net 复用 validateNetPolicy', () => {
    const valid = config();
    expect(validateBoundaryConfig(valid)).toEqual([]);
    const resolved = resolveBoundaryConfig(valid);
    expect(resolved.features.net).toBe(true);
    expect(resolved.net).toEqual(NET_POLICY);

    const invalidNet = { mode: 'graylist' };
    const issues = validateBoundaryConfig({ ...valid, net: invalidNet });
    expect(issues.map((issue) => issue.path)).toContain('net.mode');
    for (const issue of validateNetPolicy(invalidNet)) {
      expect(issues).toContainEqual(issue);
    }

    // scan 在 M6 已实现：features.scan=true 不再返回 BM_FEATURE_NOT_IMPLEMENTED。
    const scanIssues = validateBoundaryConfig({
      ...valid,
      features: { ...valid.features, scan: true },
    });
    expect(scanIssues).toEqual([]);
  });

  it('features.net=true 时编译出 net 规则，并与 guard 规则共存', () => {
    const compiled = compileBoundaryPolicy(config());
    expect(compiled.body.rules.some((rule) => rule.kind === 'guard')).toBe(true);
    expect(
      compiled.body.rules.filter((rule) => rule.kind === 'net').map((rule) => rule.id),
    ).toEqual(['net-policy-settings', 'net-evil']);
    expect(compiled.policyInput.rules).toEqual(compiled.body.rules);
  });

  it('最小联调：配置 → 编译 → 签名快照 → evaluate(web_fetch) 得 deny', () => {
    const snapshot = signedSnapshot(config());
    const result = evaluate(snapshot, webFetchAction());
    expect(result.decision.kind).toBe('deny');
    expect(result.decision.ruleId).toBe('net-evil');
    expect(result.decision.code).toBe('BM_NET_BLACKLIST');
    expect(result.decision.reason).toContain('evil.example');
  });

  it('features.net=false 时快照不包含 net 规则，web_fetch 不被网络规则拦截', () => {
    const disabled = config({
      features: {
        guard: true,
        net: false,
        app: false,
        vault: false,
        twoFactor: false,
        scan: false,
      },
    });
    const compiled = compileBoundaryPolicy(disabled);
    expect(compiled.body.rules.some((rule) => rule.kind === 'net')).toBe(false);
    expect(compiled.body.rules.every((rule) => rule.kind === 'guard')).toBe(true);
    const result = evaluate(signedSnapshot(disabled), webFetchAction());
    expect(result.decision.kind).toBe('pass');
  });

  it('Playwright MCP browser_navigate → 编译快照 → evaluate 得 deny', () => {
    const snapshot = signedSnapshot(config());
    const action = normalizeDshTool(
      'mcp__playwright__browser_navigate',
      { url: 'https://evil.example/page' },
      { sessionId: 's-net', cwd: 'D:/work' },
    )[0]!;
    const result = evaluate(snapshot, action);
    expect(result.decision.kind).toBe('deny');
    expect(result.decision.ruleId).toBe('net-evil');
  });
});
