import { afterEach, describe, expect, it } from 'vitest';
import { scanProject } from '../src/index.js';
import {
  BENIGN_LINE_COUNT,
  buildBenignLines,
  cleanupTempRoots,
  tempDir,
  writeFile,
} from './helpers.js';

/**
 * AC-S-1：20 个真/假阳性样本集（含已知测试向量）。
 * 所有值均为公开文档/常见测试向量或明显伪造的合成值，不是真实凭证。
 */
const TRUE_SAMPLES: readonly { readonly line: string; readonly ruleId: string }[] = [
  { line: 'aws_access_key_id = AKIAIOSFODNN7EXAMPLE', ruleId: 'aws-access-key-id' },
  {
    line: 'aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    ruleId: 'aws-secret-access-key',
  },
  { line: 'gcp_api = AIzaSyA1234567890abcdefghijklmnopqrstuv', ruleId: 'gcp-api-key' },
  {
    line: 'AccountKey=abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN0123456789==',
    ruleId: 'azure-storage-account-key',
  },
  {
    line: 'https://acct.blob.core.windows.net/c?sv=2022-11-02&ss=b&srt=sco&sp=rwdlac&sig=abcdefghijklmnopqrstuvwxyz0123456789%2F',
    ruleId: 'azure-sas-token',
  },
  { line: 'ghp_abcdefghijklmnopqrstuvwxyz1234567890', ruleId: 'github-token' },
  { line: 'glpat-abcdefghijklmnopqrstuvwx', ruleId: 'gitlab-token' },
  {
    line: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
    ruleId: 'jwt',
  },
  { line: '-----BEGIN OPENSSH PRIVATE KEY-----', ruleId: 'private-key-block' },
  {
    line: 'postgres://admin:Sup3rS3cret!@db.prod.example:5432/app',
    ruleId: 'database-dsn',
  },
  { line: 'SMTP_PASSWORD=Sup3rS3cretMail', ruleId: 'smtp-password' },
  {
    line: 'api_key = "kJ8mQz2vR7xN4pW9sT1yU6iO3aS5dF0g"',
    ruleId: 'generic-secret-assignment',
  },
  { line: 'id_card = 11010519491231002X', ruleId: 'cn-id-card' },
  { line: 'contact = 13800138000', ruleId: 'cn-mobile' },
  { line: 'card = 4111111111111111', ruleId: 'bank-card' },
  { line: '地址：北京市朝阳区建国路88号', ruleId: 'cn-address' },
  { line: 'host = 192.168.1.10', ruleId: 'private-ip' },
  { line: 'db.corp.internal', ruleId: 'internal-domain' },
  { line: 'project = "ACME-CONFIDENTIAL"', ruleId: 'custom-1' },
  {
    line: 'const random_blob = "mN4pQ8rT2vW7xY9zA3bC6dE1fG5hJ0kL";',
    ruleId: 'entropy-base64',
  },
];

afterEach(() => cleanupTempRoots());

describe('AC-S-1 规则包 v1 真/假阳性样本集', () => {
  it('20 个已知测试向量/合成真阳性召回 100%，1600 行良性样本假阳性 0（≤ 2 条/千行）', async () => {
    const root = tempDir('bm-scan-ac-s1-');
    const sampleLines = TRUE_SAMPLES.map((sample) => sample.line);
    writeFile(root, 'secrets-samples.ts', `${sampleLines.join('\n')}\n`);
    writeFile(root, 'benign-code.ts', `${buildBenignLines().join('\n')}\n`);

    const report = await scanProject({
      root,
      config: {
        rules: {
          custom: [
            {
              id: 'custom-1',
              name: '项目代号',
              type: 'keyword',
              pattern: 'ACME-CONFIDENTIAL',
              level: 'L2',
            },
          ],
        },
        entropyThreshold: 4.0,
      },
    });

    const sampleFindings = report.findings.filter((finding) =>
      finding.locations.some((location) => location.file === 'secrets-samples.ts'),
    );
    const benignFindings = report.findings.filter((finding) =>
      finding.locations.some((location) => location.file === 'benign-code.ts'),
    );

    let recalled = 0;
    for (let index = 0; index < TRUE_SAMPLES.length; index += 1) {
      const sample = TRUE_SAMPLES[index];
      if (sample === undefined) continue;
      const lineNo = index + 1;
      const found = sampleFindings.some(
        (finding) =>
          finding.ruleId === sample.ruleId &&
          finding.locations.some(
            (location) => location.file === 'secrets-samples.ts' && location.line === lineNo,
          ),
      );
      if (found) recalled += 1;
      else console.error('未召回样本', lineNo, sample.ruleId, sample.line);
    }
    expect(recalled).toBe(TRUE_SAMPLES.length);
    expect(recalled / TRUE_SAMPLES.length).toBe(1);

    // 假阳性：≤ 2 条/千行。
    const allowedFalsePositives = Math.floor((BENIGN_LINE_COUNT / 1000) * 2);
    expect(benignFindings.length).toBeLessThanOrEqual(allowedFalsePositives);
    expect(benignFindings.map((finding) => finding.ruleId)).toEqual([]);

    // 已知测试向量断言：AWS 文档示例键与秘钥仍应命中（不受占位符过滤影响）。
    const awsId = sampleFindings.find((finding) => finding.ruleId === 'aws-access-key-id');
    const awsSecret = sampleFindings.find((finding) => finding.ruleId === 'aws-secret-access-key');
    expect(awsId?.locations[0]?.line).toBe(1);
    expect(awsSecret?.locations[0]?.line).toBe(2);
    expect(report.showSecrets).toBe(false);
    expect(report.findings.every((finding) => finding.value === undefined)).toBe(true);
  });

  it('确定性去重：同一秘密多处出现合并为一条并记录 fingerprint 与 occurrenceCount', async () => {
    const root = tempDir('bm-scan-dedupe-');
    const token = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';
    writeFile(root, 'a.ts', `const a = "${token}";\n`);
    writeFile(root, 'nested/b.ts', `const b = "${token}";\nconst c = "${token}";\n`);
    const report = await scanProject({ root });
    const findings = report.findings.filter((finding) => finding.ruleId === 'github-token');
    expect(findings).toHaveLength(1);
    const finding = findings[0];
    expect(finding?.occurrenceCount).toBe(3);
    expect(finding?.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(finding?.locations.map((location) => location.file).sort()).toEqual([
      'a.ts',
      'nested/b.ts',
      'nested/b.ts',
    ]);
  });
});
