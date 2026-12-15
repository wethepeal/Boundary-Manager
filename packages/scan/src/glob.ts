/**
 * 极简 glob 匹配（扫描白/黑名单用）：
 * - `*` 匹配单层非 `/` 字符，`?` 匹配单个非 `/` 字符，`**` 匹配任意层；
 * - 模式不带 `/` 时匹配任意层级中的文件名/目录名（类似 .gitignore）；
 * - 模式以 `/` 结尾时按目录前缀匹配（匹配该目录下所有内容）；
 * - 无通配符的多段模式同时匹配该路径本身与其子路径。
 */

const REGEX_SPECIAL = /[.+^${}()|[\]\\]/g;

function normalizePattern(pattern: string): string {
  let normalized = pattern.replace(/\\/g, '/').trim();
  while (normalized.startsWith('./')) normalized = normalized.slice(2);
  while (normalized.startsWith('/')) normalized = normalized.slice(1);
  return normalized;
}

function globBodyToRegex(body: string): string {
  let out = '';
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index] ?? '';
    if (char === '*') {
      let run = 1;
      while (body[index + run] === '*') run += 1;
      if (run >= 2) {
        index += run - 1;
        if (body[index + 1] === '/') {
          out += '(?:.*/)?';
          index += 1;
        } else {
          out += '.*';
        }
      } else {
        out += '[^/]*';
      }
      continue;
    }
    if (char === '?') {
      out += '[^/]';
      continue;
    }
    if (REGEX_SPECIAL.test(char)) {
      out += `\\${char}`;
    } else {
      out += char;
    }
  }
  return out;
}

interface CompiledPattern {
  readonly body: string;
  readonly hasSlash: boolean;
  readonly dirOnly: boolean;
  readonly hasWildcard: boolean;
  readonly segmentRegex?: RegExp;
  readonly pathRegex?: RegExp;
  readonly prefixRegex?: RegExp;
}

export interface PathMatcher {
  matches(relativePath: string): boolean;
  readonly patterns: readonly string[];
}

function compilePattern(raw: string): CompiledPattern | undefined {
  const normalized = normalizePattern(raw);
  if (normalized === '') return undefined;
  const dirOnly = normalized.endsWith('/');
  const body = normalized.replace(/\/+$/, '');
  if (body === '') return undefined;
  const hasSlash = body.includes('/');
  const hasWildcard = /[*?]/.test(body);
  if (!hasSlash) {
    return {
      body,
      hasSlash,
      dirOnly,
      hasWildcard,
      segmentRegex: new RegExp(`^${globBodyToRegex(body)}$`),
    };
  }
  const pathRegex = new RegExp(`^${globBodyToRegex(body)}$`);
  const prefixRegex = new RegExp(`^${globBodyToRegex(body)}/`);
  return { body, hasSlash, dirOnly, hasWildcard, pathRegex, prefixRegex };
}

function matchesCompiled(pattern: CompiledPattern, path: string): boolean {
  if (!pattern.hasSlash) {
    for (const segment of path.split('/')) {
      if (pattern.segmentRegex?.test(segment) === true) return true;
    }
    return false;
  }
  if (pattern.pathRegex?.test(path) === true) return true;
  if (pattern.dirOnly === true && pattern.prefixRegex?.test(path) === true) return true;
  if (pattern.hasWildcard === false && path.startsWith(`${pattern.body}/`)) return true;
  return false;
}

export function compileGlobMatcher(patterns: readonly string[]): PathMatcher {
  const compiled: CompiledPattern[] = [];
  for (const pattern of patterns) {
    const item = compilePattern(pattern);
    if (item !== undefined) compiled.push(item);
  }
  const normalizedPatterns = compiled.map((item) => item.body);
  return {
    patterns: normalizedPatterns,
    matches(relativePath: string): boolean {
      const path = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
      if (path === '') return false;
      if (compiled.length === 0) return false;
      for (const pattern of compiled) {
        if (matchesCompiled(pattern, path)) return true;
      }
      return false;
    },
  };
}

export function matchGlobPattern(pattern: string, relativePath: string): boolean {
  const compiled = compilePattern(pattern);
  if (compiled === undefined) return false;
  const path = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
  return path !== '' && matchesCompiled(compiled, path);
}
