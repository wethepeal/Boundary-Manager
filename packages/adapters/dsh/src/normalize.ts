import { createHash } from 'node:crypto';
import type {
  ActionConfidence,
  ActionKind,
  NormalizedAction,
  ResourceRef,
} from '@boundary-manager/core';
import { canonicalizeGuardPath, normalizeGuardPath } from '@boundary-manager/guard';
import { canonicalJson } from '@boundary-manager/policy';

export interface DshNormalizeContext {
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly turn?: number;
  readonly cwd?: string;
  /** 解析并规范化路径；base 缺省取 cwd。 */
  readonly resolvePath?: (value: string, base?: string) => string;
  /** 参数摘要器；插件传入 HMAC，缺省使用 SHA-256（仅用于非审计场景测试）。 */
  readonly argsDigest?: (args: unknown) => string;
}

interface ResolvedContext {
  readonly sessionId: string;
  readonly agentId?: string;
  readonly turn?: number;
  readonly cwd: string;
  readonly resolvePath: (value: string, base?: string) => string;
  readonly argsDigest: (args: unknown) => string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function defaultResolvePath(value: string, base?: string): string {
  try {
    return canonicalizeGuardPath(value, { cwd: base ?? process.cwd() });
  } catch {
    try {
      return normalizeGuardPath(value, { base: base ?? process.cwd() });
    } catch {
      return value.replace(/\\/g, '/');
    }
  }
}

function defaultArgsDigest(args: unknown): string {
  let text: string;
  try {
    text = canonicalJson(args);
  } catch {
    text = JSON.stringify(args ?? null);
  }
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

function resolveContext(context: DshNormalizeContext): ResolvedContext {
  const cwd = context.cwd ?? process.cwd();
  return {
    sessionId:
      typeof context.sessionId === 'string' && context.sessionId !== ''
        ? context.sessionId
        : 'unknown',
    ...(context.agentId === undefined ? {} : { agentId: context.agentId }),
    ...(context.turn === undefined ? {} : { turn: context.turn }),
    cwd,
    resolvePath: context.resolvePath ?? defaultResolvePath,
    argsDigest: context.argsDigest ?? defaultArgsDigest,
  };
}

function action(
  kind: ActionKind,
  targets: readonly ResourceRef[],
  confidence: ActionConfidence,
  tool: string,
  args: unknown,
  context: ResolvedContext,
): NormalizedAction {
  return {
    kind,
    targets,
    confidence,
    raw: { tool, argsDigest: context.argsDigest(args) },
    origin: {
      sessionId: context.sessionId,
      ...(context.agentId === undefined ? {} : { agentId: context.agentId }),
      ...(context.turn === undefined ? {} : { turn: context.turn }),
      cwd: context.cwd,
    },
  };
}

function pathTarget(value: string, context: ResolvedContext, base?: string): ResourceRef {
  let resolved: string;
  try {
    resolved = context.resolvePath(value, base ?? context.cwd);
  } catch {
    resolved = value;
  }
  return { type: 'path', value: resolved };
}

function stringField(args: Record<string, unknown>, names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = args[name];
    if (typeof value === 'string' && value.trim() !== '') return value;
  }
  return undefined;
}

function fsAction(
  tool: string,
  args: unknown,
  kind: ActionKind,
  pathFields: readonly string[],
  context: ResolvedContext,
  confidence: ActionConfidence = 'exact',
): NormalizedAction[] {
  if (!isRecord(args)) return [];
  const value = stringField(args, pathFields);
  if (value === undefined) return [];
  return [action(kind, [pathTarget(value, context)], confidence, tool, args, context)];
}

function parseApplyPatch(
  tool: string,
  args: unknown,
  context: ResolvedContext,
): NormalizedAction[] {
  if (!isRecord(args) || typeof args.input !== 'string') return [];
  const actions: NormalizedAction[] = [];
  let currentUpdate: string | undefined;
  for (const rawLine of args.input.split(/\r?\n/)) {
    const line = rawLine.trim();
    const add = /^\*\*\* Add File:\s*(.+)$/.exec(line);
    if (add?.[1] !== undefined) {
      actions.push(action('fs.write', [pathTarget(add[1], context)], 'exact', tool, args, context));
      currentUpdate = undefined;
      continue;
    }
    const update = /^\*\*\* Update File:\s*(.+)$/.exec(line);
    if (update?.[1] !== undefined) {
      currentUpdate = update[1];
      actions.push(
        action('fs.edit', [pathTarget(update[1], context)], 'exact', tool, args, context),
      );
      continue;
    }
    const remove = /^\*\*\* Delete File:\s*(.+)$/.exec(line);
    if (remove?.[1] !== undefined) {
      actions.push(
        action('fs.delete', [pathTarget(remove[1], context)], 'exact', tool, args, context),
      );
      currentUpdate = undefined;
      continue;
    }
    const move = /^\*\*\* Move to:\s*(.+)$/.exec(line);
    if (move?.[1] !== undefined && currentUpdate !== undefined) {
      actions.push(
        action('fs.write', [pathTarget(move[1], context)], 'exact', tool, args, context),
      );
      actions.push(
        action('fs.delete', [pathTarget(currentUpdate, context)], 'exact', tool, args, context),
      );
      currentUpdate = undefined;
    }
  }
  return actions;
}

function pathLike(value: string): boolean {
  if (value === '' || value.startsWith('-')) return false;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value)) return false;
  if (/^[$%@]/.test(value)) return false;
  if (/[?*<>|]/.test(value)) return false;
  if (
    value === '/' ||
    value === '.' ||
    value === '..' ||
    value === '/dev/null' ||
    value === 'nul'
  ) {
    return false;
  }
  return true;
}

