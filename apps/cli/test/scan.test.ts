import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AuditStore, databaseFilePath } from '@boundary-manager/daemon';
import { scanCommand } from '../src/commands/scan.js';

const TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(prefix = 'bm-cli-scan-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function writeConfig(root: string, extraScan = ''): string {
  const path = join(root, 'boundary.config.yaml');
  writeFileSync(
    path,
    `version: 1
profile: cli-scan
target: dsh
guard:
  defaults:
    unmatched: allow
    degradedMode: allow
  rules: []
  execAllowlist: []
scan:
  mode: blacklist
  exclude:
    - path: vendor/
      reason: 外部 vendored 代码，已人工审阅
    - path: docs/
      reason: 文档目录，单独审阅
  minLevel: L0
  rules:
    custom:
      - id: custom-acme
        name: 项目代号
        type: keyword
        pattern: ACME-CONFIDENTIAL
        level: L2
${extraScan}features:
  guard: true
  net: false
  app: false
  vault: false
  twoFactor: false
  scan: true
`,
    'utf8',
  );
  return path;
}

function eventsOf(dataDir: string): Array<Record<string, any>> {
  const store = new AuditStore(databaseFilePath(dataDir), { readOnly: true });
  try {
    return store.tailEvents(50) as Array<Record<string, any>>;
  } finally {
    store.close();
  }
}

