import { describe, expect, it } from 'vitest';
import { configWithAppEnabled } from '../src/shared/api';
import type { BoundaryConfig } from '../src/shared/types';

const BASE: BoundaryConfig = {
  version: 1,
  profile: 'm4-app',
  target: 'dsh',
  guard: {
    defaults: { unmatched: 'allow', degradedMode: 'allow' },
    rules: [],
    execAllowlist: [],
  },
  features: { guard: true, net: false, app: false, vault: false, twoFactor: false, scan: false },
};

describe('Studio 软件禁用配置保存', () => {
  it('保存含 app 的配置时自动把 features.app 置为 true 且不改变其他开关', () => {
    const app = {
      monitor: true,
      pollIntervalMs: 2000,
      sessionWindowMs: 15000,
      rules: [
        { id: 'app-notepad', matchBy: 'exe' as const, value: 'notepad.exe' },
        {
          id: 'app-chrome',
          matchBy: 'name' as const,
          value: 'Google Chrome',
          blockLaunch: false,
          humanLaunch: 'block' as const,
        },
      ],
    };
    const next = configWithAppEnabled(BASE, app);
    expect(next.features?.app).toBe(true);
    expect(next.features?.guard).toBe(true);
    expect(next.features?.net).toBe(false);
    expect(next.app).toEqual(app);
    expect(BASE.features?.app).toBe(false);
    expect(BASE.app).toBeUndefined();
  });
});
