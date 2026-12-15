import type { NetPolicyConfig } from '@boundary-manager/net';
import type { AppPolicyConfig } from '@boundary-manager/app';
import type {
  ScanLevel,
  ScanPolicyConfig,
  ScanProgress,
  ScanReport,
  ScanSummary,
} from '@boundary-manager/scan';
import type { TwoFactorPolicyConfig, VaultPolicyConfig } from '@boundary-manager/vault';
import type {
  ApiIssue,
  ArtifactSummary,
  AuditEventSummary,
  BoundaryConfig,
  BuildResponse,
  ConfigResponse,
  DirectoryResponse,
  EnvironmentInfo,
  EvidenceExportResponse,
  RootsResponse,
} from './types';

export class StudioApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly issues: readonly ApiIssue[];

  constructor(status: number, code: string, message: string, issues: readonly ApiIssue[] = []) {
    super(message);
    this.name = 'StudioApiError';
    this.status = status;
    this.code = code;
    this.issues = issues;
  }
}

export interface ResolvedDirectoryResponse extends DirectoryResponse {
  readonly ancestors: readonly string[];
}

export type DirectoryInputResult =
  { readonly ok: true; readonly path: string } | { readonly ok: false; readonly message: string };

export type NetSyncStatus = 'synced' | 'skipped' | 'unavailable' | 'failed';

export interface NetSyncResult {
  readonly status: NetSyncStatus;
  readonly message: string;
}

export type AppSyncStatus = 'synced' | 'skipped' | 'unavailable' | 'failed';

export interface AppSyncResult {
  readonly status: AppSyncStatus;
  readonly message: string;
}

export interface SaveConfigResponse extends ConfigResponse {
  readonly netSync?: NetSyncResult;
  readonly appSync?: AppSyncResult;
  readonly vaultSync?: VaultSyncResult;
  readonly scanSync?: ScanSyncResult;
}

export type VaultSyncStatus = 'synced' | 'skipped' | 'unavailable' | 'failed';

export interface VaultSyncResult {
  readonly status: VaultSyncStatus;
  readonly message: string;
}

export type ScanSyncStatus = 'synced' | 'skipped' | 'unavailable' | 'failed';

export interface ScanSyncResult {
  readonly status: ScanSyncStatus;
  readonly message: string;
}

/** 保存网络配置时启用 features.net；否则快照不会编译 net 规则。 */
export function configWithNetEnabled(config: BoundaryConfig, net: NetPolicyConfig): BoundaryConfig {
  return {
    ...config,
    net,
    features: { ...(config.features ?? {}), net: true },
  };
}

/** 保存软件禁用配置时启用 features.app；否则快照不会编译 app 规则。 */
export function configWithAppEnabled(config: BoundaryConfig, app: AppPolicyConfig): BoundaryConfig {
  return {
    ...config,
    app,
    features: { ...(config.features ?? {}), app: true },
  };
}

/** 保存加密库配置时启用 features.vault（可选同时启用 features.twoFactor）。 */
export function configWithVaultEnabled(
  config: BoundaryConfig,
  vault: VaultPolicyConfig,
  options: { readonly twoFactor?: boolean; readonly twoFactorPolicy?: TwoFactorPolicyConfig } = {},
): BoundaryConfig {
  return {
    ...config,
    vault,
    ...(options.twoFactorPolicy === undefined ? {} : { twoFactor: options.twoFactorPolicy }),
    features: {
      ...(config.features ?? {}),
      vault: true,
      ...(options.twoFactor === true ? { twoFactor: true } : {}),
    },
  };
}

/** 保存扫描配置时启用 features.scan；否则 Studio 概览卡片与配置状态不一致。 */
export function configWithScanEnabled(
  config: BoundaryConfig,
  scan: ScanPolicyConfig,
): BoundaryConfig {
  return {
    ...config,
    scan,
    features: { ...(config.features ?? {}), scan: true },
  };
}

export interface AppRuleSummary {
  readonly id?: string;
  readonly matchBy?: string;
  readonly value: string;
  readonly blockLaunch?: boolean;
  readonly blockBackground?: boolean;
  readonly humanLaunch?: string;
  readonly enabled?: boolean;
  readonly tags?: readonly string[];
  readonly note?: string;
}

export interface AppConfigSummary {
  readonly monitor?: boolean;
  readonly pollIntervalMs?: number;
  readonly sessionWindowMs?: number;
  readonly rules?: readonly AppRuleSummary[];
}

