#!/usr/bin/env node
/**
 * Boundary Manager 性能实测脚本（计划书 §12 口径）。
 *
 * 用法：
 *   node scripts/bench.mjs          人读输出
 *   node scripts/bench.mjs --json   JSON 输出（stdout 只有 JSON）
 *
 * 四项口径：
 *   1. 策略求值 p95 < 5ms：1000 条 guard 规则，经 compilePolicy / signSnapshot /
 *      createPolicyEvaluator 走真实策略内核（1000 次采样、200 次预热）。
 *   2. 端到端附加延迟 p95 < 15ms：ShieldRuntime.evaluateToolCall 真实
 *      normalizeDshTool + 策略求值 + HMAC 参数摘要 + 审计 sink 入队（内存队列），
 *      read 与 pwsh 各 500 次采样、各 100 次预热；不含网络/磁盘与 DSH 宿主开销。
 *   3. daemon 常驻内存 < 150MB：spawn packages/daemon/dist/bin.js（BM_DATA_DIR 指向
 *      .local/bench-data-<pid>），/v1/health 就绪后空闲 2.5s，用 PowerShell
 *      Get-Process 读取 WorkingSet64（并记录 PrivateMemorySize64 / PeakWorkingSet64）。
 *   4. daemon 启动 < 1.5s：spawn 时刻到首次 /v1/health 返回 200 的墙钟毫秒数，共跑 3 次。
 *
 * 脚本只读运行，只会在 .local/bench-data-<pid> 下创建临时数据目录，并在每次运行后删除；
 * 不会自动构建。构建产物缺失时退出并提示先执行 `npm run build`。
 *
 * 退出码：0 = 四项全部 PASS；1 = 至少一项 FAIL（指标已如实输出）；2 = 脚本运行出错。
 * 注意：沙箱内子进程不能使用管道 stdio（会 EPERM），所以子进程日志/进程信息都走临时文件。
 */
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const JSON_MODE = argv.includes('--json');
const HELP_MODE = argv.includes('--help') || argv.includes('-h');

const USAGE = `Boundary Manager 性能实测脚本（计划书 §12）

用法:
  node scripts/bench.mjs            人读输出
  node scripts/bench.mjs --json     JSON 输出（stdout 只有 JSON）
  node scripts/bench.mjs --help     显示本帮助

口径与阈值:
  1) 策略求值（1000 条规则）                p95 < 5ms
  2) 端到端附加延迟（read/pwsh，含审计入队） p95 < 15ms
  3) daemon 常驻内存（空闲 2.5s 后 WorkingSet64） < 150MB
  4) daemon 启动（spawn → 首次 /v1/health 200）   < 1.5s（3 次，按中位数判定）

退出码: 0 全部 PASS；1 存在 FAIL；2 脚本错误。
临时数据目录: .local/bench-data-<pid>（每次 daemon 运行后删除）。`;

const THRESHOLDS = Object.freeze({
  policyP95Ms: 5,
  e2eP95Ms: 15,
  daemonMemoryMB: 150,
  daemonStartupMs: 1500,
});
const POLICY_RULE_COUNT = 1000;
const POLICY_WARMUP = 200;
const POLICY_SAMPLES = 1000;
const E2E_WARMUP_PER_TOOL = 100;
const E2E_SAMPLES_PER_TOOL = 500;
const DAEMON_RUNS = 3;
const DAEMON_IDLE_MS = 2500;
const STARTUP_TIMEOUT_MS = 15000;
const BENCH_DEVICE_KEY = Buffer.from('bench-synthetic-device-key-2026', 'utf8');
const FIXED_NOW = new Date('2026-12-16T00:00:00.000Z');
const BENCH_TARGET_SEGMENT = 'D:/bench';
const BENCH_TARGET_PATH = 'D:/bench/project-999/file.txt';
const TARGET_RULE_ID = `bench-guard-${POLICY_RULE_COUNT - 1}`;

if (HELP_MODE) {
  console.log(USAGE);
  process.exit(0);
}

