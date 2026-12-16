import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { InstallPlan } from '../../packages/core/src/index.js';
import {
  createFakePlatformProviders,
  type PlatformProviders,
} from '../../packages/platform/src/index.js';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

function readJsonFile<T>(relativePath: string): T {
  return JSON.parse(readFileSync(join(REPO_ROOT, relativePath), 'utf8')) as T;
}

function listSourceFiles(relativeDir: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.ts')) files.push(full);
    }
  };
  walk(join(REPO_ROOT, relativeDir));
  return files.sort();
}

function readSources(relativeDir: string): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const file of listSourceFiles(relativeDir)) {
    map.set(relative(REPO_ROOT, file).replace(/\\/g, '/'), readFileSync(file, 'utf8'));
  }
  return map;
}

async function exercisePlatform(providers: PlatformProviders): Promise<{
  readonly hostPlatform: string;
  readonly readBack: string;
  readonly keyLength: number;
  readonly processCount: number;
  readonly inventorySigner: boolean;
  readonly autostartRollbackSteps: number;
  readonly browserOpened: boolean;
  readonly installOk: boolean;
}> {
  const host = await providers.host.detect();
  const dir = providers.paths.dataPath('contract');
  await providers.paths.ensurePrivateDirectory(dir);
  const file = providers.paths.dataPath('contract', 'state.txt');
  await providers.paths.writeFileAtomic(file, 'synthetic-state');
  const readBack = await providers.paths.readFile(file);
  const key = await providers.kek.loadOrCreate();
  const sample = await providers.process.sampler.sample();
  const inventory = await providers.inventory.list();
  const autostartPlan = await providers.autostart.planInstall({
    entryName: 'boundary-manager-bmd',
    exec: ['/fake/node', '/fake/bmd.js'],
    dataDir: dir,
  });
  const browser = await providers.browser.open(
    'http://127.0.0.1:41234/?token=synthetic&x=$(echo hi)',
    { noOpen: true },
  );
  const plan: InstallPlan = {
    adapterId: 'dsh',
    surface: 'fixture-surface',
    contractVersion: 2,
    profileRoot: '/fake/profile',
    operations: [
      {
        kind: 'writeFile',
        path: '/fake/profile/plugin.json',
        content: '{"fixture":true}',
        mode: 0o600,
      },
    ],
    backupPaths: [],
    rollbackSteps: ['remove fixture plugin'],
  };
  const install = await providers.installer.apply(plan);
  return {
    hostPlatform: host.platform,
    readBack,
    keyLength: key.length,
    processCount: sample.processes.length,
    inventorySigner: inventory.capabilities.signer,
    autostartRollbackSteps: autostartPlan.rollbackSteps.length,
    browserOpened: browser.opened,
    installOk: install.ok,
  };
}