function tokenizeSegment(segment: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote = '';
  for (let index = 0; index < segment.length; index += 1) {
    const char = segment[index] ?? '';
    if (quote !== '') {
      if (char === quote) quote = '';
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current !== '') {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += char;
  }
  if (current !== '') tokens.push(current);
  return tokens;
}

const POWERSHELL_PATH_OPTIONS: ReadonlySet<string> = new Set([
  '-path',
  '-literalpath',
  '-pspath',
  '-filepath',
]);

/**
 * 已知“取值不是路径”的 PowerShell 参数：跳过后面的值，避免把 UTF8 / 1 这类
 * 选项值解析成相对路径而产生伪 fs.read / fs.write / fs.delete。
 * 已知路径参数仍由 pathOptions 解析；未知选项保持保守，不猜测其后一个 token 的语义。
 */
const POWERSHELL_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  '-encoding',
  '-totalcount',
  '-tail',
  '-head',
  '-first',
  '-last',
  '-readcount',
  '-delimiter',
  '-stream',
  '-credential',
  '-erroraction',
  '-warningaction',
  '-informationaction',
  '-progressaction',
  '-errorvariable',
  '-warningvariable',
  '-informationvariable',
  '-outvariable',
  '-outbuffer',
  '-pipelinevariable',
  '-value',
  '-itemtype',
  '-width',
  '-inputobject',
]);

const OPTION_PATH_OPTIONS: ReadonlySet<string> = new Set([
  ...POWERSHELL_PATH_OPTIONS,
  '-destination',
  '--file',
  '-f',
]);

const HEAD_TAIL_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  '-n',
  '--lines',
  '-c',
  '--bytes',
  '-s',
  '--sleep-interval',
  '--pid',
]);

function pathArguments(
  tokens: readonly string[],
  options: {
    readonly pathOptions?: ReadonlySet<string>;
    readonly valueOptions?: ReadonlySet<string>;
  } = {},
): string[] {
  const out: string[] = [];
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index] ?? '';
    const option = token.toLowerCase();
    if (options.pathOptions?.has(option) === true) {
      const next = tokens[index + 1];
      if (next !== undefined && pathLike(next)) out.push(next);
      index += 1;
      continue;
    }
    if (options.valueOptions?.has(option) === true) {
      index += 1;
      continue;
    }
    if (!token.startsWith('-') && pathLike(token)) out.push(token);
  }
  return out;
}

function fileReadTokens(head: string, tokens: readonly string[]): string[] {
  if (head === 'get-content' || head === 'gc') {
    return pathArguments(tokens, {
      pathOptions: POWERSHELL_PATH_OPTIONS,
      valueOptions: POWERSHELL_VALUE_OPTIONS,
    });
  }
  if (head === 'head' || head === 'tail') {
    return pathArguments(tokens, { valueOptions: HEAD_TAIL_VALUE_OPTIONS });
  }
  return pathArguments(tokens);
}

function optionPath(tokens: readonly string[]): string[] {
  return pathArguments(tokens, {
    pathOptions: OPTION_PATH_OPTIONS,
    valueOptions: POWERSHELL_VALUE_OPTIONS,
  });
}

