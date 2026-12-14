/** 证据包声明：证明什么、不证明什么，必须随包交付（§6.7.1）。 */
export interface EvidenceDeclaration {
  readonly formatVersion: 1;
  readonly protectionMode: 'soft' | 'hard';
  readonly platform: string;
  readonly adapterVersion: string;
  readonly rulesVersion: number;
  /** 当前登记的 shell 类入口；存在即代表「已放开任意执行」。 */
  readonly execAllowlist: readonly {
    readonly exePath: string;
    readonly isShell: boolean;
  }[];
  /** 计划书 §9.4 已知空洞的 id 清单。 */
  readonly knownGaps: readonly string[];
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