function log(...args) {
  if (!JSON_MODE) console.log(...args);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function round(value, digits) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function delay(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

function tailText(text, maxChars) {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `...${trimmed.slice(-maxChars)}`;
}

function quantile(sorted, probability) {
  if (sorted.length === 0) return Number.NaN;
  const rank = Math.ceil(probability * sorted.length) - 1;
  const index = Math.min(sorted.length - 1, Math.max(0, rank));
  return sorted[index];
}

function summarize(samplesMs) {
  const sorted = [...samplesMs].sort((left, right) => left - right);
  const n = sorted.length;
  const total = sorted.reduce((sum, value) => sum + value, 0);
  return {
    n,
    minMs: round(sorted[0], 4),
    meanMs: round(total / n, 4),
    p50Ms: round(quantile(sorted, 0.5), 4),
    p95Ms: round(quantile(sorted, 0.95), 4),
    p99Ms: round(quantile(sorted, 0.99), 4),
    maxMs: round(sorted[n - 1], 4),
  };
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
  }
  return sorted[middle] ?? Number.NaN;
}

function fmtMs(value, digits = 3) {
  return `${Number(value).toFixed(digits)} ms`;
}

function fmtMB(value, digits = 2) {
  return `${Number(value).toFixed(digits)} MB`;
}

// ---------------------------------------------------------------------------
// 构建产物检查与加载
// ---------------------------------------------------------------------------

const REQUIRED_ARTIFACTS = [
  { path: 'packages/policy/dist/index.js', label: 'policy' },
  { path: 'packages/guard/dist/index.js', label: 'guard' },
  { path: 'packages/adapters/dsh/dist/index.js', label: 'adapter-dsh' },
  { path: 'packages/daemon/dist/bin.js', label: 'daemon bin' },
];

const missingArtifacts = REQUIRED_ARTIFACTS.filter(
  (artifact) => !existsSync(join(repoRoot, artifact.path)),
);
if (missingArtifacts.length > 0) {
  console.error('错误：缺少构建产物，无法运行性能实测：');
  for (const artifact of missingArtifacts) {
    console.error(`  - ${artifact.path}（${artifact.label}）`);
  }
  console.error(
    '请先在仓库根目录执行 `npm run build` 生成 dist，然后重试：node scripts/bench.mjs（不要依赖全局 pnpm）。',
  );
  process.exit(2);
}

let policy;
let guard;
let dsh;
let basePolicyModules;
try {
  policy = await import(pathToFileURL(join(repoRoot, 'packages/policy/dist/index.js')).href);
  guard = await import(pathToFileURL(join(repoRoot, 'packages/guard/dist/index.js')).href);
  // 在加载 adapter-dsh 之前记下策略包默认注册表（guard/net/app），避免 dsh 运行时追加 secret 模块影响口径 1。
  basePolicyModules = [...policy.ruleModules];
  dsh = await import(pathToFileURL(join(repoRoot, 'packages/adapters/dsh/dist/index.js')).href);
} catch (error) {
  console.error('错误：构建产物不完整或无法加载。');
  console.error('请先在仓库根目录执行 `npm run build` 生成完整 dist 后重试。');
  console.error(`原因：${errorMessage(error)}`);
  process.exit(2);
}

// ---------------------------------------------------------------------------
// 环境信息
// ---------------------------------------------------------------------------

function environmentInfo() {
  const cpus = os.cpus();
  return {
    sampledAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    osType: os.type(),
    osRelease: os.release(),
    osVersion: os.version(),
    node: process.version,
    v8: process.versions.v8,
    cpu: cpus[0]?.model ?? 'unknown',
    cpuLogicalCores: cpus.length,
    totalMemoryMB: round(os.totalmem() / (1024 * 1024), 1),
  };
}

// ---------------------------------------------------------------------------
// 指标 1 / 2 的 1000 规则策略夹具
// ---------------------------------------------------------------------------

function buildPolicyFixture() {
  const rules = [];
  for (let index = 0; index < POLICY_RULE_COUNT; index += 1) {
    rules.push({
      id: `bench-guard-${index}`,
      path: `D:/bench/project-${index}`,
      // 目标命中最后一条规则；level=6（rwe）保证 read/write/exec 均放行，便于校验路径有效。
      level: index === POLICY_RULE_COUNT - 1 ? 6 : index % 7,
    });
  }
  const compiledGuard = guard.compileGuardPolicy(
    {
      defaults: { unmatched: 'allow', degradedMode: 'deny' },
      rules,
      execAllowlist: [],
    },
    { canonicalizePath: (value) => guard.normalizeGuardPath(value) },
  );
  const body = policy.compilePolicy({
    defaults: compiledGuard.defaults,
    rules: compiledGuard.rules,
  });
  if (body.rules.length !== POLICY_RULE_COUNT) {
    throw new Error(`策略夹具规则数异常：期望 ${POLICY_RULE_COUNT}，实际 ${body.rules.length}`);
  }
  const snapshot = policy.signSnapshot(body, BENCH_DEVICE_KEY, {
    version: 1,
    issuedAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2099-01-01T00:00:00.000Z',
  });
  return { body, snapshot };
}

// ---------------------------------------------------------------------------
// 指标 1：策略求值（1000 条 guard 规则）
// ---------------------------------------------------------------------------

function runPolicyBench(fixture) {
  const evaluator = policy.createPolicyEvaluator(fixture.snapshot, BENCH_DEVICE_KEY, {
    modules: basePolicyModules,
    now: FIXED_NOW.getTime(),
  });
  if (!evaluator.verified) {
    throw new Error(`策略快照验签失败：${evaluator.reason ?? 'unknown'}`);
  }
  const action = {
    kind: 'fs.read',
    targets: [{ type: 'path', value: BENCH_TARGET_PATH }],
    confidence: 'exact',
    raw: { tool: 'read', argsDigest: 'hmac-sha256:bench' },
    origin: { sessionId: 'bench-session', cwd: BENCH_TARGET_SEGMENT },
  };

  const smoke = evaluator.evaluate(action);
  if (smoke.decision.kind !== 'pass' || smoke.decision.ruleId !== TARGET_RULE_ID) {
    throw new Error(
      `策略求值夹具校验失败：期望 pass/${TARGET_RULE_ID}，实际 ${smoke.decision.kind}/${
        smoke.decision.ruleId ?? 'none'
      }`,
    );
  }
  for (let index = 0; index < POLICY_WARMUP; index += 1) {
    evaluator.evaluate(action);
  }

  const samples = [];
  let last;
  for (let index = 0; index < POLICY_SAMPLES; index += 1) {
    const startedAt = performance.now();
    last = evaluator.evaluate(action);
    samples.push(performance.now() - startedAt);
  }
  if (
    last === undefined ||
    last.decision.kind !== 'pass' ||
    last.decision.ruleId !== TARGET_RULE_ID
  ) {
    throw new Error('策略求值采样过程中判定结果异常（未命中目标规则或非 pass）');
  }

  const stats = summarize(samples);
  return {
    metric: 'policy.evaluate（1000 条 guard 规则，默认规则模块注册表）',
    ruleCount: fixture.body.rules.length,
    warmup: POLICY_WARMUP,
    samples: POLICY_SAMPLES,
    clock: 'performance.now()（调用方墙钟，包含 evaluate 内部耗时）',
    decision: { kind: last.decision.kind, ruleId: last.decision.ruleId ?? null },
    stats,
    thresholdMs: THRESHOLDS.policyP95Ms,
    pass: stats.p95Ms < THRESHOLDS.policyP95Ms,
  };
}

// ---------------------------------------------------------------------------
// 指标 2：ShieldRuntime 端到端附加延迟（单进程，含审计入队，不含网络/磁盘）
// ---------------------------------------------------------------------------

function runE2EBench(fixture) {
  const drafts = [];
  const sink = {
    enqueue(draft) {
      drafts.push(draft);
    },
  };
  const runtime = new dsh.ShieldRuntime({
    snapshot: fixture.snapshot,
    deviceKey: BENCH_DEVICE_KEY,
    audit: sink,
    now: () => FIXED_NOW,
  });
  runtime.setDegraded(false);
  if (!runtime.isVerified) {
    throw new Error(`ShieldRuntime 快照验签失败：${runtime.reason ?? 'unknown'}`);
  }

  // 生产路径的 resolvePath 会调用 canonicalizeGuardPath（含 realpath 磁盘探测）；
  // 为了符合「不含真实磁盘」口径，这里注入纯词法 normalizeGuardPath。
  const resolvePath = (value, base) =>
    guard.normalizeGuardPath(value, { base: base ?? BENCH_TARGET_SEGMENT });
  const context = {
    sessionId: 'bench-session',
    cwd: BENCH_TARGET_SEGMENT,
    resolvePath,
  };
  const readArgs = { file_path: BENCH_TARGET_PATH };
  const pwshArgs = {
    command: `Get-Content ${BENCH_TARGET_PATH}`,
    workdir: BENCH_TARGET_SEGMENT,
  };
  const callRead = () => runtime.evaluateToolCall('read', readArgs, context);
  const callPwsh = () => runtime.evaluateToolCall('pwsh', pwshArgs, context);

  const smokeRead = callRead();
  if (
    smokeRead.evaluation?.decision.kind !== 'pass' ||
    smokeRead.evaluation.decision.ruleId !== TARGET_RULE_ID
  ) {
    throw new Error(
      `read 夹具校验失败：期望 pass/${TARGET_RULE_ID}，实际 ${
        smokeRead.evaluation?.decision.kind ?? 'none'
      }/${smokeRead.evaluation?.decision.ruleId ?? 'none'}`,
    );
  }
  const smokePwsh = callPwsh();
  if (
    smokePwsh.actions.length !== 2 ||
    smokePwsh.decisions.length !== 2 ||
    smokePwsh.decisions.some((decision) => decision.decision.kind !== 'pass')
  ) {
    throw new Error(
      `pwsh 夹具校验失败：期望 2 个动作（fs.exec + fs.read）且全部 pass，实际 ${
        smokePwsh.actions.length
      } 个动作 / ${smokePwsh.decisions.map((item) => item.decision.kind).join(',')}`,
    );
  }

  drafts.length = 0;
  for (let index = 0; index < E2E_WARMUP_PER_TOOL; index += 1) {
    callRead();
    callPwsh();
  }
  drafts.length = 0;

  const readSamples = [];
  for (let index = 0; index < E2E_SAMPLES_PER_TOOL; index += 1) {
    const startedAt = performance.now();
    const result = callRead();
    const elapsed = performance.now() - startedAt;
    readSamples.push(elapsed);
    if (
      result.evaluation?.decision.kind !== 'pass' ||
      result.evaluation.decision.ruleId !== TARGET_RULE_ID
    ) {
      throw new Error('read 采样过程中判定结果异常');
    }
  }

  const pwshSamples = [];
  let pwshReadRuleHits = 0;
  for (let index = 0; index < E2E_SAMPLES_PER_TOOL; index += 1) {
    const startedAt = performance.now();
    const result = callPwsh();
    const elapsed = performance.now() - startedAt;
    pwshSamples.push(elapsed);
    if (
      result.actions.length !== 2 ||
      result.decisions.length !== 2 ||
      result.decisions.some((decision) => decision.decision.kind !== 'pass')
    ) {
      throw new Error('pwsh 采样过程中判定结果异常（期望 fs.exec + fs.read 均 pass）');
    }
    if (result.decisions.some((decision) => decision.decision.ruleId === TARGET_RULE_ID)) {
      pwshReadRuleHits += 1;
    }
  }

  const expectedEnqueues = E2E_SAMPLES_PER_TOOL * 1 + E2E_SAMPLES_PER_TOOL * 2;
  if (drafts.length !== expectedEnqueues) {
    throw new Error(
      `审计 sink 入队数量异常：期望 ${expectedEnqueues}（read 1 条/次、pwsh 2 条/次），实际 ${drafts.length}`,
    );
  }

  const read = summarize(readSamples);
  const pwsh = summarize(pwshSamples);
  const combined = summarize([...readSamples, ...pwshSamples]);
  const maxPerToolP95Ms = Math.max(read.p95Ms, pwsh.p95Ms);
  return {
    metric:
      'ShieldRuntime.evaluateToolCall（normalizeDshTool + 策略求值 + HMAC 参数摘要 + 内存审计 sink 入队）',
    ruleCount: fixture.body.rules.length,
    warmupPerTool: E2E_WARMUP_PER_TOOL,
    samplesPerTool: E2E_SAMPLES_PER_TOOL,
    auditSinkEnqueues: drafts.length,
    clock: 'performance.now()（单进程调用方墙钟）',
    read,
    pwsh,
    combined,
    pwshReadRuleHits,
    maxPerToolP95Ms,
    thresholdMs: THRESHOLDS.e2eP95Ms,
    pass: combined.p95Ms < THRESHOLDS.e2eP95Ms && maxPerToolP95Ms < THRESHOLDS.e2eP95Ms,
  };
}

// ---------------------------------------------------------------------------
// 指标 3 / 4：真实 bmd 子进程（内存 + 启动）
// ---------------------------------------------------------------------------

let activeDaemon;

function forceKillTree(child) {
  if (child === undefined || child.pid === undefined) return;
  if (process.platform === 'win32') {
    // stdio:'ignore' 避免沙箱禁止管道 stdio 的 EPERM。
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 10000,
    });
  } else {
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
}

