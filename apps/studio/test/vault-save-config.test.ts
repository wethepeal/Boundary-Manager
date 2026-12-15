import { describe, expect, it } from 'vitest';
import { configWithVaultEnabled } from '../src/shared/api';
import type { BoundaryConfig } from '../src/shared/types';

const BASE: BoundaryConfig = {
  version: 1,
  profile: 'm5-vault',
  target: 'dsh',
  guard: {
    defaults: { unmatched: 'allow', degradedMode: 'allow' },
    rules: [],
    execAllowlist: [],
  },
  features: { guard: true, net: false, app: false, vault: false, twoFactor: false, scan: false },
};

describe('Studio 加密库/2FA 配置保存', () => {
  it('保存 vault 配置时启用 features.vault，可按选项同时启用 twoFactor', () => {
    const vault = {
      mode: 'whitelist' as const,
      allowUse: true,
      readRequiresTwoFactor: true,
      rules: [
        {
          id: 'vault-rule-1',
          name: 'API_KEY',
          mode: 'allow' as const,
          actions: ['read', 'use'] as const,
        },
      ],
    };
    const next = configWithVaultEnabled(BASE, vault, {
      twoFactor: true,
      twoFactorPolicy: { challengeTtlMs: 120000 },
    });
    expect(next.features?.vault).toBe(true);
    expect(next.features?.twoFactor).toBe(true);
    expect(next.features?.guard).toBe(true);
    expect(next.features?.net).toBe(false);
    expect(next.vault).toEqual(vault);
    expect(next.twoFactor).toEqual({ challengeTtlMs: 120000 });
    expect(BASE.features?.vault).toBe(false);
    expect(BASE.vault).toBeUndefined();

    const vaultOnly = configWithVaultEnabled(BASE, {});
    expect(vaultOnly.features?.vault).toBe(true);
    expect(vaultOnly.features?.twoFactor).toBe(false);
  });
});
