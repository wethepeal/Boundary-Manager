import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  collectDoctorReport,
  dshNodeVersionSupported,
  dshVersionSatisfiesEngine,
  doctorCommand,
  doctorProbes,
  formatDoctorReport,
  type DoctorCheck,
  type DoctorProbes,
  type DoctorReport,
} from '../../apps/cli/src/commands/doctor.js';

const roots: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'bm-doctor-'));
  roots.push(root);
  return root;
}

function makeProbes(results: Partial<Record<keyof DoctorProbes, DoctorCheck>> = {}): DoctorProbes {
  const base: Record<string, () => Promise<DoctorCheck>> = {};
  for (const key of Object.keys(doctorProbes) as (keyof DoctorProbes)[]) {
    base[key] = async () => results[key] ?? { id: key, title: key, status: 'ok', detail: 'stub' };
  }
  return base as unknown as DoctorProbes;
}

describe('bm doctor 版本判定', () => {
  it('engines.dsh ^0.3.0-rc.1：0.3.0-rc.1/0.3.x 通过，0.2.x/0.4.x/更早 rc 拒绝', () => {
    expect(dshVersionSatisfiesEngine('0.3.0-rc.1')).toBe(true);
    expect(dshVersionSatisfiesEngine('0.3.0-rc.2')).toBe(true);
    expect(dshVersionSatisfiesEngine('0.3.0')).toBe(true);
    expect(dshVersionSatisfiesEngine('0.3.5')).toBe(true);
    expect(dshVersionSatisfiesEngine('0.2.9')).toBe(false);
    expect(dshVersionSatisfiesEngine('0.4.0')).toBe(false);
    expect(dshVersionSatisfiesEngine('0.3.0-rc.0')).toBe(false);
    expect(dshVersionSatisfiesEngine('not-a-version')).toBe(false);
    expect(dshVersionSatisfiesEngine('0.3.0', '^0.3.0-rc.1')).toBe(true);
  });

  it('DSH 0.3.0-rc.1 运行时 Node 范围 ^24.22.3 || >=26.13.1', () => {
    expect(dshNodeVersionSupported('24.22.3')).toBe(true);
    expect(dshNodeVersionSupported('24.23.0')).toBe(true);
    expect(dshNodeVersionSupported('24.11.0')).toBe(false);
    expect(dshNodeVersionSupported('25.0.0')).toBe(false);
    expect(dshNodeVersionSupported('26.13.1')).toBe(true);
    expect(dshNodeVersionSupported('26.12.0')).toBe(false);
    expect(dshNodeVersionSupported('27.0.0')).toBe(true);
  });
});

describe('bm doctor 报告聚合', () => {
  it('全部探测通过时 ok=true，摘要计数正确', async () => {
    const report = await collectDoctorReport({ dataDir: tempRoot() }, makeProbes());
    expect(report.ok).toBe(true);
    expect(report.checks).toHaveLength(16);
    expect(report.summary).toEqual({ ok: 16, warn: 0, fail: 0, skipped: 0 });
    const text = formatDoctorReport(report);
    expect(text).toContain('Boundary Manager 能力自检');
    expect(text).toContain('通过 16');
    expect(text).toContain('DSH 能力位');
  });

  it('任一能力缺失为 fail 时 ok=false，并保留 code/hint', async () => {
    const report = await collectDoctorReport(
      { dataDir: tempRoot() },
      makeProbes({
        dpapi: {
          id: 'dpapi',
          title: 'DPAPI',
          status: 'fail',
          code: 'BM_DOCTOR_DPAPI_UNAVAILABLE',
          detail: 'DPAPI Protect/Unprotect 往返失败',
          hint: '在当前用户会话下重试',
        },
      }),
    );
    expect(report.ok).toBe(false);
    expect(report.summary.fail).toBe(1);
    const text = formatDoctorReport(report);
    expect(text).toContain('[FAIL] DPAPI');
    expect(text).toContain('code=BM_DOCTOR_DPAPI_UNAVAILABLE');
    expect(text).toContain('→ 在当前用户会话下重试');
  });

  it('探测函数抛异常时转为 FAIL 而不是静默通过', async () => {
    const probes = makeProbes();
    const broken = {
      ...probes,
      dsh: async () => {
        throw new Error('boom');
      },
    } as DoctorProbes;
    const report = await collectDoctorReport({ dataDir: tempRoot() }, broken);
    expect(report.ok).toBe(false);
    const check = report.checks.find((item) => item.id === 'dsh');
    expect(check?.status).toBe('fail');
    expect(check?.code).toBe('BM_DOCTOR_PROBE_ERROR');
    expect(check?.detail).toContain('boom');
  });
});

describe('bm doctor 真实探测（形状与明确报错）', () => {
  it('空数据目录：bmd 报 BM_DOCTOR_DAEMON_NOT_RUNNING，配置报缺失，全部检查项齐全', async () => {
    const dataDir = tempRoot();
    const report = await collectDoctorReport({
      dataDir,
      config: join(dataDir, 'missing.yaml'),
    });
    expect(report.checks.map((item) => item.id)).toEqual(
      expect.arrayContaining([
        'platform',
        'node',
        'powershell',
        'dotnet',
        'dpapi',
        'bmd',
        'dsh',
        'dsh.capabilities',
        'config',
        'snapshot',
        'audit',
        'vault.kek',
        'twofa',
        'mcp',
        'scan',
        'git',
      ]),
    );
    const validStatuses = new Set(['ok', 'warn', 'fail', 'skipped']);
    expect(report.checks.every((check) => validStatuses.has(check.status))).toBe(true);
    const byId = new Map(report.checks.map((check) => [check.id, check]));
    expect(byId.get('bmd')?.status).toBe('fail');
    expect(byId.get('bmd')?.code).toBe('BM_DOCTOR_DAEMON_NOT_RUNNING');
    expect(byId.get('config')?.status).toBe('fail');
    expect(byId.get('config')?.code).toBe('BM_DOCTOR_CONFIG_MISSING');
    // 依赖 bmd 的探测在前置失败时必须 SKIP 并给出原因，而不是假装通过。
    for (const id of ['vault.kek', 'twofa', 'mcp']) {
      const check = byId.get(id);
      expect(check?.status).toBe('skipped');
      expect(check?.detail).toContain('bmd 未运行');
    }
  });

  it('CLI --json 输出可解析且 mock 默认探测时退出码与 ok 对应', async () => {
    const dataDir = tempRoot();
    const stdout: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      stdout.push(args.map((arg) => String(arg)).join(' '));
    });
    const code = await doctorCommand.run([
      '--json',
      '--data-dir',
      dataDir,
      '--config',
      join(dataDir, 'missing.yaml'),
    ]);
    expect(code).toBe(1);
    const report = JSON.parse(stdout.join('\n')) as DoctorReport;
    expect(report.ok).toBe(false);
    expect(report.dataDir).toBe(dataDir);
    expect(report.summary.fail).toBeGreaterThan(0);
    expect(report.checks.length).toBe(16);
  });

  it('--help 返回 0 并输出中文用法；未知选项返回 1', async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      stdout.push(args.map((arg) => String(arg)).join(' '));
    });
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      stderr.push(args.map((arg) => String(arg)).join(' '));
    });
    expect(await doctorCommand.run(['--help'])).toBe(0);
    expect(stdout.join('\n')).toContain('能力自检');
    expect(await doctorCommand.run(['--nope'])).toBe(1);
    expect(stderr.join('\n')).toContain('未知选项 --nope');
  });
});
