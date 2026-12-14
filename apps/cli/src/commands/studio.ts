import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CliCommand } from './index.js';

/** 从本包编译产物路径定位仓库根（apps/cli/dist/commands → 仓库根）。 */
function locateStudioServer(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(here, '..', '..', '..', '..');
  return join(repoRoot, 'apps', 'studio', 'server.mjs');
}

async function runStudio(argv: readonly string[]): Promise<number> {
  const serverPath = locateStudioServer();
  if (!existsSync(serverPath)) {
    console.error(`bm studio: 未找到 Studio 入口：${serverPath}`);
    console.error('bm studio: 请先在仓库根目录执行 npm run build，并确认 bm 来自本仓库构建。');
    return 1;
  }
  const child = spawn(process.execPath, [serverPath, ...argv], {
    stdio: 'inherit',
  });
  return await new Promise<number>((resolveExit) => {
    let settled = false;
    const onSigint = (): void => {
      // Windows 控制台的 Ctrl+C 会同时送达子进程；先略等它优雅退出，仍在运行再转发。
      const timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill('SIGINT');
          } catch {
            // ignore
          }
        }
      }, 300);
      timer.unref();
    };
    const onSigterm = (): void => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    };
    const finish = (code: number): void => {
      if (settled) return;
      settled = true;
      process.off('SIGINT', onSigint);
      process.off('SIGTERM', onSigterm);
      resolveExit(code);
    };
    process.on('SIGINT', onSigint);
    process.on('SIGTERM', onSigterm);
    child.once('error', (error) => {
      console.error(`bm studio: 无法启动 Studio：${error.message}`);
      finish(1);
    });
    child.once('exit', (code, signal) => {
      finish(signal === null ? (code ?? 0) : 1);
    });
  });
}

export const studioCommand: CliCommand = {
  name: 'studio',
  describe: '启动本地 Studio 网页（参数转发给 apps/studio/server.mjs）',
  run(argv: readonly string[]): Promise<number> {
    return runStudio(argv);
  },
};
