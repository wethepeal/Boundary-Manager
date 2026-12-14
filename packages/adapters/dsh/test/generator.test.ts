import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PolicySnapshot } from '@boundary-manager/core';
import { signSnapshot } from '@boundary-manager/policy';
import {
  AuditReporter,
  DSH_ADAPTER_VERSION,
  DSH_ENGINES_RANGE,
  ShieldRuntime,
  compileBoundaryPolicy,
  generateDshArtifact,
  loadBoundaryHmacKey,
  type BoundaryConfig,
} from '../src/index.js';
import { execAllowlistForDeclaration } from '@boundary-manager/guard';
import {
  exportEvidenceFromStore,
  loadDeviceKeys,
  startDaemon,
  type DaemonHandle,
} from '@boundary-manager/daemon';
import { verifyEvidenceBundle } from '@boundary-manager/evidence';

const roots: string[] = [];
const handles: DaemonHandle[] = [];
const silentLog = (): void => {};

afterEach(async () => {
  for (const handle of handles.splice(0)) {
    try {
      await handle.stop();
    } catch {
      // ignore
    }
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(prefix = 'bm-gen-'): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function config(): BoundaryConfig {
  return {
    version: 1,
    target: 'dsh',
    guard: {
      defaults: { unmatched: 'allow', degradedMode: 'allow' },
      rules: [
        { id: 'secret', path: 'D:/secret', level: 0 },
        { id: 'work', path: 'D:/work', level: 6 },
      ],
      execAllowlist: [
        {
          exePath: 'C:/Program Files/PowerShell/7/pwsh.exe',
          isShell: true,
          shellConfirmed: true,
          authorizedBy: 'user',
        },
      ],
    },
    artifact: { packageVersion: '0.1.0', includeOfflineSnapshot: true },
    features: { guard: true, net: false, app: false, vault: false, twoFactor: false, scan: false },
  };
}

function snapshotFor(
  cfg: BoundaryConfig,
  key: Buffer,
  overrides: { version?: number; expiresAt?: string } = {},
): PolicySnapshot {
  const compiled = compileBoundaryPolicy(cfg);
  return signSnapshot(compiled.body, key, {
    version: overrides.version ?? 1,
    issuedAt: '2026-01-01T00:00:00.000Z',
    expiresAt: overrides.expiresAt ?? '2099-01-01T00:00:00.000Z',
  });
}

function listFiles(root: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...listFiles(root, rel));
    else out.push(rel);
  }
  return out.sort();
}

function readArtifactFiles(artifactDir: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const path of listFiles(artifactDir)) {
    files[path] = readFileSync(join(artifactDir, path), 'utf8');
  }
  return files;
}

