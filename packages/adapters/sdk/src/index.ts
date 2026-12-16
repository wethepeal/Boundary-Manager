import {
  ADAPTER_CONTRACT_VERSION,
  HOOK_TRUST_STATUSES,
  isAdapterId,
  isSelectableAdapterId,
  validateAdapterCapabilityReport,
  type AdapterCapabilityReport,
  type AdapterContractVersion,
  type AdapterId,
  type HookTrustStatus,
  type InstallPlan,
  type NormalizedAction,
  type PlatformInfo,
  type PolicySnapshot,
} from '@boundary-manager/core';

export { ADAPTER_CONTRACT_VERSION };

/**
 * 平台适配器 SPI v1（M0 冻结，保持原样）。
 * P2 的 additive 扩展见下方 `AdapterV2`；v1 的 `Adapter` 导出与 DSH 既有路径不被替换。
 */
export interface Adapter {
  readonly id: AdapterId;
  detect(): Promise<PlatformInfo>;
  normalize(tool: string, args: unknown): readonly NormalizedAction[];
}

/** 探测（只读）可选的隔离/限定参数；用于测试或指定隔离配置根。 */
export interface AdapterProbeOptions {
  readonly configRoot?: string;
  readonly homeDir?: string;
  readonly surfaces?: readonly string[];
}

/**
 * 单个候选 surface 的只读探测结果。
 * WorkBuddy 必须分别给出 desktop 与 code-cli，不能互相沿用结论。
 */
export interface AdapterSurfaceProbe {
  readonly surface: string;
  readonly installed: boolean;
  readonly installPath?: string;
  readonly configRoot?: string;
  readonly report: AdapterCapabilityReport;
}

/** `AdapterV2.probe()` 的返回值；探测必须只读，不得初始化 profile 或写配置。 */
export interface AdapterProbeResult {
  readonly adapterId: AdapterId;
  readonly contractVersion: AdapterContractVersion;
  readonly probedAt: string;
  readonly installPath?: string;
  readonly configRoot?: string;
  readonly surfaces: readonly AdapterSurfaceProbe[];
}

export interface AdapterNormalizeContext {
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly turn?: number;
  readonly cwd?: string;
  readonly surface?: string;
  readonly toolCallId?: string;
  readonly productVersion?: string;
  /** 参数摘要器（HMAC/哈希）；缺省由适配器选择安全默认。 */
  readonly argsDigest?: (args: unknown) => string;
  /** 由平台 provider 注入的路径解析，避免适配器绕过平台路径语义。 */
  readonly resolvePath?: (value: string, base?: string) => string;
}

export interface AdapterGenerateInput {
  /** 适配器自己的配置文档（形状由具体适配器校验，不放入核心契约）。 */
  readonly config: unknown;
  readonly snapshot: PolicySnapshot;
  readonly outDir: string;
  readonly now?: Date;
  readonly version?: string;
  readonly options?: Readonly<Record<string, unknown>>;
}

export interface AdapterArtifactFile {
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
}

/**
 * 生成结果（确定性、可审阅、不含密钥/绝对机器路径）。
 * manifest 的具体文档属于适配器/目标版本 schema，核心只要求可审阅文件清单。
 */
export interface AdapterGenerateResult {
  readonly adapterId: AdapterId;
  readonly surface?: string;
  readonly contractVersion: AdapterContractVersion;
  readonly name: string;
  readonly version: string;
  readonly outDir: string;
  readonly artifactDir: string;
  readonly archivePath?: string;
  readonly archiveSha256?: string;
  readonly files: readonly AdapterArtifactFile[];
  readonly manifest: unknown;
  readonly manifestSha256?: string;
}

export interface AdapterInstallTarget {
  readonly profileRoot: string;
  readonly profileName?: string;
}

export interface AdapterInstallEnvironment {
  readonly platform?: 'win32' | 'linux';
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
}

export interface AdapterCheckResult {
  readonly id: string;
  readonly ok: boolean;
  readonly detail?: string;
}

/**
 * 安装后验证结果：必须证明宿主真的加载（loaded）且有 hook 信任状态，
 * 不能只看文件存在。
 */
export interface AdapterVerifyResult {
  readonly ok: boolean;
  readonly loaded: boolean;
  readonly hookTrust: HookTrustStatus;
  readonly productVersion?: string;
  readonly checks: readonly AdapterCheckResult[];
  readonly issues?: readonly string[];
}

