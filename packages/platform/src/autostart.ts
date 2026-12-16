export type AutostartMechanism = 'windows-startup' | 'systemd-user' | 'xdg-autostart' | 'none';

export interface AutostartTarget {
  readonly entryName: string;
  /** 绝对路径的 argv，不经 shell；不得包含 token/密钥。 */
  readonly exec: readonly string[];
  readonly dataDir?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly workingDirectory?: string;
  readonly preferred?: AutostartMechanism;
}

export interface AutostartStatus {
  readonly installed: boolean;
  readonly mechanism: AutostartMechanism;
  readonly targetPath?: string;
  /** 仅当条目由本安装创建（标记/哈希匹配）时为 true。 */
  readonly owned: boolean;
  readonly detail?: string;
}

export interface AutostartPlan {
  readonly mechanism: AutostartMechanism;
  readonly targetPath: string;
  readonly filePaths: readonly string[];
  /** argv 数组（如 systemctl --user ...），不经 shell。 */
  readonly commands: readonly (readonly string[])[];
  readonly backupPaths: readonly string[];
  readonly rollbackSteps: readonly string[];
  readonly notes?: readonly string[];
}

export interface AutostartBackup {
  readonly path: string;
  readonly backupPath: string;
}

export interface AutostartOperationResult {
  readonly ok: boolean;
  readonly mechanism: AutostartMechanism;
  readonly installed: boolean;
  readonly targetPath?: string;
  readonly changedPaths?: readonly string[];
  readonly backups?: readonly AutostartBackup[];
  readonly error?: string;
  readonly code?: string;
}

/**
 * 登录自启驱动（计划 §19.8）：安装/检查/移除/回滚；只拥有自己创建的文件，
 * 不覆盖异主条目、不请求 root；Windows 保留 v1 Startup 行为（由 W11 实现）。
 */
export interface AutostartDriver {
  readonly id: string;
  detectMechanism(): Promise<AutostartMechanism>;
  inspect(target: AutostartTarget): Promise<AutostartStatus>;
  planInstall(target: AutostartTarget): Promise<AutostartPlan>;
  install(target: AutostartTarget): Promise<AutostartOperationResult>;
  remove(target: AutostartTarget): Promise<AutostartOperationResult>;
  rollback(
    target: AutostartTarget,
    backups?: readonly AutostartBackup[],
  ): Promise<AutostartOperationResult>;
}
