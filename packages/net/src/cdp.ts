/**
 * 浏览器 CDP 桥（可选增强，§6.2.2）：连接浏览器远程调试端口，订阅网络/导航事件，
 * 对请求做跳转前拦截（Fetch.requestPaused）并识别页面支付表单。
 * 未连接/CDP 关闭时由调用方回落为参数级判定 + 事后告警（见 browserDegradation）。
 */

export interface CdpTransport {
  /** 发送 CDP 命令，resolve 为 message.result。 */
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  onEvent(handler: (method: string, params: unknown) => void): void;
  onClose?(handler: (reason: string) => void): void;
  close(): void;
  readonly targetUrl?: string;
}

export interface CdpRequestInfo {
  readonly requestId: string;
  readonly url: string;
  readonly method: string;
  readonly postData?: string;
  readonly sizeBytes?: number;
  readonly redirectChain: readonly string[];
  readonly resourceType?: string;
  readonly viaFetch?: boolean;
}

export interface CdpPaymentFormInfo {
  readonly url: string;
  readonly fields: readonly string[];
  readonly text: string;
}

export interface CdpNavigationInfo {
  readonly url: string;
  readonly frameId?: string;
}

export interface CdpBridgeHandlers {
  readonly onRequest?: (info: CdpRequestInfo) => void;
  readonly onNavigation?: (info: CdpNavigationInfo) => void;
  readonly onPaymentForm?: (info: CdpPaymentFormInfo) => void;
  readonly onDisconnected?: (reason: string) => void;
  readonly onError?: (message: string) => void;
}

/** 返回 true 表示阻断该请求。 */
export type CdpInterceptor = (info: CdpRequestInfo) => boolean | Promise<boolean>;

export interface CdpBridgeOptions {
  readonly transport: CdpTransport;
  readonly handlers?: CdpBridgeHandlers;
  readonly interceptor?: CdpInterceptor;
  /** 是否在 Page.loadEventFired 后探测支付表单（默认 true）。 */
  readonly probePaymentOnLoad?: boolean;
}

/** 在页面上下文收集支付相关表单字段与文本（不读取用户输入的值）。 */
export const PAYMENT_PROBE_EXPRESSION = `(() => {
  const fields = [];
  const nodes = document.querySelectorAll('input, select, textarea');
  for (const el of nodes) {
    const attrs = [
      el.getAttribute('name'),
      el.getAttribute('id'),
      el.getAttribute('placeholder'),
      el.getAttribute('autocomplete'),
      el.getAttribute('aria-label'),
      el.getAttribute('type'),
    ].filter((item) => typeof item === 'string' && item !== '');
    if (attrs.length > 0) fields.push(attrs.join(' '));
  }
  const text = (document.body && document.body.innerText ? document.body.innerText : '').slice(0, 2000);
  return JSON.stringify({ fields: fields.slice(0, 60), text });
})()`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function byteLength(value: string | undefined): number {
  if (value === undefined) return 0;
  return new TextEncoder().encode(value).length;
}

function parseSize(
  request: Record<string, unknown>,
  postData: string | undefined,
): number | undefined {
  if (postData !== undefined) return byteLength(postData);
  const headers = request.headers;
  if (isRecord(headers)) {
    for (const [name, value] of Object.entries(headers)) {
      if (name.toLowerCase() === 'content-length' && typeof value === 'string') {
        const parsed = Number(value);
        if (Number.isFinite(parsed) && parsed >= 0) return Math.round(parsed);
      }
    }
  }
  return undefined;
}

function extractEvaluateValue(response: unknown): unknown {
  if (!isRecord(response)) return undefined;
  const direct = response.result;
  if (isRecord(direct) && 'value' in direct) return direct.value;
  if (isRecord(direct) && isRecord(direct.result) && 'value' in direct.result) {
    return direct.result.value;
  }
  return undefined;
}

export class CdpBridge {
  private readonly transport: CdpTransport;
  private readonly handlers: CdpBridgeHandlers;
  private readonly interceptor: CdpInterceptor | undefined;
  private readonly probeOnLoad: boolean;
  private readonly chains = new Map<string, string[]>();
  private connectedFlag = false;
  private currentUrl = '';
  private currentFrameId: string | undefined;

  constructor(options: CdpBridgeOptions) {
    this.transport = options.transport;
    this.handlers = options.handlers ?? {};
    this.interceptor = options.interceptor;
    this.probeOnLoad = options.probePaymentOnLoad !== false;
  }

  get connected(): boolean {
    return this.connectedFlag;
  }

  get url(): string {
    return this.currentUrl;
  }

