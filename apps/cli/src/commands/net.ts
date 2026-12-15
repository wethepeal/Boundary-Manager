import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateNetUrl, type NetPolicyConfig } from '@boundary-manager/net';
import type { CliCommand } from './index.js';

const USAGE = `用法: bm net <子命令> [选项]

子命令（配置与状态经本机 bmd 的 /v1/net/* 接口）:
  status                     网络模块状态（名单模式、规则数、浏览器通道降级、CDP 连接、待审批）
  rules                      列出 URL 规则
  add <pattern>              新增或更新规则（--kind host|path|regex，--mode black|white，--id，--tags，--note，--flags）
  remove <id>                删除规则
  mode <blacklist|whitelist> 切换名单模式
  sync [--config <file>]     把 boundary.config.yaml 的 net 段同步到 bmd（保留本地金丝雀）
  check <url> [--config <file>]  离线试算：不经 bmd，直接按配置文件 net 段判定 URL
  canary add <value> | list | remove <value>   管理异常外发检测的金丝雀值（仅本地配置）
  approvals                  列出支付表单审批（ask）
  approve <id> | reject <id> 批准 / 拒绝一次支付审批（写入 admin 审计）
  cdp connect [--port <n>] [--host <h>] | cdp disconnect  连接 / 断开浏览器 CDP 桥
  --help                     显示此帮助

通用选项:
  --data-dir <dir>           数据目录（缺省取 BM_DATA_DIR 或 %LOCALAPPDATA%\\BoundaryManager）
  --config <file>            boundary.config.yaml 路径（缺省 <data-dir>/boundary.config.yaml）
  --json                     输出 JSON

注意：守护进程未运行或浏览器未开启 CDP 时，浏览器深度监控按降级处理
（仅工具参数级拦截 + 事后告警），bm net status 会明确显示降级状态。`;

interface Parsed {
  readonly positionals: readonly string[];
  readonly values: ReadonlyMap<string, string>;
  readonly flags: ReadonlySet<string>;
}

function parseArgs(
  argv: readonly string[],
  valueFlags: readonly string[],
): { ok: true; parsed: Parsed } | { ok: false; message: string } {
  const positionals: string[] = [];
  const values = new Map<string, string>();
  const flags = new Set<string>();
  const valueSet = new Set(valueFlags);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (arg === '--') {
      positionals.push(...argv.slice(index + 1));
      break;
    }
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const equals = arg.indexOf('=');
    const name = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
    if (name === 'help' || name === 'json') {
      if (equals !== -1) return { ok: false, message: `选项 --${name} 不接受值` };
      flags.add(name);
      continue;
    }
    if (valueSet.has(name)) {
      if (equals !== -1) {
        values.set(name, arg.slice(equals + 1));
      } else {
        const next = argv[index + 1];
        if (next === undefined) return { ok: false, message: `选项 --${name} 缺少值` };
        values.set(name, next);
        index += 1;
      }
      continue;
    }
    return { ok: false, message: `未知选项 --${name}` };
  }
  return { ok: true, parsed: { positionals, values, flags } };
}

interface DaemonReply {
  readonly status: number;
  readonly body: any;
}

