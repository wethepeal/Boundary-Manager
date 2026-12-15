import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuditEvent, PolicySnapshot } from '../../packages/core/src/index.js';
import {
  GENESIS_PREV_HASH,
  createDeclaration,
  createSignatureFile,
  generateEvidenceSigningKey,
  hashAuditEvent,
  sha256Tagged,
  writeEvidenceBundle,
  type EvidenceDeclaration,
  type EvidenceSigningKey,
} from '../../packages/evidence/src/index.js';
import { evidenceCommand } from '../../apps/cli/src/commands/evidence.js';

const roots: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'bm-evidence-cli-'));
  roots.push(root);
  return root;
}

function makeEvents(count = 2): AuditEvent[] {
  let prevHash = GENESIS_PREV_HASH;
  const events: AuditEvent[] = [];
  for (let index = 0; index < count; index += 1) {
    const seq = index + 1;
    const base: Omit<AuditEvent, 'hash'> = {
      id: `evt-${seq}`,
      ts: new Date(Date.UTC(2026, 11, 14, 0, 0, index)).toISOString(),
      seq,
      prevHash,
      kind: 'decision',
      action: {
        kind: 'fs.read',
        targets: [{ type: 'path', value: `D:/work/file-${seq}.txt` }],
        confidence: 'exact',
        raw: { tool: 'read', argsDigest: `sha256:${String(seq).padStart(64, '0')}` },
        origin: { sessionId: 'session-1' },
      },
      decision: { kind: index === 0 ? 'deny' : 'pass', ruleId: `rule-${seq}`, reason: 'test' },
    };
    const hash = hashAuditEvent(base);
    events.push({ ...base, hash });
    prevHash = hash;
  }
  return events;
}

function makeSnapshot(): PolicySnapshot {
  return {
    version: 1,
    issuedAt: '2026-12-14T00:00:00.000Z',
    expiresAt: '2026-12-15T00:00:00.000Z',
    signature: `hmac-sha256:${'a'.repeat(64)}`,
    body: { defaults: { unknownTool: 'allow', degraded: 'deny' }, rules: [] },
  };
}

function makeDeclaration(overrides: Partial<EvidenceDeclaration> = {}): EvidenceDeclaration {
  return createDeclaration({
    platform: 'win32',
    adapterVersion: 'test-adapter',
    rulesVersion: 1,
    ...overrides,
  });
}

function writeBundle(
  root: string,
  options: { declaration?: EvidenceDeclaration; signingKey?: EvidenceSigningKey } = {},
): { dir: string; key: EvidenceSigningKey } {
  const key = options.signingKey ?? generateEvidenceSigningKey();
  const dir = join(root, 'bundle');
  writeEvidenceBundle(dir, {
    sessionId: 'session-1',
    from: '2026-12-14T00:00:00.000Z',
    to: '2026-12-14T00:01:00.000Z',
    events: makeEvents(),
    snapshot: makeSnapshot(),
    declaration: options.declaration ?? makeDeclaration(),
    signingKey: key,
    createdAt: '2026-12-14T02:00:00.000Z',
  });
  return { dir, key };
}

/** 修改包内文件后重算 manifest 哈希并用同一把设备密钥重新签名（模拟「签名有效但内容被改写」）。 */
function reseal(dir: string, key: EvidenceSigningKey): void {
  const manifestPath = join(dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    files: { path: string; sha256: string }[];
  };
  for (const entry of manifest.files) {
    entry.sha256 = sha256Tagged(readFileSync(join(dir, entry.path)));
  }
  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  writeFileSync(manifestPath, manifestJson, 'utf8');
  const signature = createSignatureFile(Buffer.from(manifestJson, 'utf8'), key);
  writeFileSync(join(dir, 'SIGNATURE'), `${JSON.stringify(signature, null, 2)}\n`, 'utf8');
}

async function runCli(argv: string[]): Promise<{
  code: number;
  stdout: string[];
  stderr: string[];
}> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    stdout.push(args.map((arg) => String(arg)).join(' '));
  });
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    stderr.push(args.map((arg) => String(arg)).join(' '));
  });
  const code = await evidenceCommand.run(argv);
  return { code, stdout, stderr };
}

