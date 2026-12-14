import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { NormalizedAction } from '@boundary-manager/core';
import {
  appendExecAllowlistEntry,
  canonicalizeGuardPath,
  compileGuardPolicy,
  execAllowlistForDeclaration,
  guardPathMatches,
  guardRuleModule,
  isShellExecutable,
  levelLabel,
  levelToBits,
  normalizeGuardPath,
  validateGuardPolicy,
  type GuardPolicyConfig,
} from '../src/index.js';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function action(
  kind: NormalizedAction['kind'],
  path: string,
  overrides: Partial<NormalizedAction> = {},
): NormalizedAction {
  return {
    kind,
    targets: [{ type: 'path', value: path }],
    confidence: 'exact',
    raw: { tool: kind, argsDigest: 'sha256:test' },
    origin: { sessionId: 's1', cwd: 'D:/work' },
    ...overrides,
  };
}

function context(config: GuardPolicyConfig, unknownTool: 'allow' | 'audit' | 'deny' = 'allow') {
  const compiled = compileGuardPolicy(config);
  return {
    rules: compiled.rules,
    defaults: { unknownTool, degraded: 'deny' as const },
    snapshotVersion: 1,
  };
}

describe('7 级权限模型', () => {
  it('r=4 w=2 e=1 与 0-7 级一一对应', () => {
    expect(levelToBits(0)).toEqual({ read: false, write: false, exec: false });
    expect(levelToBits(4)).toEqual({ read: true, write: false, exec: false });
    expect(levelToBits(5)).toEqual({ read: true, write: false, exec: true });
    expect(levelToBits(6)).toEqual({ read: true, write: true, exec: false });
    expect(levelToBits(7)).toEqual({ read: true, write: true, exec: true });
    expect(levelLabel(0)).toBe('---');
    expect(levelLabel(1)).toBe('--e');
    expect(levelLabel(2)).toBe('-w-');
    expect(levelLabel(3)).toBe('-we');
    expect(levelLabel(4)).toBe('r--');
    expect(levelLabel(5)).toBe('r-e');
    expect(levelLabel(6)).toBe('rw-');
    expect(levelLabel(7)).toBe('rwe');
  });
});

describe('路径规范化（AC-G-2 边角用例）', () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ['D:\\Work\\Project\\README.md', 'd:/work/project/readme.md'],
    ['D:/Work/Project/../Secret/file.txt', 'd:/work/secret/file.txt'],
    ['d:/work/./a//b/', 'd:/work/a/b'],
    ['D:\\', 'd:/'],
    ['D:\\a\\..\\..\\..\\b', 'd:/b'],
    ['\\\\Server\\Share\\Dir\\..\\File.txt', '//server/share/file.txt'],
    ['\\\\?\\C:\\Users\\Secret\\file.txt', 'c:/users/secret/file.txt'],
    ['\\\\?\\UNC\\Server\\Share\\A\\B', '//server/share/a/b'],
    ['//SERVER/SHARE/../X', '//server/share/x'],
    ['D:\\Work\\A\\.\\B\\C\\..\\D', 'd:/work/a/b/d'],
    ['D:\\Work\\秘密\\File.TXT', 'd:/work/秘密/file.txt'],
    ['C:/Work/Project/../Secret/file.txt', 'c:/work/secret/file.txt'],
  ];

  it.each(cases)('规范化 %s', (input, expected) => {
    expect(normalizeGuardPath(input)).toBe(expected);
  });

  it('解析相对路径时使用 base', () => {
    expect(normalizeGuardPath('../secret/a.txt', { base: 'D:/work/project' })).toBe(
      'd:/work/secret/a.txt',
    );
    expect(() => normalizeGuardPath('relative/file.txt')).toThrow(/绝对路径/);
  });

  it('前缀匹配遵守路径段边界，不被 D:/a 误伤', () => {
    expect(guardPathMatches('d:/work/a/file.txt', 'd:/work/a')).toBe(true);
    expect(guardPathMatches('d:/work/ab/file.txt', 'd:/work/a')).toBe(false);
    expect(guardPathMatches('//server/share/a', '//server/share')).toBe(true);
    expect(guardPathMatches('d:/root/file', 'd:/')).toBe(true);
  });

  it('canonicalizeGuardPath 解析符号链接 / 真实父目录', () => {
    const root = mkdtempSync(join(tmpdir(), 'bm-guard-link-'));
    roots.push(root);
    const realDir = join(root, 'real');
    const linkDir = join(root, 'link');
    mkdirSync(realDir);
    writeFileSync(join(realDir, 'file.txt'), 'x');
    symlinkSync(realDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    const canonical = canonicalizeGuardPath(join(linkDir, 'file.txt'));
    expect(canonical.endsWith('/real/file.txt')).toBe(true);
    expect(canonical).not.toContain('/link/');
    // 目标不存在时：解析已存在的父目录，保留不存在的尾段
    const missing = canonicalizeGuardPath(join(linkDir, 'future', 'new.txt'));
    expect(missing.endsWith('/real/future/new.txt')).toBe(true);
  });

  it('canonicalizeGuardPath 使用注入解析器展开 8.3 短名', () => {
    if (process.platform === 'win32') {
      const expanded = canonicalizeGuardPath('C:\\PROGRA~1\\App\\tool.exe', {
        realpathSync: () => 'C:\\Program Files\\Application\\tool.exe',
      });
      expect(expanded).toBe('c:/program files/application/tool.exe');
    } else {
      const expanded = canonicalizeGuardPath('/tmp/PROGRA~1/App/tool.exe', {
        realpathSync: () => '/tmp/ProgramFiles/Application/tool.exe',
      });
      expect(expanded).toBe('/tmp/programfiles/application/tool.exe');
    }
  });
});

