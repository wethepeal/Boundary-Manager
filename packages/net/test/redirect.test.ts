import { describe, expect, it } from 'vitest';
import {
  buildRedirectAuditDrafts,
  evaluateRedirectChain,
  redirectChainDigestMaterial,
  type NetPolicyConfig,
} from '../src/index.js';

const NOW = new Date('2026-12-15T08:00:00.000Z');

function draftsFor(hops: readonly string[], config: NetPolicyConfig | undefined) {
  const evaluation = evaluateRedirectChain(hops, config);
  const drafts = buildRedirectAuditDrafts(evaluation, {
    now: NOW,
    eventIdPrefix: 'net-redirect-test',
    argsDigest: `sha256:${'a'.repeat(64)}`,
    sessionId: 'sess-redirect',
  });
  return { evaluation, drafts };
}

describe('AC-N-4 重定向链逐跳校验', () => {
  const config: NetPolicyConfig = {
    rules: [{ id: 'black-evil', pattern: 'evil.example', mode: 'black', kind: 'host' }],
  };

  it('跳到黑名单域时在跳转处阻断，并保留原始/中间/最终目标', () => {
    const hops = [
      'https://good.example/start',
      'https://middle.example/hop',
      'https://evil.example/landing',
    ];
    const { evaluation, drafts } = draftsFor(hops, config);
    expect(evaluation.blocked).toBe(true);
    expect(evaluation.blockedIndex).toBe(2);
    expect(evaluation.ruleId).toBe('black-evil');
    expect(evaluation.decision.kind).toBe('deny');
    expect(evaluation.original).toBe('https://good.example/start');
    expect(evaluation.intermediates).toEqual(['https://middle.example/hop']);
    expect(evaluation.final).toBe('https://evil.example/landing');
    expect(evaluation.reason).toContain('https://good.example/start');
    expect(evaluation.reason).toContain('https://middle.example/hop');
    expect(evaluation.reason).toContain('https://evil.example/landing');
    expect(evaluation.reason).toContain('第 3/3 跳');

    expect(drafts).toHaveLength(2);
    expect(drafts.map((draft) => draft.kind).sort()).toEqual(['alert', 'decision']);
    for (const draft of drafts) {
      expect(draft.decision?.kind).toBe('deny');
      expect(draft.decision?.ruleId).toBe('black-evil');
      expect(draft.action?.kind).toBe('net.navigate');
      expect(draft.action?.targets.map((target) => target.value)).toEqual([
        'https://good.example/start',
        'https://middle.example/hop',
        'https://evil.example/landing',
      ]);
      expect(draft.action?.raw.tool).toBe('net:redirect');
      expect(draft.action?.origin.sessionId).toBe('sess-redirect');
    }
    expect(drafts[1]?.decision?.reason).toContain('原始');
    expect(drafts[1]?.decision?.reason).toContain('中间');
    expect(drafts[1]?.decision?.reason).toContain('最终目标');
  });

  it('中间跳就命中黑名单时在中间跳阻断，最终目标仍被记录', () => {
    const hops = [
      'https://good.example/start',
      'https://evil.example/redirect',
      'https://other.example/end',
    ];
    const { evaluation } = draftsFor(hops, config);
    expect(evaluation.blocked).toBe(true);
    expect(evaluation.blockedIndex).toBe(1);
    expect(evaluation.final).toBe('https://other.example/end');
    expect(evaluation.intermediates).toEqual(['https://evil.example/redirect']);
  });

  it('全部在白名单内时放行，不产生审计草稿', () => {
    const whitelist: NetPolicyConfig = {
      mode: 'whitelist',
      rules: [{ id: 'allow-example', pattern: 'example.com', mode: 'white' }],
    };
    const hops = ['https://a.example.com/one', 'https://b.example.com/two'];
    const { evaluation, drafts } = draftsFor(hops, whitelist);
    expect(evaluation.blocked).toBe(false);
    expect(evaluation.decision.kind).toBe('pass');
    expect(drafts).toEqual([]);
  });

  it('白名单模式下跳到未命中域名同样在跳转处阻断', () => {
    const whitelist: NetPolicyConfig = {
      mode: 'whitelist',
      rules: [{ id: 'allow-example', pattern: 'example.com', mode: 'white' }],
    };
    const { evaluation } = draftsFor(
      ['https://example.com/start', 'https://evil.net/end'],
      whitelist,
    );
    expect(evaluation.blocked).toBe(true);
    expect(evaluation.blockedIndex).toBe(1);
    expect(evaluation.ruleId).toBe('net-default-whitelist');
  });

  it('超过 maxHops 在跳转处阻断', () => {
    const { evaluation } = draftsFor(
      ['https://a.example/1', 'https://a.example/2', 'https://a.example/3'],
      { redirects: { maxHops: 2 } },
    );
    expect(evaluation.blocked).toBe(true);
    expect(evaluation.blockedIndex).toBe(2);
    expect(evaluation.ruleId).toBe('net-redirect-limit');
    expect(evaluation.decision.code).toBe('BM_NET_REDIRECT_LIMIT');
  });

  it('规范化后审计里不出现 userinfo，reason 用规范 URL', () => {
    const { evaluation, drafts } = draftsFor(
      ['https://user:pass@good.example/start', 'https://u@evil.example./landing'],
      config,
    );
    expect(evaluation.blocked).toBe(true);
    expect(evaluation.original).toBe('https://good.example/start');
    expect(evaluation.final).toBe('https://evil.example/landing');
    expect(JSON.stringify(drafts)).not.toContain('user:pass');
    expect(JSON.stringify(drafts)).not.toContain('@');
  });

  it('非法跳转目标 fail-closed 阻断', () => {
    const { evaluation } = draftsFor(['javascript:alert(1)'], undefined);
    expect(evaluation.blocked).toBe(true);
    expect(evaluation.ruleId).toBe('net-url-scheme');
  });

  it('digest 材料是逐行拼接的跳转链', () => {
    expect(redirectChainDigestMaterial(['a', 'b'])).toBe('a\nb');
  });
});
