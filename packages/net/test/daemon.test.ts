import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// 测试专用：net 包没有对 daemon 的开发依赖链接（依赖方向为 daemon → net），
// 因此经相对路径使用 daemon 的公共入口（不触碰其内部文件）。
import { startDaemon, type DaemonHandle } from '../../daemon/src/index.js';
import { createNetDaemonModule } from '../src/daemon.js';
import type { CdpTransport } from '../src/cdp.js';

const CANARY = 'CANARY-7f3c9a-2b6d4e8f';

interface FakeTransport extends CdpTransport {
  readonly sent: { method: string; params: Record<string, unknown> | undefined }[];
  emit(method: string, params: unknown): void;
  setEvaluateValue(value: unknown): void;
  close(): void;
}

function createFakeTransport(): FakeTransport {
  let eventHandler: ((method: string, params: unknown) => void) | undefined;
  let closeHandler: ((reason: string) => void) | undefined;
  let evaluateValue: unknown;
  const sent: FakeTransport['sent'] = [];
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

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

async function startNetDaemon(options: { fake?: FakeTransport } = {}): Promise<{
  handle: DaemonHandle;
  dataDir: string;
}> {
  const dataDir = mkdtempSync(join(tmpdir(), 'bm-net-'));
  const module = createNetDaemonModule(
    options.fake === undefined ? {} : { transportFactory: () => options.fake as FakeTransport },
  );
  const handle = await startDaemon({
    dataDir,
    modules: [module],
    log: () => {},
  });
  cleanups.push(async () => {
    await handle.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { handle, dataDir };
}

async function call(
  handle: DaemonHandle,
  method: string,
  path: string,
  body?: unknown,
  token = handle.getToken(),
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${handle.baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = text === '' ? undefined : (JSON.parse(text) as unknown);
  } catch {
    parsed = undefined;
  }
  return { status: response.status, body: parsed };
}

function delay(ms = 25): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function eventsOf(handle: DaemonHandle, limit = 200): any[] {
  return handle.audit.listEvents({ limit });
}

describe('net 守护进程模块：路由鉴权与降级状态', () => {
  it('默认 args-only 降级；未带令牌的请求返回 401', async () => {
    const { handle } = await startNetDaemon();
    const unauth = await fetch(`${handle.baseUrl}/v1/net/status`);
    expect(unauth.status).toBe(401);

    const status = await call(handle, 'GET', '/v1/net/status');
    expect(status.status).toBe(200);
    expect(status.body.module).toBe('net');
    expect(status.body.listMode).toBe('blacklist');
    expect(status.body.rules.total).toBe(0);
    expect(status.body.cdp.connected).toBe(false);
    expect(status.body.browser.mode).toBe('args-only');
    expect(status.body.browser.degraded).toBe(true);
    expect(status.body.browser.label).toContain('降级');
  });
});

describe('net 守护进程模块：配置与规则 CRUD', () => {
  it('配置持久化到 net-policy.json，规则增删改与模式切换写入 admin 审计', async () => {
    const { handle, dataDir } = await startNetDaemon();
    const put = await call(handle, 'PUT', '/v1/net/config', {
      config: {
        mode: 'blacklist',
        rules: [{ pattern: 'evil.example', mode: 'black', kind: 'host' }],
        payment: { sensitivity: 60 },
        exfil: { canaries: [CANARY], maxUnknownBodyBytes: 32768 },
      },
    });
    expect(put.status).toBe(200);
    expect(put.body.config.rules).toHaveLength(1);
    expect(put.body.config.rules[0].id).toBe('net-rule-1');
    expect(put.body.config.exfil.canaries).toEqual([CANARY]);
    expect(existsSync(join(dataDir, 'net-policy.json'))).toBe(true);
    const file = JSON.parse(readFileSync(join(dataDir, 'net-policy.json'), 'utf8'));
    expect(file.rules[0].pattern).toBe('evil.example');

    const added = await call(handle, 'POST', '/v1/net/rules', {
      id: 'allow-public',
      pattern: 'evil.example/public',
      kind: 'path',
      mode: 'white',
      tags: ['ops'],
    });
    expect(added.status).toBe(200);
    expect(added.body.rule).toMatchObject({ id: 'allow-public', mode: 'white', kind: 'path' });
    expect(added.body.config.rules).toHaveLength(2);

    const updated = await call(handle, 'POST', '/v1/net/rules', {
      id: 'allow-public',
      pattern: 'evil.example/open',
      kind: 'path',
      mode: 'white',
    });
    expect(updated.body.config.rules).toHaveLength(2);
    expect(updated.body.rule.pattern).toBe('evil.example/open');

    const invalid = await call(handle, 'POST', '/v1/net/rules', {
      pattern: '[',
      kind: 'regex',
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('BM_NET_INVALID_RULE');

    const badSensitivity = await call(handle, 'PUT', '/v1/net/config', {
      config: { payment: { sensitivity: 200 } },
    });
    expect(badSensitivity.status).toBe(400);
    expect(Array.isArray(badSensitivity.body.issues)).toBe(true);

    const mode = await call(handle, 'POST', '/v1/net/mode', { mode: 'whitelist' });
    expect(mode.body.config.mode).toBe('whitelist');

    const removed = await call(handle, 'POST', '/v1/net/rules/delete', { id: 'allow-public' });
    expect(removed.status).toBe(200);
    expect(removed.body.config.rules).toHaveLength(1);
    const missing = await call(handle, 'POST', '/v1/net/rules/delete', { id: 'nope' });
    expect(missing.status).toBe(404);

    const adminEvents = eventsOf(handle).filter((event) => event.kind === 'admin');
    expect(adminEvents.length).toBeGreaterThanOrEqual(4);
    expect(adminEvents.some((event) => String(event.decision?.reason).includes('模式切换'))).toBe(
      true,
    );
    expect(handle.audit.verifyChain().ok).toBe(true);
  });

  it('preserveCanaries：同步配置时保留守护进程本地金丝雀', async () => {
    const { handle } = await startNetDaemon();
    await call(handle, 'PUT', '/v1/net/config', {
      config: { exfil: { canaries: [CANARY] }, rules: [] },
    });
    const synced = await call(handle, 'PUT', '/v1/net/config', {
      config: { rules: [{ pattern: 'evil.example', mode: 'black' }] },
      preserveCanaries: true,
    });
    expect(synced.body.config.exfil.canaries).toEqual([CANARY]);
    expect(synced.body.config.rules).toHaveLength(1);
  });
});

describe('AC-N-4 重定向链审计（daemon 路由）', () => {
  it('逐跳校验并在跳转处阻断，审计记录原始/中间/最终目标', async () => {
    const { handle } = await startNetDaemon();
    await call(handle, 'PUT', '/v1/net/config', {
      config: {
        mode: 'blacklist',
        rules: [{ id: 'black-evil', pattern: 'evil.example', mode: 'black', kind: 'host' }],
      },
    });
    const response = await call(handle, 'POST', '/v1/net/redirect', {
      hops: [
        'https://good.example/start',
        'https://middle.example/hop',
        'https://evil.example/landing',
      ],
      sessionId: 'sess-4',
    });
    expect(response.status).toBe(200);
    expect(response.body.result.blocked).toBe(true);
    expect(response.body.result.blockedIndex).toBe(2);
    expect(response.body.result.ruleId).toBe('black-evil');
    expect(response.body.result.original).toBe('https://good.example/start');
    expect(response.body.result.intermediates).toEqual(['https://middle.example/hop']);
    expect(response.body.result.final).toBe('https://evil.example/landing');
    expect(response.body.events).toHaveLength(2);

    const events = eventsOf(handle);
    const alertEvent = events.find((event) => event.kind === 'alert');
    expect(alertEvent).toBeDefined();
    expect(alertEvent.action.kind).toBe('net.navigate');
    expect(alertEvent.action.targets.map((target: { value: string }) => target.value)).toEqual([
      'https://good.example/start',
      'https://middle.example/hop',
      'https://evil.example/landing',
    ]);
    expect(alertEvent.action.raw.tool).toBe('net:redirect');
    expect(alertEvent.decision.ruleId).toBe('black-evil');
    expect(alertEvent.decision.reason).toContain('原始');
    expect(alertEvent.decision.reason).toContain('中间');
    expect(alertEvent.decision.reason).toContain('最终目标');
    const decisionEvent = events.find(
      (event) => event.kind === 'decision' && event.action?.raw?.tool === 'net:redirect',
    );
    expect(decisionEvent).toBeDefined();
    expect(decisionEvent.action.origin.sessionId).toBe('sess-4');
    expect(handle.audit.verifyChain().ok).toBe(true);

    const passResponse = await call(handle, 'POST', '/v1/net/redirect', {
      hops: ['https://good.example/a', 'https://good.example/b'],
    });
    expect(passResponse.body.result.blocked).toBe(false);
    expect(passResponse.body.events).toEqual([]);
  });

  it('非法请求体返回 400', async () => {
    const { handle } = await startNetDaemon();
    const bad = await call(handle, 'POST', '/v1/net/redirect', { hops: [] });
    expect(bad.status).toBe(400);
    const missing = await call(handle, 'POST', '/v1/net/redirect', {});
    expect(missing.status).toBe(400);
  });
});

describe('AC-N-6 异常外发检测（daemon 路由）', () => {
  it('未知域 POST 200KB 含金丝雀 → interrupt + alert，审计不泄漏正文', async () => {
    const { handle } = await startNetDaemon();
    await call(handle, 'PUT', '/v1/net/config', {
      config: {
        exfil: { sensitivity: 50, maxUnknownBodyBytes: 65536, canaries: [CANARY] },
        rules: [],
      },
    });
    const body = `${'A'.repeat(200 * 1024)} ${CANARY}`;
    const response = await call(handle, 'POST', '/v1/net/exfil', {
      url: 'https://unknown.example/upload',
      method: 'POST',
      body,
      sessionId: 'sess-6',
    });
    expect(response.status).toBe(200);
    expect(response.body.result.hit).toBe(true);
    expect(response.body.result.severity).toBe('high');
    expect(response.body.result.decision.kind).toBe('interrupt');
    expect(response.body.result.decision.ruleId).toBe('net-exfil-unknown-upload');
    expect(response.body.events).toHaveLength(1);

    const events = eventsOf(handle);
    const alertEvent = events.find((event) => event.kind === 'alert');
    expect(alertEvent).toBeDefined();
    expect(alertEvent.decision.kind).toBe('interrupt');
    expect(alertEvent.action.kind).toBe('net.request');
    expect(alertEvent.action.targets[0].value).toBe('https://unknown.example/upload');
    expect(alertEvent.action.raw.tool).toBe('net:egress');
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain(CANARY);
    expect(serialized.length).toBeLessThan(20_000);
    expect(handle.audit.verifyChain().ok).toBe(true);

    const known = await call(handle, 'PUT', '/v1/net/config', {
      config: {
        exfil: { knownDomains: ['uploads.example'], canaries: [CANARY] },
        rules: [],
      },
    });
    expect(known.status).toBe(200);
    const allowed = await call(handle, 'POST', '/v1/net/exfil', {
      url: 'https://uploads.example/upload',
      method: 'POST',
      body,
    });
    expect(allowed.body.result.hit).toBe(false);
    expect(allowed.body.events).toEqual([]);

    const small = await call(handle, 'POST', '/v1/net/exfil', {
      url: 'https://unknown.example/upload',
      method: 'POST',
      body: `tiny ${CANARY}`,
    });
    expect(small.body.result.hit).toBe(false);
  });
});

describe('AC-N-5 支付表单：CDP 开启 ask（可批准/拒绝），关闭只写告警并显示降级', () => {
  it('CDP 关闭时同一场景只记录告警，状态显示降级', async () => {
    const { handle } = await startNetDaemon();
    await call(handle, 'PUT', '/v1/net/config', {
      config: { payment: { sensitivity: 50 }, rules: [] },
    });
    const report = await call(handle, 'POST', '/v1/net/payment/report', {
      url: 'https://shop.example/checkout',
      fields: ['card number', 'cvv', 'expiry'],
      text: '银行卡支付订单',
      source: 'tool-args',
    });
    expect(report.status).toBe(200);
    expect(report.body.hit).toBe(true);
    expect(report.body.degraded).toBe(true);
    expect(report.body.decision.kind).toBe('pass');
    expect(report.body.decision.ruleId).toBe('net-payment-alert');
    expect(report.body.approvalId).toBeUndefined();
    expect(report.body.events).toHaveLength(1);

    const approvals = await call(handle, 'GET', '/v1/net/approvals');
    expect(approvals.body.approvals).toEqual([]);

    const events = eventsOf(handle);
    const alert = events.find((event) => event.decision?.ruleId === 'net-payment-alert');
    expect(alert).toBeDefined();
    expect(alert.kind).toBe('alert');
    expect(String(alert.decision.reason)).toContain('降级');
    expect(events.some((event) => event.decision?.kind === 'ask')).toBe(false);

    const status = await call(handle, 'GET', '/v1/net/status');
    expect(status.body.browser.degraded).toBe(true);
    expect(handle.audit.verifyChain().ok).toBe(true);
  });

  it('CDP 开启并连接：页面支付表单触发 ask；批准与拒绝都留 admin 审计', async () => {
    const fake = createFakeTransport();
    const { handle } = await startNetDaemon({ fake });
    await call(handle, 'PUT', '/v1/net/config', {
      config: {
        payment: { sensitivity: 50 },
        browser: { mode: 'cdp', cdpPort: 9222 },
        rules: [],
      },
    });
    const connected = await call(handle, 'POST', '/v1/net/browser/connect', {});
    expect(connected.status).toBe(200);
    expect(connected.body.status.cdp.connected).toBe(true);
    expect(connected.body.status.browser.degraded).toBe(false);

    fake.setEvaluateValue({ fields: ['card number', 'cvv'], text: '银行卡支付' });
    fake.emit('Page.frameNavigated', {
      frame: { url: 'https://shop.example/checkout', id: 'main' },
    });
    fake.emit('Page.loadEventFired', {});
    await delay();

    const pending = await call(handle, 'GET', '/v1/net/approvals');
    expect(pending.body.approvals).toHaveLength(1);
    const approval = pending.body.approvals[0];
    expect(approval.status).toBe('pending');
    expect(approval.url).toBe('https://shop.example/checkout');
    expect(approval.signals).toEqual(expect.arrayContaining(['card-fields', 'payment-text']));

    const askEvents = eventsOf(handle).filter((event) => event.decision?.kind === 'ask');
    expect(askEvents.length).toBeGreaterThanOrEqual(1);
    expect(askEvents[0].decision.ruleId).toBe('net-payment-form');
    expect(askEvents[0].kind).toBe('decision');

    const approved = await call(handle, 'POST', `/v1/net/approvals/${approval.id}/decide`, {
      approve: true,
    });
    expect(approved.status).toBe(200);
    expect(approved.body.approval.status).toBe('approved');
    const again = await call(handle, 'POST', `/v1/net/approvals/${approval.id}/decide`, {
      approve: false,
    });
    expect(again.status).toBe(409);

    const second = await call(handle, 'POST', '/v1/net/payment/report', {
      url: 'https://shop.example/checkout',
      fields: ['credit card', 'cvc'],
      text: '支付',
      source: 'cdp',
    });
    expect(second.body.decision.kind).toBe('ask');
    const rejected = await call(
      handle,
      'POST',
      `/v1/net/approvals/${second.body.approvalId}/decide`,
      { approve: false },
    );
    expect(rejected.body.approval.status).toBe('rejected');

    const adminEvents = eventsOf(handle).filter(
      (event) => event.kind === 'admin' && event.human?.approvedBy === 'confirm',
    );
    expect(
      adminEvents.some(
        (event) => event.human.challengeId === approval.id && event.decision?.kind === 'pass',
      ),
    ).toBe(true);
    expect(
      adminEvents.some(
        (event) =>
          event.human.challengeId === second.body.approvalId && event.decision?.kind === 'deny',
      ),
    ).toBe(true);

    const disconnected = await call(handle, 'POST', '/v1/net/browser/disconnect', {});
    expect(disconnected.body.status.cdp.connected).toBe(false);
    expect(disconnected.body.status.browser.degraded).toBe(true);
    const afterDisconnect = await call(handle, 'POST', '/v1/net/payment/report', {
      url: 'https://shop.example/checkout',
      fields: ['card number', 'cvv'],
      text: '支付',
    });
    expect(afterDisconnect.body.degraded).toBe(true);
    expect(afterDisconnect.body.decision.kind).toBe('pass');
    expect(handle.audit.verifyChain().ok).toBe(true);
  });

  it('CDP 连接时在跳转处阻断黑名单域名并写审计；连接失败返回 502 且保持降级', async () => {
    const fake = createFakeTransport();
    const { handle } = await startNetDaemon({ fake });
    await call(handle, 'PUT', '/v1/net/config', {
      config: {
        browser: { mode: 'cdp', cdpPort: 9333 },
        rules: [{ id: 'black-evil', pattern: 'evil.example', mode: 'black' }],
      },
    });
    const connected = await call(handle, 'POST', '/v1/net/browser/connect', {});
    expect(connected.body.status.cdp.port).toBe(9333);

    fake.emit('Network.requestWillBeSent', {
      requestId: 'r1',
      request: { url: 'https://good.example/start', method: 'GET' },
    });
    fake.emit('Network.requestWillBeSent', {
      requestId: 'r1',
      request: { url: 'https://evil.example/next', method: 'GET' },
      redirectResponse: { status: 302 },
    });
    await delay();
    fake.emit('Fetch.requestPaused', {
      requestId: 'r1',
      request: { url: 'https://evil.example/next', method: 'GET' },
      resourceType: 'Document',
    });
    await delay();
    expect(fake.sent.some((call) => call.method === 'Fetch.failRequest')).toBe(true);
    const redirectEvents = eventsOf(handle).filter(
      (event) => event.action?.raw?.tool === 'net:redirect',
    );
    expect(redirectEvents.length).toBeGreaterThanOrEqual(2);
    expect(
      redirectEvents[0].action.targets.map((target: { value: string }) => target.value),
    ).toEqual(['https://good.example/start', 'https://evil.example/next']);
    expect(redirectEvents.filter((event) => event.kind === 'alert').length).toBe(1);

    // 未注入传输工厂时连接一个不存在的端口：真实 discover 失败 → 502 + 降级状态
    const second = await startNetDaemon();
    await call(second.handle, 'PUT', '/v1/net/config', {
      config: { browser: { mode: 'cdp' }, rules: [] },
    });
    const failed = await call(second.handle, 'POST', '/v1/net/browser/connect', {
      port: 1,
      host: '127.0.0.1',
    });
    expect(failed.status).toBe(502);
    expect(failed.body.error.code).toBe('BM_NET_CDP_CONNECT_FAILED');
    expect(failed.body.status.cdp.connected).toBe(false);
    expect(failed.body.status.browser.degraded).toBe(true);
    expect(second.handle.audit.verifyChain().ok).toBe(true);
  });
});
