import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CliCommand } from './index.js';

const USAGE = `用法: bm secret <子命令> [选项]

子命令（经本机 bmd 的 /v1/vault/* 接口；明文只在守护进程内解密）:
  status                         加密库与 2FA 模块状态（KEK provider、条目数、TOTP 锁定等）
  list                           列出条目元数据（名称/用途/标签/版本；永不返回明文）
  add <name>                     写入或更新条目（--value <v> 或 --value-stdin，--purpose，--tags，--note）
  remove <name>                  软删除条目（保留密文版本）
  purge <name> --yes             彻底清除条目及其所有版本密文
  rotate <name>                  轮换条目：新 DEK 包裹并重加密，版本号 +1
  versions <name>                列出条目版本元数据
  use <name> [选项] -- <命令> [参数...]
                                 注入式执行：明文以环境变量注入子进程，返回脱敏后的输出摘要
                                 选项：--env-var <名> --cwd <dir> --timeout <ms> --purpose <p> --session <id>
  read <name> [--lease <lease>]  读取式使用（需 2FA）：无租约时创建挑战；批准后携一次性租约重试
                                 --purpose <p> --session <id> --json
  --help                         显示此帮助

通用选项:
  --data-dir <dir>               数据目录（缺省取 BM_DATA_DIR 或 %LOCALAPPDATA%\\\\BoundaryManager）
  --json                         输出 JSON

说明：bm.secret.read 必须先通过 2FA（Studio 批准或 TOTP）。批准命令见 bm twofa approve。`;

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
  timeoutMs = 30_000,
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
      signal: AbortSignal.timeout(timeoutMs),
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
  return `${code}${message}`;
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

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function requiredName(positionals: readonly string[], usage: string): string {
  const name = positionals[0];
  if (name === undefined || name.trim() === '') {
    throw new Error(usage);
  }
  return name.trim();
}