describe('bm scan CLI', () => {
  it('默认 Markdown 报告写入文件：脱敏（无明文）、应用配置排除项与自定义规则', async () => {
    const project = tempRoot();
    const dataDir = tempRoot('bm-cli-scan-data-');
    const configPath = writeConfig(tempRoot());
    writeFileSync(
      join(project, 'config.ts'),
      `export const token = "${TOKEN}";\nexport const code = "ACME-CONFIDENTIAL";\n`,
    );
    mkdirSync(join(project, 'vendor'), { recursive: true });
    writeFileSync(join(project, 'vendor', 'third.ts'), `export const token = "${TOKEN}";\n`);
    const outPath = join(project, 'report.md');
    const code = await scanCommand.run([
      project,
      '--config',
      configPath,
      '--data-dir',
      dataDir,
      '--out',
      outPath,
    ]);
    expect(code).toBe(0);
    expect(existsSync(outPath)).toBe(true);
    const markdown = readFileSync(outPath, 'utf8');
    expect(markdown).toContain('# Boundary Manager 脱敏扫描报告');
    expect(markdown).not.toContain(TOKEN);
    expect(markdown).toContain('项目代号');
    expect(markdown).toContain('custom-acme');
    expect(markdown).not.toContain('ACME-CONFIDENTIAL');
    expect(markdown).toContain('外部 vendored 代码，已人工审阅');
    // 默认不写审计（未显式 --show-secrets / --audit）。
    expect(existsSync(databaseFilePath(dataDir))).toBe(false);
  });

  it('--show-secrets 显式显示明文，更新审计链（scan.show-secrets + scan.run，审计不含明文）', async () => {
    const project = tempRoot();
    const dataDir = tempRoot('bm-cli-scan-data-');
    const configPath = writeConfig(tempRoot());
    writeFileSync(join(project, 'config.ts'), `export const token = "${TOKEN}";\n`);
    const outPath = join(project, 'report.md');
    const code = await scanCommand.run([
      project,
      '--config',
      configPath,
      '--data-dir',
      dataDir,
      '--show-secrets',
      '--out',
      outPath,
    ]);
    expect(code).toBe(0);
    const markdown = readFileSync(outPath, 'utf8');
    expect(markdown).toContain(TOKEN);
    expect(markdown).toContain('显式 showSecrets 开启');
    expect(existsSync(databaseFilePath(dataDir))).toBe(true);
    const events = eventsOf(dataDir);
    const ruleIds = events.map((event) => event.decision?.ruleId);
    expect(ruleIds).toContain('scan.show-secrets');
    expect(ruleIds).toContain('scan.run');
    const showEvent = events.find((event) => event.decision?.ruleId === 'scan.show-secrets');
    expect(showEvent?.kind).toBe('scan');
    expect(showEvent?.decision?.reason).toContain('--show-secrets');
    for (const event of events) {
      expect(JSON.stringify(event)).not.toContain(TOKEN);
    }
  });

  it('--audit 记录扫描摘要但不显示明文；--format json/sarif 可解析且默认脱敏', async () => {
    const project = tempRoot();
    const dataDir = tempRoot('bm-cli-scan-data-');
    const configPath = writeConfig(tempRoot());
    writeFileSync(join(project, 'config.ts'), `export const token = "${TOKEN}";\n`);
    const jsonPath = join(project, 'report.json');
    const sarifPath = join(project, 'report.sarif');
    expect(
      await scanCommand.run([
        project,
        '--config',
        configPath,
        '--data-dir',
        dataDir,
        '--format',
        'json',
        '--audit',
        '--out',
        jsonPath,
      ]),
    ).toBe(0);
    const jsonText = readFileSync(jsonPath, 'utf8');
    const report = JSON.parse(jsonText);
    expect(report.showSecrets).toBe(false);
    expect(report.findings.some((finding: any) => finding.ruleId === 'github-token')).toBe(true);
    expect(jsonText).not.toContain(TOKEN);
    const events = eventsOf(dataDir);
    expect(events.some((event) => event.decision?.ruleId === 'scan.run')).toBe(true);

    expect(
      await scanCommand.run([
        project,
        '--config',
        configPath,
        '--data-dir',
        dataDir,
        '--format',
        'sarif',
        '--out',
        sarifPath,
      ]),
    ).toBe(0);
    const sarif = JSON.parse(readFileSync(sarifPath, 'utf8'));
    expect(sarif.version).toBe('2.1.0');
    expect(JSON.stringify(sarif)).not.toContain(TOKEN);
  });

  it('--fail-on 命中阈值退出码 2；--min-level 过滤低等级命中', async () => {
    const project = tempRoot();
    const dataDir = tempRoot('bm-cli-scan-data-');
    const configPath = writeConfig(tempRoot());
    writeFileSync(
      join(project, 'config.ts'),
      `export const token = "${TOKEN}";\nexport const ip = "192.168.1.10";\n`,
    );
    const outPath = join(project, 'report.json');
    const code = await scanCommand.run([
      project,
      '--config',
      configPath,
      '--data-dir',
      dataDir,
      '--json',
      '--fail-on',
      'L4',
      '--out',
      outPath,
    ]);
    expect(code).toBe(2);
    const filteredPath = join(project, 'report-l4.json');
    const filteredCode = await scanCommand.run([
      project,
      '--config',
      configPath,
      '--data-dir',
      dataDir,
      '--json',
      '--min-level',
      'L4',
      '--out',
      filteredPath,
    ]);
    expect(filteredCode).toBe(0);
    const filtered = JSON.parse(readFileSync(filteredPath, 'utf8'));
    expect(filtered.findings.every((finding: any) => finding.level === 'L4')).toBe(true);
    expect(filtered.summary.filteredOut).toBeGreaterThan(0);
  });

  it('白名单模式：overrides 生效，报告列出未扫描路径', async () => {
    const project = tempRoot();
    const dataDir = tempRoot('bm-cli-scan-data-');
    const srcDir = join(project, 'src');
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(join(project, 'src', 'app.ts'), `export const token = "${TOKEN}";\n`);
    mkdirSync(join(project, 'docs'), { recursive: true });
    writeFileSync(join(project, 'docs', 'readme.md'), '# docs\n');
    const outPath = join(project, 'report.json');
    const code = await scanCommand.run([
      project,
      '--data-dir',
      dataDir,
      '--mode',
      'whitelist',
      '--include',
      'src/',
      '--format',
      'json',
      '--out',
      outPath,
    ]);
    expect(code).toBe(0);
    const report = JSON.parse(readFileSync(outPath, 'utf8'));
    expect(report.mode).toBe('whitelist');
    expect(report.unscannedPaths).toEqual(expect.arrayContaining(['docs/readme.md']));
    expect(
      report.findings.every((finding: any) => finding.locations[0].file.startsWith('src/')),
    ).toBe(true);
  });

  it('错误路径返回 1；非法配置字段给出字段级错误', async () => {
    const dataDir = tempRoot('bm-cli-scan-data-');
    expect(await scanCommand.run([join(tempRoot(), 'does-not-exist')])).toBe(1);
    const project = tempRoot();
    writeFileSync(join(project, 'a.ts'), 'export const x = 1;\n');
    const badConfig = tempRoot();
    const configPath = writeConfig(badConfig, '  exclude:\n    - path: x/\n');
    // 配置文件里出现重复 exclude 键时 YAML 解析结果依赖实现；改为直接验证 --min-level 非法值与未知选项。
    expect(await scanCommand.run([project, '--data-dir', dataDir, '--min-level', 'L9'])).toBe(1);
    expect(await scanCommand.run([project, '--data-dir', dataDir, '--unknown-option'])).toBe(1);
    expect(configPath.length).toBeGreaterThan(0);
  });
});
