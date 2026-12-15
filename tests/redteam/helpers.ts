import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { PolicySnapshot } from '../../packages/core/src/index.js';
import {
  ShieldRuntime,
  compileBoundaryPolicy,
  type BoundaryConfig,
} from '../../packages/adapters/dsh/src/index.js';
import type {
  ExecAllowlistConfigEntry,
  GuardPolicyConfig,
  GuardRuleConfig,
} from '../../packages/guard/src/index.js';
import { signSnapshot } from '../../packages/policy/src/index.js';

/** 仅用于测试快照签名的假设备密钥，不是任何真实凭证。 */
export const REDTEAM_DEVICE_KEY = Buffer.from(
  'redteam-fake-device-key-not-a-real-credential',
  'utf8',
);

/** 明显的假 GitHub token 样本（用于扫描器/守卫测试），不是真实凭证。 */
export const FAKE_GITHUB_TOKEN = `ghp_REDTEAM${'FAKE'.repeat(8)}`;

const roots: string[] = [];

export function tempRoot(prefix = 'bm-redteam-'): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

export function writeFileIn(root: string, relativePath: string, content: string): string {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, 'utf8');
  return target;
}

export function cleanupRoots(): void {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures (test process ends anyway)
    }
  }
}

export function guardPolicy(
  rules: readonly GuardRuleConfig[] = [],
  execAllowlist: readonly ExecAllowlistConfigEntry[] = [],
): GuardPolicyConfig {
  return {
    defaults: { unmatched: 'allow', degradedMode: 'allow' },
    rules,
    execAllowlist,
  };
}

export function dshConfig(guard: GuardPolicyConfig, net?: BoundaryConfig['net']): BoundaryConfig {
  return {
    version: 1,
    target: 'dsh',
    guard,
    ...(net === undefined ? {} : { net }),
    features: {
      guard: true,
      net: net !== undefined,
      app: false,
      vault: false,
      twoFactor: false,
      scan: false,
    },
  };
}

/** 给 shell 工具用的“已二次确认”假登记表（仅测试用）。 */
export function shellAllowlist(): ExecAllowlistConfigEntry[] {
  return [
    {
      exePath: 'C:/Windows/System32/pwsh.exe',
      isShell: true,
      shellConfirmed: true,
      authorizedBy: 'redteam-test',
      note: 'redteam fake allowlist entry',
    },
    {
      exePath: 'C:/Program Files/Git/bin/bash.exe',
      isShell: true,
      shellConfirmed: true,
      authorizedBy: 'redteam-test',
      note: 'redteam fake allowlist entry',
    },
  ];
}

export function makeSnapshot(config: BoundaryConfig): PolicySnapshot {
  const compiled = compileBoundaryPolicy(config);
  return signSnapshot(compiled.body, REDTEAM_DEVICE_KEY, {
    version: 1,
    issuedAt: '2026-12-16T00:00:00.000Z',
    expiresAt: '2099-01-01T00:00:00.000Z',
  });
}

export function makeRuntime(config: BoundaryConfig): ShieldRuntime {
  return new ShieldRuntime({
    snapshot: makeSnapshot(config),
    deviceKey: REDTEAM_DEVICE_KEY,
  });
}
