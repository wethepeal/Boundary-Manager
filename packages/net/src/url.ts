import type { UrlRuleKind, UrlRuleMode } from './types.js';

export class NetUrlError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'NetUrlError';
    this.code = code;
  }
}

export const NET_INVALID_URL = 'BM_NET_INVALID_URL';
export const NET_BLOCKED_SCHEME = 'BM_NET_BLOCKED_SCHEME';
export const NET_INVALID_PATTERN = 'BM_NET_INVALID_PATTERN';

export interface NormalizedUrl {
  readonly scheme: 'http' | 'https';
  /** 小写、punycode（xn--）、去尾点后的主机名；IPv6 保留方括号。 */
  readonly host: string;
  /** null 表示协议默认端口（80/443）；非默认端口保留。 */
  readonly port: number | null;
  /** 以 / 开头、已解析点段的路径。 */
  readonly path: string;
  /** 含前导 ? 的查询串；没有则为空串。 */
  readonly query: string;
  /** 用于判定与审计的规范 URL：去 userinfo、去锚点、默认端口省略、host 小写去尾点。 */
  readonly canonical: string;
  readonly raw: string;
  readonly hadUserinfo: boolean;
  readonly hadTrailingDot: boolean;
}

export type NetTargetClassification =
  | { readonly kind: 'url'; readonly url: NormalizedUrl }
  | { readonly kind: 'skip'; readonly reason: string }
  | { readonly kind: 'error'; readonly code: string; readonly message: string };

const BLOCKED_SCHEMES = new Set([
  'javascript',
  'data',
  'file',
  'vbscript',
  'blob',
  'ftp',
  'ws',
  'wss',
  'about',
  'chrome',
  'edge',
  'res',
]);

function schemeOf(value: string): string | undefined {
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(value);
  return match?.[1]?.toLowerCase();
}

/**
 * 把一个网络目标值分类为：可判定的 http/https URL、可跳过的伪目标（DSH web_search 的 search: 前缀）、
 * 或阻断性的非法/不支持协议目标。
 */
export function classifyNetTarget(input: string): NetTargetClassification {
  if (typeof input !== 'string') {
    return { kind: 'error', code: NET_INVALID_URL, message: '目标不是字符串' };
  }
  const trimmed = input.trim();
  if (trimmed === '') {
    return { kind: 'error', code: NET_INVALID_URL, message: '目标 URL 为空' };
  }
  if (/^search:/i.test(trimmed)) {
    // DSH web_search 归一化得到的伪目标（search:<query>），不是可解析的 URL。
    return { kind: 'skip', reason: 'search: 伪目标（web_search），不做域名判定' };
  }
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    const scheme = schemeOf(trimmed);
    if (scheme !== undefined && BLOCKED_SCHEMES.has(scheme)) {
      return {
        kind: 'error',
        code: NET_BLOCKED_SCHEME,
        message: `不支持的 URL 协议：${scheme}`,
      };
    }
    return {
      kind: 'error',
      code: NET_INVALID_URL,
      message: `无法解析为 URL（需要 http:// 或 https:// 绝对地址）：${trimmed.slice(0, 120)}`,
    };
  }
  const scheme = schemeOf(trimmed);
  if (scheme !== 'http' && scheme !== 'https') {
    return {
      kind: 'error',
      code: NET_BLOCKED_SCHEME,
      message: `不支持的 URL 协议：${scheme ?? 'unknown'}（仅允许 http / https）`,
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      kind: 'error',
      code: NET_INVALID_URL,
      message: `无法解析为 URL：${trimmed.slice(0, 120)}`,
    };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      kind: 'error',
      code: NET_BLOCKED_SCHEME,
      message: `不支持的 URL 协议：${parsed.protocol.replace(/:$/, '')}`,
    };
  }
  let host = parsed.hostname;
  const hadTrailingDot = host.endsWith('.');
  while (host.endsWith('.')) host = host.slice(0, -1);
  if (host === '') {
    return { kind: 'error', code: NET_INVALID_URL, message: 'URL 缺少主机名' };
  }
  const path = parsed.pathname === '' ? '/' : parsed.pathname;
  const query = parsed.search;
  const portText = parsed.port;
  const port = portText === '' ? null : Number(portText);
  if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    return { kind: 'error', code: NET_INVALID_URL, message: `URL 端口非法：${portText}` };
  }
  const origin = `${parsed.protocol}//${host}${port === null ? '' : `:${port}`}`;
  const canonical = `${origin}${path}${query}`;
  return {
    kind: 'url',
    url: {
      scheme: parsed.protocol === 'https:' ? 'https' : 'http',
      host,
      port,
      path,
      query,
      canonical,
      raw: input,
      hadUserinfo: parsed.username !== '' || parsed.password !== '',
      hadTrailingDot,
    },
  };
}

