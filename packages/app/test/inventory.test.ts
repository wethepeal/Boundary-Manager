import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { listInstalledApps } from '../src/inventory.js';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

const REGISTRY_OUTPUT = JSON.stringify([
  {
    DisplayName: '记事本',
    Publisher: 'Microsoft Corporation',
    DisplayVersion: '11.0',
    InstallLocation: 'C:\\Windows',
    DisplayIcon: '"C:\\Windows\\System32\\notepad.exe",0',
  },
  {
    DisplayName: 'Sample App',
    Publisher: 'Acme',
    DisplayVersion: '1.2.3',
    InstallLocation: 'C:\\Program Files\\Sample',
    DisplayIcon: 'C:\\Program Files\\Sample\\sample.exe,1',
  },
  { DisplayName: '', Publisher: 'ignored' },
]);

const APPX_OUTPUT = JSON.stringify({
  Name: 'Microsoft.WindowsCalculator',
  Publisher: 'CN=Microsoft Corporation',
  Version: '10.0.1.0',
  InstallLocation: 'C:\\Program Files\\WindowsApps\\Calculator',
});

describe('软件清单（Windows 注册表 / AppX / 安装目录）', () => {
  it('解析三种来源并记录各来源状态；PowerShell 单对象输出也能解析', async () => {
    const installRoot = tempDir('bm-app-inventory-');
    const sampleDir = join(installRoot, 'SampleFromDir');
    mkdirSync(sampleDir);
    writeFileSync(join(sampleDir, 'SampleFromDir.exe'), 'MZ-fake-binary', 'utf8');
    writeFileSync(join(sampleDir, 'unins000.exe'), 'MZ-uninstall', 'utf8');

    const scripts: string[] = [];
    const result = await listInstalledApps({
      platform: 'win32',
      dirs: [installRoot],
      runPowerShell: async (script) => {
        scripts.push(script);
        return script.includes('Get-AppxPackage') ? APPX_OUTPUT : REGISTRY_OUTPUT;
      },
    });

    expect(scripts).toHaveLength(2);
    expect(result.platform).toBe('win32');
    expect(result.sources).toEqual([
      { source: 'registry', ok: true, count: 2 },
      { source: 'appx', ok: true, count: 1 },
      { source: 'directory', ok: true, count: 1 },
    ]);
    const notepad = result.apps.find((app) => app.name === '记事本');
    expect(notepad).toMatchObject({
      source: 'registry',
      exe: 'C:\\Windows\\System32\\notepad.exe',
      publisher: 'Microsoft Corporation',
      version: '11.0',
      installLocation: 'C:\\Windows',
    });
    expect(result.apps.find((app) => app.name === 'Sample App')?.exe).toBe(
      'C:\\Program Files\\Sample\\sample.exe',
    );
    expect(result.apps.find((app) => app.name === 'Microsoft.WindowsCalculator')).toMatchObject({
      source: 'appx',
      publisher: 'CN=Microsoft Corporation',
      version: '10.0.1.0',
    });
    const directoryApp = result.apps.find((app) => app.name === 'SampleFromDir');
    expect(directoryApp?.source).toBe('directory');
    expect(directoryApp?.exe).toBe(join(sampleDir, 'SampleFromDir.exe'));
    expect(result.apps.find((app) => app.name === 'SampleFromDir')?.exe).not.toContain('unins000');
    for (const app of result.apps)
      expect(app.id).toMatch(/^(registry|appx|directory)-[0-9a-f]{12}$/);
  });

  it('来源失败不拖垮整体；可计算 exe 的 SHA256', async () => {
    const installRoot = tempDir('bm-app-inventory-err-');
    const sampleDir = join(installRoot, 'HashApp');
    mkdirSync(sampleDir);
    const exePath = join(sampleDir, 'HashApp.exe');
    const content = Buffer.from('fake-exe-content', 'utf8');
    writeFileSync(exePath, content);

    const result = await listInstalledApps({
      platform: 'win32',
      dirs: [installRoot],
      includeHashes: true,
      runPowerShell: async () => {
        throw new Error('模拟：powershell 不可用');
      },
    });
    expect(result.sources[0]).toMatchObject({ source: 'registry', ok: false, count: 0 });
    expect(result.sources[0]?.error).toContain('powershell 不可用');
    expect(result.sources[1]).toMatchObject({ source: 'appx', ok: false, count: 0 });
    expect(result.sources[2]).toEqual({ source: 'directory', ok: true, count: 1 });
    const app = result.apps[0];
    expect(app?.name).toBe('HashApp');
    expect(app?.hash).toBe(createHash('sha256').update(content).digest('hex'));
  });

  it('非 Windows 平台不调用注册表/AppX PowerShell，只做目录扫描', async () => {
    const root = tempDir('bm-app-inventory-posix-');
    writeFileSync(
      join(root, 'demo.desktop'),
      '[Desktop Entry]\nName=Demo Editor\nExec="/opt/demo/demo" %U\n',
      'utf8',
    );
    let called = 0;
    const result = await listInstalledApps({
      platform: 'linux',
      dirs: [root],
      runPowerShell: async () => {
        called += 1;
        return '[]';
      },
    });
    expect(called).toBe(0);
    expect(result.sources.map((item) => item.ok)).toEqual([true, true, true]);
    expect(result.apps[0]).toMatchObject({
      name: 'Demo Editor',
      exe: '/opt/demo/demo',
      source: 'directory',
    });
  });
});
