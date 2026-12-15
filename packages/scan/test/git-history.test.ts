import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultGitRunner, scanProject } from '../src/index.js';
import { cleanupTempRoots, tempDir, writeFile } from './helpers.js';

const TOKEN_A = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';
const TOKEN_B = 'ghp_zyxwvutsrqponmlkjihgfedcba0987654321';

afterEach(() => cleanupTempRoots());

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
  const runner = createDefaultGitRunner();
  const result = await runner({ cwd, args, timeoutMs: 30_000 });
  if (result.exitCode !== 0) {
    throw new Error(
      `git ${args.join(' ')} 失败：exit=${String(result.exitCode)} ${result.error ?? ''} ${result.stderr}`,
    );
  }
  return result.stdout.toString('utf8');
}

async function initRepo(root: string, branch = 'main'): Promise<void> {
  await runGit(root, ['init', '-q', '-b', branch]);
  await runGit(root, ['config', 'user.email', 'scan-test@example.invalid']);
  await runGit(root, ['config', 'user.name', 'bm-scan-test']);
}

describe('AC-S-2 git 历史流式扫描', () => {
  it('秘密已从 HEAD 删除但存在于历史：报告标为 history-only 并给出所在 commit', async () => {
    const root = tempDir('bm-scan-git-only-');
    await initRepo(root);
    writeFile(root, 'config.ts', `export const token = "${TOKEN_A}";\n`);
    await runGit(root, ['add', '.']);
    await runGit(root, ['commit', '-q', '-m', 'add token']);
    const introducedCommit = (await runGit(root, ['rev-parse', 'HEAD'])).trim();
    unlinkSync(join(root, 'config.ts'));
    await runGit(root, ['add', '-A']);
    await runGit(root, ['commit', '-q', '-m', 'remove token']);

    const report = await scanProject({ root, config: { history: true } });
    expect(report.status).toBe('completed');
    expect(report.git.requested).toBe(true);
    expect(report.git.available).toBe(true);
    expect(report.git.blobsScanned).toBeGreaterThanOrEqual(1);
    expect(report.git.headAvailable).toBe(true);
    expect(report.git.remoteRefs).toBe(false);

    const finding = report.findings.find((item) => item.ruleId === 'github-token');
    expect(finding).toBeDefined();
    expect(finding?.value).toBeUndefined();
    expect(finding?.locations.every((location) => location.source === 'git')).toBe(true);
    expect(finding?.history?.historyOnly).toBe(true);
    expect(finding?.history?.inHead).toBe(false);
    expect(finding?.history?.commits).toContain(introducedCommit);
    expect(finding?.history?.pushed).toBe('unknown');

    const markdown = (await import('../src/index.js')).renderScanReport(report, 'md');
    expect(markdown).toContain('history-only');
    expect(markdown).toContain(introducedCommit);
    expect(markdown).not.toContain(TOKEN_A);
  });

  it('仍在 HEAD 的秘密不是 history-only；工作树与历史命中合并为一条', async () => {
    const root = tempDir('bm-scan-git-head-');
    await initRepo(root);
    writeFile(root, 'src/current.ts', `export const token = "${TOKEN_B}";\n`);
    await runGit(root, ['add', '.']);
    await runGit(root, ['commit', '-q', '-m', 'add current token']);

    const report = await scanProject({ root, config: { history: true } });
    const finding = report.findings.find((item) => item.ruleId === 'github-token');
    expect(finding).toBeDefined();
    expect(finding?.history?.inHead).toBe(true);
    expect(finding?.history?.historyOnly).toBe(false);
    expect(finding?.locations.some((location) => location.source === 'working-tree')).toBe(true);
    expect(finding?.locations.some((location) => location.source === 'git')).toBe(true);
    expect(finding?.history?.commits.length).toBeGreaterThanOrEqual(1);
  });

  it('超出单 blob 上限与二进制 blob 记录为 skipped（不静默跳过）', async () => {
    const root = tempDir('bm-scan-git-skip-');
    await initRepo(root);
    writeFile(root, 'src/large.txt', `${'abcdefghij'.repeat(40)}\n`);
    writeFile(root, 'src/blob.bin', Buffer.from([0x00, 0x01, 0x00, 0x02, 0x03]));
    writeFile(root, 'src/ok.ts', 'export const n = 1;\n');
    await runGit(root, ['add', '.']);
    await runGit(root, ['commit', '-q', '-m', 'big, binary and small']);

    const report = await scanProject({
      root,
      config: { history: true, maxBlobBytes: 100 },
    });
    expect(report.git.available).toBe(true);
    expect(report.git.tooLargeSkipped).toBeGreaterThanOrEqual(1);
    expect(report.git.binarySkipped).toBeGreaterThanOrEqual(1);
    expect(
      report.skipped.some(
        (item) =>
          item.source === 'git' && item.reason === 'too-large' && item.path === 'src/large.txt',
      ),
    ).toBe(true);
    expect(
      report.skipped.some(
        (item) => item.source === 'git' && item.reason === 'binary' && item.path === 'src/blob.bin',
      ),
    ).toBe(true);
  });

  it('非 git 目录请求历史时不失败：工作树结果仍有效并说明历史不可用', async () => {
    const root = tempDir('bm-scan-not-git-');
    writeFile(root, 'config.ts', `export const token = "${TOKEN_A}";\n`);
    const report = await scanProject({ root, config: { history: true } });
    expect(report.status).toBe('completed');
    expect(report.git.requested).toBe(true);
    expect(report.git.available).toBe(false);
    expect(report.git.reason).toContain('git');
    expect(report.findings.some((item) => item.ruleId === 'github-token')).toBe(true);
  });

  it('git 历史扫描：取消/中断后返回 cancelled 部分报告', async () => {
    const root = tempDir('bm-scan-git-cancel-');
    await initRepo(root);
    writeFile(root, 'config.ts', `export const token = "${TOKEN_A}";\n`);
    await runGit(root, ['add', '.']);
    await runGit(root, ['commit', '-q', '-m', 'add token']);
    // 用一个在 git 阶段就中止的 signal：progress 第一次出现 git 阶段即中止。
    const controller = new AbortController();
    const report = await scanProject({
      root,
      config: { history: true },
      signal: controller.signal,
      onProgress: (progress) => {
        if (progress.phase === 'git') controller.abort();
      },
    });
    expect(report.status).toBe('cancelled');
    expect(report.interrupted).toBe(true);
  });

  it('远端跟踪引用存在时给出 pushed 状态（本地离线比对，不联网）', async () => {
    const root = tempDir('bm-scan-git-remote-');
    await initRepo(root);
    writeFile(root, 'config.ts', `export const token = "${TOKEN_A}";\n`);
    await runGit(root, ['add', '.']);
    await runGit(root, ['commit', '-q', '-m', 'add token']);
    const commit = (await runGit(root, ['rev-parse', 'HEAD'])).trim();
    await runGit(root, ['update-ref', 'refs/remotes/origin/main', commit]);
    const report = await scanProject({ root, config: { history: true } });
    expect(report.git.remoteRefs).toBe(true);
    const finding = report.findings.find((item) => item.ruleId === 'github-token');
    expect(finding?.history?.pushed).toBe('pushed');
  });
});
