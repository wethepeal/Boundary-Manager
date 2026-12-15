/**
 * @boundary-manager/app 公共入口（纯函数、浏览器安全）：
 * AppRule 配置校验/编译、匹配与策略 RuleModule、离线试算。
 * 进程采样（Windows WMI/NtQuery）、软件清单、守护进程模块依赖 Node 运行时，
 * 从 `@boundary-manager/app/daemon` 导入。
 */
export type {
  AppConfigIssue,
  AppHumanLaunchPolicy,
  AppMatchBy,
  AppPolicyConfig,
  AppRuleConfig,
  CompiledAppPolicy,
  CompiledAppRule,
  CompiledAppRuleParams,
  CompiledAppRuleParamsUnion,
  CompiledAppSettingsParams,
  NormalizedAppPolicy,
  NormalizedAppRule,
} from './types.js';
export {
  APP_HUMAN_LAUNCH_VALUES,
  APP_MATCH_BY_VALUES,
  APP_RULE_INVALID_RULE_ID,
  APP_SETTINGS_RULE_ID,
  AppConfigError,
  DEFAULT_APP_POLL_INTERVAL_MS,
  DEFAULT_APP_SESSION_WINDOW_MS,
} from './types.js';
export {
  compileAppPolicy,
  compileAppPolicyRules,
  normalizeAppPolicy,
  validateAppPolicy,
  type AppPolicyRuleLike,
} from './config.js';
export {
  appBaseName,
  findMatchingAppRule,
  matchAppRule,
  toolAppMatchInput,
  type AppMatchInput,
  type AppMatchRuleLike,
  type AppNormalizedRule,
} from './matching.js';
export {
  appRuleModule,
  appRulesNeedingMetadata,
  evaluateAppLaunch,
  evaluateAppRules,
  parseAppCompiledRules,
  type AppCompiledRuleLike,
  type AppEvaluationContextLike,
  type AppLaunchEvaluation,
  type AppRuleModule,
  type ParsedAppPolicy,
  type ParsedAppRule,
} from './rule-module.js';
