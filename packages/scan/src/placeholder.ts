/**
 * 占位符/示例值判定：用于降低通用赋值规则与 DSN 规则的假阳性。
 * 注意：强结构规则（固定前缀的 token、私钥块等）不使用该判定，
 * 因此已知测试向量（如 AWS 文档示例键）仍会命中。
 */

const EXACT_PLACEHOLDERS = new Set([
  'password',
  'passwd',
  'pass',
  'pwd',
  'secret',
  'changeme',
  'change_me',
  'change-me',
  'root',
  'admin',
  'test',
  'example',
  'sample',
  'dummy',
  'none',
  'null',
  'undefined',
  'true',
  'false',
  'todo',
  'fixme',
  'redacted',
  'placeholder',
]);

const PLACEHOLDER_PATTERN =
  /(?:example|placeholder|changeme|change[_-]?me|dummy|redacted|your[_-]?|replace[_-]?me|insert[_-]?here|put[_-]?your|sample[_-]?|fake[_-]?|mock[_-]?|todo|fixme|xxxx+|\*{4,}|\.{4,}|<[^>]*>|\$\{|\{\{|%\(|process\.env|os\.environ|import\.meta\.env)/i;

export function looksLikePlaceholder(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === '') return true;
  if (EXACT_PLACEHOLDERS.has(trimmed.toLowerCase())) return true;
  if (PLACEHOLDER_PATTERN.test(trimmed)) return true;
  if (/^(.)\1{3,}$/.test(trimmed)) return true;
  if (/^[x*.\-_0]+$/i.test(trimmed)) return true;
  return false;
}

/** 判断字符串是否具有足够“随机/多样”的字符构成，避免把长单词/路径当成秘密。 */
export function hasSecretDiversity(value: string): boolean {
  const distinct = new Set(value);
  if (distinct.size < 6) return false;
  const hasLower = /[a-z]/.test(value);
  const hasUpper = /[A-Z]/.test(value);
  const hasDigit = /[0-9]/.test(value);
  if (!hasDigit) return false;
  return (hasLower && hasUpper) || (hasLower && hasDigit) || (hasUpper && hasDigit);
}

/** 常见摘要长度（hex 字符数）：sha1=40、sha256=64、md5=32、sha512=128。 */
export const HEX_DIGEST_LENGTHS: ReadonlySet<number> = new Set([32, 40, 64, 128]);