describe('F-1: bm evidence verify --trusted-key', () => {
  it('固定可信公钥匹配时通过，并输出声明空洞摘要', async () => {
    const root = tempRoot();
    const { dir, key } = writeBundle(root);
    const keyFile = join(root, 'device-public.pem');
    writeFileSync(keyFile, key.publicKeyPem, 'utf8');

    const result = await runCli(['verify', dir, '--trusted-key', keyFile, '--json']);
    expect(result.code).toBe(0);
    const payload = JSON.parse(result.stdout.join('\n')) as {
      ok: boolean;
      bundles: {
        result: {
          ok: boolean;
          issues: { code: string }[];
          declaration?: {
            knownGaps: string[];
            execAllowlistCount: number;
            shellAllowlistEntries: number;
            protectionMode?: string;
          };
        };
      }[];
    };
    expect(payload.ok).toBe(true);
    expect(payload.bundles[0]?.result.ok).toBe(true);
    expect(payload.bundles[0]?.result.issues).toEqual([]);
    expect(payload.bundles[0]?.result.declaration?.protectionMode).toBe('soft');
    expect(payload.bundles[0]?.result.declaration?.knownGaps.length).toBe(9);
    expect(payload.bundles[0]?.result.declaration?.shellAllowlistEntries).toBe(0);
  });

  it('包内自洽但签发公钥与 --trusted-key 不一致时失败（SIGNATURE_TRUSTED_KEY_MISMATCH）', async () => {
    const root = tempRoot();
    const { dir } = writeBundle(root);
    const otherKey = generateEvidenceSigningKey();
    const keyFile = join(root, 'trusted-other.pem');
    writeFileSync(keyFile, otherKey.publicKeyPem, 'utf8');

    // 不带 --trusted-key 时包内自洽：通过。
    const untrusted = await runCli(['verify', dir, '--json']);
    expect(untrusted.code).toBe(0);

    // 指定另一把可信公钥：即使包内签名自洽也失败。
    const trusted = await runCli(['verify', dir, '--trusted-key', keyFile, '--json']);
    expect(trusted.code).toBe(1);
    const payload = JSON.parse(trusted.stdout.join('\n')) as {
      ok: boolean;
      bundles: { result: { ok: boolean; issues: { code: string }[] } }[];
    };
    expect(payload.ok).toBe(false);
    expect(payload.bundles[0]?.result.issues.map((issue) => issue.code)).toContain(
      'SIGNATURE_TRUSTED_KEY_MISMATCH',
    );
  });

  it('--trusted-key 文件缺失或为空时明确报错', async () => {
    const root = tempRoot();
    const { dir } = writeBundle(root);

    const missing = await runCli(['verify', dir, '--trusted-key', join(root, 'nope.pem')]);
    expect(missing.code).toBe(1);
    expect(missing.stderr.join('\n')).toContain('无法读取 --trusted-key 文件');

    const emptyFile = join(root, 'empty.pem');
    writeFileSync(emptyFile, '  \n', 'utf8');
    const empty = await runCli(['verify', dir, '--trusted-key', emptyFile]);
    expect(empty.code).toBe(1);
    expect(empty.stderr.join('\n')).toContain('为空');
  });

  it('人读输出包含可信公钥一致与声明摘要', async () => {
    const root = tempRoot();
    const { dir, key } = writeBundle(root);
    const keyFile = join(root, 'device-public.pem');
    writeFileSync(keyFile, key.publicKeyPem, 'utf8');
    const result = await runCli(['verify', dir, '--trusted-key', keyFile]);
    expect(result.code).toBe(0);
    const text = result.stdout.join('\n');
    expect(text).toContain('签名公钥与 --trusted-key 一致');
    expect(text).toContain('声明：protectionMode=soft');
    expect(text).toContain('knownGaps=9');
  });
});

