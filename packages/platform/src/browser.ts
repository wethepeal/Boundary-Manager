import type { HostPlatform } from './host.js';

export interface BrowserCommandCandidate {
  readonly label: string;
  readonly command: string;
  /** 基础 argv（打开时由实现追加 URL 作为单独 argv 元素，绝不拼接 shell 字符串）。 */
  readonly args: readonly string[];
}

export interface BrowserOpenOptions {
  readonly noOpen?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs?: number;
}

export interface BrowserOpenResult {
  readonly ok: boolean;
  readonly opened: boolean;
  readonly url: string;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly error?: string;
  readonly code?:
    'DISABLED' | 'NO_DISPLAY' | 'NO_BROWSER' | 'SPAWN_FAILED' | 'UNSUPPORTED' | string;
  /** 打开失败/不打开时应打印给用户的入口 URL（不得把 token 写入日志）。 */
  readonly printedUrl?: string;
}

/**
 * 浏览器打开器（计划 §17.2 / §19.3）：平台命令候选、失败回退；只做 argv 传递，
 * 不做 shell 拼接；失败不阻塞 Studio，保留并打印入口 URL。
 */
export interface BrowserOpener {
  readonly id: string;
  readonly platform: HostPlatform;
  candidates(): readonly BrowserCommandCandidate[];
  open(url: string, options?: BrowserOpenOptions): Promise<BrowserOpenResult>;
}