function parseShellCommand(
  command: string,
  context: ResolvedContext,
  base: string,
): { reads: string[]; writes: string[]; deletes: string[]; launches: string[] } {
  const reads: string[] = [];
  const writes: string[] = [];
  const deletes: string[] = [];
  const launches: string[] = [];
  const segments = command.split(/\r?\n|;|&&|\|\||\|/);
  for (const rawSegment of segments) {
    const segment = rawSegment.trim();
    if (segment === '') continue;
    const tokens = tokenizeSegment(segment);
    const head = (tokens[0] ?? '').toLowerCase();
    if (['cat', 'type', 'get-content', 'gc', 'head', 'tail', 'less', 'more'].includes(head)) {
      reads.push(...fileReadTokens(head, tokens));
    } else if (['rm', 'del', 'erase', 'remove-item', 'ri'].includes(head)) {
      deletes.push(...optionPath(tokens));
    } else if (['set-content', 'out-file', 'add-content', 'new-item', 'ni'].includes(head)) {
      writes.push(...optionPath(tokens));
    } else if (['cp', 'copy', 'copy-item', 'mv', 'move', 'move-item'].includes(head)) {
      const paths = optionPath(tokens);
      if (paths[0] !== undefined) reads.push(paths[0]);
      if (paths[1] !== undefined) writes.push(paths[1]);
      if (['mv', 'move', 'move-item'].includes(head) && paths[0] !== undefined) {
        deletes.push(paths[0]);
      }
    } else if (['sed', 'awk', 'grep', 'rg', 'findstr', 'select-string'].includes(head)) {
      for (let index = 1; index < tokens.length; index += 1) {
        const token = tokens[index] ?? '';
        if (!token.startsWith('-') && pathLike(token)) reads.push(token);
      }
    } else if (['start', 'start-process', 'saps', 'sajb'].includes(head)) {
      // 工具参数级 / 命令文本推断：Start-Process 与 cmd start 的启动目标映射为 app.launch 推断目标。
      let target: string | undefined;
      if (head === 'start') {
        for (let index = 1; index < tokens.length; index += 1) {
          const token = tokens[index] ?? '';
          if (token === '' || token.startsWith('-') || token.startsWith('/')) continue;
          target = token;
          break;
        }
      } else {
        for (let index = 1; index < tokens.length; index += 1) {
          const token = tokens[index] ?? '';
          if (token === '-FilePath' || token === '-Path') {
            const next = tokens[index + 1];
            if (next !== undefined && next !== '') target = next;
            break;
          }
        }
        if (target === undefined) {
          for (let index = 1; index < tokens.length; index += 1) {
            const token = tokens[index] ?? '';
            if (token === '' || token.startsWith('-')) continue;
            target = token;
            break;
          }
        }
      }
      if (target !== undefined && !/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) {
        launches.push(target);
      }
    }
    const redirect = /(?:^|\s)(>>?)\s*(?:"([^"]+)"|'([^']+)'|([^\s|;&]+))/.exec(segment);
    const target = redirect?.[2] ?? redirect?.[3] ?? redirect?.[4];
    if (target !== undefined && pathLike(target)) writes.push(target);
  }
  const resolveAll = (values: readonly string[]) => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const value of values) {
      let resolved: string;
      try {
        resolved = context.resolvePath(value, base);
      } catch {
        resolved = value;
      }
      if (seen.has(resolved)) continue;
      seen.add(resolved);
      out.push(resolved);
      if (out.length >= 24) break;
    }
    return out;
  };
  return {
    reads: resolveAll(reads),
    writes: resolveAll(writes),
    deletes: resolveAll(deletes),
    launches: launches.map((value) =>
      pathLike(value) && /[\\/]/.test(value) ? pathTarget(value, context, base).value : value,
    ),
  };
}

