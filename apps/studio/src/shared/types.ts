import type {
  BoundaryConfig,
  DshArtifactResult,
  DshInstallPlan,
} from '@boundary-manager/adapter-dsh';

export type { BoundaryConfig, DshArtifactResult, DshInstallPlan };

export type GuardRule = NonNullable<BoundaryConfig['guard']['rules']>[number];
export type GuardException = NonNullable<GuardRule['exceptions']>[number];
export type AllowlistEntry = NonNullable<BoundaryConfig['guard']['execAllowlist']>[number];

export interface ConfigResponse {
  readonly config: BoundaryConfig;
  readonly path: string;
}

export interface RootsResponse {
  readonly roots: readonly { readonly path: string; readonly label: string }[];
}

export interface DirectoryResponse {
  readonly path: string;
  readonly parent: string | null;
  readonly entries: readonly { readonly name: string; readonly path: string }[];
}

export interface DshEnvironment {
  readonly adapter: 'dsh';
  readonly installed: boolean;
  readonly version?: string;
  readonly capabilities: readonly string[];
  readonly error?: string;
}

export interface DaemonEnvironment {
  readonly running: boolean;
  readonly dataDir: string;
  readonly port?: number;
  readonly protocolVersion?: number;
  readonly pid?: number;
  readonly startedAt?: string;
}

export interface SnapshotSummary {
  readonly version: number;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly expired: boolean;
}

export interface EnvironmentInfo {
  readonly platform: string;
  readonly arch: string;
  readonly node: string;
  readonly osRelease: string;
  readonly cwd: string;
  readonly dsh: DshEnvironment;
  readonly daemon: DaemonEnvironment;
  readonly snapshot: SnapshotSummary | null;
  readonly dataDir: string;
  readonly artifactsDir: string;
  readonly configPath: string;
  readonly configExists: boolean;
  readonly deviceKeyExists: boolean;
}

export interface ArtifactSummary {
  readonly artifactName: string;
  readonly packageName: string;
  readonly packageVersion: string;
  readonly artifactDir: string;
  readonly zipPath: string | null;
  readonly zipSha256: string | null;
  readonly manifestSha256: string;
  readonly generatedAt: string;
  readonly snapshotVersion?: number;
  readonly snapshotExpiresAt?: string;
  readonly fileCount: number;
  readonly engines: { readonly dsh: string };
  readonly installPlan: DshInstallPlan;
}

export interface BuildResponse {
  readonly result: DshArtifactResult;
  readonly installPlan: DshInstallPlan;
  readonly artifacts: readonly ArtifactSummary[];
}

export interface AuditEventSummary {
  readonly seq: number;
  readonly id: string;
  readonly ts: string;
  readonly kind: string;
  readonly decision?: {
    readonly kind: string;
    readonly ruleId?: string;
    readonly reason?: string;
  };
  readonly action?: {
    readonly kind: string;
    readonly raw?: { readonly tool?: string };
    readonly targets?: readonly { readonly type: string; readonly value: string }[];
    readonly origin?: { readonly sessionId?: string };
  };
}

export interface EvidenceExportResponse {
  readonly result: {
    readonly dir: string;
    readonly manifestSha256: string;
    readonly eventCount: number;
    readonly sessionId: string;
    readonly range: { readonly from: string; readonly to: string };
    readonly snapshotVersion: number;
    readonly bundleId: string;
    readonly files: readonly string[];
  };
  readonly verification: {
    readonly ok: boolean;
    readonly checkedFiles: number;
    readonly eventCount: number;
    readonly issues: readonly {
      readonly code: string;
      readonly message: string;
      readonly file?: string;
      readonly seq?: number;
    }[];
    readonly firstBadEvent?: {
      readonly seq?: number;
      readonly id?: string;
      readonly line?: number;
      readonly code: string;
    };
  };
  readonly outDir: string;
}

export interface ApiIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}
