import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NormalizedAction, PolicySnapshot } from '@boundary-manager/core';
import { compileNetPolicy, normalizeNetPolicy, validateNetPolicy } from './config.js';
import type {
  NetPolicyConfig,
  NormalizedNetPolicy,
  NormalizedUrlRule,
  UrlRuleConfig,
} from './types.js';
import {
  DEFAULT_EXFIL_RULE_ID,
  DEFAULT_PAYMENT_RULE_ID,
  NET_BLOCKED_SCHEME_RULE_ID,
  NET_INVALID_URL_RULE_ID,
  NET_PAYMENT_ALERT_RULE_ID,
  NetConfigError,
} from './types.js';
import { classifyNetTarget, compilePathRulePattern, NetUrlError } from './url.js';
import {
  evaluateNormalizedNetUrl,
  parseNetCompiledRules,
  type ParsedNetPolicy,
} from './rule-module.js';
import { detectExfil, detectPayment, type ExfilDetectionResult } from './detect.js';
import {
  buildRedirectAuditDrafts,
  evaluateRedirectChain,
  redirectChainDigestMaterial,
  type NetAuditDraft,
  type RedirectChainEvaluation,
} from './redirect.js';
import { browserDegradation, type BrowserDegradationStatus } from './browser.js';
import {
  CdpBridge,
  createWebSocketCdpTransport,
  discoverCdpTargets,
  type CdpBridgeHandlers,
  type CdpPaymentFormInfo,
  type CdpRequestInfo,
  type CdpTransport,
} from './cdp.js';

export type { NetAuditDraft };
export {
  CdpBridge,
  PAYMENT_PROBE_EXPRESSION,
  createWebSocketCdpTransport,
  discoverCdpTargets,
} from './cdp.js';
export type {
  CdpBridgeHandlers,
  CdpBridgeOptions,
  CdpInterceptor,
  CdpNavigationInfo,
  CdpPageTarget,
  CdpPaymentFormInfo,
  CdpRequestInfo,
  CdpTransport,
  WebSocketTransportOptions,
} from './cdp.js';

export interface NetAuditSink {
  appendEvent(draft: NetAuditDraft): {
    readonly id: string;
    readonly seq: number;
    readonly hash: string;
  };
}

export interface NetRouteRequest {
  readonly method: string;
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
  readonly query: { get(name: string): string | null };
  readonly headers: unknown;
  readonly body: unknown;
}

export interface NetRouteResponse {
  readonly status?: number;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

export type NetRouteHandler = (
  req: NetRouteRequest,
) => NetRouteResponse | Promise<NetRouteResponse>;

export interface NetRouteSpec {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly path: string;
  readonly handler: NetRouteHandler;
  readonly auth?: boolean;
}

export interface NetRouterLike {
  add(route: NetRouteSpec): void;
}

export interface NetSnapshotsLike {
  getActive(): PolicySnapshot | undefined;
}

export interface NetDaemonContextLike {
  readonly dataDir: string;
  readonly audit: NetAuditSink;
  readonly router: NetRouterLike;
  readonly snapshots?: NetSnapshotsLike;
  readonly log?: (
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    meta?: Record<string, unknown>,
  ) => void;
}

export interface NetDaemonModuleLike {
  readonly id: 'net';
  register(context: NetDaemonContextLike): void | Promise<void>;
  dispose?(): void | Promise<void>;
}

export interface NetDaemonModuleOptions {
  /** 默认 <dataDir>/net-policy.json。 */
  readonly configPath?: string;
  /** 测试注入：用自定义 CDP 传输替代真实 WebSocket。 */
  readonly transportFactory?: (target: {
    readonly host: string;
    readonly port: number;
  }) => CdpTransport | Promise<CdpTransport>;
  readonly now?: () => Date;
}

export interface NetPaymentApproval {
  readonly id: string;
  readonly createdAt: string;
  readonly url?: string;
  readonly signals: readonly string[];
  readonly reason: string;
  readonly status: 'pending' | 'approved' | 'rejected';
  readonly decidedAt?: string;
}

interface MutableApproval {
  readonly id: string;
  readonly createdAt: string;
  readonly url?: string;
  readonly signals: readonly string[];
  readonly reason: string;
  status: 'pending' | 'approved' | 'rejected';
  decidedAt?: string;
}

class NetRouteError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'NetRouteError';
    this.status = status;
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function requireRecord(value: unknown, message: string): Record<string, unknown> {
  if (!isRecord(value)) throw new NetRouteError(400, 'BM_INVALID_REQUEST', message);
  return value;
}

function requireString(
  value: unknown,
  field: string,
  options: { allowEmpty?: boolean } = {},
): string {
  if (typeof value !== 'string' || (options.allowEmpty !== true && value.trim() === '')) {
    throw new NetRouteError(400, 'BM_INVALID_REQUEST', `${field} 必须是非空字符串`);
  }
  return value;
}

function optionalStringArray(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new NetRouteError(400, 'BM_INVALID_REQUEST', `${field} 必须是字符串数组`);
  }
  return value as string[];
}

