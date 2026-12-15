import type { ResolvedScanPolicy, ScanCategory, ScanCustomRuleConfig, ScanLevel } from './types.js';
import { HEX_DIGEST_LENGTHS, hasSecretDiversity, looksLikePlaceholder } from './placeholder.js';

export interface CompiledLineRule {
  readonly id: string;
  readonly name: string;
  readonly category: ScanCategory;
  readonly level: ScanLevel;
  readonly description: string;
  readonly remediation: string;
  readonly regex: RegExp;
  readonly valueGroup: number;
  readonly validator?: (value: string, line: string) => boolean;
  readonly contextPattern?: RegExp;
  readonly placeholderGuard?: boolean;
  readonly tags?: readonly string[];
}

export interface CompiledPathRule {
  readonly id: string;
  readonly name: string;
  readonly category: ScanCategory;
  readonly level: ScanLevel;
  readonly description: string;
  readonly remediation: string;
  readonly test: (relativePath: string, baseName: string) => boolean;
}

export interface CompiledScanRules {
  readonly lineRules: readonly CompiledLineRule[];
  readonly pathRules: readonly CompiledPathRule[];
  readonly customRules: readonly CompiledLineRule[];
}

export interface ScanRuleSummary {
  readonly id: string;
  readonly name: string;
  readonly category: ScanCategory | 'file';
  readonly level: ScanLevel;
  readonly kind: 'pattern' | 'path' | 'entropy' | 'custom';
}

export const SCAN_RULE_REMEDIATION = Object.freeze({
  credential:
    '立即在服务商侧吊销/轮换该凭据；从代码与 git 历史中移除并清理缓存/产物。若已推送到远端，仅清理历史不够，必须轮换。',
  pii: '移除或脱敏个人身份信息；确认收集与留存依据。若已进入历史与远端，按合规流程评估清理与通知。',
  internal: '确认内网信息是否应进入仓库；改用占位符/示例值，并限制内网配置与证书的分发范围。',
  file: '密钥/证书/凭据库文件不应提交到仓库；从历史中移除，改用密钥库或环境注入，并立即轮换已暴露的密钥。',
  entropy: '确认该高熵串是否为真实密钥；若是请轮换并移出仓库，否则加入黑名单排除项并写明 reason。',
  custom: '按自定义规则要求处理：移除或脱敏命中内容，并检查是否已进入 git 历史。',
});

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const CN_ID_WEIGHTS: readonly number[] = Object.freeze([
  7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2,
]);
export const CN_ID_CHECK_CODES = '10X98765432';

export function isValidCnIdCard(value: string): boolean {
  if (
    !/^[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]$/.test(value)
  ) {
    return false;
  }
  let sum = 0;
  for (let index = 0; index < 17; index += 1) {
    sum += Number(value[index]) * (CN_ID_WEIGHTS[index] ?? 0);
  }
  const expected = CN_ID_CHECK_CODES[sum % 11];
  return expected !== undefined && value[17]?.toUpperCase() === expected;
}

export function isValidBankCard(value: string): boolean {
  const digits = value.replace(/[ -]/g, '');
  if (!/^\d{13,19}$/.test(digits)) return false;
  if (!/^[2-6]/.test(digits)) return false;
  if (/^(.)\1+$/.test(digits)) return false;
  // 18 位数字若同时是合法身份证号，交由身份证规则处理，避免重复误报银行卡。
  if (digits.length === 18 && isValidCnIdCard(digits)) return false;
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = Number(digits[index]);
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

function isValidPrivateIpv4(value: string): boolean {
  const parts = value.split('.');
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return false;
  }
  return true;
}

function isValidDsn(value: string): boolean {
  const match = /^[a-z0-9+.-]+:\/\/([^:@/]+):([^@/]+)@/i.exec(value);
  if (match === null) return false;
  let password = match[2] ?? '';
  try {
    password = decodeURIComponent(password);
  } catch {
    // 保留原值
  }
  if (password.length < 4) return false;
  if (looksLikePlaceholder(password)) return false;
  if (/^\d+$/.test(password)) return false;
  return true;
}

function isValidSmtpPassword(value: string): boolean {
  if (value.length < 6) return false;
  if (looksLikePlaceholder(value)) return false;
  if (!/[A-Za-z]/.test(value)) return false;
  if (/^(.)\1+$/.test(value)) return false;
  return true;
}