function registerSignalCleanup() {
  const onSignal = (signal) => {
    if (activeDaemon !== undefined) {
      forceKillTree(activeDaemon.child);
      if (activeDaemon.dataDir !== undefined) {
        try {
          rmSync(activeDaemon.dataDir, {
            recursive: true,
            force: true,
            maxRetries: 5,
            retryDelay: 100,
          });
        } catch {
          // ignore
        }
      }
    }
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', () => onSignal('SIGINT'));
  process.once('SIGTERM', () => onSignal('SIGTERM'));
}

function waitForExit(child, timeoutMs) {
  if (child === undefined) return Promise.resolve(true);
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolveExit) => {
    let settled = false;
    const finish = (exited) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off('exit', onExit);
      resolveExit(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once('exit', onExit);
  });
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/**
 * 用 PowerShell 计算结果并写入临时文件再读取，避免使用 stdout 管道（沙箱下管道 stdio 会 EPERM）。
 */
function runPowerShellToJson(script, outPath, timeoutMs = 15000) {
  rmSync(outPath, { force: true });
  const command = `${script} | ConvertTo-Json -Compress -Depth 5 | Set-Content -LiteralPath ${psQuote(
    outPath,
  )} -Encoding ASCII`;
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', command],
    { stdio: 'ignore', windowsHide: true, timeout: timeoutMs },
  );
  if (result.error) {
    throw new Error(`无法启动 PowerShell：${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`PowerShell 退出码 ${result.status ?? 'null'}`);
  }
  if (!existsSync(outPath)) {
    throw new Error('PowerShell 未生成结果文件');
  }
  const text = readFileSync(outPath, 'utf8')
    .replace(/^\uFEFF/, '')
    .trim();
  if (text === '') throw new Error('PowerShell 返回了空结果');
  return JSON.parse(text);
}

function readProcessMemory(pid, outPath) {
  if (process.platform === 'win32') {
    const script = `$p = Get-Process -Id ${Number(pid)} -ErrorAction Stop; [pscustomobject]@{ workingSet64 = [int64]$p.WorkingSet64; privateMemorySize64 = [int64]$p.PrivateMemorySize64; peakWorkingSet64 = [int64]$p.PeakWorkingSet64 }`;
    const data = runPowerShellToJson(script, outPath);
    const workingSetBytes = Number(data.workingSet64);
    if (!Number.isFinite(workingSetBytes) || workingSetBytes <= 0) {
      throw new Error('PowerShell 返回的 WorkingSet64 非法');
    }
    return {
      workingSetBytes,
      privateMemoryBytes: Number.isFinite(Number(data.privateMemorySize64))
        ? Number(data.privateMemorySize64)
        : null,
      peakWorkingSetBytes: Number.isFinite(Number(data.peakWorkingSet64))
        ? Number(data.peakWorkingSet64)
        : null,
      source: 'PowerShell Get-Process WorkingSet64 / PrivateMemorySize64 / PeakWorkingSet64',
    };
  }
  // 非 Windows 兜底：ps rss（KB）。
  const fd = openSync(outPath, 'w');
  try {
    const result = spawnSync('ps', ['-o', 'rss=', '-p', String(pid)], {
      stdio: ['ignore', fd, fd],
      timeout: 10000,
    });
    if (result.error) throw new Error(`无法启动 ps：${result.error.message}`);
    if (result.status !== 0) throw new Error(`ps 退出码 ${result.status ?? 'null'}`);
  } finally {
    closeSync(fd);
  }
  const kb = Number(readFileSync(outPath, 'utf8').trim());
  if (!Number.isFinite(kb) || kb <= 0) throw new Error('ps 返回的 rss 非法');
  return {
    workingSetBytes: Math.round(kb * 1024),
    privateMemoryBytes: null,
    peakWorkingSetBytes: null,
    source: 'ps -o rss（KB → bytes）',
  };
}

function listChildProcesses(pid, outPath) {
  if (process.platform !== 'win32') return null;
  try {
    // 包一层对象，避免 PowerShell 管道把数组展开成多个 JSON 值。
    const script = `$children = @(try { Get-CimInstance Win32_Process -Filter "ParentProcessId = ${Number(
      pid,
    )}" -ErrorAction Stop | ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessId; name = [string]$_.Name } } } catch { @() }); [pscustomobject]@{ children = $children }`;
    const data = runPowerShellToJson(script, outPath, 10000);
    if (Array.isArray(data?.children)) return data.children;
    if (data?.children === null || data?.children === undefined) return [];
    return [data.children];
  } catch {
    return null;
  }
}

async function cleanupDaemon(child, dataDir) {
  let failure;
  try {
    if (
      child !== undefined &&
      child.pid !== undefined &&
      child.exitCode === null &&
      child.signalCode === null
    ) {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
          timeout: 10000,
        });
      } else {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
      let exited = await waitForExit(child, 5000);
      if (!exited && child.exitCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        exited = await waitForExit(child, 3000);
      }
      if (!exited) throw new Error(`等待 bmd（pid ${child.pid}）退出超时`);
    }
  } catch (error) {
    failure = `回收 bmd 失败：${errorMessage(error)}`;
  }
  try {
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
    if (existsSync(dataDir)) {
      await delay(300);
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
    }
    if (existsSync(dataDir)) throw new Error(`临时数据目录仍存在：${dataDir}`);
  } catch (error) {
    const message = `清理临时数据目录失败：${errorMessage(error)}`;
    failure = failure === undefined ? message : `${failure}；${message}`;
  }
  return { ok: failure === undefined, error: failure };
}

