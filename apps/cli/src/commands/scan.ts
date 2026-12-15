import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  BoundaryConfigError,
  loadBoundaryConfigFile,
  type BoundaryConfig,
} from '@boundary-manager/adapter-dsh';
import {
  AuditStore,
  databaseFilePath,
  readRuntime,
  resolveDataDir,
} from '@boundary-manager/daemon';
import {
  SCAN_LEVEL_RANK,
  SCAN_LEVELS,
  isScanReportFormat,
  renderScanReport,
  scanProject,
  summarizeReportForAudit,
  validateScanPolicy,
  type ScanLevel,
  type ScanPolicyConfig,
  type ScanReport,
  type ScanReportFormat,
} from '@boundary-manager/scan';
import type { CliCommand } from './index.js';

const USAGE = `用法: bm scan [path] [选项]

扫描目录或文件中的敏感信息（凭证 / 个人信息 / 内网信息 / 高熵串 / 敏感文件类型）。
默认输出 Markdown 报告、默认不联网、默认不显示命中明文值。

选项:
  --format <md|json|sarif>       报告格式（默认 md；--json 等价 --format json）
  --out <path>                   写入报告文件（目录自动命名为 scan-report-<时间戳>.<ext>）
  --history                      同时扫描 git 历史（需要本地 git；不联网）
  --no-history                   覆盖配置，关闭 git 历史扫描
  --show-secrets                 显式在报告中显示命中明文值；开启行为写入审计链（审计失败则中止）
  --audit                        把本次扫描摘要写入审计链（scan 事件）
  --min-level <L0-L4>            只报告不低于该等级的命中（覆盖配置）
  --fail-on <L0-L4>              命中达到该等级时退出码为 2（CI 用）
  --mode <blacklist|whitelist>   覆盖配置中的白/黑名单模式
  --include <pattern>            追加白名单 include 规则（可重复）
  --entropy-threshold <n>        高熵阈值 bits/char（默认 4.0）
  --no-entropy                   关闭高熵检测
  --max-file-bytes <n>           工作树单文件大小上限（字节）
  --max-blob-bytes <n>           git 单 blob 大小上限（字节）
  --config <file>                读取 boundary.config.yaml 的 scan 段
                                 （默认 <data-dir>/boundary.config.yaml，存在则读）
  --data-dir <dir>               数据目录（缺省取 BM_DATA_DIR 或 %LOCALAPPDATA%\\\\BoundaryManager）
  --progress                     向 stderr 输出扫描进度
  --json                         等价 --format json
  --help                         显示此帮助

退出码: 0 成功；1 错误；2 --fail-on 阈值命中；130 扫描被中断（Ctrl+C）。
说明: 报告默认脱敏；--show-secrets 的明文只写入报告，不写入审计原因字段。`;

interface Parsed {
  readonly positionals: readonly string[];
  readonly values: ReadonlyMap<string, string>;
  readonly multi: ReadonlyMap<string, readonly string[]>;
  readonly flags: ReadonlySet<string>;
}

function parseArgs(
  argv: readonly string[],
  valueFlags: readonly string[],
  booleanFlags: readonly string[] = [],
  repeatableFlags: readonly string[] = [],
): { ok: true; parsed: Parsed } | { ok: false; message: string } {
  const positionals: string[] = [];
  const values = new Map<string, string>();
  const multi = new Map<string, string[]>();
  const flags = new Set<string>();
  const valueSet = new Set(valueFlags);
  const booleanSet = new Set([...booleanFlags, 'help', 'json']);
  const repeatSet = new Set(repeatableFlags);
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
    if (valueSet.has(name) || repeatSet.has(name)) {
      let value: string;
      if (equals !== -1) {
        value = arg.slice(equals + 1);
      } else {
        const next = argv[index + 1];
        if (next === undefined) return { ok: false, message: `选项 --${name} 缺少值` };
        value = next;
        index += 1;
      }
      if (repeatSet.has(name)) {
        const list = multi.get(name) ?? [];
        list.push(value);
        multi.set(name, list);
      } else {
        values.set(name, value);
      }
      continue;
    }
    return { ok: false, message: `未知选项 --${name}` };
  }
  return { ok: true, parsed: { positionals, values, multi, flags } };
}

