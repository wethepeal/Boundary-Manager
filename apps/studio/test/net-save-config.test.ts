import { describe, expect, it } from 'vitest';
import { configWithNetEnabled } from '../src/shared/api';
import type { BoundaryConfig } from '../src/shared/types';

const BASE: BoundaryConfig = {
  version: 1,
  profile: 'p2-net',
  target: 'dsh',
  guard: {
    defaults: { unmatched: 'allow', degradedMode: 'allow' },
    rules: [],
    execAllowlist: [],
  },
  features: { guard: true, net: false, app: false, vault: false, twoFactor: false, scan: false },
};

describe('Studio 网络配置保存', () => {
  it('保存含 net 的配置时自动把 features.net 置为 true', () => {
    const net = {
      mode: 'blacklist' as const,
      rules: [
        {
          id: 'net-evil',
          pattern: 'evil.example',
          mode: 'black' as const,
          kind: 'host' as const,
        },
      ],
    };
    const next = configWithNetEnabled(BASE, net);
    expect(next.features?.net).toBe(true);
    expect(next.features?.guard).toBe(true);
    expect(next.net).toEqual(net);
    expect(BASE.features?.net).toBe(false);
  });
});