async function runDaemonOnce(runIndex) {
  const dataDir = join(repoRoot, '.local', `bench-data-${process.pid}`);
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  mkdirSync(dataDir, { recursive: true });
  const logPath = join(dataDir, '_bench-bmd.log');
  const memoryPath = join(dataDir, '_bench-memory.json');
  const childrenPath = join(dataDir, '_bench-children.json');
  let child;
  let openLogFd;
  let failure;
  let runData;
  let logText = '';

  try {
    const spawnAt = performance.now();
    openLogFd = openSync(logPath, 'a');
    child = spawn(process.execPath, [join(repoRoot, 'packages/daemon/dist/bin.js')], {
      cwd: repoRoot,
      env: { ...process.env, BM_DATA_DIR: dataDir },
      // 文件 fd 而不是管道：沙箱下子进程管道 stdio 会 EPERM。
      stdio: ['ignore', openLogFd, openLogFd],
      windowsHide: true,
    });
    closeSync(openLogFd);
    openLogFd = undefined;
    activeDaemon = { child, dataDir };
    if (child.pid === undefined) {
      throw new Error('无法启动 bmd 子进程（spawn 未返回 pid）');
    }

    let spawnError;
    let exited = false;
    let exitCode = null;
    let exitSignal = null;
    child.once('error', (error) => {
      spawnError = error;
    });
    child.once('exit', (code, signal) => {
      exited = true;
      exitCode = code;
      exitSignal = signal;
    });

    let runtimeInfo;
    let healthMs;
    let healthBody;
    while (healthMs === undefined) {
      if (spawnError !== undefined) {
        throw new Error(`启动 bmd 失败：${spawnError.message}`);
      }
      if (exited) {
        throw new Error(
          `bmd 在就绪前退出（code=${exitCode ?? 'null'}, signal=${exitSignal ?? 'null'}）`,
        );
      }
      if (performance.now() - spawnAt > STARTUP_TIMEOUT_MS) {
        throw new Error(`等待 bmd /v1/health 超时（${STARTUP_TIMEOUT_MS}ms）`);
      }
      try {
        if (runtimeInfo === undefined) {
          const runtimePath = join(dataDir, 'runtime.json');
          if (existsSync(runtimePath)) {
            const parsed = JSON.parse(readFileSync(runtimePath, 'utf8'));
            if (
              parsed !== null &&
              typeof parsed === 'object' &&
              typeof parsed.pid === 'number' &&
              typeof parsed.port === 'number' &&
              typeof parsed.token === 'string'
            ) {
              if (parsed.pid !== child.pid) {
                throw new Error(
                  `runtime.json 中的 pid=${parsed.pid} 与子进程 pid=${child.pid} 不一致`,
                );
              }
              runtimeInfo = parsed;
            }
          }
        }
        if (runtimeInfo !== undefined) {
          const response = await fetch(`http://127.0.0.1:${runtimeInfo.port}/v1/health`, {
            headers: { Authorization: `Bearer ${runtimeInfo.token}` },
            signal: AbortSignal.timeout(2000),
          });
          if (response.status === 200) {
            const body = await response.json();
            if (body !== null && typeof body === 'object' && body.ok === true) {
              healthMs = performance.now() - spawnAt;
              healthBody = body;
            }
          } else {
            await response.text().catch(() => '');
          }
        }
      } catch (error) {
        if (errorMessage(error).includes('runtime.json 中的 pid=')) throw error;
      }
      if (healthMs === undefined) await delay(5);
    }

    await delay(DAEMON_IDLE_MS);
    if (exited) {
      throw new Error(
        `bmd 在空闲等待期间退出（code=${exitCode ?? 'null'}, signal=${exitSignal ?? 'null'}）`,
      );
    }
    const memory = readProcessMemory(child.pid, memoryPath);
    const childProcesses = listChildProcesses(child.pid, childrenPath);
    runData = {
      run: runIndex + 1,
      pid: child.pid,
      port: runtimeInfo.port,
      startupMs: round(healthMs, 2),
      health: {
        ok: healthBody.ok === true,
        pid: typeof healthBody.pid === 'number' ? healthBody.pid : null,
      },
      memory: {
        workingSetBytes: memory.workingSetBytes,
        workingSetMB: round(memory.workingSetBytes / (1024 * 1024), 2),
        privateMemoryBytes: memory.privateMemoryBytes,
        privateMemoryMB:
          memory.privateMemoryBytes === null
            ? null
            : round(memory.privateMemoryBytes / (1024 * 1024), 2),
        peakWorkingSetBytes: memory.peakWorkingSetBytes,
        peakWorkingSetMB:
          memory.peakWorkingSetBytes === null
            ? null
            : round(memory.peakWorkingSetBytes / (1024 * 1024), 2),
        source: memory.source,
      },
      childProcesses,
    };
  } catch (error) {
    failure = error;
  }

  try {
    if (existsSync(logPath)) logText = readFileSync(logPath, 'utf8');
  } catch {
    // ignore
  }
  const cleanup = await cleanupDaemon(child, dataDir);
  activeDaemon = undefined;

  if (failure !== undefined) {
    const logTail = tailText(logText, 2000);
    const message =
      logTail === ''
        ? errorMessage(failure)
        : `${errorMessage(failure)}\n--- bmd 日志尾部 ---\n${logTail}`;
    if (!cleanup.ok) throw new Error(`${message}\n--- 清理 ---\n${cleanup.error}`);
    throw new Error(message);
  }
  if (!cleanup.ok) {
    throw new Error(`${cleanup.error}\n临时数据目录：${dataDir}`);
  }
  runData.dataDirRemoved = !existsSync(dataDir);
  runData.daemonLogTail = tailText(logText, 1200);
  return runData;
}

