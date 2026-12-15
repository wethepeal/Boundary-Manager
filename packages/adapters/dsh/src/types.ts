import type { PolicySnapshot } from '@boundary-manager/core';
import type { AppPolicyConfig } from '@boundary-manager/app';
import type { NetPolicyConfig } from '@boundary-manager/net';
import type { ScanPolicyConfig } from '@boundary-manager/scan';
import type { TwoFactorPolicyConfig, VaultPolicyConfig } from '@boundary-manager/vault';
import type {
  ExecAllowlistConfigEntry,
  GuardPolicyConfig,
  GuardRuleConfig,
} from '@boundary-manager/guard';

export const DSH_ADAPTER_VERSION = '0.1.0';
export const DSH_ENGINES_RANGE = '^0.3.0-rc.1';
export const DSH_BUNDLE_NAME = '@boundary-manager/shield-dsh';
export const DSH_PLUGIN_ROW_ID = 'boundary-shield-dsh';
export const DSH_DEFAULT_PACKAGE_VERSION = '0.1.0';

export type FeatureName = 'guard' | 'net' | 'app' | 'vault' | 'twoFactor' | 'scan';

export interface BoundaryFeaturesConfig {
  readonly guard?: boolean;
  readonly net?: boolean;
  readonly app?: boolean;
  readonly vault?: boolean;
  readonly twoFactor?: boolean;
  readonly scan?: boolean;
}

export interface BoundaryEvidenceConfig {
  readonly auditAll?: boolean;
  readonly signWithDeviceKey?: boolean;
  readonly includeDeclarations?: boolean;
  readonly retentionDays?: number;
}

export interface BoundaryArtifactConfig {
  /** 产物包版本（默认 0.1.0），也是目录名 boundary-manager-dsh-<version> 的一部分。 */
  readonly packageVersion?: string;
  /** 是否把签名策略快照打进 bundle；false 时插件必须从本机 daemon 拉取快照。 */
  readonly includeOfflineSnapshot?: boolean;
  /** 安装脚本在守护进程未运行时是否尝试拉起；M2 仅记录选项。 */
  readonly autoStartDaemon?: boolean;
  /** M5 预留 MCP 客户端端口策略；M2 仅允许 none/placeholder。 */
  readonly mcpPortPolicy?: 'none' | 'placeholder';
}

export interface BoundarySnapshotConfig {
  /** 快照有效期的建议值；构建时若本机活跃快照与配置一致则复用，不会每次重签。 */
  readonly ttlSeconds?: number;
}

export interface BoundaryConfig {
  readonly version: 1;
  readonly profile?: string;
  readonly target: 'dsh';
  readonly guard: GuardPolicyConfig;
  readonly net?: NetPolicyConfig;
  readonly app?: AppPolicyConfig;
  readonly vault?: VaultPolicyConfig;
  readonly twoFactor?: TwoFactorPolicyConfig;
  readonly scan?: ScanPolicyConfig;
  readonly artifact?: BoundaryArtifactConfig;
  readonly snapshot?: BoundarySnapshotConfig;
  readonly evidence?: BoundaryEvidenceConfig;
  readonly features?: BoundaryFeaturesConfig;
}

export interface ResolvedBoundaryConfig {
  readonly version: 1;
  readonly profile: string;
  readonly target: 'dsh';
  readonly guard: {
    readonly defaults: {
      readonly unmatched: 'allow' | 'deny' | 'audit';
      readonly degradedMode: 'deny' | 'allow';
    };
    readonly rules: readonly GuardRuleConfig[];
    readonly execAllowlist: readonly ExecAllowlistConfigEntry[];
  };
  readonly net?: NetPolicyConfig;
  readonly app?: AppPolicyConfig;
  readonly vault?: VaultPolicyConfig;
  readonly twoFactor?: TwoFactorPolicyConfig;
  readonly scan?: ScanPolicyConfig;
  readonly artifact: {
    readonly packageVersion: string;
    readonly includeOfflineSnapshot: boolean;
    readonly autoStartDaemon: boolean;
    readonly mcpPortPolicy: 'none' | 'placeholder';
  };
  readonly snapshot: {
    readonly ttlSeconds: number;
  };
  readonly evidence: {
    readonly auditAll: boolean;
    readonly signWithDeviceKey: boolean;
    readonly includeDeclarations: boolean;
    readonly retentionDays: number;
  };
  readonly features: Readonly<Record<FeatureName, boolean>>;
}

export interface BoundaryConfigIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export class BoundaryConfigError extends Error {
  readonly code: string;
  readonly field: string;
  readonly issues: readonly BoundaryConfigIssue[];

  constructor(issues: readonly BoundaryConfigIssue[]) {
    const first = issues[0] ?? {
      code: 'BM_CONFIG_INVALID',
      path: 'config',
      message: '配置非法',
    };
    super(`${first.path}: ${first.message}`);
    this.name = 'BoundaryConfigError';
    this.code = first.code;
    this.field = first.path;
    this.issues = Object.freeze([...issues]);
  }
}

export interface DshArtifactFile {
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
}

export interface DshArtifactManifest {
  readonly formatVersion: 1;
  readonly generator: {
    readonly name: string;
    readonly version: string;
  };
  readonly generatorVersion: string;
  readonly target: 'dsh';
  readonly packageName: string;
  readonly packageVersion: string;
  readonly engines: { readonly dsh: string };
  readonly generatedAt: string;
  readonly files: readonly DshArtifactFile[];
  readonly options: {
    readonly includeOfflineSnapshot: boolean;
    readonly autoStartDaemon: boolean;
    readonly mcpPortPolicy: 'none' | 'placeholder';
  };
  readonly snapshot: {
    readonly version: number;
    readonly issuedAt: string;
    readonly expiresAt: string;
    readonly signature: string;
    readonly sha256: string;
    readonly included: boolean;
  };
}

export interface DshArtifactResult {
  readonly name: string;
  readonly version: string;
  readonly outDir: string;
  readonly artifactDir: string;
  readonly zipPath: string;
  readonly zipSha256: string;
  readonly manifest: DshArtifactManifest;
  readonly manifestSha256: string;
  readonly files: readonly string[];
  readonly snapshotVersion: number;
  readonly generatedAt: string;
}

export interface DshGenerateInput {
  readonly config: BoundaryConfig;
  readonly snapshot: PolicySnapshot;
  readonly outDir: string;
  readonly now?: Date;
  readonly templatesDir?: string;
}

export interface DshInstallPlan {
  readonly installCommand: string;
  readonly rollbackCommand: string;
  readonly steps: readonly string[];
}
