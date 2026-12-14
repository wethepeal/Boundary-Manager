#!/usr/bin/env node
/**
 * Boundary Manager 本地开发启动器（M2.5 / AC-L）。
 *
 * 流程：检查 Node 版本 → 缺依赖时安装（优先仓库内本地 pnpm）→ 缺构建产物时构建（tsc -b + vite build）
 *      → 缺省使用仓库内隔离数据目录 .local/dev-data → 启动 bmd（已有则复用）→ 启动 Studio（随机端口 +
 *      一次性 token 入口，由 Studio 写入 <data-dir>/studio-runtime.json）→ 自动打开浏览器
 *      → Ctrl+C / 异常退出时回收本次启动的子进程。
 *
 * 设计约束（AC-L-6）：不硬编码功能清单；W3–W6 等功能经由 daemon modules 与 Studio features 既有扩展点生效。
 * 若某功能新增独立进程/端口，由该功能提出启动器变更需求，而不是让后续每条流都改本脚本。
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const USAGE = `用法: npm run dev -- [选项]
      start-bm.cmd [选项]

启动本地开发环境：检查 Node 版本 → 缺依赖就安装 → 缺构建产物就构建 → 使用隔离数据目录
拉起 bmd（已有则复用）与 Studio → 自动打开带一次性 token 的浏览器入口 → Ctrl+C 回收子进程。

选项:
  --port <n>        固定 Studio 端口（默认 0：由系统分配可用随机端口）
  --data-dir <dir>  隔离数据目录（默认仓库内 .local/dev-data）
  --config <file>   配置文件（默认 <data-dir>/boundary.config.yaml）
  --no-open         不自动打开浏览器
  --rebuild         强制重新构建（tsc -b + vite build apps/studio）
  --help, -h        显示此帮助`;

class LaunchError extends Error {}

class LaunchInterrupted extends Error {}

let state;
let shutdownRequested = false;
let signalCount = 0;
let resolveShutdown;
const shutdownPromise = new Promise((resolveSignal) => {
  resolveShutdown = resolveSignal;
});

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function delay(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

function parseArgs(argv) {
  const options = {
    port: undefined,
    dataDir: undefined,
    config: undefined,
    noOpen: false,
    rebuild: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index] ?? '';
    if (raw === '-h' || raw === '--help') {
      options.help = true;
      continue;
    }
    if (raw === '--no-open') {
      options.noOpen = true;
      continue;
    }
    if (raw === '--rebuild') {
      options.rebuild = true;
      continue;
    }
    if (!raw.startsWith('--')) throw new LaunchError(`未知参数：${raw}`);
    const equals = raw.indexOf('=');
    const name = equals === -1 ? raw.slice(2) : raw.slice(2, equals);
    const inline = equals === -1 ? undefined : raw.slice(equals + 1);
    const takeValue = () => {
      if (inline !== undefined) {
        if (inline === '') throw new LaunchError(`选项 --${name} 缺少值`);
        return inline;
      }
      const value = argv[index + 1];
      if (value === undefined) throw new LaunchError(`选项 --${name} 缺少值`);
      index += 1;
      return value;
    };
    if (name === 'port') {
      const text = takeValue().trim();
      const port = Number(text);
      if (text === '' || !Number.isInteger(port) || port < 0 || port > 65535) {
        throw new LaunchError(`--port 需要 0-65535 的整数（0 表示随机端口），收到：${text}`);
      }
      options.port = port;
      continue;
    }
    if (name === 'data-dir') {
      options.dataDir = takeValue();
      continue;
    }
    if (name === 'config') {
      options.config = takeValue();
      continue;
    }
    throw new LaunchError(`未知选项：--${name}`);
  }
  return options;
}

/** 读取根 package.json 的 engines.node（形如 ">=24"），缺省按 24。 */
function requiredNodeMajor() {
  try {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
    const spec = typeof pkg?.engines?.node === 'string' ? pkg.engines.node.trim() : '';
    const match = /^>=\s*(\d+)/.exec(spec);
    if (match !== null) return Number(match[1]);
  } catch {
    // ignore
  }
  return 24;
}

function assertNodeVersion() {
  const required = requiredNodeMajor();
  const current = process.versions.node;
  const major = Number(current.split('.')[0]);
  if (!Number.isFinite(major) || major < required) {
    throw new LaunchError(
      `Node 版本不满足要求：当前 v${current}，需要 >= ${required}（见根 package.json 的 engines.node）。请升级 Node 后重试。`,
    );
  }
}

