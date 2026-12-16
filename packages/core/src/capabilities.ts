import { isAdapterId, type AdapterId } from './platform.js';

/** 能力等级：enforce 最完整；unknown 表示没有探测证据，不等于支持。 */
export type CapabilityLevel = 'enforce' | 'observe' | 'infer' | 'none' | 'unknown';

export const CAPABILITY_LEVELS: readonly CapabilityLevel[] = Object.freeze([
  'enforce',
  'observe',
  'infer',
  'none',
  'unknown',
]);

export type CapabilityKey =
  | 'tool.beforeVeto'
  | 'tool.askNative'
  | 'tool.afterRewrite'
  | 'turn.interrupt'
  | 'fs.intent'
  | 'cua.prepare'
  | 'mcp.tools'
  | 'session.start'
  | 'session.stop'
  | 'hook.trustReview'
  | 'hook.failClosed';

export const CAPABILITY_KEYS: readonly CapabilityKey[] = Object.freeze([
  'tool.beforeVeto',
  'tool.askNative',
  'tool.afterRewrite',
  'turn.interrupt',
  'fs.intent',
  'cua.prepare',
  'mcp.tools',
  'session.start',
  'session.stop',
  'hook.trustReview',
  'hook.failClosed',
]);

export type HookTrustStatus = 'trusted' | 'needs-review' | 'unknown';

export const HOOK_TRUST_STATUSES: readonly HookTrustStatus[] = Object.freeze([
  'trusted',
  'needs-review',
  'unknown',
]);

/** 能力报告中的宿主描述（P2 支持 win32/linux；macOS 不在范围内）。 */
export interface CapabilityHostInfo {
  readonly platform: 'win32' | 'linux';
  readonly distro?: string;
  readonly arch: string;
}

/**
 * 单个能力的结构化结论。
 * - 非 unknown 等级必须给出探测证据（probeId 或 evidence）——没有证据只能是 unknown；
 * - reason/versionRange 说明限制与适用版本范围；
 * - enforce 仍须由目标宿主的真实验收用例证明（契约校验只要求有证据引用）。
 */
export interface CapabilityClaim {
  readonly level: CapabilityLevel;
  readonly reason?: string;
  readonly probeId?: string;
  readonly versionRange?: string;
  /** 探测输出 / 契约 fixture / 隔离 E2E 用例的引用 id；不要放密钥或真实凭据。 */
  readonly evidence?: readonly string[];
}

/**
 * 适配器能力报告（C-P2-02 / 计划 §17.3）。
 * 是“被测版本 + surface”的结论，不可把一个 surface 的结论复制给另一个。
 * 缺失的能力按 unknown 处理；不得把缺失/不支持序列化为 enforce。
 */
export interface AdapterCapabilityReport {
  readonly adapterId: AdapterId;
  readonly surface: string;
  readonly productVersion?: string;
  readonly host: CapabilityHostInfo;
  readonly claims: Partial<Record<CapabilityKey, CapabilityClaim>>;
  readonly probedAt: string;
  readonly trustedHooks?: HookTrustStatus;
}

export interface CapabilityReportIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export class CapabilityReportError extends Error {
  readonly code = 'BM_CAPABILITY_REPORT_INVALID';
  readonly issues: readonly CapabilityReportIssue[];

