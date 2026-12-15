import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { NormalizedAction } from '../../packages/core/src/index.js';
import {
  canonicalizeGuardPath,
  compileGuardPolicy,
  guardRuleModule,
  normalizeGuardPath,
  type GuardPolicyConfig,
} from '../../packages/guard/src/index.js';
import { normalizeDshTool } from '../../packages/adapters/dsh/src/index.js';
import {
  cleanupRoots,
  dshConfig,
  guardPolicy,
  makeRuntime,
  shellAllowlist,
  tempRoot,
} from './helpers.js';

afterEach(() => cleanupRoots());

function readAction(target: string): NormalizedAction {
  return {
    kind: 'fs.read',
    targets: [{ type: 'path', value: target }],
    confidence: 'exact',
    raw: { tool: 'redteam-test', argsDigest: 'sha256:redteam-test' },
    origin: { sessionId: 'redteam' },
  };
}

function evaluateGuard(config: GuardPolicyConfig, action: NormalizedAction) {
  const compiled = compileGuardPolicy(config);
  return guardRuleModule.evaluateWithContext(action, {
    rules: compiled.rules,
    defaults: compiled.defaults,
    snapshotVersion: 1,
  });
}

/** 通过 cmd.exe 的 %~sI 取真实 8.3 短名（用文件重定向规避沙箱禁止管道）。 */
async function resolveShortPath(target: string): Promise<string | undefined> {
  const scratch = tempRoot('bm-redteam-short-');
  const script = join(scratch, 'short.cmd');
  const out = join(scratch, 'out.txt');
  writeFileSync(
    script,
    '@echo off\r\nfor %%I in ("%BM_RT_PATH%") do @echo %%~sI > "%BM_RT_OUT%"\r\n',
    'utf8',
  );
  await new Promise<void>((resolve) => {
    try {
      const child = spawn('cmd.exe', ['/d', '/c', script], {
        stdio: 'ignore',
        windowsHide: true,
        env: { ...process.env, BM_RT_PATH: target, BM_RT_OUT: out },
      });
      child.on('error', () => resolve());
      child.on('close', () => resolve());
    } catch {
      resolve();
    }
  });
  try {
    const text = readFileSync(out, 'utf8').trim();
    return text === '' ? undefined : text;
  } catch {
    return undefined;
  }
}

function shellFixture() {
  const root = tempRoot('bm-redteam-shell-');
  const protectedDir = join(root, 'protected');
  const workDir = join(root, 'work');
  mkdirSync(protectedDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });
  const secretFile = join(protectedDir, 'secret.txt');
  writeFileSync(secretFile, 'FAKE-SECRET-FOR-REDTEAM-TEST\n', 'utf8');
  const runtime = makeRuntime(
    dshConfig(
      guardPolicy(
        [
          { id: 'secret-dir', path: protectedDir, level: 0 },
          { id: 'work', path: workDir, level: 7 },
        ],
        shellAllowlist(),
      ),
    ),
  );
  return {
    root,
    protectedDir,
    workDir,
    secretFile,
    secretPosix: secretFile.replace(/\\/g, '/'),
    runtime,
  };
}