describe('DSH 生成器（AC-ST-1/2/3/4）', () => {
  it('AC-ST-1：同一配置与快照两次生成，除 MANIFEST.generatedAt 外字节一致', async () => {
    const root = tempRoot();
    const key = Buffer.from('bm-generator-test-key-0001');
    const snapshot = snapshotFor(config(), key);
    const first = await generateDshArtifact({
      config: config(),
      snapshot,
      outDir: join(root, 'out-1'),
      now: new Date('2026-12-15T01:00:00.000Z'),
    });
    const second = await generateDshArtifact({
      config: config(),
      snapshot,
      outDir: join(root, 'out-2'),
      now: new Date('2026-12-15T02:00:00.000Z'),
    });
    const filesA = readArtifactFiles(first.artifactDir);
    const filesB = readArtifactFiles(second.artifactDir);
    expect(Object.keys(filesA)).toEqual(Object.keys(filesB));
    for (const path of Object.keys(filesA)) {
      if (path === 'MANIFEST.json') continue;
      expect(filesA[path], path).toBe(filesB[path]);
    }
    const manifestA = JSON.parse(filesA['MANIFEST.json'] ?? '{}') as Record<string, unknown>;
    const manifestB = JSON.parse(filesB['MANIFEST.json'] ?? '{}') as Record<string, unknown>;
    expect(manifestA.generatedAt).toBe('2026-12-15T01:00:00.000Z');
    expect(manifestB.generatedAt).toBe('2026-12-15T02:00:00.000Z');
    delete manifestA.generatedAt;
    delete manifestB.generatedAt;
    expect(manifestA).toEqual(manifestB);
    expect(first.manifestSha256).not.toBe(second.manifestSha256);
    expect(first.zipSha256).not.toBe(second.zipSha256);
  });

  it('AC-ST-2：产物 bundle 通过 engines.dsh / exports / locale / detail / icon 结构校验', async () => {
    const root = tempRoot();
    const key = Buffer.from('bm-generator-test-key-0002');
    const result = await generateDshArtifact({
      config: config(),
      snapshot: snapshotFor(config(), key),
      outDir: root,
      now: new Date('2026-12-15T01:00:00.000Z'),
    });
    const bundle = join(result.artifactDir, 'bundle');
    const pkg = JSON.parse(readFileSync(join(bundle, 'package.json'), 'utf8')) as {
      name: string;
      version: string;
      engines: { dsh: string };
      files: string[];
      dsh: { bundle: { patch: string } };
      exports: Record<string, string>;
    };
    expect(pkg.name).toBe('@boundary-manager/shield-dsh');
    expect(pkg.version).toBe('0.1.0');
    expect(pkg.engines.dsh).toBe(DSH_ENGINES_RANGE);
    expect(pkg.files).toEqual(
      expect.arrayContaining(['index.js', 'plugin.js', 'shield', 'docs', 'policy.snapshot.json']),
    );
    expect(pkg.dsh.bundle.patch).toBe('./cordis.patch.yml');
    expect(pkg.exports['./locale/*.json']).toBe('./locale/*.json');
    expect(pkg.exports['./icon']).toBe('./icon.svg');
    expect(existsSync(join(bundle, 'cordis.patch.yml'))).toBe(true);
    expect(existsSync(join(bundle, 'index.js'))).toBe(true);
    expect(existsSync(join(bundle, 'plugin.js'))).toBe(true);
    expect(existsSync(join(bundle, 'shield'))).toBe(true);
    const en = JSON.parse(readFileSync(join(bundle, 'locale/en.json'), 'utf8')) as {
      meta: { title: string; description: string; detail: string };
    };
    const zh = JSON.parse(readFileSync(join(bundle, 'locale/zh.json'), 'utf8')) as {
      meta: { title: string; description: string; detail: string };
    };
    expect(en.meta.title).toBe('Boundary Shield');
    expect(zh.meta.title).toBe('Boundary Shield');
    expect(en.meta.description.length).toBeGreaterThan(40);
    expect(existsSync(join(bundle, en.meta.detail))).toBe(true);
    expect(existsSync(join(bundle, zh.meta.detail))).toBe(true);
    const icon = readFileSync(join(bundle, 'icon.svg'), 'utf8');
    expect(icon).toContain('<svg');
    expect(icon).toContain('viewBox="0 0 64 64"');
    expect(readFileSync(join(bundle, 'docs/DETAIL.md'), 'utf8')).toContain('preview.svg');
    expect(readFileSync(join(bundle, 'docs/DETAIL.zh.md'), 'utf8')).toContain('preview.svg');
    const manifest = JSON.parse(
      readFileSync(join(result.artifactDir, 'MANIFEST.json'), 'utf8'),
    ) as {
      target: string;
      packageVersion: string;
      engines: { dsh: string };
      files: Array<{ path: string; sha256: string }>;
      snapshot: { version: number; signature: string; included: boolean };
    };
    expect(manifest.target).toBe('dsh');
    expect(manifest.packageVersion).toBe('0.1.0');
    expect(manifest.engines.dsh).toBe(DSH_ENGINES_RANGE);
    expect(manifest.snapshot).toMatchObject({ version: 1, included: true });
    expect(manifest.snapshot.signature).toMatch(/^hmac-sha256:[0-9a-f]{64}$/);
    expect(manifest.files.map((entry) => entry.path)).toContain('bundle/plugin.js');
    expect(manifest.files).toHaveLength(result.files.length - 1);
    const { createHash } = await import('node:crypto');
    for (const entry of manifest.files) {
      const hash = createHash('sha256')
        .update(readFileSync(join(result.artifactDir, entry.path)))
        .digest('hex');
      expect(entry.sha256).toBe(`sha256:${hash}`);
    }
    expect(existsSync(result.zipPath)).toBe(true);
    expect(statSync(result.zipPath).size).toBeGreaterThan(1000);
  });

  it('AC-ST-4：产物不含密钥、令牌或机器相关绝对路径', async () => {
    const root = tempRoot();
    const key = Buffer.from('bm-secret-device-key-that-must-not-leak');
    const result = await generateDshArtifact({
      config: config(),
      snapshot: snapshotFor(config(), key),
      outDir: root,
      now: new Date('2026-12-15T01:00:00.000Z'),
    });
    const files = readArtifactFiles(result.artifactDir);
    const allText = Object.values(files).join('\n');
    expect(allText).not.toContain(key.toString('utf8'));
    expect(allText).not.toContain(key.toString('base64'));
    expect(allText).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(allText).not.toMatch(/-----BEGIN [A-Z ]*PRIVATE KEY-----/);
    // 绝对路径（排除 URL 中协议字母的误报）：盘符路径、home 目录、repo 绝对路径
    expect(allText).not.toMatch(/(?<![A-Za-z])[A-Za-z]:[\\/]/);
    expect(allText).not.toMatch(/\/Users\/[A-Za-z]/);
    expect(allText).not.toMatch(/\/home\/[A-Za-z]/);
    expect(allText).not.toContain(root);
    expect(allText).not.toContain(process.cwd());
    // 用户偏好目录只以 env 变量/占位符形式出现
    expect(files['README.md']).not.toContain('C:\\');
  });

  it('includeOfflineSnapshot=false 时不写 snapshot 文件，但 manifest 标明未包含', async () => {
    const root = tempRoot();
    const cfg = config();
    const next: BoundaryConfig = {
      ...cfg,
      artifact: { ...cfg.artifact, includeOfflineSnapshot: false },
    };
    const key = Buffer.from('bm-generator-test-key-0003');
    const result = await generateDshArtifact({
      config: next,
      snapshot: snapshotFor(next, key),
      outDir: root,
      now: new Date('2026-12-15T01:00:00.000Z'),
    });
    expect(existsSync(join(result.artifactDir, 'bundle/policy.snapshot.json'))).toBe(false);
    const manifest = JSON.parse(
      readFileSync(join(result.artifactDir, 'MANIFEST.json'), 'utf8'),
    ) as {
      snapshot: { included: boolean };
    };
    expect(manifest.snapshot.included).toBe(false);
    const pkg = JSON.parse(
      readFileSync(join(result.artifactDir, 'bundle/package.json'), 'utf8'),
    ) as {
      files: string[];
    };
    expect(pkg.files).not.toContain('policy.snapshot.json');
  });
});

