import { describe, expect, it } from 'vitest';
import {
  ADAPTER_CONTRACT_VERSION,
  createCapabilityReport,
  type AdapterId,
  type NormalizedAction,
} from '@boundary-manager/core';
import {
  validateAdapterGenerateResult,
  validateAdapterInstallPlan,
  validateAdapterProbeResult,
  validateAdapterUninstallResult,
  validateAdapterV2,
  validateAdapterVerifyResult,
  type Adapter,
  type AdapterGenerateResult,
  type AdapterV2,
} from '../src/index.js';

function fakeProbeResult(adapterId: AdapterId = 'workbuddy'): unknown {
  const report = createCapabilityReport({
    adapterId,
    surface: 'code-cli',
    productVersion: 'fixture-0.0.0',
    host: { platform: 'linux', distro: 'Ubuntu 24.04', arch: 'x64' },
    probedAt: '2026-12-16T00:00:00.000Z',
    trustedHooks: 'unknown',
    claims: { 'mcp.tools': { level: 'infer', probeId: 'fixture-probe' } },
  });
  return {
    adapterId,
    contractVersion: ADAPTER_CONTRACT_VERSION,
    probedAt: '2026-12-16T00:00:00.000Z',
    configRoot: '/fake/config',
    surfaces: [
      {
        surface: 'code-cli',
        installed: true,
        installPath: '/fake/bin/codebuddy',
        configRoot: '/fake/config',
        report,
      },
    ],
  };
}

function validPlan(): Record<string, unknown> {
  return {
    adapterId: 'codex',
    surface: 'cli',
    productVersion: 'fixture-0.0.0',
    contractVersion: ADAPTER_CONTRACT_VERSION,
    profileRoot: '/fake/codex-home',
    operations: [
      { kind: 'ensureDirectory', path: '/fake/codex-home/plugins/bm', mode: 0o700 },
      {
        kind: 'writeFile',
        path: '/fake/codex-home/plugins/bm/plugin.json',
        content: '{"name":"boundary-manager"}',
        mode: 0o600,
      },
      { kind: 'runCommand', argv: ['node', '/fake/install.mjs', 'codex'], cwd: '/fake' },
    ],
    backupPaths: [{ path: '/fake/codex-home/config.toml', reason: '备份现有配置' }],
    rollbackSteps: ['restore backup', 'remove plugin directory'],
  };
}

