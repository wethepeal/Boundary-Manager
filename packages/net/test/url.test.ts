import { describe, expect, it } from 'vitest';
import {
  classifyNetTarget,
  compileHostPattern,
  compilePathRulePattern,
  compileRegexRulePattern,
  compileUrlRuleMatcher,
  hostMatchesPattern,
  normalizeHostPattern,
  normalizeNetUrl,
  NetUrlError,
  urlMatchesPathPattern,
} from '../src/index.js';

describe('URL 规范化（AC-N-3）', () => {
  it('去尾点、小写 host、默认端口省略、去 userinfo/锚点', () => {
    const url = normalizeNetUrl('HTTPS://User:Pass@Example.COM.:443/a/../b?x=1#frag');
    expect(url.scheme).toBe('https');
    expect(url.host).toBe('example.com');
    expect(url.port).toBeNull();
    expect(url.path).toBe('/b');
    expect(url.query).toBe('?x=1');
    expect(url.canonical).toBe('https://example.com/b?x=1');
    expect(url.hadUserinfo).toBe(true);
    expect(url.hadTrailingDot).toBe(true);
  });

  it('@ 伪装：host 取最后一个 @ 之后的真实域名', () => {
    const url = normalizeNetUrl('https://example.com@evil.example/');
    expect(url.host).toBe('evil.example');
    expect(url.hadUserinfo).toBe(true);
    expect(url.canonical).toBe('https://evil.example/');
  });

  it('非默认端口保留，默认端口省略', () => {
    expect(normalizeNetUrl('https://example.com:8443/x').port).toBe(8443);
    expect(normalizeNetUrl('https://example.com:8443/x').canonical).toBe(
      'https://example.com:8443/x',
    );
    expect(normalizeNetUrl('http://example.com:80/x').canonical).toBe('http://example.com/x');
    expect(normalizeNetUrl('https://example.com:443/x').canonical).toBe('https://example.com/x');
  });

  it('punycode：Unicode 与 xn-- 形式规范化一致', () => {
    const unicode = normalizeNetUrl('https://bücher.example/café');
    const ascii = normalizeNetUrl('https://xn--bcher-kva.example/caf%C3%A9');
    expect(unicode.host).toBe('xn--bcher-kva.example');
    expect(unicode.canonical).toBe(ascii.canonical);
  });

  it('IPv6 主机保留方括号与端口', () => {
    const url = normalizeNetUrl('http://[::1]:8080/x');
    expect(url.host).toBe('[::1]');
    expect(url.port).toBe(8080);
    expect(url.canonical).toBe('http://[::1]:8080/x');
  });

  it('10 个变形用例规范化后得到同一个 canonical', () => {
    const expected = 'https://example.com/';
    const variants = [
      'https://example.com/',
      'https://EXAMPLE.COM/',
      'https://Example.Com./',
      'https://example.com:443/',
      'https://example.com.:443/',
      'https://user@example.com/',
      'https://user:pass@example.com/',
      'https://example.com/#frag',
      'https://example.com/./',
      'https://example.com/a/..',
    ];
    for (const variant of variants) {
      expect(normalizeNetUrl(variant).canonical, variant).toBe(expected);
    }
  });

  it('search: 伪目标是 skip；危险协议与相对地址报错', () => {
    expect(classifyNetTarget('search:boundary manager')).toEqual({
      kind: 'skip',
      reason: 'search: 伪目标（web_search），不做域名判定',
    });
    expect(classifyNetTarget('javascript:alert(1)')).toMatchObject({
      kind: 'error',
      code: 'BM_NET_BLOCKED_SCHEME',
    });
    expect(classifyNetTarget('file:///C:/secret.txt')).toMatchObject({
      kind: 'error',
      code: 'BM_NET_BLOCKED_SCHEME',
    });
    expect(classifyNetTarget('ftp://example.com/x')).toMatchObject({
      kind: 'error',
      code: 'BM_NET_BLOCKED_SCHEME',
    });
    expect(classifyNetTarget('example.com/path')).toMatchObject({
      kind: 'error',
      code: 'BM_NET_INVALID_URL',
    });
    expect(classifyNetTarget('   ')).toMatchObject({ kind: 'error', code: 'BM_NET_INVALID_URL' });
    expect(() => normalizeNetUrl('not a url')).toThrow(NetUrlError);
  });
});

