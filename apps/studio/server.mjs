#!/usr/bin/env node
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contentTypeFor, createStudioApi, staticFileFor } from './server/api.mjs';

function parseArgs(argv) {
  const args = { dev: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (arg === '--dev') {
      args.dev = true;
      continue;
    }
    if (arg === '--port' || arg === '--config' || arg === '--data-dir' || arg === '--artifacts') {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`选项 ${arg} 缺少值`);
      index += 1;
      if (arg === '--port') args.port = Number(value);
      if (arg === '--config') args.config = value;
      if (arg === '--data-dir') args.dataDir = value;
      if (arg === '--artifacts') args.artifacts = value;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      args.help = true;
      continue;
    }
    throw new Error(`未知参数：${arg}`);
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法: node server.mjs [--dev] [--port 4820] [--config <file>] [--data-dir <dir>] [--artifacts <dir>]

默认绑定 127.0.0.1。配置默认取当前目录 boundary.config.yaml；数据目录缺省取 BM_DATA_DIR 或平台标准目录。
先执行 monorepo 的 npm run build，再启动 Studio（开发模式用 Vite middleware，可直接改 UI）。`);
  process.exit(0);
}

const appDir = fileURLToPath(new URL('.', import.meta.url));
const distDir = join(appDir, 'dist');
const distIndex = join(distDir, 'index.html');
const useDev = args.dev || !existsSync(distIndex);
const configPath = resolve(
  args.config ?? process.env.BM_STUDIO_CONFIG ?? join(process.cwd(), 'boundary.config.yaml'),
);
const port =
  Number.isFinite(args.port) && args.port >= 0
    ? args.port
    : Number(process.env.BM_STUDIO_PORT ?? 4820);

const api = createStudioApi({
  configPath,
  ...(args.dataDir === undefined ? {} : { dataDir: args.dataDir }),
  ...(args.artifacts === undefined ? {} : { artifactsDir: args.artifacts }),
  log: (message) => console.error(`[studio] ${message}`),
});

const server = createServer();
let vite;

async function handleRequest(req, res) {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname.startsWith('/api/')) {
    const handled = await api.handle(req, res, url);
    if (!handled) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: { code: 'BM_NOT_FOUND', message: '未找到 API 路由' } }));
    }
    return;
  }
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

await new Promise((resolveListen, rejectListen) => {
  server.once('error', rejectListen);
  server.listen(port, '127.0.0.1', () => {
    server.off('error', rejectListen);
    resolveListen();
  });
});
const address = server.address();
const actualPort = typeof address === 'object' && address !== null ? address.port : port;
console.log(`Boundary Manager Studio 已启动：http://127.0.0.1:${actualPort}`);
console.log(`  模式：${useDev ? 'Vite dev（middleware）' : '静态产物（dist）'}`);
console.log(`  配置：${configPath}`);
console.log(`  数据目录：${api.dataDir}`);
console.log(`  产物目录：${api.artifactsDir}`);

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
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
process.once('SIGINT', () => {
  void shutdown().finally(() => process.exit(0));
});
process.once('SIGTERM', () => {
  void shutdown().finally(() => process.exit(0));
});
