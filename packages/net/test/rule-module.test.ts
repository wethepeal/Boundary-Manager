import { describe, expect, it } from 'vitest';
import type { NormalizedAction, PolicySnapshot } from '@boundary-manager/core';
import { compilePolicy, evaluate, signSnapshot } from '@boundary-manager/policy';
import {
  compileNetPolicy,
  evaluateNetRules,
  evaluateNetUrl,
  netRuleModule,
  parseNetCompiledRules,
  type NetPolicyConfig,
} from '../src/index.js';

const KEY = 'test-device-key-0123456789abcdef';

function snapshotFor(config: NetPolicyConfig): PolicySnapshot {
  const body = compilePolicy({ rules: compileNetPolicy(config).rules });
  return signSnapshot(body, KEY, {
    version: 1,
    issuedAt: '2026-12-15T00:00:00.000Z',
    expiresAt: '2030-01-01T00:00:00.000Z',
  });
}

function webFetch(url: string, tool = 'web_fetch'): NormalizedAction {
  return {
    kind: 'net.request',
    targets: [{ type: 'url', value: url }],
    confidence: 'exact',
    raw: { tool, argsDigest: 'sha256:test' },
    origin: { sessionId: 'sess-1' },
  };
}

describe('AC-N-1 黑名单域名阻断', () => {
  const config: NetPolicyConfig = {
    rules: [
      { id: 'black-evil', pattern: 'evil.example', mode: 'black', kind: 'host' },
      { id: 'allow-public', pattern: 'evil.example/public', mode: 'white', kind: 'path' },
    ],
  };

  it('web_fetch 命中黑名单被 deny，理由含域名与规则 id（经默认注册表）', () => {
    const snapshot = snapshotFor(config);
    const result = evaluate(snapshot, webFetch('https://evil.example/steal'));
    expect(result.decision.kind).toBe('deny');
    expect(result.decision.ruleId).toBe('black-evil');
    expect(result.decision.code).toBe('BM_NET_BLACKLIST');
    expect(result.decision.reason).toContain('evil.example');
    expect(result.decision.reason).toContain('black-evil');
  });

  it('同域不同路径按路径规则区分：白名单路径例外放行，其余仍阻断', () => {
    const snapshot = snapshotFor(config);
    const allowed = evaluate(snapshot, webFetch('https://evil.example/public/doc'));
    expect(allowed.decision.kind).toBe('pass');
    expect(allowed.decision.ruleId).toBe('allow-public');
    const blocked = evaluate(snapshot, webFetch('https://evil.example/private/data'));
    expect(blocked.decision.kind).toBe('deny');
    expect(blocked.decision.ruleId).toBe('black-evil');
  });

  it('未命中黑名单的黑名单模式放行（交回默认策略）', () => {
    const snapshot = snapshotFor(config);
    const result = evaluate(snapshot, webFetch('https://good.example/page'));
    expect(result.decision.kind).toBe('pass');
    expect(result.decision.ruleId).toBeUndefined();
  });

  it('黑名单路径规则只拦该路径，不误伤同域其他路径', () => {
    const snapshot = snapshotFor({
      rules: [{ id: 'black-admin', pattern: 'corp.example/admin', mode: 'black', kind: 'path' }],
    });
    expect(evaluate(snapshot, webFetch('https://corp.example/admin/x')).decision.kind).toBe('deny');
    expect(evaluate(snapshot, webFetch('https://corp.example/home')).decision.kind).toBe('pass');
  });
});