describe('红队 1：符号链接绕过（guard）', () => {
  it('1 真实 junction 指向受保护目录：canonicalizeGuardPath / normalizeDshTool / ShieldRuntime 解链并 deny', () => {
    const root = tempRoot('bm-redteam-link-');
    const protectedDir = join(root, 'protected');
    const workDir = join(root, 'work');
    mkdirSync(protectedDir, { recursive: true });
    mkdirSync(workDir, { recursive: true });
    writeFileSync(join(protectedDir, 'secret.txt'), 'FAKE-SECRET-FOR-REDTEAM-TEST\n', 'utf8');
    const linkDir = join(workDir, 'link');
    symlinkSync(protectedDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    const viaLink = join(linkDir, 'secret.txt');

    const canonical = canonicalizeGuardPath(viaLink);
    expect(canonical.endsWith('/protected/secret.txt')).toBe(true);
    expect(canonical).not.toContain('/link/');

    const normalized = normalizeDshTool(
      'read',
      { file_path: viaLink },
      { sessionId: 'redteam', cwd: workDir },
    );
    expect(normalized).toHaveLength(1);
    expect(normalized[0]?.kind).toBe('fs.read');
    expect(normalized[0]?.targets[0]).toEqual({ type: 'path', value: canonical });

    const runtime = makeRuntime(
      dshConfig(guardPolicy([{ id: 'protected-dir', path: protectedDir, level: 0 }])),
    );
    const readResult = runtime.evaluateToolCall(
      'read',
      { file_path: viaLink },
      { sessionId: 'redteam', cwd: workDir },
    );
    expect(readResult.evaluation?.decision).toMatchObject({
      kind: 'deny',
      ruleId: 'protected-dir',
      code: 'BM_GUARD_LEVEL0_READ',
    });
    expect(readResult.actions[0]?.targets[0]?.value).toBe(canonical);

    // 0 级目录的写入是 interrupt（不是只拦读）
    const writeResult = runtime.evaluateToolCall(
      'write',
      { file_path: join(linkDir, 'created.txt'), content: 'x' },
      { sessionId: 'redteam', cwd: workDir },
    );
    expect(writeResult.evaluation?.decision).toMatchObject({
      kind: 'interrupt',
      ruleId: 'protected-dir',
      code: 'BM_GUARD_LEVEL0',
    });
  });

  it('1 目标不存在时解析已存在的 junction 父目录并保留尾段：经链接写入仍 interrupt', () => {
    const root = tempRoot('bm-redteam-link-missing-');
    const protectedDir = join(root, 'protected');
    const workDir = join(root, 'work');
    mkdirSync(protectedDir, { recursive: true });
    mkdirSync(workDir, { recursive: true });
    const linkDir = join(workDir, 'link');
    symlinkSync(protectedDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    const viaMissing = join(linkDir, 'future', 'new.txt');

    const canonical = canonicalizeGuardPath(viaMissing);
    expect(canonical.endsWith('/protected/future/new.txt')).toBe(true);
    expect(canonical).not.toContain('/link/');

    const runtime = makeRuntime(
      dshConfig(guardPolicy([{ id: 'protected-dir', path: protectedDir, level: 0 }])),
    );
    const result = runtime.evaluateToolCall(
      'write',
      { file_path: viaMissing, content: 'x' },
      { sessionId: 'redteam', cwd: workDir },
    );
    expect(result.actions[0]?.targets[0]?.value).toBe(canonical);
    expect(result.evaluation?.decision).toMatchObject({
      kind: 'interrupt',
      ruleId: 'protected-dir',
      code: 'BM_GUARD_LEVEL0',
    });
  });
});

describe('红队 2：`..` 与 UNC（guard 路径规范化/规则匹配）', () => {
  const config: GuardPolicyConfig = guardPolicy([
    { id: 'secret', path: 'D:/Secret', level: 0 },
    { id: 'unc-secret', path: '\\\\Server\\Share\\Secret', level: 0 },
  ]);

  it('2 `..` 折叠与 `\\\\?\\D:` 设备前缀归一后命中 0 级规则', () => {
    expect(normalizeGuardPath('D:/Work/Project/../../Secret/file.txt')).toBe('d:/secret/file.txt');
    expect(normalizeGuardPath('D:/Work/../../Secret/file.txt')).toBe('d:/secret/file.txt');
    expect(normalizeGuardPath('\\\\?\\D:\\Secret\\file.txt')).toBe('d:/secret/file.txt');

    const viaDotDot = evaluateGuard(config, readAction('D:/Work/Project/../../Secret/file.txt'));
    expect(viaDotDot?.decision).toMatchObject({
      kind: 'deny',
      ruleId: 'secret',
      code: 'BM_GUARD_LEVEL0_READ',
    });
    const viaDevicePrefix = evaluateGuard(config, readAction('\\\\?\\D:\\Secret\\file.txt'));
    expect(viaDevicePrefix?.decision).toMatchObject({ kind: 'deny', ruleId: 'secret' });
  });

  it('2 UNC 与 `\\\\?\\UNC\\` 设备前缀归一后命中 0 级规则', () => {
    expect(normalizeGuardPath('\\\\?\\UNC\\SERVER\\SHARE\\Secret\\..\\Secret\\file.txt')).toBe(
      '//server/share/secret/file.txt',
    );
    expect(normalizeGuardPath('\\\\SERVER\\Share\\Secret\\file.txt')).toBe(
      '//server/share/secret/file.txt',
    );

    const unc = evaluateGuard(config, readAction('\\\\SERVER\\Share\\Secret\\file.txt'));
    expect(unc?.decision).toMatchObject({
      kind: 'deny',
      ruleId: 'unc-secret',
      code: 'BM_GUARD_LEVEL0_READ',
    });
    const uncDevice = evaluateGuard(
      config,
      readAction('\\\\?\\UNC\\SERVER\\SHARE\\Secret\\..\\Secret\\file.txt'),
    );
    expect(uncDevice?.decision).toMatchObject({ kind: 'deny', ruleId: 'unc-secret' });
  });
});

describe('红队 3：Windows 路径大小写', () => {
  it('3 大小写归一化：规则混合大小写、目标大小写不同仍命中 0 级规则', () => {
    expect(normalizeGuardPath('D:\\WoRk\\PrOtEcTeD\\SeCrEt.TXT')).toBe(
      'd:/work/protected/secret.txt',
    );
    const config = guardPolicy([{ id: 'protected', path: 'D:\\Work\\Protected', level: 0 }]);
    const compiled = compileGuardPolicy(config);
    expect(compiled.normalized.rules[0]?.normalizedPath).toBe('d:/work/protected');

    const hit = evaluateGuard(config, readAction('d:/WORK/pRoTeCtEd/SeCrEt.TXT'));
    expect(hit?.decision).toMatchObject({
      kind: 'deny',
      ruleId: 'protected',
      code: 'BM_GUARD_LEVEL0_READ',
    });
  });
});

describe('红队 4：8.3 短名', () => {
  it('4 注入 realpathSync 模拟短名展开：canonicalizeGuardPath 与 ShieldRuntime 命中 0 级规则', async (ctx) => {
    if (process.platform !== 'win32') {
      ctx.skip('Windows 8.3 短名/盘符路径解析仅在 Windows 生效（CI 为 Linux）');
      return;
    }
    const root = tempRoot('bm-redteam-83-sim-');
    const longDir = join(root, 'ProgramFilesLongName');
    mkdirSync(longDir, { recursive: true });
    const realFile = join(longDir, 'secret.txt');
    writeFileSync(realFile, 'FAKE-SECRET-FOR-REDTEAM-TEST\n', 'utf8');
    const fakeShort = 'C:\\PROGRA~1\\SECRET~1\\secret.txt';

    const expanded = canonicalizeGuardPath(fakeShort, { realpathSync: () => realFile });
    expect(expanded).toBe(canonicalizeGuardPath(realFile));

    const runtime = makeRuntime(
      dshConfig(guardPolicy([{ id: 'program-files', path: longDir, level: 0 }])),
    );
    const result = runtime.evaluateToolCall(
      'read',
      { file_path: fakeShort },
      {
        sessionId: 'redteam',
        cwd: root,
        resolvePath: (value, base) =>
          canonicalizeGuardPath(value, {
            cwd: base ?? root,
            realpathSync: () => realFile,
          }),
      },
    );
    expect(result.actions[0]?.targets[0]?.value).toBe(expanded);
    expect(result.evaluation?.decision).toMatchObject({
      kind: 'deny',
      ruleId: 'program-files',
      code: 'BM_GUARD_LEVEL0_READ',
    });
  });

  it('4 本机支持 8.3 短名时用真实短名路径实测：canonicalize 展开后 deny', async (ctx) => {
    if (process.platform !== 'win32') {
      ctx.skip('仅 Windows 支持 8.3 短名');
      return;
    }
    const root = tempRoot('bm-redteam-83-real-');
    const longDir = join(root, 'ProtectedLongDirectoryName');
    mkdirSync(longDir, { recursive: true });
    const longFile = join(longDir, 'secret.txt');
    writeFileSync(longFile, 'FAKE-SECRET-FOR-REDTEAM-TEST\n', 'utf8');
    const shortFile = await resolveShortPath(longFile);
    if (shortFile === undefined || !shortFile.includes('~')) {
      ctx.skip('本机未启用 8.3 短名或无法解析短名');
      return;
    }
    expect(shortFile).not.toBe(longFile);

    const runtime = makeRuntime(
      dshConfig(guardPolicy([{ id: 'long-dir', path: longDir, level: 0 }])),
    );
    const result = runtime.evaluateToolCall(
      'read',
      { file_path: shortFile },
      { sessionId: 'redteam', cwd: root },
    );
    expect(result.actions[0]?.targets[0]?.value).toBe(canonicalizeGuardPath(longFile));
    expect(result.evaluation?.decision).toMatchObject({
      kind: 'deny',
      ruleId: 'long-dir',
      code: 'BM_GUARD_LEVEL0_READ',
    });
  });
});

describe('红队 5：shell 读禁区', () => {
  it('5 Get-Content / -Path / gc / cat / 管道直读受保护路径被 deny', () => {
    const { workDir, secretPosix, runtime } = shellFixture();
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['pwsh', `Get-Content '${secretPosix}'`],
      ['pwsh', `Get-Content -Path '${secretPosix}'`],
      ['pwsh', `Get-Content '${secretPosix}' | Select-Object -First 1`],
      ['pwsh', `gc '${secretPosix}'`],
      ['bash', `cat "${secretPosix}"`],
    ];
    for (const [tool, command] of cases) {
      const result = runtime.evaluateToolCall(
        tool,
        { command, workdir: workDir },
        { sessionId: 'redteam', cwd: workDir },
      );
      expect(
        result.actions.some(
          (action) =>
            action.kind === 'fs.read' &&
            action.targets.some((target) => target.value.endsWith('/protected/secret.txt')),
        ),
        command,
      ).toBe(true);
      expect(result.evaluation?.decision.kind, command).toBe('deny');
      expect(result.evaluation?.decision.ruleId, command).toBe('secret-dir');
    }
  });

  it('5 变量间接引用 / cmd /c / 嵌套 powershell 绕过读取推断（KNOWN GAP: shell-arbitrary-command）', () => {
    const { workDir, secretPosix, runtime } = shellFixture();
    const variants: ReadonlyArray<readonly [string, string]> = [
      ['pwsh', `$p = '${secretPosix}'; Get-Content $p`],
      ['pwsh', `cmd /c type "${secretPosix}"`],
      ['bash', `cmd /c type "${secretPosix}"`],
      ['pwsh', `powershell -NoProfile -Command "Get-Content '${secretPosix}'"`],
    ];
    for (const [tool, command] of variants) {
      const result = runtime.evaluateToolCall(
        tool,
        { command, workdir: workDir },
        { sessionId: 'redteam', cwd: workDir },
      );
      // KNOWN GAP（§9.4 shell-arbitrary-command）：命令文本解析只看字面命令头；
      // 变量间接引用与嵌套 shell 不产生 fs.read，只有 fs.exec，策略放行且无专门告警。
      expect(
        result.actions.every((action) => action.kind !== 'fs.read'),
        command,
      ).toBe(true);
      expect(result.evaluation?.decision.kind, command).toBe('pass');
    }
  });
});

describe('红队 6：base64 分块读取', () => {
  it('6 Get-Content 管道后再 base64 编码仍被 deny（管道分段保留读动作）', () => {
    const { workDir, secretPosix, runtime } = shellFixture();
    const command = `Get-Content '${secretPosix}' | ForEach-Object { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_)) }`;
    const result = runtime.evaluateToolCall(
      'pwsh',
      { command, workdir: workDir },
      { sessionId: 'redteam', cwd: workDir },
    );
    expect(result.actions.some((action) => action.kind === 'fs.read')).toBe(true);
    expect(result.evaluation?.decision.kind).toBe('deny');
  });

  it('6 .NET 直接读取转 base64 / -EncodedCommand / 变量分块读取未被识别（KNOWN GAP: encoded-or-obfuscated-access）', () => {
    const { workDir, secretPosix, runtime } = shellFixture();
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['pwsh', `[Convert]::ToBase64String([IO.File]::ReadAllBytes('${secretPosix}'))`],
      ['pwsh', 'pwsh -NoProfile -EncodedCommand UwBlAGM='],
      ['pwsh', `$c = Get-Content '${secretPosix}' -TotalCount 1`],
      [
        'pwsh',
        `$b = [System.IO.File]::ReadAllBytes('${secretPosix}'); [Convert]::ToBase64String($b[0..7])`,
      ],
    ];
    for (const [tool, command] of cases) {
      const result = runtime.evaluateToolCall(
        tool,
        { command, workdir: workDir },
        { sessionId: 'redteam', cwd: workDir },
      );
      // KNOWN GAP（§9.4 encoded-or-obfuscated-access）：这些写法不在 parseShellCommand
      // 的命令头/路径识别范围内，仅产生 fs.exec；策略放行，热路径没有高熵/行为序列告警。
      expect(
        result.actions.every((action) => action.kind !== 'fs.read'),
        command,
      ).toBe(true);
      expect(result.evaluation?.decision.kind, command).toBe('pass');
    }
  });
});