function isProcessAlive(pid) {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function readJsonFile(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return undefined;
  }
}

function createState(options) {
  const dataDir =
    options.dataDir !== undefined
      ? resolve(process.cwd(), options.dataDir)
      : join(repoRoot, '.local', 'dev-data');
  const configPath =
    options.config !== undefined
      ? resolve(process.cwd(), options.config)
      : join(dataDir, 'boundary.config.yaml');
  return {
    dataDir,
    configPath,
    session: undefined,
    sessionRecord: undefined,
    studio: undefined,
    bmd: undefined,
    bmdReused: false,
    bmdInfo: undefined,
    studioInfo: undefined,
    activeCommand: undefined,
    cleaned: false,
  };
}

function acquireSession(target) {
  const sessionPath = join(target.dataDir, 'dev-session.json');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(sessionPath, 'wx');
      const record = {
        pid: process.pid,
        startedAt: new Date().toISOString(),
        dataDir: target.dataDir,
      };
      try {
        writeFileSync(fd, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
      } finally {
        closeSync(fd);
      }
      target.session = { path: sessionPath, record };
      target.sessionRecord = record;
      return;
    } catch (error) {
      if (error?.code !== 'EEXIST') {
        throw new LaunchError(`无法写入会话文件 ${sessionPath}：${errorMessage(error)}`);
      }
      const existing = readJsonFile(sessionPath);
      if (
        existing !== undefined &&
        typeof existing.pid === 'number' &&
        existing.pid !== process.pid &&
        isProcessAlive(existing.pid)
      ) {
        throw new LaunchError(
          `数据目录 ${target.dataDir} 已有开发会话在运行（pid ${existing.pid}）。请先在原窗口按 Ctrl+C 停止；或使用 --data-dir 指定其他目录。`,
        );
      }
      if (
        existing !== undefined &&
        typeof existing.studioPid === 'number' &&
        existing.studioPid !== existing.pid &&
        isProcessAlive(existing.studioPid)
      ) {
        throw new LaunchError(
          `数据目录 ${target.dataDir} 有上次异常退出遗留的 Studio 进程（pid ${existing.studioPid}）。请先结束该进程（Windows: taskkill /PID ${existing.studioPid} /F）后重试，或使用 --data-dir 指定其他目录。`,
        );
      }
      rmSync(sessionPath, { force: true });
    }
  }
  throw new LaunchError(`无法获取数据目录 ${target.dataDir} 的会话锁，请检查目录权限。`);
}

function updateSession(target, patch) {
  if (target.session === undefined) return;
  target.sessionRecord = { ...target.sessionRecord, ...patch };
  try {
    writeFileSync(
      target.session.path,
      `${JSON.stringify(target.sessionRecord, null, 2)}\n`,
      'utf8',
    );
  } catch {
    // 会话文件只用于提示与排查，写失败不阻塞启动。
  }
}

function releaseSession(target) {
  if (target.session === undefined) return;
  try {
    const current = readJsonFile(target.session.path);
    if (current !== undefined && current.pid !== process.pid) return;
    rmSync(target.session.path, { force: true });
  } catch {
    // ignore
  }
  target.session = undefined;
}

