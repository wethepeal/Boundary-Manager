export type ActionKind =
  | 'fs.read'
  | 'fs.write'
  | 'fs.edit'
  | 'fs.delete'
  | 'fs.exec'
  | 'net.request'
  | 'net.navigate'
  | 'app.launch'
  | 'app.attach'
  | 'secret.read'
  | 'secret.use'
  | 'release.publish'
  | 'auth.login'
  | 'unknown';

export type ResourceType = 'path' | 'url' | 'process' | 'secret' | 'pkg';

export interface ResourceRef {
  readonly type: ResourceType;
  readonly value: string;
}

/**
 * exact：来自结构化工具参数（如 read/write 的 path）；
 * inferred：从命令文本等推断出来（如 bash 里的 cat xxx），严格度更低。
 */
export type ActionConfidence = 'exact' | 'inferred';

export interface ActionOrigin {
  readonly sessionId: string;
  readonly agentId?: string;
  readonly turn?: number;
  readonly cwd?: string;
}

export interface ActionRaw {
  readonly tool: string;
  /** 参数的 HMAC 摘要；审计里不得出现原始参数（可能含密钥）。 */
  readonly argsDigest: string;
}

/** 跨平台统一的动作描述（§5.1）。 */
export interface NormalizedAction {
  readonly kind: ActionKind;
  readonly targets: readonly ResourceRef[];
  readonly confidence: ActionConfidence;
  readonly raw: ActionRaw;
  readonly origin: ActionOrigin;
}
