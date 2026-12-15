/**
 * @boundary-manager/scan 公共入口。
 * 包含配置校验、规则包 v1、熵检测、工作树/git 历史扫描、L0–L4 分级与 JSON/MD/SARIF 报告渲染。
 * 扫描默认不联网、报告默认不含明文值。守护进程模块在 `@boundary-manager/scan/daemon`。
 */
export type {
  ResolvedScanPolicy,
  ScanCategory,
  ScanConfigErrorIssue,
  ScanConfigIssue,
  ScanContext,
  ScanCustomRuleConfig,
  ScanExclusion,
  ScanExclusionConfig,
  ScanFinding,
  ScanGitSummary,
  ScanHistoryInfo,
  ScanLevel,
  ScanLlmReviewConfig,
  ScanLlmReviewFinding,
  ScanLlmReviewInfo,
  ScanLlmReviewLocation,
  ScanLlmReviewPayload,
  ScanLlmReviewResult,
  ScanLlmReviewer,
  ScanLocation,
  ScanMode,
  ScanNetworkInfo,
  ScanPolicyConfig,
  ScanProgress,
  ScanPushedStatus,
  ScanReport,
  ScanRunStatus,
  ScanRunSummary,
  ScanSkipped,
  ScanSkipReason,
  ScanSource,
  ScanSummary,
} from './types.js';
export {
  SCAN_LEVELS,
  SCAN_LEVEL_LABELS,
  SCAN_LEVEL_RANK,
  SCAN_REPORT_FORMAT_VERSION,
  SCAN_RULES_VERSION,
  SCAN_TOOL_NAME,
  SCAN_TOOL_VERSION,
} from './types.js';
export {
  DEFAULT_SCAN_ENTROPY_THRESHOLD,
  DEFAULT_SCAN_MAX_BLOB_BYTES,
  DEFAULT_SCAN_MAX_FILE_BYTES,
  MAX_SCAN_ENTROPY_THRESHOLD,
  MAX_SCAN_FILE_BYTES,
  MIN_SCAN_ENTROPY_THRESHOLD,
  ScanConfigError,
  cloneScanPolicyConfig,
  normalizeScanPolicy,
  validateScanPolicy,
} from './config.js';
export { compileGlobMatcher, matchGlobPattern, type PathMatcher } from './glob.js';
export { looksLikePlaceholder, hasSecretDiversity, HEX_DIGEST_LENGTHS } from './placeholder.js';
export {
  detectEntropyInLine,
  shannonEntropy,
  type EntropyCandidate,
  type EntropyScanOptions,
  type Span,
} from './entropy.js';
export {
  BUILTIN_LINE_RULE_COUNT,
  BUILTIN_PATH_RULE_COUNT,
  SCAN_RULE_REMEDIATION,
  compileScanRules,
  isValidBankCard,
  isValidCnIdCard,
  listBuiltinScanRules,
  type CompiledLineRule,
  type CompiledPathRule,
  type CompiledScanRules,
  type ScanRuleSummary,
} from './rules.js';
export {
  createDefaultGitRunner,
  type GitCommandInput,
  type GitCommandResult,
  type GitCommandRunner,
} from './git-runner.js';
export {
  ScanError,
  buildLlmReviewPayload,
  scanProject,
  summarizeReportForAudit,
  type ScanProjectOptions,
} from './engine.js';
export {
  SCAN_REPORT_FORMATS,
  isScanReportFormat,
  renderMarkdownReport,
  renderScanReport,
  scanReportToSarif,
  type ScanReportFormat,
} from './render.js';