async function secretStatus(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir']);
  if (!parsed.ok) {
    console.error(`bm secret status: ${parsed.message}`);
    return 1;
  }
  if (parsed.parsed.flags.has('help')) {
    console.log(USAGE);
    return 0;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const status = mustOk(await daemonFetch(dataDir, 'GET', '/v1/vault/status'), '读取加密库状态');
  if (parsed.parsed.flags.has('json')) {
    printJson(status);
    return 0;
  }
  console.log('加密库模块状态');
  console.log(
    `  KEK provider：${status.kekProvider.id}（osBound=${status.kekProvider.osBound}）${status.kekProvider.description}`,
  );
  console.log(
    `  条目：总计 ${status.entries.total}，活跃 ${status.entries.active}，已软删除 ${status.entries.deleted}`,
  );
  console.log(
    `  2FA：TOTP=${status.twoFactor.totpEnrolled ? '已登记' : '未登记'}，锁定=${status.twoFactor.totpLocked ? (status.twoFactor.lockedUntil ?? '是') : '否'}，待批准挑战=${status.twoFactor.pendingChallenges}，过期=${status.twoFactor.expiredChallenges}`,
  );
  console.log(
    `  功能开关：features.vault=${status.config.features.vault}，features.twoFactor=${status.config.features.twoFactor}`,
  );
  console.log(`  MCP endpoint：${status.mcp.endpoint}；工具：${status.mcp.tools.join(', ')}`);
  console.log(`  配置：${status.configPath}`);
  return 0;
}

async function secretList(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir']);
  if (!parsed.ok) {
    console.error(`bm secret list: ${parsed.message}`);
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const body = mustOk(await daemonFetch(dataDir, 'GET', '/v1/vault/entries'), '读取加密库条目');
  const entries = Array.isArray(body.entries) ? body.entries : [];
  if (parsed.parsed.flags.has('json')) {
    printJson(body);
    return 0;
  }
  if (entries.length === 0) {
    console.log('（没有加密条目）');
    return 0;
  }
  for (const entry of entries) {
    console.log(
      `  ${entry.name}  v${entry.version}  purpose=${entry.purpose}  tags=${(entry.tags ?? []).join(',') || '—'}  updated=${entry.updatedAt}`,
    );
  }
  return 0;
}

async function secretAdd(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir', 'value', 'purpose', 'tags', 'note'], ['value-stdin']);
  if (!parsed.ok) {
    console.error(`bm secret add: ${parsed.message}`);
    return 1;
  }
  const name = requiredName(parsed.parsed.positionals, 'bm secret add: 缺少条目名');
  const stdinValue = parsed.parsed.flags.has('value-stdin');
  const inlineValue = parsed.parsed.values.get('value');
  if (stdinValue && inlineValue !== undefined) {
    console.error('bm secret add: --value 与 --value-stdin 只能二选一');
    return 1;
  }
  let value: string;
  if (stdinValue) {
    value = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
  } else if (inlineValue !== undefined) {
    value = inlineValue;
  } else {
    console.error('bm secret add: 需要 --value <v> 或 --value-stdin');
    return 1;
  }
  if (value === '') {
    console.error('bm secret add: 值不能为空');
    return 1;
  }
  const payload: Record<string, unknown> = { name, value };
  const purpose = parsed.parsed.values.get('purpose');
  if (purpose !== undefined) payload.purpose = purpose;
  const note = parsed.parsed.values.get('note');
  if (note !== undefined) payload.note = note;
  const tags = parsed.parsed.values.get('tags');
  if (tags !== undefined) {
    payload.tags = tags
      .split(',')
      .map((tag) => tag.trim())
      .filter((tag) => tag !== '');
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const body = mustOk(
    await daemonFetch(dataDir, 'POST', '/v1/vault/entries', payload),
    '写入加密条目',
  );
  if (parsed.parsed.flags.has('json')) printJson(body);
  else {
    console.log(
      `已写入条目 ${body.entry?.name}（version=${body.entry?.version}，purpose=${body.entry?.purpose}）；值仅以密文保存。`,
    );
  }
  return 0;
}

async function secretEntryAction(
  action: 'remove' | 'rotate' | 'purge' | 'versions',
  argv: readonly string[],
): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir'], ['yes']);
  if (!parsed.ok) {
    console.error(`bm secret ${action}: ${parsed.message}`);
    return 1;
  }
  const name = requiredName(parsed.parsed.positionals, `bm secret ${action}: 缺少条目名`);
  const dataDir = await dataDirOf(parsed.parsed.values);
  let reply: DaemonReply;
  if (action === 'remove') {
    reply = await daemonFetch(dataDir, 'POST', '/v1/vault/entries/delete', { name });
  } else if (action === 'rotate') {
    reply = await daemonFetch(dataDir, 'POST', '/v1/vault/entries/rotate', { name });
  } else if (action === 'purge') {
    if (!parsed.parsed.flags.has('yes')) {
      console.error('bm secret purge: 需要 --yes 确认彻底清除（不可恢复）');
      return 1;
    }
    reply = await daemonFetch(dataDir, 'POST', '/v1/vault/entries/purge', {
      name,
      confirm: true,
    });
  } else {
    reply = await daemonFetch(
      dataDir,
      'GET',
      `/v1/vault/entries/${encodeURIComponent(name)}/versions`,
    );
  }
  const body = mustOk(reply, `bm secret ${action}`);
  if (parsed.parsed.flags.has('json')) {
    printJson(body);
    return 0;
  }
  if (action === 'remove') console.log(`已软删除条目 ${name}（密文版本保留，可用 purge 彻底清除）`);
  else if (action === 'rotate') console.log(`已轮换条目 ${name}：新版本 v${body.entry?.version}`);
  else if (action === 'purge') console.log(`已彻底清除条目 ${name} 及其全部密文版本`);
  else {
    const versions = Array.isArray(body.versions) ? body.versions : [];
    console.log(`条目 ${name} 版本（${versions.length}）：`);
    for (const version of versions) console.log(`  v${version.version}  ${version.createdAt}`);
  }
  return 0;
}

async function secretUse(argv: readonly string[]): Promise<number> {
  const dashIndex = argv.indexOf('--');
  const optionArgs = dashIndex === -1 ? argv : argv.slice(0, dashIndex);
  const commandArgs = dashIndex === -1 ? [] : argv.slice(dashIndex + 1);
  const parsed = parseArgs(optionArgs, [
    'data-dir',
    'env-var',
    'cwd',
    'timeout',
    'purpose',
    'session',
  ]);
  if (!parsed.ok) {
    console.error(`bm secret use: ${parsed.message}`);
    return 1;
  }
  const name = requiredName(
    parsed.parsed.positionals,
    'bm secret use: 缺少条目名（用法：bm secret use <name> -- <command> [args...]）',
  );
  if (commandArgs.length === 0 || commandArgs[0] === '') {
    console.error('bm secret use: 需要在 -- 后给出命令');
    return 1;
  }
  const payload: Record<string, unknown> = {
    name,
    command: commandArgs[0],
    args: commandArgs.slice(1),
  };
  const values = parsed.parsed.values;
  if (values.get('env-var') !== undefined) payload.envVar = values.get('env-var');
  if (values.get('cwd') !== undefined) payload.cwd = values.get('cwd');
  if (values.get('purpose') !== undefined) payload.purpose = values.get('purpose');
  if (values.get('session') !== undefined) payload.sessionId = values.get('session');
  if (values.get('timeout') !== undefined) {
    const timeout = Number(values.get('timeout'));
    if (!Number.isFinite(timeout) || timeout <= 0) {
      console.error('bm secret use: --timeout 必须是正数（毫秒）');
      return 1;
    }
    payload.timeoutMs = timeout;
  }
  const dataDir = await dataDirOf(values);
  const body = mustOk(
    await daemonFetch(dataDir, 'POST', '/v1/vault/use', payload, 130_000),
    '注入式执行',
  );
  const result = body.result;
  if (parsed.parsed.flags.has('json')) {
    printJson(body);
  } else {
    if (typeof result?.stdout === 'string' && result.stdout !== '')
      process.stdout.write(result.stdout);
    if (typeof result?.stderr === 'string' && result.stderr !== '')
      process.stderr.write(result.stderr);
    console.error(
      `[bm secret use] ${name} 退出码=${result?.exitCode ?? 'null'} 时长=${result?.durationMs ?? '?'}ms 命令摘要=${result?.commandDigest ?? '?'} 输出已脱敏`,
    );
  }
  return result?.ok === false ? 1 : 0;
}

async function secretRead(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir', 'lease', 'purpose', 'session']);
  if (!parsed.ok) {
    console.error(`bm secret read: ${parsed.message}`);
    return 1;
  }
  const name = requiredName(parsed.parsed.positionals, 'bm secret read: 缺少条目名');
  const values = parsed.parsed.values;
  const payload: Record<string, unknown> = { name };
  if (values.get('lease') !== undefined) payload.lease = values.get('lease');
  if (values.get('purpose') !== undefined) payload.purpose = values.get('purpose');
  if (values.get('session') !== undefined) payload.sessionId = values.get('session');
  const dataDir = await dataDirOf(values);
  const reply = await daemonFetch(dataDir, 'POST', '/v1/vault/read', payload);
  if (reply.status < 200 || reply.status >= 300) {
    throw new Error(`bm secret read 失败：${describeError(reply)}`);
  }
  const body = reply.body;
  if (parsed.parsed.flags.has('json')) {
    printJson(body);
    return 0;
  }
  if (body?.status === 'pending') {
    console.log(body.message);
    console.log(`  challengeId: ${body.challenge?.id}`);
    console.log(`  intentDigest: ${body.intentDigest}`);
    console.log(`  expiresAt: ${body.expiresAt}`);
    console.log('  请人类批准：bm twofa approve <challengeId> --confirm 或 --totp <code>');
    console.log('  然后用 --lease <lease> 重试 bm secret read。');
    return 0;
  }
  if (typeof body?.value === 'string') {
    console.log(body.value);
    return 0;
  }
  printJson(body);
  return 0;
}

export const secretCommand: CliCommand = {
  name: 'secret',
  describe: '加密库：条目（密文）/注入式使用/2FA 读取/轮换与清除',
  async run(argv: readonly string[]): Promise<number> {
    const subcommand = argv[0];
    if (subcommand === undefined || subcommand === '--help' || subcommand === '-h') {
      console.log(USAGE);
      return subcommand === undefined ? 1 : 0;
    }
    try {
      switch (subcommand) {
        case 'status':
          return await secretStatus(argv.slice(1));
        case 'list':
          return await secretList(argv.slice(1));
        case 'add':
          return await secretAdd(argv.slice(1));
        case 'remove':
        case 'rotate':
        case 'purge':
        case 'versions':
          return await secretEntryAction(subcommand, argv.slice(1));
        case 'use':
          return await secretUse(argv.slice(1));
        case 'read':
          return await secretRead(argv.slice(1));
        default:
          console.error(
            `bm secret: 未知子命令 "${subcommand}"。可用：status / list / add / remove / purge / rotate / versions / use / read`,
          );
          return 1;
      }
    } catch (error) {
      console.error(`bm secret: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  },
};
