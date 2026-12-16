import { describe, expect, it } from 'vitest';
import {
  ADAPTER_CONTRACT_VERSION,
  ADAPTER_IDS,
  ADAPTER_METADATA,
  CAPABILITY_KEYS,
  CAPABILITY_LEVELS,
  CONFIG_SCHEMA_VERSION,
  EVIDENCE_DECLARATION_FORMAT_VERSIONS,
  P2_VERSION_POLICY,
  PROTOCOL_VERSION,
  RESERVED_ADAPTER_IDS,
  SELECTABLE_ADAPTER_IDS,
  CapabilityReportError,
  capabilitySatisfies,
  createCapabilityReport,
  createUnknownCapabilityReport,
  effectiveCapabilityLevel,
  isAdapterId,
  isCapabilitySupported,
  isEvidenceDeclarationV1,
  isEvidenceDeclarationV2,
  isSelectableAdapterId,
  validateAdapterCapabilityReport,
  type AdapterId,
  type AdapterSelectionConfig,
  type EvidenceDeclaration,
  type EvidenceDeclarationV1,
  type EvidenceDeclarationV2,
  type PlatformInfo,
} from '../src/index.js';

describe('C-P2-01 AdapterId 扩展', () => {
  it('包含 workbuddy 并保留全部旧成员', () => {
    expect(ADAPTER_IDS).toEqual(['dsh', 'codex', 'workbuddy', 'claude-code']);
    for (const id of ['dsh', 'codex', 'workbuddy', 'claude-code'] as const) {
      expect(isAdapterId(id)).toBe(true);
      expect(ADAPTER_METADATA[id]).toBeDefined();
    }
    expect(isAdapterId('workbuddy')).toBe(true);
    expect(isAdapterId('unknown-adapter')).toBe(false);
  });

  it('claude-code 保留但不可选择', () => {
    expect(SELECTABLE_ADAPTER_IDS).toEqual(['dsh', 'codex', 'workbuddy']);
    expect(RESERVED_ADAPTER_IDS).toEqual(['claude-code']);
    expect(isSelectableAdapterId('dsh')).toBe(true);
    expect(isSelectableAdapterId('codex')).toBe(true);
    expect(isSelectableAdapterId('workbuddy')).toBe(true);
    expect(isSelectableAdapterId('claude-code')).toBe(false);
    expect(ADAPTER_METADATA['claude-code'].selectable).toBe(false);
    const selectable = ADAPTER_IDS.filter((id) => isSelectableAdapterId(id));
    expect(selectable).toEqual([...SELECTABLE_ADAPTER_IDS]);
  });

  it('穷尽映射覆盖所有 AdapterId 成员', () => {
    const mapping: Record<AdapterId, string> = {
      dsh: 'DSH',
      codex: 'Codex',
      workbuddy: 'WorkBuddy',
      'claude-code': 'reserved',
    };
    expect(Object.keys(mapping).sort()).toEqual([...ADAPTER_IDS].sort());
    const selection: AdapterSelectionConfig = { adapterId: 'workbuddy', surface: 'code-cli' };
    expect(selection.adapterId).toBe('workbuddy');
  });

  it('PlatformInfo 保留旧 capabilities 并允许追加 capabilityReport', () => {
    const legacy: PlatformInfo = {
      adapter: 'dsh',
      installed: true,
      version: 'fixture',
      capabilities: ['tool.preExecute', 'approval'],
    };
    expect(legacy.capabilities).toEqual(['tool.preExecute', 'approval']);
    const report = createUnknownCapabilityReport({
      adapterId: 'dsh',
      surface: 'fixture-surface',
      host: { platform: 'win32', arch: 'x64' },
      probedAt: '2026-12-16T00:00:00.000Z',
    });
    const withReport: PlatformInfo = { ...legacy, capabilityReport: report };
    expect(withReport.capabilities).toEqual(legacy.capabilities);
    expect(withReport.capabilityReport?.claims['tool.beforeVeto']?.level).toBe('unknown');
  });
});