async function daemonFetch(
  dataDir: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<DaemonReply> {
  const { readRuntime } = await import('@boundary-manager/daemon');
  const runtime = readRuntime(dataDir);
  if (runtime === undefined) {
    throw new Error(
      `bmd 未运行：未找到 ${join(dataDir, 'runtime.json')}。请先启动 bmd（npm run dev 会自动拉起）。`,
    );
  }
  let response: Response;
  try {
    response = await fetch(`http://127.0.0.1:${runtime.port}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${runtime.token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new Error(
      `无法连接 bmd（127.0.0.1:${runtime.port}）：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = text === '' ? undefined : (JSON.parse(text) as unknown);
  } catch {
    parsed = undefined;
  }
  return { status: response.status, body: parsed };
}

function describeError(reply: DaemonReply): string {
  const error = reply.body?.error;
  const message =
    typeof error?.message === 'string' ? error.message : `请求失败（HTTP ${reply.status}）`;
  const code = typeof error?.code === 'string' ? `[${error.code}] ` : '';
  const issues = Array.isArray(reply.body?.issues)
    ? `；${(reply.body.issues as { path?: string; message?: string }[])
        .map((issue) => `${issue.path ?? ''} ${issue.message ?? ''}`.trim())
        .join('；')}`
    : '';
  return `${code}${message}${issues}`;
}

function mustOk(reply: DaemonReply, action: string): any {
  if (reply.status < 200 || reply.status >= 300) {
    throw new Error(`${action}失败：${describeError(reply)}`);
  }
  return reply.body;
}

async function dataDirOf(values: ReadonlyMap<string, string>): Promise<string> {
  const { resolveDataDir } = await import('@boundary-manager/daemon');
  return resolveDataDir(values.get('data-dir'));
}

function configPathOf(values: ReadonlyMap<string, string>, dataDir: string): string {
  const explicit = values.get('config');
  if (explicit !== undefined && explicit.trim() !== '') return explicit;
  return join(dataDir, 'boundary.config.yaml');
}

async function loadNetSection(
  configPath: string,
  required: boolean,
): Promise<NetPolicyConfig | undefined> {
  if (!existsSync(configPath)) {
    if (required) throw new Error(`配置文件不存在：${configPath}`);
    return undefined;
  }
  const { loadBoundaryConfigFile } = await import('@boundary-manager/adapter-dsh');
  const config = loadBoundaryConfigFile(configPath) as unknown as { net?: NetPolicyConfig };
  return config.net;
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function maskCanary(value: string): string {
  if (value.length <= 4) return '****';
  return `${value.slice(0, 2)}****${value.slice(-2)}`;
}

function printStatus(status: any): void {
  console.log('网络与浏览器模块状态');
  console.log(`  名单模式：${status.listMode}`);
  console.log(
    `  规则：${status.rules.total} 条（启用 ${status.rules.enabled}；黑名单 ${status.rules.black} / 白名单 ${status.rules.white}）`,
  );
  console.log(`  浏览器通道：${status.browser.label}${status.browser.degraded ? '' : ''}`);
  console.log(`    ${status.browser.detail}`);
  console.log(
    `  CDP：${status.cdp.connected ? '已连接' : '未连接'}${
      status.cdp.host === undefined ? '' : `（${status.cdp.host}:${status.cdp.port}）`
    }`,
  );
  if (status.cdp.lastError !== undefined) console.log(`  CDP 最近错误：${status.cdp.lastError}`);
  console.log(`  待审批支付：${status.approvals.pending}`);
  console.log(
    `  检测设置：支付敏感度 ${status.payment.sensitivity}；外发敏感度 ${status.exfil.sensitivity}，体积阈值 ${status.exfil.maxUnknownBodyBytes} 字节，金丝雀 ${status.exfil.canaryCount} 个`,
  );
  console.log(`  模块配置：${status.configPath}`);
}

async function netStatus(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir']);
  if (!parsed.ok) {
    console.error(`bm net status: ${parsed.message}`);
    return 1;
  }
  if (parsed.parsed.flags.has('help')) {
    console.log(USAGE);
    return 0;
  }
  if (parsed.parsed.positionals.length > 0) {
    console.error('bm net status: 多余参数');
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const reply = await daemonFetch(dataDir, 'GET', '/v1/net/status');
  const status = mustOk(reply, '读取网络状态');
  if (parsed.parsed.flags.has('json')) printJson(status);
  else printStatus(status);
  return 0;
}

async function netRules(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir']);
  if (!parsed.ok) {
    console.error(`bm net rules: ${parsed.message}`);
    return 1;
  }
  if (parsed.parsed.positionals.length > 0) {
    console.error('bm net rules: 多余参数');
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const reply = await daemonFetch(dataDir, 'GET', '/v1/net/config');
  const body = mustOk(reply, '读取网络规则');
  const config = body.config as NetPolicyConfig & {
    rules?: { id?: string; pattern?: string; kind?: string; mode?: string; enabled?: boolean }[];
  };
  const rules = config.rules ?? [];
  if (parsed.parsed.flags.has('json')) {
    printJson(body);
    return 0;
  }
  console.log(`名单模式：${config.mode ?? 'blacklist'}；规则 ${rules.length} 条`);
  for (const rule of rules) {
    console.log(
      `  ${rule.id ?? '?'}  [${rule.mode ?? 'black'}/${rule.kind ?? 'host'}]  ${rule.pattern ?? ''}${
        rule.enabled === false ? '  （已禁用）' : ''
      }`,
    );
  }
  return 0;
}

async function netAdd(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir', 'kind', 'mode', 'id', 'tags', 'note', 'flags']);
  if (!parsed.ok) {
    console.error(`bm net add: ${parsed.message}`);
    return 1;
  }
  const pattern = parsed.parsed.positionals[0];
  if (pattern === undefined || pattern.trim() === '') {
    console.error('bm net add: 缺少 pattern（例如 bm net add evil.example --mode black）');
    return 1;
  }
  const values = parsed.parsed.values;
  const payload: Record<string, unknown> = { pattern };
  if (values.get('kind') !== undefined) payload.kind = values.get('kind');
  if (values.get('mode') !== undefined) payload.mode = values.get('mode');
  if (values.get('id') !== undefined) payload.id = values.get('id');
  if (values.get('note') !== undefined) payload.note = values.get('note');
  if (values.get('flags') !== undefined) payload.flags = values.get('flags');
  const tags = values.get('tags');
  if (tags !== undefined) {
    payload.tags = tags
      .split(',')
      .map((tag) => tag.trim())
      .filter((tag) => tag !== '');
  }
  const dataDir = await dataDirOf(values);
  const reply = await daemonFetch(dataDir, 'POST', '/v1/net/rules', payload);
  const body = mustOk(reply, '新增/更新规则');
  if (parsed.parsed.flags.has('json')) {
    printJson(body);
  } else {
    const rule = body.rule;
    console.log(
      `已保存规则 ${rule?.id ?? ''}（${rule?.mode ?? ''}/${rule?.kind ?? ''}）：${rule?.pattern ?? ''}`,
    );
  }
  return 0;
}

async function netRemove(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir']);
  if (!parsed.ok) {
    console.error(`bm net remove: ${parsed.message}`);
    return 1;
  }
  const id = parsed.parsed.positionals[0];
  if (id === undefined || id.trim() === '') {
    console.error('bm net remove: 缺少规则 id');
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const reply = await daemonFetch(dataDir, 'POST', '/v1/net/rules/delete', { id });
  const body = mustOk(reply, '删除规则');
  if (parsed.parsed.flags.has('json')) printJson(body);
  else console.log(`已删除规则 ${id}`);
  return 0;
}

async function netMode(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir']);
  if (!parsed.ok) {
    console.error(`bm net mode: ${parsed.message}`);
    return 1;
  }
  const mode = parsed.parsed.positionals[0];
  if (mode !== 'blacklist' && mode !== 'whitelist') {
    console.error('bm net mode: 需要 blacklist 或 whitelist');
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const reply = await daemonFetch(dataDir, 'POST', '/v1/net/mode', { mode });
  const body = mustOk(reply, '切换名单模式');
  if (parsed.parsed.flags.has('json')) printJson(body);
  else console.log(`名单模式已切换为：${body.config?.mode ?? mode}`);
  return 0;
}

async function netSync(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir', 'config']);
  if (!parsed.ok) {
    console.error(`bm net sync: ${parsed.message}`);
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const configPath = configPathOf(parsed.parsed.values, dataDir);
  const net = await loadNetSection(configPath, true);
  if (net === undefined) {
    console.error(`bm net sync: 配置文件 ${configPath} 中没有 net 段`);
    return 1;
  }
  const reply = await daemonFetch(dataDir, 'PUT', '/v1/net/config', {
    config: net,
    preserveCanaries: true,
  });
  const body = mustOk(reply, '同步网络配置');
  if (parsed.parsed.flags.has('json')) {
    printJson(body);
  } else {
    console.log(
      `已同步 ${configPath} 的 net 段到 bmd：规则 ${body.config?.rules?.length ?? 0} 条，名单模式 ${body.config?.mode ?? '?'}，本地金丝雀保留。`,
    );
  }
  return 0;
}

async function netCheck(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir', 'config']);
  if (!parsed.ok) {
    console.error(`bm net check: ${parsed.message}`);
    return 1;
  }
  const url = parsed.parsed.positionals[0];
  if (url === undefined || url.trim() === '') {
    console.error('bm net check: 缺少 URL');
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const configPath = configPathOf(parsed.parsed.values, dataDir);
  const explicitConfig = parsed.parsed.values.get('config') !== undefined;
  const net = await loadNetSection(configPath, explicitConfig);
  const evaluation = evaluateNetUrl(net, url);
  if (parsed.parsed.flags.has('json')) {
    printJson(evaluation);
  } else if (evaluation.status === 'deny') {
    console.log(
      `DENY  ${evaluation.canonical ?? url}  rule=${evaluation.ruleId ?? '?'}${
        evaluation.reason === undefined ? '' : `  ${evaluation.reason}`
      }`,
    );
  } else {
    console.log(
      `${evaluation.status === 'skip' ? 'SKIP' : 'ALLOW'}  ${evaluation.canonical ?? url}${
        evaluation.ruleId === undefined ? '' : `  rule=${evaluation.ruleId}`
      }`,
    );
  }
  return evaluation.status === 'deny' ? 1 : 0;
}

async function netCanary(argv: readonly string[]): Promise<number> {
  const action = argv[0];
  const parsed = parseArgs(argv.slice(1), ['data-dir']);
  if (!parsed.ok) {
    console.error(`bm net canary: ${parsed.message}`);
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const currentReply = await daemonFetch(dataDir, 'GET', '/v1/net/config');
  const current = mustOk(currentReply, '读取网络配置').config as {
    exfil?: { canaries?: string[] };
  };
  const canaries = [...(current.exfil?.canaries ?? [])];
  if (action === 'list') {
    if (parsed.parsed.flags.has('json')) {
      printJson({ canaries: canaries.map(maskCanary), count: canaries.length });
    } else {
      console.log(`金丝雀值 ${canaries.length} 个（仅显示掩码）：`);
      for (const value of canaries) console.log(`  ${maskCanary(value)}`);
      if (canaries.length === 0) console.log('  （未配置；异常外发检测仍可依赖密钥正则信号）');
    }
    return 0;
  }
  const value = parsed.parsed.positionals[0];
  if (value === undefined || value.trim() === '') {
    console.error('bm net canary: 需要 add <value> / remove <value> / list');
    return 1;
  }
  let next: string[];
  if (action === 'add') {
    next = canaries.includes(value) ? canaries : [...canaries, value];
  } else if (action === 'remove') {
    next = canaries.filter((item) => item !== value);
  } else {
    console.error('bm net canary: 未知操作，可用 add / remove / list');
    return 1;
  }
  const nextConfig = { ...current, exfil: { ...(current.exfil ?? {}), canaries: next } };
  const putReply = await daemonFetch(dataDir, 'PUT', '/v1/net/config', { config: nextConfig });
  mustOk(putReply, '更新金丝雀值');
  console.log(`金丝雀值已更新：共 ${next.length} 个（${maskCanary(value)}）`);
  return 0;
}

async function netApprovals(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir']);
  if (!parsed.ok) {
    console.error(`bm net approvals: ${parsed.message}`);
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const reply = await daemonFetch(dataDir, 'GET', '/v1/net/approvals');
  const body = mustOk(reply, '读取支付审批');
  if (parsed.parsed.flags.has('json')) {
    printJson(body);
    return 0;
  }
  const approvals = body.approvals as {
    id: string;
    status: string;
    createdAt?: string;
    url?: string;
    signals?: string[];
    reason?: string;
  }[];
  if (approvals.length === 0) {
    console.log('（没有支付审批记录）');
    return 0;
  }
  for (const approval of approvals) {
    console.log(
      `${approval.id}  [${approval.status}]  ${approval.url ?? ''}  ${
        approval.signals === undefined ? '' : `信号=${approval.signals.join(',')}`
      }`,
    );
    if (approval.reason !== undefined) console.log(`    ${approval.reason}`);
  }
  return 0;
}

async function netDecide(argv: readonly string[], approve: boolean): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir']);
  if (!parsed.ok) {
    console.error(`bm net ${approve ? 'approve' : 'reject'}: ${parsed.message}`);
    return 1;
  }
  const id = parsed.parsed.positionals[0];
  if (id === undefined || id.trim() === '') {
    console.error(`bm net ${approve ? 'approve' : 'reject'}: 缺少审批 id`);
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const reply = await daemonFetch(
    dataDir,
    'POST',
    `/v1/net/approvals/${encodeURIComponent(id)}/decide`,
    { approve },
  );
  const body = mustOk(reply, approve ? '批准' : '拒绝');
  if (parsed.parsed.flags.has('json')) printJson(body);
  else console.log(`审批 ${id} 已${approve ? '批准' : '拒绝'}（已写入 admin 审计）。`);
  return 0;
}

async function netCdp(argv: readonly string[]): Promise<number> {
  const action = argv[0];
  const parsed = parseArgs(argv.slice(1), ['data-dir', 'port', 'host']);
  if (!parsed.ok) {
    console.error(`bm net cdp: ${parsed.message}`);
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  if (action === 'disconnect') {
    const reply = await daemonFetch(dataDir, 'POST', '/v1/net/browser/disconnect', {});
    const body = mustOk(reply, '断开 CDP');
    if (parsed.parsed.flags.has('json')) printJson(body);
    else console.log(`CDP 已断开；浏览器通道：${body.status?.browser?.label ?? '（未知）'}`);
    return 0;
  }
  if (action !== 'connect') {
    console.error('bm net cdp: 需要 connect 或 disconnect');
    return 1;
  }
  const payload: Record<string, unknown> = {};
  const portText = parsed.parsed.values.get('port');
  if (portText !== undefined) {
    if (!/^\d+$/.test(portText)) {
      console.error('bm net cdp connect: --port 必须是正整数');
      return 1;
    }
    payload.port = Number(portText);
  }
  const host = parsed.parsed.values.get('host');
  if (host !== undefined) payload.host = host;
  const reply = await daemonFetch(dataDir, 'POST', '/v1/net/browser/connect', payload);
  if (reply.status < 200 || reply.status >= 300) {
    const status = reply.body?.status;
    console.error(`bm net cdp connect 失败：${describeError(reply)}`);
    if (status?.browser?.degraded === true) {
      console.error(`浏览器通道保持降级：${status.browser.label}`);
    }
    return 1;
  }
  const body = reply.body;
  if (parsed.parsed.flags.has('json')) printJson(body);
  else {
    console.log(
      `CDP 已连接（${body.status?.cdp?.host ?? '?'}:${body.status?.cdp?.port ?? '?'}）；浏览器通道：${body.status?.browser?.label ?? '（未知）'}`,
    );
  }
  return 0;
}

export const netCommand: CliCommand = {
  name: 'net',
  describe: '网络与浏览器：URL 名单 / 支付与异常外发 / CDP 桥 / 审批',
  async run(argv: readonly string[]): Promise<number> {
    const subcommand = argv[0];
    if (subcommand === undefined || subcommand === '--help' || subcommand === '-h') {
      if (subcommand === undefined) {
        console.log(USAGE);
        return 1;
      }
      console.log(USAGE);
      return 0;
    }
    try {
      switch (subcommand) {
        case 'status':
          return await netStatus(argv.slice(1));
        case 'rules':
          return await netRules(argv.slice(1));
        case 'add':
          return await netAdd(argv.slice(1));
        case 'remove':
          return await netRemove(argv.slice(1));
        case 'mode':
          return await netMode(argv.slice(1));
        case 'sync':
          return await netSync(argv.slice(1));
        case 'check':
          return await netCheck(argv.slice(1));
        case 'canary':
          return await netCanary(argv.slice(1));
        case 'approvals':
          return await netApprovals(argv.slice(1));
        case 'approve':
          return await netDecide(argv.slice(1), true);
        case 'reject':
          return await netDecide(argv.slice(1), false);
        case 'cdp':
          return await netCdp(argv.slice(1));
        default:
          console.error(
            `bm net: 未知子命令 "${subcommand}"。可用：status / rules / add / remove / mode / sync / check / canary / approvals / approve / reject / cdp`,
          );
          return 1;
      }
    } catch (error) {
      console.error(`bm net: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  },
};
