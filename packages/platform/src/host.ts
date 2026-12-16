export type HostPlatform = 'win32' | 'linux';

/** portable = 显式 --data-dir/BM_DATA_DIR 的单根便携布局。 */
export type HostPathLayout = 'windows' | 'xdg' | 'portable';

export type HostPathKind = 'config' | 'data' | 'state' | 'runtime';

export type HostSessionKind = 'systemd-user' | 'xdg-session' | 'windows' | 'none' | 'unknown';

export interface HostSessionInfo {
  readonly kind: HostSessionKind;
  readonly hasDesktop: boolean;
  readonly hasSystemdUser: boolean;
  readonly hasDisplay: boolean;
}

/**
 * 环境探测结果（只读，不写盘），供 UI / doctor / 能力矩阵使用。
 * Linux 的发行版/版本可未知；不因“没报错”推断支持。
 */
export interface HostInfo {
  readonly platform: HostPlatform;
  readonly distro?: string;
  readonly distroVersion?: string;
  readonly arch: string;
  readonly session: HostSessionInfo;
  /** 只读探测结论：当前用户是否拥有可写目录（探测本身不得实际写盘）。 */
  readonly writable: boolean;
  readonly probedAt: string;
}

export interface HostInfoProvider {
  readonly id: string;
  detect(): Promise<HostInfo>;
}

export interface HostPathRoots {
  readonly config: string;
  readonly data: string;
  readonly state: string;
  readonly runtime: string;
}

export interface HostFileWriteOptions {
  readonly mode?: number;
  readonly createParents?: boolean;
  /** 默认 true：拒绝目标或祖先为符号链接。 */
  readonly rejectSymlink?: boolean;
}

export interface HostFileReadOptions {
  readonly rejectSymlink?: boolean;
}

export interface HostPathStat {
  readonly mode: number;
  readonly isDirectory: boolean;
  readonly isSymlink: boolean;
  readonly modeOk: boolean;
}

/**
 * XDG/Windows 路径与安全文件抽象（计划 §17.2 / §19.2）。
 * 实现方负责：权限收紧（目录 0700 / 文件 0600 或 Windows 等价）、原子写
 * （同目录临时文件 + rename）、拒绝关键路径 symlink；显式 --data-dir 覆盖为
 * portable 布局。W10 只定义接口与内存 fake，Linux 实现在 W11。
 */
export interface HostPaths {
  readonly platform: HostPlatform;
  readonly layout: HostPathLayout;
  readonly roots: HostPathRoots;
  readonly dirMode: number;
  readonly fileMode: number;
  configPath(...segments: readonly string[]): string;
  dataPath(...segments: readonly string[]): string;
  statePath(...segments: readonly string[]): string;
  runtimePath(...segments: readonly string[]): string;
  ensurePrivateDirectory(path: string, options?: { readonly mode?: number }): Promise<void>;
  writeFileAtomic(
    path: string,
    data: string | Uint8Array,
    options?: HostFileWriteOptions,
  ): Promise<void>;
  readFile(path: string, options?: HostFileReadOptions): Promise<string>;
  removeFile(path: string): Promise<boolean>;
  exists(path: string): Promise<boolean>;
  stat(path: string): Promise<HostPathStat | undefined>;
}
