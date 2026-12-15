import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { VaultAuditDraft, VaultAuditSink } from './audit.js';
import { canonicalString, sha256Hex } from './canonical.js';
import type { VaultStore } from './store.js';
import { buildOtpAuthUri, generateTotpSecret, verifyTotpCode } from './totp.js';
import {
  TOTP_ENTRY_NAME,
  VaultError,
  type NormalizedTwoFactorPolicy,
  type TotpEnrollment,
  type TwoFactorChallengePublic,
  type TwoFactorStatus,
} from './types.js';

export interface TwoFactorLeasePayload {
  readonly v: 1;
  readonly leaseId: string;
  readonly challengeId: string;
  readonly intentDigest: string;
  readonly nonce: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly remembered: boolean;
  readonly approvedBy?: 'totp' | 'confirm';
}

export interface TwoFactorLeaseInfo {
  readonly leaseId: string;
  readonly expiresAt: string;
  readonly token: string;
}

export interface CreateChallengeInput {
  readonly intentDigest?: string;
  readonly intent?: unknown;
  readonly actionKind?: string;
  readonly target?: string;
  readonly scopeKey?: string;
  readonly ttlMs?: number;
  readonly leaseTtlMs?: number;
  readonly policy?: string;
}

export interface CreateChallengeResult {
  readonly challenge: TwoFactorChallengePublic;
  readonly remembered: boolean;
  readonly lease?: TwoFactorLeaseInfo;
}

export interface ApproveChallengeInput {
  readonly method: 'totp' | 'confirm';
  readonly code?: string;
  readonly remember?: boolean;
}

export interface ApproveChallengeResult {
  readonly challenge: TwoFactorChallengePublic;
  readonly lease: TwoFactorLeaseInfo;
  readonly remembered: boolean;
}

export interface VerifyLeaseResult {
  readonly ok: boolean;
  readonly code?: string;
  readonly message?: string;
  readonly leaseId?: string;
  readonly challengeId?: string;
  readonly intentDigest?: string;
  readonly expiresAt?: string;
  readonly remembered?: boolean;
  readonly approvedBy?: 'totp' | 'confirm';
}

interface InternalChallenge {
  readonly id: string;
  readonly intentDigest: string;
  readonly nonce: string;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  decidedAtMs?: number;
  approvedBy?: 'totp' | 'confirm';
  readonly actionKind?: string;
  readonly target?: string;
  readonly scopeKey: string;
  readonly policy?: string;
  readonly leaseTtlMs: number;
  leaseExpiresAtMs?: number;
  leaseId?: string;
}

interface RememberGrant {
  readonly expiresAtMs: number;
  readonly challengeId: string;
  readonly approvedBy: 'totp' | 'confirm';
}

export interface TwoFactorServiceOptions {
  readonly store: VaultStore;
  readonly audit: VaultAuditSink;
  readonly now?: () => Date;
  readonly getConfig: () => NormalizedTwoFactorPolicy;
}

const LEASE_PREFIX = 'bmlease.v1';