  async connect(): Promise<void> {
    this.transport.onEvent((method, params) => {
      this.handleEvent(method, params);
    });
    this.transport.onClose?.((reason) => {
      if (this.connectedFlag) {
        this.connectedFlag = false;
        this.handlers.onDisconnected?.(reason);
      }
    });
    await this.transport.send('Network.enable', {});
    await this.transport.send('Page.enable', {});
    await this.transport.send('Runtime.enable', {});
    if (this.interceptor !== undefined) {
      await this.transport.send('Fetch.enable', {
        patterns: [{ urlPattern: '*', requestStage: 'Request' }],
      });
    }
    this.connectedFlag = true;
  }

  async disconnect(): Promise<void> {
    this.connectedFlag = false;
    this.chains.clear();
    try {
      this.transport.close();
    } catch {
      // ignore
    }
  }

  private recordChain(requestId: string, url: string): string[] {
    const existing = this.chains.get(requestId) ?? [];
    const last = existing[existing.length - 1];
    const chain = last === url ? [...existing] : [...existing, url];
    if (this.chains.size >= 128 && !this.chains.has(requestId)) {
      const oldest = this.chains.keys().next().value;
      if (typeof oldest === 'string') this.chains.delete(oldest);
    }
    this.chains.set(requestId, chain);
    return chain;
  }

  private buildRequestInfo(
    requestId: string,
    request: Record<string, unknown>,
    resourceType: string | undefined,
    viaFetch: boolean,
  ): CdpRequestInfo | undefined {
    const url = typeof request.url === 'string' ? request.url : undefined;
    if (url === undefined || url === '') return undefined;
    const method =
      typeof request.method === 'string' && request.method !== '' ? request.method : 'GET';
    const postData = typeof request.postData === 'string' ? request.postData : undefined;
    const chain = this.recordChain(requestId, url);
    const sizeBytes = parseSize(request, postData);
    return {
      requestId,
      url,
      method,
      ...(postData === undefined ? {} : { postData }),
      ...(sizeBytes === undefined ? {} : { sizeBytes }),
      redirectChain: chain,
      ...(resourceType === undefined ? {} : { resourceType }),
      ...(viaFetch ? { viaFetch: true } : {}),
    };
  }

  /** 公开供测试与自定义传输层直接注入 CDP 事件。 */
  handleEvent(method: string, params: unknown): void {
    const payload = isRecord(params) ? params : {};
    switch (method) {
      case 'Network.requestWillBeSent': {
        const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
        const request = isRecord(payload.request) ? payload.request : {};
        if (requestId === '') return;
        const info = this.buildRequestInfo(
          requestId,
          request,
          typeof payload.type === 'string' ? payload.type : undefined,
          false,
        );
        if (info !== undefined) this.handlers.onRequest?.(info);
        return;
      }
      case 'Network.loadingFinished':
      case 'Network.loadingFailed': {
        const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
        if (requestId !== '') this.chains.delete(requestId);
        return;
      }
      case 'Page.frameNavigated': {
        const frame = isRecord(payload.frame) ? payload.frame : {};
        const url = typeof frame.url === 'string' ? frame.url : '';
        if (url !== '') this.currentUrl = url;
        if (typeof frame.id === 'string') this.currentFrameId = frame.id;
        if (url !== '') {
          this.handlers.onNavigation?.({
            url,
            ...(this.currentFrameId === undefined ? {} : { frameId: this.currentFrameId }),
          });
        }
        return;
      }
      case 'Page.loadEventFired': {
        if (this.probeOnLoad) {
          void this.probePayment().catch((error: unknown) => {
            this.handlers.onError?.(`支付表单探测失败：${errorMessage(error)}`);
          });
        }
        return;
      }
      case 'Fetch.requestPaused': {
        const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
        const request = isRecord(payload.request) ? payload.request : {};
        if (requestId === '') return;
        const info = this.buildRequestInfo(
          requestId,
          request,
          typeof payload.resourceType === 'string' ? payload.resourceType : undefined,
          true,
        );
        if (info === undefined) {
          void this.continueRequest(requestId);
          return;
        }
        const interceptor = this.interceptor;
        if (interceptor === undefined) {
          void this.continueRequest(requestId);
          return;
        }
        void (async () => {
          try {
            const block = await interceptor(info);
            if (block) {
              await this.transport.send('Fetch.failRequest', {
                requestId,
                errorReason: 'BlockedByClient',
              });
            } else {
              await this.continueRequest(requestId);
            }
          } catch (error) {
            this.handlers.onError?.(`拦截请求失败：${errorMessage(error)}`);
            await this.continueRequest(requestId);
          }
        })();
        return;
      }
      default:
        return;
    }
  }

  private async continueRequest(requestId: string): Promise<void> {
    try {
      await this.transport.send('Fetch.continueRequest', { requestId });
    } catch (error) {
      this.handlers.onError?.(`放行请求失败：${errorMessage(error)}`);
    }
  }

