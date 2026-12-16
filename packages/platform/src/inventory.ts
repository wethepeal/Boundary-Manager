import type { HostPlatform } from './host.js';

export type PackageInventorySourceKind =
  'desktop' | 'package' | 'windows-registry' | 'windows-appx' | 'other';

/**
 * 单个来源的状态：不可用/不支持必须明确标 error/unsupported，
 * 禁止把“不可用来源”报告成 ok + 0 条。
 */
export interface PackageInventorySourceStatus {
  readonly source: string;
  readonly kind: PackageInventorySourceKind;
  readonly status: 'ok' | 'error' | 'unsupported';
  readonly count: number;
  readonly error?: string;
}

export interface PackageInventoryEntry {
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly kind: 'desktop' | 'package' | 'app';
  readonly version?: string;
  readonly publisher?: string;
  readonly installLocation?: string;
  readonly executable?: string;
  /** 已解析的 argv（不执行）；desktop Exec 场码/引号解析结果。 */
  readonly argv?: readonly string[];
  readonly noDisplay?: boolean;
  readonly localizedNames?: Readonly<Record<string, string>>;
}

export interface PackageInventoryCapabilities {
  /** Windows Authenticode signer 是否可用；Linux 明确为 false。 */
  readonly signer: boolean;
  readonly hash: boolean;
  readonly exe: boolean;
  readonly name: boolean;
}

export interface PackageInventoryResult {
  readonly entries: readonly PackageInventoryEntry[];
  readonly sources: readonly PackageInventorySourceStatus[];
  readonly capabilities: PackageInventoryCapabilities;
  readonly durationMs: number;
  readonly platform: HostPlatform;
}

export interface PackageInventoryProvider {
  readonly id: string;
  list(options?: { readonly sources?: readonly string[] }): Promise<PackageInventoryResult>;
}
