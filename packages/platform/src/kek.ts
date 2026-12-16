/**
 * KEK provider 状态与扩展契约（C-P2-07）。
 * 保持 v1 KekProvider 的基本形状（id/osBound/description/loadOrCreate），
 * 增加 inspect() 状态查询与显式降级标记：
 * - 不可用 / 锁定 / 损坏必须明确分类，不得静默回退到明文文件；
 * - file-degraded 只能显式选择（explicitDegradation=true, osBound=false）。
 * Linux Secret Service 实现与 Windows DPAPI 包装由 W12 完成；既有密文格式不变。
 */
export type KekProviderState = 'available' | 'locked' | 'unavailable' | 'corrupt' | 'unknown';

export const KEK_PROVIDER_STATES: readonly KekProviderState[] = Object.freeze([
  'available',
  'locked',
  'unavailable',
  'corrupt',
  'unknown',
]);

export interface KekProviderStatus {
  readonly state: KekProviderState;
  readonly reason?: string;
  /** 例如 BM_KEK_LOCKED / BM_KEK_UNAVAILABLE / BM_KEK_CORRUPT（最终错误码由 W12 定稿）。 */
  readonly code?: string;
}

export const KEK_PROVIDER_ERROR_CODES = Object.freeze({
  locked: 'BM_KEK_LOCKED',
  unavailable: 'BM_KEK_UNAVAILABLE',
  corrupt: 'BM_KEK_CORRUPT',
} as const);

export function kekStatusErrorCode(state: KekProviderState): string | undefined {
  switch (state) {
    case 'locked':
      return KEK_PROVIDER_ERROR_CODES.locked;
    case 'unavailable':
      return KEK_PROVIDER_ERROR_CODES.unavailable;
    case 'corrupt':
      return KEK_PROVIDER_ERROR_CODES.corrupt;
    case 'available':
    case 'unknown':
      return undefined;
  }
}

export class KekProviderError extends Error {
  readonly code: string;
  readonly state: KekProviderState;

  constructor(code: string, state: KekProviderState, message?: string) {
    super(message ?? `KEK provider 不可用（${state}）：${code}`);
    this.name = 'KekProviderError';
    this.code = code;
    this.state = state;
  }
}

export interface KekProviderV2 {
  readonly id: string;
  /** 是否与 OS 用户身份绑定（DPAPI/Secret Service = true；file-degraded = false）。 */
  readonly osBound: boolean;
  readonly description: string;
  /** true 仅表示用户显式选择了 file-degraded 等降级后端。 */
  readonly explicitDegradation?: boolean;
  /** 只读探测可用性/锁定/错误原因；不得创建密钥。 */
  inspect(): Promise<KekProviderStatus>;
  loadOrCreate(): Buffer | Promise<Buffer>;
}