  async probePayment(): Promise<void> {
    const response = await this.transport.send('Runtime.evaluate', {
      expression: PAYMENT_PROBE_EXPRESSION,
      returnByValue: true,
      awaitPromise: false,
    });
    const value = extractEvaluateValue(response);
    if (typeof value !== 'string') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      return;
    }
    if (!isRecord(parsed)) return;
    const fields = Array.isArray(parsed.fields)
      ? parsed.fields.filter((item): item is string => typeof item === 'string')
      : [];
    const text = typeof parsed.text === 'string' ? parsed.text : '';
    if (fields.length === 0 && text === '') return;
    this.handlers.onPaymentForm?.({ url: this.currentUrl, fields, text });
  }
}

export interface CdpPageTarget {
  readonly id?: string;
  readonly title?: string;
  readonly url: string;
  readonly webSocketDebuggerUrl: string;
}

/** 通过 /json/list 发现浏览器页面目标（仅用于本机 CDP 端口）。 */
export async function discoverCdpTargets(
  host: string,
  port: number,
  timeoutMs = 1500,
): Promise<CdpPageTarget[]> {
  const response = await fetch(`http://${host}:${port}/json/list`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`CDP /json/list 返回 HTTP ${response.status}`);
  }
  const raw = (await response.json()) as unknown;
  if (!Array.isArray(raw)) throw new Error('CDP /json/list 返回不是数组');
  const targets: CdpPageTarget[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (item.type !== 'page') continue;
    const url = typeof item.url === 'string' ? item.url : '';
    const ws = typeof item.webSocketDebuggerUrl === 'string' ? item.webSocketDebuggerUrl : '';
    if (ws === '') continue;
    targets.push({
      url,
      webSocketDebuggerUrl: ws,
      ...(typeof item.id === 'string' ? { id: item.id } : {}),
      ...(typeof item.title === 'string' ? { title: item.title } : {}),
    });
  }
  return targets;
}

interface MinimalWebSocket {
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
}

type MinimalWebSocketCtor = new (url: string) => MinimalWebSocket;

interface PendingCall {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export interface WebSocketTransportOptions {
  readonly timeoutMs?: number;
}

/** 用 Node 24 的全局 WebSocket 连接页面级 CDP WebSocket。 */
export function createWebSocketCdpTransport(
  webSocketDebuggerUrl: string,
  targetUrl?: string,
  options: WebSocketTransportOptions = {},
): CdpTransport {
  const ctor = (globalThis as unknown as { WebSocket?: MinimalWebSocketCtor }).WebSocket;
  if (ctor === undefined) {
    throw new Error('当前 Node 运行时缺少全局 WebSocket，无法连接浏览器 CDP');
  }
  const socket = new ctor(webSocketDebuggerUrl);
  const pending = new Map<number, PendingCall>();
  let nextId = 1;
  let eventHandler: ((method: string, params: unknown) => void) | undefined;
  let closeHandler: ((reason: string) => void) | undefined;
  let closed = false;
  const timeoutMs = options.timeoutMs ?? 10_000;

  const opened = new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve());
    socket.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')));
  });
  opened.catch(() => {
    // 由 send 的调用方感知错误。
  });
  const failPending = (reason: string): void => {
    for (const [id, call] of pending) {
      clearTimeout(call.timer);
      pending.delete(id);
      call.reject(new Error(reason));
    }
  };
  socket.addEventListener('message', (event) => {
    const data = (event as { data?: unknown }).data;
    if (typeof data !== 'string') return;
    let message: unknown;
    try {
      message = JSON.parse(data) as unknown;
    } catch {
      return;
    }
    if (!isRecord(message)) return;
    if (typeof message.id === 'number') {
      const call = pending.get(message.id);
      if (call === undefined) return;
      pending.delete(message.id);
      clearTimeout(call.timer);
      if (isRecord(message.error)) {
        call.reject(new Error(String(message.error.message ?? 'CDP 命令失败')));
      } else {
        call.resolve(message.result);
      }
      return;
    }
    if (typeof message.method === 'string') {
      eventHandler?.(message.method, message.params);
    }
  });
  socket.addEventListener('close', () => {
    if (closed) return;
    closed = true;
    failPending('CDP 连接已关闭');
    closeHandler?.('CDP 连接已关闭');
  });

  return {
    targetUrl,
    send(method, params) {
      return new Promise((resolve, reject) => {
        const id = nextId;
        nextId += 1;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`CDP 命令超时：${method}`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        opened
          .then(() => {
            socket.send(JSON.stringify({ id, method, params: params ?? {} }));
          })
          .catch((error: unknown) => {
            const call = pending.get(id);
            if (call !== undefined) {
              pending.delete(id);
              clearTimeout(call.timer);
            }
            reject(error instanceof Error ? error : new Error(String(error)));
          });
      });
    },
    onEvent(handler) {
      eventHandler = handler;
    },
    onClose(handler) {
      closeHandler = handler;
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        socket.close();
      } catch {
        // ignore
      }
      failPending('CDP 连接已关闭');
    },
  };
}