async function dataDirOf(values: ReadonlyMap<string, string>): Promise<string> {
  return resolveDataDir(values.get('data-dir'));
}

function parseLevel(value: string | undefined, label: string): ScanLevel | undefined {
  if (value === undefined) return undefined;
  if (!(SCAN_LEVELS as readonly string[]).includes(value)) {
    throw new Error(`${label} 必须是 L0–L4 之一，收到：${value}`);
  }
  return value as ScanLevel;
}

function parsePositiveInt(value: string | undefined, label: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${label} 必须是正整数，收到：${value}`);
  }
  return parsed;
}

function formatExtension(format: ScanReportFormat): string {
  return format === 'json' ? 'json' : format === 'sarif' ? 'sarif' : 'md';
}

function printProgressLine(
  phase: string,
  details: string,
  lastPrintAt: { value: number },
  force: boolean,
): void {
  const now = Date.now();
  if (!force && now - lastPrintAt.value < 1000) return;
  lastPrintAt.value = now;
  console.error(`[scan] ${phase} ${details}`);
}

async function appendAuditEvent(
  dataDir: string,
  draft: {
    readonly id: string;
    readonly ts: string;
    readonly kind: 'scan';
    readonly decision: { readonly kind: 'pass'; readonly ruleId: string; readonly reason: string };
  },
): Promise<void> {
  // 优先走运行中的 bmd（/v1/scan/audit），不可用或失败时直接追加到本机审计链。
  try {
    const runtime = readRuntime(dataDir);
    if (runtime !== undefined) {
      const response = await fetch(`http://127.0.0.1:${runtime.port}/v1/scan/audit`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${runtime.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(draft),
        signal: AbortSignal.timeout(3000),
      });
      if (response.ok) return;
    }
  } catch {
    // 落回本地审计链。
  }
  mkdirSync(dataDir, { recursive: true });
  const store = new AuditStore(databaseFilePath(dataDir));
  try {
    store.appendEvent(draft as never);
  } finally {
    store.close();
  }
}

function buildMergedConfig(base: ScanPolicyConfig | undefined, parsed: Parsed): ScanPolicyConfig {
  const merged: Record<string, unknown> =
    base === undefined ? {} : (JSON.parse(JSON.stringify(base)) as Record<string, unknown>);
  const values = parsed.values;
  const mode = values.get('mode');
  if (mode !== undefined) {
    if (mode !== 'blacklist' && mode !== 'whitelist') {
      throw new Error(`--mode 必须是 blacklist 或 whitelist，收到：${mode}`);
    }
    merged.mode = mode;
  }
  const includes = parsed.multi.get('include');
  if (includes !== undefined) {
    const existing = Array.isArray(merged.include)
      ? (merged.include as unknown[]).filter((item): item is string => typeof item === 'string')
      : [];
    merged.include = [...existing, ...includes];
  }
  const entropyThreshold = values.get('entropy-threshold');
  if (entropyThreshold !== undefined) {
    const parsedThreshold = Number(entropyThreshold);
    if (!Number.isFinite(parsedThreshold)) {
      throw new Error(`--entropy-threshold 必须是数字，收到：${entropyThreshold}`);
    }
    merged.entropyThreshold = parsedThreshold;
  }
  if (parsed.flags.has('no-entropy')) merged.entropyEnabled = false;
  const maxFileBytes = parsePositiveInt(values.get('max-file-bytes'), '--max-file-bytes');
  if (maxFileBytes !== undefined) merged.maxFileBytes = maxFileBytes;
  const maxBlobBytes = parsePositiveInt(values.get('max-blob-bytes'), '--max-blob-bytes');
  if (maxBlobBytes !== undefined) merged.maxBlobBytes = maxBlobBytes;
  const minLevel = parseLevel(values.get('min-level'), '--min-level');
  if (minLevel !== undefined) merged.minLevel = minLevel;
  if (parsed.flags.has('history') && parsed.flags.has('no-history')) {
    throw new Error('--history 与 --no-history 不能同时使用');
  }
  if (parsed.flags.has('history')) merged.history = true;
  if (parsed.flags.has('no-history')) merged.history = false;
  return merged as ScanPolicyConfig;
}

