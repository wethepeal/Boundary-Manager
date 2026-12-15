import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { KekProvider } from '@boundary-manager/crypto';
import type { NormalizedAction } from '@boundary-manager/core';
import { createNoopAuditSink, type VaultAuditDraft, type VaultAuditSink } from './audit.js';
import { intentDigestOf, sha256Hex, canonicalString } from './canonical.js';
import {
  defaultEnvVarFor,
  redactSecretOutput,
  runInjectedCommand,
  type CommandRunner,
} from './command-runner.js';
import {
  compileVaultPolicyRules,
  normalizeTwoFactorPolicy,
  normalizeVaultPolicy,
  publicVaultPolicy,
  validateTwoFactorPolicy,
  validateVaultPolicy,
} from './config.js';
import { evaluateVaultRules } from './rule-module.js';
import { VaultStore } from './store.js';
import { TwoFactorService } from './twofa.js';
import {
  MCP_TOOL_NAMES,
  VaultConfigError,
  VaultError,
  type NormalizedTwoFactorPolicy,
  type NormalizedVaultPolicy,
  type TwoFactorChallengePublic,
  type TwoFactorPolicyConfig,
  type VaultEntryInput,
  type VaultEntryMetadata,
  type VaultPolicyConfig,
  type VaultStatus,
  type VaultVersionMetadata,
} from './types.js';

export interface VaultFeaturesState {
  readonly vault: boolean;
  readonly twoFactor: boolean;
}

export interface VaultServiceConfigInput {
  readonly vault?: VaultPolicyConfig;
  readonly twoFactor?: TwoFactorPolicyConfig;
  readonly features?: Partial<VaultFeaturesState>;
}

interface StoredPolicyFile {
  readonly vault?: VaultPolicyConfig;
  readonly twoFactor?: TwoFactorPolicyConfig;
  readonly features?: Partial<VaultFeaturesState>;
}

export interface VaultServiceOptions {
  readonly dataDir: string;
  readonly kekProvider: KekProvider;
  readonly ownerUserSid: string;
  readonly audit?: VaultAuditSink;
  readonly now?: () => Date;
  readonly commandRunner?: CommandRunner;
  readonly config?: VaultServiceConfigInput;
  readonly dbPath?: string;
  readonly configPath?: string;
  readonly log?: (
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    meta?: Record<string, unknown>,
  ) => void;
}

export interface SecretUseInput {
  readonly name: string;
  readonly command: string;
  readonly args?: readonly string[];
  readonly envVar?: string;
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly sessionId?: string;
  readonly purpose?: string;
}

export interface SecretUseResult {
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
  readonly commandDigest: string;
  readonly envVar: string;
  readonly leaseId: string;
  readonly entryVersion: number;
  readonly redacted: true;
}

export interface SecretReadInput {
  readonly name: string;
  readonly lease?: string;
  readonly sessionId?: string;
  readonly purpose?: string;
}

export type SecretReadResult =
  | {
      readonly status: 'pending';
      readonly name: string;
      readonly intentDigest: string;
      readonly challenge: TwoFactorChallengePublic;
      readonly expiresAt: string;
      readonly totpEnrolled: boolean;
      readonly message: string;
    }
  | {
      readonly status: 'ok';
      readonly name: string;
      readonly value: string;
      readonly version: number;
      readonly leaseId: string;
      readonly leaseExpiresAt: string;
      readonly remembered: boolean;
      readonly challengeId: string;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, field: string, allowEmpty = false): string {
  if (typeof value !== 'string' || (!allowEmpty && value.trim() === '')) {
    throw new VaultError('BM_VAULT_INVALID_REQUEST', `${field} 必须是非空字符串`, 400);
  }
  return value;
}

function stringArray(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new VaultError('BM_VAULT_INVALID_REQUEST', `${field} 必须是字符串数组`, 400);
  }
  return value as string[];
}

/**
 * 加密库 + 2FA 服务：只在守护进程进程空间内解密，明文不进入返回值/审计/日志，
 * 读取式（read）必须经过 2FA 挑战 → 一次性 lease，注入式（use）内部租约一次性消费。
 */
