import type { Decision } from '@boundary-manager/core';
import type { NetExfilConfig, NetPaymentConfig } from './types.js';
import {
  DEFAULT_EXFIL_MAX_BODY_BYTES,
  DEFAULT_EXFIL_RULE_ID,
  DEFAULT_NET_SENSITIVITY,
} from './types.js';
import { classifyNetTarget, hostMatchesPattern, normalizeHostPattern } from './url.js';

/** 内置支付服务商域名（按 label 边界匹配，含其子域）。 */
export const PAYMENT_PROVIDER_DOMAINS: readonly string[] = Object.freeze([
  'paypal.com',
  'paypalobjects.com',
  'stripe.com',
  'checkout.com',
  'braintreegateway.com',
  'squareup.com',
  'adyen.com',
  'authorize.net',
  'worldpay.com',
  'alipay.com',
  'alipayhk.com',
  'pay.qq.com',
  'tenpay.com',
  'unionpay.com',
  '95516.com',
  'klarna.com',
  'afterpay.com',
  'wise.com',
  'razorpay.com',
  '2checkout.com',
  'midtrans.com',
  'xendit.co',
]);

const PAN_FIELD_PATTERN =
  /(cc-?(num|number|csc|exp)|card-?number|cardnumber|credit-?card|debit-?card|银行卡|卡号|信用卡|cvv2?|cvc2?|security-?code|安全码|有效期|expir(y|ation))/i;
const CREDENTIAL_FIELD_PATTERN = /(password|passwd|密码|支付密码|pin码)/i;
const PAYMENT_TEXT_PATTERN =
  /(支付|付款|银行卡|信用卡|借记卡|立即支付|去结算|安全码|card\s*number|credit\s*card|debit\s*card|cvv|pay\s*now|proceed\s*to\s*pay|payment|checkout|billing)/i;
const PAYMENT_URL_HINT_PATTERN = /(checkout|billing|payment|wallet|pay)/i;

export interface PaymentDetectionInput {
  readonly url?: string;
  /** 表单字段的可识别信息（name / id / autocomplete / placeholder 等），不是用户输入的值。 */
  readonly fields?: readonly string[];
  readonly text?: string;
  readonly source?: string;
}

export interface PaymentSignal {
  readonly code: string;
  readonly detail: string;
  readonly score: number;
}

export interface PaymentDetectionResult {
  readonly hit: boolean;
  readonly score: number;
  readonly threshold: number;
  readonly signals: readonly PaymentSignal[];
  readonly providerDomain?: string;
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, value));
}

/** 敏感度 0–100 → 阈值（默认 50 → 阈值 50；越高越容易命中）。 */
export function sensitivityThreshold(sensitivity: number | undefined): number {
  const value = sensitivity ?? DEFAULT_NET_SENSITIVITY;
  return clampScore(100 - value);
}

/** 支付类动作/支付表单检测：关键词 + 支付服务商域名 + 表单字段（卡号/CVV/密码）。 */
export function detectPayment(
  input: PaymentDetectionInput,
  config?: NetPaymentConfig,
): PaymentDetectionResult {
  const threshold = sensitivityThreshold(config?.sensitivity);
  const signals: PaymentSignal[] = [];
  let providerDomain: string | undefined;

  const extraProviders: string[] = [];
  for (const domain of config?.providerDomains ?? []) {
    try {
      extraProviders.push(normalizeHostPattern(domain));
    } catch {
      // 非法配置在 validateNetPolicy 已拦截；这里跳过坏条目。
    }
  }
  const providers = [...PAYMENT_PROVIDER_DOMAINS, ...extraProviders];

  if (typeof input.url === 'string' && input.url.trim() !== '') {
    const classification = classifyNetTarget(input.url);
    if (classification.kind === 'url') {
      const host = classification.url.host;
      for (const provider of providers) {
        if (hostMatchesPattern(host, provider)) {
          providerDomain = host;
          signals.push({
            code: 'provider-domain',
            detail: `支付服务商域名 ${host}（${provider}）`,
            score: 60,
          });
          break;
        }
      }
      if (PAYMENT_URL_HINT_PATTERN.test(classification.url.path)) {
        signals.push({
          code: 'url-hint',
          detail: 'URL 路径含支付/结算关键词',
          score: 10,
        });
      }
    }
  }

  if (Array.isArray(input.fields) && input.fields.length > 0) {
    const joined = input.fields.join(' | ');
    if (PAN_FIELD_PATTERN.test(joined)) {
      signals.push({
        code: 'card-fields',
        detail: '检测到卡号 / 有效期 / CVV 类表单字段',
        score: 50,
      });
    }
    if (CREDENTIAL_FIELD_PATTERN.test(joined)) {
      signals.push({
        code: 'credential-fields',
        detail: '检测到密码 / PIN 类表单字段',
        score: 15,
      });
    }
  }

  if (
    typeof input.text === 'string' &&
    input.text !== '' &&
    PAYMENT_TEXT_PATTERN.test(input.text)
  ) {
    signals.push({
      code: 'payment-text',
      detail: '页面文本含支付/付款/银行卡关键词',
      score: 30,
    });
  }

  const score = clampScore(signals.reduce((sum, signal) => sum + signal.score, 0));
  return {
    hit: score >= threshold,
    score,
    threshold,
    signals,
    ...(providerDomain === undefined ? {} : { providerDomain }),
  };
}

export type ExfilSeverity = 'none' | 'medium' | 'high';

