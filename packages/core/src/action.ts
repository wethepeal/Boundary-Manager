import type { AdapterId } from './platform.js';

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
  /**
   * P2 additive（C-P2-04）：适配器族 id。v1 旧事件可缺失该字段，
   * 缺失时 canonical hash 不变；新适配器（Codex/WorkBuddy）必须写。
   */
  readonly adapterId?: AdapterId;
  /** 适配器 surface（如 WorkBuddy 的 desktop / code-cli）。 */
  readonly surface?: string;
  /** 宿主工具调用 id，用于关联 pre/post 与审计。 */
  readonly toolCallId?: string;
  /** 宿主/适配器产品版本（可选，v2 能力与证据声明可引用）。 */
  readonly productVersion?: string;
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
