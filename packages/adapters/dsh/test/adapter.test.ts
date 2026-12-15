import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PolicySnapshot } from '@boundary-manager/core';
import { signSnapshot } from '@boundary-manager/policy';
import { normalizeGuardPath } from '@boundary-manager/guard';
import {
  BoundaryConfigError,
  compileBoundaryPolicy,
  normalizeDshTool,
  normalizeDshToolLexical,
  validateBoundaryConfig,
  type BoundaryConfig,
} from '../src/index.js';
import { apply } from '../src/plugin.js';

const roots: string[] = [];
const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    try {
      cleanup();
    } catch {
      // ignore
    }
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(prefix = 'bm-dsh-'): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function baseConfig(guard: BoundaryConfig['guard']): BoundaryConfig {
  return {
    version: 1,
    target: 'dsh',
    guard,
    artifact: { packageVersion: '0.1.0', includeOfflineSnapshot: true },
    features: { guard: true, net: false, app: false, vault: false, twoFactor: false, scan: false },
  };
}

function makeSnapshot(config: BoundaryConfig, key: Buffer): PolicySnapshot {
  const compiled = compileBoundaryPolicy(config);
  return signSnapshot(compiled.body, key, {
    version: 1,
    issuedAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2099-01-01T00:00:00.000Z',
  });
}

