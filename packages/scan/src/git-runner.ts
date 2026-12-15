import { spawn, type ChildProcess } from 'node:child_process';
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface GitCommandInput {
  readonly args: readonly string[];
  readonly cwd: string;
  /** 写入子进程 stdin 的文本（用于 cat-file --batch / --batch-check）。 */
  readonly stdin?: string;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly signal?: AbortSignal;
}

export interface GitCommandResult {
  readonly exitCode: number | null;
  readonly stdout: Buffer;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly error?: string;
}

export type GitCommandRunner = (input: GitCommandInput) => Promise<GitCommandResult>;

const DEFAULT_GIT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/**
 * 默认 git 执行器：通过临时文件重定向 stdin/stdout/stderr（不用管道），
 * 在受限沙箱（禁止管道/命名管道）中同样可用；不访问网络（git 只跑本地对象库命令）。
 */
export function createDefaultGitRunner(): GitCommandRunner {
  return (input) =>
    new Promise<GitCommandResult>((resolve) => {
      let workDir: string;
      try {
        workDir = mkdtempSync(join(tmpdir(), 'bm-scan-git-'));
      } catch (error) {
        resolve({
          exitCode: null,
          stdout: Buffer.alloc(0),
          stderr: '',
          timedOut: false,
          error: `无法创建临时目录：${error instanceof Error ? error.message : String(error)}`,
        });
        return;
      }
      const stdoutPath = join(workDir, 'stdout.bin');
      const stderrPath = join(workDir, 'stderr.txt');
      const stdinPath = join(workDir, 'stdin.txt');
      const cleanup = (): void => {
        try {
          rmSync(workDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      };
      let stdinFd: number | undefined;
      let stdoutFd: number | undefined;
      let stderrFd: number | undefined;
      try {
        if (input.stdin !== undefined) writeFileSync(stdinPath, input.stdin, 'utf8');
        stdinFd = input.stdin === undefined ? undefined : openSync(stdinPath, 'r');
        stdoutFd = openSync(stdoutPath, 'w');
        stderrFd = openSync(stderrPath, 'w');
      } catch (error) {
        for (const fd of [stdinFd, stdoutFd, stderrFd]) {
          if (fd !== undefined) {
            try {
              closeSync(fd);
            } catch {
              // ignore
            }
          }
        }
        cleanup();
        resolve({
          exitCode: null,
          stdout: Buffer.alloc(0),
          stderr: '',
          timedOut: false,
          error: `无法准备 git 执行文件：${error instanceof Error ? error.message : String(error)}`,
        });
        return;
      }

      let settled = false;
      let timedOut = false;
      let aborted = false;
      let timer: NodeJS.Timeout | undefined;
      let child: ChildProcess | undefined;
      const finish = (exitCode: number | null, spawnError?: string): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        if (input.signal !== undefined) {
          input.signal.removeEventListener('abort', onAbort);
        }
        let stdout = Buffer.alloc(0);
        let stderr = '';
        let error = spawnError;
        try {
          const size = statSync(stdoutPath).size;
          const maxBytes = input.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
          if (size > maxBytes) {
            error =
              error ??
              `git 输出超过上限（${size} > ${maxBytes} 字节）：${input.args.slice(0, 2).join(' ')}`;
            stdout = readFileSync(stdoutPath).subarray(0, maxBytes);
          } else {
            stdout = readFileSync(stdoutPath);
          }
          stderr = readFileSync(stderrPath, 'utf8');
          if (stderr.length > 16_384) stderr = `${stderr.slice(0, 16_384)}\n[truncated]`;
        } catch (readError) {
          error =
            error ??
            `读取 git 输出失败：${readError instanceof Error ? readError.message : String(readError)}`;
        }
        cleanup();
        if (aborted && error === undefined) error = 'BM_SCAN_ABORTED';
        resolve({ exitCode, stdout, stderr, timedOut, ...(error === undefined ? {} : { error }) });
      };
      const onAbort = (): void => {
        aborted = true;
        try {
          child?.kill();
        } catch {
          // ignore
        }
      };

      try {
        child = spawn('git', [...input.args], {
          cwd: input.cwd,
          env: {
            ...process.env,
            GIT_TERMINAL_PROMPT: '0',
            GIT_OPTIONAL_LOCKS: '0',
            GCM_INTERACTIVE: 'never',
          },
          stdio: [stdinFd ?? 'ignore', stdoutFd, stderrFd],
          windowsHide: true,
          shell: false,
        });
      } catch (error) {
        finish(null, `无法启动 git：${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      for (const fd of [stdinFd, stdoutFd, stderrFd]) {
        if (fd !== undefined) {
          try {
            closeSync(fd);
          } catch {
            // ignore
          }
        }
      }
      const timeoutMs = input.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
      timer = setTimeout(() => {
        timedOut = true;
        try {
          child?.kill();
        } catch {
          // ignore
        }
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      if (input.signal !== undefined) {
        if (input.signal.aborted) onAbort();
        else input.signal.addEventListener('abort', onAbort, { once: true });
      }
      const spawned = child;
      if (spawned === undefined) {
        finish(null, '无法启动 git：未知错误');
        return;
      }
      spawned.on('error', (error: Error) => {
        finish(null, `无法启动 git：${error.message}`);
      });
      spawned.on('close', (code) => {
        finish(code);
      });
    });
}
