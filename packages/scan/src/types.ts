/**
 * FEAT-SCAN 公共类型：配置、规则、分级、报告与进度。
 * 该文件必须保持纯类型/常量（不引入 Node 运行时），便于 Studio 仅做类型导入。
 */

export const SCAN_RULES_VERSION = 'v1' as const;
export const SCAN_REPORT_FORMAT_VERSION = 1 as const;
export const SCAN_TOOL_NAME = 'boundary-manager-scan';
export const SCAN_TOOL_VERSION = '0.1.0';

export const SCAN_LEVELS = ['L0', 'L1', 'L2', 'L3', 'L4'] as const;
export type ScanLevel = (typeof SCAN_LEVELS)[number];

export const SCAN_LEVEL_LABELS: Readonly<Record<ScanLevel, string>> = Object.freeze({
  L0: 'L0 提示',
  L1: 'L1 低',
  L2: 'L2 中',
  L3: 'L3 高',
  L4: 'L4 严重',
});

export const SCAN_LEVEL_RANK: Readonly<Record<ScanLevel, number>> = Object.freeze({
  L0: 0,
  L1: 1,
  L2: 2,
  L3: 3,
  L4: 4,
});

export type ScanMode = 'blacklist' | 'whitelist';

export type ScanCategory = 'credential' | 'pii' | 'internal' | 'custom' | 'entropy' | 'file';

export type ScanContext = 'production' | 'test' | 'example' | 'comment' | 'other';

export type ScanSource = 'working-tree' | 'git';

export type ScanPushedStatus = 'pushed' | 'not-pushed' | 'mixed' | 'unknown';

export interface ScanExclusionConfig {
  /** 相对根目录的路径或 glob（目录以 `/` 结尾）。 */
  readonly path: string;
  /** 排除理由：黑名单模式必填（AC-S-5，审计要求）。 */
  readonly reason: string;
}

export interface ScanExcludedRuleConfig {
  /** 规则 id（内置规则 / 自定义规则 / entropy-base64 / entropy-hex / entropy）。 */
  readonly id: string;
  /** 规则排除理由：必填（审计要求）。 */
  readonly reason: string;
}

export interface ScanCustomRuleConfig {
  readonly id?: string;
  readonly name: string;
  readonly type: 'keyword' | 'regex';
  /** keyword 的字面量，或 regex 的源码。 */
  readonly pattern: string;
  /** 仅 regex：允许 i / m / s（g 由扫描器自动添加）。 */
  readonly flags?: string;
  readonly level?: ScanLevel;
  /** 仅 keyword：大小写敏感（默认 false）。 */
  readonly caseSensitive?: boolean;
  readonly description?: string;
}

export interface ScanLlmReviewConfig {
  readonly enabled?: boolean;
}

export interface ScanPolicyConfig {
  readonly mode?: ScanMode;
  /** 白名单模式的扫描范围（路径或 glob）；白名单模式至少需要一条。 */
  readonly include?: readonly string[];
  /** 黑名单 / 白名单模式下的排除项；每条必须有 reason。 */
  readonly exclude?: readonly ScanExclusionConfig[];
  /** 按规则 id 排除（黑名单模式的「排除规则」）；每条必须有 reason。 */
  readonly excludedRules?: readonly ScanExcludedRuleConfig[];
  readonly entropyEnabled?: boolean;
  readonly entropyThreshold?: number;
  /** 工作树单文件大小上限（字节，默认 4MB）。 */
  readonly maxFileBytes?: number;
  /** git 单 blob 大小上限（字节，默认 1MB）。 */
  readonly maxBlobBytes?: number;
  readonly history?: boolean;
  readonly minLevel?: ScanLevel;
  readonly llmReview?: ScanLlmReviewConfig;
  readonly rules?: {
    readonly custom?: readonly ScanCustomRuleConfig[];
  };
}

export interface ScanConfigIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export interface ResolvedScanPolicy {
  readonly mode: ScanMode;
  readonly include: readonly string[];
  readonly exclude: readonly ScanExclusionConfig[];
  readonly excludedRules: readonly ScanExcludedRuleConfig[];
  readonly entropyEnabled: boolean;
  readonly entropyThreshold: number;
  readonly maxFileBytes: number;
  readonly maxBlobBytes: number;
  readonly history: boolean;
  readonly minLevel: ScanLevel;
  readonly llmReviewEnabled: boolean;
  readonly customRules: readonly (ScanCustomRuleConfig & { readonly id: string })[];
}

export interface ScanLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly source: ScanSource;
  /** 仅 git 来源：blob oid。 */
  readonly blob?: string;
}

export interface ScanHistoryInfo {
  readonly historyOnly: boolean;
  readonly inHead: boolean;
  readonly commits: readonly string[];
  readonly commitsTruncated?: boolean;
  readonly pushed: ScanPushedStatus;
}

