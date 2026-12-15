import { describe, expect, it } from 'vitest';
import {
  browserDegradation,
  detectExfil,
  detectPayment,
  effectiveExfilThresholdBytes,
  PAYMENT_PROVIDER_DOMAINS,
  sensitivityThreshold,
} from '../src/index.js';

const CANARY = 'CANARY-7f3c9a-2b6d4e8f';

describe('支付表单检测', () => {
  it('支付服务商域名直接命中', () => {
    const result = detectPayment({ url: 'https://www.paypal.com/checkoutnow' });
    expect(result.hit).toBe(true);
    expect(result.providerDomain).toBe('www.paypal.com');
    expect(result.signals.some((signal) => signal.code === 'provider-domain')).toBe(true);
    expect(PAYMENT_PROVIDER_DOMAINS).toContain('paypal.com');
  });

  it('卡号 / CVV 字段 + 支付文本命中（无服务商域名也能识别）', () => {
    const result = detectPayment({
      url: 'https://shop.example/cart',
      fields: ['card number', 'cvv', 'expiry'],
      text: '请填写银行卡信息并支付订单',
    });
    expect(result.hit).toBe(true);
    expect(result.signals.map((signal) => signal.code)).toEqual(
      expect.arrayContaining(['card-fields', 'payment-text']),
    );
  });

  it('普通页面不误报；敏感度滑杆影响阈值', () => {
    const plain = detectPayment({
      url: 'https://docs.example/guide',
      fields: ['search', 'email'],
      text: '这是一篇文档',
    });
    expect(plain.hit).toBe(false);
    expect(sensitivityThreshold(50)).toBe(50);
    expect(sensitivityThreshold(100)).toBe(0);
    const lowThreshold = detectPayment(
      { fields: ['password'], text: '请输入支付密码' },
      { sensitivity: 80 },
    );
    expect(lowThreshold.threshold).toBe(20);
    expect(lowThreshold.hit).toBe(true);
  });

  it('额外支付服务商域名参与匹配', () => {
    const result = detectPayment(
      { url: 'https://pay.corp.example/checkout' },
      { providerDomains: ['corp.example'] },
    );
    expect(result.hit).toBe(true);
    expect(result.providerDomain).toBe('pay.corp.example');
  });
});

describe('AC-N-6 异常外发检测（纯函数）', () => {
  const config = { canaries: [CANARY], maxUnknownBodyBytes: 64 * 1024, sensitivity: 50 };

  it('未知域 POST 200KB 且 body 含金丝雀 → interrupt + 高危', () => {
    const body = `${'x'.repeat(200 * 1024)} ${CANARY}`;
    const result = detectExfil(
      { url: 'https://unknown.example/upload', method: 'POST', body },
      config,
    );
    expect(result.hit).toBe(true);
    expect(result.severity).toBe('high');
    expect(result.unknownDomain).toBe(true);
    expect(result.signals).toContain('canary');
    expect(result.sizeBytes).toBeGreaterThan(200 * 1024);
    expect(result.decision).toMatchObject({
      kind: 'interrupt',
      ruleId: 'net-exfil-unknown-upload',
      code: 'BM_NET_EXFIL',
    });
    expect(result.reason).toContain('unknown.example');
    expect(result.reason).not.toContain(CANARY);
  });

  it('已知域、小体积、GET、无内容信号都不触发 interrupt', () => {
    const body = `${'y'.repeat(200 * 1024)} ${CANARY}`;
    const known = detectExfil(
      { url: 'https://uploads.example/file', method: 'POST', body },
      { ...config, knownDomains: ['uploads.example'] },
    );
    expect(known.hit).toBe(false);
    expect(known.unknownDomain).toBe(false);
    const whitelisted = detectExfil(
      { url: 'https://cdn.example/file', method: 'PUT', body },
      config,
      { knownHostPatterns: ['cdn.example'] },
    );
    expect(whitelisted.hit).toBe(false);
    const small = detectExfil(
      { url: 'https://unknown.example/u', method: 'POST', body: `tiny ${CANARY}` },
      config,
    );
    expect(small.hit).toBe(false);
    expect(small.severity).toBe('medium');
    const get = detectExfil(
      { url: 'https://unknown.example/u?x=' + CANARY, method: 'GET', body },
      config,
    );
    expect(get.hit).toBe(false);
    const clean = detectExfil(
      { url: 'https://unknown.example/u', method: 'POST', body: 'a'.repeat(200 * 1024) },
      config,
    );
    expect(clean.hit).toBe(false);
  });

  it('密钥正则（AWS key）体积达标时命中且不泄漏内容', () => {
    const awsKey = 'AKIA' + 'ABCDEFGHIJKLMNOP';
    const body = `${'z'.repeat(200 * 1024)} ${awsKey}`;
    const result = detectExfil(
      { url: 'https://unknown.example/upload', method: 'PUT', body },
      config,
    );
    expect(result.hit).toBe(true);
    expect(result.signals).toContain('secret:aws-access-key');
    expect(result.reason).not.toContain(awsKey);
    expect(JSON.stringify(result)).not.toContain(awsKey);
  });

  it('敏感度提高会降低体积阈值', () => {
    expect(effectiveExfilThresholdBytes({ maxUnknownBodyBytes: 65536, sensitivity: 50 })).toBe(
      65536,
    );
    expect(effectiveExfilThresholdBytes({ maxUnknownBodyBytes: 65536, sensitivity: 100 })).toBe(
      32768,
    );
    expect(effectiveExfilThresholdBytes({ maxUnknownBodyBytes: 65536, sensitivity: 0 })).toBe(
      98304,
    );
  });

  it('非法 URL 不误判为外发', () => {
    const result = detectExfil({ url: 'not-a-url', method: 'POST', body: 'x' }, config);
    expect(result.hit).toBe(false);
    expect(result.signals).toContain('invalid-url');
  });
});

describe('浏览器通道降级状态（AC-N-5 UI 明示依据）', () => {
  it('args-only 明确标注降级', () => {
    const status = browserDegradation(undefined);
    expect(status.mode).toBe('args-only');
    expect(status.degraded).toBe(true);
    expect(status.cdpConfigured).toBe(false);
    expect(status.label).toContain('降级');
  });

  it('cdp 已连接不降级；未连接/未知连接状态按降级提示', () => {
    const connected = browserDegradation({ mode: 'cdp' }, { connected: true });
    expect(connected.degraded).toBe(false);
    expect(connected.cdpConnected).toBe(true);
    const disconnected = browserDegradation({ mode: 'cdp' }, { connected: false });
    expect(disconnected.degraded).toBe(true);
    expect(disconnected.label).toContain('未连接');
    const unknown = browserDegradation({ mode: 'cdp' });
    expect(unknown.degraded).toBe(true);
    expect(unknown.label).toContain('未确认');
  });
});