function normalizedToConfig(policy: NormalizedNetPolicy): NetPolicyConfig {
  return {
    mode: policy.mode,
    rules: policy.rules.map((rule) => ({
      id: rule.id,
      pattern: rule.pattern,
      mode: rule.mode,
      kind: rule.kind,
      ...(rule.flags === undefined ? {} : { flags: rule.flags }),
      tags: [...rule.tags],
      enabled: rule.enabled,
      ...(rule.note === undefined ? {} : { note: rule.note }),
    })),
    payment: {
      sensitivity: policy.payment.sensitivity,
      providerDomains: [...policy.payment.providerDomains],
    },
    exfil: {
      sensitivity: policy.exfil.sensitivity,
      maxUnknownBodyBytes: policy.exfil.maxUnknownBodyBytes,
      canaries: [...policy.exfil.canaries],
      knownDomains: [...policy.exfil.knownDomains],
    },
    browser: { ...policy.browser },
    redirects: { ...policy.redirects },
  };
}

function whiteRuleHostPatterns(policy: NormalizedNetPolicy): string[] {
  const patterns: string[] = [];
  for (const rule of policy.rules) {
    if (!rule.enabled || rule.mode !== 'white') continue;
    if (rule.kind === 'host') {
      patterns.push(rule.normalizedPattern);
    } else if (rule.kind === 'path') {
      try {
        patterns.push(compilePathRulePattern(rule.pattern).host.pattern);
      } catch {
        // 配置已校验；忽略无法提取的条目。
      }
    }
  }
  return patterns;
}

function publicApproval(approval: MutableApproval): NetPaymentApproval {
  return {
    id: approval.id,
    createdAt: approval.createdAt,
    ...(approval.url === undefined ? {} : { url: approval.url }),
    signals: [...approval.signals],
    reason: approval.reason,
    status: approval.status,
    ...(approval.decidedAt === undefined ? {} : { decidedAt: approval.decidedAt }),
  };
}

function parseRuleBody(body: Record<string, unknown>): UrlRuleConfig {
  const pattern = requireString(body.pattern, 'pattern');
  const record: Record<string, unknown> = { pattern };
  if (body.id !== undefined) record.id = requireString(body.id, 'id');
  if (body.kind !== undefined) record.kind = body.kind;
  if (body.mode !== undefined) record.mode = body.mode;
  if (body.flags !== undefined) record.flags = body.flags;
  if (body.tags !== undefined) record.tags = body.tags;
  if (body.enabled !== undefined) record.enabled = body.enabled;
  if (body.note !== undefined) record.note = body.note;
  return record as unknown as UrlRuleConfig;
}

function serializeExfilResult(result: ExfilDetectionResult): Record<string, unknown> {
  return {
    hit: result.hit,
    severity: result.severity,
    signals: result.signals,
    unknownDomain: result.unknownDomain,
    mutating: result.mutating,
    ...(result.host === undefined ? {} : { host: result.host }),
    ...(result.canonical === undefined ? {} : { canonical: result.canonical }),
    ...(result.sizeBytes === undefined ? {} : { sizeBytes: result.sizeBytes }),
    effectiveThresholdBytes: result.effectiveThresholdBytes,
    ...(result.bodyDigest === undefined ? {} : { bodyDigest: result.bodyDigest }),
    ...(result.decision === undefined ? {} : { decision: result.decision }),
    ...(result.reason === undefined ? {} : { reason: result.reason }),
  };
}

function serializeRedirectResult(evaluation: RedirectChainEvaluation): Record<string, unknown> {
  return {
    decision: evaluation.decision,
    blocked: evaluation.blocked,
    ...(evaluation.blockedIndex === undefined ? {} : { blockedIndex: evaluation.blockedIndex }),
    ...(evaluation.ruleId === undefined ? {} : { ruleId: evaluation.ruleId }),
    reason: evaluation.reason,
    original: evaluation.original,
    intermediates: evaluation.intermediates,
    final: evaluation.final,
    hops: evaluation.hops.map((hop) => hop.canonical ?? hop.raw),
    maxHops: evaluation.maxHops,
  };
}