describe('C-P2-02 结构化能力报告', () => {
  it('未探测能力显式为 unknown，unknown 不是支持', () => {
    const report = createUnknownCapabilityReport({
      adapterId: 'workbuddy',
      surface: 'code-cli',
      productVersion: 'fixture-0.0.0',
      host: { platform: 'linux', distro: 'Ubuntu 24.04', arch: 'x64' },
      probedAt: '2026-12-16T00:00:00.000Z',
      trustedHooks: 'unknown',
    });
    expect(validateAdapterCapabilityReport(report)).toEqual([]);
    expect(report.host).toEqual({ platform: 'linux', distro: 'Ubuntu 24.04', arch: 'x64' });
    expect(report.surface).toBe('code-cli');
    expect(report.productVersion).toBe('fixture-0.0.0');
    for (const key of CAPABILITY_KEYS) {
      expect(effectiveCapabilityLevel(report, key)).toBe('unknown');
      expect(report.claims[key]?.level).toBe('unknown');
      expect(isCapabilitySupported(report.claims[key]!.level)).toBe(false);
    }
    expect(effectiveCapabilityLevel(undefined, 'tool.beforeVeto')).toBe('unknown');
    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.claims)).toBe(true);
    expect(JSON.parse(JSON.stringify(report)).claims['tool.beforeVeto'].level).toBe('unknown');
  });

  it('非 unknown 声明必须有探测证据，否则校验失败/构造抛错', () => {
    const host = { platform: 'linux' as const, arch: 'x64' };
    const invalid = {
      adapterId: 'codex' as const,
      surface: 'cli',
      host,
      probedAt: '2026-12-16T00:00:00.000Z',
      claims: { 'tool.beforeVeto': { level: 'enforce' as const } },
    };
    const issues = validateAdapterCapabilityReport(invalid);
    expect(issues.map((issue) => issue.code)).toContain('CAPABILITY_EVIDENCE_REQUIRED');
    expect(() =>
      createCapabilityReport({
        ...invalid,
        claims: { 'tool.beforeVeto': { level: 'enforce' } },
      }),
    ).toThrowError(CapabilityReportError);
    const valid = createCapabilityReport({
      ...invalid,
      claims: {
        'tool.beforeVeto': {
          level: 'enforce',
          probeId: 'probe-fixture-1',
          evidence: ['tests/contract/fixtures/mock'],
        },
        'hook.failClosed': { level: 'none', probeId: 'probe-fixture-2' },
        'tool.askNative': { level: 'unknown', reason: '未探测' },
      },
    });
    expect(validateAdapterCapabilityReport(valid)).toEqual([]);
    expect(valid.claims['tool.beforeVeto']?.evidence).toEqual(['tests/contract/fixtures/mock']);
    expect(valid.claims['hook.failClosed']?.level).toBe('none');
    // 未在输入中声明的键仍被补为 unknown
    expect(valid.claims['mcp.tools']?.level).toBe('unknown');
  });

  it('拒绝未知能力键、非法等级与非法宿主/时间/trust', () => {
    const base = {
      adapterId: 'codex',
      surface: 'cli',
      host: { platform: 'linux', arch: 'x64' },
      probedAt: '2026-12-16T00:00:00.000Z',
      claims: {},
    };
    expect(
      validateAdapterCapabilityReport({
        ...base,
        claims: { 'tool.unknownKey': { level: 'unknown' } },
      }).map((issue) => issue.code),
    ).toContain('CAPABILITY_REPORT_KEY_INVALID');
    expect(
      validateAdapterCapabilityReport({
        ...base,
        claims: { 'tool.beforeVeto': { level: 'super' } },
      }).map((issue) => issue.code),
    ).toContain('CAPABILITY_REPORT_LEVEL_INVALID');
    expect(
      validateAdapterCapabilityReport({
        ...base,
        host: { platform: 'darwin', arch: 'arm64' },
      }).map((issue) => issue.code),
    ).toContain('CAPABILITY_REPORT_HOST_INVALID');
    expect(
      validateAdapterCapabilityReport({ ...base, probedAt: 'not-a-date' }).map(
        (issue) => issue.code,
      ),
    ).toContain('CAPABILITY_REPORT_TIME_INVALID');
    expect(
      validateAdapterCapabilityReport({ ...base, trustedHooks: 'maybe' }).map(
        (issue) => issue.code,
      ),
    ).toContain('CAPABILITY_REPORT_TRUST_INVALID');
    expect(CAPABILITY_LEVELS).toEqual(['enforce', 'observe', 'infer', 'none', 'unknown']);
  });

  it('等级判定：unknown 不满足任何要求，enforce 覆盖低等级', () => {
    expect(capabilitySatisfies('unknown', 'none')).toBe(false);
    expect(capabilitySatisfies('unknown', 'infer')).toBe(false);
    expect(capabilitySatisfies('enforce', 'observe')).toBe(true);
    expect(capabilitySatisfies('observe', 'enforce')).toBe(false);
    expect(capabilitySatisfies('infer', 'infer')).toBe(true);
    expect(capabilitySatisfies('none', 'infer')).toBe(false);
  });
});