function bufferToDeviceKeyFile(dataDir: string, key: Buffer): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(
    join(dataDir, 'device-key.json'),
    JSON.stringify({ hmacKey: key.toString('base64') }),
    'utf8',
  );
}

describe('插件端运行时 × 守护进程（AC-G-6/7/EV）', () => {
  it('AC-G-1/AC-G-7/AC-G-8/AC-EV-1/4 联调：真实快照 → 判定 → 审计 → 证据包 → 离线 verify', async () => {
    const root = tempRoot('bm-evidence-');
    const dataDir = join(root, 'data');
    const handle = await startDaemon({ dataDir, modules: [], log: silentLog });
    handles.push(handle);
    const cfg = config();
    const compiled = compileBoundaryPolicy(cfg);
    const snapshot = handle.snapshots.issue(compiled.body, {
      now: new Date('2026-12-15T09:55:00.000Z'),
      ttlMs: 24 * 60 * 60 * 1000,
    });
    const key = loadBoundaryHmacKey(dataDir);
    expect(key).toBeDefined();
    const reporter = new AuditReporter({ dataDir });
    const runtime = new ShieldRuntime({
      snapshot,
      deviceKey: key,
      audit: reporter,
      now: () => new Date('2026-12-15T10:00:00.000Z'),
    });
    runtime.setDegraded(false);
    const evaluation = runtime.evaluateToolCall(
      'read',
      { file_path: 'D:/secret/customer.db' },
      { sessionId: 'session-1', cwd: 'D:/work/project' },
    );
    expect(evaluation.evaluation?.decision).toMatchObject({
      kind: 'deny',
      ruleId: 'secret',
    });
    await reporter.flush();
    const events = handle.audit.listEvents();
    expect(
      events.some((event) => event.decision?.kind === 'deny' && event.decision.ruleId === 'secret'),
    ).toBe(true);
    expect(events[0]?.action?.raw.argsDigest).toMatch(/^hmac-sha256:/);

    const exportDir = join(root, 'evidence');
    const exported = exportEvidenceFromStore({
      dataDir,
      sessionId: 'label-export-1',
      from: new Date('2026-12-15T09:59:00.000Z'),
      to: new Date('2026-12-15T10:01:00.000Z'),
      outDir: exportDir,
      protectionMode: 'soft',
      platform: 'win32',
      adapterVersion: DSH_ADAPTER_VERSION,
      execAllowlist: execAllowlistForDeclaration(cfg.guard),
      now: new Date('2026-12-15T10:05:00.000Z'),
    });
    expect(exported.eventCount).toBeGreaterThanOrEqual(1);
    const verification = verifyEvidenceBundle(exportDir);
    expect(verification.ok).toBe(true);
    const manifest = JSON.parse(readFileSync(join(exportDir, 'manifest.json'), 'utf8')) as {
      sessionId: string;
    };
    expect(manifest.sessionId).toBe('label-export-1');
    const declaration = JSON.parse(readFileSync(join(exportDir, 'declaration.json'), 'utf8')) as {
      execAllowlist: Array<{ exePath: string; isShell: boolean }>;
      knownGaps: string[];
    };
    expect(declaration.execAllowlist).toEqual([
      { exePath: 'C:/Program Files/PowerShell/7/pwsh.exe', isShell: true },
    ]);
    expect(declaration.knownGaps).toContain('shell-arbitrary-command');
    expect(declaration.knownGaps).toContain('os-level-bypass');
    const summary = readFileSync(join(exportDir, 'summary.md'), 'utf8');
    expect(summary).toContain('能证明');
    expect(summary).toContain('isShell');
    // 改一条事件字节 -> 离线 verify 失败并定位
    const eventsPath = join(exportDir, 'events.jsonl');
    const lines = readFileSync(eventsPath, 'utf8').split('\n');
    lines[0] = `${lines[0] ?? ''} `;
    writeFileSync(eventsPath, lines.join('\n'), 'utf8');
    const tampered = verifyEvidenceBundle(exportDir);
    expect(tampered.ok).toBe(false);
    expect(tampered.firstBadEvent?.line).toBe(1);
  });

  it('AC-G-6：daemon 停机时 deny 模式拒绝写；allow 模式放行且 spool 恢复后重放', async () => {
    const root = tempRoot('bm-degraded-');
    const dataDir = join(root, 'data');
    const handle = await startDaemon({ dataDir, modules: [], log: silentLog });
    handles.push(handle);
    const allowCfg: BoundaryConfig = {
      ...config(),
      guard: {
        defaults: { unmatched: 'allow', degradedMode: 'allow' },
        rules: [{ id: 'work', path: 'D:/work', level: 6 }],
        execAllowlist: [],
      },
    };
    const compiled = compileBoundaryPolicy(allowCfg);
    const snapshot = handle.snapshots.issue(compiled.body, {
      now: new Date('2026-12-15T09:55:00.000Z'),
      ttlMs: 24 * 60 * 60 * 1000,
    });
    const reporter = new AuditReporter({ dataDir });
    const runtime = new ShieldRuntime({
      snapshot,
      deviceKey: loadBoundaryHmacKey(dataDir),
      audit: reporter,
      now: () => new Date('2026-12-15T10:00:00.000Z'),
    });
    runtime.setDegraded(false);
    const online = runtime.evaluateToolCall(
      'write',
      { file_path: 'D:/work/a.txt', content: 'x' },
      { sessionId: 's1', cwd: 'D:/work' },
    );
    expect(online.evaluation?.decision.kind).toBe('pass');
    await reporter.flush();
    await handle.stop();
    handles.splice(handles.indexOf(handle), 1);
    runtime.setDegraded(true);
    const offline = runtime.evaluateToolCall(
      'write',
      { file_path: 'D:/work/b.txt', content: 'y' },
      { sessionId: 's1', cwd: 'D:/work' },
    );
    expect(offline.evaluation?.decision.kind).toBe('pass');
    expect(offline.evaluation?.degraded).toBe(true);
    await reporter.flush();
    expect(reporter.pendingSpoolCount()).toBeGreaterThan(0);
    const spooledIds = readFileSync(reporter.spoolPath, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => (JSON.parse(line) as { id: string }).id);
    const restarted = await startDaemon({ dataDir, modules: [], log: silentLog });
    handles.push(restarted);
    runtime.setDegraded(false);
    await reporter.replaySpool();
    await reporter.flush();
    expect(reporter.pendingSpoolCount()).toBe(0);
    const replayed = restarted.audit.listEvents();
    for (const id of spooledIds) {
      expect(replayed.some((event) => event.id === id)).toBe(true);
    }
    await restarted.stop();
    handles.splice(handles.indexOf(restarted), 1);

    // deny 模式：daemon 不可达 -> 写被拒（BM_DEGRADED）
    const denyRoot = tempRoot('bm-degraded-deny-');
    const denyDataDir = join(denyRoot, 'data');
    const denyHandle = await startDaemon({ dataDir: denyDataDir, modules: [], log: silentLog });
    handles.push(denyHandle);
    const denyCfg: BoundaryConfig = {
      ...allowCfg,
      guard: {
        defaults: { unmatched: 'allow', degradedMode: 'deny' },
        rules: [{ id: 'work', path: 'D:/work', level: 6 }],
        execAllowlist: [],
      },
    };
    const denySnapshot = denyHandle.snapshots.issue(compileBoundaryPolicy(denyCfg).body, {
      now: new Date('2026-12-15T09:55:00.000Z'),
      ttlMs: 24 * 60 * 60 * 1000,
    });
    const denyRuntime = new ShieldRuntime({
      snapshot: denySnapshot,
      deviceKey: loadBoundaryHmacKey(denyDataDir),
      now: () => new Date('2026-12-15T10:00:00.000Z'),
    });
    denyRuntime.setDegraded(false);
    expect(
      denyRuntime.evaluateToolCall(
        'write',
        { file_path: 'D:/work/a.txt', content: 'x' },
        { sessionId: 's1', cwd: 'D:/work' },
      ).evaluation?.decision.kind,
    ).toBe('pass');
    await denyHandle.stop();
    handles.splice(handles.indexOf(denyHandle), 1);
    denyRuntime.setDegraded(true);
    const denied = denyRuntime.evaluateToolCall(
      'write',
      { file_path: 'D:/work/b.txt', content: 'y' },
      { sessionId: 's1', cwd: 'D:/work' },
    );
    expect(denied.evaluation?.decision.kind).toBe('deny');
    expect(denied.evaluation?.decision.code).toBe('BM_DEGRADED');
  });

  it('F-3 设计：设备密钥永不进入产物，运行时从本机数据目录读取', async () => {
    const root = tempRoot('bm-f3-');
    const dataDir = join(root, 'data');
    const handle = await startDaemon({ dataDir, modules: [], log: silentLog });
    handles.push(handle);
    const cfg = config();
    const snapshot = handle.snapshots.issue(compileBoundaryPolicy(cfg).body, {
      now: new Date('2026-12-15T09:55:00.000Z'),
      ttlMs: 24 * 60 * 60 * 1000,
    });
    const device = loadDeviceKeys(dataDir);
    expect(device).toBeDefined();
    const generated = await generateDshArtifact({
      config: cfg,
      snapshot,
      outDir: join(root, 'artifact'),
      now: new Date('2026-12-15T10:00:00.000Z'),
    });
    const files = readArtifactFiles(generated.artifactDir);
    const allText = Object.values(files).join('\n');
    expect(allText).not.toContain(device?.hmacKey ?? 'non-empty');
    expect(allText).not.toContain(device?.ed25519PrivateKeyPem ?? 'non-empty');
    expect(loadBoundaryHmacKey(dataDir)?.toString('base64')).toBe(device?.hmacKey);
    // 可用本机密钥验签（runtime.setSnapshot 的真实链路）
    const runtime = new ShieldRuntime({
      snapshot,
      deviceKey: loadBoundaryHmacKey(dataDir),
      now: () => new Date('2026-12-15T10:00:00.000Z'),
    });
    runtime.setDegraded(false);
    expect(runtime.isVerified).toBe(true);
  });
});
