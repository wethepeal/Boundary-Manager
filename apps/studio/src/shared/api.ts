import type { NetPolicyConfig } from '@boundary-manager/net';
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

export interface SaveConfigResponse extends ConfigResponse {
  readonly netSync?: NetSyncResult;
}

/** 保存网络配置时启用 features.net；否则快照不会编译 net 规则。 */
export function configWithNetEnabled(config: BoundaryConfig, net: NetPolicyConfig): BoundaryConfig {
  return {
    ...config,
    net,
    features: { ...(config.features ?? {}), net: true },
  };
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
