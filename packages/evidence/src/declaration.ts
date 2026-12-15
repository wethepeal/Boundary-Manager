import type { EvidenceDeclaration } from '@boundary-manager/core';

export interface KnownGap {
  readonly id: string;
  readonly title: string;
  readonly mitigation: string;
  readonly residualRisk: string;
}

/**
 * 计划书 §9.4 的已知空洞清单；declaration.json 必须全部列出（AC-EV-4）。
 * id 一旦发布不得更改（证据包会引用它）。
 */
export const KNOWN_GAPS: readonly KnownGap[] = Object.freeze([
  Object.freeze({
    id: 'shell-arbitrary-command',
    title: 'shell 任意命令读取文件',
    mitigation: '命令文本解析 + DSH 沙箱 + 金丝雀告警',
    residualRisk: '高（接受，需人工审批来兜底）',
  }),
  Object.freeze({
    id: 'encoded-or-obfuscated-access',
    title: '编码/混淆（base64、分块读写）',
    mitigation: '高熵串检测 + 行为序列（短时间大量读）',
    residualRisk: '中',
  }),
  Object.freeze({
    id: 'third-party-cli-exfiltration',
    title: '通过第三方 CLI（curl/git/ssh）外发',
    mitigation: '出站体积/目标/内容检测',
    residualRisk: '高',
  }),
  Object.freeze({
    id: 'plugin-or-profile-tampering',
    title: '修改插件文件或 profile',
    mitigation: '安装时写入文件哈希，启动自检；变更告警',
    residualRisk: '中（同用户可改，靠告警）',
  }),
  Object.freeze({
    id: 'daemon-disabled',
    title: '禁用守护进程后继续工作',
    mitigation: '快照 + 插件端策略仍在；degradedMode=deny',
    residualRisk: '低',
  }),
  Object.freeze({
    id: 'os-level-bypass',
    title: '操作系统级（驱动/提权/其他用户）',
    mitigation: '不防护',
    residualRisk: '明确不承诺',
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

/** 校验 declaration 的必填字段与 §9.4 空洞完整性（AC-EV-4）。 */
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
          message: `knownGaps 缺少 §9.4 空洞：${required}`,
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