describe('证据包增强：summary 软约束口径与 declaration 空洞披露检查', () => {
  it('summary 顶部包含能证明 / 不能证明 / 软约束口径', async () => {
    const root = tempRoot();
    const { dir } = writeBundle(root);
    const summary = readFileSync(join(dir, 'summary.md'), 'utf8');
    expect(summary).toContain('能证明');
    expect(summary).toContain('不能证明');
    expect(summary).toContain('软约束口径');
    const result = await runCli(['verify', dir, '--json']);
    expect(result.code).toBe(0);
  });

  it('重新签名但删除 summary 的软约束声明仍被拒绝', async () => {
    const root = tempRoot();
    const { dir, key } = writeBundle(root);
    const summaryPath = join(dir, 'summary.md');
    const summary = readFileSync(summaryPath, 'utf8')
      .split('\n')
      .filter((line) => !line.includes('软约束口径'))
      .join('\n');
    writeFileSync(summaryPath, summary, 'utf8');
    reseal(dir, key);
    const result = await runCli(['verify', dir, '--json']);
    expect(result.code).toBe(1);
    const payload = JSON.parse(result.stdout.join('\n')) as {
      bundles: { result: { issues: { code: string }[] } }[];
    };
    expect(payload.bundles[0]?.result.issues.map((issue) => issue.code)).toContain(
      'SUMMARY_SOFT_CONSTRAINT_MISSING',
    );
  });

  it('重新签名但 summary 未披露 knownGaps 空洞时被拒绝', async () => {
    const root = tempRoot();
    const { dir, key } = writeBundle(root);
    const summaryPath = join(dir, 'summary.md');
    const summary = readFileSync(summaryPath, 'utf8')
      .split('\n')
      .filter((line) => !line.includes('shell-arbitrary-command'))
      .join('\n');
    writeFileSync(summaryPath, summary, 'utf8');
    reseal(dir, key);
    const result = await runCli(['verify', dir, '--json']);
    expect(result.code).toBe(1);
    const payload = JSON.parse(result.stdout.join('\n')) as {
      bundles: { result: { issues: { code: string; message: string }[] } }[];
    };
    expect(
      payload.bundles[0]?.result.issues.some(
        (issue) =>
          issue.code === 'SUMMARY_GAP_UNDISCLOSED' &&
          issue.message.includes('shell-arbitrary-command'),
      ),
    ).toBe(true);
  });

  it('declaration.knownGaps 重复条目被拒绝（空洞检查）', async () => {
    const root = tempRoot();
    const { dir, key } = writeBundle(root);
    const declarationPath = join(dir, 'declaration.json');
    const declaration = JSON.parse(readFileSync(declarationPath, 'utf8')) as {
      knownGaps: string[];
    };
    declaration.knownGaps = [...declaration.knownGaps, declaration.knownGaps[0] ?? 'x'];
    writeFileSync(declarationPath, `${JSON.stringify(declaration, null, 2)}\n`, 'utf8');
    reseal(dir, key);
    const result = await runCli(['verify', dir, '--json']);
    expect(result.code).toBe(1);
    const payload = JSON.parse(result.stdout.join('\n')) as {
      bundles: { result: { issues: { code: string }[] } }[];
    };
    expect(payload.bundles[0]?.result.issues.map((issue) => issue.code)).toContain(
      'DECLARATION_KNOWN_GAPS_DUPLICATE',
    );
  });

  it('execAllowlist 含 isShell 登记项时 summary 必须显著披露', async () => {
    const root = tempRoot();
    const { dir, key } = writeBundle(root, {
      declaration: makeDeclaration({
        execAllowlist: [{ exePath: 'C:/Windows/System32/pwsh.exe', isShell: true }],
      }),
    });
    const ok = await runCli(['verify', dir, '--json']);
    expect(ok.code).toBe(0);
    const summaryPath = join(dir, 'summary.md');
    const stripped = readFileSync(summaryPath, 'utf8')
      .split('\n')
      .filter((line) => !line.includes('任意执行'))
      .join('\n');
    writeFileSync(summaryPath, stripped, 'utf8');
    reseal(dir, key);
    const result = await runCli(['verify', dir, '--json']);
    expect(result.code).toBe(1);
    const payload = JSON.parse(result.stdout.join('\n')) as {
      bundles: { result: { issues: { code: string }[] } }[];
    };
    expect(payload.bundles[0]?.result.issues.map((issue) => issue.code)).toContain(
      'DECLARATION_SHELL_ALLOWLIST_UNDISCLOSED',
    );
  });
});