describe('DSH 工具语义映射', () => {
  const context = {
    sessionId: 's1',
    cwd: 'D:/work/project',
    resolvePath: (value: string, base?: string) => {
      return normalizeGuardPath(value, { base: base ?? 'D:/work/project' });
    },
  };

  it('read/write/edit/delete 映射到 fs.* 且路径规范化', () => {
    const read = normalizeDshTool('read', { file_path: '..\\Secret\\a.txt' }, context);
    expect(read[0]).toMatchObject({
      kind: 'fs.read',
      confidence: 'exact',
      targets: [{ type: 'path', value: 'd:/work/secret/a.txt' }],
      origin: { sessionId: 's1', cwd: 'D:/work/project' },
    });
    expect(normalizeDshTool('write', { file_path: 'a.txt' }, context)[0]?.kind).toBe('fs.write');
    expect(normalizeDshTool('edit', { file_path: 'a.txt' }, context)[0]?.kind).toBe('fs.edit');
    expect(normalizeDshTool('delete', { file_path: 'a.txt' }, context)[0]?.kind).toBe('fs.delete');
    expect(normalizeDshTool('read', {}, context)).toEqual([]);
  });

  it('apply_patch 解析 Add/Update/Delete/Move', () => {
    const patch = [
      '*** Begin Patch',
      '*** Add File: new.ts',
      '+x',
      '*** Update File: src/a.ts',
      '@@',
      '-a',
      '+b',
      '*** Move to: src/b.ts',
      '*** Delete File: old.ts',
      '*** End Patch',
    ].join('\n');
    const actions = normalizeDshTool('apply_patch', { input: patch }, context);
    expect(actions.map((item) => `${item.kind}:${item.targets[0]?.value}`)).toEqual([
      'fs.write:d:/work/project/new.ts',
      'fs.edit:d:/work/project/src/a.ts',
      'fs.write:d:/work/project/src/b.ts',
      'fs.delete:d:/work/project/src/a.ts',
      'fs.delete:d:/work/project/old.ts',
    ]);
  });

  it('glob/grep 映射为读路径；无 path 时以会话 cwd 为目标', () => {
    const glob = normalizeDshTool('glob', { pattern: '**/*.ts', path: 'src' }, context);
    expect(glob[0]).toMatchObject({
      kind: 'fs.read',
      confidence: 'exact',
      targets: [{ type: 'path', value: 'd:/work/project/src' }],
    });
    const grep = normalizeDshTool('grep', { pattern: 'secret' }, context);
    expect(grep[0]).toMatchObject({
      kind: 'fs.read',
      confidence: 'inferred',
      targets: [{ type: 'path', value: 'd:/work/project' }],
    });
    expect(normalizeDshTool('glob', { pattern: '*' })[0]?.targets[0]?.type).toBe('path');
  });

  it('bash/pwsh 映射为 fs.exec（带目录与 shell 进程）并推断文件动作', () => {
    const pwsh = normalizeDshTool(
      'pwsh',
      {
        command: 'Get-Content .\\secret.txt; Set-Content -Path .\\out.txt -Value x',
        workdir: 'D:/work/project',
      },
      context,
    );
    expect(pwsh[0]).toMatchObject({
      kind: 'fs.exec',
      confidence: 'inferred',
      targets: [
        { type: 'path', value: 'd:/work/project' },
        { type: 'process', value: 'pwsh.exe' },
      ],
    });
    const kinds = pwsh.map((item) => item.kind);
    expect(kinds).toContain('fs.read');
    expect(kinds).toContain('fs.write');
    const read = pwsh.find((item) => item.kind === 'fs.read');
    expect(read?.targets[0]?.value).toBe('d:/work/project/secret.txt');
  });

  it('shell 解析：已知取值选项的值不产生伪路径，路径参数与开关保持生效', () => {
    const readTargets = (command: string, tool = 'pwsh'): string[] =>
      normalizeDshTool(tool, { command, workdir: 'D:/work' }, context)
        .filter((item) => item.kind === 'fs.read')
        .map((item) => item.targets[0]?.value ?? '')
        .sort();

    expect(readTargets("Get-Content -Encoding UTF8 '.\\secret.txt'")).toEqual([
      'd:/work/secret.txt',
    ]);
    expect(readTargets("get-content -encoding UTF8 -totalcount 1 '.\\secret.txt'")).toEqual([
      'd:/work/secret.txt',
    ]);
    expect(
      readTargets("Get-Content -Tail 2 -ReadCount 3 -ErrorAction SilentlyContinue '.\\secret.txt'"),
    ).toEqual(['d:/work/secret.txt']);
    expect(readTargets("Get-Content -Path '.\\secret.txt' -Encoding UTF8")).toEqual([
      'd:/work/secret.txt',
    ]);
    expect(readTargets("Get-Content -Raw '.\\secret.txt'")).toEqual(['d:/work/secret.txt']);
    expect(readTargets("Get-Content -ErrorAction Stop '.\\secret.txt'")).toEqual([
      'd:/work/secret.txt',
    ]);

    // 未知取值选项不猜测语义：保留保守的额外路径目标，但真实路径不能丢失。
    expect(readTargets("Get-Content -SomeFutureOption UTF8 '.\\secret.txt'")).toEqual([
      'd:/work/secret.txt',
      'd:/work/utf8',
    ]);

    expect(readTargets("head -n 1 '.\\secret.txt'", 'bash')).toEqual(['d:/work/secret.txt']);
    expect(readTargets("tail -n 1 '.\\secret.txt'", 'bash')).toEqual(['d:/work/secret.txt']);

    const writes = normalizeDshTool(
      'pwsh',
      {
        command: "Set-Content -Encoding UTF8 -Path '.\\out.txt' -Value hello",
        workdir: 'D:/work',
      },
      context,
    )
      .filter((item) => item.kind === 'fs.write')
      .map((item) => item.targets[0]?.value ?? '');
    expect(writes).toEqual(['d:/work/out.txt']);

    const deletes = normalizeDshTool(
      'pwsh',
      {
        command: "Remove-Item -ErrorAction SilentlyContinue -Path '.\\secret.txt'",
        workdir: 'D:/work',
      },
      context,
    )
      .filter((item) => item.kind === 'fs.delete')
      .map((item) => item.targets[0]?.value ?? '');
    expect(deletes).toEqual(['d:/work/secret.txt']);
  });

  it('web_fetch/web_search 映射为 net.request', () => {
    expect(
      normalizeDshTool('web_fetch', { url: 'https://example.com/a' }, context)[0],
    ).toMatchObject({
      kind: 'net.request',
      confidence: 'exact',
      targets: [{ type: 'url', value: 'https://example.com/a' }],
    });
    const search = normalizeDshTool('web_search', { queries: ['alpha', 'beta'] }, context);
    expect(search).toHaveLength(2);
    expect(search[0]?.kind).toBe('net.request');
    expect(search[0]?.targets[0]?.value).toBe('search:alpha');
  });

  it('Playwright MCP browser_navigate / browser_tabs(new) 映射为 net.navigate', () => {
    const nav = normalizeDshTool(
      'mcp__playwright__browser_navigate',
      { url: 'https://evil.example/page' },
      context,
    );
    expect(nav[0]).toMatchObject({
      kind: 'net.navigate',
      confidence: 'exact',
      targets: [{ type: 'url', value: 'https://evil.example/page' }],
    });
    const tabs = normalizeDshTool(
      'mcp__playwright__browser_tabs',
      { action: 'new', url: 'https://good.example/' },
      context,
    );
    expect(tabs[0]?.kind).toBe('net.navigate');
    expect(normalizeDshTool('mcp__playwright__browser_tabs', { action: 'list' }, context)).toEqual(
      [],
    );
    expect(normalizeDshTool('mcp__playwright__browser_navigate', {}, context)).toEqual([]);
  });

  it('cua / cua_run_code 映射到 app.launch / app.attach', () => {
    expect(
      normalizeDshTool('cua', { method: 'launchApp', params: { appHandle: 'app-1' } }, context)[0],
    ).toMatchObject({
      kind: 'app.launch',
      targets: [{ type: 'process', value: 'app-1' }],
    });
    expect(
      normalizeDshTool(
        'cua',
        { method: 'click', params: { appHandle: 'app-1', windowId: 'w' } },
        context,
      )[0],
    ).toMatchObject({ kind: 'app.attach', targets: [{ type: 'process', value: 'app-1' }] });
    const program = normalizeDshTool(
      'cua_run_code',
      { code: 'const app = await cua.getApp("Notes"); await app.launchApp();' },
      context,
    );
    expect(program.map((item) => item.kind)).toEqual(['app.attach', 'app.launch']);
  });

  it('未知工具映射为 unknown（供 policy.defaults.unknownTool 处理）', () => {
    const actions = normalizeDshToolLexical('some_future_tool', { x: 1 }, context);
    expect(actions[0]).toMatchObject({ kind: 'unknown', confidence: 'inferred' });
    expect(actions[0]?.raw.tool).toBe('some_future_tool');
    expect(actions[0]?.raw.argsDigest).toMatch(/^sha256:/);
  });
});

