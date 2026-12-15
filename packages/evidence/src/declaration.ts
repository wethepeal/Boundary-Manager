import type { EvidenceDeclaration } from '@boundary-manager/core';

export interface KnownGap {
  readonly id: string;
  readonly title: string;
  readonly mitigation: string;
  readonly residualRisk: string;
}

/**
 * 已知空洞清单；declaration.json 必须全部列出（AC-EV-4）。
 * - 前 6 项对应计划书 §9.4；mitigation 按当前源码实际覆盖修订（F-13），未实现的缓解明确标注。
 * - 后 3 项 rt-* 为 W7 红队实测新增已知洞/配置局限（F-13 lead 决定纳入）。
 * id 一旦发布不得更改或删除；新增空洞只能追加到末尾。
 * 注意：追加必需 id 会提高 declaration 校验门槛，既有旧证据包需重新导出（见 docs/OFFLINE-REVIEW.md）。
 */
export const KNOWN_GAPS: readonly KnownGap[] = Object.freeze([
  Object.freeze({
    id: 'shell-arbitrary-command',
    title: 'shell 任意命令读取文件',
    mitigation:
      '命令文本仅做字面量路径/命令头解析；DSH 沙箱为平台侧可选层（与 Shield 叠加）；未实现针对 shell/文件读写的金丝雀检测（canary 仅用于 net 出站检测）',
    residualRisk: '高（接受，需人工审批来兜底）',
  }),
  Object.freeze({
    id: 'encoded-or-obfuscated-access',
    title: '编码/混淆（base64、分块读写）',
    mitigation:
      '未实现热路径专项检测（高熵/行为检测均未接入 shell/tools）；仅 W6 离线项目扫描（scanProject）对文件内容做高熵检测',
    residualRisk: '中',
  }),
  Object.freeze({
    id: 'third-party-cli-exfiltration',
    title: '通过第三方 CLI（curl/git/ssh）外发',
    mitigation:
      '仅覆盖浏览器/CDP 与经 net 通道上报的请求（含 web_fetch）的出站体积/目标/内容/金丝雀检测；未实现 shell 内 curl/git/ssh 等第三方 CLI 的拦截（其只产生 fs.exec，不产生 net 动作）',
    residualRisk: '高',
  }),
  Object.freeze({
    id: 'plugin-or-profile-tampering',
    title: '修改插件文件或 profile',
    mitigation:
      '安装前仅做产物结构/版本/engines 预检、profile 备份与失败回滚；未实现安装后文件完整性自检或篡改告警（安装记录仅保存 MANIFEST 哈希用于幂等）',
    residualRisk: '中（同用户可改；当前无篡改告警）',
  }),
  Object.freeze({
    id: 'daemon-disabled',
    title: '禁用守护进程后继续工作',
    mitigation:
      '签名策略快照随插件打包并在插件端验签求值；守护进程心跳不可达即进入降级，默认 degradedMode=deny（可配置为 allow：继续求值并审计落本地 spool，恢复后重放）',
    residualRisk: '低（默认 deny；配置 allow 时仅靠审计留证）',
  }),
  Object.freeze({
    id: 'os-level-bypass',
    title: '操作系统级（驱动/提权/其他用户）',
    mitigation: '不防护',
    residualRisk: '明确不承诺',
  }),
  Object.freeze({
    id: 'rt-env-file-rename',
    title: '`.env` 改名后读取（文件级路径规则绕过）',
    mitigation:
      '目录级守卫规则仍覆盖改名/复制后的文件；W6 离线 scanProject 内容规则仍可检出（不阻断、不自动联动）',
    residualRisk: '中（只配置文件级 .env 规则时可被改名绕过；需目录级规则与另行扫描兜底）',
  }),
  Object.freeze({
    id: 'rt-payment-form-encoding',
    title: '编码/拆分后的支付表单未命中',
    mitigation:
      'detectPayment 只做字段名/页面文本的原样正则匹配，不解码 base64/百分号编码、不还原拆分字段；已知支付服务商域名仍由 provider-domain 信号命中',
    residualRisk: '中（未知域上的编码/拆分支付表单可能低于检测阈值）',
  }),
  Object.freeze({
    id: 'rt-hash-only-repackage',
    title: '仅配置 hash 规则时漏检重打包程序（配置局限）',
    mitigation:
      '配置 signer（或 exe/name）规则可命中重打包变体；signer 为签发者字符串包含匹配、非密码学验签；仅 hash 规则不会命中',
    residualRisk: '中（配置局限；工具参数级无签名者/哈希元数据）',
  }),
]);

export const REQUIRED_KNOWN_GAP_IDS: readonly string[] = Object.freeze(
  KNOWN_GAPS.map((gap) => gap.id),
);

export class EvidenceError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'EvidenceError';
    this.code = code;
  }
}

export interface DeclarationInput {
  readonly protectionMode?: EvidenceDeclaration['protectionMode'];
  readonly platform: string;
  readonly adapterVersion: string;
  readonly rulesVersion: number;
  readonly execAllowlist?: readonly { readonly exePath: string; readonly isShell: boolean }[];
  readonly knownGaps?: readonly string[];
}

