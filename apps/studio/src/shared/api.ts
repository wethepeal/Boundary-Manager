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

export function saveConfig(config: BoundaryConfig): Promise<ConfigResponse> {
  return request<ConfigResponse>('/api/config', jsonInit('PUT', { config }));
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