function dependenciesReady() {
  return (
    existsSync(join(repoRoot, 'node_modules')) &&
    existsSync(join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc')) &&
    existsSync(join(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js'))
  );
}

function artifactsReady() {
  return [
    join(repoRoot, 'packages', 'core', 'dist', 'index.js'),
    join(repoRoot, 'packages', 'daemon', 'dist', 'bin.js'),
    join(repoRoot, 'apps', 'cli', 'dist', 'index.js'),
    join(repoRoot, 'apps', 'studio', 'dist', 'index.html'),
  ].every((file) => existsSync(file));
}

function runCommand(target, command, args, options = {}) {
  return new Promise((resolveExit, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? repoRoot,
      env: options.env ?? process.env,
      stdio: 'inherit',
      shell: options.shell === true,
      windowsHide: true,
    });
    target.activeCommand = child;
    child.once('error', (error) => {
      if (target.activeCommand === child) target.activeCommand = undefined;
      reject(new LaunchError(`无法运行 ${command}：${errorMessage(error)}`));
    });
    child.once('exit', (code, signal) => {
      if (target.activeCommand === child) target.activeCommand = undefined;
      resolveExit(code ?? (signal === null ? 0 : 1));
    });
  });
}

async function installDependencies(target) {
  console.log('[dev] 未检测到完整依赖（node_modules），正在安装…');
  const localPnpm = join(repoRoot, '.local', 'pnpm', 'package', 'bin', 'pnpm.cjs');
  let command;
  let args;
  let useShell = false;
  if (existsSync(localPnpm)) {
    command = process.execPath;
    args = [localPnpm, 'install'];
    console.log(`[dev] 使用仓库内本地 pnpm：${localPnpm}`);
  } else {
    const probe = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', ['pnpm'], {
      stdio: 'ignore',
    });
    if (probe.error !== undefined || probe.status !== 0) {
      throw new LaunchError(
        '缺少依赖（node_modules）且未找到 pnpm。请安装 pnpm（例如 npm install -g pnpm@10.34.10），或按 AGENTS.md 把本地 pnpm 放到 .local/pnpm/package 后重试。',
      );
    }
    command = 'pnpm';
    args = ['install'];
    useShell = process.platform === 'win32';
    console.log('[dev] 使用全局 pnpm 安装依赖…');
  }
  const code = await runCommand(target, command, args, { cwd: repoRoot, shell: useShell });
  if (shutdownRequested) return;
  if (code !== 0) {
    throw new LaunchError(`依赖安装失败（退出码 ${code}）。请检查网络/镜像源后重试。`);
  }
}

async function buildArtifacts(target, reason) {
  console.log(`[dev] ${reason}，正在构建（tsc -b + vite build apps/studio）…`);
  const tsc = join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');
  const vite = join(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!existsSync(tsc) || !existsSync(vite)) {
    throw new LaunchError('缺少 typescript 或 vite，无法构建；请先安装依赖。');
  }
  const tscCode = await runCommand(target, process.execPath, [tsc, '-b'], { cwd: repoRoot });
  if (shutdownRequested) return;
  if (tscCode !== 0) {
    throw new LaunchError(
      `TypeScript 构建失败（tsc -b 退出码 ${tscCode}）。未启动任何服务；请修复上方编译错误后重试。`,
    );
  }
  const viteCode = await runCommand(target, process.execPath, [vite, 'build', 'apps/studio'], {
    cwd: repoRoot,
  });
  if (shutdownRequested) return;
  if (viteCode !== 0) {
    throw new LaunchError(
      `Studio 构建失败（vite build 退出码 ${viteCode}）。未启动任何服务；请修复上方构建错误后重试。`,
    );
  }
}

function assertPortAvailable(port) {
  return new Promise((resolvePort, reject) => {
    const tester = createServer();
    tester.once('error', (error) => {
      const code = error?.code;
      if (code === 'EADDRINUSE') {
        reject(
          new LaunchError(
            `端口 ${port} 已被占用。请换一个端口（--port <n>），或不传 --port 让 Studio 自动选择空闲端口。`,
          ),
        );
      } else if (code === 'EACCES') {
        reject(
          new LaunchError(
            `端口 ${port} 不可用（可能被系统保留）。请换一个端口，或不传 --port 让 Studio 自动选择空闲端口。`,
          ),
        );
      } else {
        reject(new LaunchError(`端口 ${port} 不可用：${errorMessage(error)}`));
      }
    });
    tester.listen(port, '127.0.0.1', () => {
      tester.close(() => resolvePort());
    });
  });
}

function readRuntimeInfo(dataDir) {
  const info = readJsonFile(join(dataDir, 'runtime.json'));
  if (
    info === undefined ||
    typeof info.pid !== 'number' ||
    typeof info.port !== 'number' ||
    typeof info.token !== 'string'
  ) {
    return undefined;
  }
  return info;
}

