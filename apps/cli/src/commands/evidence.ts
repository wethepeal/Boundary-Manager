import { readFileSync } from 'node:fs';
import { verifyEvidenceBundles } from '@boundary-manager/evidence';
import type { CliCommand } from './index.js';

const USAGE = `用法: bm evidence <子命令> [选项]

子命令:
  export  导出离线可验证的合规证据包
  verify  离线校验证据包（签名、manifest、哈希链、声明必填字段与空洞披露；可一次校验多个包并按 seq 对齐）

export 选项:
  --session <id>          目标会话 id（必填）
  --from <时间>           起始时间（含；ISO 时间或 YYYY-MM-DD）
  --to <时间>             结束时间（含；ISO 时间或 YYYY-MM-DD，按当日 23:59:59.999Z）
  --out <dir>             输出目录（必须不存在或为空目录）
  --data-dir <dir>        数据目录（缺省取 BM_DATA_DIR 或 %LOCALAPPDATA%\\BoundaryManager）
  --protection-mode <m>   soft | hard（默认 soft）
  --platform <p>          平台名称（默认 process.platform）
  --adapter-version <v>   适配器版本（默认 unconfigured）
  --exec-allowlist <file> 可执行文件登记表 JSON（[{exePath,isShell}]，默认空）
  --json                  输出 JSON

verify 选项:
  <dir>...                一个或多个证据包目录
  --trusted-key <file>    可信设备公钥 PEM 文件（evidence 包现有 trustedPublicKeyPem 能力）；
                          提供时要求包内 SIGNATURE 的签名公钥与该公钥一致，否则报
                          SIGNATURE_TRUSTED_KEY_MISMATCH。用于证明证据包「由某台已知设备签发」，
                          而不只是「包内自洽」。离线审核说明见 docs/OFFLINE-REVIEW.md
  --json                  输出 JSON

  --help                  显示此帮助`;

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
    if (!arg.startsWith('--')) {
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

function parseBoundaryDate(raw: string, edge: 'from' | 'to'): Date {
  const candidate = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? `${raw}T${edge === 'from' ? '00:00:00.000' : '23:59:59.999'}Z`
    : raw;
  const date = new Date(candidate);
  if (!Number.isFinite(date.getTime())) {
    throw new Error(`时间参数非法：${raw}`);
  }
  return date;
}

function parseExecAllowlistFile(value: string): { exePath: string; isShell: boolean }[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(value, 'utf8'));
  } catch (error) {
    throw new Error(
      `无法读取 --exec-allowlist 文件 ${value}：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!Array.isArray(parsed)) {
    throw new Error('--exec-allowlist 文件必须是 JSON 数组');
  }
  return parsed.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(`--exec-allowlist[${index}] 必须是对象`);
    }
    const record = entry as Record<string, unknown>;
    if (typeof record.exePath !== 'string' || record.exePath.trim() === '') {
      throw new Error(`--exec-allowlist[${index}].exePath 缺失`);
    }
    if (typeof record.isShell !== 'boolean') {
      throw new Error(`--exec-allowlist[${index}].isShell 必须是布尔值`);
    }
    return { exePath: record.exePath, isShell: record.isShell };
  });
}

async function evidenceExport(argv: readonly string[]): Promise<number> {
  const parsed = parseOptions(argv, [
    'session',
    'from',
    'to',
    'out',
    'data-dir',
    'protection-mode',
    'platform',
    'adapter-version',
    'exec-allowlist',
  ]);
  if (!parsed.ok) {
    console.error(`bm evidence export: ${parsed.message}`);
    return 1;
  }
  const { values, flags, positionals } = parsed.options;
  if (flags.has('help')) {
    console.log(USAGE);
    return 0;
  }
  if (positionals.length > 0) {
    console.error(`bm evidence export: 多余参数 ${positionals.join(' ')}`);
    return 1;
  }
  const sessionId = values.get('session');
  const fromRaw = values.get('from');
  const toRaw = values.get('to');
  const outDir = values.get('out');
  const missing = [
    sessionId === undefined ? '--session' : undefined,
    fromRaw === undefined ? '--from' : undefined,
    toRaw === undefined ? '--to' : undefined,
    outDir === undefined ? '--out' : undefined,
  ].filter((item): item is string => item !== undefined);
  if (missing.length > 0) {
    console.error(`bm evidence export: 缺少必填选项 ${missing.join(' ')}`);
    return 1;
  }
  const protectionModeRaw = values.get('protection-mode') ?? 'soft';
  if (protectionModeRaw !== 'soft' && protectionModeRaw !== 'hard') {
    console.error('bm evidence export: --protection-mode 必须是 soft 或 hard');
    return 1;
  }
  let from: Date;
  let to: Date;
  try {
    from = parseBoundaryDate(fromRaw ?? '', 'from');
    to = parseBoundaryDate(toRaw ?? '', 'to');
  } catch (error) {
    console.error(`bm evidence export: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const dataDir = values.get('data-dir');
  const platform = values.get('platform');
  const adapterVersion = values.get('adapter-version');
  const allowlistRaw = values.get('exec-allowlist');
  try {
    const execAllowlist =
      allowlistRaw === undefined ? undefined : parseExecAllowlistFile(allowlistRaw);
    const { exportEvidenceFromStore } = await import('@boundary-manager/daemon');
    const result = exportEvidenceFromStore({
      sessionId: sessionId ?? '',
      from,
      to,
      outDir: outDir ?? '',
      protectionMode: protectionModeRaw,
      ...(dataDir === undefined ? {} : { dataDir }),
      ...(platform === undefined ? {} : { platform }),
      ...(adapterVersion === undefined ? {} : { adapterVersion }),
      ...(execAllowlist === undefined ? {} : { execAllowlist }),
    });
    if (flags.has('json')) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`证据包已导出：${result.dir}`);
      console.log(`  目标会话：${result.sessionId}`);
      console.log(`  时间范围：${result.range.from} ~ ${result.range.to}`);
      console.log(`  事件数：${result.eventCount}（快照版本 ${result.snapshotVersion}）`);
      console.log(`  manifest：${result.manifestSha256}`);
      console.log(`  文件：${result.files.join(', ')}`);
    }
    return 0;
  } catch (error) {
    console.error(`bm evidence export: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

function evidenceVerify(argv: readonly string[]): number {
  const parsed = parseOptions(argv, ['trusted-key']);
  if (!parsed.ok) {
    console.error(`bm evidence verify: ${parsed.message}`);
    return 1;
  }
  const { flags, positionals, values } = parsed.options;
  if (flags.has('help')) {
    console.log(USAGE);
    return 0;
  }
  if (positionals.length === 0) {
    console.error('bm evidence verify: 至少需要一个证据包目录');
    return 1;
  }
  let trustedPublicKeyPem: string | undefined;
  const trustedKeyPath = values.get('trusted-key');
  if (trustedKeyPath !== undefined) {
    if (trustedKeyPath.trim() === '') {
      console.error('bm evidence verify: --trusted-key 需要公钥 PEM 文件路径');
      return 1;
    }
    try {
      trustedPublicKeyPem = readFileSync(trustedKeyPath, 'utf8');
    } catch (error) {
      console.error(
        `bm evidence verify: 无法读取 --trusted-key 文件 ${trustedKeyPath}：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return 1;
    }
    if (trustedPublicKeyPem.trim() === '') {
      console.error(`bm evidence verify: --trusted-key 文件为空：${trustedKeyPath}`);
      return 1;
    }
  }
  try {
    const result = verifyEvidenceBundles(
      positionals,
      trustedPublicKeyPem === undefined ? {} : { trustedPublicKeyPem },
    );
    if (flags.has('json')) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      for (const bundle of result.bundles) {
        if (bundle.result.ok) {
          console.log(
            `✓ ${bundle.dir}：校验通过（事件 ${bundle.result.eventCount} 条，文件 ${bundle.result.checkedFiles} 个${
              trustedPublicKeyPem === undefined ? '' : '，签名公钥与 --trusted-key 一致'
            }）`,
          );
          const declaration = bundle.result.declaration;
          if (declaration !== undefined) {
            console.log(
              `  声明：protectionMode=${declaration.protectionMode ?? '?'} · platform=${
                declaration.platform ?? '?'
              } · rulesVersion=${declaration.rulesVersion ?? '?'} · knownGaps=${
                declaration.knownGaps.length
              } · execAllowlist=${declaration.execAllowlistCount}（isShell=${
                declaration.shellAllowlistEntries
              }）`,
            );
          }
          continue;
        }
        console.log(`✗ ${bundle.dir}：校验失败（${bundle.result.issues.length} 个问题）`);
        for (const issue of bundle.result.issues) {
          const location = [
            issue.file === undefined ? '' : issue.file,
            issue.line === undefined ? '' : `:${issue.line}`,
          ].join('');
          const seq = issue.seq === undefined ? '' : ` seq=${issue.seq}`;
          const eventId = issue.eventId === undefined ? '' : ` id=${issue.eventId}`;
          console.log(
            `  - [${issue.code}]${location === '' ? '' : ` ${location}`}${seq}${eventId}：${issue.message}`,
          );
        }
        if (bundle.result.firstBadEvent !== undefined) {
          const bad = bundle.result.firstBadEvent;
          console.log(
            `  首个问题事件：seq=${bad.seq ?? '?'}${bad.id === undefined ? '' : ` id=${bad.id}`}${
              bad.line === undefined ? '' : ` 行=${bad.line}`
            } (${bad.code})`,
          );
        }
      }
      for (const overlap of result.overlaps) {
        if (!overlap.rangesOverlap) {
          console.log(`重叠检查 ${overlap.a} ↔ ${overlap.b}：时间范围无重叠`);
          continue;
        }
        console.log(
          `重叠检查 ${overlap.a} ↔ ${overlap.b}：${
            overlap.ok ? '一致' : '矛盾'
          }（按 seq 对齐公共事件 ${overlap.commonSeqCount} 条）`,
        );
        for (const issue of overlap.issues) {
          console.log(
            `  - [${issue.code}]${issue.seq === undefined ? '' : ` seq=${issue.seq}`}：${issue.message}`,
          );
        }
      }
    }
    return result.ok ? 0 : 1;
  } catch (error) {
    console.error(`bm evidence verify: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

export const evidenceCommand: CliCommand = {
  name: 'evidence',
  describe: '证据包：export / verify',
  async run(argv: readonly string[]): Promise<number> {
    const subcommand = argv[0];
    if (subcommand === undefined) {
      console.log(USAGE);
      return 1;
    }
    if (subcommand === '--help' || subcommand === '-h') {
      console.log(USAGE);
      return 0;
    }
    try {
      if (subcommand === 'export') return await evidenceExport(argv.slice(1));
      if (subcommand === 'verify') return evidenceVerify(argv.slice(1));
      console.error(`bm evidence: 未知子命令 "${subcommand}"。可用：export / verify`);
      return 1;
    } catch (error) {
      console.error(`bm evidence: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  },
};