describe('配置 schema 字段级校验（AC-ST-3）', () => {
  it('返回字段路径并且不创建产物', async () => {
    const { generateDshArtifact } = await import('../src/index.js');
    const invalid = {
      version: 1,
      target: 'dsh',
      guard: {
        rules: [{ path: 'relative/path', level: 99 }],
        execAllowlist: [{ exePath: 'relative.exe' }],
      },
      net: {
        mode: 'graylist',
        rules: [{ pattern: '', kind: 'host' }],
      },
      features: { net: true },
    };
    const issues = validateBoundaryConfig(invalid);
    expect(issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining([
        'guard.rules[0].path',
        'guard.rules[0].level',
        'guard.execAllowlist[0].exePath',
        'net.mode',
      ]),
    );
    expect(issues.map((issue) => issue.path)).not.toContain('config.features.net');
    const root = tempRoot('bm-invalid-');
    await expect(
      generateDshArtifact({
        config: invalid as unknown as BoundaryConfig,
        snapshot: makeSnapshot(baseConfig({ rules: [] }), Buffer.from('k')),
        outDir: root,
      }),
    ).rejects.toBeInstanceOf(BoundaryConfigError);
    const { readdirSync } = await import('node:fs');
    expect(readdirSync(root)).toEqual([]);
  });
});

class FakeCtx {
  readonly handlers = new Map<string, Array<(...args: any[]) => any>>();
  readonly guards: Array<(exec: any) => unknown> = [];
  readonly disposers: Array<() => void> = [];
  readonly warnings: string[] = [];
  cwd: string;

  constructor(cwd = 'D:/work/scripts') {
    this.cwd = cwd;
  }

  readonly tools = {
    guard: (handler: (exec: any) => unknown) => {
      this.guards.push(handler);
      return () => {};
    },
  };

  on(event: string, handler: (...args: any[]) => any): unknown {
    const list = this.handlers.get(event) ?? [];
    list.push(handler);
    this.handlers.set(event, list);
    return () => {};
  }

  effect(callback: () => () => void): unknown {
    const disposer = callback();
    this.disposers.push(disposer);
    return () => {};
  }

  get(name: string): unknown {
    if (name === 'workingDirectory') {
      return { get: () => this.cwd };
    }
    return undefined;
  }

  readonly logger = {
    warn: (...args: unknown[]) => this.warnings.push(args.map(String).join(' ')),
  };

  async run(event: string, ...args: any[]): Promise<any[]> {
    const results: any[] = [];
    for (const handler of this.handlers.get(event) ?? []) {
      results.push(await handler(...args));
    }
    return results;
  }

  close(): void {
    for (const dispose of this.disposers) dispose();
  }
}

