import { afterEach, describe, expect, it } from 'vitest';
import {
  compileGlobMatcher,
  detectEntropyInLine,
  matchGlobPattern,
  normalizeScanPolicy,
  shannonEntropy,
  validateScanPolicy,
} from '../src/index.js';
import { cleanupTempRoots, tempDir, writeFile } from './helpers.js';
import { scanProject } from '../src/index.js';

afterEach(() => cleanupTempRoots());

describe('scan 配置校验（黑/白名单理由等）', () => {
  it('黑名单排除项缺少 reason 被拒绝；白名单模式必须提供 include', () => {
    const issues = validateScanPolicy({
      mode: 'blacklist',
      exclude: [{ path: 'dist/' }],
      excludedRules: [{ id: 'private-ip' }],
    });
    expect(issues.map((issue) => issue.code)).toContain('BM_SCAN_EXCLUSION_REASON_REQUIRED');
    expect(issues.map((issue) => issue.path)).toContain('scan.exclude[0].reason');
    expect(issues.map((issue) => issue.path)).toContain('scan.excludedRules[0].reason');

    const whitelistIssues = validateScanPolicy({ mode: 'whitelist' });
    expect(whitelistIssues.map((issue) => issue.code)).toContain('BM_SCAN_WHITELIST_EMPTY');

    const okWhitelist = validateScanPolicy({ mode: 'whitelist', include: ['src/**'] });
    expect(okWhitelist).toEqual([]);
  });

  it('自定义规则校验：正则编译失败、重复 id、flag 非法都要报字段级错误', () => {
    const issues = validateScanPolicy({
      rules: {
        custom: [
          { id: 'dup', name: 'a', type: 'regex', pattern: '(' },
          { id: 'dup', name: 'b', type: 'keyword', pattern: 'x' },
          { id: 'badflag', name: 'c', type: 'regex', pattern: 'x', flags: 'g' },
        ],
      },
    });
    expect(issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        'BM_SCAN_INVALID_REGEX',
        'BM_SCAN_DUPLICATE_RULE_ID',
        'BM_SCAN_INVALID_RULE',
      ]),
    );
  });

  it('默认值与边界：entropyThreshold 4.0、maxBlobBytes 1MB、minLevel L0、llmReview 默认关闭', () => {
    const resolved = normalizeScanPolicy(undefined);
    expect(resolved.mode).toBe('blacklist');
    expect(resolved.entropyThreshold).toBe(4.0);
    expect(resolved.entropyEnabled).toBe(true);
    expect(resolved.maxBlobBytes).toBe(1024 * 1024);
    expect(resolved.maxFileBytes).toBe(4 * 1024 * 1024);
    expect(resolved.minLevel).toBe('L0');
    expect(resolved.history).toBe(false);
    expect(resolved.llmReviewEnabled).toBe(false);
    expect(validateScanPolicy({ entropyThreshold: 99 }).map((issue) => issue.path)).toContain(
      'scan.entropyThreshold',
    );
  });
});

describe('glob 白/黑名单匹配', () => {
  it('支持无斜杠按文件名/目录名匹配、目录前缀、** 与 *', () => {
    expect(matchGlobPattern('*.pem', 'certs/server.pem')).toBe(true);
    expect(matchGlobPattern('*.pem', 'certs/server.pem.bak')).toBe(false);
    expect(matchGlobPattern('node_modules/', 'node_modules/pkg/index.js')).toBe(true);
    expect(matchGlobPattern('node_modules', 'a/node_modules/pkg/index.js')).toBe(true);
    expect(matchGlobPattern('src/**', 'src/a/b/c.ts')).toBe(true);
    expect(matchGlobPattern('src/**/*.test.ts', 'src/a/b.test.ts')).toBe(true);
    expect(matchGlobPattern('src/**/*.test.ts', 'src/b.test.ts')).toBe(true);
    expect(matchGlobPattern('config/prod.env', 'config/prod.env')).toBe(true);
    expect(matchGlobPattern('config/prod.env', 'config/prod.env.local')).toBe(false);
    expect(compileGlobMatcher([]).matches('a.ts')).toBe(false);
  });
});

describe('熵检测', () => {
  it('Shannon 熵计算与 base64 高熵检测（默认阈值 4.0）', () => {
    expect(shannonEntropy('aaaaaaaa')).toBe(0);
    expect(shannonEntropy('abcd')).toBe(2);
    const token = 'mN4pQ8rT2vW7xY9zA3bC6dE1fG5hJ0kL';
    expect(shannonEntropy(token)).toBeGreaterThan(4);
    const hits = detectEntropyInLine(`const x = "${token}";`, { threshold: 4.0 });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.kind).toBe('base64');
    expect(hits[0]?.token).toBe(token);
    // 低于默认长度 20 不检测
    expect(detectEntropyInLine('const x = "mN4pQ8rT2vW7xY9";', { threshold: 4.0 })).toEqual([]);
    // 阈值可调：调高后不命中
    expect(detectEntropyInLine(`const x = "${token}";`, { threshold: 5.9 })).toEqual([]);
    // 仅有字母（无数字）不命中，避免长标识符误报
    expect(
      detectEntropyInLine('const longIdentifierWithoutDigitsAtAll = 1;', { threshold: 3.0 }),
    ).toEqual([]);
  });

  it('排除 UUID、标准长度 hash 常量、CSS 色值与 data:image base64', () => {
    expect(
      detectEntropyInLine('id = "123e4567-e89b-12d3-a456-426614174000"', { threshold: 3.0 }),
    ).toEqual([]);
    expect(
      detectEntropyInLine(
        'hash = e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        {
          threshold: 3.0,
        },
      ),
    ).toEqual([]);
    expect(detectEntropyInLine('color: #a1b2c3;', { threshold: 2.0 })).toEqual([]);
    expect(
      detectEntropyInLine(
        'img = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="',
        { threshold: 3.0 },
      ),
    ).toEqual([]);
  });

  it('hex 高熵串默认按 threshold-1 判定（hex 字母表上限 4 bits/char），且 40/64 位摘要被排除', () => {
    const hexToken = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';
    // 64 位是 sha256 摘要长度，应排除
    expect(detectEntropyInLine(`digest = ${hexToken}`, { threshold: 4.0 })).toEqual([]);
    const nonDigestHex = 'a3f9c2e7b1d45f80a6c9e2d7b4f10a83c5e9d2f7b6c1e8d3';
    const hits = detectEntropyInLine(`blob = ${nonDigestHex}`, { threshold: 4.0 });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.kind).toBe('hex');
    // hash 上下文中的 hex 串被排除
    expect(detectEntropyInLine(`sha256: ${nonDigestHex}`, { threshold: 4.0 })).toEqual([]);
  });

  it('扫描引擎层面：entropyEnabled=false 或调高阈值后不再报高熵命中', async () => {
    const root = tempDir('bm-scan-entropy-');
    const token = 'mN4pQ8rT2vW7xY9zA3bC6dE1fG5hJ0kL';
    writeFile(root, 'blob.txt', `const value = "${token}";\n`);
    const disabled = await scanProject({ root, config: { entropyEnabled: false } });
    expect(disabled.findings.filter((finding) => finding.category === 'entropy')).toEqual([]);
    const highThreshold = await scanProject({ root, config: { entropyThreshold: 5.9 } });
    expect(highThreshold.findings.filter((finding) => finding.category === 'entropy')).toEqual([]);
    const enabled = await scanProject({ root, config: { entropyThreshold: 4.0 } });
    const hit = enabled.findings.find((finding) => finding.category === 'entropy');
    expect(hit?.ruleId).toBe('entropy-base64');
  });
});
