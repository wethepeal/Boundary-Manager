import type { NetBrowserConfig, NetBrowserMode } from './types.js';

export interface BrowserDegradationStatus {
  readonly mode: NetBrowserMode;
  readonly cdpConfigured: boolean;
  readonly cdpConnected: boolean;
  readonly degraded: boolean;
  readonly label: string;
  readonly detail: string;
  readonly capabilities: readonly string[];
}

/**
 * 浏览器通道的降级状态（§4.4 / §6.2.2）：
 * - args-only：CDP 关闭，降级为工具参数级拦截 + 事后告警；
 * - cdp 且已连接：深度监控（跳转前阻断、支付表单识别）；
 * - cdp 但未连接 / 连接状态未知：仍按降级对待，避免让用户误以为深度监控已生效。
 */
export function browserDegradation(
  browser?: NetBrowserConfig,
  connection?: { readonly connected?: boolean },
): BrowserDegradationStatus {
  const mode: NetBrowserMode = browser?.mode ?? 'args-only';
  const cdpConfigured = mode === 'cdp';
  const connectedFlag = connection?.connected;
  const cdpConnected = cdpConfigured && connectedFlag === true;
  if (!cdpConfigured) {
    return {
      mode,
      cdpConfigured,
      cdpConnected: false,
      degraded: true,
      label: '仅参数级拦截（降级）',
      detail:
        '浏览器深度监控未启用（CDP 通道关闭）：仅对工具参数中的 URL 做判定，并记录事后告警；页面内的支付表单与点击前拦截不生效。',
      capabilities: ['工具参数级 URL 判定', '支付表单/异常外发事后告警', '审计留痕'],
    };
  }
  if (connectedFlag === true) {
    return {
      mode,
      cdpConfigured,
      cdpConnected: true,
      degraded: false,
      label: 'CDP 深度监控已连接',
      detail: '已连接浏览器 CDP：可在跳转处阻断请求、识别页面支付表单（命中时触发 ask 审批）。',
      capabilities: [
        '跳转/请求前阻断',
        '支付表单识别 → ask',
        '异常外发告警',
        '工具参数级 URL 判定',
      ],
    };
  }
  if (connectedFlag === false) {
    return {
      mode,
      cdpConfigured,
      cdpConnected: false,
      degraded: true,
      label: 'CDP 已配置但未连接（降级）',
      detail:
        '浏览器 CDP 未连接（请确认浏览器以 --remote-debugging-port 启动，并在 bmd 侧执行 bm net cdp connect），当前回落为参数级拦截 + 事后告警。',
      capabilities: ['工具参数级 URL 判定', '支付表单/异常外发事后告警', '审计留痕'],
    };
  }
  return {
    mode,
    cdpConfigured,
    cdpConnected: false,
    degraded: true,
    label: 'CDP 已配置（连接状态未确认）',
    detail:
      '已把浏览器通道配置为 CDP，但当前页面读不到 bmd 的连接状态；若未连接会回落为参数级拦截 + 事后告警。可用 bm net status 查看实际连接状态。',
    capabilities: ['工具参数级 URL 判定', '支付表单/异常外发事后告警', '审计留痕'],
  };
}
