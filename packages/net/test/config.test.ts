import { describe, expect, it } from 'vitest';
import {
  compileNetPolicy,
  compileNetPolicyRules,
  NET_SETTINGS_RULE_ID,
  NetConfigError,
  normalizeNetPolicy,
  validateNetPolicy,
  type NetPolicyConfig,
} from '../src/index.js';

describe('网络配置校验与编译', () => {
  it('默认配置：blacklist、无规则、args-only、阈值 64KB', () => {
    const normalized = normalizeNetPolicy(undefined);
    expect(normalized.mode).toBe('blacklist');
    expect(normalized.rules).toEqual([]);
    expect(normalized.payment.sensitivity).toBe(50);
    expect(normalized.exfil.maxUnknownBodyBytes).toBe(65536);
    expect(normalized.browser).toEqual({ mode: 'args-only', cdpHost: '127.0.0.1', cdpPort: 9222 });
    expect(normalized.redirects.maxHops).toBe(10);
    expect(compileNetPolicy(undefined).rules).toEqual([]);
  });

  it('逐字段校验返回问题清单', () => {
    const issues = validateNetPolicy({
      mode: 'graylist',
      rules: [
        { pattern: '', kind: 'host' },
        { pattern: 'a[', kind: 'regex' },
        { pattern: 'example.com:8080', kind: 'host' },
        { pattern: 'ok.example', kind: 'weird' },
        { id: 'dup', pattern: 'x.example' },
        { id: 'dup', pattern: 'y.example' },
      ],
      payment: { sensitivity: 150 },
      exfil: { maxUnknownBodyBytes: 0, canaries: [''] },
      browser: { mode: 'proxy', cdpPort: 70000 },
      redirects: { maxHops: 0 },
    });
    const codes = issues.map((issue) => issue.code);
    expect(codes).toContain('BM_NET_INVALID_POLICY');
    expect(codes).toContain('BM_NET_INVALID_RULE');
    expect(codes).toContain('BM_NET_DUPLICATE_RULE_ID');
    const paths = issues.map((issue) => issue.path);
    expect(paths).toContain('net.rules[1].pattern');
    expect(paths).toContain('net.payment.sensitivity');
    expect(paths).toContain('net.browser.mode');
    expect(paths).toContain('net.browser.cdpPort');
    expect(paths).toContain('net.exfil.maxUnknownBodyBytes');
    expect(paths).toContain('net.redirects.maxHops');
    expect(validateNetPolicy(undefined)).toEqual([]);
  });

  it('保留 id 禁止占用 net-policy-settings；非法配置抛 NetConfigError', () => {
    const issues = validateNetPolicy({
      rules: [{ id: NET_SETTINGS_RULE_ID, pattern: 'example.com' }],
    });
    expect(issues[0]?.path).toBe('net.rules[0].id');
    expect(() => compileNetPolicy({ rules: [{ pattern: '[', kind: 'regex' }] })).toThrow(
      NetConfigError,
    );
  });

  it('编译规则：settings 规则在前，禁用规则不编译，默认 id 生成', () => {
    const config: NetPolicyConfig = {
      mode: 'whitelist',
      rules: [
        { pattern: 'example.com', mode: 'white', kind: 'host' },
        { pattern: 'bad.example', mode: 'black', kind: 'host', enabled: false },
        { id: 'path-rule', pattern: 'example.com/public', mode: 'white', kind: 'path' },
      ],
    };
    const compiled = compileNetPolicy(config);
    expect(compiled.rules[0]).toEqual({
      id: NET_SETTINGS_RULE_ID,
      kind: 'net',
      params: { type: 'settings', mode: 'whitelist' },
    });
    expect(compiled.rules.map((rule) => rule.id)).toEqual([
      NET_SETTINGS_RULE_ID,
      'net-rule-1',
      'path-rule',
    ]);
    expect(compiled.rules[1]?.params).toMatchObject({
      type: 'url',
      ruleId: 'net-rule-1',
      mode: 'white',
      kind: 'host',
      normalizedPattern: 'example.com',
    });
    const rules = compileNetPolicyRules(config);
    expect(rules.every((rule) => rule.kind === 'net')).toBe(true);
  });

  it('规范化 tags 与参数', () => {
    const normalized = normalizeNetPolicy({
      rules: [
        {
          pattern: 'bücher.example',
          kind: 'host',
          mode: 'black',
          tags: [' a ', 'b'],
          note: '示例',
        },
      ],
    });
    expect(normalized.rules[0]).toMatchObject({
      id: 'net-rule-1',
      normalizedPattern: 'xn--bcher-kva.example',
      tags: ['a', 'b'],
      note: '示例',
      enabled: true,
    });
  });
});
