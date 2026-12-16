import type { AdapterId } from './platform.js';
import type { AdapterContractVersion } from './version.js';

/**
 * 可审阅安装计划（C-P2-03 / 计划 §17.4）：
 * 适配器只声明计划，真正执行由平台 InstallDriver 完成；计划必须可审阅、
 * 标明目标路径/会改哪些文件/备份与回滚点，不含密钥/真实凭据。
 */
export type InstallOperation =
  | {
      readonly kind: 'ensureDirectory';
      readonly path: string;
      readonly mode?: number;
    }
  | {
      readonly kind: 'writeFile';
      readonly path: string;
      readonly content: string;
      readonly mode?: number;
    }
  | {
      readonly kind: 'deleteFile';
      readonly path: string;
      /** 只应删除内容哈希匹配（或由本次安装创建）的文件。 */
      readonly expectedSha256?: string;
    }
  | {
      readonly kind: 'runCommand';
      /** argv 数组，不经 shell 拼接；不得包含 token/密钥等真实凭据。 */
      readonly argv: readonly string[];
      readonly cwd?: string;
      readonly env?: Readonly<Record<string, string>>;
      readonly timeoutMs?: number;
    };

export interface InstallBackupEntry {
  readonly path: string;
  readonly reason?: string;
}

export interface InstallPlan {
  readonly adapterId: AdapterId;
  readonly surface: string;
  readonly productVersion?: string;
  readonly contractVersion: AdapterContractVersion;
  readonly profileRoot: string;
  readonly operations: readonly InstallOperation[];
  readonly backupPaths: readonly InstallBackupEntry[];
  readonly rollbackSteps: readonly string[];
  readonly reviewNotes?: readonly string[];
}
