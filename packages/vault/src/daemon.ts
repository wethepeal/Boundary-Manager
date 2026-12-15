import { userInfo, hostname } from 'node:os';
import { resolveDefaultKekProvider, type KekProvider } from '@boundary-manager/crypto';
import { handleMcpMessage, type McpHttpResult } from './mcp.js';
import { VaultService, type VaultServiceConfigInput } from './service.js';
import type { CommandRunner } from './command-runner.js';
import { VaultConfigError, VaultError } from './types.js';

export interface VaultAuditSinkLike {
  appendEvent(draft: {
    readonly id: string;
    readonly ts: string;
    readonly kind: 'decision' | 'action' | 'alert' | 'admin' | 'scan';
    readonly action?: unknown;
    readonly decision?: unknown;
    readonly human?: unknown;
  }): { readonly id: string; readonly seq: number; readonly hash: string };
}

export interface VaultRouteRequest {
  readonly method: string;
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
  readonly query: { get(name: string): string | null };
  readonly headers: unknown;
  readonly body: unknown;
}

export interface VaultRouteResponse {
  readonly status?: number;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

export type VaultRouteHandler = (
  req: VaultRouteRequest,
) => VaultRouteResponse | Promise<VaultRouteResponse>;

export interface VaultRouteSpec {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly path: string;
  readonly handler: VaultRouteHandler;
  readonly auth?: boolean;
}

export interface VaultRouterLike {
  add(route: VaultRouteSpec): void;
}

export interface VaultDaemonContextLike {
  readonly dataDir: string;
  readonly audit: VaultAuditSinkLike;
  readonly router: VaultRouterLike;
  readonly log?: (
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    meta?: Record<string, unknown>,
  ) => void;
}

export interface VaultDaemonModuleLike {
  readonly id: 'vault';
  register(context: VaultDaemonContextLike): void | Promise<void>;
  dispose?(): void | Promise<void>;
}

export interface VaultDaemonModuleOptions {
  readonly kekProvider?: KekProvider;
  readonly now?: () => Date;
  readonly ownerUserSid?: string;
  readonly commandRunner?: CommandRunner;
  readonly config?: VaultServiceConfigInput;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, message: string): Record<string, unknown> {
  if (!isRecord(value)) throw new VaultError('BM_VAULT_INVALID_REQUEST', message, 400);
  return value;
}

function requireString(
  value: unknown,
  field: string,
  options: { allowEmpty?: boolean } = {},
): string {
  if (typeof value !== 'string' || (options.allowEmpty !== true && value.trim() === '')) {
    throw new VaultError('BM_VAULT_INVALID_REQUEST', `${field} 必须是非空字符串`, 400);
  }
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new VaultError('BM_VAULT_INVALID_REQUEST', `${field} 必须是字符串`, 400);
  }
  return value;
}

