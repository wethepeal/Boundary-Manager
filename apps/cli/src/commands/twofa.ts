import { join } from 'node:path';
import type { CliCommand } from './index.js';

const USAGE = `用法: bm twofa <子命令> [选项]

子命令（经本机 bmd 的 /v1/2fa/* 接口）:
  status                                     2FA 状态（TOTP 是否登记/锁定、挑战数、TTL 配置）
  enroll [--account <name>]                  登记/重置 TOTP 种子（只显示一次；不进入日志/审计）
  challenges [--json]                        列出挑战（pending/approved/denied/expired）
  create --intent <text> [选项]              创建测试挑战（--scope <key> --action-kind <k> --target <t> --ttl <ms>）
  approve <challengeId> --confirm | --totp <code> [--remember]
                                             批准挑战并签发一次性 lease（--remember 记住同类动作 5 分钟）
  deny <challengeId>                         拒绝挑战
  verify <lease> --intent-digest <digest>    校验并消费一次性 lease（一次性；篡改目标会失败并告警）
  --help                                     显示此帮助

通用选项:
  --data-dir <dir>                           数据目录（缺省取 BM_DATA_DIR 或 %LOCALAPPDATA%\\\\BoundaryManager）
  --json                                     输出 JSON

说明：TOTP 错误 5 次锁定 5 分钟，锁定期间可用 approve --confirm 人工确认兜底。`;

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
      signal: AbortSignal.timeout(20_000),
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

