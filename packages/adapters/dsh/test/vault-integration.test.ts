import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuditEvent, NormalizedAction, PolicySnapshot } from '@boundary-manager/core';
import { evaluate, ruleModules, signSnapshot } from '@boundary-manager/policy';
import { startDaemon, type DaemonHandle } from '@boundary-manager/daemon';
import {
  createMemoryKekProvider,
  createVaultDaemonModule,
  validateTwoFactorPolicy,
  validateVaultPolicy,
} from '@boundary-manager/vault';
import {
  ShieldRuntime,
  compileBoundaryPolicy,
  generateDshArtifact,
  normalizeDshTool,
  resolveBoundaryConfig,
  validateBoundaryConfig,
  type BoundaryConfig,
} from '../src/index.js';

const require = createRequire(import.meta.url);
const { createBridge } = require('../../../../templates/dsh-bundle/mcp-bridge.cjs') as {
  createBridge: (options: {
    readonly input: PassThrough;
    readonly output: PassThrough;
    readonly dataDir: string;
    readonly fetchImpl?: typeof fetch;
  }) => { readonly flush: () => Promise<void> };
};

const KEY = Buffer.from('m5-vault-integration-test-device-key', 'utf8');
const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    try {
      await cleanup();
    } catch {
      // ignore
    }
  }
});

function tempRoot(prefix = 'bm-m5-'): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function config(overrides: Partial<BoundaryConfig> = {}): BoundaryConfig {
  return {
    version: 1,
    profile: 'm5-vault',
    target: 'dsh',
    guard: {
      defaults: { unmatched: 'allow', degradedMode: 'allow' },
      rules: [],
      execAllowlist: [],
    },
    vault: {
      mode: 'blacklist',
      allowUse: true,
      readRequiresTwoFactor: true,
      rules: [
        { id: 'secret-deny-db', name: 'DB_PASSWORD', mode: 'deny', actions: ['read', 'use'] },
        { id: 'secret-allow-api', name: 'API_KEY', mode: 'allow', actions: ['read', 'use'] },
      ],
    },
    twoFactor: { challengeTtlMs: 120000, leaseTtlMs: 60000, readLeaseTtlMs: 30000 },
    features: {
      guard: true,
      net: false,
      app: false,
      vault: true,
      twoFactor: true,
      scan: false,
    },
    ...overrides,
  };
}

function snapshotFor(cfg: BoundaryConfig, key: Buffer = KEY): PolicySnapshot {
  return signSnapshot(compileBoundaryPolicy(cfg).body, key, {
    version: 1,
    issuedAt: '2026-12-15T00:00:00.000Z',
    expiresAt: '2099-01-01T00:00:00.000Z',
  });
}

function secretReadAction(name: string): NormalizedAction {
  return {
    kind: 'secret.read',
    targets: [{ type: 'secret', value: name }],
    confidence: 'exact',
    raw: { tool: 'bm.secret.read', argsDigest: 'sha256:test' },
    origin: { sessionId: 's-vault' },
  };
}

function secretUseAction(name: string): NormalizedAction {
  return {
    ...secretReadAction(name),
    kind: 'secret.use',
    raw: { tool: 'bm.secret.use', argsDigest: 'sha256:test' },
  };
}

function publicMcpName(raw: string): string {
  const normalized = `mcp__boundary-manager__${raw}`.replace(/[^A-Za-z0-9_-]/g, '_');
  const hash = createHash('sha256').update(`boundary-manager\0${raw}`).digest('hex').slice(0, 12);
  return `${normalized}_${hash}`;
}