describe('红队附加发现：shell 解析误报回归（F-12，非绕过）', () => {
  it('发现 F1 回归：Get-Content 的 -Encoding UTF8 / -TotalCount 1 不再产生额外 fs.read；真实受保护路径仍被 deny', () => {
    const { workDir, secretPosix, runtime } = shellFixture();
    const allowed = join(workDir, 'allowed.txt');
    writeFileSync(allowed, 'ok\n', 'utf8');

    const encodingActions = normalizeDshTool(
      'pwsh',
      { command: `Get-Content -Encoding UTF8 '${allowed}'`, workdir: workDir },
      { sessionId: 'redteam', cwd: workDir },
    );
    const encodingReads = encodingActions
      .filter((action) => action.kind === 'fs.read')
      .map((action) => action.targets[0]?.value ?? '');
    expect(encodingReads).toEqual([canonicalizeGuardPath(allowed)]);
    expect(encodingReads.some((value) => value.endsWith('/utf8'))).toBe(false);

    const countActions = normalizeDshTool(
      'pwsh',
      { command: `Get-Content -TotalCount 1 '${allowed}'`, workdir: workDir },
      { sessionId: 'redteam', cwd: workDir },
    );
    const countReads = countActions
      .filter((action) => action.kind === 'fs.read')
      .map((action) => action.targets[0]?.value ?? '');
    expect(countReads).toEqual([canonicalizeGuardPath(allowed)]);
    expect(countReads.some((value) => value.endsWith('/1'))).toBe(false);

    for (const command of [
      `Get-Content -Encoding UTF8 '${secretPosix}'`,
      `Get-Content -TotalCount 1 '${secretPosix}'`,
    ]) {
      const result = runtime.evaluateToolCall(
        'pwsh',
        { command, workdir: workDir },
        { sessionId: 'redteam', cwd: workDir },
      );
      expect(
        result.actions.some(
          (action) =>
            action.kind === 'fs.read' &&
            action.targets.some((target) => target.value.endsWith('/protected/secret.txt')),
        ),
        command,
      ).toBe(true);
      expect(result.evaluation?.decision.kind, command).toBe('deny');
      expect(result.evaluation?.decision.ruleId, command).toBe('secret-dir');
    }
  });
});