export class VaultService {
  readonly dataDir: string;
  readonly configPath: string;
  readonly store: VaultStore;
  readonly twofa: TwoFactorService;
  private readonly audit: VaultAuditSink;
  private readonly now: () => Date;
  private readonly runner: CommandRunner;
  private readonly log: NonNullable<VaultServiceOptions['log']>;
  private vaultPolicy: NormalizedVaultPolicy;
  private twoFactorPolicy: NormalizedTwoFactorPolicy;
  private features: VaultFeaturesState;

  constructor(options: VaultServiceOptions) {
    this.dataDir = options.dataDir;
    this.now = options.now ?? (() => new Date());
    this.audit = options.audit ?? createNoopAuditSink();
    this.runner = options.commandRunner ?? runInjectedCommand;
    this.log = options.log ?? (() => {});
    this.configPath = options.configPath ?? join(options.dataDir, 'vault-policy.json');
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    this.store = new VaultStore({
      dbPath: options.dbPath ?? join(this.dataDir, 'vault.db'),
      kekProvider: options.kekProvider,
      ownerUserSid: options.ownerUserSid,
      now: this.now,
    });
    const stored = options.config ?? this.readPolicyFile();
    this.vaultPolicy = normalizeVaultPolicy(stored.vault);
    this.twoFactorPolicy = normalizeTwoFactorPolicy(stored.twoFactor);
    this.features = {
      vault: stored.features?.vault !== false,
      twoFactor: stored.features?.twoFactor !== false,
    };
    this.twofa = new TwoFactorService({
      store: this.store,
      audit: this.audit,
      now: this.now,
      getConfig: () => this.twoFactorPolicy,
    });
  }

  close(): void {
    this.store.close();
  }