async function twofaStatus(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir']);
  if (!parsed.ok) {
    console.error(`bm twofa status: ${parsed.message}`);
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const status = mustOk(await daemonFetch(dataDir, 'GET', '/v1/2fa/status'), '读取 2FA 状态');
  if (parsed.parsed.flags.has('json')) {
    printJson(status);
    return 0;
  }
  console.log('2FA 状态');
  console.log(`  TOTP 种子：${status.totpEnrolled ? '已登记' : '未登记（可用 bm twofa enroll）'}`);
  console.log(
    `  TOTP 锁定：${status.totpLocked ? `已锁定至 ${status.lockedUntil}` : '否'}；失败次数 ${status.totpFailures}/${status.totpMaxFailures}`,
  );
  console.log(
    `  挑战：待批准 ${status.pendingChallenges}，已过期 ${status.expiredChallenges}，总计 ${status.totalChallenges}；记住授权 ${status.rememberGrants}`,
  );
  console.log(
    `  TTL：challenge=${status.config.challengeTtlMs}ms，lease=${status.config.leaseTtlMs}ms，readLease=${status.config.readLeaseTtlMs}ms，remember=${status.config.rememberTtlMs}ms`,
  );
  return 0;
}

async function twofaEnroll(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir', 'account']);
  if (!parsed.ok) {
    console.error(`bm twofa enroll: ${parsed.message}`);
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const accountName = parsed.parsed.values.get('account');
  const body = mustOk(
    await daemonFetch(
      dataDir,
      'POST',
      '/v1/2fa/totp/enroll',
      accountName === undefined ? {} : { accountName },
    ),
    '登记 TOTP',
  );
  const enrollment = body.enrollment;
  if (parsed.parsed.flags.has('json')) {
    printJson(enrollment);
    return 0;
  }
  console.log('TOTP 已登记（种子仅加密保存于 vault.db；请勿把下面的种子分享或提交到仓库）。');
  console.log(`  账号：${enrollment.accountName}`);
  console.log(`  secret：${enrollment.secret}`);
  console.log(`  otpauth URI：${enrollment.uri}`);
  console.log(
    `  digits=${enrollment.digits} period=${enrollment.periodSeconds}s algorithm=${enrollment.algorithm}`,
  );
  return 0;
}

async function twofaChallenges(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir']);
  if (!parsed.ok) {
    console.error(`bm twofa challenges: ${parsed.message}`);
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const body = mustOk(await daemonFetch(dataDir, 'GET', '/v1/2fa/challenges'), '读取 2FA 挑战');
  if (parsed.parsed.flags.has('json')) {
    printJson(body);
    return 0;
  }
  const challenges = Array.isArray(body.challenges) ? body.challenges : [];
  if (challenges.length === 0) {
    console.log('（没有 2FA 挑战）');
    return 0;
  }
  for (const challenge of challenges) {
    console.log(
      `${challenge.id}  [${challenge.status}]  ${challenge.actionKind ?? 'intent'}:${challenge.target ?? ''}  created=${challenge.createdAt}  expires=${challenge.expiresAt}  digest=${challenge.intentDigest}`,
    );
  }
  return 0;
}

async function twofaCreate(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir', 'intent', 'scope', 'action-kind', 'target', 'ttl']);
  if (!parsed.ok) {
    console.error(`bm twofa create: ${parsed.message}`);
    return 1;
  }
  const values = parsed.parsed.values;
  const intent = values.get('intent');
  if (intent === undefined || intent.trim() === '') {
    console.error('bm twofa create: 需要 --intent <text>');
    return 1;
  }
  const payload: Record<string, unknown> = { intent };
  if (values.get('action-kind') !== undefined) payload.actionKind = values.get('action-kind');
  if (values.get('target') !== undefined) payload.target = values.get('target');
  if (values.get('scope') !== undefined) payload.scopeKey = values.get('scope');
  if (values.get('ttl') !== undefined) {
    const ttl = Number(values.get('ttl'));
    if (!Number.isFinite(ttl) || ttl <= 0) {
      console.error('bm twofa create: --ttl 必须是正数（毫秒）');
      return 1;
    }
    payload.ttlMs = ttl;
  }
  const dataDir = await dataDirOf(values);
  const body = mustOk(
    await daemonFetch(dataDir, 'POST', '/v1/2fa/challenges', payload),
    '创建 2FA 挑战',
  );
  if (parsed.parsed.flags.has('json')) {
    printJson(body);
    return 0;
  }
  const challenge = body.challenge;
  console.log(
    `已创建挑战 ${challenge.id}：intentDigest=${challenge.intentDigest}，scope=${challenge.scopeKey}，到期 ${challenge.expiresAt}`,
  );
  return 0;
}

async function twofaApprove(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir', 'totp'], ['confirm', 'remember']);
  if (!parsed.ok) {
    console.error(`bm twofa approve: ${parsed.message}`);
    return 1;
  }
  const id = parsed.parsed.positionals[0];
  if (id === undefined || id.trim() === '') {
    console.error('bm twofa approve: 缺少 challengeId');
    return 1;
  }
  const code = parsed.parsed.values.get('totp');
  const confirm = parsed.parsed.flags.has('confirm');
  if (code === undefined && !confirm) {
    console.error('bm twofa approve: 需要 --totp <code> 或 --confirm');
    return 1;
  }
  if (code !== undefined && confirm) {
    console.error('bm twofa approve: --totp 与 --confirm 只能二选一');
    return 1;
  }
  const payload: Record<string, unknown> = {
    method: code === undefined ? 'confirm' : 'totp',
    ...(code === undefined ? {} : { code }),
    ...(parsed.parsed.flags.has('remember') ? { remember: true } : {}),
  };
  const dataDir = await dataDirOf(parsed.parsed.values);
  const body = mustOk(
    await daemonFetch(
      dataDir,
      'POST',
      `/v1/2fa/challenges/${encodeURIComponent(id.trim())}/approve`,
      payload,
    ),
    '批准 2FA 挑战',
  );
  if (parsed.parsed.flags.has('json')) {
    printJson(body);
    return 0;
  }
  console.log(`已批准挑战 ${body.challenge?.id}（${body.challenge?.approvedBy}）`);
  console.log(
    `  一次性 lease：${body.lease?.token}\n  到期：${body.lease?.expiresAt}\n  leaseId：${body.lease?.leaseId}`,
  );
  if (parsed.parsed.flags.has('remember'))
    console.log('  已记住同类动作 5 分钟（审计逐条记录 remembered: true）');
  return 0;
}

async function twofaDeny(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir']);
  if (!parsed.ok) {
    console.error(`bm twofa deny: ${parsed.message}`);
    return 1;
  }
  const id = parsed.parsed.positionals[0];
  if (id === undefined || id.trim() === '') {
    console.error('bm twofa deny: 缺少 challengeId');
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const body = mustOk(
    await daemonFetch(
      dataDir,
      'POST',
      `/v1/2fa/challenges/${encodeURIComponent(id.trim())}/deny`,
      {},
    ),
    '拒绝 2FA 挑战',
  );
  if (parsed.parsed.flags.has('json')) printJson(body);
  else console.log(`已拒绝挑战 ${id.trim()}（状态 ${body.challenge?.status}）`);
  return 0;
}

async function twofaVerify(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ['data-dir', 'intent-digest']);
  if (!parsed.ok) {
    console.error(`bm twofa verify: ${parsed.message}`);
    return 1;
  }
  const lease = parsed.parsed.positionals[0];
  const intentDigest = parsed.parsed.values.get('intent-digest');
  if (lease === undefined || lease.trim() === '' || intentDigest === undefined) {
    console.error('bm twofa verify: 需要 <lease> 与 --intent-digest <digest>');
    return 1;
  }
  const dataDir = await dataDirOf(parsed.parsed.values);
  const reply = await daemonFetch(dataDir, 'POST', '/v1/2fa/leases/verify', {
    lease: lease.trim(),
    intentDigest,
  });
  if (parsed.parsed.flags.has('json')) {
    printJson(reply.body);
  } else if (reply.status >= 200 && reply.status < 300) {
    console.log(
      `租约有效并已消费：leaseId=${reply.body?.leaseId}，challengeId=${reply.body?.challengeId}，remembered=${reply.body?.remembered}`,
    );
  } else {
    console.error(`租约校验失败：${describeError(reply)}`);
  }
  return reply.status >= 200 && reply.status < 300 ? 0 : 1;
}

export const twofaCommand: CliCommand = {
  name: 'twofa',
  describe: '双因素认证：TOTP 登记 / 挑战 / 批准 / 一次性 lease 校验',
  async run(argv: readonly string[]): Promise<number> {
    const subcommand = argv[0];
    if (subcommand === undefined || subcommand === '--help' || subcommand === '-h') {
      console.log(USAGE);
      return subcommand === undefined ? 1 : 0;
    }
    try {
      switch (subcommand) {
        case 'status':
          return await twofaStatus(argv.slice(1));
        case 'enroll':
          return await twofaEnroll(argv.slice(1));
        case 'challenges':
          return await twofaChallenges(argv.slice(1));
        case 'create':
          return await twofaCreate(argv.slice(1));
        case 'approve':
          return await twofaApprove(argv.slice(1));
        case 'deny':
          return await twofaDeny(argv.slice(1));
        case 'verify':
          return await twofaVerify(argv.slice(1));
        default:
          console.error(
            `bm twofa: 未知子命令 "${subcommand}"。可用：status / enroll / challenges / create / approve / deny / verify`,
          );
          return 1;
      }
    } catch (error) {
      console.error(`bm twofa: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  },
};