function printSummary(report: ScanReport, stream: 'stdout' | 'stderr'): void {
  const counts = SCAN_LEVELS.map((level) => `${level}=${report.summary.byLevel[level]}`).join(' ');
  const line = `扫描${report.status === 'cancelled' ? '已中断（部分结果）' : '完成'}：命中 ${report.summary.total} 条（${counts}），文件 ${report.summary.filesScanned}，行 ${report.summary.linesScanned}，用时 ${report.durationMs}ms，报告含明文=${report.showSecrets ? '是' : '否'}`;
  if (stream === 'stdout') console.log(line);
  else console.error(line);
}

export const scanCommand: CliCommand = {
  name: 'scan',
  describe: '脱敏扫描：规则包 v1 / 熵检测 / git 历史 / L0–L4 / JSON·MD·SARIF 报告',
  async run(argv: readonly string[]): Promise<number> {
    const parsed = parseArgs(
      argv,
      [
        'format',
        'out',
        'min-level',
        'fail-on',
        'mode',
        'entropy-threshold',
        'max-file-bytes',
        'max-blob-bytes',
        'config',
        'data-dir',
      ],
      ['history', 'no-history', 'show-secrets', 'audit', 'no-entropy', 'progress'],
      ['include'],
    );
    if (!parsed.ok) {
      console.error(`bm scan: ${parsed.message}`);
      return 1;
    }
    const args = parsed.parsed;
    if (args.flags.has('help')) {
      console.log(USAGE);
      return 0;
    }
    try {
      if (args.positionals.length > 1) {
        console.error('bm scan: 只能指定一个扫描路径');
        return 1;
      }
      const root = resolve(args.positionals[0] ?? process.cwd());
      if (!existsSync(root)) {
        console.error(`bm scan: 扫描目标不存在：${root}`);
        return 1;
      }
      let format: ScanReportFormat;
      const rawFormat = args.values.get('format');
      if (rawFormat !== undefined) {
        if (!isScanReportFormat(rawFormat)) {
          console.error('bm scan: --format 必须是 md | json | sarif');
          return 1;
        }
        format = rawFormat;
        if (args.flags.has('json')) {
          console.error('bm scan: --json 与 --format 不能同时使用');
          return 1;
        }
      } else if (args.flags.has('json')) {
        format = 'json';
      } else {
        format = 'md';
      }
      const failOn = parseLevel(args.values.get('fail-on'), '--fail-on');
      const dataDir = await dataDirOf(args.values);

      // 读取配置文件的 scan 段（可选）。
      const explicitConfig = args.values.get('config');
      let configPath: string | undefined;
      if (explicitConfig !== undefined) {
        configPath = resolve(explicitConfig);
        if (!existsSync(configPath)) {
          console.error(`bm scan: 配置文件不存在：${configPath}`);
          return 1;
        }
      } else {
        const candidate = join(dataDir, 'boundary.config.yaml');
        if (existsSync(candidate)) configPath = candidate;
      }
      let boundaryConfig: BoundaryConfig | undefined;
      if (configPath !== undefined) {
        try {
          boundaryConfig = loadBoundaryConfigFile(configPath);
        } catch (error) {
          if (error instanceof BoundaryConfigError) {
            console.error(`bm scan: 配置文件非法：${error.message}`);
            for (const issue of error.issues) {
              console.error(`  ${issue.path}: ${issue.message}`);
            }
          } else {
            console.error(
              `bm scan: 读取配置失败：${error instanceof Error ? error.message : String(error)}`,
            );
          }
          return 1;
        }
      }
      let merged: ScanPolicyConfig;
      try {
        merged = buildMergedConfig(boundaryConfig?.scan, args);
      } catch (error) {
        console.error(`bm scan: ${error instanceof Error ? error.message : String(error)}`);
        return 1;
      }
      const issues = validateScanPolicy(merged);
      if (issues.length > 0) {
        console.error('bm scan: 扫描配置非法：');
        for (const issue of issues) console.error(`  ${issue.path}: ${issue.message}`);
        return 1;
      }

      const controller = new AbortController();
      let sigintCount = 0;
      const progressEnabled = args.flags.has('progress') || process.stderr.isTTY === true;
      const lastProgress = { value: 0 };
      let lastPhase = '';
      const onSigint = (): void => {
        sigintCount += 1;
        if (sigintCount === 1) {
          console.error('bm scan: 收到中断信号，正在停止扫描（再次 Ctrl+C 强制退出）…');
          controller.abort();
        } else {
          process.exit(130);
        }
      };
      process.on('SIGINT', onSigint);
      let report: ScanReport;
      try {
        report = await scanProject({
          root,
          config: merged,
          showSecrets: args.flags.has('show-secrets'),
          signal: controller.signal,
          ...(progressEnabled
            ? {
                onProgress: (progress) => {
                  const details = `phase=${progress.phase} files=${progress.filesScanned}/${progress.filesTotal} lines=${progress.linesScanned} gitObjects=${progress.gitObjectsScanned}`;
                  const force = progress.phase !== lastPhase;
                  lastPhase = progress.phase;
                  printProgressLine(progress.phase, details, lastProgress, force);
                },
              }
            : {}),
        });
      } finally {
        process.removeListener('SIGINT', onSigint);
      }

      // 审计：--show-secrets 必须留证（写审计失败则中止，不输出明文报告）；--audit 记录摘要。
      const wantShowSecrets = args.flags.has('show-secrets');
      const wantAudit = args.flags.has('audit') || wantShowSecrets;
      if (wantAudit) {
        try {
          const ts = new Date().toISOString();
          if (wantShowSecrets) {
            await appendAuditEvent(dataDir, {
              id: `scan-show-secrets-${randomUUID()}`,
              ts,
              kind: 'scan',
              decision: {
                kind: 'pass',
                ruleId: 'scan.show-secrets',
                reason: `CLI 显式开启 --show-secrets：${summarizeReportForAudit(report)}（明文不写入审计）`,
              },
            });
          }
          await appendAuditEvent(dataDir, {
            id: `scan-cli-${randomUUID()}`,
            ts,
            kind: 'scan',
            decision: {
              kind: 'pass',
              ruleId: 'scan.run',
              reason: `CLI 扫描：${summarizeReportForAudit(report)}`,
            },
          });
        } catch (error) {
          console.error(
            `bm scan: 审计写入失败，已中止输出报告（fail-closed）：${error instanceof Error ? error.message : String(error)}`,
          );
          return 1;
        }
      }

      const content = renderScanReport(report, format);
      const out = args.values.get('out');
      if (out !== undefined) {
        let outPath = resolve(out);
        if (existsSync(outPath) && statSync(outPath).isDirectory()) {
          outPath = join(
            outPath,
            `scan-report-${new Date().toISOString().replace(/[:.]/g, '-')}.${formatExtension(format)}`,
          );
        } else if (out.endsWith('/') || out.endsWith('\\')) {
          outPath = join(
            outPath,
            `scan-report-${new Date().toISOString().replace(/[:.]/g, '-')}.${formatExtension(format)}`,
          );
        }
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileSync(outPath, content, 'utf8');
        console.log(`报告已写入 ${outPath}`);
        printSummary(report, 'stdout');
      } else {
        process.stdout.write(content);
        printSummary(report, 'stderr');
      }

      if (report.status === 'cancelled') return 130;
      if (
        failOn !== undefined &&
        report.findings.some((finding) => SCAN_LEVEL_RANK[finding.level] >= SCAN_LEVEL_RANK[failOn])
      ) {
        console.error(`bm scan: 命中达到 --fail-on ${failOn} 阈值，退出码 2`);
        return 2;
      }
      return 0;
    } catch (error) {
      console.error(`bm scan: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  },
};