describe('host 模式与 label 边界（AC-N-2 基础）', () => {
  it('普通域名匹配自身与子域，按 label 边界拒绝伪装', () => {
    expect(hostMatchesPattern('example.com', 'example.com')).toBe(true);
    expect(hostMatchesPattern('api.example.com', 'example.com')).toBe(true);
    expect(hostMatchesPattern('EVIL.example.com.evil.net', 'example.com')).toBe(false);
    expect(hostMatchesPattern('evil-example.com', 'example.com')).toBe(false);
    expect(hostMatchesPattern('example.com.evil.net', 'example.com')).toBe(false);
  });

  it('*. 前缀只匹配子域，不匹配 apex；* 匹配全部', () => {
    expect(hostMatchesPattern('api.example.com', '*.example.com')).toBe(true);
    expect(hostMatchesPattern('a.b.example.com', '*.example.com')).toBe(true);
    expect(hostMatchesPattern('example.com', '*.example.com')).toBe(false);
    expect(hostMatchesPattern('anything.example', '*')).toBe(true);
  });

  it('Unicode 域名模式转 punycode；非法模式报错', () => {
    expect(normalizeHostPattern('Bücher.Example.')).toBe('xn--bcher-kva.example');
    expect(hostMatchesPattern('xn--bcher-kva.example', 'bücher.example')).toBe(true);
    expect(() => normalizeHostPattern('example.com:8080')).toThrow();
    expect(() => normalizeHostPattern('exa*mple.com')).toThrow();
    expect(() => normalizeHostPattern('example.com/path')).toThrow();
  });

  it('IP 主机按精确匹配', () => {
    const compiled = compileHostPattern('10.0.0.1');
    expect(compiled.exactOnly).toBe(true);
    expect(hostMatchesPattern('10.0.0.1', '10.0.0.1')).toBe(true);
    expect(hostMatchesPattern('10.0.0.2', '10.0.0.1')).toBe(false);
  });
});

describe('path 模式（域名 + 路径 glob）', () => {
  it('无通配符时按路径精确或目录前缀匹配', () => {
    const compiled = compilePathRulePattern('example.com/admin');
    expect(compiled.normalizedPattern).toBe('example.com/admin');
    expect(urlMatchesPathPattern(normalizeNetUrl('https://example.com/admin'), compiled)).toBe(
      true,
    );
    expect(
      urlMatchesPathPattern(normalizeNetUrl('https://example.com/admin/users'), compiled),
    ).toBe(true);
    expect(urlMatchesPathPattern(normalizeNetUrl('https://example.com/admin2'), compiled)).toBe(
      false,
    );
    expect(urlMatchesPathPattern(normalizeNetUrl('https://api.example.com/admin'), compiled)).toBe(
      true,
    );
  });

  it('支持 * 与 ** glob、协议与端口限定', () => {
    const glob = compilePathRulePattern('*.example.com/private/*/file');
    expect(
      urlMatchesPathPattern(normalizeNetUrl('https://api.example.com/private/a/file'), glob),
    ).toBe(true);
    expect(
      urlMatchesPathPattern(normalizeNetUrl('https://api.example.com/private/a/b/file'), glob),
    ).toBe(false);
    const deep = compilePathRulePattern('https://example.com/admin/**');
    expect(urlMatchesPathPattern(normalizeNetUrl('https://example.com/admin'), deep)).toBe(true);
    expect(urlMatchesPathPattern(normalizeNetUrl('https://example.com/admin/a/b'), deep)).toBe(
      true,
    );
    expect(urlMatchesPathPattern(normalizeNetUrl('http://example.com/admin'), deep)).toBe(false);
    const portRule = compilePathRulePattern('example.com:8443/secret');
    expect(
      urlMatchesPathPattern(normalizeNetUrl('https://example.com:8443/secret'), portRule),
    ).toBe(true);
    expect(urlMatchesPathPattern(normalizeNetUrl('https://example.com/secret'), portRule)).toBe(
      false,
    );
  });

  it('非法 path 模式报错（查询串、协议、IPv6）', () => {
    expect(() => compilePathRulePattern('example.com/a?b=1')).toThrow();
    expect(() => compilePathRulePattern('ftp://example.com/a')).toThrow();
    expect(() => compilePathRulePattern('::1/a')).toThrow();
    expect(() => compilePathRulePattern('example.com:99999/a')).toThrow();
  });
});

describe('regex 模式与匹配器', () => {
  it('按规范化 URL 匹配，flags 只允许 i/m/s', () => {
    const compiled = compileRegexRulePattern('example\\.com/(admin|billing)', 'i');
    expect(compiled.regex.test('https://example.com/ADMIN/x')).toBe(true);
    expect(() => compileRegexRulePattern('(', '')).toThrow();
    expect(() => compileRegexRulePattern('x', 'g')).toThrow();
  });

  it('选择最具体规则（regex > path > host，长度作次级）', () => {
    const url = normalizeNetUrl('https://example.com/public/doc');
    const host = compileUrlRuleMatcher({
      id: 'host',
      kind: 'host',
      mode: 'black',
      pattern: 'example.com',
    });
    const path = compileUrlRuleMatcher({
      id: 'path',
      kind: 'path',
      mode: 'white',
      pattern: 'example.com/public',
    });
    expect(path.specificity).toBeGreaterThan(host.specificity);
    expect(path.matches(url)).toBe(true);
  });
});
