import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateAppLaunch, type AppPolicyConfig } from '@boundary-manager/app';
import {
  WindowsProcessBridge,
  WindowsProcessSampler,
  listInstalledApps,
  type AppInventorySource,
} from '@boundary-manager/app/daemon';
import type { CliCommand } from './index.js';

const USAGE = `用法: bm app <子命令> [选项]

子命令（状态 / 规则 / 终止进程经本机 bmd 的 /v1/app/* 接口）:
  status                         软件禁用模块状态（采样器、规则数、最近采样耗时、AI 会话与中断队列）
  list [--source <s...>]         软件清单（Windows 注册表 Uninstall 键 / AppX / 安装目录；--json 输出）
  rules                          列出禁用规则
  add <value>                    新增或更新规则（--match-by exe|name|signer|hash，--id，--no-launch，
                                 --no-background，--human allow|block，--tags，--note）
  remove <id>                    删除规则
  sync [--config <file>]         把 boundary.config.yaml 的 app 段同步到 bmd
  check <target> [--config <file>] [--kind launch|attach]
                                 离线试算：不经 bmd，按配置文件 app 段判定一次启动 / 附着
  sample [--json]                本机采样一次进程表（不经 bmd）并显示耗时与进程数
  kill <pid> [--rule <id>] [--reason <text>]
                                 手动终止进程（失败时如实返回 killFailed 并写高危审计）
  events [--limit <n>]           最近的采样命中事件（pid / exe / 父进程链 / 命中规则 / killFailed）
  --help                         显示此帮助

通用选项:
  --data-dir <dir>               数据目录（缺省取 BM_DATA_DIR 或 %LOCALAPPDATA%\\BoundaryManager）
  --config <file>                boundary.config.yaml 路径（缺省 <data-dir>/boundary.config.yaml）
  --json                         输出 JSON

说明：进程采样与终止只在 Windows v1 实现。后台命中禁用表时，守护进程终止进程、向插件入队
中断请求并写高危审计；人类自行启动（AI 会话窗口外且不在 AI 进程树下）默认不误杀、不告警。`;

interface Parsed {
  readonly positionals: readonly string[];
  readonly values: ReadonlyMap<string, string>;
  readonly flags: ReadonlySet<string>;
}