describe('AC-P2-C-4 平台 provider 边界', () => {
  it('fake provider 通过统一接口注入并完成完整调用链（不触碰真实系统）', async () => {
    const providers = createFakePlatformProviders({
      host: {
        platform: 'linux',
        arch: 'x64',
        session: { kind: 'xdg-session', hasDesktop: true, hasDisplay: true },
      },
      process: {
        processes: [{ pid: 77, ppid: 1, name: 'fixture proc', startTime: '555', bootId: 'boot' }],
      },
    });
    const summary = await exercisePlatform(providers);
    expect(summary).toEqual({
      hostPlatform: 'linux',
      readBack: 'synthetic-state',
      keyLength: 32,
      processCount: 1,
      inventorySigner: false,
      autostartRollbackSteps: expect.any(Number),
      browserOpened: false,
      installOk: true,
    });
    expect(summary.autostartRollbackSteps).toBeGreaterThan(0);
    expect(providers.paths.writes).toContain('/fake/data/contract/state.txt');
    expect(providers.installer.appliedFiles.has('/fake/profile/plugin.json')).toBe(true);
  });

  it('依赖方向：platform 只依赖 core；core/sdk/platform 契约源码不含系统绕过实现', () => {
    const coreManifest = readJsonFile<{ dependencies?: Record<string, string> }>(
      'packages/core/package.json',
    );
    expect(coreManifest.dependencies ?? {}).toEqual({});
    const platformManifest = readJsonFile<{ dependencies?: Record<string, string> }>(
      'packages/platform/package.json',
    );
    expect(Object.keys(platformManifest.dependencies ?? {})).toEqual(['@boundary-manager/core']);
    const sdkManifest = readJsonFile<{ dependencies?: Record<string, string> }>(
      'packages/adapters/sdk/package.json',
    );
    expect(Object.keys(sdkManifest.dependencies ?? {})).toEqual(['@boundary-manager/core']);
    const forbiddenImports = [
      'node:fs',
      'node:fs/promises',
      'node:child_process',
      'node:net',
      'node:http',
      'node:https',
    ];
    for (const dir of ['packages/core/src', 'packages/adapters/sdk/src']) {
      for (const [file, source] of readSources(dir)) {
        for (const forbidden of forbiddenImports) {
          expect(source, `${file} 不应导入 ${forbidden}`).not.toContain(`from '${forbidden}'`);
          expect(source, `${file} 不应导入 ${forbidden}`).not.toContain(`from "${forbidden}"`);
        }
        expect(source, `${file} 不应硬编码 /proc/`).not.toMatch(/['"`]\/proc\//);
        expect(source, `${file} 不应硬编码 HOME`).not.toMatch(/process\.env\.HOME|homedir\(/);
      }
    }
    for (const [file, source] of readSources('packages/platform/src')) {
      if (file.endsWith('/fake.ts')) continue;
      for (const forbidden of forbiddenImports) {
        expect(source, `${file} 不应导入 ${forbidden}`).not.toContain(`from '${forbidden}'`);
        expect(source, `${file} 不应导入 ${forbidden}`).not.toContain(`from "${forbidden}"`);
      }
      expect(source, `${file} 不应硬编码 /proc/`).not.toMatch(/['"`]\/proc\//);
      expect(source, `${file} 不应硬编码 HOME`).not.toMatch(/process\.env\.HOME|homedir\(/);
    }
  });

  it('policy 仍不依赖 fs/network/daemon/platform（静态检查）', () => {
    const policyManifest = readJsonFile<{ dependencies?: Record<string, string> }>(
      'packages/policy/package.json',
    );
    const deps = Object.keys(policyManifest.dependencies ?? {});
    expect(deps).toEqual(
      expect.arrayContaining([
        '@boundary-manager/core',
        '@boundary-manager/guard',
        '@boundary-manager/net',
        '@boundary-manager/app',
      ]),
    );
    expect(deps).not.toContain('@boundary-manager/daemon');
    expect(deps).not.toContain('@boundary-manager/platform');
    expect(deps).not.toContain('@boundary-manager/evidence');
    for (const [file, source] of readSources('packages/policy/src')) {
      for (const forbidden of [
        'node:fs',
        'node:fs/promises',
        'node:child_process',
        'node:net',
        'node:http',
        'node:https',
        '@boundary-manager/daemon',
        '@boundary-manager/platform',
      ]) {
        expect(source, `${file} 不应导入 ${forbidden}`).not.toContain(forbidden);
      }
    }
  });

  it('功能包源码当前无 /proc 或 HOME 绕过式硬编码（后续须走 platform provider）', () => {
    const featureDirs = [
      'packages/guard/src',
      'packages/net/src',
      'packages/app/src',
      'packages/crypto/src',
      'packages/vault/src',
      'packages/scan/src',
      'packages/evidence/src',
      'packages/policy/src',
    ];
    for (const dir of featureDirs) {
      for (const [file, source] of readSources(dir)) {
        expect(source, `${file} 不应硬编码 /proc 路径`).not.toMatch(/['"`]\/proc\//);
        expect(source, `${file} 不应硬编码 HOME`).not.toMatch(/process\.env\.HOME|homedir\(/);
      }
    }
  });
});
