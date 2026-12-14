#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  contentTypeFor,
  createStudioApi,
  createStudioAuth,
  createStudioRequestHandler,
  staticFileFor,
} from './server/api.mjs';

const HELP = `用法: node server.mjs [--dev] [--port <n>] [--config <file>] [--data-dir <dir>] [--artifacts <dir>]

默认绑定 127.0.0.1。端口缺省为系统分配的随机端口（--port 0 同样表示随机）。
启动时打印带一次性 token 的入口地址；入口换取 HttpOnly + SameSite=Strict 的签名 cookie。
只接受 127.0.0.1 / localhost 的 Host，并校验 Origin；未认证的 /api/* 返回 401。
配置默认取当前目录 boundary.config.yaml；数据目录缺省取 BM_DATA_DIR 或平台标准目录。
先执行 monorepo 的 npm run build 与 npm run build:studio（或直接 npm run dev 自动完成）。
--dev 使用 Vite middleware（可直接改 UI，无需先构建 Studio 静态产物）。`;

function parsePort(value, label) {
  const text = String(value ?? '').trim();
  if (text === '') throw new Error(`${label} 缺少值`);
  const port = Number(text);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`${label} 必须是 0-65535 的整数（0 表示随机端口），收到：${text}`);
  }
  return port;
}

function parseArgs(argv) {
  const args = { dev: false, port: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index] ?? '';
    if (raw === '-h') {
      args.help = true;
      continue;
    }
    if (!raw.startsWith('--')) throw new Error(`未知参数：${raw}`);
    const equals = raw.indexOf('=');
    const name = equals === -1 ? raw.slice(2) : raw.slice(2, equals);
    const inline = equals === -1 ? undefined : raw.slice(equals + 1);
    if (name === 'dev' || name === 'help') {
      if (inline !== undefined) throw new Error(`选项 --${name} 不接受值`);
      if (name === 'dev') args.dev = true;
      else args.help = true;
      continue;
    }
    if (name === 'port' || name === 'config' || name === 'data-dir' || name === 'artifacts') {
      let value = inline;
      if (value === undefined) {
        value = argv[index + 1];
        if (value === undefined) throw new Error(`选项 --${name} 缺少值`);
        index += 1;
      }
      if (name === 'port') args.port = parsePort(value, '--port');
      if (name === 'config') args.config = value;
      if (name === 'data-dir') args.dataDir = value;
      if (name === 'artifacts') args.artifacts = value;
      continue;
    }
    throw new Error(`未知参数：${raw}`);
  }
  return args;
}