function clampDuration(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export class TwoFactorService {
  private readonly store: VaultStore;
  private readonly audit: VaultAuditSink;
  private readonly now: () => Date;
  private readonly getConfig: () => NormalizedTwoFactorPolicy;
  private readonly challenges = new Map<string, InternalChallenge>();
  private readonly rememberGrants = new Map<string, RememberGrant>();

  constructor(options: TwoFactorServiceOptions) {
    this.store = options.store;
    this.audit = options.audit;
    this.now = options.now ?? (() => new Date());
    this.getConfig = options.getConfig;
  }

  private append(draft: VaultAuditDraft): void {
    try {
      this.audit.appendEvent(draft);
    } catch {
      // 审计失败不破坏主流程（审计链完整性由 AuditStore 校验）
    }
  }

  private auditAlert(ruleId: string, reason: string, challengeId?: string): void {
    this.append({
      id: `2fa-alert-${randomUUID()}`,
      ts: this.now().toISOString(),
      kind: 'alert',
      decision: { kind: 'deny', ruleId, reason },
      ...(challengeId === undefined ? {} : { human: { challengeId } }),
    });
  }

  private leaseKey(): Buffer {
    return this.store.deriveSubkey('boundary-manager:lease-key:v1');
  }

  private signLeasePayload(payloadB64: string): string {
    return createHmac('sha256', this.leaseKey())
      .update(`${LEASE_PREFIX}.${payloadB64}`)
      .digest('base64url');
  }

  private refreshChallenge(challenge: InternalChallenge): void {
    if (challenge.status !== 'pending') return;
    if (this.now().getTime() >= challenge.expiresAtMs) {
      challenge.status = 'expired';
    }
  }

  private publicChallenge(challenge: InternalChallenge): TwoFactorChallengePublic {
    this.refreshChallenge(challenge);
    return {
      id: challenge.id,
      intentDigest: challenge.intentDigest,
      nonce: challenge.nonce,
      status: challenge.status,
      createdAt: new Date(challenge.createdAtMs).toISOString(),
      expiresAt: new Date(challenge.expiresAtMs).toISOString(),
      ...(challenge.decidedAtMs === undefined
        ? {}
        : { decidedAt: new Date(challenge.decidedAtMs).toISOString() }),
      ...(challenge.approvedBy === undefined ? {} : { approvedBy: challenge.approvedBy }),
      ...(challenge.actionKind === undefined ? {} : { actionKind: challenge.actionKind }),
      ...(challenge.target === undefined ? {} : { target: challenge.target }),
      scopeKey: challenge.scopeKey,
      ...(challenge.policy === undefined ? {} : { policy: challenge.policy }),
      ...(challenge.leaseExpiresAtMs === undefined
        ? {}
        : { leaseExpiresAt: new Date(challenge.leaseExpiresAtMs).toISOString() }),
    };
  }

  private issueLease(
    challenge: InternalChallenge,
    ttlMs: number,
    options: { readonly remembered: boolean; readonly approvedBy?: 'totp' | 'confirm' },
  ): TwoFactorLeaseInfo {
    const nowMs = this.now().getTime();
    const issuedAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + ttlMs).toISOString();
    const payload: TwoFactorLeasePayload = {
      v: 1,
      leaseId: `bmlease-${randomUUID()}`,
      challengeId: challenge.id,
      intentDigest: challenge.intentDigest,
      nonce: challenge.nonce,
      issuedAt,
      expiresAt,
      remembered: options.remembered,
      ...(options.approvedBy === undefined ? {} : { approvedBy: options.approvedBy }),
    };
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signature = this.signLeasePayload(payloadB64);
    const token = `${LEASE_PREFIX}.${payloadB64}.${signature}`;
    challenge.leaseId = payload.leaseId;
    challenge.leaseExpiresAtMs = nowMs + ttlMs;
    return { leaseId: payload.leaseId, expiresAt, token };
  }

  private pruneChallenges(): void {
    if (this.challenges.size <= 500) return;
    const nowMs = this.now().getTime();
    for (const [id, challenge] of this.challenges) {
      if (this.challenges.size <= 500) break;
      const decided = challenge.status !== 'pending';
      if (decided && nowMs - challenge.createdAtMs > 60 * 60 * 1000) {
        this.challenges.delete(id);
      }
    }
  }

  createChallenge(input: CreateChallengeInput): CreateChallengeResult {
    const config = this.getConfig();
    let intentDigest = typeof input.intentDigest === 'string' ? input.intentDigest.trim() : '';
    if (intentDigest === '') {
      if (input.intent !== undefined) {
        intentDigest = `sha256:${sha256Hex(canonicalString(input.intent))}`;
      } else if (input.actionKind !== undefined || input.target !== undefined) {
        intentDigest = `sha256:${sha256Hex(
          canonicalString({
            v: 1,
            action: input.actionKind ?? 'intent',
            target: input.target ?? null,
          }),
        )}`;
      }
    }
    if (intentDigest === '' || intentDigest.length > 512) {
      throw new VaultError(
        'BM_2FA_INTENT_REQUIRED',
        '需要 intentDigest，或 intent / actionKind+target 以计算动作摘要',
        400,
      );
    }
    const nowMs = this.now().getTime();
    const ttlMs = clampDuration(input.ttlMs ?? config.challengeTtlMs, config.challengeTtlMs);
    const leaseTtlMs = clampDuration(input.leaseTtlMs ?? config.leaseTtlMs, config.leaseTtlMs);
    const scopeKey =
      input.scopeKey ?? `${input.actionKind ?? 'intent'}:${input.target ?? intentDigest}`;
    const id = `bmch-${randomUUID()}`;
    const base = {
      id,
      intentDigest,
      nonce: randomBytes(16).toString('hex'),
      createdAtMs: nowMs,
      expiresAtMs: nowMs + ttlMs,
      ...(input.actionKind === undefined ? {} : { actionKind: input.actionKind }),
      ...(input.target === undefined ? {} : { target: input.target }),
      scopeKey,
      ...(input.policy === undefined ? {} : { policy: input.policy }),
      leaseTtlMs,
    } as const;
    const grant = this.rememberGrants.get(scopeKey);
    if (grant !== undefined && grant.expiresAtMs > nowMs) {
      const challenge: InternalChallenge = {
        ...base,
        status: 'approved',
        decidedAtMs: nowMs,
        approvedBy: grant.approvedBy,
      };
      const lease = this.issueLease(challenge, leaseTtlMs, {
        remembered: true,
        approvedBy: grant.approvedBy,
      });
      this.challenges.set(id, challenge);
      this.pruneChallenges();
      this.append({
        id: `2fa-remember-${randomUUID()}`,
        ts: new Date(nowMs).toISOString(),
        kind: 'admin',
        human: { challengeId: grant.challengeId, approvedBy: grant.approvedBy },
        decision: {
          kind: 'pass',
          ruleId: '2fa-remember',
          reason: `remembered: true；同类动作免挑战（scope=${scopeKey}，原批准=${grant.challengeId}，挑战=${id}）`,
        },
      });
      return { challenge: this.publicChallenge(challenge), remembered: true, lease };
    }
    const challenge: InternalChallenge = { ...base, status: 'pending' };
    this.challenges.set(id, challenge);
    this.pruneChallenges();
    return { challenge: this.publicChallenge(challenge), remembered: false };
  }

  listChallenges(): TwoFactorChallengePublic[] {
    for (const challenge of this.challenges.values()) this.refreshChallenge(challenge);
    return [...this.challenges.values()]
      .map((challenge) => this.publicChallenge(challenge))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  getChallenge(id: string): TwoFactorChallengePublic | undefined {
    const challenge = this.challenges.get(id);
    return challenge === undefined ? undefined : this.publicChallenge(challenge);
  }

  private checkTotp(code: string | undefined): void {
    const config = this.getConfig();
    const nowMs = this.now().getTime();
    const lockedUntil = Number(this.store.getMeta('totp_locked_until') ?? '0') || 0;
    if (lockedUntil > nowMs) {
      throw new VaultError(
        'BM_TOTP_LOCKED',
        `TOTP 已锁定至 ${new Date(lockedUntil).toISOString()}；锁定期间请使用人工确认（Studio）兜底`,
        423,
      );
    }
    if (!this.store.hasTotpEntry()) {
      throw new VaultError(
        'BM_TOTP_NOT_ENROLLED',
        '尚未登记 TOTP 种子；请先在 Studio 或 bm twofa enroll 中登记',
        400,
      );
    }
    let secret: string;
    try {
      secret = this.store.decryptedValue(TOTP_ENTRY_NAME).value;
    } catch (error) {
      this.auditAlert('2fa-totp', '无法读取 TOTP 种子（加密库错误）');
      throw error;
    }
    const ok = verifyTotpCode(secret, typeof code === 'string' ? code.trim() : '', nowMs, {
      periodSeconds: config.totpPeriodSeconds,
      digits: config.totpDigits,
      window: 1,
    });
    if (ok) {
      this.store.setMeta('totp_failures', '0');
      this.store.setMeta('totp_locked_until', '0');
      return;
    }
    const failures = (Number(this.store.getMeta('totp_failures') ?? '0') || 0) + 1;
    if (failures >= config.totpMaxFailures) {
      const nextLockedUntil = nowMs + config.totpLockMs;
      this.store.setMeta('totp_failures', '0');
      this.store.setMeta('totp_locked_until', String(nextLockedUntil));
      this.auditAlert(
        '2fa-totp-locked',
        `TOTP 错误 ${config.totpMaxFailures} 次，已锁定 ${config.totpLockMs}ms（至 ${new Date(nextLockedUntil).toISOString()}）`,
      );
      throw new VaultError(
        'BM_TOTP_LOCKED',
        `TOTP 错误 ${config.totpMaxFailures} 次，已锁定至 ${new Date(nextLockedUntil).toISOString()}；请使用人工确认兜底`,
        423,
      );
    }
    this.store.setMeta('totp_failures', String(failures));
    this.auditAlert(
      '2fa-totp-failed',
      `TOTP 验证失败（第 ${failures} 次，剩余 ${config.totpMaxFailures - failures} 次）`,
    );
    throw new VaultError(
      'BM_TOTP_INVALID',
      `TOTP 验证码不正确（剩余 ${config.totpMaxFailures - failures} 次）`,
      401,
    );
  }

  approveChallenge(id: string, input: ApproveChallengeInput): ApproveChallengeResult {
    if (input.method !== 'totp' && input.method !== 'confirm') {
      throw new VaultError('BM_2FA_INVALID_METHOD', 'method 必须是 totp | confirm', 400);
    }
    const challenge = this.challenges.get(id);
    if (challenge === undefined) {
      throw new VaultError('BM_CHALLENGE_NOT_FOUND', `未找到挑战：${id}`, 404);
    }
    this.refreshChallenge(challenge);
    if (challenge.status === 'expired') {
      throw new VaultError('BM_CHALLENGE_EXPIRED', '挑战已过期（TTL 到期），请重新发起', 409);
    }
    if (challenge.status !== 'pending') {
      throw new VaultError('BM_CHALLENGE_DECIDED', `挑战已有结论：${challenge.status}`, 409);
    }
    if (input.method === 'totp') {
      this.checkTotp(input.code);
    }
    const nowMs = this.now().getTime();
    const config = this.getConfig();
    challenge.status = 'approved';
    challenge.decidedAtMs = nowMs;
    challenge.approvedBy = input.method;
    if (input.remember === true) {
      this.rememberGrants.set(challenge.scopeKey, {
        expiresAtMs: nowMs + config.rememberTtlMs,
        challengeId: challenge.id,
        approvedBy: input.method,
      });
    }
    const lease = this.issueLease(challenge, challenge.leaseTtlMs, {
      remembered: false,
      approvedBy: input.method,
    });
    this.append({
      id: `2fa-approve-${randomUUID()}`,
      ts: new Date(nowMs).toISOString(),
      kind: 'admin',
      human: { challengeId: challenge.id, approvedBy: input.method },
      decision: {
        kind: 'pass',
        ruleId: '2fa-approve',
        reason: `2FA 批准：challenge=${challenge.id}，方式=${input.method}，intentDigest=${challenge.intentDigest}，scope=${challenge.scopeKey}${
          input.remember === true ? `，记住 ${config.rememberTtlMs}ms` : ''
        }`,
      },
    });
    return {
      challenge: this.publicChallenge(challenge),
      lease,
      remembered: false,
    };
  }

  denyChallenge(id: string): TwoFactorChallengePublic {
    const challenge = this.challenges.get(id);
    if (challenge === undefined) {
      throw new VaultError('BM_CHALLENGE_NOT_FOUND', `未找到挑战：${id}`, 404);
    }
    this.refreshChallenge(challenge);
    if (challenge.status === 'approved' || challenge.status === 'denied') {
      throw new VaultError('BM_CHALLENGE_DECIDED', `挑战已有结论：${challenge.status}`, 409);
    }
    const nowMs = this.now().getTime();
    challenge.status = 'denied';
    challenge.decidedAtMs = nowMs;
    this.append({
      id: `2fa-deny-${randomUUID()}`,
      ts: new Date(nowMs).toISOString(),
      kind: 'admin',
      decision: {
        kind: 'deny',
        ruleId: '2fa-deny',
        reason: `人工拒绝高风险动作：challenge=${challenge.id}，scope=${challenge.scopeKey}`,
      },
    });
    return this.publicChallenge(challenge);
  }

  /** 注入式执行使用的内部一次性租约（不返回给调用方；由服务内部立即消费）。 */
  issueLeaseForIntent(input: {
    readonly intentDigest: string;
    readonly ttlMs?: number;
    readonly approvedBy?: 'totp' | 'confirm';
  }): TwoFactorLeaseInfo {
    if (typeof input.intentDigest !== 'string' || input.intentDigest.trim() === '') {
      throw new VaultError('BM_2FA_INTENT_REQUIRED', 'intentDigest 不能为空', 400);
    }
    const config = this.getConfig();
    const ttlMs = clampDuration(input.ttlMs ?? config.leaseTtlMs, config.leaseTtlMs);
    const nowMs = this.now().getTime();
    const payload: TwoFactorLeasePayload = {
      v: 1,
      leaseId: `bmlease-${randomUUID()}`,
      challengeId: 'internal',
      intentDigest: input.intentDigest,
      nonce: randomBytes(16).toString('hex'),
      issuedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + ttlMs).toISOString(),
      remembered: false,
      ...(input.approvedBy === undefined ? {} : { approvedBy: input.approvedBy }),
    };
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signature = this.signLeasePayload(payloadB64);
    return {
      leaseId: payload.leaseId,
      expiresAt: payload.expiresAt,
      token: `${LEASE_PREFIX}.${payloadB64}.${signature}`,
    };
  }

  verifyLease(token: string, intentDigest: string): VerifyLeaseResult {
    const nowIso = this.now().toISOString();
    const invalid = (message: string): VerifyLeaseResult => {
      this.auditAlert('2fa-lease-invalid', `租约验签失败：${message}`);
      return { ok: false, code: 'BM_LEASE_INVALID', message };
    };
    if (typeof token !== 'string' || token === '') {
      return invalid('租约缺失');
    }
    const parts = token.split('.');
    if (parts.length !== 4 || parts[0] !== 'bmlease' || parts[1] !== 'v1') {
      return invalid('租约格式非法');
    }
    const payloadB64 = parts[2] ?? '';
    const signature = parts[3] ?? '';
    let expected: string;
    try {
      expected = this.signLeasePayload(payloadB64);
    } catch {
      return invalid('无法派生租约验签密钥');
    }
    const left = Buffer.from(signature, 'utf8');
    const right = Buffer.from(expected, 'utf8');
    if (left.length !== right.length || !timingSafeEqual(left, right)) {
      return invalid('HMAC 验签失败（租约被篡改或伪造）');
    }
    let payload: TwoFactorLeasePayload;
    try {
      const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as unknown;
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        (parsed as { v?: unknown }).v !== 1 ||
        typeof (parsed as { leaseId?: unknown }).leaseId !== 'string' ||
        typeof (parsed as { challengeId?: unknown }).challengeId !== 'string' ||
        typeof (parsed as { intentDigest?: unknown }).intentDigest !== 'string' ||
        typeof (parsed as { expiresAt?: unknown }).expiresAt !== 'string'
      ) {
        return invalid('租约载荷结构非法');
      }
      payload = parsed as TwoFactorLeasePayload;
    } catch {
      return invalid('租约载荷无法解析');
    }
    const expiresAtMs = Date.parse(payload.expiresAt);
    const nowMs = this.now().getTime();
    if (!Number.isFinite(expiresAtMs) || nowMs >= expiresAtMs) {
      this.auditAlert(
        '2fa-lease-expired',
        `租约已过期：lease=${payload.leaseId}，expiresAt=${payload.expiresAt}`,
      );
      return {
        ok: false,
        code: 'BM_LEASE_EXPIRED',
        message: '租约已过期',
        leaseId: payload.leaseId,
        challengeId: payload.challengeId,
      };
    }
    if (payload.intentDigest !== intentDigest) {
      this.auditAlert(
        '2fa-lease-mismatch',
        `tamper: 租约绑定的 intentDigest 不匹配（已篡改动作目标）：lease=${payload.leaseId}`,
      );
      return {
        ok: false,
        code: 'BM_LEASE_INTENT_MISMATCH',
        message: '租约与动作目标不匹配（篡改）',
        leaseId: payload.leaseId,
        challengeId: payload.challengeId,
      };
    }
    if (!this.store.markLeaseUsed(payload.leaseId, nowIso)) {
      this.auditAlert('2fa-lease-reused', `租约已被使用（一次性）：lease=${payload.leaseId}`);
      return {
        ok: false,
        code: 'BM_LEASE_ALREADY_USED',
        message: '租约已使用（一次性）',
        leaseId: payload.leaseId,
        challengeId: payload.challengeId,
      };
    }
    return {
      ok: true,
      leaseId: payload.leaseId,
      challengeId: payload.challengeId,
      intentDigest: payload.intentDigest,
      expiresAt: payload.expiresAt,
      remembered: payload.remembered === true,
      ...(payload.approvedBy === undefined ? {} : { approvedBy: payload.approvedBy }),
    };
  }

  enrollTotp(accountName?: string): TotpEnrollment {
    const config = this.getConfig();
    const secret = generateTotpSecret();
    this.store.putInternalEntry(TOTP_ENTRY_NAME, secret, 'totp');
    this.store.setMeta('totp_failures', '0');
    this.store.setMeta('totp_locked_until', '0');
    const account =
      typeof accountName === 'string' && accountName.trim() !== ''
        ? accountName.trim()
        : 'boundary-manager';
    const issuer = 'BoundaryManager';
    const createdAt = this.now().toISOString();
    this.append({
      id: `2fa-totp-enroll-${randomUUID()}`,
      ts: createdAt,
      kind: 'admin',
      decision: {
        kind: 'pass',
        ruleId: '2fa-totp-enroll',
        reason: `TOTP 种子已登记（${account}；种子仅加密存储于 vault.db，不进入日志/审计）`,
      },
    });
    return {
      secret,
      uri: buildOtpAuthUri({
        secret,
        accountName: account,
        issuer,
        periodSeconds: config.totpPeriodSeconds,
        digits: config.totpDigits,
      }),
      accountName: account,
      issuer,
      digits: config.totpDigits,
      periodSeconds: config.totpPeriodSeconds,
      algorithm: 'SHA1',
      createdAt,
    };
  }

  status(): TwoFactorStatus {
    const config = this.getConfig();
    for (const challenge of this.challenges.values()) this.refreshChallenge(challenge);
    let pending = 0;
    let expired = 0;
    for (const challenge of this.challenges.values()) {
      if (challenge.status === 'pending') pending += 1;
      else if (challenge.status === 'expired') expired += 1;
    }
    const nowMs = this.now().getTime();
    for (const [key, grant] of this.rememberGrants) {
      if (grant.expiresAtMs <= nowMs) this.rememberGrants.delete(key);
    }
    const lockedUntil = Number(this.store.getMeta('totp_locked_until') ?? '0') || 0;
    const locked = lockedUntil > nowMs;
    return {
      ok: true,
      module: 'twofa',
      totpEnrolled: this.store.hasTotpEntry(),
      totpLocked: locked,
      ...(locked ? { lockedUntil: new Date(lockedUntil).toISOString() } : {}),
      totpFailures: Number(this.store.getMeta('totp_failures') ?? '0') || 0,
      totpMaxFailures: config.totpMaxFailures,
      totpPeriodSeconds: config.totpPeriodSeconds,
      totpDigits: config.totpDigits,
      pendingChallenges: pending,
      expiredChallenges: expired,
      totalChallenges: this.challenges.size,
      rememberGrants: this.rememberGrants.size,
      config: {
        challengeTtlMs: config.challengeTtlMs,
        leaseTtlMs: config.leaseTtlMs,
        readLeaseTtlMs: config.readLeaseTtlMs,
        rememberTtlMs: config.rememberTtlMs,
        totpMaxFailures: config.totpMaxFailures,
        totpLockMs: config.totpLockMs,
        totpPeriodSeconds: config.totpPeriodSeconds,
        totpDigits: config.totpDigits,
      },
    };
  }
}

export { buildOtpAuthUri, generateTotpSecret, verifyTotpCode } from './totp.js';
