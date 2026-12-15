import { afterEach, describe, expect, it } from 'vitest';
import { renderScanReport, scanProject } from '../src/index.js';
import { cleanupTempRoots, tempDir, writeFile } from './helpers.js';

const TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';

afterEach(() => cleanupTempRoots());

describe('AC-S-5 白名单/黑名单', () => {
  it('白名单模式只扫描 include 范围，报告明确列出未扫描路径清单', async () => {
    const root = tempDir('bm-scan-whitelist-');
    writeFile(root, 'src/app.ts', `export const token = "${TOKEN}";\n`);
    writeFile(root, 'src/ignored.ts', `// excluded with reason\nexport const x = 1;\n`);
    writeFile(root, 'docs/readme.md', '# docs (unscanned)\n');
    writeFile(root, 'secrets/keys.kdbx', 'not really a database\n');
    writeFile(root, 'src/deep/nested/file.ts', 'export const y = 2;\n');
    writeFile(root, 'node_modules/dep/index.js', 'module.exports = 1;\n');

    const report = await scanProject({
      root,
      config: {
        mode: 'whitelist',
        include: ['src/'],
        exclude: [{ path: 'src/ignored.ts', reason: '第三方生成文件，已人工审阅' }],
      },
    });
    expect(report.mode).toBe('whitelist');
    // 仅 src/app.ts 与 src/deep/nested/file.ts 被扫描；.kdbx 不在白名单范围内。
    expect(report.findings.every((finding) => finding.locations[0]?.file.startsWith('src/'))).toBe(
      true,
    );
    expect(report.findings.some((finding) => finding.ruleId === 'github-token')).toBe(true);
    expect(report.unscannedPaths).toEqual(
      expect.arrayContaining(['docs/readme.md', 'secrets/keys.kdbx']),
    );
    expect(report.unscannedTotal).toBe(report.unscannedPaths.length);
    // 每条排除项都带 reason（配置项与内置默认项）。
    expect(report.exclusions.every((exclusion) => exclusion.reason.trim() !== '')).toBe(true);
    expect(
      report.exclusions.some(
        (exclusion) =>
          exclusion.path === 'src/ignored.ts' && exclusion.reason === '第三方生成文件，已人工审阅',
      ),
    ).toBe(true);
    expect(
      report.exclusions.some(
        (exclusion) => exclusion.path === 'node_modules/' && exclusion.source === 'builtin',
      ),
    ).toBe(true);

    const markdown = renderScanReport(report, 'md');
    expect(markdown).toContain('未扫描路径（白名单模式）');
    expect(markdown).toContain('docs/readme.md');
    expect(markdown).toContain('第三方生成文件，已人工审阅');
    const json = JSON.parse(renderScanReport(report, 'json')) as Record<string, any>;
    expect(json.unscannedPaths).toEqual(expect.arrayContaining(['secrets/keys.kdbx']));
  });

  it('黑名单模式默认扫描全部，每条配置排除项与内置排除项都有 reason', async () => {
    const root = tempDir('bm-scan-blacklist-');
    writeFile(root, 'src/app.ts', `export const token = "${TOKEN}";\n`);
    writeFile(root, 'vendor/third.js', `const token = "${TOKEN}";\n`);
    writeFile(root, 'node_modules/dep/index.js', `const token = "${TOKEN}";\n`);
    writeFile(root, 'keys.kdbx', 'binary-ish but text for test\n');

    const report = await scanProject({
      root,
      config: {
        exclude: [{ path: 'vendor/', reason: '外部 vendored 代码，已单独审计' }],
      },
    });
    const files = report.findings.flatMap((finding) =>
      finding.locations.map((location) => location.file),
    );
    expect(files).not.toContain('vendor/third.js');
    expect(files).not.toContain('node_modules/dep/index.js');
    expect(files).toContain('src/app.ts');
    // 文件类型规则（.kdbx）在默认黑名单下命中。
    expect(report.findings.some((finding) => finding.ruleId === 'file-kdbx')).toBe(true);
    expect(report.unscannedPaths).toEqual([]);
    expect(report.exclusions.every((exclusion) => exclusion.reason.trim() !== '')).toBe(true);
    expect(report.exclusions.find((exclusion) => exclusion.path === 'vendor/')?.reason).toBe(
      '外部 vendored 代码，已单独审计',
    );
    const markdown = renderScanReport(report, 'md');
    expect(markdown).toContain('外部 vendored 代码，已单独审计');
  });

  it('二进制与超大文件跳过都记录在 skipped（不静默跳过）', async () => {
    const root = tempDir('bm-scan-skip-');
    writeFile(root, 'src/big.ts', `${'x'.repeat(200)}\n`.repeat(20));
    writeFile(root, 'src/blob.bin', Buffer.from([0x00, 0x01, 0x02, 0x03, 0x00]));
    const report = await scanProject({ root, config: { maxFileBytes: 1000 } });
    expect(
      report.skipped.some((item) => item.path === 'src/big.ts' && item.reason === 'too-large'),
    ).toBe(true);
    expect(
      report.skipped.some((item) => item.path === 'src/blob.bin' && item.reason === 'binary'),
    ).toBe(true);
  });

  it('黑名单支持按规则排除（excludedRules 必须有 reason），命中不出现且排除项进入报告', async () => {
    const root = tempDir('bm-scan-rule-exclude-');
    writeFile(
      root,
      'src/app.ts',
      `export const token = "${TOKEN}";\nexport const ip = "192.168.1.10";\n`,
    );
    const report = await scanProject({
      root,
      config: {
        excludedRules: [{ id: 'github-token', reason: '样例仓库中的假 token，仅用于测试' }],
      },
    });
    expect(report.findings.some((finding) => finding.ruleId === 'github-token')).toBe(false);
    expect(report.findings.some((finding) => finding.ruleId === 'private-ip')).toBe(true);
    expect(
      report.exclusions.find(
        (exclusion) =>
          exclusion.kind === 'rule' &&
          exclusion.path === 'rule:github-token' &&
          exclusion.reason === '样例仓库中的假 token，仅用于测试',
      ),
    ).toBeDefined();
    const markdown = renderScanReport(report, 'md');
    expect(markdown).toContain('rule:github-token');
    expect(markdown).toContain('样例仓库中的假 token，仅用于测试');
  });
});
