/**
 * 命令注册表（**追加式共享文件**，见 docs/WORKSTREAMS.md §3）。
 * 只允许在文件末尾追加「import + commands.push(...)」；不要重排、改写或删除已有项。
 * 命令实现放在 apps/cli/src/commands/<feature>.ts，由该功能的 workstream 拥有。
 */
export interface CliCommand {
  readonly name: string;
  readonly describe: string;
  /** 返回进程退出码。 */
  run(argv: readonly string[]): Promise<number> | number;
}

export const commands: CliCommand[] = [];

// [追加式] 下方只允许在文件末尾继续追加 import 与 commands.push(...)
import { auditCommand } from './audit.js';
import { evidenceCommand } from './evidence.js';
commands.push(auditCommand, evidenceCommand);
import { buildCommand } from './build.js';
commands.push(buildCommand);
import { studioCommand } from './studio.js';
commands.push(studioCommand);
import { netCommand } from './net.js';
commands.push(netCommand);
import { appCommand } from './app.js';
commands.push(appCommand);
import { secretCommand } from './secret.js';
import { twofaCommand } from './twofa.js';
commands.push(secretCommand, twofaCommand);
import { scanCommand } from './scan.js';
commands.push(scanCommand);
import { doctorCommand } from './doctor.js';
commands.push(doctorCommand);