describe('F-13: 证据包已知洞口径（源码核实 + 红队新增 rt-*）', () => {
  it('旧版 6 空洞声明的证据包在新 verify 下失败并列出三个 rt-* 缺失', async () => {
    const root = tempRoot();
    const { dir, key } = writeBundle(root);
    const declarationPath = join(dir, 'declaration.json');
    const declaration = JSON.parse(readFileSync(declarationPath, 'utf8')) as {
      knownGaps: string[];
    };
    declaration.knownGaps = declaration.knownGaps.filter((id) => !id.startsWith('rt-'));
    expect(declaration.knownGaps).toHaveLength(6);
    writeFileSync(declarationPath, `${JSON.stringify(declaration, null, 2)}\n`, 'utf8');
    reseal(dir, key);

    const result = await runCli(['verify', dir, '--json']);
    expect(result.code).toBe(1);
    const payload = JSON.parse(result.stdout.join('\n')) as {
      ok: boolean;
      bundles: {
        result: { ok: boolean; issues: { code: string; message: string }[] };
      }[];
    };
    expect(payload.ok).toBe(false);
    const issues = payload.bundles[0]?.result.issues ?? [];
    const missing = issues.filter((issue) => issue.code === 'DECLARATION_GAP_MISSING');
    expect(missing).toHaveLength(3);
    for (const id of ['rt-env-file-rename', 'rt-payment-form-encoding', 'rt-hash-only-repackage']) {
      expect(
        missing.some((issue) => issue.message.includes(id)),
        id,
      ).toBe(true);
    }
    expect(
      issues.some((issue) =>
        ['SIGNATURE_INVALID', 'EVIDENCE_FILE_HASH_MISMATCH', 'EVENT_HASH_MISMATCH'].includes(
          issue.code,
        ),
      ),
    ).toBe(false);
  });

  it('新导出包的 summary 与 declaration 披露全部 9 个空洞及修订后的缓解口径', async () => {
    const root = tempRoot();
    const { dir, key } = writeBundle(root);
    const keyFile = join(root, 'device-public.pem');
    writeFileSync(keyFile, key.publicKeyPem, 'utf8');

    const summary = readFileSync(join(dir, 'summary.md'), 'utf8');
    expect(summary).toContain('rt-env-file-rename');
    expect(summary).toContain('rt-payment-form-encoding');
    expect(summary).toContain('rt-hash-only-repackage');
    expect(summary).toContain('未实现的缓解已明确标注');
    expect(summary).toContain('未实现热路径专项检测');
    expect(summary).not.toContain('高熵串检测 + 行为序列（短时间大量读）');
    expect(summary).not.toContain('安装时写入文件哈希，启动自检；变更告警');

    const declaration = JSON.parse(readFileSync(join(dir, 'declaration.json'), 'utf8')) as {
      knownGaps: string[];
    };
    expect(declaration.knownGaps).toHaveLength(9);
    for (const id of ['rt-env-file-rename', 'rt-payment-form-encoding', 'rt-hash-only-repackage']) {
      expect(declaration.knownGaps).toContain(id);
    }

    const verified = await runCli(['verify', dir, '--trusted-key', keyFile, '--json']);
    expect(verified.code).toBe(0);
    const payload = JSON.parse(verified.stdout.join('\n')) as {
      bundles: {
        result: { ok: boolean; declaration?: { knownGaps: string[] } };
      }[];
    };
    expect(payload.bundles[0]?.result.ok).toBe(true);
    expect(payload.bundles[0]?.result.declaration?.knownGaps).toHaveLength(9);
  });
});