export interface ExfilDetectionInput {
  readonly url: string;
  readonly method: string;
  readonly sizeBytes?: number;
  /** 原始请求体：只用于内存中信号检测，调用方不得把它写进审计。 */
  readonly body?: string;
  readonly bodyDigest?: string;
}

export interface ExfilSecretPattern {
  readonly name: string;
  readonly regex: RegExp;
}

export const EXFIL_SECRET_PATTERNS: readonly ExfilSecretPattern[] = Object.freeze([
  { name: 'private-key', regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { name: 'aws-access-key', regex: /AKIA[0-9A-Z]{16}/ },
  { name: 'github-token', regex: /gh[pousr]_[A-Za-z0-9]{36,}/ },
  { name: 'openai-key', regex: /sk-[A-Za-z0-9]{20,}/ },
  {
    name: 'jwt',
    regex: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  },
  {
    name: 'secret-assignment',
    regex: /(?:password|passwd|secret|api[_-]?key|token)\s*[:=]\s*["']?[^\s"']{8,}/i,
  },
]);

export interface ExfilDetectionOptions {
  /** 额外视为已知的域名模式（通常取自白名单规则）。 */
  readonly knownHostPatterns?: readonly string[];
}

export interface ExfilDetectionResult {
  readonly hit: boolean;
  readonly severity: ExfilSeverity;
  readonly signals: readonly string[];
  readonly unknownDomain: boolean;
  readonly mutating: boolean;
  readonly host?: string;
  readonly canonical?: string;
  readonly sizeBytes?: number;
  readonly effectiveThresholdBytes: number;
  readonly bodyDigest?: string;
  readonly decision?: Decision;
  readonly reason?: string;
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH']);

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

/** 敏感度影响体积阈值：50 → 1x；100 → 0.5x；0 → 1.5x。 */
export function effectiveExfilThresholdBytes(config?: NetExfilConfig): number {
  const base = config?.maxUnknownBodyBytes ?? DEFAULT_EXFIL_MAX_BODY_BYTES;
  const sensitivity = config?.sensitivity ?? DEFAULT_NET_SENSITIVITY;
  return Math.max(1024, Math.round((base * (150 - sensitivity)) / 100));
}

/**
 * 异常外发检测（§6.2.1）：
 * 未知域 + 出站方法（POST/PUT/PATCH）+ 体积超过阈值 + 内容含金丝雀/密钥正则 → hit + interrupt。
 * 返回的 reason / signals 只描述信号类别与体积，不包含请求体或金丝雀明文。
 */
export function detectExfil(
  input: ExfilDetectionInput,
  config?: NetExfilConfig,
  options: ExfilDetectionOptions = {},
): ExfilDetectionResult {
  const effectiveThresholdBytes = effectiveExfilThresholdBytes(config);
  const method = input.method.trim().toUpperCase();
  const mutating = MUTATING_METHODS.has(method);
  const sizeBytes =
    input.sizeBytes !== undefined && Number.isFinite(input.sizeBytes)
      ? Math.max(0, Math.round(input.sizeBytes))
      : input.body !== undefined
        ? utf8ByteLength(input.body)
        : 0;
  const classification = classifyNetTarget(input.url);
  if (classification.kind !== 'url') {
    return {
      hit: false,
      severity: 'none',
      signals: ['invalid-url'],
      unknownDomain: false,
      mutating,
      sizeBytes,
      effectiveThresholdBytes,
      ...(input.bodyDigest === undefined ? {} : { bodyDigest: input.bodyDigest }),
    };
  }
  const { url } = classification;
  const knownPatterns = [...(config?.knownDomains ?? []), ...(options.knownHostPatterns ?? [])];
  let knownDomain = false;
  for (const pattern of knownPatterns) {
    try {
      if (hostMatchesPattern(url.host, pattern)) {
        knownDomain = true;
        break;
      }
    } catch {
      // 忽略非法模式（validateNetPolicy 已拦截）。
    }
  }
  const unknownDomain = !knownDomain;

  const signals: string[] = [];
  if (input.body !== undefined) {
    for (const canary of config?.canaries ?? []) {
      if (canary !== '' && input.body.includes(canary)) {
        signals.push('canary');
        break;
      }
    }
    for (const pattern of EXFIL_SECRET_PATTERNS) {
      if (pattern.regex.test(input.body)) signals.push(`secret:${pattern.name}`);
    }
  }
  const contentSignal = signals.length > 0;
  const large = sizeBytes >= effectiveThresholdBytes;
  const hit = mutating && unknownDomain && large && contentSignal;
  const severity: ExfilSeverity = hit
    ? 'high'
    : mutating && unknownDomain && contentSignal
      ? 'medium'
      : 'none';

  const base = {
    hit,
    severity,
    signals,
    unknownDomain,
    mutating,
    host: url.host,
    canonical: url.canonical,
    sizeBytes,
    effectiveThresholdBytes,
    ...(input.bodyDigest === undefined ? {} : { bodyDigest: input.bodyDigest }),
  };
  if (!hit) return base;
  const reason = `Boundary Manager 网络外发检测：向未知域名 ${url.host} 发送 ${method} 请求（${sizeBytes} 字节，阈值 ${effectiveThresholdBytes} 字节，信号：${signals.join('、')}），按异常外发规则中断当前轮次。`;
  return {
    ...base,
    reason,
    decision: {
      kind: 'interrupt',
      ruleId: DEFAULT_EXFIL_RULE_ID,
      code: 'BM_NET_EXFIL',
      reason,
    },
  };
}