export interface AdapterUninstallResult {
  readonly ok: boolean;
  readonly removedPaths?: readonly string[];
  readonly restoredPaths?: readonly string[];
  /** 仍存在/未能移除的路径或项；ok 为 true 时不得留下未披露项。 */
  readonly remaining?: readonly string[];
  readonly error?: string;
  readonly code?: string;
  readonly issues?: readonly string[];
}

/**
 * 适配器宿主 SPI v2（C-P2-03，additive）。
 * - `probe()`：只读，返回安装位置/产品版本/配置根/候选 surface/capability report；
 * - `normalize(tool, args, ctx)`：未知工具落 `unknown`，不得静默放行；
 * - `generate(input)`：确定性、无密钥、无绝对机器路径；
 * - `installPlan(target, env)`：只返回可审阅计划；执行由平台 `InstallDriver` 完成；
 * - `verify(target, env)`：验证宿主实际加载与 hook 信任，不只检查文件；
 * - `uninstall(target, env)`：卸载并如实回报剩余项。
 */
export interface AdapterV2 {
  readonly id: AdapterId;
  readonly contractVersion: AdapterContractVersion;
  probe(options?: AdapterProbeOptions): Promise<AdapterProbeResult>;
  normalize(
    tool: string,
    args: unknown,
    context?: AdapterNormalizeContext,
  ): readonly NormalizedAction[];
  generate(input: AdapterGenerateInput): Promise<AdapterGenerateResult>;
  installPlan(target: AdapterInstallTarget, env?: AdapterInstallEnvironment): Promise<InstallPlan>;
  verify(
    target: AdapterInstallTarget,
    env?: AdapterInstallEnvironment,
  ): Promise<AdapterVerifyResult>;
  uninstall(
    target: AdapterInstallTarget,
    env?: AdapterInstallEnvironment,
  ): Promise<AdapterUninstallResult>;
}

export interface AdapterContractIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function validatePathString(value: unknown, path: string, issues: AdapterContractIssue[]): void {
  if (!isNonEmptyString(value)) {
    issues.push({ code: 'ADAPTER_PLAN_INVALID', path, message: '路径必须是非空字符串' });
  } else if (value.includes('\u0000')) {
    issues.push({ code: 'ADAPTER_PLAN_INVALID', path, message: '路径不得包含 NUL 字符' });
  }
}