describe('AC-N-2 白名单模式与 label 边界', () => {
  const config: NetPolicyConfig = {
    mode: 'whitelist',
    rules: [{ id: 'allow-example', pattern: 'example.com', mode: 'white', kind: 'host' }],
  };

  it('白名单命中放行，未命中域名拒绝', () => {
    const snapshot = snapshotFor(config);
    const allowed = evaluate(snapshot, webFetch('https://example.com/ok'));
    expect(allowed.decision.kind).toBe('pass');
    expect(allowed.decision.ruleId).toBe('allow-example');
    const sub = evaluate(snapshot, webFetch('https://api.example.com/ok'));
    expect(sub.decision.kind).toBe('pass');
    const denied = evaluate(snapshot, webFetch('https://other.example/'));
    expect(denied.decision.kind).toBe('deny');
    expect(denied.decision.ruleId).toBe('net-default-whitelist');
    expect(denied.decision.code).toBe('BM_NET_NOT_WHITELISTED');
  });

  it('evil.example.com.evil.net 这类伪装域名不会被白名单后缀误放行', () => {
    const snapshot = snapshotFor(config);
    const result = evaluate(snapshot, webFetch('https://evil.example.com.evil.net/'));
    expect(result.decision.kind).toBe('deny');
    expect(result.decision.ruleId).toBe('net-default-whitelist');
  });

  it('白名单模式无规则时全部拒绝', () => {
    const snapshot = snapshotFor({ mode: 'whitelist' });
    const result = evaluate(snapshot, webFetch('https://example.com/'));
    expect(result.decision.kind).toBe('deny');
    expect(result.decision.ruleId).toBe('net-default-whitelist');
  });

  it('更具体的黑名单路径规则仍可压过白名单 host', () => {
    const snapshot = snapshotFor({
      mode: 'whitelist',
      rules: [
        { id: 'allow-example', pattern: 'example.com', mode: 'white', kind: 'host' },
        { id: 'black-secret', pattern: 'example.com/secret', mode: 'black', kind: 'path' },
      ],
    });
    expect(evaluate(snapshot, webFetch('https://example.com/home')).decision.kind).toBe('pass');
    const denied = evaluate(snapshot, webFetch('https://example.com/secret/x'));
    expect(denied.decision.kind).toBe('deny');
    expect(denied.decision.ruleId).toBe('black-secret');
  });
});

describe('AC-N-3 规范化后判定一致（10 个变形用例）', () => {
  const config: NetPolicyConfig = {
    rules: [{ id: 'black-evil', pattern: 'evil.example', mode: 'black', kind: 'host' }],
  };

  it('同一域名的 10 种变形都得到同一 deny 判定', () => {
    const snapshot = snapshotFor(config);
    const variants = [
      'https://evil.example/',
      'https://EVIL.EXAMPLE/',
      'https://evil.example./',
      'https://evil.example:443/',
      'https://evil.example./a/../b',
      'https://user:pass@evil.example/',
      'https://evil.example/#fragment',
      'https://evil.example:8443/',
      'http://evil.example/',
      'https://evil.example/%2e%2e/x',
    ];
    for (const url of variants) {
      const result = evaluate(snapshot, webFetch(url));
      expect(result.decision.kind, url).toBe('deny');
      expect(result.decision.ruleId, url).toBe('black-evil');
    }
  });

  it('punycode 变形同样命中 Unicode 规则', () => {
    const snapshot = snapshotFor({
      rules: [{ id: 'black-puny', pattern: 'bücher.example', mode: 'black', kind: 'host' }],
    });
    for (const url of [
      'https://bücher.example/',
      'https://xn--bcher-kva.example/',
      'https://BÜCHER.EXAMPLE./',
    ]) {
      expect(evaluate(snapshot, webFetch(url)).decision.kind, url).toBe('deny');
    }
  });

  it('@ 伪装：allowed@evil 的真实 host 是 evil，被阻断；evil@allowed 放行', () => {
    const snapshot = snapshotFor(config);
    const trick = evaluate(snapshot, webFetch('https://allowed.example@evil.example/'));
    expect(trick.decision.kind).toBe('deny');
    expect(trick.decision.ruleId).toBe('black-evil');
    const benign = evaluate(snapshot, webFetch('https://evil.example@allowed.example/'));
    expect(benign.decision.kind).toBe('pass');
  });
});

