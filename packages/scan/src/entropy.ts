import { HEX_DIGEST_LENGTHS, hasSecretDiversity } from './placeholder.js';

/** Shannon 熵（bits/char）。 */
export function shannonEntropy(value: string): number {
  if (value.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const char of value) {
    counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

export interface EntropyCandidate {
  readonly token: string;
  readonly index: number;
  readonly length: number;
  readonly entropy: number;
  readonly kind: 'base64' | 'hex';
}

export interface EntropyScanOptions {
  /** base64 阈值（bits/char，默认 4.0）。hex 字母表最大熵仅 4.0，按 threshold - 1 判定。 */
  readonly threshold: number;
  readonly enabled?: boolean;
}

export interface Span {
  readonly start: number;
  readonly end: number;
}

const TOKEN_PATTERN = /[A-Za-z0-9+/_-]{20,}={0,2}/g;
const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const HASH_CONTEXT_PATTERN =
  /(?:sha(?:1|224|256|384|512)|md5|blake2|hash|digest|checksum|integrity|etag|fingerprint|commit|oid)/i;

function overlaps(spans: readonly Span[], start: number, end: number): boolean {
  for (const span of spans) {
    if (start < span.end && end > span.start) return true;
  }
  return false;
}

function digestLikeBase64(token: string): boolean {
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(token)) return false;
  const unpadded = token.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/');
  const padLength = (4 - (unpadded.length % 4)) % 4;
  if (padLength === 3) return false;
  try {
    const bytes = Buffer.from(unpadded + '='.repeat(padLength), 'base64').length;
    return bytes === 16 || bytes === 20 || bytes === 32 || bytes === 64;
  } catch {
    return false;
  }
}

/**
 * 在单行内寻找高熵串（base64 / hex，长度 ≥ 20）。
 * 排除：UUID、标准长度 hex 摘要、摘要上下文中的 base64 摘要、CSS 颜色值、
 * 路径形 token、已命中其他规则的区间（overlaps）。
 */
export function detectEntropyInLine(
  line: string,
  options: EntropyScanOptions,
  excludedSpans: readonly Span[] = [],
): EntropyCandidate[] {
  if (options.enabled === false) return [];
  if (line.length < 20) return [];
  if (line.includes('data:image/')) return [];
  const results: EntropyCandidate[] = [];
  TOKEN_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_PATTERN.exec(line)) !== null) {
    const token = match[0];
    if (token === '') {
      TOKEN_PATTERN.lastIndex += 1;
      continue;
    }
    const start = match.index;
    const end = start + token.length;
    if (overlaps(excludedSpans, start, end)) continue;
    if (token.length > 4096) continue;
    const core = token.replace(/=+$/, '');
    if (core.length < 20) continue;
    if (UUID_PATTERN.test(token)) continue;
    if (core.startsWith('/') || core.endsWith('/') || core.includes('//')) continue;
    if (core.includes('.')) continue;
    // 去掉两端可能粘上的下划线/连字符（标识符边界）重新计算。
    const candidate = core.replace(/^[_-]+/, '').replace(/[_-]+$/, '');
    if (candidate.length < 20) continue;
    const hex = /^[0-9a-fA-F]+$/.test(candidate);
    if (hex) {
      if (HEX_DIGEST_LENGTHS.has(candidate.length)) continue;
      if (HASH_CONTEXT_PATTERN.test(line)) continue;
      const entropy = shannonEntropy(candidate);
      // hex 字母表上限为 4 bits/char，默认阈值 4.0 时按 threshold-1 判定。
      const effectiveThreshold = Math.max(2, options.threshold - 1);
      if (entropy < effectiveThreshold) continue;
      if (!/[0-9]/.test(candidate) || !/[a-fA-F]/.test(candidate)) continue;
      results.push({
        token: candidate,
        index: start,
        length: candidate.length,
        entropy,
        kind: 'hex',
      });
      continue;
    }
    const entropy = shannonEntropy(candidate);
    if (entropy < options.threshold) continue;
    if (!/[a-z]/.test(candidate) || !/[A-Z]/.test(candidate) || !/[0-9]/.test(candidate)) continue;
    if (!hasSecretDiversity(candidate)) continue;
    // 含 `/` 的 token：要求长度是 4 的倍数，避开路径/URL 片段。
    if (candidate.includes('/') && candidate.length % 4 !== 0) continue;
    if (candidate.includes('/') && !/[+]/.test(candidate) && !candidate.includes('=')) {
      // 纯路径形状（无可疑 base64 字符）时跳过。
      if (/^(?:[A-Za-z0-9_-]+\/)+[A-Za-z0-9_.-]+$/.test(candidate)) continue;
    }
    if (HASH_CONTEXT_PATTERN.test(line) && digestLikeBase64(candidate)) continue;
    results.push({
      token: candidate,
      index: start,
      length: candidate.length,
      entropy,
      kind: 'base64',
    });
  }
  return results;
}
