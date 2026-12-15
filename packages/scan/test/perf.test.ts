import { spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scanProject } from '../src/index.js';
import { cleanupTempRoots, tempDir, writeFile } from './helpers.js';

afterEach(() => cleanupTempRoots());

function buildLargeSource(lineCount: number): string {
  const lines: string[] = [];
  for (let index = 0; index < lineCount; index += 1) {
    if (index % 10000 === 0) {
      lines.push(`export const marker_${index} = "documentation line without secrets";`);
    } else {
      lines.push(
        `export function handler_${index}(input: string): string { return \`value-\${${index}}-\${input.length}\`; }`,
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

interface IsolatedResult {
  readonly elapsedMs: number;
  readonly rssBefore: number;
  readonly rssAfter: number;
  readonly linesScanned: number;
  readonly total: number;
  readonly status: string;
}

/**
 * 在独立 Node 子进程里跑扫描以测量真实进程 RSS（vitest 多文件并行时同一进程 RSS 不可比）。
 * 使用临时文件重定向 stdio（不用管道），与仓库沙箱兼容。
 */
function runIsolatedScan(root: string): Promise<IsolatedResult> {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  const scanEntry = pathToFileURL(join(repoRoot, 'packages/scan/dist/index.js')).href;
  const work = tempDir('bm-scan-perf-child-');
  const scriptPath = join(work, 'runner.mjs');
  const outPath = join(work, 'out.json');
  const errPath = join(work, 'err.txt');
  writeFileSync(
    scriptPath,
    `import { scanProject } from ${JSON.stringify(scanEntry)};
const root = process.argv[2];
const rssBefore = process.memoryUsage().rss;
const startedAt = Date.now();
const report = await scanProject({ root, config: { maxFileBytes: 32 * 1024 * 1024 } });
const elapsedMs = Date.now() - startedAt;
const rssAfter = process.memoryUsage().rss;
process.stdout.write(JSON.stringify({
  elapsedMs,
  rssBefore,
  rssAfter,
  linesScanned: report.summary.linesScanned,
  total: report.summary.total,
  status: report.status,
}));
`,
    'utf8',
  );
  return new Promise<IsolatedResult>((resolveResult, reject) => {
    let outFd: number | undefined;
    let errFd: number | undefined;
    try {
      outFd = openSync(outPath, 'w');
      errFd = openSync(errPath, 'w');
    } catch (error) {
      reject(error);
      return;
    }
    const child = spawn(process.execPath, [scriptPath, root], {
      cwd: repoRoot,
      stdio: ['ignore', outFd, errFd],
      windowsHide: true,
      shell: false,
    });
    try {
      if (outFd !== undefined) closeSync(outFd);
      if (errFd !== undefined) closeSync(errFd);
    } catch {
      // ignore
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // ignore
      }
    }, 120_000);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(
          new Error(
            `隔离扫描子进程失败（exit=${String(code)}）：${readFileSync(errPath, 'utf8').slice(0, 2000)}`,
          ),
        );
        return;
      }
      try {
        const parsed = JSON.parse(readFileSync(outPath, 'utf8')) as IsolatedResult;
        resolveResult(parsed);
      } catch (error) {
        reject(error);
      }
    });
  });
}

describe('AC-S-3 性能与中断', () => {
  it('10 万行仓库扫描 < 60s，内存 < 500MB（独立进程测量），进度可中断', async () => {
    const root = tempDir('bm-scan-perf-');
    const lineCount = 100_000;
    writeFile(root, 'src/large-source.ts', buildLargeSource(lineCount));

    const progressPhases = new Set<string>();
    const startedAt = Date.now();
    const report = await scanProject({
      root,
      config: { maxFileBytes: 32 * 1024 * 1024 },
      onProgress: (progress) => {
        progressPhases.add(progress.phase);
      },
    });
    const elapsedMs = Date.now() - startedAt;
    expect(report.status).toBe('completed');
    expect(report.summary.linesScanned).toBe(lineCount);
    expect(elapsedMs).toBeLessThan(60_000);
    expect(progressPhases.has('collect')).toBe(true);
    expect(progressPhases.has('scan')).toBe(true);
    expect(progressPhases.has('done')).toBe(true);

    const isolated = await runIsolatedScan(root);
    console.log(
      `[AC-S-3] 100k lines isolated: ${isolated.elapsedMs}ms, rss ${(isolated.rssAfter / 1024 / 1024).toFixed(1)}MB (before ${(isolated.rssBefore / 1024 / 1024).toFixed(1)}MB), lines=${isolated.linesScanned}`,
    );
    expect(isolated.status).toBe('completed');
    expect(isolated.linesScanned).toBe(lineCount);
    expect(isolated.elapsedMs).toBeLessThan(60_000);
    expect(isolated.rssAfter).toBeLessThan(500 * 1024 * 1024);

    // 可中断：在大文件扫描中途 abort，返回 cancelled 部分报告（不卡死、不抛错）。
    const controller = new AbortController();
    let abortedAtLine = 0;
    const cancelRoot = tempDir('bm-scan-cancel-');
    writeFile(cancelRoot, 'src/large-source.ts', buildLargeSource(lineCount));
    const cancelStarted = Date.now();
    const partial = await scanProject({
      root: cancelRoot,
      config: { maxFileBytes: 32 * 1024 * 1024 },
      signal: controller.signal,
      onProgress: (progress) => {
        if (progress.phase === 'scan' && progress.linesScanned > 0 && !controller.signal.aborted) {
          abortedAtLine = progress.linesScanned;
          controller.abort();
        }
      },
    });
    const cancelElapsed = Date.now() - cancelStarted;
    expect(partial.status).toBe('cancelled');
    expect(partial.interrupted).toBe(true);
    expect(abortedAtLine).toBeGreaterThan(0);
    expect(abortedAtLine).toBeLessThan(lineCount);
    expect(partial.summary.linesScanned).toBeLessThan(lineCount);
    expect(cancelElapsed).toBeLessThan(60_000);
  }, 180_000);
});
