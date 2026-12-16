import type { CapabilityClaim, CapabilityKey, HookTrustStatus } from './capabilities.js';
import type { AdapterId } from './platform.js';

/** 执行登记表条目（v1/v2 共用形状）。 */
export interface EvidenceExecAllowlistEntry {
  readonly exePath: string;
  readonly isShell: boolean;
}

/**
 * 证据包声明 v1（冻结，C-P2-05）：
 * 字段与 9 项 knownGaps 保持 v1 语义，不得向 v1 追加 P2 新空洞。
 */
export interface EvidenceDeclarationV1 {
  readonly formatVersion: 1;
  readonly protectionMode: 'soft' | 'hard';
  readonly platform: string;
  readonly adapterVersion: string;
  readonly rulesVersion: number;
  /** 当前登记的 shell 类入口；存在即代表「已放开任意执行」。 */
  readonly execAllowlist: readonly EvidenceExecAllowlistEntry[];
  /** 计划书 §9.4 已知空洞的 id 清单。 */
  readonly knownGaps: readonly string[];
}

/** v2 声明的宿主描述（Linux distro 可为未知）。 */
export interface EvidenceHostInfo {
  readonly platform: 'win32' | 'linux';
  readonly distro?: string;
  readonly release?: string;
  readonly arch: string;
}

/** v2 声明的适配器/表面与契约版本。 */
export interface EvidenceAdapterInfo {
  readonly id: AdapterId;
  readonly surface: string;
  readonly productVersion?: string;
  readonly contractVersion: number;
}

/** v2 能力/降级摘要：等级而非营销词；degraded 列出明确降级/禁用的特性。 */
export interface EvidenceCapabilitySummary {
  readonly claims: Partial<Record<CapabilityKey, CapabilityClaim>>;
  /** 例如 'turn.interrupt'、'secret.read' 等被禁用/降级的特性 id 或说明。 */
  readonly degraded: readonly string[];
}

/** v2 的 KEK 提供者信息（显式 file-degraded 时必须 osBound=false 并标注 degraded）。 */
export interface EvidenceKekInfo {
  readonly provider: string;
  readonly osBound: boolean;
  readonly degraded?: boolean;
}

/** v2 的 hook 信任状态（如该 surface 无 hook 信任模型可省略，但不得假报 trusted）。 */
export interface EvidenceHookTrustInfo {
  readonly status: HookTrustStatus;
  readonly surface?: string;
  readonly note?: string;
}

/**
 * 证据包声明 v2（并行格式，C-P2-05 / 计划 §22.3）：
 * 增加 host / adapter / capabilities / kek / hookTrust，knownGaps 为 v2 完整集合
 * （候选新空洞见计划 §22.2，最终 id/文本由 W17 在 v2 校验分支冻结）。
 *
 * platform / adapterVersion 是旧摘要代码的可选兼容镜像；v2 以 host / adapter 为准。
 */
export interface EvidenceDeclarationV2 {
  readonly formatVersion: 2;
  readonly protectionMode: 'soft' | 'hard';
  readonly host: EvidenceHostInfo;
  readonly adapter: EvidenceAdapterInfo;
  readonly rulesVersion: number;
  readonly execAllowlist: readonly EvidenceExecAllowlistEntry[];
  readonly capabilities: EvidenceCapabilitySummary;
  readonly kek: EvidenceKekInfo;
  readonly hookTrust?: EvidenceHookTrustInfo;
  readonly knownGaps: readonly string[];
  readonly platform?: string;
  readonly adapterVersion?: string;
}

/**
 * 证据包声明：按 formatVersion 区分的联合。
 * - 1：v1 冻结格式（现有证据包/旧 verifier）；
 * - 2：P2 并行格式（新 verifier 读，旧 verifier 不要求读 v2）。
 */
export type EvidenceDeclaration = EvidenceDeclarationV1 | EvidenceDeclarationV2;

export function isEvidenceDeclarationV1(
  declaration: EvidenceDeclaration,
): declaration is EvidenceDeclarationV1 {
  return declaration.formatVersion === 1;
}

export function isEvidenceDeclarationV2(
  declaration: EvidenceDeclaration,
): declaration is EvidenceDeclarationV2 {
  return declaration.formatVersion === 2;
}

export interface EvidenceFileEntry {
  readonly path: string;
  readonly sha256: string;
}

export interface EvidenceManifest {
  readonly formatVersion: 1;
  readonly generatorVersion: string;
  readonly createdAt: string;
  readonly range: { readonly from: string; readonly to: string };
  readonly files: readonly EvidenceFileEntry[];
}