describe('AdapterV2 SPI 契约校验', () => {
  it('校验 V2 对象形状与可选择 id/contractVersion', () => {
    const valid: AdapterV2 = {
      id: 'workbuddy',
      contractVersion: 2,
      probe: async () => fakeProbeResult('workbuddy') as never,
      normalize: () => [],
      generate: async () => ({}) as AdapterGenerateResult,
      installPlan: async () => validPlan() as never,
      verify: async () => ({
        ok: false,
        loaded: false,
        hookTrust: 'unknown',
        checks: [],
      }),
      uninstall: async () => ({ ok: true, remaining: [] }),
    };
    expect(validateAdapterV2(valid)).toEqual([]);
    expect(validateAdapterV2({ ...valid, id: 'claude-code' }).map((issue) => issue.code)).toContain(
      'ADAPTER_V2_ADAPTER_INVALID',
    );
    expect(
      validateAdapterV2({ ...valid, contractVersion: 1 }).map((issue) => issue.code),
    ).toContain('ADAPTER_V2_CONTRACT_VERSION');
    const { uninstall: _uninstall, ...missing } = valid;
    expect(validateAdapterV2(missing).map((issue) => issue.code)).toContain(
      'ADAPTER_V2_METHOD_MISSING',
    );
    // v1 Adapter 导出仍存在（编译期类型仍可用）
    void (null as unknown as Adapter | null);
  });

  it('安装计划必须可审阅、含回滚点、argv 为数组', () => {
    expect(validateAdapterInstallPlan(validPlan())).toEqual([]);
    const invalidId = { ...validPlan(), adapterId: 'claude-code' };
    expect(validateAdapterInstallPlan(invalidId).map((issue) => issue.code)).toContain(
      'ADAPTER_PLAN_ADAPTER_INVALID',
    );
    const oldContract = { ...validPlan(), contractVersion: 1 };
    expect(validateAdapterInstallPlan(oldContract).map((issue) => issue.code)).toContain(
      'ADAPTER_PLAN_CONTRACT_VERSION',
    );
    const noRollback = { ...validPlan(), rollbackSteps: [] };
    expect(validateAdapterInstallPlan(noRollback).map((issue) => issue.code)).toContain(
      'ADAPTER_PLAN_ROLLBACK_MISSING',
    );
    const badArgv = {
      ...validPlan(),
      operations: [{ kind: 'runCommand', argv: [] }],
    };
    expect(validateAdapterInstallPlan(badArgv).map((issue) => issue.code)).toContain(
      'ADAPTER_PLAN_INVALID',
    );
    const noBackupPaths = { ...validPlan() };
    delete (noBackupPaths as Record<string, unknown>).backupPaths;
    expect(validateAdapterInstallPlan(noBackupPaths).map((issue) => issue.code)).toContain(
      'ADAPTER_PLAN_INVALID',
    );
  });

  it('探测结果要求至少一个 surface 且报告与 surface 一致', () => {
    const probe = fakeProbeResult();
    expect(validateAdapterProbeResult(probe)).toEqual([]);
    const result = probe as {
      surfaces: { report: { surface: string } }[];
      adapterId: AdapterId;
      contractVersion: number;
    };
    const mismatched = {
      ...result,
      surfaces: [
        {
          ...result.surfaces[0],
          report: { ...result.surfaces[0]!.report, surface: 'desktop' },
        },
      ],
    };
    expect(validateAdapterProbeResult(mismatched).map((issue) => issue.code)).toContain(
      'ADAPTER_PROBE_REPORT_MISMATCH',
    );
    expect(
      validateAdapterProbeResult({ ...result, surfaces: [] }).map((issue) => issue.code),
    ).toContain('ADAPTER_PROBE_SURFACES_INVALID');
    expect(
      validateAdapterProbeResult({ ...result, contractVersion: 1 }).map((issue) => issue.code),
    ).toContain('ADAPTER_PROBE_CONTRACT_VERSION');
  });

  it('生成结果要求文件清单与 manifest', () => {
    const result = {
      adapterId: 'codex',
      surface: 'cli',
      contractVersion: ADAPTER_CONTRACT_VERSION,
      name: 'boundary-manager-codex',
      version: 'fixture-0.0.0',
      outDir: '/fake/out',
      artifactDir: '/fake/out/boundary-manager-codex-fixture-0.0.0',
      files: [{ path: 'plugin.json', sha256: 'sha256:fixture', size: 2 }],
      manifest: { formatVersion: 1, files: [] },
    };
    expect(validateAdapterGenerateResult(result)).toEqual([]);
    expect(
      validateAdapterGenerateResult({ ...result, files: [{ path: '', sha256: '', size: -1 }] }).map(
        (issue) => issue.code,
      ),
    ).toContain('ADAPTER_GENERATE_INVALID');
    const noManifest = { ...result };
    delete (noManifest as Record<string, unknown>).manifest;
    expect(validateAdapterGenerateResult(noManifest).map((issue) => issue.code)).toContain(
      'ADAPTER_GENERATE_INVALID',
    );
  });

  it('验证结果：未加载/未受信任 hook 不得报 ok', () => {
    expect(
      validateAdapterVerifyResult({
        ok: true,
        loaded: true,
        hookTrust: 'trusted',
        checks: [{ id: 'host-loaded', ok: true }],
      }),
    ).toEqual([]);
    expect(
      validateAdapterVerifyResult({
        ok: true,
        loaded: false,
        hookTrust: 'trusted',
        checks: [],
      }).map((issue) => issue.code),
    ).toContain('ADAPTER_VERIFY_LOADED_REQUIRED');
    expect(
      validateAdapterVerifyResult({
        ok: true,
        loaded: true,
        hookTrust: 'needs-review',
        checks: [],
      }).map((issue) => issue.code),
    ).toContain('ADAPTER_VERIFY_TRUST_REQUIRED');
    expect(
      validateAdapterVerifyResult({ ok: false, loaded: false, hookTrust: 'unknown', checks: [] }),
    ).toEqual([]);
  });

  it('卸载结果：ok=true 不得留下未披露项', () => {
    expect(
      validateAdapterUninstallResult({ ok: true, removedPaths: ['/fake/a'], remaining: [] }),
    ).toEqual([]);
    expect(
      validateAdapterUninstallResult({ ok: true, remaining: ['/fake/a'] }).map(
        (issue) => issue.code,
      ),
    ).toContain('ADAPTER_UNINSTALL_REMAINING');
    expect(
      validateAdapterUninstallResult({ ok: false, issues: ['blocked'] }).map((issue) => issue.code),
    ).toEqual([]);
  });

  it('NormalizedAction 的 ActionOrigin 支持适配器字段（类型层）', () => {
    const action: NormalizedAction = {
      kind: 'unknown',
      targets: [],
      confidence: 'inferred',
      raw: { tool: 'unknown-tool', argsDigest: 'sha256:fixture' },
      origin: {
        sessionId: 'session-fixture',
        adapterId: 'workbuddy',
        surface: 'code-cli',
        toolCallId: 'call-fixture',
      },
    };
    expect(action.origin.adapterId).toBe('workbuddy');
  });
});
