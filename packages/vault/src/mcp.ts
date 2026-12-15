import { VaultError } from './types.js';
import {
  MCP_TOOL_NAMES,
  MCP_TOOL_SECRET_LIST,
  MCP_TOOL_SECRET_READ,
  MCP_TOOL_SECRET_USE,
} from './types.js';
import type { VaultService } from './service.js';

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

export const MCP_SERVER_NAME = 'boundary-manager';
export const MCP_SERVER_VERSION = '0.1.0';

export const MCP_TOOL_DEFINITIONS: readonly McpToolDefinition[] = Object.freeze([
  {
    name: MCP_TOOL_SECRET_LIST,
    description: '列出加密库条目的元数据（名称、用途、标签、版本）。不返回任何明文值或密文。',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: MCP_TOOL_SECRET_USE,
    description:
      '注入式使用秘密：守护进程在自己的进程空间解密，以环境变量注入子进程执行命令，返回经脱敏的输出摘要；明文不进入模型上下文。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '条目名称' },
        command: { type: 'string', description: '要执行的命令（不含密钥）' },
        args: { type: 'array', items: { type: 'string' }, description: '命令参数' },
        envVar: { type: 'string', description: '注入密钥的环境变量名（默认 BM_SECRET_<NAME>）' },
        cwd: { type: 'string', description: '工作目录' },
        timeoutMs: { type: 'number', description: '超时毫秒（默认 15000）' },
        purpose: { type: 'string', description: '用途说明（进入审计）' },
        sessionId: { type: 'string', description: '会话标识（审计归因）' },
      },
      required: ['name', 'command'],
      additionalProperties: false,
    },
  },
  {
    name: MCP_TOOL_SECRET_READ,
    description:
      '读取式使用秘密（需 2FA）：无租约时创建 2FA 挑战并拒绝下发明文；人工批准后携一次性租约重试，明文仅返回给已批准的调用方并记审计。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '条目名称' },
        lease: { type: 'string', description: '2FA 批准后签发的一次性租约' },
        purpose: { type: 'string', description: '用途说明（进入审计）' },
        sessionId: { type: 'string', description: '会话标识（审计归因）' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toolText(text: string, isError = false): Record<string, unknown> {
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  };
}

function errorText(
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  return toolText(JSON.stringify({ error: { code, message }, ...(extra ?? {}) }), true);
}

function jsonRpcError(id: unknown, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

function jsonRpcResult(id: unknown, result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function validateUseArgs(args: Record<string, unknown>): {
  readonly name: string;
  readonly command: string;
  readonly args?: readonly string[];
  readonly envVar?: string;
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly purpose?: string;
  readonly sessionId?: string;
} {
  if (typeof args.name !== 'string' || args.name.trim() === '') {
    throw new VaultError('BM_MCP_INVALID_ARGUMENTS', 'name 必须是非空字符串', 400);
  }
  if (typeof args.command !== 'string' || args.command.trim() === '') {
    throw new VaultError('BM_MCP_INVALID_ARGUMENTS', 'command 必须是非空字符串', 400);
  }
  const out: {
    name: string;
    command: string;
    args?: string[];
    envVar?: string;
    cwd?: string;
    timeoutMs?: number;
    purpose?: string;
    sessionId?: string;
  } = { name: args.name, command: args.command };
  if (args.args !== undefined) {
    if (!Array.isArray(args.args) || args.args.some((item) => typeof item !== 'string')) {
      throw new VaultError('BM_MCP_INVALID_ARGUMENTS', 'args 必须是字符串数组', 400);
    }
    out.args = args.args as string[];
  }
  for (const key of ['envVar', 'cwd', 'purpose', 'sessionId'] as const) {
    if (args[key] !== undefined) {
      if (typeof args[key] !== 'string') {
        throw new VaultError('BM_MCP_INVALID_ARGUMENTS', `${key} 必须是字符串`, 400);
      }
      out[key] = args[key] as string;
    }
  }
  if (args.timeoutMs !== undefined) {
    if (typeof args.timeoutMs !== 'number' || !Number.isFinite(args.timeoutMs)) {
      throw new VaultError('BM_MCP_INVALID_ARGUMENTS', 'timeoutMs 必须是数字', 400);
    }
    out.timeoutMs = args.timeoutMs;
  }
  return out;
}

export interface McpHttpResult {
  readonly status: number;
  readonly body?: unknown;
}

/**
 * 最小 MCP JSON-RPC 面：只暴露 bm.secret.list / bm.secret.use / bm.secret.read。
 * 由 daemon 的 /mcp 路由调用（Bearer 认证由 daemon 宿主负责）。
 */
export async function handleMcpMessage(
  service: VaultService,
  rawMessage: unknown,
): Promise<McpHttpResult> {
  if (!isRecord(rawMessage)) {
    return { status: 200, body: jsonRpcError(null, -32600, 'Invalid Request') };
  }
  const hasId = Object.prototype.hasOwnProperty.call(rawMessage, 'id');
  const id = rawMessage.id;
  const method = typeof rawMessage.method === 'string' ? rawMessage.method : '';
  const params = isRecord(rawMessage.params) ? rawMessage.params : {};
  if (!hasId) {
    if (method.startsWith('notifications/')) return { status: 202 };
    // 没有 id 但没有通知方法：按 JSON-RPC 通知处理，不返回响应
    return { status: 202 };
  }
  if (method === 'initialize') {
    const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
    return {
      status: 200,
      body: jsonRpcResult(id, {
        protocolVersion: requested === '' ? '2025-06-18' : requested,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
        instructions:
          'Boundary Manager MCP 工具只提供秘密条目的最小面：list（仅元数据）、use（注入式执行，明文不出守护进程）、read（需 2FA 一次性租约）。',
      }),
    };
  }
  if (method === 'ping') {
    return { status: 200, body: jsonRpcResult(id, {}) };
  }
  if (method === 'tools/list') {
    return {
      status: 200,
      body: jsonRpcResult(id, { tools: MCP_TOOL_DEFINITIONS }),
    };
  }
  if (method === 'tools/call') {
    const name = typeof params.name === 'string' ? params.name : '';
    const args = isRecord(params.arguments) ? params.arguments : {};
    try {
      if (!MCP_TOOL_NAMES.includes(name)) {
        return {
          status: 200,
          body: jsonRpcResult(id, errorText('BM_MCP_UNKNOWN_TOOL', `未知的 MCP 工具：${name}`)),
        };
      }
      if (name === MCP_TOOL_SECRET_LIST) {
        const entries = service.listEntries();
        return {
          status: 200,
          body: jsonRpcResult(id, toolText(JSON.stringify({ entries }))),
        };
      }
      if (name === MCP_TOOL_SECRET_USE) {
        const input = validateUseArgs(args);
        const result = await service.useSecret(input);
        return {
          status: 200,
          body: jsonRpcResult(id, toolText(JSON.stringify(result))),
        };
      }
      if (name === MCP_TOOL_SECRET_READ) {
        if (typeof args.name !== 'string' || args.name.trim() === '') {
          return {
            status: 200,
            body: jsonRpcResult(id, errorText('BM_MCP_INVALID_ARGUMENTS', 'name 必须是非空字符串')),
          };
        }
        const readInput: {
          name: string;
          lease?: string;
          purpose?: string;
          sessionId?: string;
        } = { name: args.name };
        if (args.lease !== undefined) {
          if (typeof args.lease !== 'string') {
            return {
              status: 200,
              body: jsonRpcResult(id, errorText('BM_MCP_INVALID_ARGUMENTS', 'lease 必须是字符串')),
            };
          }
          readInput.lease = args.lease;
        }
        for (const key of ['purpose', 'sessionId'] as const) {
          if (args[key] !== undefined) {
            if (typeof args[key] !== 'string') {
              return {
                status: 200,
                body: jsonRpcResult(
                  id,
                  errorText('BM_MCP_INVALID_ARGUMENTS', `${key} 必须是字符串`),
                ),
              };
            }
            readInput[key] = args[key] as string;
          }
        }
        const result = service.readSecret(readInput);
        if (result.status === 'pending') {
          return {
            status: 200,
            body: jsonRpcResult(
              id,
              errorText('BM_SECRET_2FA_REQUIRED', result.message, {
                status: 'pending_2fa',
                challengeId: result.challenge.id,
                intentDigest: result.intentDigest,
                expiresAt: result.expiresAt,
                totpEnrolled: result.totpEnrolled,
              }),
            ),
          };
        }
        return {
          status: 200,
          body: jsonRpcResult(
            id,
            toolText(
              JSON.stringify({
                name: result.name,
                value: result.value,
                version: result.version,
                leaseId: result.leaseId,
                leaseExpiresAt: result.leaseExpiresAt,
                remembered: result.remembered,
                challengeId: result.challengeId,
              }),
            ),
          ),
        };
      }
    } catch (error) {
      if (error instanceof VaultError) {
        return {
          status: 200,
          body: jsonRpcResult(id, errorText(error.code, error.message)),
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      return {
        status: 200,
        body: jsonRpcResult(id, errorText('BM_MCP_ERROR', message)),
      };
    }
  }
  return { status: 200, body: jsonRpcError(id, -32601, `Method not found: ${method}`) };
}