function parseArgs(
  argv: readonly string[],
  valueFlags: readonly string[],
  booleanFlags: readonly string[] = [],
): { ok: true; parsed: Parsed } | { ok: false; message: string } {
  const positionals: string[] = [];
  const values = new Map<string, string>();
  const flags = new Set<string>();
  const valueSet = new Set(valueFlags);
  const booleanSet = new Set([...booleanFlags, 'help', 'json']);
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
    if (booleanSet.has(name)) {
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
      signal: AbortSignal.timeout(25_000),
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

async function loadAppSection(
  configPath: string,
  required: boolean,
): Promise<AppPolicyConfig | undefined> {
  if (!existsSync(configPath)) {
    if (required) throw new Error(`配置文件不存在：${configPath}`);
    return undefined;
  }
  const { loadBoundaryConfigFile } = await import('@boundary-manager/adapter-dsh');
  const config = loadBoundaryConfigFile(configPath) as unknown as { app?: AppPolicyConfig };
  return config.app;
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function printStatus(status: any): void {
  console.log('软件禁用模块状态');
  const monitor = status.monitor;
  console.log(
    `  进程监控：${monitor.enabled ? (monitor.running ? '运行中' : '已启用（未轮询）') : '已停用'}；采样器 ${monitor.sampler}`,
  );
  console.log(
    `  基线：${monitor.baseline ? '已建立' : '未建立'}；进程 ${monitor.totalProcesses} 个；采样间隔 ${monitor.pollIntervalMs}ms；会话窗口 ${monitor.sessionWindowMs}ms`,
  );
  console.log(
    `  最近采样：${monitor.lastSampleAt ?? '尚未采样'}；采样 ${monitor.lastSampleMs}ms，分析 ${monitor.lastAnalysisMs}ms，估算 CPU ${monitor.cpuEstimatePercent ?? '—'}%（成功 ${monitor.samples} / 失败 ${monitor.failures}）`,
  );
  if (monitor.lastError !== undefined) console.log(`  最近采样错误：${monitor.lastError}`);
  console.log(
    `  规则：${status.rules.total} 条（启用 ${status.rules.enabled}；启动拦截 ${status.rules.blockLaunch}；后台拦截 ${status.rules.blockBackground}）`,
  );
  console.log(
    `  AI 归因：已注册 agent 进程 ${status.agents.length} 个；活跃会话 ${status.activeSessions.join(', ') || '无'}；人类启动已放行 ${status.humanIgnored} 次`,
  );
  console.log(
    `  中断队列：${status.interrupts.pending} 条（latestSeq=${status.interrupts.latestSeq}）；最近事件 ${status.events} 条`,
  );
  console.log(`  模块配置：${status.configPath}`);
}

async function appStatus(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir']);
  if (!parsed.ok) {
    console.error(`bm app status: ${parsed.message}`);
    return 1;
  }
  if (parsed.parsed.flags.has('help')) {
    console.log(USAGE);
    return 0;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const status = mustOk(await daemonFetch(dataDir, 'GET', '/v1/app/status'), '读取软件禁用状态');
  if (parsed.parsed.flags.has('json')) printJson(status);
  else printStatus(status);
  return 0;
}

function parseSources(value: string | undefined): AppInventorySource[] | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const allowed: AppInventorySource[] = ['registry', 'appx', 'directory'];
  const sources: AppInventorySource[] = [];
  for (const part of value.split(',')) {
    const name = part.trim() as AppInventorySource;
    if (!allowed.includes(name))
      throw new Error(`未知来源：${part.trim()}（可用 registry / appx / directory）`);
    if (!sources.includes(name)) sources.push(name);
  }
  return sources;
}

async function appList(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir', 'config', 'source']);
  if (!parsed.ok) {
    console.error(`bm app list: ${parsed.message}`);
    return 1;
  }
  if (parsed.parsed.positionals.length > 0) {
    console.error('bm app list: 多余参数');
    return 1;
  }
  const sources = parseSources(parsed.parsed.values.get('source'));
  const result = await listInstalledApps(sources === undefined ? {} : { sources });
  if (parsed.parsed.flags.has('json')) {
    printJson(result);
    return 0;
  }
  console.log(`已安装软件清单（平台 ${result.platform}，耗时 ${result.durationMs.toFixed(0)}ms）`);
  for (const source of result.sources) {
    console.log(
      `  来源 ${source.source}：${source.ok ? `${source.count} 条` : `失败（${source.error ?? '未知错误'}）`}`,
    );
  }
  for (const app of result.apps) {
    console.log(
      `  - ${app.name}${app.exe === undefined ? '' : `  [${app.exe}]`}${app.publisher === undefined ? '' : `  ${app.publisher}`}  (${app.source})`,
    );
  }
  if (result.apps.length === 0) console.log('  （没有可列出的软件条目）');
  console.log(
    '提示：可用 matchBy=exe 的规则按可执行文件名禁用；bm app add <value> --match-by exe。',
  );
  return 0;
}

async function appRules(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir']);
  if (!parsed.ok) {
    console.error(`bm app rules: ${parsed.message}`);
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const body = mustOk(await daemonFetch(dataDir, 'GET', '/v1/app/config'), '读取软件禁用规则');
  const config = body.config as AppPolicyConfig;
  const rules = config.rules ?? [];
  if (parsed.parsed.flags.has('json')) {
    printJson(body);
    return 0;
  }
  console.log(
    `规则 ${rules.length} 条；monitor=${config.monitor !== false}；pollIntervalMs=${config.pollIntervalMs ?? 2000}；sessionWindowMs=${config.sessionWindowMs ?? 15000}`,
  );
  for (const rule of rules) {
    console.log(
      `  ${rule.id ?? '?'}  [${rule.matchBy ?? 'exe'}] ${rule.value}  ${
        rule.enabled === false ? '（已禁用）' : ''
      }${rule.blockLaunch === false ? ' 仅后台拦截' : ''}${rule.blockBackground === false ? ' 仅启动拦截' : ''}${
        rule.humanLaunch === 'block' ? ' 人类启动也拦截' : ''
      }${rule.note === undefined ? '' : `  # ${rule.note}`}`,
    );
  }
  return 0;
}

async function appAdd(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(
    argv,
    ['data-dir', 'match-by', 'id', 'human', 'tags', 'note'],
    ['no-launch', 'no-background'],
  );
  if (!parsed.ok) {
    console.error(`bm app add: ${parsed.message}`);
    return 1;
  }
  const value = parsed.parsed.positionals[0];
  if (value === undefined || value.trim() === '') {
    console.error('bm app add: 缺少匹配值（例如 bm app add notepad.exe --match-by exe）');
    return 1;
  }
  const values = parsed.parsed.values;
  const payload: Record<string, unknown> = { value };
  if (values.get('match-by') !== undefined) payload.matchBy = values.get('match-by');
  if (values.get('id') !== undefined) payload.id = values.get('id');
  if (values.get('note') !== undefined) payload.note = values.get('note');
  if (parsed.parsed.flags.has('no-launch')) payload.blockLaunch = false;
  if (parsed.parsed.flags.has('no-background')) payload.blockBackground = false;
  if (values.get('human') !== undefined) payload.humanLaunch = values.get('human');
  const tags = values.get('tags');
  if (tags !== undefined) {
    payload.tags = tags
      .split(',')
      .map((tag) => tag.trim())
      .filter((tag) => tag !== '');
  }
  const dataDir = await dataDirOf(values);
  const body = mustOk(
    await daemonFetch(dataDir, 'POST', '/v1/app/rules', payload),
    '新增/更新规则',
  );
  if (parsed.parsed.flags.has('json')) {
    printJson(body);
  } else {
    const rule = body.rule;
    console.log(
      `已保存规则 ${rule?.id ?? ''}（${rule?.matchBy ?? ''}）：${rule?.value ?? ''}${
        rule?.blockLaunch === false ? '（不拦截工具启动）' : ''
      }${rule?.blockBackground === false ? '（不拦截后台进程）' : ''}`,
    );
  }
  return 0;
}

async function appRemove(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir']);
  if (!parsed.ok) {
    console.error(`bm app remove: ${parsed.message}`);
    return 1;
  }
  const id = parsed.parsed.positionals[0];
  if (id === undefined || id.trim() === '') {
    console.error('bm app remove: 缺少规则 id');
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const body = mustOk(
    await daemonFetch(dataDir, 'POST', '/v1/app/rules/delete', { id }),
    '删除规则',
  );
  if (parsed.parsed.flags.has('json')) printJson(body);
  else console.log(`已删除规则 ${id}`);
  return 0;
}

async function appSync(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir', 'config']);
  if (!parsed.ok) {
    console.error(`bm app sync: ${parsed.message}`);
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const configPath = configPathOf(parsed.parsed.values, dataDir);
  const app = await loadAppSection(configPath, true);
  if (app === undefined) {
    console.error(`bm app sync: 配置文件 ${configPath} 中没有 app 段`);
    return 1;
  }
  const body = mustOk(
    await daemonFetch(dataDir, 'PUT', '/v1/app/config', { config: app }),
    '同步软件禁用配置',
  );
  if (parsed.parsed.flags.has('json')) {
    printJson(body);
  } else {
    console.log(
      `已同步 ${configPath} 的 app 段到 bmd：规则 ${body.config?.rules?.length ?? 0} 条，monitor=${body.config?.monitor ?? '?'}，pollIntervalMs=${body.config?.pollIntervalMs ?? '?'}`,
    );
  }
  return 0;
}

async function appCheck(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir', 'config', 'kind']);
  if (!parsed.ok) {
    console.error(`bm app check: ${parsed.message}`);
    return 1;
  }
  const target = parsed.parsed.positionals[0];
  if (target === undefined || target.trim() === '') {
    console.error('bm app check: 缺少目标（应用名或可执行文件名）');
    return 1;
  }
  const kindText = parsed.parsed.values.get('kind') ?? 'launch';
  if (kindText !== 'launch' && kindText !== 'attach') {
    console.error('bm app check: --kind 必须是 launch 或 attach');
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const configPath = configPathOf(parsed.parsed.values, dataDir);
  const explicitConfig = parsed.parsed.values.get('config') !== undefined;
  const app = await loadAppSection(configPath, explicitConfig);
  const evaluation = evaluateAppLaunch(
    app,
    target.trim(),
    kindText === 'attach' ? 'app.attach' : 'app.launch',
  );
  if (parsed.parsed.flags.has('json')) {
    printJson(evaluation);
  } else if (evaluation.status === 'deny') {
    console.log(
      `DENY  ${evaluation.kind} ${target}  rule=${evaluation.ruleId ?? '?'}${
        evaluation.reason === undefined ? '' : `  ${evaluation.reason}`
      }`,
    );
  } else {
    console.log(`ALLOW ${evaluation.kind} ${target}`);
  }
  return evaluation.status === 'deny' ? 1 : 0;
}

async function appSample(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir']);
  if (!parsed.ok) {
    console.error(`bm app sample: ${parsed.message}`);
    return 1;
  }
  if (process.platform !== 'win32') {
    console.error('bm app sample: 进程采样只在 Windows v1 实现');
    return 1;
  }
  const bridge = new WindowsProcessBridge();
  const sampler = new WindowsProcessSampler(bridge);
  try {
    const sample = await sampler.sample();
    if (parsed.parsed.flags.has('json')) {
      printJson(sample);
    } else {
      console.log(
        `采样完成：${sample.processes.length} 个进程，耗时 ${sample.durationMs.toFixed(2)}ms（来源 ${sample.source}）`,
      );
      console.log(
        '提示：采样器使用持久 PowerShell + NtQuerySystemInformation；首次启动会编译助手（约 1–2s）。',
      );
    }
    return 0;
  } finally {
    await sampler.close();
  }
}

async function appKill(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir', 'rule', 'reason']);
  if (!parsed.ok) {
    console.error(`bm app kill: ${parsed.message}`);
    return 1;
  }
  const pidText = parsed.parsed.positionals[0];
  if (pidText === undefined || !/^\d+$/.test(pidText) || Number(pidText) <= 0) {
    console.error('bm app kill: 需要正整数 pid');
    return 1;
  }
  const payload: Record<string, unknown> = { pid: Number(pidText) };
  const rule = parsed.parsed.values.get('rule');
  if (rule !== undefined) payload.ruleId = rule;
  const reason = parsed.parsed.values.get('reason');
  if (reason !== undefined) payload.reason = reason;
  const dataDir = await dataDirOf(parsed.parsed.values);
  const reply = await daemonFetch(dataDir, 'POST', '/v1/app/kill', payload);
  if (reply.status < 200 || reply.status >= 300) {
    console.error(`bm app kill 失败：${describeError(reply)}`);
    return 1;
  }
  const body = reply.body;
  if (parsed.parsed.flags.has('json')) {
    printJson(body);
  } else if (body.killFailed === true) {
    console.error(
      `终止 pid=${pidText} 失败（killFailed=true）：${body.error ?? '未知错误'}；已写入高危审计。`,
    );
  } else {
    console.log(`已终止 pid=${pidText}（admin 审计已记录）。`);
  }
  return body.killFailed === true ? 1 : 0;
}

async function appEvents(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir', 'limit']);
  if (!parsed.ok) {
    console.error(`bm app events: ${parsed.message}`);
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const limitText = parsed.parsed.values.get('limit') ?? '20';
  if (!/^\d+$/.test(limitText)) {
    console.error('bm app events: --limit 必须是正整数');
    return 1;
  }
  const body = mustOk(
    await daemonFetch(dataDir, 'GET', `/v1/app/events?limit=${limitText}`),
    '读取软件禁用事件',
  );
  if (parsed.parsed.flags.has('json')) {
    printJson(body);
    return 0;
  }
  const events = body.events as {
    ts: string;
    type: string;
    pid: number;
    name: string;
    exe?: string;
    ruleId: string;
    origin: string;
    killFailed: boolean;
    parentChain?: { pid: number; name: string }[];
    error?: string;
  }[];
  if (events.length === 0) {
    console.log('（没有采样命中事件）');
    return 0;
  }
  for (const event of events) {
    const chain = (event.parentChain ?? [])
      .map((entry) => `${entry.name}(${entry.pid})`)
      .join(' <- ');
    console.log(
      `${event.ts}  [${event.type}]  pid=${event.pid} ${event.exe ?? event.name}  rule=${event.ruleId}  origin=${event.origin}  killFailed=${event.killFailed}${
        chain === '' ? '' : `  parentChain=${chain}`
      }${event.error === undefined ? '' : `  error=${event.error}`}`,
    );
  }
  return 0;
}

export const appCommand: CliCommand = {
  name: 'app',
  describe: '软件禁用：软件清单 / 进程采样 / 规则 / 杀进程 / 中断',
  async run(argv: readonly string[]): Promise<number> {
    const subcommand = argv[0];
    if (subcommand === undefined || subcommand === '--help' || subcommand === '-h') {
      console.log(USAGE);
      return subcommand === undefined ? 1 : 0;
    }
    try {
      switch (subcommand) {
        case 'status':
          return await appStatus(argv.slice(1));
        case 'list':
        case 'inventory':
          return await appList(argv.slice(1));
        case 'rules':
          return await appRules(argv.slice(1));
        case 'add':
          return await appAdd(argv.slice(1));
        case 'remove':
          return await appRemove(argv.slice(1));
        case 'sync':
          return await appSync(argv.slice(1));
        case 'check':
          return await appCheck(argv.slice(1));
        case 'sample':
          return await appSample(argv.slice(1));
        case 'kill':
          return await appKill(argv.slice(1));
        case 'events':
          return await appEvents(argv.slice(1));
        default:
          console.error(
            `bm app: 未知子命令 "${subcommand}"。可用：status / list / rules / add / remove / sync / check / sample / kill / events`,
          );
          return 1;
      }
    } catch (error) {
      console.error(`bm app: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  },
};
