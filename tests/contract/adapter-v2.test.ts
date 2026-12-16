import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ADAPTER_CONTRACT_VERSION,
  createCapabilityReport,
  type CapabilityKey,
  type HookTrustStatus,
  type InstallPlan,
  type NormalizedAction,
  type PolicySnapshot,
} from '../../packages/core/src/index.js';
import {
  validateAdapterGenerateResult,
  validateAdapterInstallPlan,
  validateAdapterProbeResult,
  validateAdapterUninstallResult,
  validateAdapterV2,
  validateAdapterVerifyResult,
  type Adapter,
  type AdapterGenerateInput,
  type AdapterGenerateResult,
  type AdapterInstallEnvironment,
  type AdapterInstallTarget,
  type AdapterNormalizeContext,
  type AdapterProbeOptions,
  type AdapterProbeResult,
  type AdapterUninstallResult,
  type AdapterVerifyResult,
  type AdapterV2,
} from '../../packages/adapters/sdk/src/index.js';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'bm-contract-'));
  roots.push(root);
  return root;
}

function sha256(text: string): string {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

const SNAPSHOT: PolicySnapshot = {
  version: 1,
  issuedAt: '2026-12-16T00:00:00.000Z',
  expiresAt: '2099-01-01T00:00:00.000Z',
  signature: `hmac-sha256:${'a'.repeat(64)}`,
  body: { fixture: true },
};

/** 仅用于契约测试的假适配器；不代表任何真实产品/版本已支持。 */
class FixtureAdapterV2 implements AdapterV2 {
  readonly id = 'workbuddy' as const;
  readonly contractVersion = ADAPTER_CONTRACT_VERSION;
  writes: string[] = [];
  probeCalls = 0;
  installPlanCalls = 0;
  loaded = false;
  hookTrust: HookTrustStatus = 'needs-review';
  presentFiles = false;

  private report(surface: string, key: CapabilityKey, level: 'enforce' | 'unknown') {
    return createCapabilityReport({
      adapterId: this.id,
      surface,
      productVersion: 'fixture-0.0.0',
      host: { platform: 'linux', distro: 'Ubuntu 24.04', arch: 'x64' },
      probedAt: '2026-12-16T00:00:00.000Z',
      trustedHooks: 'needs-review',
      claims:
        level === 'enforce'
          ? { [key]: { level, probeId: `fixture-probe-${surface}`, evidence: ['fixture'] } }
          : {},
    });
  }

  async probe(options?: AdapterProbeOptions): Promise<AdapterProbeResult> {
    this.probeCalls += 1;
    // 只读：仅记录探测参数，不写任何文件/配置。
    void options;
    return {
      adapterId: this.id,
      contractVersion: ADAPTER_CONTRACT_VERSION,
      probedAt: '2026-12-16T00:00:00.000Z',
      configRoot: options?.configRoot ?? '/fake/home/.workbuddy',
      surfaces: [
        {
          surface: 'desktop',
          installed: false,
          report: this.report('desktop', 'tool.beforeVeto', 'unknown'),
        },
        {
          surface: 'code-cli',
          installed: true,
          installPath: '/fake/bin/codebuddy',
          configRoot: options?.configRoot ?? '/fake/home/.codebuddy',
          report: this.report('code-cli', 'tool.beforeVeto', 'enforce'),
        },
      ],
    };
  }

  normalize(
    tool: string,
    args: unknown,
    context: AdapterNormalizeContext = {},
  ): readonly NormalizedAction[] {
    const origin = {
      sessionId: context.sessionId ?? 'fixture-session',
      ...(context.agentId === undefined ? {} : { agentId: context.agentId }),
      ...(context.turn === undefined ? {} : { turn: context.turn }),
      ...(context.cwd === undefined ? {} : { cwd: context.cwd }),
      adapterId: this.id,
      surface: context.surface ?? 'code-cli',
      ...(context.toolCallId === undefined ? {} : { toolCallId: context.toolCallId }),
      ...(context.productVersion === undefined ? {} : { productVersion: context.productVersion }),
    };
    const raw = {
      tool,
      argsDigest: context.argsDigest?.(args) ?? `sha256:${'0'.repeat(64)}`,
    };
    const record =
      typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : undefined;
    if (tool === 'Read' && typeof record?.file_path === 'string') {
      return [
        {
          kind: 'fs.read',
          targets: [{ type: 'path', value: record.file_path }],
          confidence: 'exact',
          raw,
          origin,
        },
      ];
    }
    return [
      {
        kind: 'unknown',
        targets: [],
        confidence: 'inferred',
        raw,
        origin,
      },
    ];
  }

  async generate(input: AdapterGenerateInput): Promise<AdapterGenerateResult> {
    const name = 'boundary-manager-workbuddy';
    const version = input.version ?? 'fixture-0.0.0';
    const artifactDir = join(input.outDir, `${name}-${version}`);
    const manifest = {
      formatVersion: 1,
      adapterId: this.id,
      surface: 'code-cli',
      contractVersion: ADAPTER_CONTRACT_VERSION,
      snapshotVersion: input.snapshot.version,
      snapshotSignature: input.snapshot.signature,
      files: [{ path: 'plugin.json' }],
    };
    const pluginContent = `${JSON.stringify({ name: 'boundary-manager', manifest: manifest.files })}\n`;
    const manifestContent = `${JSON.stringify(manifest)}\n`;
    mkdirSync(join(artifactDir, 'hooks'), { recursive: true });
    writeFileSync(join(artifactDir, 'plugin.json'), pluginContent, 'utf8');
    writeFileSync(join(artifactDir, 'hooks', 'hooks.json'), '{"hooks":[]}\n', 'utf8');
    writeFileSync(join(artifactDir, 'MANIFEST.json'), manifestContent, 'utf8');
    const files = ['plugin.json', 'hooks/hooks.json', 'MANIFEST.json'].map((path) => {
      const content = readFileSync(join(artifactDir, path), 'utf8');
      return { path, sha256: sha256(content), size: Buffer.byteLength(content, 'utf8') };
    });
    return {
      adapterId: this.id,
      surface: 'code-cli',
      contractVersion: ADAPTER_CONTRACT_VERSION,
      name,
      version,
      outDir: input.outDir,
      artifactDir,
      files,
      manifest,
      manifestSha256: sha256(manifestContent),
    };
  }

  async installPlan(
    target: AdapterInstallTarget,
    env?: AdapterInstallEnvironment,
  ): Promise<InstallPlan> {
    this.installPlanCalls += 1;
    void env;
    return {
      adapterId: this.id,
      surface: 'code-cli',
      productVersion: 'fixture-0.0.0',
      contractVersion: ADAPTER_CONTRACT_VERSION,
      profileRoot: target.profileRoot,
      operations: [
        { kind: 'ensureDirectory', path: join(target.profileRoot, 'plugins', 'bm'), mode: 0o700 },
        {
          kind: 'writeFile',
          path: join(target.profileRoot, 'plugins', 'bm', 'plugin.json'),
          content: '{"name":"boundary-manager"}\n',
          mode: 0o600,
        },
      ],
      backupPaths: [{ path: join(target.profileRoot, 'settings.json'), reason: '备份现有配置' }],
      rollbackSteps: ['restore settings.json backup', 'remove plugins/bm'],
    };
  }

  async verify(): Promise<AdapterVerifyResult> {
    const checks = [
      { id: 'files-present', ok: this.presentFiles },
      { id: 'host-loaded', ok: this.loaded },
      { id: 'hook-trust', ok: this.hookTrust === 'trusted', detail: this.hookTrust },
    ];
    const ok = this.presentFiles && this.loaded && this.hookTrust === 'trusted';
    return {
      ok,
      loaded: this.loaded,
      hookTrust: this.hookTrust,
      productVersion: 'fixture-0.0.0',
      checks,
      ...(ok ? {} : { issues: ['fixture: 宿主未加载或 hook 未受信任'] }),
    };
  }

  async uninstall(): Promise<AdapterUninstallResult> {
    this.loaded = false;
    this.presentFiles = false;
    return {
      ok: true,
      removedPaths: ['/fake/profile/plugins/bm'],
      restoredPaths: ['/fake/profile/settings.json'],
      remaining: [],
    };
  }
}

class FixtureV1Adapter implements Adapter {
  readonly id = 'dsh' as const;
  async detect() {
    return {
      adapter: 'dsh' as const,
      installed: true,
      version: 'fixture-0.0.0',
      capabilities: ['tool.preExecute' as const, 'approval' as const],
    };
  }
  normalize(): readonly NormalizedAction[] {
    return [];
  }
}

describe('C-P2-03 AdapterV2 SPI 契约', () => {
  it('v1 Adapter 仍可用，v2 独立 additive 接口通过形状校验', async () => {
    const v1 = new FixtureV1Adapter();
    const info = await v1.detect();
    expect(info).toMatchObject({
      adapter: 'dsh',
      installed: true,
      capabilities: ['tool.preExecute', 'approval'],
    });
    expect(v1.normalize()).toEqual([]);
    expect('probe' in v1).toBe(false);
    const adapter = new FixtureAdapterV2();
    expect(validateAdapterV2(adapter)).toEqual([]);
    expect('detect' in adapter).toBe(false);
  });

  it('probe 只读，并区分多个 surface 的能力报告', async () => {
    const adapter = new FixtureAdapterV2();
    const before = adapter.writes.length;
    const result = await adapter.probe({ configRoot: '/fake/isolated' });
    expect(validateAdapterProbeResult(result)).toEqual([]);
    expect(adapter.probeCalls).toBe(1);
    expect(adapter.writes.length).toBe(before);
    expect(result.surfaces.map((surface) => surface.surface)).toEqual(['desktop', 'code-cli']);
    expect(result.surfaces[0]?.report.claims['tool.beforeVeto']?.level).toBe('unknown');
    expect(result.surfaces[1]?.report.claims['tool.beforeVeto']?.level).toBe('enforce');
    expect(result.surfaces[1]?.report.host).toEqual({
      platform: 'linux',
      distro: 'Ubuntu 24.04',
      arch: 'x64',
    });
    // 未探测能力仍显式 unknown，不会被序列化成 enforce
    expect(result.surfaces[1]?.report.claims['hook.failClosed']?.level).toBe('unknown');
  });

  it('normalize：已知工具归一化，未知工具落 unknown；新适配器写 adapterId 字段', () => {
    const adapter = new FixtureAdapterV2();
    const ingest = adapter.normalize(
      'Read',
      { file_path: 'D:/work/fixture.txt' },
      {
        sessionId: 'session-fixture',
        cwd: 'D:/work',
        surface: 'code-cli',
        toolCallId: 'call-1',
        argsDigest: () => 'sha256:fixture-args',
      },
    );
    expect(ingest).toHaveLength(1);
    expect(ingest[0]).toMatchObject({
      kind: 'fs.read',
      targets: [{ type: 'path', value: 'D:/work/fixture.txt' }],
      confidence: 'exact',
      raw: { tool: 'Read', argsDigest: 'sha256:fixture-args' },
      origin: {
        sessionId: 'session-fixture',
        adapterId: 'workbuddy',
        surface: 'code-cli',
        toolCallId: 'call-1',
      },
    });
    const unknown = adapter.normalize('MysteryTool', { x: 1 }, { sessionId: 's' });
    expect(unknown).toHaveLength(1);
    expect(unknown[0]?.kind).toBe('unknown');
    expect(unknown[0]?.origin.adapterId).toBe('workbuddy');
  });

  it('generate 确定性：同输入两次产出相同文件哈希与 manifest 内容', async () => {
    const adapter = new FixtureAdapterV2();
    const outA = tempRoot();
    const outB = tempRoot();
    const first = await adapter.generate({
      config: { fixture: true },
      snapshot: SNAPSHOT,
      outDir: outA,
    });
    const second = await adapter.generate({
      config: { fixture: true },
      snapshot: SNAPSHOT,
      outDir: outB,
    });
    expect(validateAdapterGenerateResult(first)).toEqual([]);
    expect(validateAdapterGenerateResult(second)).toEqual([]);
    expect(first.name).toBe(second.name);
    expect(first.version).toBe(second.version);
    expect(first.files).toEqual(second.files);
    expect(first.manifestSha256).toBe(second.manifestSha256);
    expect(readdirSync(first.artifactDir).sort()).toEqual([
      'MANIFEST.json',
      'hooks',
      'plugin.json',
    ]);
    for (const file of first.files) {
      expect(readFileSync(join(first.artifactDir, file.path), 'utf8')).toBe(
        readFileSync(join(second.artifactDir, file.path), 'utf8'),
      );
    }
    // 生成内容不含 outDir（绝对机器路径）
    expect(JSON.stringify(first.manifest)).not.toContain(outA);
    expect(readFileSync(join(first.artifactDir, 'plugin.json'), 'utf8')).not.toContain(outA);
  });

  it('installPlan 只返回可审阅计划（含备份/回滚），不执行任何变更', async () => {
    const adapter = new FixtureAdapterV2();
    const beforeWrites = adapter.writes.length;
    const plan = await adapter.installPlan({
      profileRoot: '/fake/codex-home',
      profileName: 'isolated',
    });
    expect(validateAdapterInstallPlan(plan)).toEqual([]);
    expect(plan).toMatchObject({
      adapterId: 'workbuddy',
      surface: 'code-cli',
      contractVersion: ADAPTER_CONTRACT_VERSION,
      profileRoot: '/fake/codex-home',
    });
    expect(plan.backupPaths.length).toBeGreaterThan(0);
    expect(plan.rollbackSteps.length).toBeGreaterThan(0);
    expect(plan.reviewNotes).toBeUndefined();
    expect(adapter.installPlanCalls).toBe(1);
    expect(adapter.writes.length).toBe(beforeWrites);
  });

  it('verify：文件存在但宿主未加载或 hook 未受信任时不得 ok', async () => {
    const adapter = new FixtureAdapterV2();
    adapter.presentFiles = true;
    adapter.loaded = false;
    adapter.hookTrust = 'trusted';
    const notLoaded = await adapter.verify();
    expect(validateAdapterVerifyResult(notLoaded)).toEqual([]);
    expect(notLoaded.ok).toBe(false);
    expect(notLoaded.loaded).toBe(false);
    adapter.loaded = true;
    adapter.hookTrust = 'needs-review';
    const untrusted = await adapter.verify();
    expect(validateAdapterVerifyResult(untrusted)).toEqual([]);
    expect(untrusted.ok).toBe(false);
    expect(untrusted.hookTrust).toBe('needs-review');
    adapter.hookTrust = 'trusted';
    const ok = await adapter.verify();
    expect(ok.ok).toBe(true);
    expect(validateAdapterVerifyResult(ok)).toEqual([]);
  });

  it('uninstall 返回可校验结果并如实披露剩余项', async () => {
    const adapter = new FixtureAdapterV2();
    adapter.loaded = true;
    adapter.presentFiles = true;
    const result = await adapter.uninstall();
    expect(validateAdapterUninstallResult(result)).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.remaining).toEqual([]);
    expect(
      validateAdapterUninstallResult({ ok: true, remaining: ['/fake/profile/plugin'] }).map(
        (issue) => issue.code,
      ),
    ).toContain('ADAPTER_UNINSTALL_REMAINING');
  });
});
