import { afterEach, describe, expect, it } from 'vitest';
import { totpCode } from '../src/totp.js';
import { cleanupRoots, createClock, createTestService } from './helpers.js';

afterEach(() => cleanupRoots());

const DIGEST_A = `sha256:${'a'.repeat(64)}`;
const DIGEST_B = `sha256:${'b'.repeat(64)}`;

describe('AC-2：TOTP + challenge/lease', () => {
  it('AC-2-1：未批准的高危动作被 deny；批准后同一动作放行一次，第二次被 deny', () => {
    const { service, audit, clock } = createTestService();
    try {
      const created = service.twofa.createChallenge({
        intentDigest: DIGEST_A,
        actionKind: 'release.publish',
        target: 'prod',
      });
      expect(created.remembered).toBe(false);
      expect(created.lease).toBeUndefined();
      expect(created.challenge.status).toBe('pending');

      const noLease = service.twofa.verifyLease('', DIGEST_A);
      expect(noLease).toMatchObject({ ok: false, code: 'BM_LEASE_INVALID' });
      expect(service.twofa.verifyLease('bmlease.v1.abc.def', DIGEST_A)).toMatchObject({
        ok: false,
        code: 'BM_LEASE_INVALID',
      });
      expect(audit.events.some((event) => event.kind === 'alert')).toBe(true);

      const approved = service.twofa.approveChallenge(created.challenge.id, { method: 'confirm' });
      expect(approved.challenge.status).toBe('approved');
      expect(approved.challenge.approvedBy).toBe('confirm');
      expect(approved.lease.expiresAt).toBe(new Date(clock.currentMs() + 60_000).toISOString());
      expect(
        audit.events.some(
          (event) =>
            event.kind === 'admin' &&
            event.human?.challengeId === created.challenge.id &&
            event.human?.approvedBy === 'confirm',
        ),
      ).toBe(true);

      const first = service.twofa.verifyLease(approved.lease.token, DIGEST_A);
      expect(first).toMatchObject({
        ok: true,
        leaseId: approved.lease.leaseId,
        challengeId: created.challenge.id,
        remembered: false,
        approvedBy: 'confirm',
      });
      const second = service.twofa.verifyLease(approved.lease.token, DIGEST_A);
      expect(second).toMatchObject({ ok: false, code: 'BM_LEASE_ALREADY_USED' });
      expect(
        audit.events.some(
          (event) => event.kind === 'alert' && event.decision?.ruleId === '2fa-lease-reused',
        ),
      ).toBe(true);
    } finally {
      service.close();
    }
  });

  it('AC-2-2：批准后篡改动作目标（intentDigest 不匹配）→ 验签拒绝 + 告警', () => {
    const { service, audit } = createTestService();
    try {
      const created = service.twofa.createChallenge({
        intentDigest: DIGEST_A,
        actionKind: 'net.navigate',
        target: 'https://good.example/path',
      });
      const approved = service.twofa.approveChallenge(created.challenge.id, { method: 'confirm' });
      const tampered = service.twofa.verifyLease(approved.lease.token, DIGEST_B);
      expect(tampered).toMatchObject({ ok: false, code: 'BM_LEASE_INTENT_MISMATCH' });
      const alert = audit.events.find(
        (event) => event.kind === 'alert' && event.decision?.ruleId === '2fa-lease-mismatch',
      );
      expect(alert).toBeDefined();
      expect(alert?.decision?.reason).toContain('tamper');
      // 篡改失败不会消费原租约：原目标仍可放行一次
      const original = service.twofa.verifyLease(approved.lease.token, DIGEST_A);
      expect(original.ok).toBe(true);
    } finally {
      service.close();
    }
  });

  it('AC-2-3：challenge 超时 120s 自动失效，状态明确显示过期', () => {
    const { service, clock } = createTestService();
    try {
      const created = service.twofa.createChallenge({
        intentDigest: DIGEST_A,
        actionKind: 'release.publish',
      });
      expect(
        Date.parse(created.challenge.expiresAt) - Date.parse(created.challenge.createdAt),
      ).toBe(120_000);
      expect(created.challenge.status).toBe('pending');
      clock.advance(119_999);
      expect(service.twofa.getChallenge(created.challenge.id)?.status).toBe('pending');
      clock.advance(2);
      const expired = service.twofa.getChallenge(created.challenge.id);
      expect(expired?.status).toBe('expired');
      expect(service.twofa.listChallenges()[0]?.status).toBe('expired');
      expect(service.twofa.status()).toMatchObject({ expiredChallenges: 1, pendingChallenges: 0 });
      expect(() =>
        service.twofa.approveChallenge(created.challenge.id, { method: 'confirm' }),
      ).toThrowError(expect.objectContaining({ code: 'BM_CHALLENGE_EXPIRED' }));
    } finally {
      service.close();
    }
  });

  it('AC-2-4：记住 5 分钟同类动作免挑战（审计 remembered: true），范围外仍需挑战', () => {
    const { service, audit, clock } = createTestService();
    try {
      const first = service.twofa.createChallenge({
        intentDigest: DIGEST_A,
        actionKind: 'release.publish',
        target: 'prod-a',
        scopeKey: 'release.publish:prod-a',
      });
      const approved = service.twofa.approveChallenge(first.challenge.id, {
        method: 'confirm',
        remember: true,
      });
      expect(approved.remembered).toBe(false);

      const sameClass = service.twofa.createChallenge({
        intentDigest: DIGEST_B,
        actionKind: 'release.publish',
        target: 'prod-a',
        scopeKey: 'release.publish:prod-a',
      });
      expect(sameClass.remembered).toBe(true);
      expect(sameClass.lease).toBeDefined();
      expect(sameClass.challenge.status).toBe('approved');
      expect(service.twofa.verifyLease(sameClass.lease!.token, DIGEST_B).ok).toBe(true);
      const rememberedEvent = audit.events.find(
        (event) =>
          event.kind === 'admin' &&
          event.decision?.ruleId === '2fa-remember' &&
          String(event.decision?.reason).includes('remembered: true'),
      );
      expect(rememberedEvent).toBeDefined();

      const otherTarget = service.twofa.createChallenge({
        intentDigest: DIGEST_B,
        actionKind: 'release.publish',
        target: 'prod-b',
        scopeKey: 'release.publish:prod-b',
      });
      expect(otherTarget.remembered).toBe(false);
      expect(otherTarget.lease).toBeUndefined();
      expect(otherTarget.challenge.status).toBe('pending');

      clock.advance(300_001);
      const afterWindow = service.twofa.createChallenge({
        intentDigest: DIGEST_A,
        actionKind: 'release.publish',
        target: 'prod-a',
        scopeKey: 'release.publish:prod-a',
      });
      expect(afterWindow.remembered).toBe(false);
      expect(afterWindow.challenge.status).toBe('pending');
    } finally {
      service.close();
    }
  });

  it('AC-2-5：TOTP 错误 5 次锁定 5 分钟，锁定期间人工确认兜底', () => {
    const { service, audit, clock } = createTestService();
    try {
      const enrollment = service.twofa.enrollTotp('alice');
      expect(enrollment.algorithm).toBe('SHA1');
      expect(enrollment.secret.length).toBeGreaterThan(16);
      expect(audit.events.some((event) => JSON.stringify(event).includes(enrollment.secret))).toBe(
        false,
      );
      expect(JSON.stringify(service.getStatus())).not.toContain(enrollment.secret);

      const validCode = totpCode(enrollment.secret, clock.currentMs());
      const wrongCode = validCode === '000000' ? '111111' : '000000';
      const challenge = service.twofa.createChallenge({
        intentDigest: DIGEST_A,
        actionKind: 'auth.login',
        target: 'prod',
      });

      for (let attempt = 1; attempt <= 4; attempt += 1) {
        expect(() =>
          service.twofa.approveChallenge(challenge.challenge.id, {
            method: 'totp',
            code: wrongCode,
          }),
        ).toThrowError(expect.objectContaining({ code: 'BM_TOTP_INVALID', status: 401 }));
        expect(service.twofa.status().totpFailures).toBe(attempt);
      }
      expect(() =>
        service.twofa.approveChallenge(challenge.challenge.id, {
          method: 'totp',
          code: wrongCode,
        }),
      ).toThrowError(expect.objectContaining({ code: 'BM_TOTP_LOCKED', status: 423 }));
      const lockedStatus = service.twofa.status();
      expect(lockedStatus.totpLocked).toBe(true);
      expect(lockedStatus.lockedUntil).toBe(new Date(clock.currentMs() + 300_000).toISOString());
      expect(
        audit.events.some(
          (event) =>
            event.kind === 'alert' &&
            event.decision?.ruleId === '2fa-totp-locked' &&
            !JSON.stringify(event).includes(enrollment.secret),
        ),
      ).toBe(true);

      // 锁定期间即使 TOTP 正确也拒绝
      const freshValid = totpCode(enrollment.secret, clock.currentMs());
      expect(() =>
        service.twofa.approveChallenge(challenge.challenge.id, {
          method: 'totp',
          code: freshValid,
        }),
      ).toThrowError(expect.objectContaining({ code: 'BM_TOTP_LOCKED' }));

      // 人工确认兜底仍然可用
      const approved = service.twofa.approveChallenge(challenge.challenge.id, {
        method: 'confirm',
      });
      expect(approved.challenge.approvedBy).toBe('confirm');
      expect(approved.lease.token).toMatch(/^bmlease\.v1\./);

      // 锁定 5 分钟后 TOTP 恢复
      clock.advance(300_001);
      const nextChallenge = service.twofa.createChallenge({
        intentDigest: DIGEST_B,
        actionKind: 'auth.login',
        target: 'prod',
      });
      const codeAfterUnlock = totpCode(enrollment.secret, clock.currentMs());
      const afterUnlock = service.twofa.approveChallenge(nextChallenge.challenge.id, {
        method: 'totp',
        code: codeAfterUnlock,
      });
      expect(afterUnlock.challenge.approvedBy).toBe('totp');
      expect(service.twofa.status().totpLocked).toBe(false);
      expect(service.twofa.status().totpFailures).toBe(0);
    } finally {
      service.close();
    }
  });

  it('批准已决定/不存在的挑战报错；拒绝写入审计', () => {
    const { service, audit } = createTestService();
    try {
      expect(() => service.twofa.approveChallenge('missing', { method: 'confirm' })).toThrowError(
        expect.objectContaining({ code: 'BM_CHALLENGE_NOT_FOUND' }),
      );
      const created = service.twofa.createChallenge({ intentDigest: DIGEST_A });
      const denied = service.twofa.denyChallenge(created.challenge.id);
      expect(denied.status).toBe('denied');
      expect(
        audit.events.some(
          (event) => event.kind === 'admin' && event.decision?.ruleId === '2fa-deny',
        ),
      ).toBe(true);
      expect(() => service.twofa.denyChallenge(created.challenge.id)).toThrowError(
        expect.objectContaining({ code: 'BM_CHALLENGE_DECIDED' }),
      );
    } finally {
      service.close();
    }
  });
});