  private readPolicyFile(): VaultServiceConfigInput {
    if (!existsSync(this.configPath)) return {};
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.configPath, 'utf8'));
      if (!isRecord(parsed)) return {};
      const stored = parsed as StoredPolicyFile;
      const vaultIssues = validateVaultPolicy(stored.vault);
      const twoFactorIssues = validateTwoFactorPolicy(stored.twoFactor);
      if (vaultIssues.length > 0 || twoFactorIssues.length > 0) {
        this.log('warn', 'vault-policy.json 校验失败，使用默认策略');
        return {};
      }
      return {
        ...(stored.vault === undefined ? {} : { vault: stored.vault }),
        ...(stored.twoFactor === undefined ? {} : { twoFactor: stored.twoFactor }),
        ...(stored.features === undefined ? {} : { features: stored.features }),
      };
    } catch (error) {
      this.log('warn', 'vault-policy.json 无法读取，使用默认策略', {
        error: error instanceof Error ? error.message : String(error),
      });
      return {};
    }
  }

  private append(draft: VaultAuditDraft): void {
    try {
      this.audit.appendEvent(draft);
    } catch {
      // 审计失败不破坏主流程
    }
  }

  private appendAdmin(reason: string, ruleId = 'vault-admin'): void {
    this.append({
      id: `vault-admin-${randomUUID()}`,
      ts: this.now().toISOString(),
      kind: 'admin',
      decision: { kind: 'pass', ruleId, reason },
    });
  }

  private action(
    kind: 'secret.read' | 'secret.use',
    name: string,
    tool: string,
    argsDigest: string,
    sessionId: string,
  ): NormalizedAction {
    return {
      kind,
      targets: [{ type: 'secret', value: name }],
      confidence: 'exact',
      raw: { tool, argsDigest },
      origin: { sessionId: sessionId === '' ? 'unknown' : sessionId },
    };
  }

  private compiledRules() {
    return compileVaultPolicyRules(this.vaultPolicy, {
      twoFactorEnabled: this.features.twoFactor,
    });
  }

  private checkPolicy(action: NormalizedAction): void {
    if (!this.features.vault) {
      const reason = '加密库功能未启用（features.vault=false），拒绝访问秘密条目。';
      this.append({
        id: `vault-deny-${randomUUID()}`,
        ts: this.now().toISOString(),
        kind: 'decision',
        action,
        decision: { kind: 'deny', ruleId: 'vault-disabled', reason },
      });
      throw new VaultError('BM_VAULT_DISABLED', reason, 403);
    }
    const hit = evaluateVaultRules(action, this.compiledRules());
    if (hit !== undefined && hit.decision.kind === 'deny') {
      const reason = hit.decision.reason ?? '加密库策略拒绝';
      this.append({
        id: `vault-deny-${randomUUID()}`,
        ts: this.now().toISOString(),
        kind: 'decision',
        action,
        decision: {
          kind: 'deny',
          ...(hit.decision.ruleId === undefined
            ? { ruleId: hit.ruleId }
            : { ruleId: hit.decision.ruleId }),
          reason,
        },
      });
      throw new VaultError(hit.decision.code ?? 'BM_SECRET_DENIED', reason, 403);
    }
  }

  private auditTamper(action: NormalizedAction, error: unknown): void {
    const code = error instanceof VaultError ? error.code : 'BM_VAULT_TAMPER';
    const message = error instanceof Error ? error.message : String(error);
    const tamper = code === 'BM_VAULT_TAMPER' || /tamper/i.test(message);
    this.append({
      id: `vault-alert-${randomUUID()}`,
      ts: this.now().toISOString(),
      kind: 'alert',
      action,
      decision: {
        kind: 'deny',
        ruleId: tamper ? 'vault-tamper' : 'vault-decrypt-failed',
        reason: `${tamper ? 'tamper: ' : ''}${message}`,
      },
    });
  }

  // ------------------------------------------------------------------ 配置

  getConfigInput(): {
    readonly vault: VaultPolicyConfig;
    readonly twoFactor: TwoFactorPolicyConfig;
    readonly features: VaultFeaturesState;
  } {
    return {
      vault: {
        mode: this.vaultPolicy.mode,
        allowUse: this.vaultPolicy.allowUse,
        readRequiresTwoFactor: this.vaultPolicy.readRequiresTwoFactor,
        protectedPaths: [...this.vaultPolicy.protectedPaths],
        rules: this.vaultPolicy.rules.map((rule) => ({
          ...(rule.id === undefined ? {} : { id: rule.id }),
          name: rule.name,
          mode: rule.mode,
          actions: [...rule.actions],
          enabled: rule.enabled,
          ...(rule.note === undefined ? {} : { note: rule.note }),
        })),
      },
      twoFactor: {
        challengeTtlMs: this.twoFactorPolicy.challengeTtlMs,
        leaseTtlMs: this.twoFactorPolicy.leaseTtlMs,
        readLeaseTtlMs: this.twoFactorPolicy.readLeaseTtlMs,
        rememberTtlMs: this.twoFactorPolicy.rememberTtlMs,
        totpMaxFailures: this.twoFactorPolicy.totpMaxFailures,
        totpLockMs: this.twoFactorPolicy.totpLockMs,
        totpPeriodSeconds: this.twoFactorPolicy.totpPeriodSeconds,
        totpDigits: this.twoFactorPolicy.totpDigits,
      },
      features: { ...this.features },
    };
  }

  setConfig(input: VaultServiceConfigInput): void {
    const issues = [
      ...validateVaultPolicy(input.vault),
      ...validateTwoFactorPolicy(input.twoFactor),
    ];
    if (input.features !== undefined) {
      for (const key of ['vault', 'twoFactor'] as const) {
        const value = input.features[key];
        if (value !== undefined && typeof value !== 'boolean') {
          issues.push({
            code: 'BM_VAULT_INVALID_POLICY',
            path: `features.${key}`,
            message: `${key} 必须是布尔值`,
          });
        }
      }
    }
    if (issues.length > 0) throw new VaultConfigError(issues);
    if (input.vault !== undefined) this.vaultPolicy = normalizeVaultPolicy(input.vault);
    if (input.twoFactor !== undefined)
      this.twoFactorPolicy = normalizeTwoFactorPolicy(input.twoFactor);
    if (input.features !== undefined) {
      this.features = {
        vault: input.features.vault ?? this.features.vault,
        twoFactor: input.features.twoFactor ?? this.features.twoFactor,
      };
    }
    const persisted = {
      vault: this.getConfigInput().vault,
      twoFactor: this.getConfigInput().twoFactor,
      features: { ...this.features },
    };
    mkdirSync(dirname(this.configPath), { recursive: true, mode: 0o700 });
    writeFileSync(this.configPath, `${JSON.stringify(persisted, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    try {
      chmodSync(this.configPath, 0o600);
    } catch {
      // ignore
    }
    this.appendAdmin(
      `加密库配置已更新：mode=${this.vaultPolicy.mode}，规则=${this.vaultPolicy.rules.length}，allowUse=${this.vaultPolicy.allowUse}，readRequiresTwoFactor=${this.vaultPolicy.readRequiresTwoFactor}，features.vault=${this.features.vault}，features.twoFactor=${this.features.twoFactor}`,
      'vault-config',
    );
  }

  // ------------------------------------------------------------------ 条目

  getStatus(): VaultStatus {
    return {
      ok: true,
      module: 'vault',
      entries: this.store.countEntries(),
      kekProvider: this.store.getKekInfo(),
      twoFactor: this.twofa.status(),
      config: {
        vault: publicVaultPolicy(this.vaultPolicy),
        twoFactor: { ...this.twoFactorPolicy },
        features: { ...this.features },
      },
      mcp: { endpoint: '/mcp', tools: [...MCP_TOOL_NAMES] },
      configPath: this.configPath,
    };
  }

  listEntries(): VaultEntryMetadata[] {
    return this.store.listEntries();
  }

  putEntry(input: VaultEntryInput): VaultEntryMetadata {
    const metadata = this.store.putEntry(input);
    this.appendAdmin(
      `写入加密条目 ${metadata.name}（purpose=${metadata.purpose}，version=${metadata.version}，tags=${metadata.tags.length}）`,
      'vault-entry-put',
    );
    return metadata;
  }

  softDeleteEntry(name: string): VaultEntryMetadata {
    if (typeof name !== 'string' || name.trim() === '') {
      throw new VaultError('BM_VAULT_INVALID_NAME', '条目 name 不能为空', 400);
    }
    if (name.trim().startsWith('__bm_')) {
      throw new VaultError('BM_VAULT_INVALID_NAME', '内部保留条目不能通过此接口操作', 400);
    }
    const metadata = this.store.softDeleteEntry(name.trim());
    this.appendAdmin(
      `软删除加密条目 ${metadata.name}（保留密文版本，可彻底清除）`,
      'vault-entry-delete',
    );
    return metadata;
  }

  purgeEntry(name: string): { readonly name: string; readonly purged: boolean } {
    if (typeof name !== 'string' || name.trim() === '') {
      throw new VaultError('BM_VAULT_INVALID_NAME', '条目 name 不能为空', 400);
    }
    if (name.trim().startsWith('__bm_')) {
      throw new VaultError('BM_VAULT_INVALID_NAME', '内部保留条目不能通过此接口操作', 400);
    }
    const result = this.store.purgeEntry(name.trim());
    this.appendAdmin(`彻底清除加密条目 ${result.name} 的全部密文版本`, 'vault-entry-purge');
    return result;
  }

  rotateEntry(name: string): VaultEntryMetadata {
    if (typeof name !== 'string' || name.trim() === '') {
      throw new VaultError('BM_VAULT_INVALID_NAME', '条目 name 不能为空', 400);
    }
    if (name.trim().startsWith('__bm_')) {
      throw new VaultError('BM_VAULT_INVALID_NAME', '内部保留条目不能通过此接口操作', 400);
    }
    const metadata = this.store.rotateEntry(name.trim());
    this.appendAdmin(
      `轮换加密条目 ${metadata.name}：新 DEK 包裹并重加密，version=${metadata.version}`,
      'vault-entry-rotate',
    );
    return metadata;
  }

  listVersions(name: string): VaultVersionMetadata[] {
    if (typeof name !== 'string' || name.trim() === '') {
      throw new VaultError('BM_VAULT_INVALID_NAME', '条目 name 不能为空', 400);
    }
    if (name.trim().startsWith('__bm_')) {
      throw new VaultError('BM_VAULT_INVALID_NAME', '内部保留条目不能通过此接口操作', 400);
    }
    return this.store.listVersions(name.trim());
  }

  // ------------------------------------------------------------------ 注入式使用

  async useSecret(input: SecretUseInput): Promise<SecretUseResult> {
    const name = requireString(input.name, 'name').trim();
    const command = requireString(input.command, 'command').trim();
    const args = stringArray(input.args, 'args') ?? [];
    const envVar =
      input.envVar === undefined || input.envVar.trim() === ''
        ? defaultEnvVarFor(name)
        : input.envVar.trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(envVar)) {
      throw new VaultError('BM_SECRET_INVALID_ENV_VAR', 'envVar 必须是合法环境变量名', 400);
    }
    const sessionId = input.sessionId === undefined ? 'mcp' : String(input.sessionId);
    const purpose = input.purpose === undefined ? '' : String(input.purpose);
    const commandDigest = `sha256:${sha256Hex(
      canonicalString({
        command,
        args,
        envVar,
        cwd: input.cwd ?? null,
        timeoutMs: input.timeoutMs ?? null,
      }),
    )}`;
    const intentDigest = intentDigestOf({
      action: 'secret.use',
      name,
      sessionId,
      purpose,
      commandDigest,
    });
    const action = this.action('secret.use', name, 'mcp:bm.secret.use', commandDigest, sessionId);
    this.checkPolicy(action);

    // 注入式执行的一次性租约：在守护进程内部签发并立即消费。
    const lease = this.twofa.issueLeaseForIntent({
      intentDigest,
      ttlMs: this.twoFactorPolicy.leaseTtlMs,
    });
    const verified = this.twofa.verifyLease(lease.token, intentDigest);
    if (!verified.ok) {
      this.append({
        id: `vault-deny-${randomUUID()}`,
        ts: this.now().toISOString(),
        kind: 'alert',
        action,
        decision: {
          kind: 'deny',
          ruleId: 'secret-use-lease',
          reason: `注入式执行租约校验失败：${verified.code ?? 'unknown'}`,
        },
      });
      throw new VaultError(
        verified.code ?? 'BM_LEASE_INVALID',
        verified.message ?? '租约无效',
        403,
      );
    }

    let decrypted: { readonly value: string; readonly metadata: VaultEntryMetadata };
    try {
      decrypted = this.store.decryptedValue(name);
    } catch (error) {
      const status = error instanceof VaultError ? error.status : 500;
      this.auditTamper(action, error);
      throw error instanceof VaultError
        ? error
        : new VaultError('BM_VAULT_TAMPER', '条目解密失败', status);
    }
    const value = decrypted.value;
    let result;
    try {
      result = await this.runner({
        command,
        args,
        envVar,
        secretValue: value,
        ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
        ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
      });
    } catch (error) {
      const code = error instanceof VaultError ? error.code : 'BM_SECRET_COMMAND_FAILED';
      const message = error instanceof Error ? error.message : String(error);
      this.append({
        id: `vault-deny-${randomUUID()}`,
        ts: this.now().toISOString(),
        kind: 'alert',
        action,
        decision: {
          kind: 'deny',
          ruleId: 'secret-use',
          reason: `注入式执行失败（用途=${purpose === '' ? '未指定' : purpose}；命令摘要=${commandDigest}；租约=${verified.leaseId}）：${message}`,
        },
      });
      throw new VaultError(code, message, 500);
    }
    const stdout = redactSecretOutput(result.stdout, [value]);
    const stderr = redactSecretOutput(result.stderr, [value]);
    const ok = result.exitCode === 0 && !result.timedOut;
    this.append({
      id: `secret-use-${randomUUID()}`,
      ts: this.now().toISOString(),
      kind: 'decision',
      action,
      decision: {
        kind: ok ? 'pass' : 'deny',
        ruleId: 'secret-use',
        reason: `使用加密条目 ${name} 注入执行：用途=${purpose === '' ? '未指定' : purpose}；命令摘要=${commandDigest}；时长=${result.durationMs}ms；退出码=${
          result.exitCode === null ? 'null' : String(result.exitCode)
        }；超时=${result.timedOut ? 'true' : 'false'}；租约=${verified.leaseId}；输出已脱敏`,
      },
    });
    return {
      ok,
      exitCode: result.exitCode,
      signal: result.signal,
      timedOut: result.timedOut,
      durationMs: result.durationMs,
      stdout,
      stderr,
      truncated: result.truncated,
      commandDigest,
      envVar,
      leaseId: verified.leaseId ?? lease.leaseId,
      entryVersion: decrypted.metadata.version,
      redacted: true,
    };
  }

  // ------------------------------------------------------------------ 读取式（2FA）

  readSecret(input: SecretReadInput): SecretReadResult {
    const name = requireString(input.name, 'name').trim();
    const sessionId = input.sessionId === undefined ? 'mcp' : String(input.sessionId);
    const purpose = input.purpose === undefined ? '' : String(input.purpose);
    const intentDigest = intentDigestOf({
      action: 'secret.read',
      name,
      sessionId,
      purpose,
    });
    const action = this.action('secret.read', name, 'mcp:bm.secret.read', intentDigest, sessionId);
    this.checkPolicy(action);
    const existing = this.store.getEntryMetadata(name);
    if (existing === undefined || existing.deletedAt !== undefined) {
      throw new VaultError(
        existing?.deletedAt === undefined ? 'BM_VAULT_ENTRY_NOT_FOUND' : 'BM_VAULT_ENTRY_DELETED',
        existing?.deletedAt === undefined ? `未找到加密条目：${name}` : `条目已软删除：${name}`,
        existing?.deletedAt === undefined ? 404 : 410,
      );
    }

    if (input.lease !== undefined) {
      const verified = this.twofa.verifyLease(input.lease, intentDigest);
      if (!verified.ok) {
        this.append({
          id: `vault-deny-${randomUUID()}`,
          ts: this.now().toISOString(),
          kind: 'alert',
          action,
          decision: {
            kind: 'deny',
            ruleId: 'secret-read-lease',
            reason: `读取式租约校验失败（${verified.code ?? 'unknown'}）：${verified.message ?? ''}`,
          },
        });
        throw new VaultError(
          verified.code ?? 'BM_LEASE_INVALID',
          verified.message ?? '租约无效',
          403,
        );
      }
      return this.completeRead(name, verified, action, false);
    }

    const created = this.twofa.createChallenge({
      intentDigest,
      actionKind: 'secret.read',
      target: name,
      scopeKey: `secret.read:${name}`,
      leaseTtlMs: this.twoFactorPolicy.readLeaseTtlMs,
      policy: 'secret.read',
    });
    if (created.remembered && created.lease !== undefined) {
      const verified = this.twofa.verifyLease(created.lease.token, intentDigest);
      if (!verified.ok) {
        throw new VaultError(
          verified.code ?? 'BM_LEASE_INVALID',
          verified.message ?? '租约无效',
          403,
        );
      }
      return this.completeRead(name, verified, action, true);
    }
    const challenge = created.challenge;
    const message = `读取加密条目 ${name} 需要 2FA 批准（challenge=${challenge.id}，到期 ${challenge.expiresAt}）；未下发明文。`;
    this.append({
      id: `secret-read-ask-${randomUUID()}`,
      ts: this.now().toISOString(),
      kind: 'decision',
      action,
      decision: { kind: 'ask', ruleId: 'secret-read-2fa', reason: message },
    });
    return {
      status: 'pending',
      name,
      intentDigest,
      challenge,
      expiresAt: challenge.expiresAt,
      totpEnrolled: this.twofa.status().totpEnrolled,
      message,
    };
  }

  private completeRead(
    name: string,
    verified: {
      readonly leaseId?: string;
      readonly challengeId?: string;
      readonly expiresAt?: string;
      readonly remembered?: boolean;
      readonly approvedBy?: 'totp' | 'confirm';
    },
    action: NormalizedAction,
    rememberedBypass: boolean,
  ): SecretReadResult {
    let decrypted: { readonly value: string; readonly metadata: VaultEntryMetadata };
    try {
      decrypted = this.store.decryptedValue(name);
    } catch (error) {
      this.auditTamper(action, error);
      throw error;
    }
    const remembered = rememberedBypass || verified.remembered === true;
    const leaseId = verified.leaseId ?? 'unknown';
    this.append({
      id: `secret-read-${randomUUID()}`,
      ts: this.now().toISOString(),
      kind: 'decision',
      action,
      ...(verified.challengeId === undefined || verified.approvedBy === undefined
        ? {}
        : {
            human: {
              challengeId: verified.challengeId,
              approvedBy: verified.approvedBy,
            },
          }),
      decision: {
        kind: 'pass',
        ruleId: 'secret-read',
        reason: `读取加密条目 ${name}：2FA 租约 ${leaseId} 校验通过；plaintextExposed: true；${
          remembered ? 'remembered: true' : 'remembered: false'
        }`,
      },
    });
    return {
      status: 'ok',
      name,
      value: decrypted.value,
      version: decrypted.metadata.version,
      leaseId,
      leaseExpiresAt: verified.expiresAt ?? '',
      remembered,
      challengeId: verified.challengeId ?? 'unknown',
    };
  }
}