/** 校验可审阅安装计划的结构（执行前可审阅、可回滚；不执行任何操作）。 */
export function validateAdapterInstallPlan(input: unknown): readonly AdapterContractIssue[] {
  const issues: AdapterContractIssue[] = [];
  if (!isRecord(input)) {
    return [{ code: 'ADAPTER_PLAN_NOT_OBJECT', path: 'plan', message: '安装计划必须是对象' }];
  }
  if (!isAdapterId(input.adapterId) || !isSelectableAdapterId(input.adapterId)) {
    issues.push({
      code: 'ADAPTER_PLAN_ADAPTER_INVALID',
      path: 'plan.adapterId',
      message: 'adapterId 必须是可选择的合法 AdapterId（claude-code 不可选）',
    });
  }
  if (!isNonEmptyString(input.surface)) {
    issues.push({
      code: 'ADAPTER_PLAN_INVALID',
      path: 'plan.surface',
      message: 'surface 必填且必须是非空字符串',
    });
  }
  if (input.contractVersion !== ADAPTER_CONTRACT_VERSION) {
    issues.push({
      code: 'ADAPTER_PLAN_CONTRACT_VERSION',
      path: 'plan.contractVersion',
      message: `contractVersion 必须为 ${ADAPTER_CONTRACT_VERSION}`,
    });
  }
  validatePathString(input.profileRoot, 'plan.profileRoot', issues);
  if (input.productVersion !== undefined && !isNonEmptyString(input.productVersion)) {
    issues.push({
      code: 'ADAPTER_PLAN_INVALID',
      path: 'plan.productVersion',
      message: 'productVersion 若存在必须是非空字符串',
    });
  }
  if (!Array.isArray(input.operations)) {
    issues.push({
      code: 'ADAPTER_PLAN_INVALID',
      path: 'plan.operations',
      message: 'operations 必须是数组',
    });
  } else {
    input.operations.forEach((operation, index) => {
      const path = `plan.operations[${index}]`;
      if (!isRecord(operation)) {
        issues.push({ code: 'ADAPTER_PLAN_INVALID', path, message: '操作必须是对象' });
        return;
      }
      switch (operation.kind) {
        case 'ensureDirectory': {
          validatePathString(operation.path, `${path}.path`, issues);
          if (
            operation.mode !== undefined &&
            (typeof operation.mode !== 'number' || !Number.isInteger(operation.mode))
          ) {
            issues.push({
              code: 'ADAPTER_PLAN_INVALID',
              path: `${path}.mode`,
              message: 'mode 若存在必须是整数',
            });
          }
          break;
        }
        case 'writeFile': {
          validatePathString(operation.path, `${path}.path`, issues);
          if (typeof operation.content !== 'string') {
            issues.push({
              code: 'ADAPTER_PLAN_INVALID',
              path: `${path}.content`,
              message: 'writeFile.content 必须是字符串',
            });
          }
          if (
            operation.mode !== undefined &&
            (typeof operation.mode !== 'number' || !Number.isInteger(operation.mode))
          ) {
            issues.push({
              code: 'ADAPTER_PLAN_INVALID',
              path: `${path}.mode`,
              message: 'mode 若存在必须是整数',
            });
          }
          break;
        }
        case 'deleteFile': {
          validatePathString(operation.path, `${path}.path`, issues);
          if (
            operation.expectedSha256 !== undefined &&
            !isNonEmptyString(operation.expectedSha256)
          ) {
            issues.push({
              code: 'ADAPTER_PLAN_INVALID',
              path: `${path}.expectedSha256`,
              message: 'expectedSha256 若存在必须是非空字符串',
            });
          }
          break;
        }
        case 'runCommand': {
          if (
            !Array.isArray(operation.argv) ||
            operation.argv.length === 0 ||
            !operation.argv.every((arg) => isNonEmptyString(arg))
          ) {
            issues.push({
              code: 'ADAPTER_PLAN_INVALID',
              path: `${path}.argv`,
              message: 'runCommand.argv 必须是非空字符串数组（不能经 shell 拼接）',
            });
          }
          if (operation.cwd !== undefined) {
            validatePathString(operation.cwd, `${path}.cwd`, issues);
          }
          if (operation.env !== undefined) {
            if (!isRecord(operation.env)) {
              issues.push({
                code: 'ADAPTER_PLAN_INVALID',
                path: `${path}.env`,
                message: 'env 若存在必须是字符串映射对象',
              });
            } else {
              for (const [key, value] of Object.entries(operation.env)) {
                if (!isNonEmptyString(key) || typeof value !== 'string') {
                  issues.push({
                    code: 'ADAPTER_PLAN_INVALID',
                    path: `${path}.env.${key}`,
                    message: 'env 的键/值必须是字符串',
                  });
                }
              }
            }
          }
          if (
            operation.timeoutMs !== undefined &&
            (typeof operation.timeoutMs !== 'number' ||
              !Number.isFinite(operation.timeoutMs) ||
              operation.timeoutMs <= 0)
          ) {
            issues.push({
              code: 'ADAPTER_PLAN_INVALID',
              path: `${path}.timeoutMs`,
              message: 'timeoutMs 若存在必须是正数',
            });
          }
          break;
        }
        default: {
          issues.push({
            code: 'ADAPTER_PLAN_INVALID',
            path: `${path}.kind`,
            message: '未知操作类型',
          });
        }
      }
    });
  }
  if (!Array.isArray(input.backupPaths)) {
    issues.push({
      code: 'ADAPTER_PLAN_INVALID',
      path: 'plan.backupPaths',
      message: 'backupPaths 必须是数组（可为空）',
    });
  } else {
    input.backupPaths.forEach((entry: unknown, index: number) => {
      const path = `plan.backupPaths[${index}]`;
      if (!isRecord(entry)) {
        issues.push({ code: 'ADAPTER_PLAN_INVALID', path, message: '备份项必须是对象' });
        return;
      }
      validatePathString(entry.path, `${path}.path`, issues);
      if (entry.reason !== undefined && typeof entry.reason !== 'string') {
        issues.push({
          code: 'ADAPTER_PLAN_INVALID',
          path: `${path}.reason`,
          message: 'reason 若存在必须是字符串',
        });
      }
    });
  }
  if (
    !Array.isArray(input.rollbackSteps) ||
    !input.rollbackSteps.every((entry) => isNonEmptyString(entry))
  ) {
    issues.push({
      code: 'ADAPTER_PLAN_INVALID',
      path: 'plan.rollbackSteps',
      message: 'rollbackSteps 必须是非空字符串数组',
    });
  } else if (
    Array.isArray(input.operations) &&
    input.operations.length > 0 &&
    input.rollbackSteps.length === 0
  ) {
    issues.push({
      code: 'ADAPTER_PLAN_ROLLBACK_MISSING',
      path: 'plan.rollbackSteps',
      message: '有变更操作的计划必须给出回滚点/回滚步骤',
    });
  }
  if (
    input.reviewNotes !== undefined &&
    (!Array.isArray(input.reviewNotes) ||
      !input.reviewNotes.every((entry) => isNonEmptyString(entry)))
  ) {
    issues.push({
      code: 'ADAPTER_PLAN_INVALID',
      path: 'plan.reviewNotes',
      message: 'reviewNotes 若存在必须是非空字符串数组',
    });
  }
  return issues;
}