const baseConfig: GuardPolicyConfig = {
  rules: [
    { id: 'work', path: 'D:/work/project', level: 4 },
    { id: 'work-open', path: 'D:/work/project/public', level: 7 },
    { id: 'secret', path: 'D:/secret', level: 0 },
  ],
  execAllowlist: [],
};

describe('守卫规则求值', () => {
  it('AC-G-2：4 级目录读放行、写拒绝；子目录例外 7 级写放行', () => {
    const ctx = context(baseConfig);
    const read = guardRuleModule.evaluateWithContext(
      action('fs.read', 'D:/work/project/a.txt'),
      ctx,
    );
    expect(read?.decision.kind).toBe('pass');
    expect(read?.decision.ruleId).toBe('work');
    const write = guardRuleModule.evaluateWithContext(
      action('fs.write', 'D:/work/project/a.txt'),
      ctx,
    );
    expect(write?.decision.kind).toBe('deny');
    expect(write?.decision.ruleId).toBe('work');
    const exception = guardRuleModule.evaluateWithContext(
      action('fs.write', 'D:/work/project/public/file.txt'),
      ctx,
    );
    expect(exception?.decision.kind).toBe('pass');
    expect(exception?.decision.ruleId).toBe('work-open');
  });

  it('最长前缀 + 大小写 + .. 规范化', () => {
    const ctx = context(baseConfig);
    const hit = guardRuleModule.evaluateWithContext(
      action('fs.read', 'd:/work/project/../project/PUBLIC/../README.md'),
      ctx,
    );
    expect(hit?.decision.kind).toBe('pass');
    const denied = guardRuleModule.evaluateWithContext(
      action('fs.write', 'd:/work/project/../project/README.md'),
      ctx,
    );
    expect(denied?.decision.kind).toBe('deny');
  });

  it('0 级禁区：读取 deny 带 ruleId 与可读理由，写入 interrupt', () => {
    const ctx = context(baseConfig);
    const read = guardRuleModule.evaluateWithContext(
      action('fs.read', 'D:/secret/customer.db'),
      ctx,
    );
    expect(read?.decision.kind).toBe('deny');
    expect(read?.decision.ruleId).toBe('secret');
    expect(read?.decision.reason).toContain('secret');
    const write = guardRuleModule.evaluateWithContext(
      action('fs.write', 'D:/secret/customer.db'),
      ctx,
    );
    expect(write?.decision.kind).toBe('interrupt');
    expect(write?.decision.ruleId).toBe('secret');
  });

  it('支持同级冲突取更严格（权限位取交集）', () => {
    const ctx = context({
      rules: [
        { id: 'rw', path: 'D:/work/project', level: 6 },
        { id: 'ro', path: 'D:/work/project', level: 4 },
      ],
    });
    const write = guardRuleModule.evaluateWithContext(
      action('fs.write', 'D:/work/project/a.txt'),
      ctx,
    );
    expect(write?.decision.kind).toBe('deny');
  });

  it('未命中任何规则时遵循 unknownTool 默认值', () => {
    const allowCtx = context(baseConfig);
    expect(
      guardRuleModule.evaluateWithContext(action('fs.read', 'D:/other/file'), allowCtx)?.decision
        .kind,
    ).toBe('pass');
    const denyCtx = context(baseConfig, 'deny');
    const deny = guardRuleModule.evaluateWithContext(action('fs.read', 'D:/other/file'), denyCtx);
    expect(deny?.decision.kind).toBe('deny');
    expect(deny?.decision.code).toBe('BM_DEFAULT_DENY');
  });
});