function summarizeDaemon(runs) {
  const startupRunsMs = runs.map((run) => run.startupMs);
  const startupMedianMs = round(median(startupRunsMs), 2);
  const startupMaxMs = round(Math.max(...startupRunsMs), 2);
  const startupSorted = [...startupRunsMs].sort((left, right) => left - right);
  const memoryRunsMB = runs.map((run) => run.memory.workingSetMB);
  const memoryMedianMB = round(median(memoryRunsMB), 2);
  const memoryMaxMB = round(Math.max(...memoryRunsMB), 2);
  const memoryMinMB = round(Math.min(...memoryRunsMB), 2);
  return {
    startup: {
      runsMs: startupRunsMs,
      sortedRunsMs: startupSorted,
      medianMs: startupMedianMs,
      minMs: startupSorted[0] ?? null,
      maxMs: startupMaxMs,
      allRunsUnderThreshold: startupRunsMs.every((value) => value < THRESHOLDS.daemonStartupMs),
      thresholdMs: THRESHOLDS.daemonStartupMs,
      pass: startupMedianMs < THRESHOLDS.daemonStartupMs,
      basis: '3 次冷启动（每次全新临时数据目录）取中位数判定；同时列出全部单次结果',
    },
    memory: {
      runsMB: memoryRunsMB,
      medianMB: memoryMedianMB,
      minMB: memoryMinMB,
      maxMB: memoryMaxMB,
      allRunsUnderThreshold: memoryRunsMB.every((value) => value < THRESHOLDS.daemonMemoryMB),
      thresholdMB: THRESHOLDS.daemonMemoryMB,
      pass: memoryMaxMB < THRESHOLDS.daemonMemoryMB,
      basis:
        '每次 /v1/health 就绪后空闲 2500ms，再读 PowerShell Get-Process WorkingSet64；以 3 次最大值判定',
    },
  };
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

function printHumanReport(result) {
  const env = result.environment;
  const { policy: policyResult, e2e, daemon } = result;
  log('=== Boundary Manager 性能实测（scripts/bench.mjs）===');
  log(`采样时间: ${env.sampledAt}`);
  log(
    `环境: ${env.osType} ${env.osVersion}（release ${env.osRelease}） | ${env.arch} | Node ${env.node} | ${env.cpu}（${env.cpuLogicalCores} 逻辑核）| 内存 ${env.totalMemoryMB} MB`,
  );
  log(
    `阈值: 策略求值 p95 < ${THRESHOLDS.policyP95Ms}ms；端到端附加 p95 < ${THRESHOLDS.e2eP95Ms}ms；daemon 常驻内存 < ${THRESHOLDS.daemonMemoryMB}MB；启动 < ${THRESHOLDS.daemonStartupMs}ms`,
  );
  log('');
  log(
    `[1/4] 策略求值（${policyResult.ruleCount} 条 guard 规则，n=${policyResult.samples}，预热 ${policyResult.warmup}）`,
  );
  log(
    `      p50=${fmtMs(policyResult.stats.p50Ms)}  p95=${fmtMs(policyResult.stats.p95Ms)}  p99=${fmtMs(
      policyResult.stats.p99Ms,
    )}  判定=${policyResult.decision.kind}/${policyResult.decision.ruleId}  → ${
      policyResult.pass ? 'PASS' : 'FAIL'
    }（< ${THRESHOLDS.policyP95Ms}ms）`,
  );
  log('');
  log(
    `[2/4] 端到端附加延迟 ShieldRuntime.evaluateToolCall（${e2e.ruleCount} 条规则，read/pwsh 各 n=${e2e.samplesPerTool}，预热各 ${e2e.warmupPerTool}，审计入队 ${e2e.auditSinkEnqueues} 条）`,
  );
  log(
    `      read: p50=${fmtMs(e2e.read.p50Ms)}  p95=${fmtMs(e2e.read.p95Ms)}  p99=${fmtMs(
      e2e.read.p99Ms,
    )}`,
  );
  log(
    `      pwsh: p50=${fmtMs(e2e.pwsh.p50Ms)}  p95=${fmtMs(e2e.pwsh.p95Ms)}  p99=${fmtMs(
      e2e.pwsh.p99Ms,
    )}`,
  );
  log(
    `      combined: p50=${fmtMs(e2e.combined.p50Ms)}  p95=${fmtMs(
      e2e.combined.p95Ms,
    )}  p99=${fmtMs(e2e.combined.p99Ms)}  → ${e2e.pass ? 'PASS' : 'FAIL'}（< ${THRESHOLDS.e2eP95Ms}ms）`,
  );
  log('');
  log(
    `[3/4] daemon 常驻内存（WorkingSet64，/v1/health 就绪后空闲 ${daemon.idleWaitMs}ms 读取，共 ${daemon.runs.length} 次）`,
  );
  log(
    `      每次: ${daemon.runs
      .map((run) => `run${run.run}=${fmtMB(run.memory.workingSetMB)}`)
      .join('  ')}`,
  );
  log(
    `      中位=${fmtMB(daemon.memory.medianMB)}  最大=${fmtMB(daemon.memory.maxMB)}  → ${
      daemon.memory.pass ? 'PASS' : 'FAIL'
    }（< ${THRESHOLDS.daemonMemoryMB}MB）`,
  );
  for (const run of daemon.runs) {
    if (run.memory.privateMemoryMB !== null || run.memory.peakWorkingSetMB !== null) {
      log(
        `      run${run.run} 参考: Private=${run.memory.privateMemoryMB ?? 'n/a'} MB  PeakWorkingSet=${
          run.memory.peakWorkingSetMB ?? 'n/a'
        } MB`,
      );
    }
    if (run.childProcesses !== null) {
      const names = run.childProcesses.map((item) => `${item.name ?? '?'}#${item.pid ?? '?'}`);
      log(
        `      run${run.run} 子进程: ${names.length === 0 ? '无' : names.join(', ')}（F-10 参考：app 后台采样会拉起 PowerShell 助手）`,
      );
    }
    if (run.daemonLogTail.includes('warn') || run.daemonLogTail.includes('error')) {
      const lines = run.daemonLogTail
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== '')
        .slice(-4);
      log(`      run${run.run} bmd 日志末尾: ${lines.join(' | ')}`);
    }
  }
  log('');
  log(
    `[4/4] daemon 冷启动（spawn → 首次 /v1/health 返回 200，含 Node 启动、SQLite 初始化、模块注册）`,
  );
  log(
    `      每次: ${daemon.startup.runsMs
      .map((value, index) => `run${index + 1}=${fmtMs(value, 2)}`)
      .join('  ')}`,
  );
  log(
    `      中位=${fmtMs(daemon.startup.medianMs, 2)}  最大=${fmtMs(
      daemon.startup.maxMs,
      2,
    )}  → ${daemon.startup.pass ? 'PASS' : 'FAIL'}（< ${THRESHOLDS.daemonStartupMs}ms，按中位数判定）`,
  );
  log('');
  log('汇总:');
  for (const row of result.summary) {
    log(`  [${row.pass ? 'PASS' : 'FAIL'}] ${row.label}：${row.measured}（阈值 ${row.threshold}）`);
  }
  log('');
  log(`总体判定: ${result.allPass ? '全部 PASS' : '存在 FAIL（见上，未修改阈值）'}`);
  log(`临时数据目录已清理: ${result.daemon.cleanup.removedAfterEachRun ? '是' : '否'}`);
}