describe('M5 加密库/2FA 接入 adapter-dsh（配置 → 编译 → 快照 → evaluate）', () => {
  it('配置模型接受 vault / twoFactor 段与 features.vault/twoFactor=true，非法配置复用校验器', () => {
    const valid = config();
    expect(validateBoundaryConfig(valid)).toEqual([]);
    const resolved = resolveBoundaryConfig(valid);
    expect(resolved.features.vault).toBe(true);
    expect(resolved.features.twoFactor).toBe(true);
    expect(resolved.vault).toEqual(valid.vault);
    expect(resolved.twoFactor).toEqual(valid.twoFactor);

    const invalidVault = { mode: 'graylist' };
    const vaultIssues = validateBoundaryConfig({ ...valid, vault: invalidVault });
    for (const issue of validateVaultPolicy(invalidVault)) {
      expect(vaultIssues).toContainEqual(issue);
    }
    expect(vaultIssues.map((issue) => issue.path)).toContain('vault.mode');

    const invalidTwoFactor = { challengeTtlMs: 10 };
    const twoFactorIssues = validateBoundaryConfig({ ...valid, twoFactor: invalidTwoFactor });
    for (const issue of validateTwoFactorPolicy(invalidTwoFactor)) {
      expect(twoFactorIssues).toContainEqual(issue);
    }
    expect(twoFactorIssues.map((issue) => issue.path)).toContain('twoFactor.challengeTtlMs');

    const scanIssues = validateBoundaryConfig({
      ...valid,
      features: { ...valid.features, scan: true },
    });
    expect(scanIssues.map((issue) => issue.path)).toContain('config.features.scan');
  });

  it('features.vault=true 时编译出 secret 规则；false 时快照不含 secret 规则', () => {
    const compiled = compileBoundaryPolicy(config());
    const secretRules = compiled.body.rules.filter((rule) => rule.kind === 'secret');
    expect(secretRules.map((rule) => rule.id)).toEqual([
      'vault-policy-settings',
      'secret-deny-db',
      'secret-allow-api',
    ]);
    const settings = secretRules[0]?.params as Record<string, unknown>;
    expect(settings).toMatchObject({ type: 'settings', twoFactorEnabled: true });
    expect(compiled.policyInput.rules).toEqual(compiled.body.rules);

    const disabled = config({
      features: { ...config().features, vault: false },
    });
    const compiledDisabled = compileBoundaryPolicy(disabled);
    expect(compiledDisabled.body.rules.some((rule) => rule.kind === 'secret')).toBe(false);

    const noTwoFactor = compileBoundaryPolicy(
      config({ features: { ...config().features, twoFactor: false } }),
    );
    const noTwoFactorSettings = noTwoFactor.body.rules.find(
      (rule) => rule.id === 'vault-policy-settings',
    );
    expect(noTwoFactorSettings?.params).toMatchObject({ twoFactorEnabled: false });
  });

  it('最小联调：配置 → 编译 → 签名快照 → evaluate(secret.read / secret.use)', () => {
    expect(ruleModules.some((module) => module.kind === 'secret')).toBe(true);
    const snapshot = snapshotFor(config());
    const readAllowed = evaluate(snapshot, secretReadAction('API_KEY'));
    expect(readAllowed.decision).toMatchObject({ kind: 'pass', ruleId: 'secret-allow-api' });
    const readDenied = evaluate(snapshot, secretReadAction('DB_PASSWORD'));
    expect(readDenied.decision).toMatchObject({
      kind: 'deny',
      ruleId: 'secret-deny-db',
      code: 'BM_SECRET_DENIED',
    });
    const useDenied = evaluate(snapshot, secretUseAction('DB_PASSWORD'));
    expect(useDenied.decision).toMatchObject({ kind: 'deny', code: 'BM_SECRET_DENIED' });
    const useAllowed = evaluate(snapshot, secretUseAction('API_KEY'));
    expect(useAllowed.decision.kind).toBe('pass');

    const noTwoFactor = snapshotFor(
      config({ features: { ...config().features, twoFactor: false } }),
    );
    const readWithoutTwoFactor = evaluate(noTwoFactor, secretReadAction('API_KEY'));
    expect(readWithoutTwoFactor.decision).toMatchObject({
      kind: 'deny',
      ruleId: 'secret-read-requires-2fa',
      code: 'BM_SECRET_TWO_FACTOR_REQUIRED',
    });

    // MCP 公开名（经 DSH 规范化带 12 位哈希）仍映射到 secret.read
    const publicName = publicMcpName('bm.secret.read');
    expect(publicName).toMatch(/^mcp__boundary-manager__bm_secret_read_[0-9a-f]{12}$/);
    const normalized = normalizeDshTool(publicName, { name: 'API_KEY' }, { sessionId: 's-mcp' });
    expect(normalized).toHaveLength(1);
    expect(normalized[0]).toMatchObject({
      kind: 'secret.read',
      targets: [{ type: 'secret', value: 'API_KEY' }],
    });
    expect(evaluate(snapshot, normalized[0]!).decision.kind).toBe('pass');
    expect(normalizeDshTool(publicMcpName('bm.secret.list'), {}, { sessionId: 's-mcp' })).toEqual(
      [],
    );
    expect(
      normalizeDshTool(
        publicMcpName('bm.secret.use'),
        { name: 'DB_PASSWORD' },
        { sessionId: 's-mcp' },
      )[0],
    ).toMatchObject({ kind: 'secret.use', targets: [{ type: 'secret', value: 'DB_PASSWORD' }] });
  });

  it('AC-V-6 快照侧：读取 vault.db 命中敏感资产访问（pass + 高危码），写入被拒绝', () => {
    const snapshot = snapshotFor(config());
    const readAction: NormalizedAction = {
      kind: 'fs.read',
      targets: [{ type: 'path', value: 'D:/data/BoundaryManager/vault.db' }],
      confidence: 'exact',
      raw: { tool: 'read', argsDigest: 'sha256:test' },
      origin: { sessionId: 's-asset' },
    };
    const read = evaluate(snapshot, readAction);
    expect(read.decision).toMatchObject({
      kind: 'pass',
      ruleId: 'vault-asset-access',
      code: 'BM_SENSITIVE_ASSET_ACCESS',
    });
    expect(read.decision.reason).toContain('敏感资产访问');
    const write = evaluate(snapshot, {
      ...readAction,
      kind: 'fs.write',
      raw: { tool: 'write', argsDigest: 'sha256:test' },
    });
    expect(write.decision).toMatchObject({
      kind: 'deny',
      ruleId: 'vault-asset-protected',
      code: 'BM_SENSITIVE_ASSET_PROTECTED',
    });
  });

  it('AC-V-6 插件运行时：cat vault.db → 审计链写入高危 alert（敏感资产访问）', () => {
    const drafted: Array<Omit<AuditEvent, 'seq' | 'prevHash' | 'hash'>> = [];
    const runtime = new ShieldRuntime({
      snapshot: snapshotFor(config()),
      deviceKey: KEY,
      audit: {
        enqueue: (draft) => {
          drafted.push(draft);
        },
      },
    });
    expect(runtime.isVerified).toBe(true);
    const evaluated = runtime.evaluateToolCall(
      'pwsh',
      { command: 'cat vault.db' },
      { sessionId: 's-cat-vault', cwd: 'D:/data/BoundaryManager' },
    );
    const fsRead = evaluated.actions.find((item) => item.kind === 'fs.read');
    expect(fsRead?.targets[0]?.value).toMatch(/vault\.db$/);
    const readDecision = evaluated.decisions[evaluated.actions.indexOf(fsRead!)];
    expect(readDecision?.decision).toMatchObject({
      kind: 'pass',
      code: 'BM_SENSITIVE_ASSET_ACCESS',
      ruleId: 'vault-asset-access',
    });
    const alerts = drafted.filter((event) => event.kind === 'alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.decision).toMatchObject({
      kind: 'pass',
      ruleId: 'vault-asset-access',
      reason: expect.stringContaining('敏感资产访问'),
    });
    expect(alerts[0]?.action?.targets[0]?.value).toMatch(/vault\.db$/);
  });

  it('插件运行时：MCP 公开名 bm.secret.read 命中快照规则（DB_PASSWORD deny）', () => {
    const runtime = new ShieldRuntime({ snapshot: snapshotFor(config()), deviceKey: KEY });
    const result = runtime.evaluateToolCall(
      publicMcpName('bm.secret.read'),
      { name: 'DB_PASSWORD' },
      { sessionId: 's-plugin-m5' },
    );
    expect(result.evaluation?.decision).toMatchObject({
      kind: 'deny',
      ruleId: 'secret-deny-db',
      code: 'BM_SECRET_DENIED',
    });
  });
});