function normalizeShellTool(
  tool: string,
  args: unknown,
  context: ResolvedContext,
): NormalizedAction[] {
  if (!isRecord(args) || typeof args.command !== 'string') return [];
  const cwdBase = context.cwd;
  const workdir =
    typeof args.workdir === 'string' && args.workdir.trim() !== ''
      ? pathTarget(args.workdir, context, cwdBase).value
      : cwdBase;
  const isPowerShell = tool.startsWith('pwsh');
  // v1 只承诺 Windows；使用稳定的进程名以便 ExecAllowlist 按 basename 匹配。
  const shellName = isPowerShell ? 'pwsh.exe' : 'bash.exe';
  const actions: NormalizedAction[] = [
    action(
      'fs.exec',
      [
        { type: 'path', value: workdir },
        { type: 'process', value: shellName },
      ],
      'inferred',
      tool,
      args,
      context,
    ),
  ];
  const parsed = parseShellCommand(args.command, context, workdir);
  for (const value of parsed.reads) {
    actions.push(action('fs.read', [{ type: 'path', value }], 'inferred', tool, args, context));
  }
  for (const value of parsed.writes) {
    actions.push(action('fs.write', [{ type: 'path', value }], 'inferred', tool, args, context));
  }
  for (const value of parsed.deletes) {
    actions.push(action('fs.delete', [{ type: 'path', value }], 'inferred', tool, args, context));
  }
  for (const value of parsed.launches) {
    actions.push(
      action('app.launch', [{ type: 'process', value }], 'inferred', tool, args, context),
    );
  }
  return actions;
}

function normalizeWeb(tool: string, args: unknown, context: ResolvedContext): NormalizedAction[] {
  if (!isRecord(args)) return [];
  if (tool === 'web_fetch') {
    const url = stringField(args, ['url']);
    if (url === undefined) return [];
    return [action('net.request', [{ type: 'url', value: url }], 'exact', tool, args, context)];
  }
  const queries = Array.isArray(args.queries)
    ? args.queries.filter((item): item is string => typeof item === 'string')
    : typeof args.query === 'string'
      ? [args.query]
      : [];
  return queries.map((query) =>
    action(
      'net.request',
      [{ type: 'url', value: `search:${query}` }],
      'inferred',
      tool,
      args,
      context,
    ),
  );
}

function normalizeCua(tool: string, args: unknown, context: ResolvedContext): NormalizedAction[] {
  if (!isRecord(args)) return [];
  if (tool === 'computer_apps') {
    const name = typeof args.action === 'string' ? args.action : '';
    const query = stringField(args, ['query', 'name', 'app']);
    if (name === 'launch') {
      const target = query ?? 'unknown-app';
      return [
        action('app.launch', [{ type: 'process', value: target }], 'exact', tool, args, context),
      ];
    }
    const target = query ?? (typeof args.pid === 'number' ? `pid:${args.pid}` : 'desktop');
    return [
      action('app.attach', [{ type: 'process', value: target }], 'exact', tool, args, context),
    ];
  }
  if (tool === 'cua_run_code' || tool === 'run_code') {
    const code = typeof args.code === 'string' ? args.code : '';
    if (code === '') return [];
    const actions: NormalizedAction[] = [
      action('app.attach', [{ type: 'process', value: 'cua' }], 'inferred', tool, args, context),
    ];
    if (code.includes('launchApp')) {
      actions.push(
        action(
          'app.launch',
          [{ type: 'process', value: 'cua:launchApp' }],
          'inferred',
          tool,
          args,
          context,
        ),
      );
    }
    return actions;
  }
  if (tool === 'cua') {
    const method = typeof args.method === 'string' ? args.method : '';
    const params = isRecord(args.params) ? args.params : {};
    const target = stringField(params, ['appHandle', 'selector', 'windowId', 'name']) ?? 'desktop';
    if (method === 'launchApp' || method === 'getApp') {
      return [
        action('app.launch', [{ type: 'process', value: target }], 'exact', tool, args, context),
      ];
    }
    return [
      action('app.attach', [{ type: 'process', value: target }], 'exact', tool, args, context),
    ];
  }
  if (tool.startsWith('computer_') || tool.startsWith('cua')) {
    return [
      action(
        'app.attach',
        [{ type: 'process', value: 'desktop' }],
        'inferred',
        tool,
        args,
        context,
      ),
    ];
  }
  return [];
}

/**
 * Playwright MCP 浏览器工具（§6.2.2 工具参数通道）：navigate 与 tabs(new) 带 URL，
 * 映射为 net.navigate 以便 URL 名单判定；不带 URL 的点击/输入等仍由 CDP 通道负责。
 */
function normalizeBrowser(
  tool: string,
  args: unknown,
  context: ResolvedContext,
): NormalizedAction[] {
  if (!isRecord(args)) return [];
  const url = stringField(args, ['url']);
  if (url === undefined) return [];
  if (tool.endsWith('browser_tabs')) {
    const actionName = typeof args.action === 'string' ? args.action : '';
    if (actionName !== 'new') return [];
  }
  return [action('net.navigate', [{ type: 'url', value: url }], 'exact', tool, args, context)];
}

