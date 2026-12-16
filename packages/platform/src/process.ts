/**
 * 进程采样/终止 provider（计划 §17.2 / §19.6）。
 * 身份必须同时包含 pid 与平台启动时间（Linux starttime + boot_id，或 Windows 创建时间），
 * 不得只靠 pid 终止进程。
 */
export interface ProcessIdentity {
  readonly pid: number;
  /** 平台启动时间身份令牌（字符串避免单位歧义）。 */
  readonly startTime: string;
  readonly bootId?: string;
}

export interface PlatformProcessInfo extends ProcessIdentity {
  readonly ppid: number;
  readonly name: string;
  readonly exe?: string;
  readonly exeState?: 'ok' | 'unreadable' | 'deleted' | 'unknown';
  /** 展示用创建时间（Unix 毫秒）；不作为身份判定依据。 */
  readonly createTimeMs?: number;
}

export interface ProcessSampleIssue {
  readonly code: string;
  readonly message: string;
  readonly pid?: number;
}

export interface ProcessSample {
  readonly processes: readonly PlatformProcessInfo[];
  readonly source: string;
  readonly durationMs: number;
  /** false 表示采样不完整（权限/hidepid/部分失败），不得当成“没有新进程”。 */
  readonly complete: boolean;
  readonly issues: readonly ProcessSampleIssue[];
}

export interface ProcessSampler {
  sample(): Promise<ProcessSample>;
  executablePath?(pid: number): Promise<string | undefined>;
  close?(): Promise<void>;
}

export type ProcessSignal = 'TERM' | 'KILL';

export interface ProcessKillOptions {
  /** 是否包含经核验的后代进程集合（默认由实现决定，推荐 true）。 */
  readonly includeDescendants?: boolean;
  /** TERM 后到 KILL 的宽限期（毫秒）。 */
  readonly graceMs?: number;
}

export interface ProcessKillSkip {
  readonly pid: number;
  readonly reason: 'exited' | 'reused' | 'identity-mismatch';
}

export interface ProcessKillResult {
  readonly ok: boolean;
  readonly pid: number;
  readonly error?: string;
  readonly code?: string;
  readonly stillRunning: boolean;
  readonly signalsSent: readonly ProcessSignal[];
  readonly terminated: readonly number[];
  readonly skipped?: readonly ProcessKillSkip[];
  readonly descendants?: readonly number[];
}

/**
 * 进程终止：先核验身份（pid + startTime/bootId），再按 TERM → 宽限 → KILL；
 * 只能杀有证据归属的进程树/后代，身份不符或已退出记为 skipped，不误杀。
 */
export interface ProcessKiller {
  readonly id: string;
  kill(identity: ProcessIdentity, options?: ProcessKillOptions): Promise<ProcessKillResult>;
}

export interface ProcessBackend {
  readonly id: string;
  readonly sampler: ProcessSampler;
  readonly killer: ProcessKiller;
  close?(): Promise<void>;
}
