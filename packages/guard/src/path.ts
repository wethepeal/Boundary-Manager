import { realpathSync as nodeRealpathSync } from 'node:fs';
import { basename, dirname, resolve as nodeResolve } from 'node:path';

export class GuardPathError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'GuardPathError';
    this.code = code;
  }
}

export interface NormalizeGuardPathOptions {
  /** 相对路径的基准目录；必须是绝对路径。 */
  readonly base?: string;
  /** 默认按 Windows 语义做大小写不敏感归一化。 */
  readonly caseInsensitive?: boolean;
}

export function looksLikeWindowsAbsolutePath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\/.test(value) || /^\/\/[^/]/.test(value);
}

export function isAbsoluteGuardPath(value: string): boolean {
  return (
    /^[A-Za-z]:[\\/]/.test(value) ||
    /^\\\\/.test(value) ||
    value.startsWith('/') ||
    value.startsWith('//')
  );
}

/**
 * 纯函数路径规范化（不访问文件系统）：
 * - 统一分隔符为 `/`
 * - 去 `\\?\` / `\\.\` 设备前缀，把 `\\?\UNC\` 转成 UNC
 * - 折叠 `.` / `..`，根目录处 `..` 截断
 * - 默认小写（Windows 大小写不敏感）
 * - 保留 UNC 根与盘符根
 */
export function normalizeGuardPath(input: string, options: NormalizeGuardPathOptions = {}): string {
  if (typeof input !== 'string' || input.trim() === '') {
    throw new GuardPathError('BM_GUARD_INVALID_PATH', '路径不能为空');
  }
  const caseInsensitive = options.caseInsensitive !== false;
  let value = input.replace(/\\/g, '/');

  if (/^\/\/\?\/UNC\//i.test(value)) value = `//${value.slice(8)}`;
  else if (/^\/\/\?\/[A-Za-z]:\//.test(value)) value = value.slice(4);
  else if (/^\/\/\.\//.test(value)) value = value.slice(4);

  const isUnc = value.startsWith('//');
  const isPosixRoot = !isUnc && value.startsWith('/');
  const drive = /^([A-Za-z]):(.*)$/.exec(isUnc ? '' : value);

  if (!isUnc && !isPosixRoot && drive === null) {
    if (options.base === undefined || options.base === '') {
      throw new GuardPathError(
        'BM_GUARD_RELATIVE_PATH',
        `守卫路径必须是规范绝对路径，或以 base 解析的相对路径：${input}`,
      );
    }
    const base = normalizeGuardPath(options.base, { caseInsensitive });
    return normalizeGuardPath(`${base}/${value}`, { caseInsensitive });
  }

  let prefix: string;
  let rawSegments: string[];
  if (isUnc) {
    rawSegments = value
      .slice(2)
      .split('/')
      .filter((segment) => segment.length > 0);
    if (rawSegments.length < 2) {
      throw new GuardPathError('BM_GUARD_INVALID_PATH', `UNC 路径缺少 server/share：${input}`);
    }
    const server = rawSegments[0] ?? '';
    const share = rawSegments[1] ?? '';
    prefix = `//${caseInsensitive ? server.toLowerCase() : server}/${
      caseInsensitive ? share.toLowerCase() : share
    }`;
    rawSegments = rawSegments.slice(2);
  } else if (drive !== null) {
    const driveLetter = drive[1] ?? '';
    prefix = `${caseInsensitive ? driveLetter.toLowerCase() : driveLetter}:`;
    rawSegments = (drive[2] ?? '').split('/').filter((segment) => segment.length > 0);
  } else {
    prefix = '';
    rawSegments = value
      .slice(1)
      .split('/')
      .filter((segment) => segment.length > 0);
  }

  const segments: string[] = [];
  for (const segment of rawSegments) {
    if (segment === '.' || segment === '') continue;
    if (segment === '..') {
      if (segments.length > 0) segments.pop();
      continue;
    }
    segments.push(caseInsensitive ? segment.toLowerCase() : segment);
  }

  const body = segments.join('/');
  if (isUnc) return body === '' ? prefix : `${prefix}/${body}`;
  if (drive !== null) return body === '' ? `${prefix}/` : `${prefix}/${body}`;
  return body === '' ? '/' : `/${body}`;
}

export function splitGuardPath(normalizedPath: string): readonly string[] {
  return normalizedPath.split('/');
}

export function joinGuardPathParts(parts: readonly string[]): string {
  return parts.join('/');
}

/** 前缀匹配必须落在路径段边界上，避免父目录前缀误匹配同前缀的兄弟目录。 */
export function guardPathMatches(
  candidateNormalized: string,
  rulePathOrParts: string | readonly string[],
): boolean {
  const prefix =
    typeof rulePathOrParts === 'string' ? rulePathOrParts : joinGuardPathParts(rulePathOrParts);
  if (prefix === '' || candidateNormalized === prefix) return candidateNormalized === prefix;
  if (prefix.endsWith('/')) return candidateNormalized.startsWith(prefix);
  return candidateNormalized.startsWith(`${prefix}/`);
}

export interface CanonicalizeGuardPathOptions {
  readonly cwd?: string;
  /** 测试可注入；默认使用 Node 原生 realpath（Windows 上会展开 8.3 短名与符号链接）。 */
  readonly realpathSync?: (path: string) => string;
  readonly caseInsensitive?: boolean;
}

function isNotFound(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'EINVAL';
}

/**
 * 规范化到真实路径：符号链接、8.3 短名、大小写、`..`、UNC 都在这里收敛。
 * 目标不存在时，向后寻找最近的已存在父目录解析链接，再拼回不存在的尾段。
 * 不抛路径解析异常：失败时退回到词法规范化结果（仍保持 fail-closed 的匹配语义）。
 */
export function canonicalizeGuardPath(
  input: string,
  options: CanonicalizeGuardPathOptions = {},
): string {
  const base = options.cwd;
  const lexical = normalizeGuardPath(input, {
    ...(base === undefined ? {} : { base }),
    ...(options.caseInsensitive === undefined ? {} : { caseInsensitive: options.caseInsensitive }),
  });

  // 在非 Windows 主机上测试/编译 Windows 规则路径时，不把 Windows 路径交给宿主文件系统。
  if (process.platform !== 'win32' && looksLikeWindowsAbsolutePath(input)) return lexical;

  const realpathSync = options.realpathSync ?? ((value: string) => nodeRealpathSync.native(value));
  let resolved: string;
  try {
    resolved = isAbsoluteGuardPath(input) ? input : nodeResolve(base ?? process.cwd(), input);
  } catch {
    return lexical;
  }

  let current = resolved;
  const tail: string[] = [];
  for (let depth = 0; depth < 4096; depth += 1) {
    try {
      const real = realpathSync(current);
      const rebuilt = tail.length === 0 ? real : nodeResolve(real, ...tail.reverse());
      return normalizeGuardPath(rebuilt, {
        ...(options.caseInsensitive === undefined
          ? {}
          : { caseInsensitive: options.caseInsensitive }),
      });
    } catch (error) {
      if (!isNotFound(error)) break;
      const parent = dirname(current);
      if (parent === current) break;
      tail.push(basename(current));
      current = parent;
    }
  }
  return lexical;
}