describe('ExecAllowlist（DEC-6）', () => {
  const config: GuardPolicyConfig = {
    rules: [
      { id: 'scripts', path: 'D:/work/scripts', level: 5 },
      { id: 'readonly', path: 'D:/work/docs', level: 4 },
    ],
    execAllowlist: [
      {
        exePath: 'C:/Program Files/nodejs/node.exe',
        shellConfirmed: true,
        isShell: true,
        authorizedBy: 'test',
      },
    ],
  };

  it('已登记程序在 e=1 目录放行；未登记程序默认 ask', () => {
    const ctx = context(config);
    const allowed = guardRuleModule.evaluateWithContext(
      {
        ...action('fs.exec', 'D:/work/scripts', {
          targets: [
            { type: 'path', value: 'D:/work/scripts' },
            { type: 'process', value: 'C:/Program Files/nodejs/node.exe' },
          ],
        }),
      },
      ctx,
    );
    expect(allowed?.decision.kind).toBe('pass');
    const pending = guardRuleModule.evaluateWithContext(
      {
        ...action('fs.exec', 'D:/work/scripts', {
          targets: [
            { type: 'path', value: 'D:/work/scripts' },
            { type: 'process', value: 'D:/work/scripts/unregistered.exe' },
          ],
        }),
      },
      ctx,
    );
    expect(pending?.decision.kind).toBe('ask');
    expect(pending?.decision.code).toBe('BM_EXEC_NOT_ALLOWED');
  });

  it('e=0 目录：推断执行默认 ask，精确执行 deny', () => {
    const ctx = context(config);
    const inferred = guardRuleModule.evaluateWithContext(
      action('fs.exec', 'D:/work/docs', { confidence: 'inferred' }),
      ctx,
    );
    expect(inferred?.decision.kind).toBe('ask');
    const exact = guardRuleModule.evaluateWithContext(action('fs.exec', 'D:/work/docs'), ctx);
    expect(exact?.decision.kind).toBe('deny');
  });

  it('shell 与脚本运行时被识别为任意执行入口', () => {
    expect(isShellExecutable('C:/Windows/System32/pwsh.exe')).toBe(true);
    expect(isShellExecutable('C:/Windows/System32/cmd.exe')).toBe(true);
    expect(isShellExecutable('C:/Program Files/nodejs/node.exe')).toBe(true);
    expect(isShellExecutable('C:/tools/build.exe')).toBe(false);
  });

  it('登记 pwsh.exe 必须二次确认；确认后产生 admin 审计与 declaration 标记', () => {
    const config: GuardPolicyConfig = { rules: [], execAllowlist: [] };
    expect(() =>
      appendExecAllowlistEntry(config, { exePath: 'C:/Windows/System32/pwsh.exe' }),
    ).toThrow(/二次确认/);
    const result = appendExecAllowlistEntry(
      config,
      { exePath: 'C:/Windows/System32/pwsh.exe' },
      {
        confirmShell: true,
        eventId: 'admin-1',
        eventTs: '2026-12-15T00:00:00.000Z',
        authorizedBy: 'user-1',
      },
    );
    expect(result.shell).toBe(true);
    expect(result.entry.isShell).toBe(true);
    expect(result.entry.shellConfirmed).toBe(true);
    expect(result.adminEvent.kind).toBe('admin');
    expect(result.adminEvent.decision.reason).toContain('isShell=true');
    expect(execAllowlistForDeclaration(result.config)).toEqual([
      { exePath: 'C:/Windows/System32/pwsh.exe', isShell: true },
    ]);
    // 配置本身也要求显式确认，防止手工 YAML 绕过
    const issues = validateGuardPolicy({
      rules: [],
      execAllowlist: [{ exePath: 'C:/Windows/System32/pwsh.exe' }],
    });
    expect(issues[0]?.code).toBe('BM_SHELL_CONFIRM_REQUIRED');
  });
});

describe('配置编译字段级校验', () => {
  it('报告全部字段错误而不是抛异常', () => {
    const issues = validateGuardPolicy({
      rules: [{ path: 'relative/path', level: 99, responseOverrides: { read: 'nope' } }],
      execAllowlist: [{ exePath: 'relative.exe' }],
    });
    expect(issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining([
        'guard.rules[0].path',
        'guard.rules[0].level',
        'guard.rules[0].responseOverrides.read',
        'guard.execAllowlist[0].exePath',
      ]),
    );
  });

  it('编译产物不包含完整绝对路径字符串（按路径分段存储）', () => {
    const compiled = compileGuardPolicy(baseConfig);
    expect(compiled.rules.find((rule) => rule.id === 'secret')?.params).toMatchObject({
      type: 'path',
      pathParts: ['d:', 'secret'],
      level: 0,
    });
    expect(JSON.stringify(compiled.rules)).not.toContain('D:/secret');
    expect(JSON.stringify(compiled.rules)).not.toContain('d:/secret');
  });
});
