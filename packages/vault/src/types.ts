import type { NormalizedAction, RuleHit, RuleModule } from '@boundary-manager/core';

export type SecretAction = 'read' | 'use';
export type VaultListMode = 'blacklist' | 'whitelist';

export interface SecretRuleConfig {
  readonly id?: string;
  /** 条目名，或 '*' 表示全部。 */
  readonly name: string;
  readonly mode: 'allow' | 'deny';
  readonly actions?: readonly SecretAction[];
  readonly enabled?: boolean;
  readonly note?: string;
}

export interface VaultPolicyConfig {
  readonly mode?: VaultListMode;
  /** 是否允许注入式使用（bm.secret.use）。 */
  readonly allowUse?: boolean;
  /** 读取式（bm.secret.read）是否要求 2FA（默认 true）。 */
  readonly readRequiresTwoFactor?: boolean;
  readonly rules?: readonly SecretRuleConfig[];
  /** 敏感资产访问匹配（文件 basename），默认 vault.db 等。 */
  readonly protectedPaths?: readonly string[];
}

export interface TwoFactorPolicyConfig {
  readonly challengeTtlMs?: number;
  readonly leaseTtlMs?: number;
  readonly readLeaseTtlMs?: number;
  readonly rememberTtlMs?: number;
  readonly totpMaxFailures?: number;
  readonly totpLockMs?: number;
  readonly totpPeriodSeconds?: number;
  readonly totpDigits?: number;
}

export interface NormalizedVaultRule extends SecretRuleConfig {
  readonly actions: readonly SecretAction[];
  readonly enabled: boolean;
}

export interface NormalizedVaultPolicy {
  readonly mode: VaultListMode;
  readonly allowUse: boolean;
  readonly readRequiresTwoFactor: boolean;
  readonly rules: readonly NormalizedVaultRule[];
  readonly protectedPaths: readonly string[];
}

export interface NormalizedTwoFactorPolicy {
  readonly challengeTtlMs: number;
  readonly leaseTtlMs: number;
  readonly readLeaseTtlMs: number;
  readonly rememberTtlMs: number;
  readonly totpMaxFailures: number;
  readonly totpLockMs: number;
  readonly totpPeriodSeconds: number;
  readonly totpDigits: number;
}

export interface VaultConfigIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export class VaultConfigError extends Error {
  readonly code = 'BM_VAULT_INVALID_POLICY';
  readonly issues: readonly VaultConfigIssue[];

  constructor(issues: readonly VaultConfigIssue[]) {
    const first = issues[0] ?? {
      code: 'BM_VAULT_INVALID_POLICY',
      path: 'vault',
      message: '加密库配置非法',
    };
    super(`${first.path}: ${first.message}`);
    this.name = 'VaultConfigError';
    this.issues = Object.freeze([...issues]);
  }
}

export class VaultError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = 'VaultError';
    this.code = code;
    this.status = status;
  }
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

export interface VaultEntryInput {
  readonly name: string;
  readonly value: string;
  readonly purpose?: string;
  readonly tags?: readonly string[];
  readonly note?: string;
}

export interface VaultVersionMetadata {
  readonly name: string;
  readonly version: number;
  readonly createdAt: string;
}

export interface TotpEnrollment {
  readonly secret: string;
  readonly uri: string;
  readonly accountName: string;
  readonly issuer: string;
  readonly digits: number;
  readonly periodSeconds: number;
  readonly algorithm: 'SHA1';
  readonly createdAt: string;
}

export interface TwoFactorChallengePublic {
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
  readonly remembered?: boolean;
}

export interface TwoFactorStatus {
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
  readonly config: Omit<NormalizedTwoFactorPolicy, never>;
}

export interface VaultStatus {
  readonly ok: boolean;
  readonly module: 'vault';
  readonly entries: {
    readonly total: number;
    readonly active: number;
    readonly deleted: number;
  };
  readonly kekProvider: {
    readonly id: string;
    readonly osBound: boolean;
    readonly description: string;
  };
  readonly twoFactor: TwoFactorStatus;
  readonly config: {
    readonly vault: Omit<NormalizedVaultPolicy, 'rules'> & {
      readonly rules: readonly {
        readonly id?: string;
        readonly name: string;
        readonly mode: 'allow' | 'deny';
        readonly actions: readonly SecretAction[];
        readonly enabled: boolean;
        readonly note?: string;
      }[];
    };
    readonly twoFactor: NormalizedTwoFactorPolicy;
    readonly features: { readonly vault: boolean; readonly twoFactor: boolean };
  };
  readonly mcp: {
    readonly endpoint: '/mcp';
    readonly tools: readonly string[];
  };
  readonly configPath: string;
}

export const VAULT_SETTINGS_RULE_ID = 'vault-policy-settings';
export const VAULT_INVALID_RULE_ID = 'vault-rule-invalid';
export const VAULT_ACCESS_RULE_ID = 'secret-policy';
export const VAULT_READ_2FA_RULE_ID = 'secret-read-requires-2fa';
export const VAULT_USE_DISABLED_RULE_ID = 'secret-use-disabled';
export const VAULT_ASSET_ACCESS_RULE_ID = 'vault-asset-access';
export const VAULT_ASSET_PROTECTED_RULE_ID = 'vault-asset-protected';

export const VAULT_SENSITIVE_ASSET_CODE = 'BM_SENSITIVE_ASSET_ACCESS';
export const VAULT_SENSITIVE_ASSET_REASON_PREFIX = '敏感资产访问';

export const DEFAULT_CHALLENGE_TTL_MS = 120_000;
export const DEFAULT_LEASE_TTL_MS = 60_000;
export const DEFAULT_READ_LEASE_TTL_MS = 30_000;
export const DEFAULT_REMEMBER_TTL_MS = 300_000;
export const DEFAULT_TOTP_MAX_FAILURES = 5;
export const DEFAULT_TOTP_LOCK_MS = 300_000;
export const DEFAULT_TOTP_PERIOD_SECONDS = 30;
export const DEFAULT_TOTP_DIGITS = 6;
export const DEFAULT_PROTECTED_PATHS: readonly string[] = Object.freeze([
  'vault.db',
  'vault.db-wal',
  'vault.db-shm',
  'kek.dpapi',
  'kek.key',
]);

export const TOTP_ENTRY_NAME = '__bm_totp__';

export const MCP_TOOL_SECRET_LIST = 'bm.secret.list';
export const MCP_TOOL_SECRET_USE = 'bm.secret.use';
export const MCP_TOOL_SECRET_READ = 'bm.secret.read';
export const MCP_TOOL_NAMES: readonly string[] = Object.freeze([
  MCP_TOOL_SECRET_LIST,
  MCP_TOOL_SECRET_USE,
  MCP_TOOL_SECRET_READ,
]);

export interface VaultRuleModule extends RuleModule {
  readonly kind: 'secret';
  evaluate(action: NormalizedAction): RuleHit | undefined;
  evaluateWithContext(
    action: NormalizedAction,
    context: {
      readonly rules: readonly {
        readonly id: string;
        readonly kind: string;
        readonly params?: unknown;
      }[];
      readonly defaults?: unknown;
      readonly snapshotVersion?: number;
    },
  ): RuleHit | undefined;
}