export interface ScanFinding {
  /** sha256(ruleId + "\n" + 命中值) 的前 16 位十六进制；不含明文。 */
  readonly fingerprint: string;
  readonly ruleId: string;
  readonly ruleName: string;
  readonly category: ScanCategory;
  readonly level: ScanLevel;
  readonly baseLevel: ScanLevel;
  readonly context: ScanContext;
  readonly title: string;
  readonly description: string;
  readonly locations: readonly ScanLocation[];
  readonly locationsTruncated?: boolean;
  readonly occurrenceCount: number;
  readonly history?: ScanHistoryInfo;
  readonly remediation: string;
  /** 仅当显式 showSecrets 时才出现明文命中值。 */
  readonly value?: string;
}

export interface ScanExclusion {
  readonly path: string;
  readonly reason: string;
  readonly source: 'builtin' | 'config';
  readonly kind: 'dir' | 'path' | 'rule';
}

export type ScanSkipReason =
  'binary' | 'too-large' | 'unreadable' | 'symlink' | 'git-missing' | 'git-error' | 'other';

export interface ScanSkipped {
  readonly path: string;
  readonly reason: ScanSkipReason;
  readonly detail?: string;
  readonly size?: number;
  readonly source?: ScanSource;
}

export type ScanRunStatus = 'running' | 'completed' | 'cancelled' | 'failed';

export interface ScanProgress {
  readonly phase: 'collect' | 'scan' | 'git' | 'finalize' | 'done';
  readonly filesScanned: number;
  readonly filesTotal: number;
  readonly linesScanned: number;
  readonly bytesScanned: number;
  readonly gitObjectsScanned: number;
  readonly currentPath?: string;
  readonly percent?: number;
}

export interface ScanGitSummary {
  readonly requested: boolean;
  readonly available: boolean;
  readonly reason?: string;
  readonly objectsListed?: number;
  readonly blobsTotal?: number;
  readonly blobsScanned?: number;
  readonly blobsSkipped?: number;
  readonly binarySkipped?: number;
  readonly tooLargeSkipped?: number;
  readonly headAvailable?: boolean;
  readonly remoteRefs?: boolean;
  readonly note?: string;
}

export interface ScanSummary {
  readonly total: number;
  readonly filteredOut: number;
  readonly byLevel: Readonly<Record<ScanLevel, number>>;
  readonly byCategory: Readonly<Record<string, number>>;
  readonly filesScanned: number;
  readonly filesSkipped: number;
  readonly unscannedPaths: number;
  readonly linesScanned: number;
  readonly bytesScanned: number;
}

export interface ScanNetworkInfo {
  readonly externalCalls: 0;
  readonly llmReviewEnabled: boolean;
  readonly llmReviewPerformed: boolean;
  readonly note: string;
}

export interface ScanLlmReviewInfo {
  readonly enabled: boolean;
  readonly performed: boolean;
  readonly summary?: string;
  readonly note: string;
}

export interface ScanLlmReviewLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly source: ScanSource;
}

export interface ScanLlmReviewFinding {
  readonly fingerprint: string;
  readonly ruleId: string;
  readonly level: ScanLevel;
  readonly category: ScanCategory;
  readonly context: ScanContext;
  readonly locations: readonly ScanLlmReviewLocation[];
  readonly historyOnly?: boolean;
}

/** 送入外部 LLM 复核的唯一数据结构：绝不包含命中明文值。 */
export interface ScanLlmReviewPayload {
  readonly tool: string;
  readonly generatedAt: string;
  readonly rulesVersion: string;
  readonly root: string;
  readonly mode: ScanMode;
  readonly findings: readonly ScanLlmReviewFinding[];
}

export interface ScanLlmReviewResult {
  readonly summary?: string;
}

export type ScanLlmReviewer = (
  payload: ScanLlmReviewPayload,
) => Promise<ScanLlmReviewResult | void> | ScanLlmReviewResult | void;

export interface ScanReport {
  readonly formatVersion: number;
  readonly tool: {
    readonly name: string;
    readonly version: string;
    readonly rulesVersion: string;
  };
  readonly generatedAt: string;
  readonly root: string;
  readonly mode: ScanMode;
  readonly status: 'completed' | 'cancelled';
  readonly interrupted: boolean;
  readonly showSecrets: boolean;
  readonly minLevel: ScanLevel;
  readonly durationMs: number;
  readonly summary: ScanSummary;
  readonly findings: readonly ScanFinding[];
  readonly exclusions: readonly ScanExclusion[];
  readonly unscannedPaths: readonly string[];
  readonly unscannedTotal: number;
  readonly skipped: readonly ScanSkipped[];
  readonly git: ScanGitSummary;
  readonly network: ScanNetworkInfo;
  readonly llmReview: ScanLlmReviewInfo;
}

export interface ScanRunSummary {
  readonly id: string;
  readonly root: string;
  readonly status: ScanRunStatus;
  readonly createdAt: string;
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly showSecrets: boolean;
  readonly historyRequested: boolean;
  readonly progress: ScanProgress;
  readonly error?: string;
  readonly summary?: ScanSummary;
}

export interface ScanConfigErrorIssue extends ScanConfigIssue {}