/** 规范化 URL；非法或不支持的协议抛 NetUrlError（fail-closed 由调用方决定）。 */
export function normalizeNetUrl(input: string): NormalizedUrl {
  const classification = classifyNetTarget(input);
  if (classification.kind === 'url') return classification.url;
  if (classification.kind === 'skip') {
    throw new NetUrlError(NET_INVALID_URL, classification.reason);
  }
  throw new NetUrlError(classification.code, classification.message);
}

function cacheSet<K, V>(cache: Map<K, V>, key: K, value: V, limit = 4096): void {
  if (cache.size >= limit) cache.clear();
  cache.set(key, value);
}

/**
 * 规范化 host 模式：小写、去尾点、非 ASCII 转 punycode；支持 `*.` 前缀与 `*`。
 * 不接受端口、路径与空格（端口请使用 path 规则或单独字段）。
 */
export function normalizeHostPattern(pattern: string): string {
  if (typeof pattern !== 'string') {
    throw new NetUrlError(NET_INVALID_PATTERN, 'host 模式必须是字符串');
  }
  let value = pattern.trim().toLowerCase();
  if (value === '') {
    throw new NetUrlError(NET_INVALID_PATTERN, 'host 模式不能为空');
  }
  if (value === '*') return '*';
  if (/[\s/?#@\\]/.test(value)) {
    throw new NetUrlError(
      NET_INVALID_PATTERN,
      `host 模式不能包含空白、路径分隔符或端口：${pattern}`,
    );
  }
  let wildcard = '';
  if (value.startsWith('*.')) {
    wildcard = '*.';
    value = value.slice(2);
  }
  if (value.includes('*')) {
    throw new NetUrlError(NET_INVALID_PATTERN, `host 模式中的通配符只支持 *. 前缀：${pattern}`);
  }
  if (value === '') {
    throw new NetUrlError(NET_INVALID_PATTERN, `host 模式缺少域名：${pattern}`);
  }
  if (value.startsWith('[')) {
    if (!value.endsWith(']')) {
      throw new NetUrlError(NET_INVALID_PATTERN, `IPv6 host 模式需要方括号：${pattern}`);
    }
    if (wildcard !== '') {
      throw new NetUrlError(NET_INVALID_PATTERN, `IPv6 不支持通配符子域：${pattern}`);
    }
    return value;
  }
  if (value.includes(':')) {
    throw new NetUrlError(
      NET_INVALID_PATTERN,
      `host 模式不能带端口（请使用 path 规则或浏览器配置）：${pattern}`,
    );
  }
  while (value.endsWith('.')) value = value.slice(0, -1);
  let ascii: string;
  try {
    ascii = new URL(`http://${value}`).hostname;
  } catch {
    throw new NetUrlError(NET_INVALID_PATTERN, `非法 host 模式：${pattern}`);
  }
  if (ascii === '' || /[\s/?#@]/.test(ascii)) {
    throw new NetUrlError(NET_INVALID_PATTERN, `非法 host 模式：${pattern}`);
  }
  while (ascii.endsWith('.')) ascii = ascii.slice(0, -1);
  return `${wildcard}${ascii}`;
}

function isIpLikeHost(host: string): boolean {
  if (host.startsWith('[')) return true;
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
}

export interface CompiledHostPattern {
  readonly pattern: string;
  readonly any: boolean;
  readonly wildcardOnly: boolean;
  readonly suffix: string;
  readonly exactOnly: boolean;
}

const hostPatternCache = new Map<string, CompiledHostPattern>();

export function compileHostPattern(pattern: string): CompiledHostPattern {
  const normalized = normalizeHostPattern(pattern);
  const cached = hostPatternCache.get(normalized);
  if (cached !== undefined) return cached;
  let compiled: CompiledHostPattern;
  if (normalized === '*') {
    compiled = {
      pattern: normalized,
      any: true,
      wildcardOnly: false,
      suffix: '',
      exactOnly: false,
    };
  } else if (normalized.startsWith('*.')) {
    const suffix = normalized.slice(2);
    compiled = {
      pattern: normalized,
      any: false,
      wildcardOnly: true,
      suffix,
      exactOnly: isIpLikeHost(suffix),
    };
  } else {
    compiled = {
      pattern: normalized,
      any: false,
      wildcardOnly: false,
      suffix: normalized,
      exactOnly: isIpLikeHost(normalized),
    };
  }
  cacheSet(hostPatternCache, normalized, compiled);
  return compiled;
}

function normalizeHostValue(host: string): string {
  let value = host.trim().toLowerCase();
  while (value.endsWith('.')) value = value.slice(0, -1);
  return value;
}

/** 按 label 边界匹配 host：`example.com` 匹配自身与子域，但不匹配 evil.example.com.evil.net。 */
export function hostMatchesCompiled(host: string, compiled: CompiledHostPattern): boolean {
  const value = normalizeHostValue(host);
  if (compiled.any) return true;
  if (compiled.wildcardOnly) {
    return value !== compiled.suffix && value.endsWith(`.${compiled.suffix}`);
  }
  if (compiled.exactOnly) return value === compiled.suffix;
  return value === compiled.suffix || value.endsWith(`.${compiled.suffix}`);
}

export function hostMatchesPattern(host: string, pattern: string): boolean {
  return hostMatchesCompiled(host, compileHostPattern(pattern));
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function globToRegExp(pathPattern: string): RegExp {
  if (pathPattern.endsWith('/**')) {
    const prefix = pathPattern.slice(0, -3);
    return new RegExp(`^${escapeRegex(prefix)}(?:/.*)?$`);
  }
  let source = '';
  for (let index = 0; index < pathPattern.length; index += 1) {
    const char = pathPattern[index] ?? '';
    if (char === '*') {
      if (pathPattern[index + 1] === '*') {
        source += '.*';
        index += 1;
      } else {
        source += '[^/]*';
      }
    } else {
      source += escapeRegex(char);
    }
  }
  return new RegExp(`^${source}$`);
}

export interface CompiledPathPattern {
  readonly pattern: string;
  readonly normalizedPattern: string;
  readonly scheme?: 'http' | 'https';
  readonly host: CompiledHostPattern;
  readonly port?: number;
  readonly path: string;
  readonly glob: RegExp | null;
}

const pathPatternCache = new Map<string, CompiledPathPattern>();

export function compilePathRulePattern(pattern: string): CompiledPathPattern {
  if (typeof pattern !== 'string') {
    throw new NetUrlError(NET_INVALID_PATTERN, 'path 模式必须是字符串');
  }
  const cacheKey = pattern.trim();
  const cached = pathPatternCache.get(cacheKey);
  if (cached !== undefined) return cached;
  let value = pattern.trim();
  if (value === '') {
    throw new NetUrlError(NET_INVALID_PATTERN, 'path 模式不能为空');
  }
  let scheme: 'http' | 'https' | undefined;
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(value);
  if (schemeMatch !== null) {
    const name = (schemeMatch[1] ?? '').toLowerCase();
    if (name !== 'http' && name !== 'https') {
      throw new NetUrlError(NET_INVALID_PATTERN, `path 规则只支持 http/https 协议：${pattern}`);
    }
    scheme = name;
    value = value.slice(schemeMatch[0].length);
  }
  if (value.includes('://')) {
    throw new NetUrlError(NET_INVALID_PATTERN, `path 模式只能包含一个协议前缀：${pattern}`);
  }
  if (/[#?]/.test(value)) {
    throw new NetUrlError(
      NET_INVALID_PATTERN,
      `path 模式只匹配路径，不要包含查询串或锚点：${pattern}`,
    );
  }
  if (/\s/.test(value)) {
    throw new NetUrlError(NET_INVALID_PATTERN, `path 模式不能包含空白：${pattern}`);
  }
  const slashIndex = value.indexOf('/');
  const authority = slashIndex === -1 ? value : value.slice(0, slashIndex);
  let pathPart = slashIndex === -1 ? '/' : value.slice(slashIndex);
  if (authority === '') {
    throw new NetUrlError(NET_INVALID_PATTERN, `path 模式缺少域名：${pattern}`);
  }
  let hostPart = authority;
  let port: number | undefined;
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']');
    if (end === -1) {
      throw new NetUrlError(NET_INVALID_PATTERN, `IPv6 地址缺少 ]：${pattern}`);
    }
    hostPart = authority.slice(0, end + 1);
    const rest = authority.slice(end + 1);
    if (rest !== '') {
      if (!/^:\d+$/.test(rest)) {
        throw new NetUrlError(NET_INVALID_PATTERN, `path 模式端口非法：${pattern}`);
      }
      port = Number(rest.slice(1));
    }
  } else {
    const colon = authority.lastIndexOf(':');
    if (colon !== -1) {
      if (authority.indexOf(':') !== colon) {
        throw new NetUrlError(NET_INVALID_PATTERN, `IPv6 地址需要方括号：${pattern}`);
      }
      const portText = authority.slice(colon + 1);
      if (!/^\d+$/.test(portText)) {
        throw new NetUrlError(NET_INVALID_PATTERN, `path 模式端口非法：${pattern}`);
      }
      port = Number(portText);
      hostPart = authority.slice(0, colon);
    }
  }
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new NetUrlError(NET_INVALID_PATTERN, `path 模式端口必须在 1..65535：${pattern}`);
  }
  if (!pathPart.startsWith('/')) pathPart = `/${pathPart}`;
  const hasGlob = pathPart.includes('*');
  const glob = hasGlob ? globToRegExp(pathPart) : null;
  const normalizedPath =
    !hasGlob && pathPart.length > 1 && pathPart.endsWith('/') ? pathPart.slice(0, -1) : pathPart;
  const host = compileHostPattern(hostPart);
  const normalizedPattern = `${scheme === undefined ? '' : `${scheme}://`}${host.pattern}${
    port === undefined ? '' : `:${port}`
  }${normalizedPath}`;
  const compiled: CompiledPathPattern = {
    pattern,
    normalizedPattern,
    ...(scheme === undefined ? {} : { scheme }),
    host,
    ...(port === undefined ? {} : { port }),
    path: normalizedPath,
    glob,
  };
  cacheSet(pathPatternCache, cacheKey, compiled, 2048);
  return compiled;
}

function effectivePort(url: NormalizedUrl): number {
  if (url.port !== null) return url.port;
  return url.scheme === 'https' ? 443 : 80;
}

export function urlMatchesPathPattern(url: NormalizedUrl, compiled: CompiledPathPattern): boolean {
  if (compiled.scheme !== undefined && compiled.scheme !== url.scheme) return false;
  if (!hostMatchesCompiled(url.host, compiled.host)) return false;
  if (compiled.port !== undefined && effectivePort(url) !== compiled.port) return false;
  if (compiled.glob !== null) return compiled.glob.test(url.path);
  if (compiled.path === '/') return true;
  return url.path === compiled.path || url.path.startsWith(`${compiled.path}/`);
}

const REGEX_FLAGS = /^[ims]*$/;

export interface CompiledRegexPattern {
  readonly pattern: string;
  readonly normalizedPattern: string;
  readonly regex: RegExp;
}

const regexCache = new Map<string, CompiledRegexPattern>();

export function compileRegexRulePattern(pattern: string, flags?: string): CompiledRegexPattern {
  if (typeof pattern !== 'string' || pattern.trim() === '') {
    throw new NetUrlError(NET_INVALID_PATTERN, 'regex 模式不能为空');
  }
  const flagText = flags ?? '';
  if (!REGEX_FLAGS.test(flagText)) {
    throw new NetUrlError(NET_INVALID_PATTERN, `regex flags 只允许 i / m / s：${flagText}`);
  }
  const cacheKey = `${flagText}\u0000${pattern}`;
  const cached = regexCache.get(cacheKey);
  if (cached !== undefined) return cached;
  let regex: RegExp;
  try {
    regex = new RegExp(pattern, flagText);
  } catch (error) {
    throw new NetUrlError(
      NET_INVALID_PATTERN,
      `regex 模式非法：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const compiled: CompiledRegexPattern = { pattern, normalizedPattern: pattern, regex };
  cacheSet(regexCache, cacheKey, compiled, 2048);
  return compiled;
}

