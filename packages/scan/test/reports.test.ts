import { afterEach, describe, expect, it } from 'vitest';
import {
  buildLlmReviewPayload,
  renderScanReport,
  scanProject,
  scanReportToSarif,
} from '../src/index.js';
import { cleanupTempRoots, tempDir, writeFile } from './helpers.js';

const SECRET = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';
const TEST_SECRET = '13800138000';

afterEach(() => cleanupTempRoots());

async function sampleReport(options: { showSecrets?: boolean; minLevel?: 'L0' | 'L4' } = {}) {
  const root = tempDir('bm-scan-report-');
  writeFile(
    root,
    'src/config.ts',
    [
      `export const token = "${SECRET}";`,
      `export const phone = "${TEST_SECRET}";`,
      'export const ok = "hello world";',
    ].join('\n'),
  );
  writeFile(root, 'tests/example.test.ts', `// test vector only\nconst token = "${SECRET}";\n`);
  return scanProject({
    root,
    ...(options.showSecrets === true ? { showSecrets: true } : {}),
    ...(options.minLevel === undefined ? {} : { config: { minLevel: options.minLevel } }),
  });
}

describe('AC-S-4 报告默认不含明文（JSON / MD / SARIF）', () => {
  it('默认报告三种格式都不包含任何命中明文值，finding 无 value 字段', async () => {
    const report = await sampleReport();
    expect(report.showSecrets).toBe(false);
    expect(report.findings.length).toBeGreaterThan(0);
    expect(report.findings.every((finding) => finding.value === undefined)).toBe(true);
    expect(JSON.stringify(report)).not.toContain(SECRET);
    expect(JSON.stringify(report)).not.toContain(TEST_SECRET);
    for (const format of ['json', 'md', 'sarif'] as const) {
      const text = renderScanReport(report, format);
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(TEST_SECRET);
    }
    const markdown = renderScanReport(report, 'md');
    expect(markdown).toContain('默认已脱敏');
    expect(markdown).toContain('必须立即在服务商侧轮换/吊销对应密钥');
    expect(markdown).toContain('BFG');
    expect(markdown).toContain('git filter-repo');
    const sarif = JSON.parse(renderScanReport(report, 'sarif')) as Record<string, any>;
    expect(sarif.version).toBe('2.1.0');
    expect(sarif.runs[0].tool.driver.name).toBe('Boundary Manager Scan');
    expect(sarif.runs[0].results.length).toBeGreaterThan(0);
    expect(sarif.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri).toContain(
      '.ts',
    );
  });

  it('显式 showSecrets 才包含命中值，并标记 showSecrets=true', async () => {
    const report = await sampleReport({ showSecrets: true });
    expect(report.showSecrets).toBe(true);
    expect(report.findings.some((finding) => finding.value === SECRET)).toBe(true);
    const json = renderScanReport(report, 'json');
    expect(json).toContain(SECRET);
    const markdown = renderScanReport(report, 'md');
    expect(markdown).toContain(SECRET);
    expect(markdown).toContain('显式 showSecrets 开启');
    const sarif = scanReportToSarif(report) as Record<string, any>;
    const values = sarif.runs[0].results
      .map((result: Record<string, any>) => result.properties?.value)
      .filter((value: unknown) => value !== undefined);
    expect(values).toContain(SECRET);
  });

  it('minLevel 过滤低等级命中并记录 filteredOut；上下文加权对测试/注释降级、生产配置升级', async () => {
    const report = await sampleReport();
    const tokenFindings = report.findings.filter((finding) => finding.ruleId === 'github-token');
    expect(tokenFindings).toHaveLength(1);
    const finding = tokenFindings[0];
    const prodLocation = finding?.locations.find((location) => location.file === 'src/config.ts');
    const testLocation = finding?.locations.find(
      (location) => location.file === 'tests/example.test.ts',
    );
    expect(prodLocation).toBeDefined();
    expect(testLocation).toBeDefined();
    // 生产配置 +1（L4 封顶），测试/示例 -1。
    expect(finding?.level).toBe('L4');
    const phone = report.findings.find((f) => f.ruleId === 'cn-mobile');
    expect(phone?.locations[0]?.file).toBe('src/config.ts');
    expect(phone?.level).toBe('L3'); // L2 基础 + 生产代码 +1
    const filtered = await sampleReport({ minLevel: 'L4' });
    expect(filtered.summary.filteredOut).toBeGreaterThan(0);
    expect(filtered.findings.every((item) => item.level === 'L4')).toBe(true);
  });

  it('扫描默认不调用网络（fetch 一旦被调用即失败），LLM 复核默认关闭且开启后只发送脱敏载荷', async () => {
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (() => {
      fetchCalls += 1;
      throw new Error('scanner must not use network');
    }) as typeof fetch;
    try {
      const report = await sampleReport();
      expect(fetchCalls).toBe(0);
      expect(report.network.externalCalls).toBe(0);
      expect(report.network.llmReviewEnabled).toBe(false);
      expect(report.llmReview.enabled).toBe(false);
      expect(report.llmReview.performed).toBe(false);

      const payloads: unknown[] = [];
      const root = tempDir('bm-scan-llm-');
      writeFile(root, 'config.ts', `export const token = "${SECRET}";\n`);
      const withReview = await scanProject({
        root,
        config: { llmReview: { enabled: true } },
        showSecrets: true,
        llmReviewer: (payload) => {
          payloads.push(payload);
          return { summary: 'redacted-review-ok' };
        },
      });
      expect(fetchCalls).toBe(0);
      expect(withReview.llmReview.enabled).toBe(true);
      expect(withReview.llmReview.performed).toBe(true);
      expect(withReview.llmReview.summary).toBe('redacted-review-ok');
      expect(payloads).toHaveLength(1);
      const serialized = JSON.stringify(payloads[0]);
      expect(serialized).not.toContain(SECRET);
      expect(serialized).not.toContain('value');
      expect(serialized).toContain('github-token');
      expect(buildLlmReviewPayload(withReview)).toEqual(payloads[0]);

      const noReviewer = await scanProject({ root, config: { llmReview: { enabled: true } } });
      expect(noReviewer.llmReview.enabled).toBe(true);
      expect(noReviewer.llmReview.performed).toBe(false);
      expect(noReviewer.network.externalCalls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
