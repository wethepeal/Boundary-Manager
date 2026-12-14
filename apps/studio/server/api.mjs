import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { arch, homedir, release } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import {
  BoundaryConfigError,
  DSH_ADAPTER_VERSION,
  DshAdapter,
  compileBoundaryPolicy,
  createDefaultBoundaryConfig,
  createDshInstallPlan,
  generateDshArtifact,
  loadBoundaryConfigFile,
  resolveBoundaryConfig,
  stringifyBoundaryConfig,
  validateBoundaryConfig,
} from '@boundary-manager/adapter-dsh';
import {
  AuditStore,
  databaseFilePath,
  exportEvidenceFromStore,
  loadDeviceKeys,
  hmacKeyBytes,
  readRuntime,
  resolveDataDir,
  SnapshotService,
} from '@boundary-manager/daemon';
import { verifyEvidenceBundle } from '@boundary-manager/evidence';
import {
  GuardConfigError,
  appendExecAllowlistEntry,
  execAllowlistForDeclaration,
  normalizeGuardPath,
} from '@boundary-manager/guard';
import { canonicalJson, isSnapshotExpired } from '@boundary-manager/policy';

export class HttpError extends Error {
  constructor(status, code, message, extra = undefined) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

function sha256Tagged(data) {
  return `sha256:${createHash('sha256').update(data).digest('hex')}`;
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new HttpError(413, 'BM_PAYLOAD_TOO_LARGE', '请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.trim() === '') {
        resolveBody(undefined);
        return;
      }
      const contentType = String(req.headers['content-type'] ?? '');
      if (!contentType.toLowerCase().includes('application/json')) {
        reject(new HttpError(415, 'BM_UNSUPPORTED_MEDIA_TYPE', 'API 只接受 application/json'));
        return;
      }
      try {
        resolveBody(JSON.parse(text));
      } catch {
        reject(new HttpError(400, 'BM_INVALID_JSON', '请求体不是合法 JSON'));
      }
    });
    req.on('error', () => reject(new HttpError(400, 'BM_REQUEST_ERROR', '读取请求体失败')));
  });
}

function readActiveSnapshotSummary(dataDir, now = new Date()) {
  const dbPath = databaseFilePath(dataDir);
  if (!existsSync(dbPath)) return null;
  const keys = loadDeviceKeys(dataDir);
  if (keys === undefined) return null;
  const service = new SnapshotService(dbPath, hmacKeyBytes(keys), { readOnly: true });
  try {
    const active = service.getActive();
    if (active === undefined) return null;
    return {
      version: active.version,
      issuedAt: active.issuedAt,
      expiresAt: active.expiresAt,
      expired: isSnapshotExpired(active, now),
    };
  } catch {
    return null;
  } finally {
    service.close();
  }
}

function ensureSnapshotForConfig(config, dataDir, now = new Date()) {
  const resolved = resolveBoundaryConfig(config);
  const keys = loadDeviceKeys(dataDir);
  if (keys === undefined) {
    throw new HttpError(
      409,
      'BM_DEVICE_KEY_MISSING',
      `设备密钥不存在（${dataDir}）；请先运行 bmd 完成初始化`,
    );
  }
  const dbPath = databaseFilePath(dataDir);
  const compiled = compileBoundaryPolicy(config);
  const ttlMs = resolved.snapshot.ttlSeconds * 1000;
  const service = new SnapshotService(dbPath, hmacKeyBytes(keys), { ttlMs });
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

function appendAdminEvent(dataDir, draft) {
  const dbPath = databaseFilePath(dataDir);
  mkdirSync(dataDir, { recursive: true });
  const store = new AuditStore(dbPath);
  try {
    store.appendEvent(draft);
  } finally {
    store.close();
  }
}

function safeConfigPath(configPath) {
  return resolve(configPath);
}

function readConfig(configPath) {
  if (!existsSync(configPath)) {
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(configPath, stringifyBoundaryConfig(createDefaultBoundaryConfig()), 'utf8');
  }
  return loadBoundaryConfigFile(configPath);
}

function writeConfig(configPath, config) {
  const issues = validateBoundaryConfig(config);
  if (issues.length > 0) throw new BoundaryConfigError(issues);
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, stringifyBoundaryConfig(config), 'utf8');
}