function pluginFixture(guard: BoundaryConfig['guard']): {
  ctx: FakeCtx;
  snapshot: PolicySnapshot;
  dataDir: string;
} {
  const key = Buffer.from('bm-test-device-key-0123456789');
  const dataDir = tempRoot('bm-plugin-');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(
    join(dataDir, 'device-key.json'),
    JSON.stringify({ hmacKey: key.toString('base64') }),
    'utf8',
  );
  const config = baseConfig(guard);
  const snapshot = makeSnapshot(config, key);
  const ctx = new FakeCtx();
  apply(ctx as never, { dataDir, snapshot, healthIntervalMs: 60000 });
  cleanups.push(() => ctx.close());
  return { ctx, snapshot, dataDir };
}

describe('DSH 插件钩子（AC-G-1/4/7）', () => {
  const key = Buffer.from('bm-test-device-key-0123456789');

  it('AC-G-1：0 级目录 read 被 deny，带 ruleId 与可读理由；guard 同步拒绝', async () => {
    const { ctx } = pluginFixture({
      defaults: { unmatched: 'allow', degradedMode: 'allow' },
      rules: [{ id: 'secret', path: 'D:/secret', level: 0 }],
    });
    const next = () => Promise.resolve({ kind: 'allow' as const });
    let nextCalled = false;
    const exec = {
      name: 'read',
      arguments: { file_path: 'D:/secret/customer.db' },
      agent: { id: 's1', session: { id: 's1' } },
    };
    const decision = await ctx.run('tools/pre-execute', exec, () => {
      nextCalled = true;
      return next();
    });
    const result = decision[0] as {
      kind: string;
      reason?: string;
      info?: { code?: string };
    };
    expect(result.kind).toBe('deny');
    expect(result.reason).toContain('secret');
    expect(result.info?.code).toMatch(/BM_GUARD/);
    expect(nextCalled).toBe(false);
    // ctx.tools.guard：即使 pre-execute 被绕过也同步拒绝
    const guardResult = (ctx.guards[0]?.(exec) ?? undefined) as
      { reason?: string; info?: { code?: string } } | undefined;
    expect(guardResult?.reason).toContain('secret');
    expect(guardResult?.info?.code).toMatch(/BM_GUARD/);
  });

  it('AC-G-4：0 级写命中返回 interrupt，请求取消当前轮并返回 cancel', async () => {
    const { ctx } = pluginFixture({
      defaults: { unmatched: 'allow', degradedMode: 'allow' },
      rules: [{ id: 'secret', path: 'D:/secret', level: 0 }],
    });
    const cancelCalls: unknown[] = [];
    const exec = {
      name: 'write',
      arguments: { file_path: 'D:/secret/out.txt', content: 'x' },
      agent: {
        id: 's1',
        session: { id: 's1' },
        cancel: (cause: unknown) => cancelCalls.push(cause),
      },
    };
    const results = await ctx.run('tools/pre-execute', exec, () =>
      Promise.resolve({ kind: 'allow' }),
    );
    expect(results[0]).toEqual({ kind: 'cancel' });
    expect(cancelCalls).toEqual([
      expect.objectContaining({ kind: 'hook', reason: expect.stringContaining('secret') }),
    ]);
  });

  it('AC-G-7：已登记解释器在 e=1 目录放行；未登记 ask；0 级非执行操作 interrupt', async () => {
    const { ctx } = pluginFixture({
      defaults: { unmatched: 'allow', degradedMode: 'allow' },
      rules: [{ id: 'scripts', path: 'D:/work/scripts', level: 5 }],
      execAllowlist: [
        {
          exePath: 'C:/Program Files/PowerShell/7/pwsh.exe',
          isShell: true,
          shellConfirmed: true,
          authorizedBy: 'user',
        },
      ],
    });
    const execWith = (name: string, command: string) => ({
      name,
      arguments: { command, workdir: 'D:/work/scripts' },
      agent: { id: 's1', session: { id: 's1' } },
    });
    const allowed = await ctx.run('tools/pre-execute', execWith('pwsh', 'echo hi'), () =>
      Promise.resolve({ kind: 'allow' }),
    );
    expect(allowed[0]).toEqual({ kind: 'allow' });
    const asked = await ctx.run('tools/pre-execute', execWith('bash', 'echo hi'), () =>
      Promise.resolve({ kind: 'allow' }),
    );
    expect(asked[0]).toMatchObject({ kind: 'ask' });
    expect((asked[0] as { reason?: string }).reason).toContain('ExecAllowlist');
    // 未登记执行被拒绝/询问后仍不影响无关目录写入
    const unrelated = await ctx.run(
      'tools/pre-execute',
      {
        name: 'write',
        arguments: { file_path: 'D:/other/file.txt', content: 'x' },
        agent: { id: 's1', session: { id: 's1' } },
      },
      () => Promise.resolve({ kind: 'allow' }),
    );
    expect(unrelated[0]).toEqual({ kind: 'allow' });
  });

  it('fs/write-intent 是工具层之外的补充闸，且复用 pre-execute 的人工批准结果', async () => {
    const { ctx } = pluginFixture({
      defaults: { unmatched: 'allow', degradedMode: 'allow' },
      rules: [{ id: 'secret', path: 'D:/secret', level: 0 }],
    });
    const denied = await ctx
      .run('fs/write-intent', { displayPath: 'D:/secret/a.txt' }, undefined, () =>
        Promise.resolve(undefined),
      )
      .catch((error: unknown) => error);
    expect(denied).toBeInstanceOf(Error);
    expect((denied as Error & { code?: string }).code).toMatch(/BM_GUARD/);

    const allowed = await ctx.run(
      'fs/write-intent',
      { displayPath: 'D:/work/a.txt' },
      undefined,
      () => Promise.resolve({ kind: 'createIfAbsent' }),
    );
    expect(allowed[0]).toEqual({ kind: 'createIfAbsent' });

    // 模拟：write 工具 pre-execute 判定为 ask 且人工已批准 -> 后续 fs-intent 不再拒绝
    const { ctx: askCtx } = pluginFixture({
      defaults: { unmatched: 'allow', degradedMode: 'allow' },
      rules: [
        {
          id: 'project',
          path: 'D:/work',
          level: 6,
          responseOverrides: { write: 'ask' },
        },
      ],
    });
    const exec = {
      name: 'write',
      arguments: { file_path: 'D:/work/a.txt', content: 'x' },
      agent: { id: 's1', session: { id: 's1' } },
    };
    const pre = await askCtx.run('tools/pre-execute', exec, () =>
      Promise.resolve({ kind: 'allow' }),
    );
    expect((pre[0] as { kind?: string }).kind).toBe('ask');
    const intent = await askCtx.run('fs/write-intent', { displayPath: 'D:/work/a.txt' }, exec, () =>
      Promise.resolve({ kind: 'replaceIfVersion' }),
    );
    expect(intent[0]).toEqual({ kind: 'replaceIfVersion' });
  });

  it('tools/post-execute 对模型可见结果脱敏', async () => {
    const { ctx } = pluginFixture({ rules: [] });
    const handlers = ctx.handlers.get('tools/post-execute') ?? [];
    expect(handlers).toHaveLength(1);
    const result = await handlers[0]?.(
      { name: 'read', arguments: {}, agent: { id: 's1', session: { id: 's1' } } },
      {
        isError: false,
        content: [{ type: 'text', text: 'key=AKIAIOSFODNN7EXAMPLE' }],
      },
      () => Promise.resolve({ kind: 'accept' }),
    );
    expect(result).toMatchObject({ kind: 'accept' });
    expect(JSON.stringify(result)).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(JSON.stringify(result)).toContain('[redacted:aws-access-key]');
  });

  it('策略快照验签失败时 fail-closed（即使 pre-execute 为 allow 也拒绝）', async () => {
    const dataDir = tempRoot('bm-bad-snapshot-');
    writeFileSync(
      join(dataDir, 'device-key.json'),
      JSON.stringify({ hmacKey: Buffer.from('wrong-key').toString('base64') }),
      'utf8',
    );
    const config = baseConfig({ rules: [{ id: 'any', path: 'D:/work', level: 6 }] });
    const snapshot = makeSnapshot(config, Buffer.from('original-key'));
    const ctx = new FakeCtx();
    apply(ctx as never, { dataDir, snapshot, healthIntervalMs: 60000 });
    cleanups.push(() => ctx.close());
    const results = await ctx.run(
      'tools/pre-execute',
      {
        name: 'read',
        arguments: { file_path: 'D:/work/a.txt' },
        agent: { id: 's1', session: { id: 's1' } },
      },
      () => Promise.resolve({ kind: 'allow' }),
    );
    expect((results[0] as { kind?: string }).kind).toBe('deny');
    expect((results[0] as { info?: { code?: string } }).info?.code).toBe(
      'BM_SNAPSHOT_SIGNATURE_INVALID',
    );
  });
});
