/** 软件禁用（FEAT-APP）配置与快照规则形状。纯类型与常量，可在浏览器中使用。 */

export type AppMatchBy = 'exe' | 'name' | 'signer' | 'hash';

/** 「后台挂起」专档：人类自行启动同一软件时是放行（默认）还是同样阻断。 */
export type AppHumanLaunchPolicy = 'allow' | 'block';

/** 软件禁用规则（数据模型 §8 的 AppRule 配置形状）。 */
export interface AppRuleConfig {
  readonly id?: string;
  /** 匹配维度：可执行文件名、产品/显示名、签名者、文件 SHA256。 */
  readonly matchBy?: AppMatchBy;
  /** 匹配值；hash 必须是 64 位十六进制 SHA256。 */
  readonly value: string;
  /** AI 通过工具显式启动 / 附着（computer_apps launch 等）时是否拒绝（默认 true）。 */
  readonly blockLaunch?: boolean;
  /** 后台出现新进程时是否终止（默认 true）。 */
  readonly blockBackground?: boolean;
  /** 人类自行启动时的策略（默认 allow：不误杀人类）。 */
  readonly humanLaunch?: AppHumanLaunchPolicy;
  readonly enabled?: boolean;
  readonly tags?: readonly string[];
  readonly note?: string;
}

/** 软件禁用配置（可存于 config.yaml 的 app 段或守护进程本地 app-policy.json）。 */
export interface AppPolicyConfig {
  readonly rules?: readonly AppRuleConfig[];
  /** 是否在守护进程中启用进程采样（默认 true）。 */
  readonly monitor?: boolean;
  /** 进程采样间隔（毫秒，默认 2000）。 */
  readonly pollIntervalMs?: number;
  /** AI 会话窗口（毫秒）：窗口内出现的新进程可归因于 AI（默认 15000；0 表示只按父进程链归因）。 */
  readonly sessionWindowMs?: number;
}

export interface NormalizedAppRule {
  readonly id: string;
  readonly matchBy: AppMatchBy;
  readonly value: string;
  readonly blockLaunch: boolean;
  readonly blockBackground: boolean;
  readonly humanLaunch: AppHumanLaunchPolicy;
  readonly enabled: boolean;
  readonly tags: readonly string[];
  readonly note?: string;
}

export interface NormalizedAppPolicy {
  readonly monitor: boolean;
  readonly pollIntervalMs: number;
  readonly sessionWindowMs: number;
  readonly rules: readonly NormalizedAppRule[];
}

/** 编译进策略快照的 app 规则参数：settings 规则标记策略段存在。 */
export interface CompiledAppSettingsParams {
  readonly type: 'settings';
  readonly monitor: boolean;
}

export interface CompiledAppRuleParams {
  readonly type: 'rule';
  readonly ruleId: string;
  readonly matchBy: AppMatchBy;
  readonly value: string;
  readonly blockLaunch: boolean;
  readonly blockBackground: boolean;
  readonly humanLaunch: AppHumanLaunchPolicy;
  readonly tags?: readonly string[];
  readonly note?: string;
}

export type CompiledAppRuleParamsUnion = CompiledAppSettingsParams | CompiledAppRuleParams;

export interface CompiledAppRule {
  readonly id: string;
  readonly kind: 'app';
  readonly params: CompiledAppRuleParamsUnion;
}

export interface CompiledAppPolicy {
  readonly rules: readonly CompiledAppRule[];
  readonly normalized: NormalizedAppPolicy;
}

export interface AppConfigIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export class AppConfigError extends Error {
  readonly code: string;
  readonly field: string;
  readonly issues: readonly AppConfigIssue[];

  constructor(issue: AppConfigIssue, issues: readonly AppConfigIssue[] = [issue]) {
    super(`${issue.path}: ${issue.message}`);
    this.name = 'AppConfigError';
    this.code = issue.code;
    this.field = issue.path;
    this.issues = Object.freeze([...issues]);
  }
}

export const APP_SETTINGS_RULE_ID = 'app-policy-settings';
export const APP_RULE_INVALID_RULE_ID = 'app-rule-invalid';
export const DEFAULT_APP_POLL_INTERVAL_MS = 2000;
export const DEFAULT_APP_SESSION_WINDOW_MS = 15000;
export const APP_MATCH_BY_VALUES: readonly AppMatchBy[] = Object.freeze([
  'exe',
  'name',
  'signer',
  'hash',
]);
export const APP_HUMAN_LAUNCH_VALUES: readonly AppHumanLaunchPolicy[] = Object.freeze([
  'allow',
  'block',
]);
