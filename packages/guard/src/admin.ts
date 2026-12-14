import { randomUUID } from 'node:crypto';
import { isShellExecutable } from './allowlist.js';
import { compileGuardPolicy, validateGuardPolicy } from './compile.js';
import { normalizeGuardPath } from './path.js';
import {
  GuardConfigError,
  type ExecAllowlistConfigEntry,
  type GuardPolicyConfig,
} from './types.js';

export interface GuardAdminEventDraft {
  readonly id: string;
  readonly ts: string;
  readonly kind: 'admin';
  readonly decision: {
    readonly kind: 'pass';
    readonly ruleId: string;
    readonly reason: string;
  };
}

export interface AppendExecAllowlistOptions {
  /** 登记 shell / 运行时类可执行文件时必须为 true。 */
  readonly confirmShell?: boolean;
  readonly authorizedBy?: string;
  readonly id?: string;
  readonly ts?: string;
  readonly guardRuleId?: string;
  readonly signer?: string;
  readonly sha256?: string;
  readonly note?: string;
  readonly eventId?: string;
  readonly eventTs?: string;
}

export interface AppendExecAllowlistResult {
  readonly config: GuardPolicyConfig;
  readonly entry: ExecAllowlistConfigEntry;
  readonly adminEvent: GuardAdminEventDraft;
  readonly added: boolean;
  readonly shell: boolean;
}

function sameExecutable(a: string, b: string): boolean {
  try {
    return normalizeGuardPath(a) === normalizeGuardPath(b);
  } catch {
    return a.toLowerCase() === b.toLowerCase();
  }
}

/**
 * 追加或更新 ExecAllowlist 条目（配置面，非判定热路径）。
 * DEC-6：shell/运行时条目必须经过二次确认；每次变更返回一条 admin 审计草稿。
 */
export function appendExecAllowlistEntry(
  config: GuardPolicyConfig,
  entry: ExecAllowlistConfigEntry,
  options: AppendExecAllowlistOptions = {},
): AppendExecAllowlistResult {
  const detectedShell = isShellExecutable(entry.exePath) || entry.isShell === true;
  if (detectedShell && options.confirmShell !== true) {
    throw new GuardConfigError({
      code: 'BM_SHELL_CONFIRM_REQUIRED',
      path: 'guard.execAllowlist.shellConfirmed',
      message:
        '登记 shell 或脚本运行时可执行文件等价于放开任意执行；必须完成二次确认（confirmShell: true）',
    });
  }
  const nextEntry: ExecAllowlistConfigEntry = {
    ...entry,
    ...(options.guardRuleId === undefined ? {} : { guardRuleId: options.guardRuleId }),
    ...(options.signer === undefined ? {} : { signer: options.signer }),
    ...(options.sha256 === undefined ? {} : { sha256: options.sha256 }),
    ...(options.note === undefined ? {} : { note: options.note }),
    isShell: detectedShell,
    ...(detectedShell ? { shellConfirmed: true } : {}),
    authorizedBy: options.authorizedBy ?? 'human-confirm',
  };
  const existing = config.execAllowlist ?? [];
  const index = existing.findIndex((item) => sameExecutable(item.exePath, entry.exePath));
  const added = index === -1;
  const execAllowlist =
    index === -1
      ? [...existing, nextEntry]
      : existing.map((item, itemIndex) => (itemIndex === index ? nextEntry : item));
  const nextConfig: GuardPolicyConfig = { ...config, execAllowlist };
  const issues = validateGuardPolicy(nextConfig);
  const firstIssue = issues[0];
  if (firstIssue !== undefined) throw new GuardConfigError(firstIssue);

  const timestamp = options.eventTs ?? options.ts ?? new Date().toISOString();
  const adminEvent: GuardAdminEventDraft = {
    id: options.eventId ?? `admin-exec-allowlist-${randomUUID()}`,
    ts: timestamp,
    kind: 'admin',
    decision: {
      kind: 'pass',
      ruleId: 'exec-allowlist',
      reason: `ExecAllowlist ${added ? 'add' : 'update'}: ${entry.exePath}${
        detectedShell ? '（isShell=true，等价于放开任意执行）' : ''
      }; authorizedBy=${nextEntry.authorizedBy ?? 'human-confirm'}`,
    },
  };
  return { config: nextConfig, entry: nextEntry, adminEvent, added, shell: detectedShell };
}

/** 证据包 declaration 中使用的 ExecAllowlist 投影（只含启用条目）。 */
export function execAllowlistForDeclaration(
  config: GuardPolicyConfig,
): readonly { readonly exePath: string; readonly isShell: boolean }[] {
  return compileGuardPolicy(config)
    .normalized.execAllowlist.filter((entry) => entry.enabled)
    .map((entry) => ({ exePath: entry.exePath, isShell: entry.isShell }));
}