  constructor(issues: readonly CapabilityReportIssue[]) {
    const first = issues[0];
    super(
      first === undefined
        ? '能力报告非法'
        : `${first.path}: ${first.message}${issues.length > 1 ? `（共 ${issues.length} 项）` : ''}`,
    );
    this.name = 'CapabilityReportError';
    this.issues = Object.freeze([...issues]);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isCapabilityKey(value: string): value is CapabilityKey {
  return (CAPABILITY_KEYS as readonly string[]).includes(value);
}

function isCapabilityLevel(value: unknown): value is CapabilityLevel {
  return typeof value === 'string' && (CAPABILITY_LEVELS as readonly string[]).includes(value);
}

/** 校验能力报告结构；未知字段级别、无效等级、无证据的非 unknown 声明都会报错。 */
export function validateAdapterCapabilityReport(input: unknown): readonly CapabilityReportIssue[] {
  const issues: CapabilityReportIssue[] = [];
  if (!isRecord(input)) {
    return [
      {
        code: 'CAPABILITY_REPORT_NOT_OBJECT',
        path: 'capabilityReport',
        message: '能力报告必须是对象',
      },
    ];
  }
  if (!isAdapterId(input.adapterId)) {
    issues.push({
      code: 'CAPABILITY_REPORT_ADAPTER_INVALID',
      path: 'capabilityReport.adapterId',
      message: 'adapterId 必须是合法 AdapterId',
    });
  }
  if (!isNonEmptyString(input.surface)) {
    issues.push({
      code: 'CAPABILITY_REPORT_SURFACE_MISSING',
      path: 'capabilityReport.surface',
      message: 'surface 必填且必须是非空字符串（WorkBuddy 需区分 desktop/code-cli）',
    });
  }
  if (input.productVersion !== undefined && !isNonEmptyString(input.productVersion)) {
    issues.push({
      code: 'CAPABILITY_REPORT_VERSION_INVALID',
      path: 'capabilityReport.productVersion',
      message: 'productVersion 若存在必须是非空字符串',
    });
  }
  if (!isRecord(input.host)) {
    issues.push({
      code: 'CAPABILITY_REPORT_HOST_INVALID',
      path: 'capabilityReport.host',
      message: 'host 必须是对象',
    });
  } else {
    if (input.host.platform !== 'win32' && input.host.platform !== 'linux') {
      issues.push({
        code: 'CAPABILITY_REPORT_HOST_INVALID',
        path: 'capabilityReport.host.platform',
        message: 'host.platform 必须是 win32 或 linux',
      });
    }
    if (!isNonEmptyString(input.host.arch)) {
      issues.push({
        code: 'CAPABILITY_REPORT_HOST_INVALID',
        path: 'capabilityReport.host.arch',
        message: 'host.arch 必填且必须是非空字符串',
      });
    }
    if (input.host.distro !== undefined && !isNonEmptyString(input.host.distro)) {
      issues.push({
        code: 'CAPABILITY_REPORT_HOST_INVALID',
        path: 'capabilityReport.host.distro',
        message: 'host.distro 若存在必须是非空字符串',
      });
    }
  }
  if (!isRecord(input.claims)) {
    issues.push({
      code: 'CAPABILITY_REPORT_CLAIMS_INVALID',
      path: 'capabilityReport.claims',
      message: 'claims 必须是对象',
    });
  } else {
    for (const [key, rawClaim] of Object.entries(input.claims)) {
      const path = `capabilityReport.claims.${key}`;
      if (!isCapabilityKey(key)) {
        issues.push({
          code: 'CAPABILITY_REPORT_KEY_INVALID',
          path,
          message: `未知能力键：${key}`,
        });
        continue;
      }
      if (!isRecord(rawClaim)) {
        issues.push({
          code: 'CAPABILITY_REPORT_CLAIM_INVALID',
          path,
          message: '能力声明必须是对象',
        });
        continue;
      }
      if (!isCapabilityLevel(rawClaim.level)) {
        issues.push({
          code: 'CAPABILITY_REPORT_LEVEL_INVALID',
          path: `${path}.level`,
          message: 'level 必须是 enforce/observe/infer/none/unknown',
        });
        continue;
      }
      if (rawClaim.reason !== undefined && typeof rawClaim.reason !== 'string') {
        issues.push({
          code: 'CAPABILITY_REPORT_CLAIM_INVALID',
          path: `${path}.reason`,
          message: 'reason 若存在必须是字符串',
        });
      }
      if (rawClaim.probeId !== undefined && !isNonEmptyString(rawClaim.probeId)) {
        issues.push({
          code: 'CAPABILITY_REPORT_CLAIM_INVALID',
          path: `${path}.probeId`,
          message: 'probeId 若存在必须是非空字符串',
        });
      }
      if (rawClaim.versionRange !== undefined && typeof rawClaim.versionRange !== 'string') {
        issues.push({
          code: 'CAPABILITY_REPORT_CLAIM_INVALID',
          path: `${path}.versionRange`,
          message: 'versionRange 若存在必须是字符串',
        });
      }
      let hasEvidence = isNonEmptyString(rawClaim.probeId);
      if (rawClaim.evidence !== undefined) {
        if (!Array.isArray(rawClaim.evidence)) {
          issues.push({
            code: 'CAPABILITY_REPORT_CLAIM_INVALID',
            path: `${path}.evidence`,
            message: 'evidence 若存在必须是字符串数组',
          });
        } else {
          rawClaim.evidence.forEach((entry, index) => {
            if (!isNonEmptyString(entry)) {
              issues.push({
                code: 'CAPABILITY_REPORT_CLAIM_INVALID',
                path: `${path}.evidence[${index}]`,
                message: 'evidence 条目必须是非空字符串',
              });
            } else {
              hasEvidence = true;
            }
          });
        }
      }
      if (rawClaim.level !== 'unknown' && !hasEvidence) {
        issues.push({
          code: 'CAPABILITY_EVIDENCE_REQUIRED',
          path,
          message: '非 unknown 能力必须给出探测证据（probeId 或 evidence）',
        });
      }
    }
  }
  if (typeof input.probedAt !== 'string' || !Number.isFinite(Date.parse(input.probedAt))) {
    issues.push({
      code: 'CAPABILITY_REPORT_TIME_INVALID',
      path: 'capabilityReport.probedAt',
      message: 'probedAt 必须是可解析的时间字符串',
    });
  }
  if (
    input.trustedHooks !== undefined &&
    !(HOOK_TRUST_STATUSES as readonly unknown[]).includes(input.trustedHooks)
  ) {
    issues.push({
      code: 'CAPABILITY_REPORT_TRUST_INVALID',
      path: 'capabilityReport.trustedHooks',
      message: 'trustedHooks 必须是 trusted/needs-review/unknown',
    });
  }
  return issues;
}

export interface CreateCapabilityReportInput {
  readonly adapterId: AdapterId;
  readonly surface: string;
  readonly productVersion?: string;
  readonly host: CapabilityHostInfo;
  readonly claims?: Partial<Record<CapabilityKey, CapabilityClaim>>;
  readonly probedAt: string;
  readonly trustedHooks?: HookTrustStatus;
}

/**
 * 构造能力报告：输入未声明的能力键统一补为 unknown（未探测），
 * 避免“缺失即被下游当成支持”。结构非法时抛 CapabilityReportError。
 */
export function createCapabilityReport(
  input: CreateCapabilityReportInput,
): AdapterCapabilityReport {
  const claims: Partial<Record<CapabilityKey, CapabilityClaim>> = {};
  const inputClaims = input.claims ?? {};
  for (const key of Object.keys(inputClaims)) {
    if (!isCapabilityKey(key)) {
      throw new CapabilityReportError([
        {
          code: 'CAPABILITY_REPORT_KEY_INVALID',
          path: `capabilityReport.claims.${key}`,
          message: `未知能力键：${key}`,
        },
      ]);
    }
  }
  for (const key of CAPABILITY_KEYS) {
    const claim = inputClaims[key];
    if (claim === undefined) {
      claims[key] = Object.freeze({ level: 'unknown', reason: '未探测' });
    } else {
      claims[key] = Object.freeze({
        ...claim,
        ...(claim.evidence === undefined ? {} : { evidence: Object.freeze([...claim.evidence]) }),
      });
    }
  }
  const report: AdapterCapabilityReport = Object.freeze({
    adapterId: input.adapterId,
    surface: input.surface,
    ...(input.productVersion === undefined ? {} : { productVersion: input.productVersion }),
    host: Object.freeze({ ...input.host }),
    claims: Object.freeze(claims),
    probedAt: input.probedAt,
    ...(input.trustedHooks === undefined ? {} : { trustedHooks: input.trustedHooks }),
  });
  const issues = validateAdapterCapabilityReport(report);
  if (issues.length > 0) throw new CapabilityReportError(issues);
  return report;
}

/** 只读探测失败/未执行时的报告：全部能力显式为 unknown。 */
export function createUnknownCapabilityReport(
  input: Omit<CreateCapabilityReportInput, 'claims'>,
): AdapterCapabilityReport {
  return createCapabilityReport(input);
}

/** 取能力等级；未声明或报告缺失一律按 unknown（不是支持）。 */
export function effectiveCapabilityLevel(
  report: AdapterCapabilityReport | undefined,
  key: CapabilityKey,
): CapabilityLevel {
  return report?.claims[key]?.level ?? 'unknown';
}

const CAPABILITY_LEVEL_RANK: Readonly<Record<CapabilityLevel, number>> = Object.freeze({
  enforce: 4,
  observe: 3,
  infer: 2,
  none: 1,
  unknown: 0,
});

/** 有实际保护/观测意义的能力等级；none 与 unknown 均不算支持。 */
export function isCapabilitySupported(level: CapabilityLevel): boolean {
  return level === 'enforce' || level === 'observe' || level === 'infer';
}

/**
 * 判断实际等级是否满足要求等级。unknown 永远不满足任何要求（包括 none），
 * 防止“没探测到”被下游当作可用。
 */
export function capabilitySatisfies(actual: CapabilityLevel, required: CapabilityLevel): boolean {
  if (actual === 'unknown' || required === 'unknown') return false;
  return CAPABILITY_LEVEL_RANK[actual] >= CAPABILITY_LEVEL_RANK[required];
}