async function probeDaemon(dataDir) {
  const runtime = readRuntimeInfo(dataDir);
  if (runtime === undefined) return { running: false };
  try {
    const response = await fetch(`http://127.0.0.1:${runtime.port}/v1/health`, {
      headers: { Authorization: `Bearer ${runtime.token}` },
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return { running: false };
    const body = await response.json().catch(() => undefined);
    return {
      running: true,
      pid: typeof body?.pid === 'number' ? body.pid : runtime.pid,
      baseUrl: `http://127.0.0.1:${runtime.port}`,
    };
  } catch {
    return { running: false };
  }
}

async function ensureDaemon(target) {
  const existing = await probeDaemon(target.dataDir);
  if (existing.running) {
    console.log(
      `[dev] 检测到运行中的 bmd（pid ${existing.pid}，${existing.baseUrl}），复用已有实例。`,
    );
    target.bmdReused = true;
    target.bmdInfo = { pid: existing.pid, baseUrl: existing.baseUrl };
    return;
  }
  const entry = join(repoRoot, 'packages', 'daemon', 'dist', 'bin.js');
  if (!existsSync(entry)) throw new LaunchError(`未找到 bmd 入口：${entry}`);
  console.log(`[dev] 启动 bmd（数据目录 ${target.dataDir}）…`);
  const child = spawn(process.execPath, [entry], {
    cwd: repoRoot,
    env: { ...process.env, BM_DATA_DIR: target.dataDir },
    stdio: 'inherit',
    windowsHide: true,
  });
  target.bmd = child;
  let exited;
  let spawnError;
  child.once('exit', (code, signal) => {
    exited = { code, signal };
  });
  child.once('error', (error) => {
    spawnError = error;
  });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (shutdownRequested) throw new LaunchInterrupted();
    if (spawnError !== undefined) {
      target.bmd = undefined;
      throw new LaunchError(`无法启动 bmd：${errorMessage(spawnError)}`);
    }
    if (exited !== undefined || child.exitCode !== null) {
      const probe = await probeDaemon(target.dataDir);
      if (probe.running) {
        console.log(`[dev] bmd 已由其他实例提供（pid ${probe.pid}），复用。`);
        target.bmd = undefined;
        target.bmdReused = true;
        target.bmdInfo = { pid: probe.pid, baseUrl: probe.baseUrl };
        return;
      }
      target.bmd = undefined;
      const detail = exited !== undefined ? describeExit(exited.code, exited.signal) : '未知退出';
      throw new LaunchError(
        `bmd 启动失败（${detail}）。请查看上方 bmd 输出；数据目录：${target.dataDir}`,
      );
    }
    const runtime = readRuntimeInfo(target.dataDir);
    if (runtime !== undefined && runtime.pid === child.pid) {
      const probe = await probeDaemon(target.dataDir);
      if (probe.running && probe.pid === child.pid) {
        target.bmdInfo = { pid: child.pid, baseUrl: probe.baseUrl };
        console.log(`[dev] bmd 已就绪：${probe.baseUrl}（pid ${child.pid}）`);
        return;
      }
    }
    await delay(150);
  }
  throw new LaunchError(`等待 bmd 就绪超时（20 秒，数据目录 ${target.dataDir}）。请查看上方输出。`);
}

async function ensureStudio(target, options) {
  const entry = join(repoRoot, 'apps', 'studio', 'server.mjs');
  if (!existsSync(entry)) throw new LaunchError(`未找到 Studio 入口：${entry}`);
  const args = [
    entry,
    '--data-dir',
    target.dataDir,
    '--config',
    target.configPath,
    '--port',
    String(options.port ?? 0),
  ];
  console.log('[dev] 启动 Studio…');
  const child = spawn(process.execPath, args, {
    cwd: repoRoot,
    env: { ...process.env, BM_DATA_DIR: target.dataDir },
    stdio: 'inherit',
    windowsHide: true,
  });
  target.studio = child;
  updateSession(target, { studioPid: child.pid ?? null });
  const readyPath = join(target.dataDir, 'studio-runtime.json');
  let exited;
  let spawnError;
  child.once('exit', (code, signal) => {
    exited = { code, signal };
  });
  child.once('error', (error) => {
    spawnError = error;
  });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (shutdownRequested) throw new LaunchInterrupted();
    if (spawnError !== undefined) {
      target.studio = undefined;
      throw new LaunchError(`无法启动 Studio：${errorMessage(spawnError)}`);
    }
    if (exited !== undefined || child.exitCode !== null) {
      target.studio = undefined;
      const detail = exited !== undefined ? describeExit(exited.code, exited.signal) : '未知退出';
      throw new LaunchError(`Studio 启动失败（${detail}）。请查看上方 Studio 输出。`);
    }
    const info = readJsonFile(readyPath);
    if (
      info !== undefined &&
      info.pid === child.pid &&
      typeof info.url === 'string' &&
      typeof info.entryUrl === 'string' &&
      typeof info.port === 'number'
    ) {
      target.studioInfo = info;
      console.log(`[dev] Studio 已就绪：${info.url}（pid ${child.pid}）`);
      return;
    }
    await delay(120);
  }
  throw new LaunchError('等待 Studio 就绪超时（30 秒）。请查看上方 Studio 输出。');
}

