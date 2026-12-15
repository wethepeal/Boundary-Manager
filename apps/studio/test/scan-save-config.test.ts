import { describe, expect, it } from 'vitest';
import { configWithScanEnabled } from '../src/shared/api';
import type { BoundaryConfig } from '../src/shared/types';

const BASE: BoundaryConfig = {
  version: 1,
  profile: 'm6-scan',
  target: 'dsh',
  guard: {
    defaults: { unmatched: 'allow', degradedMode: 'allow' },
    rules: [],
    execAllowlist: [],
  },
  features: { guard: true, net: false, app: false, vault: false, twoFactor: false, scan: false },
};

describe('Studio 脱敏扫描配置保存', () => {
  it('保存 scan 配置时启用 features.scan 且不改变其他开关', () => {
    const scan = {
      mode: 'blacklist' as const,
      exclude: [{ path: 'vendor/', reason: '外部 vendored 代码' }],
      minLevel: 'L2' as const,
      entropyThreshold: 4.0,
      history: true,
      rules: {
        custom: [
          {
            id: 'custom-1',
            name: '项目代号',
            type: 'keyword' as const,
            pattern: 'ACME-CONFIDENTIAL',
            level: 'L2' as const,
          },
        ],
      },
    };
    const next = configWithScanEnabled(BASE, scan);
    expect(next.features?.scan).toBe(true);
    expect(next.features?.guard).toBe(true);
    expect(next.features?.net).toBe(false);
    expect(next.features?.app).toBe(false);
    expect(next.scan).toEqual(scan);
    expect(BASE.features?.scan).toBe(false);
    expect(BASE.scan).toBeUndefined();
  });
});