/**
 * 加密库 MCP 工具名匹配：raw 名（bm.secret.read / bm_secret_read）与经 DSH
 * 规范化后的公开名（mcp__boundary-manager__bm_secret_read_<12位哈希>）。
 */
function secretToolOf(tool: string): 'read' | 'use' | 'list' | undefined {
  let name = tool;
  if (name.startsWith('mcp__')) {
    const split = name.lastIndexOf('__');
    if (split !== -1) name = name.slice(split + 2);
  }
  const withoutHash = name.replace(/_[0-9a-f]{12}$/i, '');
  const match = /^bm[._]secret[._](read|use|list)$/i.exec(withoutHash);
  return match?.[1] as 'read' | 'use' | 'list' | undefined;
}

/**
 * DSH 工具语义映射（§7.1）：
 * read/write/edit/delete/grep/glob/bash/pwsh/web/cua -> NormalizedAction[]。
 */
export function normalizeDshTool(
  tool: string,
  args: unknown,
  rawContext: DshNormalizeContext = {},
): NormalizedAction[] {
  const context = resolveContext(rawContext);
  const secretTool = secretToolOf(tool);
  if (secretTool === 'list') return [];
  if (secretTool === 'read' || secretTool === 'use') {
    if (!isRecord(args)) return [];
    return [
      action(
        secretTool === 'read' ? 'secret.read' : 'secret.use',
        [{ type: 'secret', value: String(args.name ?? 'unknown') }],
        'exact',
        tool,
        args,
        context,
      ),
    ];
  }
  switch (tool) {
    case 'read':
    case 'read_image':
      return fsAction(tool, args, 'fs.read', ['file_path', 'path'], context);
    case 'write':
      return fsAction(tool, args, 'fs.write', ['file_path', 'path'], context);
    case 'edit':
      return fsAction(tool, args, 'fs.edit', ['file_path', 'path'], context);
    case 'delete':
    case 'remove':
    case 'unlink':
      return fsAction(tool, args, 'fs.delete', ['file_path', 'path'], context);
    case 'apply_patch':
      return parseApplyPatch(tool, args, context);
    case 'str_replace_editor': {
      if (!isRecord(args)) return [];
      const command = typeof args.command === 'string' ? args.command : '';
      if (command === 'view') {
        return fsAction(tool, args, 'fs.read', ['path'], context);
      }
      if (command === 'create') {
        return fsAction(tool, args, 'fs.write', ['path'], context);
      }
      return fsAction(tool, args, 'fs.edit', ['path'], context);
    }
    case 'glob':
    case 'grep': {
      if (!isRecord(args)) return [];
      const rawPath = typeof args.path === 'string' ? args.path : undefined;
      return [
        action(
          'fs.read',
          [pathTarget(rawPath ?? context.cwd, context)],
          rawPath === undefined ? 'inferred' : 'exact',
          tool,
          args,
          context,
        ),
      ];
    }
    case 'bash':
    case 'bash_persistent':
    case 'pwsh':
    case 'pwsh_persistent':
      return normalizeShellTool(tool, args, context);
    case 'web_fetch':
    case 'web_search':
      return normalizeWeb(tool, args, context);
    case 'cua':
    case 'cua_run_code':
    case 'run_code':
      return normalizeCua(tool, args, context);
    case 'computer_apps':
      return normalizeCua(tool, args, context);
    default:
      if (/^(?:mcp__.+__)?browser_(?:navigate|tabs)$/.test(tool)) {
        return normalizeBrowser(tool, args, context);
      }
      if (tool.startsWith('computer_') || tool.startsWith('cua')) {
        return normalizeCua(tool, args, context);
      }
      return [action('unknown', [], 'inferred', tool, args, context)];
  }
}

/** 不访问文件系统、仅词法规范化的测试助手。 */
export function normalizeDshToolLexical(
  tool: string,
  args: unknown,
  context: DshNormalizeContext = {},
): NormalizedAction[] {
  return normalizeDshTool(tool, args, {
    ...context,
    resolvePath:
      context.resolvePath ??
      ((value, base) => normalizeGuardPath(value, { base: base ?? context.cwd ?? process.cwd() })),
  });
}