export interface AppDaemonStatus {
  readonly ok: boolean;
  readonly module: 'app';
  readonly monitor: {
    readonly enabled: boolean;
    readonly running: boolean;
    readonly sampler: string;
    readonly baseline: boolean;
    readonly totalProcesses: number;
    readonly pollIntervalMs: number;
    readonly sessionWindowMs: number;
    readonly lastSampleAt?: string;
    readonly lastSampleMs: number;
    readonly lastAnalysisMs: number;
    readonly cpuEstimatePercent: number | null;
    readonly samples: number;
    readonly failures: number;
    readonly lastError?: string;
  };
  readonly rules: {
    readonly total: number;
    readonly enabled: number;
    readonly blockLaunch: number;
    readonly blockBackground: number;
  };
  readonly agents: readonly number[];
  readonly activeSessions: readonly string[];
  readonly interrupts: { readonly pending: number; readonly latestSeq: number };
  readonly humanIgnored: number;
  readonly events: number;
  readonly configPath?: string;
}

export interface AppDaemonStatusEnvelope {
  readonly available: boolean;
  readonly status?: AppDaemonStatus;
  readonly reason?: string;
}

export interface AppProcessEventSummary {
  readonly id: string;
  readonly ts: string;
  readonly type: string;
  readonly pid: number;
  readonly ppid: number;
  readonly name: string;
  readonly exe?: string;
  readonly parentChain: readonly { readonly pid: number; readonly name: string }[];
  readonly ruleId: string;
  readonly origin: string;
  readonly killed: boolean;
  readonly killFailed: boolean;
  readonly error?: string;
}

export interface AppEventsEnvelope {
  readonly available?: boolean;
  readonly events: readonly AppProcessEventSummary[];
  readonly total: number;
  readonly reason?: string;
}

export interface AppInventoryApp {
  readonly id: string;
  readonly name: string;
  readonly exe?: string;
  readonly publisher?: string;
  readonly version?: string;
  readonly installLocation?: string;
  readonly source: string;
  readonly hash?: string;
}

