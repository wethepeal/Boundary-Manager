import { GUARD_EXEC } from './levels.js';

/**
 * 与 shell / 通用脚本运行时等价的入口：登记它们等于放开任意执行（DEC-6 注 3）。
 * 这类条目必须二次确认，并在证据包 declaration 中显眼列出。
 */
const SHELL_OR_RUNTIME_NAMES: ReadonlySet<string> = new Set([
  'cmd',
  'cmd.exe',
  'powershell',
  'powershell.exe',
  'pwsh',
  'pwsh.exe',
  'bash',
  'bash.exe',
  'sh',
  'sh.exe',
  'wsl',
  'wsl.exe',
  'node',
  'node.exe',
  'nodejs',
  'nodejs.exe',
  'npm',
  'npm.cmd',
  'npx',
  'npx.cmd',
  'pnpm',
  'pnpm.cmd',
  'yarn',
  'yarn.cmd',
  'python',
  'python.exe',
  'python3',
  'python3.exe',
  'py',
  'py.exe',
  'deno',
  'deno.exe',
  'bun',
  'bun.exe',
  'dsh',
  'dsh.exe',
]);

export function executableBasename(exePath: string): string {
  const normalized = exePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const last = normalized.slice(normalized.lastIndexOf('/') + 1);
  return last;
}

/** 判断可执行文件是否是 shell 或脚本运行时（注册即等价于任意执行）。 */
export function isShellExecutable(exePath: string): boolean {
  return SHELL_OR_RUNTIME_NAMES.has(executableBasename(exePath).toLowerCase());
}

export function isExecPermission(level: number): boolean {
  return (level & GUARD_EXEC) !== 0;
}
