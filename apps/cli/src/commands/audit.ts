import { existsSync } from 'node:fs';
import type { AuditEvent } from '@boundary-manager/core';
import type { CliCommand } from './index.js';

const USAGE = `用法: bm audit <子命令> [选项]

子命令:
  tail    查看最近审计事件（只读）
  verify  校验哈希链与锚点，报告首个断点

选项:
  --db <path>          直接指定 boundary.db 路径
  --data-dir <dir>     指定数据目录（缺省取 BM_DATA_DIR 或 %LOCALAPPDATA%\\BoundaryManager）
  tail:   --limit <n>  返回最近 n 条（默认 20）；--json 输出 JSONL
  verify: --since <时间> 只校验该时间之后（含）的事件；--json 输出 JSON
  --help               显示此帮助`;

interface ParsedOptions {
  readonly positionals: readonly string[];
  readonly values: ReadonlyMap<string, string>;
  readonly flags: ReadonlySet<string>;
}

function parseOptions(
  argv: readonly string[],
  valueFlags: readonly string[],
): { ok: true; options: ParsedOptions } | { ok: false; message: string } {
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
    if (!arg.startsWith('--') || arg === '--') {
      positionals.push(arg);
      continue;
    }
    const equals = arg.indexOf('=');
    const name = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
    if (name === 'help') {
      flags.add('help');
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
    if (equals !== -1) return { ok: false, message: `选项 --${name} 不接受值` };
    if (name === 'json') {
      flags.add('json');
      continue;
    }
    return { ok: false, message: `未知选项 --${name}` };
  }
  return { ok: true, options: { positionals, values, flags } };
}

function resolveDbPath(
  values: ReadonlyMap<string, string>,
  databaseFilePath: (dataDir: string) => string,
  resolveDataDir: (override?: string) => string,
): string {
  const db = values.get('db');
  if (db !== undefined && db.trim() !== '') return db;
  return databaseFilePath(resolveDataDir(values.get('data-dir')));
}

function formatEvent(event: AuditEvent): string {
  const parts: string[] = [`#${event.seq}`, event.ts, event.kind];
  if (event.decision !== undefined) {
    let decision = `decision=${event.decision.kind}`;
    if (event.decision.ruleId !== undefined) decision += ` rule=${event.decision.ruleId}`;
    if (event.decision.reason !== undefined) {
      decision += ` reason=${event.decision.reason.replace(/\s+/g, ' ').slice(0, 160)}`;
    }
    parts.push(decision);
  }
  if (event.action !== undefined) {
    let action = `action=${event.action.kind}/${event.action.raw.tool}`;
    const target = event.action.targets[0];
    if (target !== undefined) action += ` target=${target.value}`;
    action += ` session=${event.action.origin.sessionId}`;
    parts.push(action);
  }
  if (event.human?.approvedBy !== undefined) {
    let human = `approvedBy=${event.human.approvedBy}`;
    if (event.human.challengeId !== undefined) human += ` challenge=${event.human.challengeId}`;
    parts.push(human);
  }
  return parts.join(' ');
}

async function auditTail(argv: readonly string[]): Promise<number> {
  const parsed = parseOptions(argv, ['db', 'data-dir', 'limit']);
  if (!parsed.ok) {
    console.error(`bm audit tail: ${parsed.message}`);
    return 1;
  }
  const { values, flags } = parsed.options;
  if (flags.has('help')) {
    console.log(USAGE);
    return 0;
  }
  if (parsed.options.positionals.length > 0) {
    console.error(`bm audit tail: 多余参数 ${parsed.options.positionals.join(' ')}`);
    return 1;
  }
  let limit = 20;
  const limitRaw = values.get('limit');
  if (limitRaw !== undefined) {
    if (!/^\d+$/.test(limitRaw) || Number(limitRaw) < 1) {
      console.error('bm audit tail: --limit 必须是正整数');
      return 1;
    }
    limit = Number(limitRaw);
  }
  const { AuditStore, databaseFilePath, resolveDataDir } = await import('@boundary-manager/daemon');
  const dbPath = resolveDbPath(values, databaseFilePath, resolveDataDir);
  if (!existsSync(dbPath)) {
    console.error(
      `bm audit tail: 数据库不存在：${dbPath}（请先启动 bmd 或用 --db/--data-dir 指定）`,
    );
    return 1;
  }
  const store = new AuditStore(dbPath, { readOnly: true });
  try {
    const events = store.tailEvents(limit);
    if (events.length === 0) {
      console.error('（无审计事件）');
      return 0;
    }
    for (const event of events) {
      console.log(flags.has('json') ? JSON.stringify(event) : formatEvent(event));
    }
    return 0;
  } finally {
    store.close();
  }
}

async function auditVerify(argv: readonly string[]): Promise<number> {
  const parsed = parseOptions(argv, ['db', 'data-dir', 'since']);
  if (!parsed.ok) {
    console.error(`bm audit verify: ${parsed.message}`);
    return 1;
  }
  const { values, flags } = parsed.options;
  if (flags.has('help')) {
    console.log(USAGE);
    return 0;
  }
  if (parsed.options.positionals.length > 0) {
    console.error(`bm audit verify: 多余参数 ${parsed.options.positionals.join(' ')}`);
    return 1;
  }
  const sinceRaw = values.get('since');
  let since: string | undefined;
  if (sinceRaw !== undefined) {
    const candidate = /^\d{4}-\d{2}-\d{2}$/.test(sinceRaw) ? `${sinceRaw}T00:00:00.000Z` : sinceRaw;
    if (!Number.isFinite(Date.parse(candidate))) {
      console.error(`bm audit verify: --since 不是合法时间：${sinceRaw}`);
      return 1;
    }
    since = candidate;
  }
  const { AuditStore, databaseFilePath, resolveDataDir } = await import('@boundary-manager/daemon');
  const dbPath = resolveDbPath(values, databaseFilePath, resolveDataDir);
  if (!existsSync(dbPath)) {
    console.error(
      `bm audit verify: 数据库不存在：${dbPath}（请先启动 bmd 或用 --db/--data-dir 指定）`,
    );
    return 1;
  }
  const store = new AuditStore(dbPath, { readOnly: true });
  try {
    const result = store.verifyChain(since === undefined ? {} : { since });
    if (flags.has('json')) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.ok) {
      const range =
        result.firstSeq === null || result.lastSeq === null
          ? '范围内无事件'
          : `seq ${result.firstSeq}..${result.lastSeq}`;
      console.log(
        `OK: 审计链校验通过（事件 ${result.checkedEvents} 条，${range}；锚点 ${result.checkedAnchors} 个）`,
      );
    } else {
      const first = result.firstBreak;
      console.log(
        `FAIL: 首个断点 seq=${first?.seq ?? '?'}${
          first?.id === undefined ? '' : ` (id=${first.id})`
        }：${first?.reason ?? 'UNKNOWN'} — ${first?.message ?? ''}`,
      );
      if (result.breaks.length > 1) {
        console.log(
          `（共发现 ${result.breaks.length} 个断点，已校验 ${result.checkedEvents} 条事件）`,
        );
      }
    }
    return result.ok ? 0 : 1;
  } finally {
    store.close();
  }
}

export const auditCommand: CliCommand = {
  name: 'audit',
  describe: '审计日志：tail / verify',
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
      if (subcommand === 'tail') return await auditTail(argv.slice(1));
      if (subcommand === 'verify') return await auditVerify(argv.slice(1));
      console.error(`bm audit: 未知子命令 "${subcommand}"。可用：tail / verify`);
      return 1;
    } catch (error) {
      console.error(`bm audit: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  },
};