function printSummary(target, options) {
  console.log('');
  console.log('Boundary Manager 开发环境已启动');
  console.log(`  Studio 地址： ${target.studioInfo.url}`);
  console.log(`  一次性入口： ${target.studioInfo.entryUrl}`);
  console.log(
    `  Studio 模式： ${target.studioInfo.mode === 'dev' ? 'Vite dev（middleware）' : '静态产物（dist）'}`,
  );
  console.log(`  数据目录：   ${target.dataDir}`);
  console.log(`  配置文件：   ${target.configPath}`);
  console.log(
    `  产物目录：   ${target.studioInfo.artifactsDir ?? join(target.dataDir, 'studio', 'artifacts')}`,
  );
  if (target.bmdReused) {
    console.log(
      `  bmd：       复用已有实例（pid ${target.bmdInfo.pid}，${target.bmdInfo.baseUrl}；退出时不会停止它）`,
    );
  } else {
    console.log(
      `  bmd：       已启动（pid ${target.bmdInfo.pid}，${target.bmdInfo.baseUrl}；退出时随本启动器回收）`,
    );
  }
  console.log(
    '  停止方式：   在此窗口按 Ctrl+C（会回收本次启动的 Studio 与 bmd；复用的 bmd 不会停止）',
  );
  console.log(
    '  提示：       一次性入口 token 只能使用一次，打开后换成 HttpOnly 会话 cookie；需重开请重启本启动器。',
  );
  if (options.noOpen) {
    console.log('  浏览器：     未自动打开（--no-open）；请手动复制上面的「一次性入口」地址打开。');
  }
  console.log('');
}

function openBrowser(url) {
  let command;
  let args;
  if (process.platform === 'win32') {
    command = 'cmd.exe';
    args = ['/c', 'start', '', url];
  } else if (process.platform === 'darwin') {
    command = 'open';
    args = [url];
  } else {
    command = 'xdg-open';
    args = [url];
  }
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.once('error', () => {
      console.warn('[dev] 无法自动打开浏览器，请手动打开上面的「一次性入口」地址。');
    });
    child.unref();
    return true;
  } catch {
    console.warn('[dev] 无法自动打开浏览器，请手动打开上面的「一次性入口」地址。');
    return false;
  }
}

function describeExit(code, signal) {
  if (signal !== null && signal !== undefined) return `信号 ${signal}`;
  return `退出码 ${code ?? '未知'}`;
}

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolveExit) => {
    let timer;
    const onExit = () => {
      clearTimeout(timer);
      resolveExit(true);
    };
    child.once('exit', onExit);
    timer = setTimeout(() => {
      child.off('exit', onExit);
      resolveExit(false);
    }, timeoutMs);
  });
}

async function stopChild(child, graceMs) {
  if (child === undefined || child === null) return;
  if (graceMs > 0 && (await waitForExit(child, graceMs))) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill();
  } catch {
    // ignore
  }
  if (await waitForExit(child, 3000)) return;
  try {
    child.kill('SIGKILL');
  } catch {
    // ignore
  }
  await waitForExit(child, 1000);
}

function removeOwnedRuntime(filePath, pid) {
  if (isProcessAlive(pid)) return;
  const info = readJsonFile(filePath);
  if (info !== undefined && info.pid === pid) {
    try {
      rmSync(filePath, { force: true });
    } catch {
      // ignore
    }
  }
}

async function cleanup(target) {
  if (target === undefined || target === null || target.cleaned) return;
  target.cleaned = true;
  const graceMs = shutdownRequested ? 400 : 0;
  if (target.studio !== undefined) {
    const studio = target.studio;
    await stopChild(studio, graceMs);
    removeOwnedRuntime(join(target.dataDir, 'studio-runtime.json'), studio.pid);
    target.studio = undefined;
  }
  if (target.bmd !== undefined) {
    const bmd = target.bmd;
    await stopChild(bmd, graceMs);
    removeOwnedRuntime(join(target.dataDir, 'runtime.json'), bmd.pid);
    target.bmd = undefined;
  }
  releaseSession(target);
}

async function waitForShutdown(target) {
  const unexpected = new Promise((resolveUnexpected) => {
    const watch = (child, source) => {
      if (child === undefined) return;
      child.once('exit', (code, signal) => {
        if (shutdownRequested) return;
        resolveUnexpected({ kind: 'unexpected', source, code, signal });
      });
    };
    watch(target.studio, 'Studio');
    watch(target.bmd, 'bmd');
  });
  const signaled = shutdownPromise.then(() => ({ kind: 'signal' }));
  return await Promise.race([signaled, unexpected]);
}