export interface CompiledUrlMatcher {
  readonly id: string;
  readonly kind: UrlRuleKind;
  readonly mode: UrlRuleMode;
  readonly pattern: string;
  readonly specificity: number;
  readonly matches: (url: NormalizedUrl) => boolean;
}

export interface UrlRuleMatchInput {
  readonly id: string;
  readonly kind: UrlRuleKind;
  readonly mode: UrlRuleMode;
  readonly pattern: string;
  readonly flags?: string;
}

const KIND_WEIGHT: Readonly<Record<UrlRuleKind, number>> = Object.freeze({
  host: 1,
  path: 2,
  regex: 3,
});

/**
 * 编译单条规则的匹配器。优先级（specificity）= kind 权重 * 1e6 + 模式长度；
 * 同等优先级时黑白冲突取更严格（黑名单优先）。
 */
export function compileUrlRuleMatcher(rule: UrlRuleMatchInput): CompiledUrlMatcher {
  const specificity = KIND_WEIGHT[rule.kind] * 1_000_000 + rule.pattern.trim().length;
  switch (rule.kind) {
    case 'host': {
      const host = compileHostPattern(rule.pattern);
      return {
        id: rule.id,
        kind: rule.kind,
        mode: rule.mode,
        pattern: rule.pattern,
        specificity,
        matches: (url) => hostMatchesCompiled(url.host, host),
      };
    }
    case 'path': {
      const compiled = compilePathRulePattern(rule.pattern);
      return {
        id: rule.id,
        kind: rule.kind,
        mode: rule.mode,
        pattern: rule.pattern,
        specificity,
        matches: (url) => urlMatchesPathPattern(url, compiled),
      };
    }
    case 'regex': {
      const compiled = compileRegexRulePattern(rule.pattern, rule.flags);
      return {
        id: rule.id,
        kind: rule.kind,
        mode: rule.mode,
        pattern: rule.pattern,
        specificity,
        matches: (url) => compiled.regex.test(url.canonical),
      };
    }
  }
}

export interface UrlRuleSelection {
  readonly matcher: CompiledUrlMatcher;
  readonly mode: UrlRuleMode;
}

export function selectBestUrlRule(
  url: NormalizedUrl,
  matchers: readonly CompiledUrlMatcher[],
): UrlRuleSelection | undefined {
  let best: CompiledUrlMatcher | undefined;
  for (const matcher of matchers) {
    if (!matcher.matches(url)) continue;
    if (
      best === undefined ||
      matcher.specificity > best.specificity ||
      (matcher.specificity === best.specificity &&
        matcher.mode === 'black' &&
        best.mode === 'white')
    ) {
      best = matcher;
    }
  }
  if (best === undefined) return undefined;
  return { matcher: best, mode: best.mode };
}
