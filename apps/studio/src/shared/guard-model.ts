import type { BoundaryConfig } from './types';

export interface GuardBits {
  readonly read: boolean;
  readonly write: boolean;
  readonly exec: boolean;
}

export function bitsFromLevel(level: number): GuardBits {
  return {
    read: (level & 4) !== 0,
    write: (level & 2) !== 0,
    exec: (level & 1) !== 0,
  };
}

export function levelFromBits(bits: GuardBits): number {
  return (bits.read ? 4 : 0) | (bits.write ? 2 : 0) | (bits.exec ? 1 : 0);
}

export function levelLabel(level: number): string {
  return `${level & 4 ? 'r' : '-'}${level & 2 ? 'w' : '-'}${level & 1 ? 'e' : '-'}`;
}

/** 浏览器端路径比较键：与策略内核的 Windows 语义一致（/ 分隔、小写、折叠 . / ..）。 */
export function normalizePathKey(input: string): string {
  let value = input.replace(/\\/g, '/');
  const isUnc = value.startsWith('//');
  const drive = /^([A-Za-z]):(\/.*)?$/.exec(isUnc ? '' : value);
  let prefix = '';
  let segments: string[];
  if (isUnc) {
    segments = value
      .slice(2)
      .split('/')
      .filter((segment) => segment !== '');
    const server = (segments.shift() ?? '').toLowerCase();
    const share = (segments.shift() ?? '').toLowerCase();
    prefix = `//${server}/${share}`;
  } else if (drive !== null) {
    const driveLetter = (drive[1] ?? '').toLowerCase();
    prefix = `${driveLetter}:`;
    segments = (drive[2] ?? '/').split('/').filter((segment) => segment !== '');
  } else if (value.startsWith('/')) {
    segments = value
      .slice(1)
      .split('/')
      .filter((segment) => segment !== '');
  } else {
    segments = value.split('/').filter((segment) => segment !== '');
  }
  const out: string[] = [];
  for (const segment of segments) {
    if (segment === '.' || segment === '') continue;
    if (segment === '..') {
      if (out.length > 0) out.pop();
      continue;
    }
    out.push(segment.toLowerCase());
  }
  if (prefix.startsWith('//')) return out.length === 0 ? prefix : `${prefix}/${out.join('/')}`;
  if (prefix !== '') return out.length === 0 ? `${prefix}/` : `${prefix}/${out.join('/')}`;
  return out.length === 0 ? '/' : `/${out.join('/')}`;
}

export function pathPrefixMatches(pathKey: string, prefixPath: string): boolean {
  const prefix = normalizePathKey(prefixPath);
  if (pathKey === prefix) return true;
  if (prefix.endsWith('/')) return pathKey.startsWith(prefix);
  return pathKey.startsWith(`${prefix}/`);
}

export interface FlattenedRule {
  readonly id: string;
  readonly path: string;
  readonly pathKey: string;
  readonly level: number;
  readonly exception: boolean;
  readonly parentRuleId?: string;
  readonly note?: string;
}

export function flattenRules(config: BoundaryConfig): FlattenedRule[] {
  const out: FlattenedRule[] = [];
  (config.guard.rules ?? []).forEach((rule, index) => {
    if (rule.enabled === false) return;
    const baseId = rule.id ?? `guard-${index + 1}`;
    out.push({
      id: baseId,
      path: rule.path,
      pathKey: normalizePathKey(rule.path),
      level: rule.level,
      exception: false,
      ...(rule.note === undefined ? {} : { note: rule.note }),
    });
    (rule.exceptions ?? []).forEach((exception, exceptionIndex) => {
      if (exception.enabled === false) return;
      out.push({
        id: exception.id ?? `${baseId}~exception-${exceptionIndex + 1}`,
        path: exception.path,
        pathKey: normalizePathKey(exception.path),
        level: exception.level,
        exception: true,
        parentRuleId: baseId,
        ...(exception.note === undefined ? {} : { note: exception.note }),
      });
    });
  });
  return out;
}

export function defaultUnmatchedLevel(config: BoundaryConfig): number {
  return (config.guard.defaults?.unmatched ?? 'allow') === 'deny' ? 0 : 7;
}

export interface EffectiveRule {
  readonly level: number;
  readonly rule?: FlattenedRule;
  /** 路径本身是否有显式规则/例外（不是从祖先继承）。 */
  readonly explicit: boolean;
}

export function effectiveRuleForPath(config: BoundaryConfig, rawPath: string): EffectiveRule {
  const key = normalizePathKey(rawPath);
  const rules = flattenRules(config);
  let best: FlattenedRule | undefined;
  let bestLength = -1;
  for (const rule of rules) {
    if (!pathPrefixMatches(key, rule.path)) continue;
    if (rule.pathKey.length > bestLength) {
      best = rule;
      bestLength = rule.pathKey.length;
    } else if (rule.pathKey.length === bestLength && rule.exception && best?.exception !== true) {
      best = rule;
    }
  }
  if (best === undefined) {
    return { level: defaultUnmatchedLevel(config), explicit: false };
  }
  return {
    level: best.level,
    rule: best,
    explicit: best.pathKey === key,
  };
}

/** 找到路径上的显式顶层规则（用于编辑例外列表）。 */
export function findRuleByPath(
  config: BoundaryConfig,
  rawPath: string,
  id?: string,
): NonNullable<BoundaryConfig['guard']['rules']>[number] | undefined {
  const key = normalizePathKey(rawPath);
  return (config.guard.rules ?? []).find((rule, index) => {
    if (id !== undefined && (rule.id ?? `guard-${index + 1}`) === id) return true;
    return normalizePathKey(rule.path) === key;
  });
}