async function main() {
  registerSignalCleanup();
  const environment = environmentInfo();
  log('Boundary Manager 性能实测开始（项目内临时目录 .local/bench-data-<pid>，结束后清理）...');
  log(`环境: Node ${environment.node} | ${environment.osVersion}`);

  const fixture = buildPolicyFixture();
  log('运行 [1/4] 策略求值基准...');
  const policyResult = runPolicyBench(fixture);
  log(
    `      策略求值 p95=${fmtMs(policyResult.stats.p95Ms)}（阈值 < ${THRESHOLDS.policyP95Ms}ms）→ ${
      policyResult.pass ? 'PASS' : 'FAIL'
    }`,
  );

  log('运行 [2/4] ShieldRuntime 端到端附加延迟基准...');
  const e2eResult = runE2EBench(fixture);
  log(
    `      端到端 p95=${fmtMs(e2eResult.combined.p95Ms)}（read ${fmtMs(
      e2eResult.read.p95Ms,
    )} / pwsh ${fmtMs(e2eResult.pwsh.p95Ms)}，阈值 < ${THRESHOLDS.e2eP95Ms}ms）→ ${
      e2eResult.pass ? 'PASS' : 'FAIL'
    }`,
  );

  const daemonRuns = [];
  for (let index = 0; index < DAEMON_RUNS; index += 1) {
    log(`运行 [3/4][4/4] 第 ${index + 1}/${DAEMON_RUNS} 次启动 bmd 并采样内存/启动...`);
    const run = await runDaemonOnce(index);
    daemonRuns.push(run);
    log(
      `      run${index + 1}: 启动=${fmtMs(run.startupMs, 2)}  WorkingSet64=${fmtMB(
        run.memory.workingSetMB,
      )}`,
    );
  }
  const daemonSummary = summarizeDaemon(daemonRuns);

  const summary = [
    {
      id: 'policy',
      label: '策略求值 p95（1000 规则）',
      threshold: '< 5 ms',
      measured: `p95=${fmtMs(policyResult.stats.p95Ms)}（p50=${fmtMs(
        policyResult.stats.p50Ms,
      )}，p99=${fmtMs(policyResult.stats.p99Ms)}，n=${policyResult.samples}）`,
      pass: policyResult.pass,
    },
    {
      id: 'e2e',
      label: '端到端附加延迟 p95（read/pwsh）',
      threshold: '< 15 ms',
      measured: `combined p95=${fmtMs(e2eResult.combined.p95Ms)}（read ${fmtMs(
        e2eResult.read.p95Ms,
      )} / pwsh ${fmtMs(e2eResult.pwsh.p95Ms)}，各 n=${e2eResult.samplesPerTool}）`,
      pass: e2eResult.pass,
    },
    {
      id: 'memory',
      label: 'daemon 常驻内存（WorkingSet64）',
      threshold: '< 150 MB',
      measured: `中位=${fmtMB(daemonSummary.memory.medianMB)}，最大=${fmtMB(
        daemonSummary.memory.maxMB,
      )}（3 次，空闲 ${DAEMON_IDLE_MS}ms 后）`,
      pass: daemonSummary.memory.pass,
    },
    {
      id: 'startup',
      label: 'daemon 冷启动（spawn → 首次 health 200）',
      threshold: '< 1500 ms',
      measured: `中位=${fmtMs(daemonSummary.startup.medianMs, 2)}，最大=${fmtMs(
        daemonSummary.startup.maxMs,
        2,
      )}（3 次）`,
      pass: daemonSummary.startup.pass,
    },
  ];

  const result = {
    tool: 'scripts/bench.mjs',
    generatedAt: new Date().toISOString(),
    environment,
    thresholds: THRESHOLDS,
    policy: policyResult,
    e2e: e2eResult,
    daemon: {
      runs: daemonRuns,
      idleWaitMs: DAEMON_IDLE_MS,
      cleanup: {
        dataDirTemplate: '.local/bench-data-<pid>',
        removedAfterEachRun: daemonRuns.every((run) => run.dataDirRemoved === true),
      },
      startup: daemonSummary.startup,
      memory: daemonSummary.memory,
    },
    summary,
    allPass:
      policyResult.pass &&
      e2eResult.pass &&
      daemonSummary.memory.pass &&
      daemonSummary.startup.pass,
  };

  if (JSON_MODE) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    printHumanReport(result);
  }
  process.exit(result.allPass ? 0 : 1);
}

main().catch((error) => {
  console.error(`错误：性能实测失败：${errorMessage(error)}`);
  if (activeDaemon !== undefined) {
    forceKillTree(activeDaemon.child);
    try {
      rmSync(activeDaemon.dataDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    } catch {
      // ignore
    }
    activeDaemon = undefined;
  }
  process.exit(2);
});