/**
 * 创建网络守护进程模块（id='net'）：
 * - URL 名单 / 支付 / 外发配置的 CRUD 与持久化（<dataDir>/net-policy.json）
 * - 重定向链逐跳校验 + 审计
 * - 异常外发检测（金丝雀/密钥正则 + 体积 + 未知域）→ interrupt + 告警
 * - 支付表单检测：CDP 已连接 → ask 审批队列；CDP 关闭/未连接 → 只写告警（降级）
 * - 可选 CDP 桥：连接浏览器调试端口，在跳转处阻断请求并探测支付表单
 */
export function createNetDaemonModule(options: NetDaemonModuleOptions = {}): NetDaemonModuleLike {
  let context: NetDaemonContextLike | undefined;
  let configPath = '';
  let config: NormalizedNetPolicy = normalizeNetPolicy(undefined);
  let parsed: ParsedNetPolicy = parseNetCompiledRules([]);
  let bridge: CdpBridge | undefined;
  let bridgeConnected = false;
  let bridgeError: string | undefined;
  let bridgeTarget: { readonly host: string; readonly port: number } | undefined;
  const approvals = new Map<string, MutableApproval>();
  const recordedKeys = new Set<string>();

  const now = (): Date => (options.now === undefined ? new Date() : options.now());
  const log = (
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    meta?: Record<string, unknown>,
  ): void => {
    context?.log?.(level, message, meta);
  };
  const makeId = (prefix: string): string => `${prefix}-${randomUUID()}`;

  const markRecorded = (key: string): boolean => {
    if (recordedKeys.has(key)) return false;
    if (recordedKeys.size >= 512) recordedKeys.clear();
    recordedKeys.add(key);
    return true;
  };

  const appendAudit = (draft: NetAuditDraft): { id: string; seq: number; hash: string } => {
    if (context === undefined) throw new NetRouteError(503, 'BM_NET_NOT_READY', 'net 模块尚未注册');
    const event = context.audit.appendEvent(draft);
    return { id: event.id, seq: event.seq, hash: event.hash };
  };

  const appendAdmin = (reason: string): { id: string; seq: number; hash: string } =>
    appendAudit({
      id: makeId('net-admin'),
      ts: now().toISOString(),
      kind: 'admin',
      decision: { kind: 'pass', ruleId: 'net-config', reason },
    });

  const buildAuditAction = (
    kind: 'net.navigate' | 'net.request',
    url: string | undefined,
    tool: string,
    material: string,
    sessionId: string,
  ): NormalizedAction | undefined => {
    if (url === undefined || url.trim() === '') return undefined;
    return {
      kind,
      targets: [{ type: 'url', value: url.trim() }],
      confidence: 'inferred',
      raw: { tool, argsDigest: `sha256:${sha256Hex(material)}` },
      origin: { sessionId },
    };
  };

  const applyConfig = (next: NormalizedNetPolicy): void => {
    config = next;
    parsed = parseNetCompiledRules(compileNetPolicy(next).rules);
  };

  const setConfig = (
    next: NetPolicyConfig,
    persistOptions: { readonly preserveCanaries?: boolean } = {},
  ): NormalizedNetPolicy => {
    let candidate = next;
    if (persistOptions.preserveCanaries === true && next.exfil?.canaries === undefined) {
      candidate = {
        ...next,
        exfil: { ...(next.exfil ?? {}), canaries: [...config.exfil.canaries] },
      };
    }
    const normalized = normalizeNetPolicy(candidate);
    applyConfig(normalized);
    if (context !== undefined) {
      mkdirSync(context.dataDir, { recursive: true });
      writeFileSync(configPath, `${JSON.stringify(normalizedToConfig(normalized), null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
    }
    return normalized;
  };

  const loadConfig = (): NormalizedNetPolicy => {
    if (configPath === '' || !existsSync(configPath)) return normalizeNetPolicy(undefined);
    try {
      const raw = JSON.parse(readFileSync(configPath, 'utf8')) as unknown;
      const issues = validateNetPolicy(raw);
      if (issues.length > 0) {
        log('warn', 'net 配置文件校验失败，使用默认配置', { issues: issues.length });
        return normalizeNetPolicy(undefined);
      }
      return normalizeNetPolicy(raw as NetPolicyConfig);
    } catch (error) {
      log('warn', 'net 配置文件无法读取，使用默认配置', { error: errorMessage(error) });
      return normalizeNetPolicy(undefined);
    }
  };

  const publicConfig = (): NetPolicyConfig => normalizedToConfig(config);

  const summarizePendingApprovals = (): number => {
    let pending = 0;
    for (const approval of approvals.values()) {
      if (approval.status === 'pending') pending += 1;
    }
    return pending;
  };

  const buildStatus = (): Record<string, unknown> => {
    const degradation: BrowserDegradationStatus = browserDegradation(config.browser, {
      connected: bridgeConnected,
    });
    return {
      ok: true,
      module: 'net',
      listMode: config.mode,
      rules: {
        total: config.rules.length,
        enabled: config.rules.filter((rule) => rule.enabled).length,
        black: config.rules.filter((rule) => rule.mode === 'black').length,
        white: config.rules.filter((rule) => rule.mode === 'white').length,
      },
      browser: { ...degradation },
      cdp: {
        connected: bridgeConnected,
        ...(bridgeTarget === undefined ? {} : { host: bridgeTarget.host, port: bridgeTarget.port }),
        ...(bridgeError === undefined ? {} : { lastError: bridgeError }),
      },
      approvals: { pending: summarizePendingApprovals() },
      payment: { sensitivity: config.payment.sensitivity },
      exfil: {
        sensitivity: config.exfil.sensitivity,
        maxUnknownBodyBytes: config.exfil.maxUnknownBodyBytes,
        canaryCount: config.exfil.canaries.length,
      },
      configPath,
    };
  };

  const appendBlockedRequestAlert = (
    url: string,
    ruleId: string,
    code: string,
    reason: string,
    sessionId: string,
  ): { id: string; seq: number; hash: string } => {
    const action = buildAuditAction('net.request', url, 'net:cdp-block', url, sessionId);
    return appendAudit({
      id: makeId('net-cdp-block'),
      ts: now().toISOString(),
      kind: 'alert',
      ...(action === undefined ? {} : { action }),
      decision: { kind: 'deny', ruleId, reason: `[${code}] ${reason}` },
    });
  };

  const appendExfilAlert = (
    result: ExfilDetectionResult,
    url: string,
    method: string,
    sessionId: string,
    body?: string,
  ): { id: string; seq: number; hash: string } => {
    const digest = body === undefined ? '' : sha256Hex(body);
    const action = buildAuditAction(
      'net.request',
      url,
      'net:egress',
      `${method.toUpperCase()} ${url} ${digest}`,
      sessionId,
    );
    return appendAudit({
      id: makeId('net-exfil-alert'),
      ts: now().toISOString(),
      kind: 'alert',
      ...(action === undefined ? {} : { action }),
      decision:
        result.decision === undefined
          ? {
              kind: 'interrupt' as const,
              ruleId: DEFAULT_EXFIL_RULE_ID,
              reason: result.reason ?? '异常外发',
            }
          : {
              kind: result.decision.kind,
              ...(result.decision.ruleId === undefined ? {} : { ruleId: result.decision.ruleId }),
              ...(result.decision.reason === undefined ? {} : { reason: result.decision.reason }),
            },
    });
  };

  const recordRedirect = (
    hops: readonly string[],
    sessionId: string,
  ): {
    evaluation: RedirectChainEvaluation;
    events: { id: string; seq: number; hash: string }[];
  } => {
    const evaluation = evaluateRedirectChain(hops, config);
    if (!evaluation.blocked) return { evaluation, events: [] };
    const drafts = buildRedirectAuditDrafts(evaluation, {
      now: now(),
      eventIdPrefix: makeId('net-redirect'),
      argsDigest: `sha256:${sha256Hex(redirectChainDigestMaterial(hops))}`,
      sessionId,
      actionKind: 'net.navigate',
    });
    return { evaluation, events: drafts.map((draft) => appendAudit(draft)) };
  };

  const handlePaymentReport = (input: {
    readonly url?: string;
    readonly fields: readonly string[];
    readonly text: string;
    readonly source?: string;
  }): Record<string, unknown> => {
    const detection = detectPayment(
      {
        ...(input.url === undefined ? {} : { url: input.url }),
        fields: input.fields,
        text: input.text,
        ...(input.source === undefined ? {} : { source: input.source }),
      },
      config.payment,
    );
    const degradation = browserDegradation(config.browser, { connected: bridgeConnected });
    const signals = detection.signals.map((signal) => signal.code);
    if (!detection.hit) {
      return {
        hit: false,
        decision: { kind: 'pass' },
        degraded: degradation.degraded,
        signals,
        score: detection.score,
        threshold: detection.threshold,
        events: [],
      };
    }
    const channelActive = config.browser.mode === 'cdp' && bridgeConnected;
    const action = buildAuditAction(
      'net.navigate',
      input.url,
      'net:payment',
      `${input.url ?? ''}|${input.fields.join('|')}`,
      channelActive ? 'net-cdp' : 'net-payment',
    );
    if (channelActive) {
      const approval: MutableApproval = {
        id: makeId('net-pay'),
        createdAt: now().toISOString(),
        ...(input.url === undefined ? {} : { url: input.url }),
        signals,
        reason: `检测到支付表单（${signals.join('、')}），需要人工确认`,
        status: 'pending',
      };
      approvals.set(approval.id, approval);
      if (approvals.size > 100) {
        for (const [key, value] of approvals) {
          if (approvals.size <= 100) break;
          if (value.status !== 'pending') approvals.delete(key);
        }
      }
      const reason = `检测到支付表单（${signals.join('、')}），按网络规则强制人工确认（ask）；审批 ID ${approval.id}。`;
      const event = appendAudit({
        id: makeId('net-payment-ask'),
        ts: now().toISOString(),
        kind: 'decision',
        ...(action === undefined ? {} : { action }),
        decision: {
          kind: 'ask',
          ruleId: DEFAULT_PAYMENT_RULE_ID,
          reason,
        },
      });
      return {
        hit: true,
        decision: {
          kind: 'ask',
          ruleId: DEFAULT_PAYMENT_RULE_ID,
          code: 'BM_NET_PAYMENT_ASK',
          reason,
        },
        degraded: false,
        approvalId: approval.id,
        signals,
        score: detection.score,
        threshold: detection.threshold,
        events: [event],
      };
    }
    const reason = `浏览器深度监控未启用（降级）：检测到支付表单（${signals.join('、')}），仅记录告警，未发起审批。`;
    const event = appendAudit({
      id: makeId('net-payment-alert'),
      ts: now().toISOString(),
      kind: 'alert',
      ...(action === undefined ? {} : { action }),
      decision: {
        kind: 'pass',
        ruleId: NET_PAYMENT_ALERT_RULE_ID,
        reason,
      },
    });
    return {
      hit: true,
      decision: {
        kind: 'pass',
        ruleId: NET_PAYMENT_ALERT_RULE_ID,
        code: 'BM_NET_PAYMENT_DEGRADED',
        reason,
      },
      degraded: true,
      signals,
      score: detection.score,
      threshold: detection.threshold,
      events: [event],
    };
  };

  const decideApproval = (id: string, approve: boolean): Record<string, unknown> => {
    const approval = approvals.get(id);
    if (approval === undefined) {
      throw new NetRouteError(404, 'BM_NET_APPROVAL_NOT_FOUND', `未找到支付审批：${id}`);
    }
    if (approval.status !== 'pending') {
      throw new NetRouteError(
        409,
        'BM_NET_APPROVAL_DECIDED',
        `审批 ${id} 已有结论：${approval.status}`,
      );
    }
    approval.status = approve ? 'approved' : 'rejected';
    approval.decidedAt = now().toISOString();
    const event = appendAudit({
      id: makeId('net-payment-decision'),
      ts: approval.decidedAt,
      kind: 'admin',
      decision: {
        kind: approve ? 'pass' : 'deny',
        ruleId: DEFAULT_PAYMENT_RULE_ID,
        reason: approve
          ? `人工批准支付表单动作（审批 ${id}）`
          : `人工拒绝支付表单动作（审批 ${id}）`,
      },
      human: { approvedBy: 'confirm', challengeId: id },
    });
    return { approval: publicApproval(approval), event };
  };

  const handleExfil = (input: {
    readonly url: string;
    readonly method: string;
    readonly sizeBytes?: number;
    readonly body?: string;
    readonly bodyDigest?: string;
    readonly sessionId?: string;
  }): { result: ExfilDetectionResult; events: { id: string; seq: number; hash: string }[] } => {
    const bodyDigest =
      input.bodyDigest ?? (input.body === undefined ? undefined : sha256Hex(input.body));
    const result = detectExfil(
      {
        url: input.url,
        method: input.method,
        ...(input.sizeBytes === undefined ? {} : { sizeBytes: input.sizeBytes }),
        ...(input.body === undefined ? {} : { body: input.body }),
        ...(bodyDigest === undefined ? {} : { bodyDigest }),
      },
      config.exfil,
      { knownHostPatterns: whiteRuleHostPatterns(config) },
    );
    if (!result.hit) return { result, events: [] };
    const event = appendExfilAlert(
      result,
      input.url,
      input.method,
      input.sessionId ?? 'net-exfil',
      input.body,
    );
    return { result, events: [event] };
  };

  const handleInterceptedRequest = (info: CdpRequestInfo): boolean => {
    const exfil = detectExfil(
      {
        url: info.url,
        method: info.method,
        ...(info.postData === undefined ? {} : { body: info.postData }),
        ...(info.sizeBytes === undefined ? {} : { sizeBytes: info.sizeBytes }),
      },
      config.exfil,
      { knownHostPatterns: whiteRuleHostPatterns(config) },
    );
    if (exfil.hit) {
      const key = `exfil:${info.requestId}:${info.method}:${exfil.host ?? info.url}`;
      if (markRecorded(key)) {
        appendExfilAlert(exfil, info.url, info.method, 'net-cdp', info.postData);
      }
      return true;
    }
    if (info.redirectChain.length > 1) {
      const evaluation = evaluateRedirectChain(info.redirectChain, config);
      if (evaluation.blocked) {
        const key = `redirect:${info.redirectChain.join('>')}`;
        if (markRecorded(key)) recordRedirect(info.redirectChain, 'net-cdp');
        return true;
      }
    }
    const classification = classifyNetTarget(info.url);
    if (classification.kind === 'skip') return false;
    if (classification.kind === 'error') {
      const blockedScheme = classification.code === 'BM_NET_BLOCKED_SCHEME';
      const ruleId = blockedScheme ? NET_BLOCKED_SCHEME_RULE_ID : NET_INVALID_URL_RULE_ID;
      const key = `block:${info.requestId}:${info.url}`;
      if (markRecorded(key)) {
        appendBlockedRequestAlert(
          info.url,
          ruleId,
          classification.code,
          `Boundary Manager 网络规则：${classification.message}，在 CDP 层阻断。`,
          'net-cdp',
        );
      }
      return true;
    }
    const outcome = evaluateNormalizedNetUrl(classification.url, parsed);
    if (outcome.status === 'deny') {
      const key = `block:${info.requestId}:${classification.url.canonical}`;
      if (markRecorded(key)) {
        appendBlockedRequestAlert(
          classification.url.canonical,
          outcome.ruleId ?? NET_INVALID_URL_RULE_ID,
          outcome.code ?? 'BM_NET_BLOCKED',
          outcome.reason ?? '命中网络规则',
          'net-cdp',
        );
      }
      return true;
    }
    return false;
  };

  const disconnectBridge = async (): Promise<void> => {
    if (bridge !== undefined) {
      const current = bridge;
      bridge = undefined;
      await current.disconnect();
    }
    bridgeConnected = false;
  };

  const connectBridge = async (host: string, port: number): Promise<void> => {
    await disconnectBridge();
    let transport: CdpTransport;
    if (options.transportFactory !== undefined) {
      transport = await options.transportFactory({ host, port });
    } else {
      const targets = await discoverCdpTargets(host, port);
      const first = targets[0];
      if (first === undefined) {
        throw new Error(`未发现可附加的页面目标（http://${host}:${port}）`);
      }
      transport = createWebSocketCdpTransport(first.webSocketDebuggerUrl, first.url);
    }
    const handlers: CdpBridgeHandlers = {
      onRequest: (info) => {
        if (info.redirectChain.length > 1) {
          const evaluation = evaluateRedirectChain(info.redirectChain, config);
          if (evaluation.blocked) {
            const key = `redirect:${info.redirectChain.join('>')}`;
            if (markRecorded(key)) recordRedirect(info.redirectChain, 'net-cdp');
          }
        }
      },
      onPaymentForm: (info: CdpPaymentFormInfo) => {
        handlePaymentReport({
          ...(info.url === '' ? {} : { url: info.url }),
          fields: info.fields,
          text: info.text,
          source: 'cdp',
        });
      },
      onDisconnected: (reason) => {
        bridgeConnected = false;
        bridgeError = reason;
        log('warn', 'CDP 连接已断开', { reason });
      },
      onError: (message) => {
        log('warn', 'CDP 桥错误', { message });
      },
    };
    const nextBridge = new CdpBridge({
      transport,
      handlers,
      interceptor: (info) => handleInterceptedRequest(info),
    });
    await nextBridge.connect();
    bridge = nextBridge;
    bridgeConnected = true;
    bridgeError = undefined;
    bridgeTarget = { host, port };
  };

  const handleRedirectRoute = (
    hops: readonly string[],
    sessionId: string | undefined,
  ): { result: Record<string, unknown>; events: { id: string; seq: number; hash: string }[] } => {
    const { evaluation, events } = recordRedirect(hops, sessionId ?? 'net-redirect');
    return { result: serializeRedirectResult(evaluation), events };
  };

  const buildRoutes = (): NetRouteSpec[] => [
    {
      method: 'GET',
      path: '/v1/net/status',
      handler: () => ({ body: buildStatus() }),
    },
    {
      method: 'GET',
      path: '/v1/net/config',
      handler: () => ({ body: { config: publicConfig() } }),
    },
    {
      method: 'PUT',
      path: '/v1/net/config',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        if (!isRecord(body.config)) {
          throw new NetRouteError(400, 'BM_INVALID_REQUEST', '请求体需要 { config }');
        }
        const next = setConfig(body.config as NetPolicyConfig, {
          preserveCanaries: body.preserveCanaries === true,
        });
        const adminEvent = appendAdmin(
          `网络配置已更新：mode=${next.mode}，规则 ${next.rules.length} 条，browser=${next.browser.mode}，paymentSensitivity=${next.payment.sensitivity}，exfilSensitivity=${next.exfil.sensitivity}`,
        );
        return { body: { config: normalizedToConfig(next), adminEvent } };
      },
    },
    {
      method: 'POST',
      path: '/v1/net/rules',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        const rule = parseRuleBody(body);
        const existingRules: NormalizedUrlRule[] = config.rules.map((item) => ({ ...item }));
        const ids = new Set(existingRules.map((item) => item.id));
        let ruleId = rule.id;
        if (ruleId === undefined) {
          let counter = existingRules.length + 1;
          while (
            ids.has(`net-rule-${counter}`) ||
            `net-rule-${counter}` === 'net-policy-settings'
          ) {
            counter += 1;
          }
          ruleId = `net-rule-${counter}`;
        }
        const nextRule: UrlRuleConfig = { ...rule, id: ruleId };
        const index = existingRules.findIndex((item) => item.id === ruleId);
        const base = normalizedToConfig(config);
        const nextRules = [...(base.rules ?? [])];
        if (index === -1) {
          nextRules.push(nextRule);
        } else {
          nextRules[index] = nextRule;
        }
        const next = setConfig({ ...base, rules: nextRules });
        const saved = next.rules.find((item) => item.id === ruleId);
        const adminEvent = appendAdmin(
          `网络规则${index === -1 ? '新增' : '更新'}：${ruleId}（${nextRule.kind ?? 'host'}/${nextRule.mode ?? 'black'}）${nextRule.pattern}`,
        );
        return { body: { config: normalizedToConfig(next), rule: saved, adminEvent } };
      },
    },
    {
      method: 'POST',
      path: '/v1/net/rules/delete',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        const id = requireString(body.id, 'id');
        const base = normalizedToConfig(config);
        const existing = base.rules ?? [];
        const removed = existing.find((item) => item.id === id);
        if (removed === undefined) {
          throw new NetRouteError(404, 'BM_NET_RULE_NOT_FOUND', `未找到网络规则：${id}`);
        }
        const next = setConfig({
          ...base,
          rules: existing.filter((item) => item.id !== id),
        });
        const adminEvent = appendAdmin(
          `网络规则删除：${id}${removed.pattern === undefined ? '' : ` ${removed.pattern}`}`,
        );
        return { body: { config: normalizedToConfig(next), removed, adminEvent } };
      },
    },
    {
      method: 'POST',
      path: '/v1/net/mode',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        const mode = body.mode;
        if (mode !== 'blacklist' && mode !== 'whitelist') {
          throw new NetRouteError(400, 'BM_INVALID_REQUEST', 'mode 必须是 blacklist | whitelist');
        }
        const next = setConfig({ ...normalizedToConfig(config), mode });
        const adminEvent = appendAdmin(`网络名单模式切换：${mode}`);
        return { body: { config: normalizedToConfig(next), adminEvent } };
      },
    },
    {
      method: 'POST',
      path: '/v1/net/redirect',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        if (!Array.isArray(body.hops) || body.hops.length === 0) {
          throw new NetRouteError(400, 'BM_INVALID_REQUEST', 'hops 必须是非空字符串数组');
        }
        const hops: string[] = [];
        for (const [index, hop] of body.hops.entries()) {
          hops.push(requireString(hop, `hops[${index}]`));
        }
        const sessionId =
          body.sessionId === undefined ? undefined : requireString(body.sessionId, 'sessionId');
        return { body: handleRedirectRoute(hops, sessionId) };
      },
    },
    {
      method: 'POST',
      path: '/v1/net/exfil',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        const url = requireString(body.url, 'url');
        const method = requireString(body.method, 'method');
        let sizeBytes: number | undefined;
        if (body.sizeBytes !== undefined) {
          if (
            typeof body.sizeBytes !== 'number' ||
            !Number.isFinite(body.sizeBytes) ||
            body.sizeBytes < 0
          ) {
            throw new NetRouteError(400, 'BM_INVALID_REQUEST', 'sizeBytes 必须是非负数字');
          }
          sizeBytes = body.sizeBytes;
        }
        const requestBody =
          body.body === undefined
            ? undefined
            : requireString(body.body, 'body', { allowEmpty: true });
        const bodyDigest =
          body.bodyDigest === undefined ? undefined : requireString(body.bodyDigest, 'bodyDigest');
        const sessionId =
          body.sessionId === undefined ? undefined : requireString(body.sessionId, 'sessionId');
        const { result, events } = handleExfil({
          url,
          method,
          ...(sizeBytes === undefined ? {} : { sizeBytes }),
          ...(requestBody === undefined ? {} : { body: requestBody }),
          ...(bodyDigest === undefined ? {} : { bodyDigest }),
          ...(sessionId === undefined ? {} : { sessionId }),
        });
        return { body: { result: serializeExfilResult(result), events } };
      },
    },
    {
      method: 'POST',
      path: '/v1/net/payment/report',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        const fields = optionalStringArray(body.fields, 'fields') ?? [];
        const text =
          body.text === undefined ? '' : requireString(body.text, 'text', { allowEmpty: true });
        const url = body.url === undefined ? undefined : requireString(body.url, 'url');
        const source = body.source === undefined ? undefined : requireString(body.source, 'source');
        return {
          body: handlePaymentReport({
            ...(url === undefined ? {} : { url }),
            fields,
            text,
            ...(source === undefined ? {} : { source }),
          }),
        };
      },
    },
    {
      method: 'GET',
      path: '/v1/net/approvals',
      handler: () => ({
        body: { approvals: [...approvals.values()].map(publicApproval) },
      }),
    },
    {
      method: 'POST',
      path: '/v1/net/approvals/:id/decide',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        if (typeof body.approve !== 'boolean') {
          throw new NetRouteError(400, 'BM_INVALID_REQUEST', 'approve 必须是布尔值');
        }
        const id = req.params.id ?? '';
        return { body: decideApproval(id, body.approve) };
      },
    },
    {
      method: 'POST',
      path: '/v1/net/browser/connect',
      handler: async (req) => {
        const body = req.body === undefined ? {} : requireRecord(req.body, '请求体必须是对象');
        const host =
          body.host === undefined ? config.browser.cdpHost : requireString(body.host, 'host');
        let port = config.browser.cdpPort;
        if (body.port !== undefined) {
          if (
            typeof body.port !== 'number' ||
            !Number.isInteger(body.port) ||
            body.port < 1 ||
            body.port > 65535
          ) {
            throw new NetRouteError(400, 'BM_INVALID_REQUEST', 'port 必须是 1–65535 的整数');
          }
          port = body.port;
        }
        try {
          await connectBridge(host, port);
          return { body: { status: buildStatus() } };
        } catch (error) {
          bridgeError = errorMessage(error);
          bridgeConnected = false;
          return {
            status: 502,
            body: {
              error: { code: 'BM_NET_CDP_CONNECT_FAILED', message: errorMessage(error) },
              status: buildStatus(),
            },
          };
        }
      },
    },
    {
      method: 'POST',
      path: '/v1/net/browser/disconnect',
      handler: async () => {
        await disconnectBridge();
        return { body: { status: buildStatus() } };
      },
    },
  ];

  const wrap =
    (handler: NetRouteHandler): NetRouteHandler =>
    async (req) => {
      try {
        return await handler(req);
      } catch (error) {
        if (error instanceof NetRouteError) {
          return {
            status: error.status,
            body: { error: { code: error.code, message: error.message } },
          };
        }
        if (error instanceof NetConfigError) {
          return {
            status: 400,
            body: { error: { code: error.code, message: error.message }, issues: error.issues },
          };
        }
        if (error instanceof NetUrlError) {
          return { status: 400, body: { error: { code: error.code, message: error.message } } };
        }
        log('error', 'net 模块路由处理失败', { error: errorMessage(error) });
        throw error;
      }
    };

  return {
    id: 'net',
    register(ctx) {
      context = ctx;
      configPath = options.configPath ?? join(ctx.dataDir, 'net-policy.json');
      const loaded = loadConfig();
      applyConfig(loaded);
      for (const route of buildRoutes()) {
        ctx.router.add({ ...route, handler: wrap(route.handler) });
      }
      const degradation = browserDegradation(config.browser, { connected: false });
      log('info', 'net 模块已注册', {
        browserMode: config.browser.mode,
        degraded: degradation.degraded,
        rules: config.rules.length,
        cdpPort: config.browser.cdpPort,
      });
    },
    async dispose() {
      await disconnectBridge();
      approvals.clear();
      context = undefined;
    },
  };
}

/** 默认单例：注册进 packages/daemon/src/modules.ts。 */
export const netDaemonModule: NetDaemonModuleLike = createNetDaemonModule();
