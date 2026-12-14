import { resolve } from 'node:path';
import type { PolicySnapshot } from '@boundary-manager/core';
import {
  DSH_ENGINES_RANGE,
  BoundaryConfigError,
  compileBoundaryPolicy,
  generateDshArtifact,
  loadBoundaryConfigFile,
  resolveBoundaryConfig,
  type BoundaryConfig,
} from '@boundary-manager/adapter-dsh';
import {
  databaseFilePath,
  hmacKeyBytes,
  loadDeviceKeys,
  resolveDataDir,
  SnapshotService,
} from '@boundary-manager/daemon';
import { canonicalJson, isSnapshotExpired } from '@boundary-manager/policy';
import type { CliCommand } from './index.js';

const USAGE = `用法: bm build --target dsh [选项]

按当前配置生成可安装的 DSH 插件压缩包（产物 + 目录 + MANIFEST.json）。

选项:
  --config <file>     配置文件（YAML 或 JSON，默认 ./boundary.config.yaml）
  --out <dir>         输出目录（默认 ./dist）
  --data-dir <dir>    本机 bmd 数据目录（缺省取 BM_DATA_DIR 或标准目录）
  --json              输出 JSON
  --help              显示此帮助

说明:
  - 策略快照由本机 bmd 设备密钥签名；活跃快照与配置一致时复用，否则版本号递增。
  - 验签密钥只留在本机数据目录，不进入产物。
  - 生成器目标仅支持 dsh（engines.dsh ${DSH_ENGINES_RANGE}）。`;

interface ParsedOptions {
  readonly positionals: readonly string[];
  readonly values: ReadonlyMap<string, string>;
  readonly flags: ReadonlySet<string>;
}

function parseOptions(
  argv: readonly string[],
  valueFlags: readonly string[],
):
  | { readonly ok: true; readonly options: ParsedOptions }
  | { readonly ok: false; readonly message: string } {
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

/**
 * 获取/复用与配置匹配的活跃策略快照。
 * 同一配置在 TTL 内重复构建会复用同一快照，从而保持产物幂等。
 */
export function ensureSnapshotForBuild(
  config: BoundaryConfig,
  options: { readonly dataDir?: string; readonly now?: Date } = {},
): PolicySnapshot {
  const resolved = resolveBoundaryConfig(config);
  const dataDir = resolveDataDir(options.dataDir);
  const deviceKeys = loadDeviceKeys(dataDir);
  if (deviceKeys === undefined) {
    throw new BoundaryConfigError([
      {
        code: 'BM_DEVICE_KEY_MISSING',
        path: 'data-dir',
        message: `设备密钥不存在（${dataDir}）；请先运行 bmd 完成初始化`,
      },
    ]);
  }
  const compiled = compileBoundaryPolicy(config);
  const now = options.now ?? new Date();
  const ttlMs = resolved.snapshot.ttlSeconds * 1000;
  const service = new SnapshotService(databaseFilePath(dataDir), hmacKeyBytes(deviceKeys), {
    ttlMs,
  });
  try {
    const active = service.getActive();
    if (
      active !== undefined &&
      !isSnapshotExpired(active, now) &&
      canonicalJson(active.body) === canonicalJson(compiled.body)
    ) {
      return active;
    }
    return service.issue(compiled.body, { now, ttlMs });
  } finally {
    service.close();
  }
}

async function runBuild(argv: readonly string[]): Promise<number> {
  const parsed = parseOptions(argv, ['config', 'out', 'data-dir', 'target']);
  if (!parsed.ok) {
    console.error(`bm build: ${parsed.message}`);
    return 1;
  }
  const { values, flags, positionals } = parsed.options;
  if (flags.has('help')) {
    console.log(USAGE);
    return 0;
  }
  if (positionals.length > 0) {
    console.error(`bm build: 多余参数 ${positionals.join(' ')}`);
    return 1;
  }
  const target = values.get('target');
  if (target !== undefined && target !== 'dsh') {
    console.error(`bm build: M2 仅支持 --target dsh（收到 ${target}）`);
    return 1;
  }
  const configPath = resolve(values.get('config') ?? 'boundary.config.yaml');
  let config: BoundaryConfig;
  try {
    config = loadBoundaryConfigFile(configPath);
  } catch (error) {
    if (error instanceof BoundaryConfigError) {
      console.error(`bm build: 配置校验失败（${configPath}）`);
      for (const issue of error.issues) {
        console.error(`  - [${issue.code}] ${issue.path}: ${issue.message}`);
      }
      return 1;
    }
    console.error(`bm build: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const outDir = resolve(values.get('out') ?? 'dist');
  const dataDir = values.get('data-dir');
  try {
    const snapshot = ensureSnapshotForBuild(config, {
      ...(dataDir === undefined ? {} : { dataDir }),
    });
    const result = await generateDshArtifact({ config, snapshot, outDir });
    if (flags.has('json')) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`已生成 DSH 产物：${result.artifactDir}`);
      console.log(`  压缩包：${result.zipPath}`);
      console.log(`  包名/版本：${result.name}@${result.version}`);
      console.log(`  engines.dsh：${result.manifest.engines.dsh}`);
      console.log(`  策略快照版本：${result.snapshotVersion}`);
      console.log(`  文件数：${result.files.length}（含 MANIFEST.json）`);
      console.log(`  MANIFEST sha256：${result.manifestSha256}`);
      console.log(`  ZIP sha256：${result.zipSha256}`);
    }
    return 0;
  } catch (error) {
    if (error instanceof BoundaryConfigError) {
      for (const issue of error.issues) {
        console.error(`  - [${issue.code}] ${issue.path}: ${issue.message}`);
      }
      return 1;
    }
    console.error(`bm build: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

export const buildCommand: CliCommand = {
  name: 'build',
  describe: '生成 DSH 插件压缩包（--target dsh）',
  run(argv: readonly string[]): Promise<number> {
    return runBuild(argv);
  },
};
