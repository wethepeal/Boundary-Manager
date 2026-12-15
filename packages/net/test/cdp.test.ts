import { describe, expect, it } from 'vitest';
import {
  CdpBridge,
  type CdpPaymentFormInfo,
  type CdpRequestInfo,
  type CdpTransport,
} from '../src/cdp.js';

interface SentCall {
  readonly method: string;
  readonly params: Record<string, unknown> | undefined;
}

interface FakeTransport extends CdpTransport {
  readonly sent: SentCall[];
  emit(method: string, params: unknown): void;
  setEvaluateValue(value: unknown): void;
}

function createFakeTransport(): FakeTransport {
  let eventHandler: ((method: string, params: unknown) => void) | undefined;
  let closeHandler: ((reason: string) => void) | undefined;
  let evaluateValue: unknown;
  const sent: SentCall[] = [];
  return {
    sent,
    async send(method, params) {
      sent.push({ method, params });
      if (method === 'Runtime.evaluate') {
        return { result: { type: 'string', value: JSON.stringify(evaluateValue) } };
      }
      return {};
    },
    onEvent(handler) {
      eventHandler = handler;
    },
    onClose(handler) {
      closeHandler = handler;
    },
    close() {
      closeHandler?.('closed');
    },
    emit(method, params) {
      eventHandler?.(method, params);
    },
    setEvaluateValue(value) {
      evaluateValue = value;
    },
  };
}

function delay(ms = 20): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('CDP 桥', () => {
  it('连接时启用 Network/Page/Runtime，有拦截器时启用 Fetch', async () => {
    const fake = createFakeTransport();
    const bridge = new CdpBridge({ transport: fake });
    await bridge.connect();
    expect(bridge.connected).toBe(true);
    expect(fake.sent.map((call) => call.method)).toEqual([
      'Network.enable',
      'Page.enable',
      'Runtime.enable',
    ]);

    const fakeWithInterceptor = createFakeTransport();
    const bridgeWithInterceptor = new CdpBridge({
      transport: fakeWithInterceptor,
      interceptor: () => false,
    });
    await bridgeWithInterceptor.connect();
    expect(fakeWithInterceptor.sent.map((call) => call.method)).toContain('Fetch.enable');
  });

  it('跟踪重定向链，并在 Fetch.requestPaused 中阻断/放行', async () => {
    const fake = createFakeTransport();
    const requests: CdpRequestInfo[] = [];
    const seenChains: string[][] = [];
    const bridge = new CdpBridge({
      transport: fake,
      handlers: { onRequest: (info) => requests.push(info) },
      interceptor: (info) => {
        seenChains.push([...info.redirectChain]);
        return info.url.includes('evil.example');
      },
    });
    await bridge.connect();

    fake.emit('Network.requestWillBeSent', {
      requestId: 'r1',
      request: { url: 'https://good.example/', method: 'GET' },
    });
    fake.emit('Network.requestWillBeSent', {
      requestId: 'r1',
      request: { url: 'https://evil.example/next', method: 'GET' },
      redirectResponse: { status: 302 },
    });
    expect(requests).toHaveLength(2);
    expect(requests[1]?.redirectChain).toEqual([
      'https://good.example/',
      'https://evil.example/next',
    ]);

    fake.emit('Fetch.requestPaused', {
      requestId: 'r1',
      request: { url: 'https://evil.example/next', method: 'GET' },
      resourceType: 'Document',
    });
    await delay();
    expect(seenChains).toEqual([['https://good.example/', 'https://evil.example/next']]);
    expect(fake.sent.some((call) => call.method === 'Fetch.failRequest')).toBe(true);

    fake.emit('Fetch.requestPaused', {
      requestId: 'r2',
      request: { url: 'https://good.example/page', method: 'POST', postData: 'hello' },
      resourceType: 'XHR',
    });
    await delay();
    expect(fake.sent.some((call) => call.method === 'Fetch.continueRequest')).toBe(true);

    fake.emit('Network.loadingFinished', { requestId: 'r1' });
    fake.emit('Network.requestWillBeSent', {
      requestId: 'r1',
      request: { url: 'https://fresh.example/', method: 'GET' },
    });
    expect(requests[2]?.redirectChain).toEqual(['https://fresh.example/']);
  });

  it('页面加载后探测支付表单并回调', async () => {
    const fake = createFakeTransport();
    fake.setEvaluateValue({
      fields: ['card number', 'cvv', 'expiry'],
      text: '支付订单 checkout',
    });
    const payments: CdpPaymentFormInfo[] = [];
    const bridge = new CdpBridge({
      transport: fake,
      handlers: { onPaymentForm: (info) => payments.push(info) },
    });
    await bridge.connect();
    fake.emit('Page.frameNavigated', {
      frame: { url: 'https://shop.example/checkout', id: 'main' },
    });
    fake.emit('Page.loadEventFired', {});
    await delay();
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({
      url: 'https://shop.example/checkout',
      fields: ['card number', 'cvv', 'expiry'],
    });
    const evaluateCall = fake.sent.find((call) => call.method === 'Runtime.evaluate');
    expect(typeof evaluateCall?.params?.expression).toBe('string');
    expect(String(evaluateCall?.params?.expression)).not.toContain('.value');
  });

  it('远端关闭连接时通知 onDisconnected 且 connected 变 false', async () => {
    const fake = createFakeTransport();
    const disconnects: string[] = [];
    const bridge = new CdpBridge({
      transport: fake,
      handlers: { onDisconnected: (reason) => disconnects.push(reason) },
    });
    await bridge.connect();
    fake.close();
    expect(bridge.connected).toBe(false);
    expect(disconnects).toEqual(['closed']);

    const fake2 = createFakeTransport();
    const bridge2 = new CdpBridge({ transport: fake2 });
    await bridge2.connect();
    await bridge2.disconnect();
    expect(bridge2.connected).toBe(false);
  });
});