describe('MCP 客户端产物接线（bundle + stdio 桥 + 随机端口/token 发现）', () => {
  it('生成产物包含 boundary-manager MCP server 行与可用的 stdio 桥脚本', async () => {
    const root = tempRoot();
    const result = await generateDshArtifact({
      config: config(),
      snapshot: snapshotFor(config()),
      outDir: root,
      now: new Date('2026-12-15T01:00:00.000Z'),
    });
    const bundle = join(result.artifactDir, 'bundle');
    expect(existsSync(join(bundle, 'mcp-bridge.cjs'))).toBe(true);
    const pkg = JSON.parse(readFileSync(join(bundle, 'package.json'), 'utf8')) as {
      files: string[];
    };
    expect(pkg.files).toContain('mcp-bridge.cjs');
    const patch = readFileSync(join(bundle, 'cordis.patch.yml'), 'utf8');
    expect(patch).not.toContain('__MCP_BRIDGE_SOURCE__');
    expect(patch).not.toContain('M5 placeholder');
    expect(patch).toContain('id: boundary-manager-mcp');
    expect(patch).toContain("name: '@deepseek-ai/dsh-mcp-client'");
    expect(patch).toContain('serverName: boundary-manager');
    expect(patch).toContain('transport: stdio');
    expect(patch).toContain('process.execPath');
    expect(patch).toContain('Boundary Manager daemon');
  });

  it('stdio 桥读取 runtime.json 发现随机端口 + token，转发 initialize/tools/list/tools/call；token 轮换后仍可用', async () => {
    const dataDir = tempRoot('bm-mcp-bridge-');
    const handle = await startDaemon({
      dataDir,
      modules: [
        createVaultDaemonModule({
          kekProvider: createMemoryKekProvider(Buffer.alloc(32, 7)),
          ownerUserSid: 'S-1-5-21-bridge',
        }),
      ],
      log: () => {},
    });
    cleanups.push(async () => {
      await handle.stop();
    });
    const secretValue = 'bridge-secret-value-9f8e7d6c';
    const createResponse = await fetch(`${handle.baseUrl}/v1/vault/entries`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${handle.getToken()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'BRIDGE_SECRET', value: secretValue, purpose: 'bridge' }),
    });
    expect(createResponse.status).toBe(201);

    // /mcp 路由要求 Bearer 令牌
    const unauthorized = await fetch(`${handle.baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    expect(unauthorized.status).toBe(401);

    const input = new PassThrough();
    const output = new PassThrough();
    const received: Array<Record<string, any>> = [];
    let outBuffer = '';
    output.setEncoding('utf8');
    output.on('data', (chunk: string) => {
      outBuffer += chunk;
      let index = outBuffer.indexOf('\n');
      while (index !== -1) {
        const line = outBuffer.slice(0, index).trim();
        outBuffer = outBuffer.slice(index + 1);
        if (line !== '') received.push(JSON.parse(line) as Record<string, any>);
        index = outBuffer.indexOf('\n');
      }
    });
    const bridge = createBridge({ input, output, dataDir });
    cleanups.push(() => {
      input.end();
    });
    const send = (message: Record<string, unknown>): void => {
      input.write(`${JSON.stringify(message)}\n`);
    };
    const waitFor = async (predicate: () => boolean, label: string): Promise<void> => {
      const started = Date.now();
      while (!predicate()) {
        if (Date.now() - started > 5000) throw new Error(`等待超时：${label}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };

    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test' } },
    });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    send({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'bm.secret.list', arguments: {} },
    });
    await waitFor(() => received.some((message) => message.id === 3), '3 个 MCP 响应');
    const byId = (id: number) => received.find((message) => message.id === id);
    expect((byId(1)?.result as any)?.serverInfo?.name).toBe('boundary-manager');
    const toolNames = ((byId(2)?.result as any)?.tools ?? []).map(
      (tool: { name: string }) => tool.name,
    );
    expect(toolNames).toEqual(['bm.secret.list', 'bm.secret.use', 'bm.secret.read']);
    const listText = (byId(3)?.result as any)?.content?.[0]?.text as string;
    expect(listText).not.toContain(secretValue);
    expect(JSON.parse(listText).entries[0]).toMatchObject({
      name: 'BRIDGE_SECRET',
      purpose: 'bridge',
    });

    // token 轮换后，桥从 runtime.json 重新读取新 token，无需重启
    const tokenBeforeRotation = handle.getToken();
    const rotated = await handle.rotateToken();
    expect(rotated).not.toBe(tokenBeforeRotation);
    expect(handle.getToken()).toBe(rotated);
    send({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'bm.secret.read', arguments: { name: 'BRIDGE_SECRET' } },
    });
    await waitFor(() => received.some((message) => message.id === 4), '轮换后的响应');
    const readResult = (byId(4)?.result as any) ?? {};
    expect(readResult.isError).toBe(true);
    const readError = JSON.parse(readResult.content[0].text as string) as {
      error: { code: string };
      challengeId?: string;
    };
    expect(readError.error.code).toBe('BM_SECRET_2FA_REQUIRED');
    expect(readResult.content[0].text).not.toContain(secretValue);
    const auditEvents = handle.audit.listEvents({ limit: 200 });
    expect(
      auditEvents.some(
        (event) => event.kind === 'admin' && event.decision?.ruleId === 'vault-entry-put',
      ),
    ).toBe(true);
    expect(
      auditEvents.some(
        (event) => event.kind === 'decision' && event.decision?.ruleId === 'secret-read-2fa',
      ),
    ).toBe(true);
    expect(JSON.stringify(auditEvents)).not.toContain(secretValue);
    expect(handle.audit.verifyChain().ok).toBe(true);
    await bridge.flush();
  });
});