/** 校验 `probe()` 结果与其中每个 capability report。 */
export function validateAdapterProbeResult(input: unknown): readonly AdapterContractIssue[] {
  const issues: AdapterContractIssue[] = [];
  if (!isRecord(input)) {
    return [{ code: 'ADAPTER_PROBE_NOT_OBJECT', path: 'probe', message: '探测结果必须是对象' }];
  }
  if (!isAdapterId(input.adapterId) || !isSelectableAdapterId(input.adapterId)) {
    issues.push({
      code: 'ADAPTER_PROBE_ADAPTER_INVALID',
      path: 'probe.adapterId',
      message: 'adapterId 必须是可选择的合法 AdapterId（claude-code 不可选）',
    });
  }
  if (input.contractVersion !== ADAPTER_CONTRACT_VERSION) {
    issues.push({
      code: 'ADAPTER_PROBE_CONTRACT_VERSION',
      path: 'probe.contractVersion',
      message: `contractVersion 必须为 ${ADAPTER_CONTRACT_VERSION}`,
    });
  }
  if (typeof input.probedAt !== 'string' || !Number.isFinite(Date.parse(input.probedAt))) {
    issues.push({
      code: 'ADAPTER_PROBE_TIME_INVALID',
      path: 'probe.probedAt',
      message: 'probedAt 必须是可解析的时间字符串',
    });
  }
  if (input.installPath !== undefined) {
    validatePathString(input.installPath, 'probe.installPath', issues);
  }
  if (input.configRoot !== undefined) {
    validatePathString(input.configRoot, 'probe.configRoot', issues);
  }
  if (!Array.isArray(input.surfaces) || input.surfaces.length === 0) {
    issues.push({
      code: 'ADAPTER_PROBE_SURFACES_INVALID',
      path: 'probe.surfaces',
      message: 'surfaces 必须是非空数组（未安装也应给出候选 surface）',
    });
  } else {
    input.surfaces.forEach((surface, index: number) => {
      const path = `probe.surfaces[${index}]`;
      if (!isRecord(surface)) {
        issues.push({ code: 'ADAPTER_PROBE_INVALID', path, message: 'surface 项必须是对象' });
        return;
      }
      if (!isNonEmptyString(surface.surface)) {
        issues.push({
          code: 'ADAPTER_PROBE_INVALID',
          path: `${path}.surface`,
          message: 'surface 必填且必须是非空字符串',
        });
      }
      if (typeof surface.installed !== 'boolean') {
        issues.push({
          code: 'ADAPTER_PROBE_INVALID',
          path: `${path}.installed`,
          message: 'installed 必须是布尔值',
        });
      }
      if (surface.installPath !== undefined) {
        validatePathString(surface.installPath, `${path}.installPath`, issues);
      }
      if (surface.configRoot !== undefined) {
        validatePathString(surface.configRoot, `${path}.configRoot`, issues);
      }
      for (const issue of validateAdapterCapabilityReport(surface.report)) {
        issues.push({
          code: issue.code,
          path: `${path}.report.${issue.path.replace(/^capabilityReport\.?/, '')}`,
          message: issue.message,
        });
      }
      if (isRecord(surface.report)) {
        if (surface.report.adapterId !== input.adapterId) {
          issues.push({
            code: 'ADAPTER_PROBE_REPORT_MISMATCH',
            path: `${path}.report.adapterId`,
            message: '能力报告的 adapterId 与探测结果不一致',
          });
        }
        if (surface.report.surface !== surface.surface) {
          issues.push({
            code: 'ADAPTER_PROBE_REPORT_MISMATCH',
            path: `${path}.report.surface`,
            message: '能力报告的 surface 与探测项不一致',
          });
        }
      }
    });
  }
  return issues;
}