let args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(`Studio 启动失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
if (args.help) {
  console.log(HELP);
  process.exit(0);
}

let port = 0;
try {
  if (args.port !== undefined) {
    port = args.port;
  } else if (
    typeof process.env.BM_STUDIO_PORT === 'string' &&
    process.env.BM_STUDIO_PORT.trim() !== ''
  ) {
    port = parsePort(process.env.BM_STUDIO_PORT, 'BM_STUDIO_PORT');
  }
} catch (error) {
  console.error(`Studio 启动失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const appDir = fileURLToPath(new URL('.', import.meta.url));
const distDir = join(appDir, 'dist');
const distIndex = join(distDir, 'index.html');
const useDev = args.dev || !existsSync(distIndex);
const configPath = resolve(
  args.config ?? process.env.BM_STUDIO_CONFIG ?? join(process.cwd(), 'boundary.config.yaml'),
);

const auth = createStudioAuth();
const api = createStudioApi({
  configPath,
  ...(args.dataDir === undefined ? {} : { dataDir: args.dataDir }),
  ...(args.artifacts === undefined ? {} : { artifactsDir: args.artifacts }),
  log: (message) => console.error(`[studio] ${message}`),
});

const server = createServer();
let vite;

async function serveApp(req, res, url) {
  if (useDev) {
    await new Promise((resolveMiddleware, rejectMiddleware) => {
      vite.middlewares(req, res, (error) => {
        if (error !== undefined && error !== null) rejectMiddleware(error);
        else resolveMiddleware();
      });
    });
    if (!res.writableEnded) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    }
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end();
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }
  const filePath = staticFileFor(distDir, pathname);
  if (filePath === undefined || !existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const body = readFileSync(filePath);
  res.writeHead(200, {
    'Content-Type': contentTypeFor(filePath),
    'Content-Length': body.length,
    'Cache-Control': filePath.endsWith('index.html') ? 'no-cache' : 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
  });
  if (req.method === 'HEAD') res.end();
  else res.end(body);
}

const handleRequest = createStudioRequestHandler({ api, auth, serveApp });
server.on('request', (req, res) => {
  void handleRequest(req, res).catch((error) => {
    console.error(
      `[studio] request failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    );
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    res.end('Internal error');
  });
});

if (useDev) {
  // Vite HMR 的 WebSocket 升级也走同一套 Host/Origin/cookie 校验。
  server.on('upgrade', (req, socket) => {
    if (!auth.canUpgrade(req)) socket.destroy();
  });
  const { createServer: createViteServer } = await import('vite');
  vite = await createViteServer({
    root: appDir,
    appType: 'spa',
    server: {
      middlewareMode: true,
      hmr: { server },
    },
  });
}

try {
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  const code = error?.code;
  const portLabel = port === 0 ? '随机端口' : `端口 ${port}`;
  if (code === 'EADDRINUSE') {
    console.error(
      `Studio 启动失败：${portLabel} 已被占用。请换一个端口（--port <n>），或不传 --port 使用随机端口。`,
    );
  } else if (code === 'EACCES') {
    console.error(
      `Studio 启动失败：${portLabel} 不可用（${message}）；请换一个端口，或不传 --port 使用随机端口。`,
    );
  } else {
    console.error(`Studio 启动失败：无法监听 127.0.0.1：${port}：${message}`);
  }
  try {
    await vite?.close();
  } catch {
    // ignore
  }
  process.exit(1);
}

const address = server.address();
const actualPort = typeof address === 'object' && address !== null ? address.port : port;
const baseUrl = `http://127.0.0.1:${actualPort}`;
const entryUrl = auth.entryUrl(actualPort);
const startedAt = new Date().toISOString();
const runtimePath = join(api.dataDir, 'studio-runtime.json');

function writeStudioRuntime() {
  mkdirSync(api.dataDir, { recursive: true, mode: 0o700 });
  const info = {
    pid: process.pid,
    port: actualPort,
    url: baseUrl,
    entryUrl,
    mode: useDev ? 'dev' : 'static',
    startedAt,
    configPath,
    dataDir: api.dataDir,
    artifactsDir: api.artifactsDir,
  };
  const temp = `${runtimePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(temp, `${JSON.stringify(info, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(temp, 0o600);
  } catch {
    // ignore
  }
  renameSync(temp, runtimePath);
  try {
    chmodSync(runtimePath, 0o600);
  } catch {
    // ignore
  }
}

function removeStudioRuntime() {
  try {
    const info = JSON.parse(readFileSync(runtimePath, 'utf8'));
    if (info?.pid === process.pid) rmSync(runtimePath, { force: true });
  } catch {
    // ignore
  }
}

try {
  writeStudioRuntime();
} catch (error) {
  console.error(
    `Studio 启动失败：无法写入运行时信息 ${runtimePath}：${error instanceof Error ? error.message : String(error)}`,
  );
  removeStudioRuntime();
  try {
    await vite?.close();
  } catch {
    // ignore
  }
  await new Promise((resolveClose) => server.close(() => resolveClose()));
  process.exit(1);
}

console.log(`Boundary Manager Studio 已启动：${baseUrl}`);
console.log(`  模式：${useDev ? 'Vite dev（middleware）' : '静态产物（dist）'}`);
console.log(`  一次性入口（仅可使用一次）：${entryUrl}`);
console.log(`  配置：${configPath}`);
console.log(`  数据目录：${api.dataDir}`);
console.log(`  产物目录：${api.artifactsDir}`);
console.log('  请用浏览器打开上面的「一次性入口」地址；按 Ctrl+C 停止。');

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  removeStudioRuntime();
  try {
    await vite?.close();
  } catch {
    // ignore
  }
  await new Promise((resolveClose) => {
    server.close(() => resolveClose());
    server.closeAllConnections?.();
  });
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  process.once(signal, () => {
    void shutdown().finally(() => process.exit(0));
  });
}
process.on('exit', () => {
  removeStudioRuntime();
});