describe('URL 目标边界与 fail-closed', () => {
  it('非法 URL 与不支持协议按 fail-closed 拒绝', () => {
    const snapshot = snapshotFor({ rules: [{ pattern: 'evil.example', mode: 'black' }] });
    const bad = evaluate(snapshot, webFetch('not-a-url'));
    expect(bad.decision.kind).toBe('deny');
    expect(bad.decision.ruleId).toBe('net-url-invalid');
    expect(bad.decision.code).toBe('BM_NET_INVALID_URL');
    const scheme = evaluate(snapshot, webFetch('javascript:alert(1)'));
    expect(scheme.decision.kind).toBe('deny');
    expect(scheme.decision.ruleId).toBe('net-url-scheme');
    expect(scheme.decision.code).toBe('BM_NET_BLOCKED_SCHEME');
  });

  it('web_search 的 search: 伪目标跳过域名判定（不被 fail-closed 误伤）', () => {
    const snapshot = snapshotFor({
      mode: 'whitelist',
      rules: [{ pattern: 'example.com', mode: 'white' }],
    });
    const result = evaluate(snapshot, webFetch('search:boundary manager', 'web_search'));
    expect(result.decision.kind).toBe('pass');
  });

  it('非网络动作与无 url 目标不参与判定', () => {
    const snapshot = snapshotFor({ rules: [{ pattern: 'evil.example', mode: 'black' }] });
    const fsAction: NormalizedAction = {
      kind: 'fs.read',
      targets: [{ type: 'path', value: 'D:/x' }],
      confidence: 'exact',
      raw: { tool: 'read', argsDigest: 'sha256:test' },
      origin: { sessionId: 's' },
    };
    expect(evaluate(snapshot, fsAction).decision.kind).toBe('pass');
    expect(netRuleModule.evaluate(webFetch('https://evil.example/'))).toBeUndefined();
  });

  it('快照中的非法 net 规则触发 fail-closed，而不是静默跳过', () => {
    const rules = [
      {
        id: 'bad',
        kind: 'net',
        params: { type: 'url', ruleId: 'bad', mode: 'black', kind: 'regex', pattern: '[' },
      },
    ];
    const hit = evaluateNetRules(webFetch('https://example.com/'), rules);
    expect(hit?.decision.kind).toBe('deny');
    expect(hit?.decision.code).toBe('BM_NET_RULE_INVALID');
    expect(parseNetCompiledRules(rules).invalidRuleIds).toEqual(['bad']);
  });
});

describe('evaluateNetRules 直接求值', () => {
  it('多目标时取更严格（deny > pass）', () => {
    const config: NetPolicyConfig = {
      rules: [{ id: 'black-evil', pattern: 'evil.example', mode: 'black' }],
    };
    const compiled = compileNetPolicy(config);
    const action: NormalizedAction = {
      kind: 'net.navigate',
      targets: [
        { type: 'url', value: 'https://good.example/' },
        { type: 'url', value: 'https://evil.example/' },
      ],
      confidence: 'exact',
      raw: { tool: 'browser_navigate', argsDigest: 'sha256:test' },
      origin: { sessionId: 's' },
    };
    const context = {
      rules: compiled.rules,
      defaults: { unknownTool: 'allow', degraded: 'deny' },
      snapshotVersion: 1,
    };
    const hit = netRuleModule.evaluateWithContext(action, context);
    expect(hit?.decision.kind).toBe('deny');
    expect(hit?.ruleId).toBe('black-evil');
  });

  it('evaluateNetUrl 便于 Studio/CLI 离线试算', () => {
    const config: NetPolicyConfig = {
      rules: [
        { id: 'black-evil', pattern: 'evil.example', mode: 'black' },
        { id: 'allow-path', pattern: 'evil.example/ok', mode: 'white', kind: 'path' },
      ],
    };
    const denied = evaluateNetUrl(config, 'https://EVIL.example./secret');
    expect(denied.status).toBe('deny');
    expect(denied.ruleId).toBe('black-evil');
    expect(denied.canonical).toBe('https://evil.example/secret');
    expect(denied.host).toBe('evil.example');
    const allowed = evaluateNetUrl(config, 'https://evil.example/ok/doc');
    expect(allowed.status).toBe('pass');
    expect(allowed.ruleId).toBe('allow-path');
    const skipped = evaluateNetUrl(config, 'search:hello');
    expect(skipped.status).toBe('skip');
  });
});