/** 校验生成结果结构（确定性由实现与契约测试验证）。 */
export function validateAdapterGenerateResult(input: unknown): readonly AdapterContractIssue[] {
  const issues: AdapterContractIssue[] = [];
  if (!isRecord(input)) {
    return [{ code: 'ADAPTER_GENERATE_NOT_OBJECT', path: 'result', message: '生成结果必须是对象' }];
  }
  if (!isAdapterId(input.adapterId) || !isSelectableAdapterId(input.adapterId)) {
    issues.push({
      code: 'ADAPTER_GENERATE_ADAPTER_INVALID',
      path: 'result.adapterId',
      message: 'adapterId 必须是可选择的合法 AdapterId（claude-code 不可选）',
    });
  }
  if (input.contractVersion !== ADAPTER_CONTRACT_VERSION) {
    issues.push({
      code: 'ADAPTER_GENERATE_CONTRACT_VERSION',
      path: 'result.contractVersion',
      message: `contractVersion 必须为 ${ADAPTER_CONTRACT_VERSION}`,
    });
  }
  for (const key of ['name', 'version', 'outDir', 'artifactDir'] as const) {
    if (!isNonEmptyString(input[key])) {
      issues.push({
        code: 'ADAPTER_GENERATE_INVALID',
        path: `result.${key}`,
        message: `${key} 必填且必须是非空字符串`,
      });
    }
  }
  if (!Array.isArray(input.files)) {
    issues.push({
      code: 'ADAPTER_GENERATE_INVALID',
      path: 'result.files',
      message: 'files 必须是数组',
    });
  } else {
    input.files.forEach((file, index: number) => {
      const path = `result.files[${index}]`;
      if (!isRecord(file)) {
        issues.push({ code: 'ADAPTER_GENERATE_INVALID', path, message: '文件项必须是对象' });
        return;
      }
      if (!isNonEmptyString(file.path)) {
        issues.push({
          code: 'ADAPTER_GENERATE_INVALID',
          path: `${path}.path`,
          message: 'path 必须是非空字符串',
        });
      }
      if (!isNonEmptyString(file.sha256)) {
        issues.push({
          code: 'ADAPTER_GENERATE_INVALID',
          path: `${path}.sha256`,
          message: 'sha256 必须是非空字符串',
        });
      }
      if (typeof file.size !== 'number' || !Number.isInteger(file.size) || file.size < 0) {
        issues.push({
          code: 'ADAPTER_GENERATE_INVALID',
          path: `${path}.size`,
          message: 'size 必须是非负整数',
        });
      }
    });
  }
  if (!('manifest' in input)) {
    issues.push({
      code: 'ADAPTER_GENERATE_INVALID',
      path: 'result.manifest',
      message: 'manifest 必填',
    });
  }
  return issues;
}