async function probeDaemon(dataDir) {
  const runtime = readRuntime(dataDir);
  if (runtime === undefined) {
    return { running: false, dataDir };
  }
  try {
    const response = await fetch(`http://127.0.0.1:${runtime.port}/v1/health`, {
      headers: { Authorization: `Bearer ${runtime.token}` },
      signal: AbortSignal.timeout(1200),
    });
    if (!response.ok) return { running: false, dataDir, port: runtime.port };
    const body = await response.json();
    return {
      running: true,
      dataDir,
      port: runtime.port,
      protocolVersion: body.protocolVersion,
      pid: body.pid,
      startedAt: body.startedAt,
    };
  } catch {
    return { running: false, dataDir, port: runtime.port };
  }
}

function listRoots() {
  if (process.platform !== 'win32') return [{ path: '/', label: '根目录' }];
  const roots = [];
  for (let code = 65; code <= 90; code += 1) {
    const letter = String.fromCharCode(code);
    const path = `${letter}:\\`;
    if (existsSync(path)) roots.push({ path, label: `本地磁盘 ${letter}:` });
  }
  const home = homedir();
  if (home !== '' && existsSync(home)) roots.push({ path: home, label: '用户目录' });
  return roots;
}

function listDirectories(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.trim() === '') {
    throw new HttpError(400, 'BM_INVALID_PATH', 'path 不能为空');
  }
  const target = resolve(rawPath);
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    throw new HttpError(400, 'BM_INVALID_PATH', `不是可读目录：${target}`);
  }
  let names;
  try {
    names = readdirSync(target, { withFileTypes: true });
  } catch (error) {
    throw new HttpError(
      403,
      'BM_PATH_UNREADABLE',
      `无法读取目录 ${target}：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const entries = [];
  for (const entry of names) {
    let isDirectory = entry.isDirectory();
    if (!isDirectory && entry.isSymbolicLink()) {
      try {
        isDirectory = statSync(join(target, entry.name)).isDirectory();
      } catch {
        isDirectory = false;
      }
    }
    if (!isDirectory) continue;
    entries.push({ name: entry.name, path: join(target, entry.name) });
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const parent = dirname(target);
  return {
    path: target,
    parent: parent === target ? null : parent,
    entries,
  };
}

function sameRulePath(a, b) {
  try {
    return normalizeGuardPath(a) === normalizeGuardPath(b);
  } catch {
    return a.toLowerCase() === b.toLowerCase();
  }
}

function upsertRule(config, body) {
  if (typeof body !== 'object' || body === null) {
    throw new HttpError(400, 'BM_INVALID_REQUEST', '请求体必须是对象');
  }
  const path = body.path;
  if (typeof path !== 'string' || path.trim() === '') {
    throw new HttpError(400, 'BM_INVALID_RULE', 'path 必填');
  }
  const level = body.level;
  if (!Number.isInteger(level) || level < 0 || level > 7) {
    throw new HttpError(400, 'BM_INVALID_LEVEL', 'level 必须是 0-7 的整数');
  }
  const rules = [...config.guard.rules];
  const index = rules.findIndex((rule) => sameRulePath(rule.path, path));
  const existing = index === -1 ? undefined : rules[index];
  if (existing === undefined) {
    // 子路径树节点已有例外时，更新例外本身而不是再叠一条顶层规则。
    for (let ruleIndex = 0; ruleIndex < rules.length; ruleIndex += 1) {
      const rule = rules[ruleIndex];
      const exceptions = rule.exceptions ?? [];
      const exceptionIndex = exceptions.findIndex((item) => sameRulePath(item.path, path));
      if (exceptionIndex === -1) continue;
      const nextExceptions = exceptions.map((item, current) =>
        current === exceptionIndex
          ? {
              ...item,
              level,
              ...(body.note === undefined ? {} : { note: String(body.note) }),
              ...(body.responseOverrides === undefined
                ? {}
                : { responseOverrides: body.responseOverrides }),
            }
          : item,
      );
      rules[ruleIndex] = {
        ...rule,
        exceptions: nextExceptions,
      };
      const candidate = { ...config, guard: { ...config.guard, rules } };
      writeConfigCandidate(candidate);
      return candidate;
    }
  }
  const next = {
    ...(existing ?? {}),
    id: existing?.id ?? `guard-${rules.length + 1}-${Date.now().toString(36)}`,
    path,
    level,
    inherit: body.inherit !== false,
    ...(body.note === undefined ? {} : { note: String(body.note) }),
    ...(body.responseOverrides === undefined ? {} : { responseOverrides: body.responseOverrides }),
    ...(body.exceptions === undefined ? {} : { exceptions: body.exceptions }),
  };
  if (existing !== undefined) rules[index] = next;
  else rules.push(next);
  const candidate = { ...config, guard: { ...config.guard, rules } };
  writeConfigCandidate(candidate);
  return candidate;
}

function writeConfigCandidate(config) {
  const issues = validateBoundaryConfig(config);
  if (issues.length > 0) throw new BoundaryConfigError(issues);
}

function deleteRule(config, body) {
  const path = typeof body?.path === 'string' ? body.path : undefined;
  const id = typeof body?.id === 'string' ? body.id : undefined;
  const rules = config.guard.rules
    .filter((rule) => {
      if (path !== undefined) return !sameRulePath(rule.path, path);
      if (id !== undefined) return rule.id !== id;
      return true;
    })
    .map((rule) => {
      if (path === undefined || rule.exceptions === undefined) return rule;
      const exceptions = rule.exceptions.filter((item) => !sameRulePath(item.path, path));
      return exceptions.length === rule.exceptions.length ? rule : { ...rule, exceptions };
    });
  const candidate = { ...config, guard: { ...config.guard, rules } };
  writeConfigCandidate(candidate);
  return candidate;
}

function deleteAllowlist(config, body, dataDir) {
  const exePath = typeof body?.exePath === 'string' ? body.exePath : '';
  if (exePath === '') throw new HttpError(400, 'BM_INVALID_REQUEST', 'exePath 必填');
  const execAllowlist = config.guard.execAllowlist.filter(
    (entry) => !sameRulePath(entry.exePath, exePath),
  );
  const candidate = { ...config, guard: { ...config.guard, execAllowlist } };
  writeConfigCandidate(candidate);
  const adminEvent = {
    id: `admin-exec-allowlist-remove-${randomUUID()}`,
    ts: new Date().toISOString(),
    kind: 'admin',
    decision: {
      kind: 'pass',
      ruleId: 'exec-allowlist',
      reason: `ExecAllowlist remove: ${exePath}`,
    },
  };
  appendAdminEvent(dataDir, adminEvent);
  return { config: candidate, adminEvent };
}

function listArtifacts(artifactsDir) {
  if (!existsSync(artifactsDir)) return [];
  const out = [];
  for (const entry of readdirSync(artifactsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('boundary-manager-dsh-')) continue;
    const artifactDir = join(artifactsDir, entry.name);
    const manifestPath = join(artifactDir, 'MANIFEST.json');
    if (!existsSync(manifestPath)) continue;
    try {
      const manifestText = readFileSync(manifestPath, 'utf8');
      const manifest = JSON.parse(manifestText);
      const zipPath = join(artifactsDir, `${entry.name}.zip`);
      const zipSha256 = existsSync(zipPath) ? sha256Tagged(readFileSync(zipPath)) : undefined;
      out.push({
        artifactName: entry.name,
        packageName: manifest.packageName,
        packageVersion: manifest.packageVersion,
        artifactDir,
        zipPath: existsSync(zipPath) ? zipPath : null,
        zipSha256: zipSha256 ?? null,
        manifestSha256: sha256Tagged(Buffer.from(manifestText, 'utf8')),
        generatedAt: manifest.generatedAt,
        snapshotVersion: manifest.snapshot?.version,
        snapshotExpiresAt: manifest.snapshot?.expiresAt,
        fileCount: manifest.files?.length ?? 0,
        engines: manifest.engines,
        installPlan: createDshInstallPlan('web'),
      });
    } catch {
      // skip malformed directory
    }
  }
  return out.sort((a, b) => String(b.generatedAt).localeCompare(String(a.generatedAt)));
}

function listAuditEvents(dataDir, limit) {
  const dbPath = databaseFilePath(dataDir);
  if (!existsSync(dbPath)) return [];
  const store = new AuditStore(dbPath, { readOnly: true });
  try {
    return store.tailEvents(limit);
  } catch {
    return [];
  } finally {
    store.close();
  }
}

function safeDirName(value) {
  return value.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80) || 'bundle';
}

export function createStudioApi(options) {
  const configPath = safeConfigPath(options.configPath);
  const dataDir = resolveDataDir(options.dataDir);
  const artifactsDir = resolve(options.artifactsDir ?? join(dataDir, 'studio', 'artifacts'));
  const adapter = new DshAdapter();
  const log = options.log ?? (() => {});

  async function handle(req, res, url) {
    if (!url.pathname.startsWith('/api/')) return false;
    const method = (req.method ?? 'GET').toUpperCase();
    try {
      if (method === 'GET' && url.pathname === '/api/environment') {
        let dsh;
        try {
          dsh = await adapter.detect();
        } catch (error) {
          dsh = { adapter: 'dsh', installed: false, capabilities: [], error: String(error) };
        }
        sendJson(res, 200, {
          platform: process.platform,
          arch: arch(),
          node: process.version,
          osRelease: release(),
          cwd: process.cwd(),
          dsh,
          daemon: await probeDaemon(dataDir),
          snapshot: readActiveSnapshotSummary(dataDir),
          dataDir,
          artifactsDir,
          configPath,
          configExists: existsSync(configPath),
          deviceKeyExists: existsSync(join(dataDir, 'device-key.json')),
        });
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/config') {
        sendJson(res, 200, { config: readConfig(configPath), path: configPath });
        return true;
      }

      if (method === 'PUT' && url.pathname === '/api/config') {
        const body = await readJsonBody(req);
        if (typeof body !== 'object' || body === null || typeof body.config !== 'object') {
          throw new HttpError(400, 'BM_INVALID_REQUEST', '请求体需要 { config }');
        }
        writeConfig(configPath, body.config);
        sendJson(res, 200, { config: body.config, path: configPath });
        return true;
      }

      if (method === 'POST' && url.pathname === '/api/guard/rules') {
        const body = await readJsonBody(req);
        const current = readConfig(configPath);
        const next = upsertRule(current, body);
        writeConfig(configPath, next);
        sendJson(res, 200, { config: next });
        return true;
      }

      if (method === 'POST' && url.pathname === '/api/guard/rules/delete') {
        const body = await readJsonBody(req);
        const current = readConfig(configPath);
        const next = deleteRule(current, body);
        writeConfig(configPath, next);
        sendJson(res, 200, { config: next });
        return true;
      }

      if (method === 'POST' && url.pathname === '/api/guard/allowlist') {
        const body = await readJsonBody(req);
        if (typeof body !== 'object' || body === null || typeof body.exePath !== 'string') {
          throw new HttpError(400, 'BM_INVALID_REQUEST', 'exePath 必填');
        }
        const current = readConfig(configPath);
        let result;
        try {
          result = appendExecAllowlistEntry(
            current.guard,
            {
              exePath: body.exePath,
              ...(body.guardRuleId === undefined ? {} : { guardRuleId: String(body.guardRuleId) }),
              ...(body.note === undefined ? {} : { note: String(body.note) }),
            },
            {
              confirmShell: body.confirmShell === true,
              authorizedBy: 'studio-user',
              eventId: `admin-exec-allowlist-${randomUUID()}`,
            },
          );
        } catch (error) {
          if (error instanceof GuardConfigError && error.code === 'BM_SHELL_CONFIRM_REQUIRED') {
            throw new HttpError(
              409,
              error.code,
              '登记 shell/脚本运行时等价于放开任意执行；需要二次确认',
            );
          }
          throw error;
        }
        const next = { ...current, guard: result.config };
        writeConfigCandidate(next);
        appendAdminEvent(dataDir, result.adminEvent);
        writeConfig(configPath, next);
        sendJson(res, 200, {
          config: next,
          entry: result.entry,
          adminEvent: result.adminEvent,
        });
        return true;
      }

      if (method === 'POST' && url.pathname === '/api/guard/allowlist/delete') {
        const body = await readJsonBody(req);
        const current = readConfig(configPath);
        const result = deleteAllowlist(current, body, dataDir);
        writeConfig(configPath, result.config);
        sendJson(res, 200, result);
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/fs/roots') {
        sendJson(res, 200, { roots: listRoots() });
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/fs/list') {
        sendJson(res, 200, listDirectories(url.searchParams.get('path') ?? ''));
        return true;
      }

      if (method === 'POST' && url.pathname === '/api/build') {
        const config = readConfig(configPath);
        const snapshot = ensureSnapshotForConfig(config, dataDir);
        const result = await generateDshArtifact({ config, snapshot, outDir: artifactsDir });
        sendJson(res, 200, {
          result,
          installPlan: createDshInstallPlan('web'),
          artifacts: listArtifacts(artifactsDir),
        });
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/artifacts') {
        sendJson(res, 200, { artifacts: listArtifacts(artifactsDir), artifactsDir });
        return true;
      }

      if (method === 'GET' && url.pathname === '/api/audit/events') {
        const raw = Number(url.searchParams.get('limit') ?? '50');
        const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 50;
        sendJson(res, 200, { events: listAuditEvents(dataDir, limit), dataDir });
        return true;
      }

      if (method === 'POST' && url.pathname === '/api/evidence/export') {
        const body = await readJsonBody(req);
        if (typeof body !== 'object' || body === null) {
          throw new HttpError(400, 'BM_INVALID_REQUEST', '请求体必须是对象');
        }
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
        if (sessionId === '') throw new HttpError(400, 'BM_INVALID_REQUEST', 'sessionId 标签必填');
        const from = new Date(body.from);
        const to = new Date(body.to);
        if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime())) {
          throw new HttpError(400, 'BM_INVALID_RANGE', 'from/to 必须是合法时间');
        }
        if (from.getTime() > to.getTime()) {
          throw new HttpError(400, 'BM_INVALID_RANGE', 'from 不能晚于 to');
        }
        const config = readConfig(configPath);
        const outDir =
          typeof body.outDir === 'string' && body.outDir.trim() !== ''
            ? resolve(body.outDir)
            : join(
                dataDir,
                'studio',
                'evidence',
                `evidence-${new Date().toISOString().replace(/[:.]/g, '-')}`,
              );
        const result = exportEvidenceFromStore({
          dataDir,
          sessionId,
          from,
          to,
          outDir,
          protectionMode: body.protectionMode === 'hard' ? 'hard' : 'soft',
          platform: process.platform,
          adapterVersion: DSH_ADAPTER_VERSION,
          execAllowlist: execAllowlistForDeclaration(config.guard),
          now: new Date(),
        });
        const verification = verifyEvidenceBundle(outDir);
        sendJson(res, 200, { result, verification, outDir });
        return true;
      }

      throw new HttpError(404, 'BM_NOT_FOUND', `未找到 API 路由：${method} ${url.pathname}`);
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(res, error.status, {
          error: { code: error.code, message: error.message },
          ...(error.extra ?? {}),
        });
        return true;
      }
      if (error instanceof BoundaryConfigError) {
        sendJson(res, 400, {
          error: { code: error.code, message: error.message },
          issues: error.issues,
        });
        return true;
      }
      if (error instanceof GuardConfigError) {
        sendJson(res, 400, {
          error: { code: error.code, message: error.message },
          issues: error.issues ?? [],
        });
        return true;
      }
      log(`API error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      sendJson(res, 500, {
        error: {
          code: 'BM_STUDIO_INTERNAL',
          message: error instanceof Error ? error.message : String(error),
        },
      });
      return true;
    }
  }

  return {
    handle,
    configPath,
    dataDir,
    artifactsDir,
  };
}

export function safeJoin(root, requestPath) {
  const rootResolved = resolve(root);
  const relativePath = requestPath.replace(/^\/+/, '');
  const target = resolve(rootResolved, relativePath);
  if (target !== rootResolved && !target.startsWith(`${rootResolved}${sep}`)) return undefined;
  return target;
}

export function staticFileFor(distDir, pathname) {
  if (pathname === '/') return join(distDir, 'index.html');
  if (pathname.includes('\0')) return undefined;
  const target = safeJoin(distDir, pathname);
  if (target === undefined) return undefined;
  return existsSync(target) && statSync(target).isFile() ? target : join(distDir, 'index.html');
}

export function contentTypeFor(filePath) {
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();
  switch (ext) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.js':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.ico':
      return 'image/x-icon';
    default:
      return 'application/octet-stream';
  }
}