function optionalStringArray(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new VaultError('BM_VAULT_INVALID_REQUEST', `${field} 必须是字符串数组`, 400);
  }
  return value as string[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function resolveOwnerUserSid(override?: string): string {
  if (typeof override === 'string' && override.trim() !== '') return override.trim();
  const envOverride = process.env.BM_OWNER_SID;
  if (typeof envOverride === 'string' && envOverride.trim() !== '') return envOverride.trim();
  const info = userInfo();
  if (process.platform === 'win32') {
    const domain = process.env.USERDOMAIN ?? process.env.COMPUTERNAME ?? '';
    const user = process.env.USERNAME ?? info.username;
    return domain === '' ? user : `${domain}\\${user}`;
  }
  return `${info.username}@${hostname()}`;
}

/**
 * 守护进程加密库 + 2FA + MCP 模块（id='vault'）。
 * 所有路由默认要求 Bearer 设备令牌；/mcp 由 daemon 现有 HTTP 端口提供（不新增进程/端口）。
 */
export function createVaultDaemonModule(
  options: VaultDaemonModuleOptions = {},
): VaultDaemonModuleLike {
  let service: VaultService | undefined;
  const log = (
    context: VaultDaemonContextLike,
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    meta?: Record<string, unknown>,
  ): void => {
    context.log?.(level, message, meta);
  };

  const buildRoutes = (
    context: VaultDaemonContextLike,
    current: VaultService,
  ): VaultRouteSpec[] => [
    {
      method: 'GET',
      path: '/v1/vault/status',
      handler: () => ({ body: current.getStatus() }),
    },
    {
      method: 'GET',
      path: '/v1/vault/entries',
      handler: () => ({ body: { entries: current.listEntries() } }),
    },
    {
      method: 'POST',
      path: '/v1/vault/entries',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        const name = requireString(body.name, 'name');
        if (typeof body.value !== 'string' || body.value === '') {
          throw new VaultError('BM_VAULT_INVALID_VALUE', 'value 必须是非空字符串', 400);
        }
        const tags = optionalStringArray(body.tags, 'tags');
        const purpose = optionalString(body.purpose, 'purpose');
        const note = optionalString(body.note, 'note');
        const entry = current.putEntry({
          name,
          value: body.value,
          ...(purpose === undefined ? {} : { purpose }),
          ...(tags === undefined ? {} : { tags }),
          ...(note === undefined ? {} : { note }),
        });
        return { status: 201, body: { entry } };
      },
    },
    {
      method: 'POST',
      path: '/v1/vault/entries/delete',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        return { body: { entry: current.softDeleteEntry(requireString(body.name, 'name')) } };
      },
    },
    {
      method: 'POST',
      path: '/v1/vault/entries/purge',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        if (body.confirm !== true) {
          throw new VaultError(
            'BM_VAULT_CONFIRM_REQUIRED',
            '彻底清除需要显式确认（confirm: true）',
            400,
          );
        }
        return { body: { result: current.purgeEntry(requireString(body.name, 'name')) } };
      },
    },
    {
      method: 'POST',
      path: '/v1/vault/entries/rotate',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        return { body: { entry: current.rotateEntry(requireString(body.name, 'name')) } };
      },
    },
    {
      method: 'GET',
      path: '/v1/vault/entries/:name/versions',
      handler: (req) => ({
        body: { versions: current.listVersions(req.params.name ?? '') },
      }),
    },
    {
      method: 'PUT',
      path: '/v1/vault/config',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        const input: VaultServiceConfigInput = {
          ...(body.vault === undefined ? {} : { vault: body.vault as never }),
          ...(body.twoFactor === undefined ? {} : { twoFactor: body.twoFactor as never }),
          ...(body.features === undefined ? {} : { features: body.features as never }),
        };
        current.setConfig(input);
        return { body: { config: current.getConfigInput() } };
      },
    },
    {
      method: 'POST',
      path: '/v1/vault/use',
      handler: async (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        const result = await current.useSecret({
          name: requireString(body.name, 'name'),
          command: requireString(body.command, 'command'),
          ...(body.args === undefined
            ? {}
            : { args: optionalStringArray(body.args, 'args') ?? [] }),
          ...(body.envVar === undefined ? {} : { envVar: requireString(body.envVar, 'envVar') }),
          ...(body.cwd === undefined ? {} : { cwd: requireString(body.cwd, 'cwd') }),
          ...(body.timeoutMs === undefined ? {} : { timeoutMs: body.timeoutMs as number }),
          ...(body.sessionId === undefined
            ? {}
            : { sessionId: requireString(body.sessionId, 'sessionId') }),
          ...(body.purpose === undefined
            ? {}
            : { purpose: optionalString(body.purpose, 'purpose') ?? '' }),
        });
        return { body: { result } };
      },
    },
    {
      method: 'POST',
      path: '/v1/vault/read',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        const result = current.readSecret({
          name: requireString(body.name, 'name'),
          ...(body.lease === undefined ? {} : { lease: requireString(body.lease, 'lease') }),
          ...(body.sessionId === undefined
            ? {}
            : { sessionId: requireString(body.sessionId, 'sessionId') }),
          ...(body.purpose === undefined
            ? {}
            : { purpose: optionalString(body.purpose, 'purpose') ?? '' }),
        });
        return { status: result.status === 'pending' ? 202 : 200, body: result };
      },
    },
    {
      method: 'GET',
      path: '/v1/2fa/status',
      handler: () => ({ body: current.twofa.status() }),
    },
    {
      method: 'POST',
      path: '/v1/2fa/totp/enroll',
      handler: (req) => {
        const body = req.body === undefined ? {} : requireRecord(req.body, '请求体必须是对象');
        const accountName = optionalString(body.accountName, 'accountName');
        return {
          status: 201,
          body: {
            enrollment: current.twofa.enrollTotp(accountName),
          },
        };
      },
    },
    {
      method: 'GET',
      path: '/v1/2fa/challenges',
      handler: () => ({ body: { challenges: current.twofa.listChallenges() } }),
    },
    {
      method: 'POST',
      path: '/v1/2fa/challenges',
      handler: (req) => {
        const body = req.body === undefined ? {} : requireRecord(req.body, '请求体必须是对象');
        const result = current.twofa.createChallenge({
          ...(body.intentDigest === undefined
            ? {}
            : { intentDigest: requireString(body.intentDigest, 'intentDigest') }),
          ...(body.intent === undefined ? {} : { intent: body.intent }),
          ...(body.actionKind === undefined
            ? {}
            : { actionKind: requireString(body.actionKind, 'actionKind') }),
          ...(body.target === undefined ? {} : { target: requireString(body.target, 'target') }),
          ...(body.scopeKey === undefined
            ? {}
            : { scopeKey: requireString(body.scopeKey, 'scopeKey') }),
          ...(body.ttlMs === undefined ? {} : { ttlMs: requireNumber(body.ttlMs, 'ttlMs') }),
          ...(body.leaseTtlMs === undefined
            ? {}
            : { leaseTtlMs: requireNumber(body.leaseTtlMs, 'leaseTtlMs') }),
          ...(body.policy === undefined ? {} : { policy: requireString(body.policy, 'policy') }),
        });
        return { status: 201, body: result };
      },
    },
    {
      method: 'GET',
      path: '/v1/2fa/challenges/:id',
      handler: (req) => {
        const id = req.params.id ?? '';
        const challenge = current.twofa.getChallenge(id);
        if (challenge === undefined) {
          throw new VaultError('BM_CHALLENGE_NOT_FOUND', `未找到挑战：${id}`, 404);
        }
        return { body: { challenge } };
      },
    },
    {
      method: 'POST',
      path: '/v1/2fa/challenges/:id/approve',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        const method = body.method;
        if (method !== 'totp' && method !== 'confirm') {
          throw new VaultError('BM_2FA_INVALID_METHOD', 'method 必须是 totp | confirm', 400);
        }
        if (body.remember !== undefined && typeof body.remember !== 'boolean') {
          throw new VaultError('BM_VAULT_INVALID_REQUEST', 'remember 必须是布尔值', 400);
        }
        if (body.code !== undefined && typeof body.code !== 'string') {
          throw new VaultError('BM_VAULT_INVALID_REQUEST', 'code 必须是字符串', 400);
        }
        return {
          body: current.twofa.approveChallenge(req.params.id ?? '', {
            method,
            ...(body.code === undefined ? {} : { code: body.code as string }),
            ...(body.remember === undefined ? {} : { remember: body.remember as boolean }),
          }),
        };
      },
    },
    {
      method: 'POST',
      path: '/v1/2fa/challenges/:id/deny',
      handler: (req) => ({
        body: { challenge: current.twofa.denyChallenge(req.params.id ?? '') },
      }),
    },
    {
      method: 'POST',
      path: '/v1/2fa/leases/verify',
      handler: (req) => {
        const body = requireRecord(req.body, '请求体必须是对象');
        const lease = requireString(body.lease, 'lease');
        const intentDigest = requireString(body.intentDigest, 'intentDigest');
        const result = current.twofa.verifyLease(lease, intentDigest);
        if (!result.ok) {
          return {
            status: 403,
            body: {
              ...result,
              error: {
                code: result.code ?? 'BM_LEASE_INVALID',
                message: result.message ?? '租约无效',
              },
            },
          };
        }
        return { body: result };
      },
    },
    {
      method: 'POST',
      path: '/mcp',
      handler: async (req) => {
        const result: McpHttpResult = await handleMcpMessage(current, req.body);
        return {
          status: result.status,
          ...(result.body === undefined ? {} : { body: result.body }),
        };
      },
    },
  ];

  const wrap =
    (context: VaultDaemonContextLike, handler: VaultRouteHandler): VaultRouteHandler =>
    async (req) => {
      try {
        return await handler(req);
      } catch (error) {
        if (error instanceof VaultConfigError) {
          return {
            status: 400,
            body: { error: { code: error.code, message: error.message }, issues: error.issues },
          };
        }
        if (error instanceof VaultError) {
          return {
            status: error.status,
            body: { error: { code: error.code, message: error.message } },
          };
        }
        const code =
          typeof error === 'object' &&
          error !== null &&
          typeof (error as { code?: unknown }).code === 'string'
            ? (error as { code: string }).code
            : 'BM_VAULT_INTERNAL';
        const status =
          code === 'BM_VAULT_KEY_MISMATCH' || code === 'BM_VAULT_TAMPER'
            ? 409
            : code.startsWith('BM_KEK_')
              ? 503
              : code.startsWith('BM_DECRYPT') || code === 'BM_CRYPTO_INVALID_KEY'
                ? 500
                : code.startsWith('BM_') && code !== 'BM_VAULT_INTERNAL'
                  ? 400
                  : 500;
        if (status >= 500) {
          log(context, 'error', 'vault 模块路由处理失败', { error: errorMessage(error) });
        }
        return {
          status,
          body: { error: { code, message: errorMessage(error) } },
        };
      }
    };

  return {
    id: 'vault',
    register(context) {
      const kekProvider =
        options.kekProvider ?? resolveDefaultKekProvider({ dataDir: context.dataDir });
      service = new VaultService({
        dataDir: context.dataDir,
        kekProvider,
        ownerUserSid: resolveOwnerUserSid(options.ownerUserSid),
        audit: context.audit as never,
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.commandRunner === undefined ? {} : { commandRunner: options.commandRunner }),
        ...(options.config === undefined ? {} : { config: options.config }),
        ...(context.log === undefined ? {} : { log: context.log }),
      });
      const current = service;
      for (const route of buildRoutes(context, current)) {
        context.router.add({ ...route, handler: wrap(context, route.handler) });
      }
      log(context, 'info', 'vault 模块已注册', {
        mcpEndpoint: '/mcp',
        tools: ['bm.secret.list', 'bm.secret.use', 'bm.secret.read'],
      });
    },
    dispose() {
      service?.close();
      service = undefined;
    },
  };
}

function requireNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new VaultError('BM_VAULT_INVALID_REQUEST', `${field} 必须是数字`, 400);
  }
  return value;
}

/** 默认单例：注册进 packages/daemon/src/modules.ts。 */
export const vaultDaemonModule: VaultDaemonModuleLike = createVaultDaemonModule();
