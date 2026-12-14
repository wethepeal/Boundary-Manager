/**
 * 命令注册表（**追加式共享文件**，见 docs/WORKSTREAMS.md §3）。
 * 只允许在数组末尾追加一项；不要重排、改写或删除已有项。
 * 命令实现放在 apps/cli/src/commands/<feature>.ts，由该功能的 workstream 拥有。
 */
export interface CliCommand {
  readonly name: string;
  readonly describe: string;
  /** 返回进程退出码。 */
  run(argv: readonly string[]): Promise<number> | number;
}

export const commands: readonly CliCommand[] = [];