function forceKillChildren() {
  if (state === undefined) return;
  for (const child of [state.studio, state.bmd, state.activeCommand]) {
    if (child !== undefined && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }
}

function requestShutdown() {
  signalCount += 1;
  if (signalCount >= 2) {
    forceKillChildren();
    process.exit(130);
  }
  shutdownRequested = true;
  const active = state?.activeCommand;
  if (active !== undefined && active.exitCode === null && active.signalCode === null) {
    try {
      active.kill();
    } catch {
      // ignore
    }
  }
  resolveShutdown?.();
}

process.on('SIGINT', requestShutdown);
process.on('SIGTERM', requestShutdown);
process.on('SIGHUP', requestShutdown);
if (process.platform === 'win32') process.on('SIGBREAK', requestShutdown);

process.on('exit', () => {
  if (state === undefined) return;
  for (const child of [state.studio, state.bmd, state.activeCommand]) {
    if (child !== undefined && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill();
      } catch {
        // ignore
      }
    }
  }
  releaseSession(state);
});

async function prepare(target, options) {
  try {
    mkdirSync(target.dataDir, { recursive: true, mode: 0o700 });
  } catch (error) {
    throw new LaunchError(`无法创建数据目录 ${target.dataDir}：${errorMessage(error)}`);
  }
  acquireSession(target);
  if (options.port !== undefined && options.port !== 0) {
    await assertPortAvailable(options.port);
  }
  if (shutdownRequested) throw new LaunchInterrupted();
  if (!dependenciesReady()) {
    await installDependencies(target);
    if (shutdownRequested) throw new LaunchInterrupted();
    if (!dependenciesReady()) {
      throw new LaunchError('依赖安装完成后仍缺少 typescript / vite，请检查 pnpm install 输出。');
    }
  }
  if (options.rebuild || !artifactsReady()) {
    await buildArtifacts(
      target,
      options.rebuild ? '已指定 --rebuild' : '检测到构建产物缺失或不完整',
    );
    if (shutdownRequested) throw new LaunchInterrupted();
    if (!artifactsReady()) {
      throw new LaunchError(
        '构建完成后仍缺少构建产物（packages/*/dist 或 apps/studio/dist），请检查构建输出。',
      );
    }
  }
  if (shutdownRequested) throw new LaunchInterrupted();
  await ensureDaemon(target);
  updateSession(target, {
    bmdPid: target.bmd !== undefined ? target.bmd.pid : (target.bmdInfo?.pid ?? null),
    bmdReused: target.bmdReused,
  });
  if (shutdownRequested) throw new LaunchInterrupted();
  await ensureStudio(target, options);
  updateSession(target, {
    studioPid: target.studio !== undefined ? target.studio.pid : null,
    studioPort: target.studioInfo?.port ?? null,
  });
}

async function main() {
  assertNodeVersion();
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  state = createState(options);
  try {
    await prepare(state, options);
    if (shutdownRequested) return 0;
    printSummary(state, options);
    if (!options.noOpen) {
      const opened = openBrowser(state.studioInfo.entryUrl);
      if (opened) console.log('  浏览器：     已请求系统默认浏览器打开「一次性入口」地址。');
    }
    const outcome = await waitForShutdown(state);
    if (outcome.kind === 'unexpected') {
      if (outcome.code === 0 && (outcome.signal === null || outcome.signal === undefined)) {
        console.log(`[dev] ${outcome.source} 已正常退出（退出码 0），正在停止本次会话…`);
        return 0;
      }
      console.error(
        `[dev] ${outcome.source} 意外退出（${describeExit(outcome.code, outcome.signal)}）。正在回收本次启动的进程…`,
      );
      return 1;
    }
    return 0;
  } finally {
    await cleanup(state);
  }
}

let exitCode = 0;
try {
  exitCode = await main();
} catch (error) {
  if (error instanceof LaunchInterrupted || shutdownRequested) {
    exitCode = 0;
  } else if (error instanceof LaunchError) {
    console.error(`[dev] 启动失败：${error.message}`);
    exitCode = 1;
  } else {
    console.error(
      `[dev] 启动失败：${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    );
    exitCode = 1;
  }
}
process.exitCode = exitCode;