export interface AppInventoryEnvelope {
  readonly available: boolean;
  readonly apps: readonly AppInventoryApp[];
  readonly sources: readonly {
    readonly source: string;
    readonly ok: boolean;
    readonly count: number;
    readonly error?: string;
  }[];
  readonly durationMs: number;
  readonly platform: string;
  readonly reason?: string;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    throw new StudioApiError(
      0,
      'BM_STUDIO_UNREACHABLE',
      `无法连接 Studio 本机服务：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const text = await response.text();
  let payload: unknown;
  try {
    payload = text === '' ? undefined : (JSON.parse(text) as unknown);
  } catch {
    payload = undefined;
  }
  if (!response.ok) {
    const error =
      (payload as
        { error?: { code?: string; message?: string }; issues?: ApiIssue[] } | undefined) ?? {};
    throw new StudioApiError(
      response.status,
      error.error?.code ?? 'BM_STUDIO_ERROR',
      error.error?.message ?? `请求失败（HTTP ${response.status}）`,
      error.issues ?? [],
    );
  }
  return payload as T;
}

function jsonInit(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
}

export function getEnvironment(): Promise<EnvironmentInfo> {
  return request<EnvironmentInfo>('/api/environment');
}

export function getConfig(): Promise<ConfigResponse> {
  return request<ConfigResponse>('/api/config');
}

export function saveConfig(config: BoundaryConfig): Promise<SaveConfigResponse> {
  return request<SaveConfigResponse>('/api/config', jsonInit('PUT', { config }));
}

export function upsertRule(input: {
  readonly path: string;
  readonly level: number;
  readonly inherit?: boolean;
  readonly note?: string;
  readonly responseOverrides?: Record<string, string>;
  readonly exceptions?: readonly Record<string, unknown>[];
}): Promise<{ readonly config: BoundaryConfig }> {
  return request<{ readonly config: BoundaryConfig }>('/api/guard/rules', jsonInit('POST', input));
}

export function deleteRule(input: {
  readonly path?: string;
  readonly id?: string;
}): Promise<{ readonly config: BoundaryConfig }> {
  return request<{ readonly config: BoundaryConfig }>(
    '/api/guard/rules/delete',
    jsonInit('POST', input),
  );
}

export function addAllowlist(input: {
  readonly exePath: string;
  readonly guardRuleId?: string;
  readonly confirmShell?: boolean;
  readonly note?: string;
}): Promise<{
  readonly config: BoundaryConfig;
  readonly entry: unknown;
  readonly adminEvent: unknown;
}> {
  return request('/api/guard/allowlist', jsonInit('POST', input));
}

export function deleteAllowlist(input: {
  readonly exePath: string;
}): Promise<{ readonly config: BoundaryConfig }> {
  return request('/api/guard/allowlist/delete', jsonInit('POST', input));
}

export function getRoots(): Promise<RootsResponse> {
  return request<RootsResponse>('/api/fs/roots');
}

export function listDirectory(path: string): Promise<DirectoryResponse> {
  return request<DirectoryResponse>(`/api/fs/list?path=${encodeURIComponent(path)}`);
}

export function resolveDirectory(path: string): Promise<ResolvedDirectoryResponse> {
  return request<ResolvedDirectoryResponse>(`/api/fs/resolve?path=${encodeURIComponent(path)}`);
}

function normalizeWindowsDirectoryPath(value: string): string {
  const slashes = value.replace(/\//g, '\\');
  if (slashes.startsWith('\\\\')) {
    const parts = slashes
      .slice(2)
      .split('\\')
      .filter((part) => part !== '');
    return `\\\\${parts.join('\\')}`;
  }
  const drive = slashes.slice(0, 2);
  const parts = slashes
    .slice(2)
    .split('\\')
    .filter((part) => part !== '');
  return parts.length === 0 ? `${drive}\\` : `${drive}\\${parts.join('\\')}`;
}

function normalizePosixDirectoryPath(value: string): string {
  const parts = value.split('/').filter((part) => part !== '');
  return parts.length === 0 ? '/' : `/${parts.join('/')}`;
}

/**
 * 浏览器端输入清洗：只处理空格、首尾引号、分隔符与尾随分隔符，不探测文件系统。
 * 是否存在、是否可读、实际大小写一律交给服务端 `/api/fs/resolve` 判定。
 */
export function parseDirectoryInput(raw: string): DirectoryInputResult {
  let value = raw.trim();
  while (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' || first === "'") && last === first) {
      value = value.slice(1, -1).trim();
    } else {
      break;
    }
  }
  if (value === '') {
    return { ok: false, message: '请输入要定位的目录路径。' };
  }
  if (value.includes('\0')) {
    return { ok: false, message: '路径包含非法字符，请重新输入。' };
  }
  if (/^[A-Za-z]:[\\/]/.test(value) || /^\\\\/.test(value) || /^\/\/[^/]/.test(value)) {
    return { ok: true, path: normalizeWindowsDirectoryPath(value) };
  }
  if (value.startsWith('/')) {
    return { ok: true, path: normalizePosixDirectoryPath(value) };
  }
  return {
    ok: false,
    message: '只支持绝对目录路径，例如 C:\\Users\\name 或 /path。',
  };
}

export function buildArtifact(): Promise<BuildResponse> {
  return request<BuildResponse>('/api/build', jsonInit('POST', {}));
}

export function getArtifacts(): Promise<{
  readonly artifacts: readonly ArtifactSummary[];
  readonly artifactsDir: string;
}> {
  return request('/api/artifacts');
}

export function getAuditEvents(
  limit = 50,
): Promise<{ readonly events: readonly AuditEventSummary[] }> {
  return request(`/api/audit/events?limit=${limit}`);
}

export function exportEvidence(input: {
  readonly sessionId: string;
  readonly from: string;
  readonly to: string;
  readonly outDir?: string;
  readonly protectionMode?: 'soft' | 'hard';
}): Promise<EvidenceExportResponse> {
  return request<EvidenceExportResponse>('/api/evidence/export', jsonInit('POST', input));
}

export function getAppStatus(): Promise<AppDaemonStatusEnvelope> {
  return request<AppDaemonStatusEnvelope>('/api/app/status');
}

export function getAppEvents(limit = 20): Promise<AppEventsEnvelope> {
  return request<AppEventsEnvelope>(`/api/app/events?limit=${limit}`);
}

export function getAppInventory(): Promise<AppInventoryEnvelope> {
  return request<AppInventoryEnvelope>('/api/app/inventory');
}

export interface VaultEntryMetadata {
  readonly name: string;
  readonly purpose: string;
  readonly tags: readonly string[];
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt?: string;
  readonly note?: string;
}

export interface VaultEntriesResponse {
  readonly entries: readonly VaultEntryMetadata[];
}

export interface VaultStatusResponse {
  readonly ok: boolean;
  readonly module: 'vault';
  readonly entries: { readonly total: number; readonly active: number; readonly deleted: number };
  readonly kekProvider: {
    readonly id: string;
    readonly osBound: boolean;
    readonly description: string;
  };
  readonly twoFactor: TwoFactorStatusResponse;
  readonly config: {
    readonly vault: VaultPolicyConfig;
    readonly twoFactor: TwoFactorPolicyConfig;
    readonly features: { readonly vault: boolean; readonly twoFactor: boolean };
  };
  readonly mcp: { readonly endpoint: string; readonly tools: readonly string[] };
  readonly configPath: string;
}

export interface TwoFactorStatusResponse {
  readonly ok: boolean;
  readonly module: 'twofa';
  readonly totpEnrolled: boolean;
  readonly totpLocked: boolean;
  readonly lockedUntil?: string;
  readonly totpFailures: number;
  readonly totpMaxFailures: number;
  readonly totpPeriodSeconds: number;
  readonly totpDigits: number;
  readonly pendingChallenges: number;
  readonly expiredChallenges: number;
  readonly totalChallenges: number;
  readonly rememberGrants: number;
  readonly config: {
    readonly challengeTtlMs: number;
    readonly leaseTtlMs: number;
    readonly readLeaseTtlMs: number;
    readonly rememberTtlMs: number;
    readonly totpMaxFailures: number;
    readonly totpLockMs: number;
    readonly totpPeriodSeconds: number;
    readonly totpDigits: number;
  };
}

export interface TwoFactorChallengeSummary {
  readonly id: string;
  readonly intentDigest: string;
  readonly nonce: string;
  readonly status: 'pending' | 'approved' | 'denied' | 'expired';
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly decidedAt?: string;
  readonly approvedBy?: 'totp' | 'confirm';
  readonly actionKind?: string;
  readonly target?: string;
  readonly scopeKey: string;
  readonly policy?: string;
  readonly leaseExpiresAt?: string;
}

export interface TwoFactorEnrollment {
  readonly secret: string;
  readonly uri: string;
  readonly accountName: string;
  readonly issuer: string;
  readonly digits: number;
  readonly periodSeconds: number;
  readonly algorithm: string;
  readonly createdAt: string;
}

export interface TwoFactorApproveResponse {
  readonly challenge: TwoFactorChallengeSummary;
  readonly lease: {
    readonly leaseId: string;
    readonly expiresAt: string;
    readonly token: string;
  };
  readonly remembered: boolean;
}

export function getVaultStatus(): Promise<VaultStatusResponse> {
  return request<VaultStatusResponse>('/api/vault/status');
}

export function getVaultEntries(): Promise<VaultEntriesResponse> {
  return request<VaultEntriesResponse>('/api/vault/entries');
}

export function createVaultEntry(input: {
  readonly name: string;
  readonly value: string;
  readonly purpose?: string;
  readonly tags?: readonly string[];
  readonly note?: string;
}): Promise<{ readonly entry: VaultEntryMetadata }> {
  return request<{ readonly entry: VaultEntryMetadata }>(
    '/api/vault/entries',
    jsonInit('POST', input),
  );
}

export function deleteVaultEntry(name: string): Promise<{ readonly entry: VaultEntryMetadata }> {
  return request<{ readonly entry: VaultEntryMetadata }>(
    '/api/vault/entries/delete',
    jsonInit('POST', { name }),
  );
}

export function purgeVaultEntry(
  name: string,
): Promise<{ readonly result: { readonly name: string; readonly purged: boolean } }> {
  return request('/api/vault/entries/purge', jsonInit('POST', { name, confirm: true }));
}

export function rotateVaultEntry(name: string): Promise<{ readonly entry: VaultEntryMetadata }> {
  return request<{ readonly entry: VaultEntryMetadata }>(
    '/api/vault/entries/rotate',
    jsonInit('POST', { name }),
  );
}

export function getTwoFactorStatus(): Promise<TwoFactorStatusResponse> {
  return request<TwoFactorStatusResponse>('/api/2fa/status');
}

export function enrollTotp(
  accountName?: string,
): Promise<{ readonly enrollment: TwoFactorEnrollment }> {
  return request<{ readonly enrollment: TwoFactorEnrollment }>(
    '/api/2fa/totp/enroll',
    jsonInit('POST', accountName === undefined ? {} : { accountName }),
  );
}

export function getTwoFactorChallenges(): Promise<{
  readonly challenges: readonly TwoFactorChallengeSummary[];
}> {
  return request('/api/2fa/challenges');
}

export function createTwoFactorChallenge(input: {
  readonly intent?: unknown;
  readonly actionKind?: string;
  readonly target?: string;
  readonly scopeKey?: string;
  readonly ttlMs?: number;
}): Promise<{
  readonly challenge: TwoFactorChallengeSummary;
  readonly remembered: boolean;
  readonly lease?: { readonly leaseId: string; readonly expiresAt: string; readonly token: string };
}> {
  return request('/api/2fa/challenges', jsonInit('POST', input));
}

export function approveTwoFactorChallenge(
  id: string,
  input: {
    readonly method: 'totp' | 'confirm';
    readonly code?: string;
    readonly remember?: boolean;
  },
): Promise<TwoFactorApproveResponse> {
  return request<TwoFactorApproveResponse>(
    `/api/2fa/challenges/${encodeURIComponent(id)}/approve`,
    jsonInit('POST', input),
  );
}

export function denyTwoFactorChallenge(
  id: string,
): Promise<{ readonly challenge: TwoFactorChallengeSummary }> {
  return request(`/api/2fa/challenges/${encodeURIComponent(id)}/deny`, jsonInit('POST', {}));
}

export function verifyTwoFactorLease(
  lease: string,
  intentDigest: string,
): Promise<{ readonly ok: boolean }> {
  return request('/api/2fa/leases/verify', jsonInit('POST', { lease, intentDigest }));
}

export interface ScanRunSummaryView {
  readonly id: string;
  readonly root: string;
  readonly status: 'running' | 'completed' | 'cancelled' | 'failed';
  readonly createdAt: string;
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly showSecrets: boolean;
  readonly historyRequested: boolean;
  readonly progress: ScanProgress;
  readonly error?: string;
  readonly summary?: ScanSummary;
  readonly report?: ScanReport;
}

export interface ScanStatusResponse {
  readonly available: boolean;
  readonly status?: {
    readonly ok: boolean;
    readonly module: 'scan';
    readonly rulesVersion: string;
    readonly ruleCount: number;
    readonly rules: readonly {
      readonly id: string;
      readonly name: string;
      readonly category: string;
      readonly level: ScanLevel;
      readonly kind: string;
    }[];
    readonly config: ScanPolicyConfig;
    readonly features: { readonly scan: boolean };
    readonly configPath: string | null;
    readonly activeRuns: number;
    readonly totalRuns: number;
  };
  readonly reason?: string;
}

export interface ScanRunsResponse {
  readonly runs: readonly ScanRunSummaryView[];
}

export interface ScanRunResponse {
  readonly run: ScanRunSummaryView;
}

export interface ScanReportResponse {
  readonly format: 'json' | 'md' | 'sarif';
  readonly content: string;
}

export function getScanStatus(): Promise<ScanStatusResponse> {
  return request<ScanStatusResponse>('/api/scan/status');
}

export function listScanRuns(): Promise<ScanRunsResponse> {
  return request<ScanRunsResponse>('/api/scan/runs');
}

export function startScanRun(input: {
  readonly path: string;
  readonly showSecrets?: boolean;
  readonly confirmShowSecrets?: boolean;
  readonly history?: boolean;
  readonly minLevel?: ScanLevel;
}): Promise<ScanRunResponse> {
  return request<ScanRunResponse>('/api/scan/runs', jsonInit('POST', input));
}

export function getScanRun(id: string): Promise<ScanRunResponse> {
  return request<ScanRunResponse>(`/api/scan/runs/${encodeURIComponent(id)}`);
}

export function cancelScanRun(id: string): Promise<ScanRunResponse> {
  return request<ScanRunResponse>(
    `/api/scan/runs/${encodeURIComponent(id)}/cancel`,
    jsonInit('POST', {}),
  );
}

export function getScanReport(
  id: string,
  format: 'json' | 'md' | 'sarif',
): Promise<ScanReportResponse> {
  return request<ScanReportResponse>(
    `/api/scan/runs/${encodeURIComponent(id)}/report`,
    jsonInit('POST', { format }),
  );
}
