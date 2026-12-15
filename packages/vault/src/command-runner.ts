import { spawn } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VaultError } from './types.js';

export interface InjectedCommandInput {
  readonly command: string;
  readonly args: readonly string[];
  readonly envVar: string;
  readonly secretValue: string;
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly maxOutputChars?: number;
}

export interface InjectedCommandResult {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
}

export type CommandRunner = (input: InjectedCommandInput) => Promise<InjectedCommandResult>;

const ENV_VAR_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_CHARS = 8_192;

export function defaultEnvVarFor(name: string): string {
  const sanitized = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `BM_SECRET_${sanitized === '' ? 'VALUE' : sanitized}`.slice(0, 64);
}

export function redactSecretOutput(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of secrets) {
    if (secret === '') continue;
    result = result.split(secret).join('[redacted:secret]');
    try {
      const encoded = Buffer.from(secret, 'utf8').toString('base64');
      if (encoded.length >= 8) result = result.split(encoded).join('[redacted:secret]');
    } catch {
      // ignore
    }
  }
  result = result.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    '[redacted:private-key]',
  );
  result = result.replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '[redacted:aws-access-key]');
  result = result.replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[redacted:github-token]');
  result = result.replace(
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    '[redacted:jwt]',
  );
  result = result.replace(
    /\bBearer\s+[A-Za-z0-9._~+/-]{20,}={0,2}/g,
    'Bearer [redacted:bearer-token]',
  );
  return result;
}

function truncate(
  text: string,
  maxChars: number,
): { readonly text: string; readonly truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: `${text.slice(0, maxChars)}\n[truncated]`, truncated: true };
}

function readOutputFile(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

/**
 * 注入式执行：子进程 env 注入明文，stdout/stderr 落到临时文件（不使用管道，避免死锁），
 * 结束后统一脱敏再返回；明文不进入日志/审计/返回值。
 */
export const runInjectedCommand: CommandRunner = (input) =>
  new Promise<InjectedCommandResult>((resolve, reject) => {
    const command = typeof input.command === 'string' ? input.command.trim() : '';
    if (command === '' || command.includes('\0')) {
      reject(new VaultError('BM_SECRET_INVALID_COMMAND', 'command 不能为空或包含非法字符', 400));
      return;
    }
    if (!ENV_VAR_PATTERN.test(input.envVar)) {
      reject(new VaultError('BM_SECRET_INVALID_ENV_VAR', 'envVar 必须是合法环境变量名', 400));
      return;
    }
    const args = Array.isArray(input.args) ? input.args.map((item) => String(item)) : [];
    if (args.some((item) => item.includes('\0'))) {
      reject(new VaultError('BM_SECRET_INVALID_ARGS', 'args 不能包含非法字符', 400));
      return;
    }
    const timeoutMs = Math.min(
      Math.max(100, Math.floor(input.timeoutMs ?? DEFAULT_TIMEOUT_MS)),
      MAX_TIMEOUT_MS,
    );
    const maxOutputChars = Math.max(
      256,
      Math.floor(input.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS),
    );
    const workDir = mkdtempSync(join(tmpdir(), 'bm-secret-use-'));
    const stdoutPath = join(workDir, 'stdout.txt');
    const stderrPath = join(workDir, 'stderr.txt');
    let stdoutFd: number | undefined;
    let stderrFd: number | undefined;
    try {
      stdoutFd = openSync(stdoutPath, 'w');
      stderrFd = openSync(stderrPath, 'w');
    } catch (error) {
      try {
        rmSync(workDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      reject(error);
      return;
    }
    const startedAt = Date.now();
    let settled = false;
    let timedOut = false;
    const child = spawn(command, args, {
      cwd: input.cwd,
      env: { ...process.env, [input.envVar]: input.secretValue },
      stdio: ['ignore', stdoutFd, stderrFd],
      windowsHide: true,
      shell: false,
    });
    try {
      if (stdoutFd !== undefined) closeSync(stdoutFd);
      if (stderrFd !== undefined) closeSync(stderrFd);
    } catch {
      // ignore
    }
    const cleanup = (): void => {
      try {
        rmSync(workDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    };
    const finish = (exitCode: number | null, signal: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const durationMs = Date.now() - startedAt;
      const rawStdout = redactSecretOutput(readOutputFile(stdoutPath), [input.secretValue]);
      const rawStderr = redactSecretOutput(readOutputFile(stderrPath), [input.secretValue]);
      const out = truncate(rawStdout, maxOutputChars);
      const err = truncate(rawStderr, maxOutputChars);
      cleanup();
      resolve({
        exitCode,
        signal,
        timedOut,
        durationMs,
        stdout: out.text,
        stderr: err.text,
        truncated: out.truncated || err.truncated,
      });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 1000).unref();
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      reject(
        new VaultError(
          'BM_SECRET_COMMAND_FAILED',
          `无法启动命令（${command}）：${error.message}`,
          500,
        ),
      );
    });
    child.once('close', (code, signal) => finish(code, signal));
  });