function isValidGenericSecret(value: string): boolean {
  if (value.length < 16) return false;
  if (looksLikePlaceholder(value)) return false;
  if (!hasSecretDiversity(value)) return false;
  if (HEX_DIGEST_LENGTHS.has(value.length) && /^[0-9a-fA-F]+$/.test(value)) return false;
  if (/^(?:application|text|image|audio|video|multipart)\//i.test(value)) return false;
  if (/^(?:https?|s3|gs|arn):/i.test(value)) return false;
  return true;
}

function lineRule(
  rule: Omit<CompiledLineRule, 'regex'> & { readonly regex: RegExp },
): CompiledLineRule {
  return rule;
}

/**
 * 规则包 v1：凭证类、个人信息（中国场景）、内网信息、敏感文件类型。
 * 固定前缀/结构规则不做占位符过滤（保证已知测试向量可命中）；通用赋值规则做占位符过滤。
 */
const BUILTIN_LINE_RULES: readonly CompiledLineRule[] = [
  lineRule({
    id: 'aws-access-key-id',
    name: 'AWS Access Key ID',
    category: 'credential',
    level: 'L4',
    description: '检测到 AWS Access Key ID（AKIA/ASIA 前缀）。',
    remediation: SCAN_RULE_REMEDIATION.credential,
    regex: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
    valueGroup: 0,
    tags: ['aws', 'cloud'],
  }),
  lineRule({
    id: 'aws-secret-access-key',
    name: 'AWS Secret Access Key',
    category: 'credential',
    level: 'L4',
    description: '检测到 AWS Secret Access Key 赋值（40 位 base64 字符）。',
    remediation: SCAN_RULE_REMEDIATION.credential,
    regex:
      /(?:aws[_-]?secret[_-]?access[_-]?key|secretAccessKey|secret_access_key)["']?\s*[:=]\s*["']?([A-Za-z0-9/+=]{40})(?![A-Za-z0-9/+=])/gi,
    valueGroup: 1,
    tags: ['aws', 'cloud'],
  }),
  lineRule({
    id: 'gcp-api-key',
    name: 'GCP API Key',
    category: 'credential',
    level: 'L4',
    description: '检测到 Google Cloud API Key（AIza 前缀，35 位）。',
    remediation: SCAN_RULE_REMEDIATION.credential,
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    valueGroup: 0,
    tags: ['gcp', 'cloud'],
  }),
  lineRule({
    id: 'azure-storage-account-key',
    name: 'Azure Storage Account Key',
    category: 'credential',
    level: 'L4',
    description: '检测到 Azure 存储 AccountKey / 连接串中的账户密钥。',
    remediation: SCAN_RULE_REMEDIATION.credential,
    regex: /(?:AccountKey|account_key|accountKey)["']?\s*[:=]\s*["']?([A-Za-z0-9+/=]{40,})/gi,
    valueGroup: 1,
    tags: ['azure', 'cloud'],
  }),
  lineRule({
    id: 'azure-sas-token',
    name: 'Azure SAS Token',
    category: 'credential',
    level: 'L4',
    description: '检测到 Azure SAS 查询串中的 sig 签名值。',
    remediation: SCAN_RULE_REMEDIATION.credential,
    regex: /[?&]sig=([A-Za-z0-9%+/=]{20,})/gi,
    valueGroup: 1,
    contextPattern: /[?&](?:sv|ss|srt)=/i,
    validator: (value) => !looksLikePlaceholder(value),
    tags: ['azure', 'cloud'],
  }),
  lineRule({
    id: 'github-token',
    name: 'GitHub Token',
    category: 'credential',
    level: 'L4',
    description: '检测到 GitHub 个人访问令牌 / fine-grained token。',
    remediation: SCAN_RULE_REMEDIATION.credential,
    regex: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    valueGroup: 0,
    tags: ['github'],
  }),
  lineRule({
    id: 'gitlab-token',
    name: 'GitLab Token',
    category: 'credential',
    level: 'L4',
    description: '检测到 GitLab 令牌（glpat / glptt / gldt 等前缀）。',
    remediation: SCAN_RULE_REMEDIATION.credential,
    regex: /\bgl(?:pat|ptt|dt|rt|soat|cbt)-[A-Za-z0-9_-]{20,}\b/g,
    valueGroup: 0,
    tags: ['gitlab'],
  }),
  lineRule({
    id: 'jwt',
    name: 'JWT',
    category: 'credential',
    level: 'L3',
    description: '检测到 JWT（三段 base64url，首段以 eyJ 开头）。',
    remediation: SCAN_RULE_REMEDIATION.credential,
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    valueGroup: 0,
    tags: ['jwt'],
  }),
  lineRule({
    id: 'private-key-block',
    name: '私钥块',
    category: 'credential',
    level: 'L4',
    description: '检测到 PEM/OpenSSH/PGP 私钥块头。',
    remediation: SCAN_RULE_REMEDIATION.credential,
    regex: /-----BEGIN (?:[A-Z0-9 ]*PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/g,
    valueGroup: 0,
    tags: ['private-key'],
  }),
  lineRule({
    id: 'database-dsn',
    name: '数据库/消息队列 DSN（含密码）',
    category: 'credential',
    level: 'L4',
    description: '检测到带用户口令的数据库/消息队列连接串。',
    remediation: SCAN_RULE_REMEDIATION.credential,
    regex:
      /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|sqlserver|mssql|amqp|amqps):\/\/[^\s:@"'<>]+:[^\s@/"'<>]+@[^\s"'<>]+/gi,
    valueGroup: 0,
    validator: (value) => isValidDsn(value),
    tags: ['dsn'],
  }),
  lineRule({
    id: 'smtp-password',
    name: 'SMTP / 邮箱口令',
    category: 'credential',
    level: 'L4',
    description: '检测到 SMTP / 邮箱配置中的口令赋值。',
    remediation: SCAN_RULE_REMEDIATION.credential,
    regex:
      /(?<![A-Za-z0-9])(?:smtp|mail|email)[_.-]?(?:pass(?:word)?|pwd|secret|auth[_.-]?pass)["']?\s*[:=]\s*["']?([^\s"']{6,})/gi,
    valueGroup: 1,
    validator: (value) => isValidSmtpPassword(value),
    tags: ['smtp'],
  }),
  lineRule({
    id: 'slack-token',
    name: 'Slack Token',
    category: 'credential',
    level: 'L4',
    description: '检测到 Slack API token（xoxb/xoxp/xoxa 等前缀）。',
    remediation: SCAN_RULE_REMEDIATION.credential,
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    valueGroup: 0,
    tags: ['slack'],
  }),
  lineRule({
    id: 'stripe-secret-key',
    name: 'Stripe Secret Key',
    category: 'credential',
    level: 'L4',
    description: '检测到 Stripe live secret / restricted key。',
    remediation: SCAN_RULE_REMEDIATION.credential,
    regex: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/g,
    valueGroup: 0,
    tags: ['stripe'],
  }),
  lineRule({
    id: 'bearer-token',
    name: 'Bearer Token',
    category: 'credential',
    level: 'L3',
    description: '检测到 Authorization: Bearer 长令牌。',
    remediation: SCAN_RULE_REMEDIATION.credential,
    regex: /\bBearer\s+([A-Za-z0-9._~+/-]{20,}={0,2})/g,
    valueGroup: 1,
    placeholderGuard: true,
    validator: (value) =>
      !value.startsWith('eyJ') && value.length >= 20 && !looksLikePlaceholder(value),
    tags: ['bearer'],
  }),
  lineRule({
    id: 'generic-secret-assignment',
    name: '通用密钥赋值',
    category: 'credential',
    level: 'L3',
    description: '检测到 api_key / secret / token / password 等键被赋予高熵长串。',
    remediation: SCAN_RULE_REMEDIATION.credential,
    regex:
      /(?<![A-Za-z0-9_-])(?:access[_-]?key(?:[_-]?id)?|secret[_-]?(?:key|access[_-]?key)?|api[_-]?(?:key|secret|token)|client[_-]?secret|auth[_-]?token|private[_-]?key|password|passwd|pwd|token)["']?\s*[:=]\s*["']?([A-Za-z0-9+/=_.-]{16,})/gi,
    valueGroup: 1,
    placeholderGuard: true,
    validator: (value) => isValidGenericSecret(value),
    tags: ['generic'],
  }),
  lineRule({
    id: 'cn-id-card',
    name: '中国居民身份证号',
    category: 'pii',
    level: 'L3',
    description: '检测到通过校验位验证的 18 位中国居民身份证号。',
    remediation: SCAN_RULE_REMEDIATION.pii,
    regex:
      /(?<![0-9A-Za-z])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![0-9A-Za-z])/g,
    valueGroup: 0,
    validator: (value) => isValidCnIdCard(value),
    tags: ['pii', 'cn'],
  }),
  lineRule({
    id: 'cn-mobile',
    name: '中国手机号',
    category: 'pii',
    level: 'L2',
    description: '检测到中国大陆 11 位手机号。',
    remediation: SCAN_RULE_REMEDIATION.pii,
    regex: /(?<![0-9A-Za-z])1[3-9]\d{9}(?![0-9A-Za-z])/g,
    valueGroup: 0,
    validator: (value) => /^1[3-9]\d{9}$/.test(value),
    tags: ['pii', 'cn'],
  }),
  lineRule({
    id: 'bank-card',
    name: '银行卡号',
    category: 'pii',
    level: 'L3',
    description: '检测到通过 Luhn 校验的 13–19 位银行卡号。',
    remediation: SCAN_RULE_REMEDIATION.pii,
    regex: /(?<![0-9A-Za-z])(?:\d[ -]?){12,18}\d(?![0-9A-Za-z])/g,
    valueGroup: 0,
    validator: (value) => isValidBankCard(value),
    tags: ['pii', 'cn'],
  }),
  lineRule({
    id: 'cn-address',
    name: '中国详细地址组合',
    category: 'pii',
    level: 'L2',
    description: '检测到「省/直辖市 + 市/区 + 路/街 + 门牌号」的详细地址组合。',
    remediation: SCAN_RULE_REMEDIATION.pii,
    regex:
      /(?:[\u4e00-\u9fa5]{2,8}(?:省|自治区|特别行政区)|北京市|上海市|天津市|重庆市)[\u4e00-\u9fa5]{1,10}(?:市|区|县)[\u4e00-\u9fa5A-Za-z0-9]{1,24}(?:路|街|大道|巷|弄)[0-9]{1,5}号/g,
    valueGroup: 0,
    tags: ['pii', 'cn'],
  }),
  lineRule({
    id: 'private-ip',
    name: '内网 IPv4 地址',
    category: 'internal',
    level: 'L1',
    description: '检测到 RFC1918 私网 IPv4 地址（10/8、172.16/12、192.168/16）。',
    remediation: SCAN_RULE_REMEDIATION.internal,
    regex:
      /\b(?:10\.(?:\d{1,3}\.){2}\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/g,
    valueGroup: 0,
    validator: (value) => isValidPrivateIpv4(value),
    tags: ['internal'],
  }),
  lineRule({
    id: 'internal-domain',
    name: '内部域名',
    category: 'internal',
    level: 'L1',
    description: '检测到 .internal / .intranet / .corp / .lan / .local 等内部域名。',
    remediation: SCAN_RULE_REMEDIATION.internal,
    regex:
      /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:internal|intranet|local|corp|lan|home\.arpa)\b/gi,
    valueGroup: 0,
    tags: ['internal'],
  }),
];

const BUILTIN_PATH_RULES: readonly CompiledPathRule[] = [
  {
    id: 'file-kdbx',
    name: 'KeePass 凭据库文件（.kdbx）',
    category: 'internal',
    level: 'L3',
    description: '检测到 KeePass 凭据库文件。',
    remediation: SCAN_RULE_REMEDIATION.file,
    test: (relativePath) => /\.kdbx$/i.test(relativePath),
  },
  {
    id: 'file-pem',
    name: 'PEM 证书/密钥文件（.pem）',
    category: 'internal',
    level: 'L2',
    description: '检测到 .pem 文件（可能包含证书或私钥）。',
    remediation: SCAN_RULE_REMEDIATION.file,
    test: (relativePath) => /\.pem$/i.test(relativePath),
  },
  {
    id: 'file-pkcs12',
    name: 'PKCS#12 证书容器（.p12 / .pfx）',
    category: 'internal',
    level: 'L3',
    description: '检测到 .p12 / .pfx 证书容器文件。',
    remediation: SCAN_RULE_REMEDIATION.file,
    test: (relativePath) => /\.(?:p12|pfx)$/i.test(relativePath),
  },
  {
    id: 'file-ppk',
    name: 'PuTTY 私钥文件（.ppk）',
    category: 'internal',
    level: 'L3',
    description: '检测到 PuTTY 私钥文件。',
    remediation: SCAN_RULE_REMEDIATION.file,
    test: (relativePath) => /\.ppk$/i.test(relativePath),
  },
  {
    id: 'file-jks',
    name: 'Java 密钥库文件（.jks）',
    category: 'internal',
    level: 'L3',
    description: '检测到 Java KeyStore 文件。',
    remediation: SCAN_RULE_REMEDIATION.file,
    test: (relativePath) => /\.jks$/i.test(relativePath),
  },
  {
    id: 'file-ssh-private-key',
    name: 'SSH 私钥文件（id_rsa / id_ed25519 等）',
    category: 'internal',
    level: 'L3',
    description: '检测到 SSH 私钥文件名。',
    remediation: SCAN_RULE_REMEDIATION.file,
    test: (relativePath) => /(?:^|\/)(?:id_rsa|id_dsa|id_ecdsa|id_ed25519)$/i.test(relativePath),
  },
  {
    id: 'file-ovpn',
    name: 'VPN 配置文件（.ovpn）',
    category: 'internal',
    level: 'L2',
    description: '检测到 OpenVPN 配置文件。',
    remediation: SCAN_RULE_REMEDIATION.file,
    test: (relativePath) => /\.ovpn$/i.test(relativePath),
  },
];

function compileCustomRule(
  rule: ScanCustomRuleConfig & { readonly id: string },
  index: number,
): CompiledLineRule {
  const level = rule.level ?? 'L2';
  let regex: RegExp;
  if (rule.type === 'keyword') {
    regex = new RegExp(escapeRegExp(rule.pattern), rule.caseSensitive === true ? 'g' : 'gi');
  } else {
    const flags = `${rule.flags ?? ''}`.replace(/g/g, '');
    try {
      regex = new RegExp(rule.pattern, `${flags}g`);
    } catch (error) {
      throw new Error(
        `自定义规则 ${rule.id} 的正则无法编译：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return {
    id: rule.id || `custom-${index + 1}`,
    name: rule.name.trim() || `自定义规则 ${index + 1}`,
    category: 'custom',
    level,
    description:
      rule.description?.trim() ||
      `命中自定义${rule.type === 'keyword' ? '关键词' : '正则'}规则：${rule.name}`,
    remediation: SCAN_RULE_REMEDIATION.custom,
    regex,
    valueGroup: 0,
  };
}

export function compileScanRules(policy: ResolvedScanPolicy): CompiledScanRules {
  const customRules = policy.customRules.map((rule, index) => compileCustomRule(rule, index));
  return {
    lineRules: [
      ...BUILTIN_LINE_RULES.map((rule) => ({
        ...rule,
        regex: new RegExp(rule.regex.source, rule.regex.flags),
        ...(rule.contextPattern === undefined
          ? {}
          : { contextPattern: new RegExp(rule.contextPattern.source, rule.contextPattern.flags) }),
      })),
      ...customRules,
    ],
    pathRules: BUILTIN_PATH_RULES,
    customRules,
  };
}

/** 规则包 v1 摘要（供 Studio / status 展示；不含自定义规则）。 */
export function listBuiltinScanRules(): readonly ScanRuleSummary[] {
  return [
    ...BUILTIN_LINE_RULES.map((rule) => ({
      id: rule.id,
      name: rule.name,
      category: rule.category,
      level: rule.level,
      kind: 'pattern' as const,
    })),
    ...BUILTIN_PATH_RULES.map((rule) => ({
      id: rule.id,
      name: rule.name,
      category: 'file' as const,
      level: rule.level,
      kind: 'path' as const,
    })),
    {
      id: 'entropy',
      name: '高熵串（base64 / hex）',
      category: 'entropy',
      level: 'L3',
      kind: 'entropy',
    },
  ];
}

export const BUILTIN_LINE_RULE_COUNT = BUILTIN_LINE_RULES.length;
export const BUILTIN_PATH_RULE_COUNT = BUILTIN_PATH_RULES.length;
