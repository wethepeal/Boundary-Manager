export type AdapterId = 'dsh' | 'codex' | 'claude-code';

export type Capability =
  | 'tool.preExecute'
  | 'tool.guard'
  | 'fs.intent'
  | 'cua.prepare'
  | 'approval'
  | 'postExecute'
  | 'mcp';

export interface PlatformInfo {
  readonly adapter: AdapterId;
  readonly installed: boolean;
  readonly version?: string;
  readonly capabilities: readonly Capability[];
}
