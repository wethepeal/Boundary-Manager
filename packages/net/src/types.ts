export type NetListMode = 'blacklist' | 'whitelist';

export type UrlRuleKind = 'host' | 'path' | 'regex';

export type UrlRuleMode = 'black' | 'white';

export type NetBrowserMode = 'cdp' | 'args-only';

/** 网络名单规则（数据模型 §8 的 UrlRule 配置形状）。 */
export interface UrlRuleConfig {
  readonly id?: string;
  readonly pattern: string;
  /** 名单类型：black=黑名单（阻断），white=白名单（放行 / 白名单模式下唯一放行依据）。 */
  readonly mode?: UrlRuleMode;
  /** 匹配方式：host=域名（支持 *. 与子域）、path=域名 + 路径 glob、regex=对规范化 URL 的正则。 */
  readonly kind?: UrlRuleKind;
  /** 仅 kind=regex 使用；允许 i / m / s。 */
  readonly flags?: string;
  readonly tags?: readonly string[];
  readonly enabled?: boolean;
  readonly note?: string;
}

export interface NetPaymentConfig {
  /** 支付表单检测敏感度 0–100（默认 50）。 */
  readonly sensitivity?: number;
  /** 额外视为支付服务商的域名（内置清单之外）。 */
  readonly providerDomains?: readonly string[];
}

export interface NetExfilConfig {
  /** 异常外发检测敏感度 0–100（默认 50）。 */
  readonly sensitivity?: number;
  /** 未知域出站请求的体积阈值（字节，默认 65536）。 */
  readonly maxUnknownBodyBytes?: number;
  /** 金丝雀 / 蜜罐值：出现在出站请求体里即视为高危信号（仅本机守护进程配置，不进快照）。 */
  readonly canaries?: readonly string[];
  /** 已知允许外发的域名（叠加白名单规则中的域名）。 */
  readonly knownDomains?: readonly string[];
}

export interface NetBrowserConfig {
  /** cdp=开启浏览器 CDP 桥（深度监控）；args-only=降级为工具参数级拦截 + 事后告警。 */
  readonly mode?: NetBrowserMode;
  readonly cdpHost?: string;
  readonly cdpPort?: number;
}

export interface NetRedirectConfig {
  /** 允许的最大跳转跳数（默认 10）；超过则在跳转处阻断。 */
  readonly maxHops?: number;
}

/** 网络与浏览器管理配置（可存于 config.yaml 的 net 段或守护进程本地 net-policy.json）。 */
export interface NetPolicyConfig {
  readonly mode?: NetListMode;
  readonly rules?: readonly UrlRuleConfig[];
  readonly payment?: NetPaymentConfig;
  readonly exfil?: NetExfilConfig;
  readonly browser?: NetBrowserConfig;
  readonly redirects?: NetRedirectConfig;
}

export interface NormalizedUrlRule {
  readonly id: string;
  readonly pattern: string;
  readonly kind: UrlRuleKind;
  readonly mode: UrlRuleMode;
  readonly enabled: boolean;
  readonly tags: readonly string[];
  readonly normalizedPattern: string;
  readonly flags?: string;
  readonly note?: string;
}

export interface NormalizedNetPolicy {
  readonly mode: NetListMode;
  readonly rules: readonly NormalizedUrlRule[];
  readonly payment: {
    readonly sensitivity: number;
    readonly providerDomains: readonly string[];
  };
  readonly exfil: {
    readonly sensitivity: number;
    readonly maxUnknownBodyBytes: number;
    readonly canaries: readonly string[];
    readonly knownDomains: readonly string[];
  };
  readonly browser: {
    readonly mode: NetBrowserMode;
    readonly cdpHost: string;
    readonly cdpPort: number;
  };
  readonly redirects: {
    readonly maxHops: number;
  };
}

/** 编译进策略快照的 net 规则参数。 */
export interface CompiledNetSettingsParams {
  readonly type: 'settings';
  readonly mode: NetListMode;
}

export interface CompiledNetUrlRuleParams {
  readonly type: 'url';
  readonly ruleId: string;
  readonly mode: UrlRuleMode;
  readonly kind: UrlRuleKind;
  readonly pattern: string;
  /** 规范化后的 host / 路径模式（regex 保持原 pattern）。 */
  readonly normalizedPattern: string;
  readonly flags?: string;
  readonly tags?: readonly string[];
  readonly note?: string;
}

export type CompiledNetRuleParams = CompiledNetSettingsParams | CompiledNetUrlRuleParams;

export interface CompiledNetRule {
  readonly id: string;
  readonly kind: 'net';
  readonly params: CompiledNetRuleParams;
}

export interface CompiledNetPolicy {
  readonly rules: readonly CompiledNetRule[];
  readonly normalized: NormalizedNetPolicy;
}

export interface NetConfigIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export class NetConfigError extends Error {
  readonly code: string;
  readonly field: string;
  readonly issues: readonly NetConfigIssue[];

  constructor(issue: NetConfigIssue, issues: readonly NetConfigIssue[] = [issue]) {
    super(`${issue.path}: ${issue.message}`);
    this.name = 'NetConfigError';
    this.code = issue.code;
    this.field = issue.path;
    this.issues = Object.freeze([...issues]);
  }
}

export const NET_SETTINGS_RULE_ID = 'net-policy-settings';
export const NET_DEFAULT_WHITELIST_RULE_ID = 'net-default-whitelist';
export const DEFAULT_NET_LIST_MODE: NetListMode = 'blacklist';
export const DEFAULT_NET_SENSITIVITY = 50;
export const DEFAULT_EXFIL_MAX_BODY_BYTES = 64 * 1024;
export const DEFAULT_NET_CDP_HOST = '127.0.0.1';
export const DEFAULT_NET_CDP_PORT = 9222;
export const DEFAULT_REDIRECT_MAX_HOPS = 10;
export const DEFAULT_EXFIL_RULE_ID = 'net-exfil-unknown-upload';
export const DEFAULT_PAYMENT_RULE_ID = 'net-payment-form';
export const NET_PAYMENT_ALERT_RULE_ID = 'net-payment-alert';
export const NET_INVALID_URL_RULE_ID = 'net-url-invalid';
export const NET_BLOCKED_SCHEME_RULE_ID = 'net-url-scheme';
export const NET_REDIRECT_LIMIT_RULE_ID = 'net-redirect-limit';