/** 校验安装后验证结果：ok 不得掩盖未加载或未受信任的 hook。 */
export function validateAdapterVerifyResult(input: unknown): readonly AdapterContractIssue[] {
  const issues: AdapterContractIssue[] = [];
  if (!isRecord(input)) {
    return [{ code: 'ADAPTER_VERIFY_NOT_OBJECT', path: 'verify', message: '验证结果必须是对象' }];
  }
  if (typeof input.ok !== 'boolean') {
    issues.push({ code: 'ADAPTER_VERIFY_INVALID', path: 'verify.ok', message: 'ok 必须是布尔值' });
  }
  if (typeof input.loaded !== 'boolean') {
    issues.push({
      code: 'ADAPTER_VERIFY_INVALID',
      path: 'verify.loaded',
      message: 'loaded 必须是布尔值（不能只看文件存在）',
    });
  }
  if (!(HOOK_TRUST_STATUSES as readonly unknown[]).includes(input.hookTrust)) {
    issues.push({
      code: 'ADAPTER_VERIFY_INVALID',
      path: 'verify.hookTrust',
      message: 'hookTrust 必须是 trusted/needs-review/unknown',
    });
  }
  if (input.ok === true && input.loaded !== true) {
    issues.push({
      code: 'ADAPTER_VERIFY_LOADED_REQUIRED',
      path: 'verify.ok',
      message: 'ok=true 时必须证明宿主实际加载（loaded=true）',
    });
  }
  if (input.ok === true && input.hookTrust !== 'trusted') {
    issues.push({
      code: 'ADAPTER_VERIFY_TRUST_REQUIRED',
      path: 'verify.hookTrust',
      message: 'ok=true 时必须确认 hook 受信任（trusted）；未信任需提示用户审查',
    });
  }
  if (!Array.isArray(input.checks)) {
    issues.push({
      code: 'ADAPTER_VERIFY_INVALID',
      path: 'verify.checks',
      message: 'checks 必须是数组',
    });
  } else {
    input.checks.forEach((check, index: number) => {
      const path = `verify.checks[${index}]`;
      if (!isRecord(check) || !isNonEmptyString(check.id) || typeof check.ok !== 'boolean') {
        issues.push({
          code: 'ADAPTER_VERIFY_INVALID',
          path,
          message: 'check 必须含非空 id 与布尔 ok',
        });
      }
    });
  }
  return issues;
}

/** 校验卸载结果。 */
export function validateAdapterUninstallResult(input: unknown): readonly AdapterContractIssue[] {
  const issues: AdapterContractIssue[] = [];
  if (!isRecord(input)) {
    return [
      { code: 'ADAPTER_UNINSTALL_NOT_OBJECT', path: 'uninstall', message: '卸载结果必须是对象' },
    ];
  }
  if (typeof input.ok !== 'boolean') {
    issues.push({
      code: 'ADAPTER_UNINSTALL_INVALID',
      path: 'uninstall.ok',
      message: 'ok 必须是布尔值',
    });
  }
  for (const key of ['removedPaths', 'restoredPaths', 'remaining', 'issues'] as const) {
    if (input[key] !== undefined && !isStringArray(input[key])) {
      issues.push({
        code: 'ADAPTER_UNINSTALL_INVALID',
        path: `uninstall.${key}`,
        message: `${key} 若存在必须是字符串数组`,
      });
    }
  }
  if (input.ok === true && Array.isArray(input.remaining) && input.remaining.length > 0) {
    issues.push({
      code: 'ADAPTER_UNINSTALL_REMAINING',
      path: 'uninstall.remaining',
      message: 'ok=true 时不得仍有未披露的剩余项',
    });
  }
  return issues;
}

/** 校验对象是否满足 AdapterV2 接口形状（不执行任何方法）。 */
export function validateAdapterV2(input: unknown): readonly AdapterContractIssue[] {
  const issues: AdapterContractIssue[] = [];
  if (!isRecord(input)) {
    return [{ code: 'ADAPTER_V2_NOT_OBJECT', path: 'adapter', message: '适配器必须是对象' }];
  }
  if (!isAdapterId(input.id) || !isSelectableAdapterId(input.id)) {
    issues.push({
      code: 'ADAPTER_V2_ADAPTER_INVALID',
      path: 'adapter.id',
      message: 'id 必须是可选择的合法 AdapterId（claude-code 不可选）',
    });
  }
  if (input.contractVersion !== ADAPTER_CONTRACT_VERSION) {
    issues.push({
      code: 'ADAPTER_V2_CONTRACT_VERSION',
      path: 'adapter.contractVersion',
      message: `contractVersion 必须为 ${ADAPTER_CONTRACT_VERSION}`,
    });
  }
  for (const method of ['probe', 'normalize', 'generate', 'installPlan', 'verify', 'uninstall']) {
    if (typeof input[method] !== 'function') {
      issues.push({
        code: 'ADAPTER_V2_METHOD_MISSING',
        path: `adapter.${method}`,
        message: `AdapterV2 必须实现 ${method}()`,
      });
    }
  }
  return issues;
}