describe('C-P2-04 ActionOrigin 可选适配器字段', () => {
  it('旧字段仍可单独使用，新字段可选', () => {
    const legacy = { sessionId: 'session-1', agentId: 'agent-1', turn: 1, cwd: 'D:/work' };
    const extended = {
      ...legacy,
      adapterId: 'workbuddy' as const,
      surface: 'code-cli',
      toolCallId: 'call-1',
      productVersion: 'fixture-0.0.0',
    };
    expect(legacy).not.toHaveProperty('adapterId');
    expect(extended.adapterId).toBe('workbuddy');
    expect(extended.surface).toBe('code-cli');
    expect(extended.toolCallId).toBe('call-1');
  });
});

describe('C-P2-05 EvidenceDeclaration v1/v2 类型与版本策略', () => {
  it('v1 字段保持原样，v1 判别成立', () => {
    const v1: EvidenceDeclarationV1 = {
      formatVersion: 1,
      protectionMode: 'soft',
      platform: 'win32',
      adapterVersion: '0.1.0',
      rulesVersion: 1,
      execAllowlist: [{ exePath: 'C:/Windows/System32/pwsh.exe', isShell: true }],
      knownGaps: ['fixture-gap'],
    };
    const declaration: EvidenceDeclaration = v1;
    expect(isEvidenceDeclarationV1(declaration)).toBe(true);
    expect(isEvidenceDeclarationV2(declaration)).toBe(false);
    expect(Object.keys(v1).sort()).toEqual(
      [
        'adapterVersion',
        'execAllowlist',
        'formatVersion',
        'knownGaps',
        'platform',
        'protectionMode',
        'rulesVersion',
      ].sort(),
    );
  });

  it('v2 增加 host/adapter/capabilities/kek/hookTrust 与 v2 knownGaps', () => {
    const v2: EvidenceDeclarationV2 = {
      formatVersion: 2,
      protectionMode: 'soft',
      host: { platform: 'linux', distro: 'Ubuntu 24.04', release: '24.04', arch: 'x64' },
      adapter: {
        id: 'codex',
        surface: 'fixture-surface',
        productVersion: 'fixture-0.0.0',
        contractVersion: ADAPTER_CONTRACT_VERSION,
      },
      rulesVersion: 2,
      execAllowlist: [],
      capabilities: {
        claims: {
          'tool.beforeVeto': {
            level: 'enforce',
            probeId: 'probe-fixture',
            evidence: ['fixture'],
          },
          'hook.failClosed': { level: 'none', probeId: 'probe-fixture' },
        },
        degraded: ['hook.failClosed', 'turn.interrupt', 'secret.read'],
      },
      kek: { provider: 'secret-service', osBound: true },
      hookTrust: { status: 'needs-review', surface: 'fixture-surface' },
      knownGaps: ['shell-arbitrary-command', 'adapter-hook-fail-open'],
    };
    const declaration: EvidenceDeclaration = v2;
    expect(isEvidenceDeclarationV2(declaration)).toBe(true);
    expect(isEvidenceDeclarationV1(declaration)).toBe(false);
    expect(v2.host.platform).toBe('linux');
    expect(v2.adapter.contractVersion).toBe(2);
    expect(v2.kek.osBound).toBe(true);
    expect(v2.hookTrust?.status).toBe('needs-review');
  });

  it('版本常量与 P2 版本策略结论', () => {
    expect(PROTOCOL_VERSION).toBe(1);
    expect(CONFIG_SCHEMA_VERSION).toBe(1);
    expect(ADAPTER_CONTRACT_VERSION).toBe(2);
    expect(EVIDENCE_DECLARATION_FORMAT_VERSIONS).toEqual([1, 2]);
    expect(P2_VERSION_POLICY).toEqual({
      protocolVersion: 1,
      configSchemaVersion: 1,
      adapterContractVersion: 2,
      evidenceDeclarationFormats: [1, 2],
    });
    expect(Object.isFrozen(P2_VERSION_POLICY)).toBe(true);
  });
});