export interface DeclarationIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 校验 declaration 的必填字段与必需空洞完整性（AC-EV-4）。 */
export function validateDeclaration(input: unknown): DeclarationIssue[] {
  const issues: DeclarationIssue[] = [];
  if (!isRecord(input)) {
    issues.push({
      code: 'DECLARATION_NOT_OBJECT',
      path: 'declaration',
      message: 'declaration.json 必须是 JSON 对象',
    });
    return issues;
  }
  if (input.formatVersion !== 1) {
    issues.push({
      code: 'DECLARATION_FORMAT_VERSION',
      path: 'declaration.formatVersion',
      message: 'formatVersion 必须为 1',
    });
  }
  if (input.protectionMode !== 'soft' && input.protectionMode !== 'hard') {
    issues.push({
      code: 'DECLARATION_PROTECTION_MODE',
      path: 'declaration.protectionMode',
      message: 'protectionMode 必须为 soft 或 hard',
    });
  }
  if (typeof input.platform !== 'string' || input.platform.trim() === '') {
    issues.push({
      code: 'DECLARATION_FIELD_MISSING',
      path: 'declaration.platform',
      message: 'platform 缺失或为空',
    });
  }
  if (typeof input.adapterVersion !== 'string' || input.adapterVersion.trim() === '') {
    issues.push({
      code: 'DECLARATION_FIELD_MISSING',
      path: 'declaration.adapterVersion',
      message: 'adapterVersion 缺失或为空',
    });
  }
  if (
    typeof input.rulesVersion !== 'number' ||
    !Number.isInteger(input.rulesVersion) ||
    input.rulesVersion < 0
  ) {
    issues.push({
      code: 'DECLARATION_FIELD_MISSING',
      path: 'declaration.rulesVersion',
      message: 'rulesVersion 缺失或不是非负整数',
    });
  }

  if (!Array.isArray(input.execAllowlist)) {
    issues.push({
      code: 'DECLARATION_FIELD_MISSING',
      path: 'declaration.execAllowlist',
      message: 'execAllowlist 缺失或不是数组',
    });
  } else {
    input.execAllowlist.forEach((entry, index) => {
      if (!isRecord(entry)) {
        issues.push({
          code: 'DECLARATION_EXEC_ALLOWLIST_INVALID',
          path: `declaration.execAllowlist[${index}]`,
          message: 'execAllowlist 条目必须是对象',
        });
        return;
      }
      if (typeof entry.exePath !== 'string' || entry.exePath.trim() === '') {
        issues.push({
          code: 'DECLARATION_EXEC_ALLOWLIST_INVALID',
          path: `declaration.execAllowlist[${index}].exePath`,
          message: '条目缺少 exePath',
        });
      }
      if (typeof entry.isShell !== 'boolean') {
        issues.push({
          code: 'DECLARATION_EXEC_ALLOWLIST_INVALID',
          path: `declaration.execAllowlist[${index}].isShell`,
          message: '条目缺少布尔 isShell',
        });
      }
    });
  }

  if (!Array.isArray(input.knownGaps)) {
    issues.push({
      code: 'DECLARATION_KNOWN_GAPS_INVALID',
      path: 'declaration.knownGaps',
      message: 'knownGaps 缺失或不是数组',
    });
  } else {
    const listed = new Set<string>();
    input.knownGaps.forEach((gap, index) => {
      if (typeof gap !== 'string' || gap === '') {
        issues.push({
          code: 'DECLARATION_KNOWN_GAPS_INVALID',
          path: `declaration.knownGaps[${index}]`,
          message: 'knownGaps 条目必须是非空字符串',
        });
        return;
      }
      if (listed.has(gap)) {
        issues.push({
          code: 'DECLARATION_KNOWN_GAPS_DUPLICATE',
          path: `declaration.knownGaps[${index}]`,
          message: `knownGaps 存在重复空洞：${gap}`,
        });
        return;
      }
      listed.add(gap);
    });
    for (const required of REQUIRED_KNOWN_GAP_IDS) {
      if (!listed.has(required)) {
        issues.push({
          code: 'DECLARATION_GAP_MISSING',
          path: 'declaration.knownGaps',
          message: `knownGaps 缺少必需空洞：${required}`,
        });
      }
    }
  }
  return issues;
}

export function createDeclaration(input: DeclarationInput): EvidenceDeclaration {
  const declaration: EvidenceDeclaration = Object.freeze({
    formatVersion: 1,
    protectionMode: input.protectionMode ?? 'soft',
    platform: input.platform,
    adapterVersion: input.adapterVersion,
    rulesVersion: input.rulesVersion,
    execAllowlist: Object.freeze(
      (input.execAllowlist ?? []).map((entry) =>
        Object.freeze({ exePath: entry.exePath, isShell: entry.isShell }),
      ),
    ),
    knownGaps: Object.freeze([...(input.knownGaps ?? REQUIRED_KNOWN_GAP_IDS)]),
  });
  const issues = validateDeclaration(declaration);
  if (issues.length > 0) {
    throw new EvidenceError(
      'BM_DECLARATION_INVALID',
      issues.map((issue) => `${issue.path}: ${issue.message}`).join('; '),
    );
  }
  return declaration;
}

export function hasShellAllowlistEntry(declaration: EvidenceDeclaration): boolean {
  return declaration.execAllowlist.some((entry) => entry.isShell);
}
