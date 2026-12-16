/** 插件 ↔ 守护进程通信协议版本；破坏性变更必须 +1，并在计划书记录。 */
export const PROTOCOL_VERSION = 1;

/** config.yaml 与策略快照的 schema 版本。 */
export const CONFIG_SCHEMA_VERSION = 1;

/**
 * 适配器宿主契约版本（P2 C-P2-03 / C-P2-06）。
 * v1 `Adapter`（detect/normalize）保持原样；v2 `AdapterV2`（探测/规范化/生成/
 * 可审阅安装计划/验证/卸载）由 `@boundary-manager/adapter-sdk` 导出。
 */
export const ADAPTER_CONTRACT_VERSION = 2;

export type AdapterContractVersion = typeof ADAPTER_CONTRACT_VERSION;

/**
 * 证据声明格式版本（C-P2-05）。1 与 2 并行：v1 的字段与 9 项 knownGaps 冻结；
 * v2 增加 host/adapter/capabilities/kek/hookTrust，并由 W17 的 v2 分支冻结 v2 gap 清单。
 * 旧 v1 verifier 不要求读 v2；新 verifier 同时支持 v1 与 v2。
 */
export const EVIDENCE_DECLARATION_FORMAT_V1 = 1;
export const EVIDENCE_DECLARATION_FORMAT_V2 = 2;
export const EVIDENCE_DECLARATION_FORMAT_VERSIONS = Object.freeze([
  EVIDENCE_DECLARATION_FORMAT_V1,
  EVIDENCE_DECLARATION_FORMAT_V2,
] as const);

export type EvidenceDeclarationFormatVersion =
  (typeof EVIDENCE_DECLARATION_FORMAT_VERSIONS)[number];

/**
 * P2 版本策略结论（C-P2-06）：
 * - PROTOCOL_VERSION 保持 1：本轮没有破坏性 HTTP 请求/响应/链格式变更；
 * - CONFIG_SCHEMA_VERSION 保持 1：配置仅允许 additive 可选字段；
 * - ADAPTER_CONTRACT_VERSION = 2：additive AdapterV2 SPI，v1 Adapter 保留；
 * - 证据使用独立 formatVersion（1 | 2），不耦合 HTTP 协议版本。
 * 任何真实破坏性变更必须先出 ADR 并升对应版本，禁止静默改变旧语义。
 */
export const P2_VERSION_POLICY = Object.freeze({
  protocolVersion: PROTOCOL_VERSION,
  configSchemaVersion: CONFIG_SCHEMA_VERSION,
  adapterContractVersion: ADAPTER_CONTRACT_VERSION,
  evidenceDeclarationFormats: EVIDENCE_DECLARATION_FORMAT_VERSIONS,
});

export const PRODUCT_NAME = 'Boundary Manager';
