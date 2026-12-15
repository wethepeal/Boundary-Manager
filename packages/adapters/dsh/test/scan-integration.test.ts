import { describe, expect, it } from 'vitest';
import { validateScanPolicy } from '@boundary-manager/scan';
import {
  compileBoundaryPolicy,
  parseBoundaryConfigText,
  resolveBoundaryConfig,
  stringifyBoundaryConfig,
  validateBoundaryConfig,
  type BoundaryConfig,
} from '../src/index.js';

function config(overrides: Partial<BoundaryConfig> = {}): BoundaryConfig {
  return {
    version: 1,
    profile: 'm6-scan',
    target: 'dsh',
    guard: {
      defaults: { unmatched: 'allow', degradedMode: 'allow' },
      rules: [],
      execAllowlist: [],
    },
    scan: {
      mode: 'blacklist',
      exclude: [{ path: 'dist/', reason: '构建产物不审阅' }],
      entropyThreshold: 4.0,
      minLevel: 'L1',
      rules: {
        custom: [
          {
            id: 'custom-acme',
            name: '项目代号',
            type: 'keyword',
            pattern: 'ACME-PROJECT',
            level: 'L2',
          },
        ],
      },
    },
    features: { guard: true, net: false, app: false, vault: false, twoFactor: false, scan: true },
    ...overrides,
  };
}

describe('M6 脱敏扫描接入 adapter-dsh 配置模型', () => {
  it('接受 scan 段与 features.scan=true；非法 scan 复用 validateScanPolicy', () => {
    const valid = config();
    expect(validateBoundaryConfig(valid)).toEqual([]);
    const resolved = resolveBoundaryConfig(valid);
    expect(resolved.features.scan).toBe(true);
    expect(resolved.scan).toEqual(valid.scan);

    const invalidScan = { mode: 'blacklist', exclude: [{ path: 'dist/' }] };
    const issues = validateBoundaryConfig({ ...valid, scan: invalidScan });
    expect(issues).toContainEqual(
      expect.objectContaining({
        code: 'BM_SCAN_EXCLUSION_REASON_REQUIRED',
        path: 'scan.exclude[0].reason',
      }),
    );
    for (const issue of validateScanPolicy(invalidScan)) {
      expect(issues).toContainEqual(issue);
    }

    const whitelistIssues = validateBoundaryConfig({
      ...valid,
      scan: { mode: 'whitelist' },
    });
    expect(whitelistIssues.map((issue) => issue.code)).toContain('BM_SCAN_WHITELIST_EMPTY');
  });

  it('YAML 配置往返保留 scan 段', () => {
    const text = stringifyBoundaryConfig(config());
    expect(text).toContain('scan:');
    expect(text).toContain('ACME-PROJECT');
    const parsed = parseBoundaryConfigText(text, 'boundary.config.yaml');
    expect(parsed.scan).toEqual(config().scan);
    expect(validateBoundaryConfig(parsed)).toEqual([]);
  });

  it('scan 设置不进入热路径策略快照：不生成规则、不影响既有 guard/net/app/vault 规则语义', () => {
    const compiled = compileBoundaryPolicy(config());
    expect(compiled.resolved.features.scan).toBe(true);
    expect(compiled.resolved.scan?.minLevel).toBe('L1');
    // 扫描是离线/工具类功能，不是每次工具调用的判定动作：快照规则仍只有 guard（空）。
    expect(compiled.body.rules).toEqual([]);
    expect(compiled.policyInput.rules).toEqual([]);

    // 既有 net 规则语义不受 scan 段影响。
    const withNet = compileBoundaryPolicy(
      config({
        net: {
          mode: 'blacklist',
          rules: [{ id: 'net-evil', pattern: 'evil.example', mode: 'black', kind: 'host' }],
        },
        features: {
          guard: true,
          net: true,
          app: false,
          vault: false,
          twoFactor: false,
          scan: true,
        },
      }),
    );
    expect(withNet.body.rules.filter((rule) => rule.kind === 'net').map((rule) => rule.id)).toEqual(
      ['net-policy-settings', 'net-evil'],
    );
  });

  it('默认配置与合并：features.scan 默认 false，scan 段可选', () => {
    const minimal = config({ scan: undefined });
    delete (minimal as { scan?: unknown }).scan;
    expect(validateBoundaryConfig(minimal)).toEqual([]);
    const resolved = resolveBoundaryConfig(minimal);
    expect(resolved.features.scan).toBe(true);
    expect(resolved.scan).toBeUndefined();
  });
});
