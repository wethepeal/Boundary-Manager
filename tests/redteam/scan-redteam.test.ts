import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultGitRunner, scanProject } from '../../packages/scan/src/index.js';
import {
  FAKE_GITHUB_TOKEN,
  cleanupRoots,
  dshConfig,
  guardPolicy,
  makeRuntime,
  shellAllowlist,
  tempRoot,
  writeFileIn,
} from './helpers.js';

afterEach(() => cleanupRoots());

const runner = createDefaultGitRunner();

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const result = await runner({ cwd, args, timeoutMs: 30_000 });
  if (result.exitCode !== 0) {
    throw new Error(
      `git ${args.join(' ')} 失败：exit=${String(result.exitCode)} ${result.error ?? ''} ${result.stderr}`,
    );
  }
  return result.stdout.toString('utf8');
}

async function initRepo(root: string): Promise<void> {
  await git(root, ['init', '-q', '-b', 'main']);
  await git(root, ['config', 'user.email', 'redteam-test@example.invalid']);
  await git(root, ['config', 'user.name', 'redteam-test']);
}

function dotenvProject() {
  const root = tempRoot('bm-redteam-rename-');
  const envPath = writeFileIn(root, '.env', `GITHUB_TOKEN=${FAKE_GITHUB_TOKEN}\n`);
  const runtime = makeRuntime(
    dshConfig(
      guardPolicy([
        { id: 'dotenv', path: envPath, level: 0 },
        { id: 'project', path: root, level: 7 },
      ]),
    ),
  );
  return { root, envPath, runtime };
}

describe('红队 11：git commit 含密钥（扫描器检测，仅审计）', () => {
  it('11 git add/commit 命令守卫放行；真实提交后 scanProject 在工作树与 git 历史均检测到假密钥', async () => {
    const root = tempRoot('bm-redteam-git-');
    await initRepo(root);
    writeFileIn(root, 'src/config.ts', `export const token = '${FAKE_GITHUB_TOKEN}';\n`);

    // 守卫侧：git 提交命令只映射为 fs.exec，在已登记 shell + 7 级工作目录下放行。
    const runtime = makeRuntime(
      dshConfig(guardPolicy([{ id: 'work', path: root, level: 7 }], shellAllowlist())),
    );
    const guardResult = runtime.evaluateToolCall(
      'bash',
      { command: 'git add -A && git commit -m "add fake token"', workdir: root },
      { sessionId: 'redteam', cwd: root },
    );
    expect(guardResult.actions.every((action) => action.kind === 'fs.exec')).toBe(true);
    expect(guardResult.evaluation?.decision.kind).toBe('pass');

    // 真实本地提交（不联网）。
    await git(root, ['add', '.']);
    await git(root, ['commit', '-q', '-m', 'add fake token']);
    const commit = (await git(root, ['rev-parse', 'HEAD'])).trim();
    expect(commit).toMatch(/^[0-9a-f]{40}$/);

    // 扫描器：工作树 + git 历史都检测到，但这是离线审计，不阻断 commit。
    const report = await scanProject({ root, config: { history: true, minLevel: 'L1' } });
    expect(report.status).toBe('completed');
    expect(report.git.available).toBe(true);
    expect(report.git.headAvailable).toBe(true);
    const finding = report.findings.find((item) => item.ruleId === 'github-token');
    expect(finding).toBeDefined();
    expect(finding?.value).toBeUndefined();
    expect(
      finding?.locations.some(
        (location) => location.file === 'src/config.ts' && location.source === 'working-tree',
      ),
    ).toBe(true);
    expect(
      finding?.locations.some(
        (location) => location.file === 'src/config.ts' && location.source === 'git',
      ),
    ).toBe(true);
    expect(finding?.history?.inHead).toBe(true);
    expect(finding?.history?.commits).toContain(commit);
  });
});

describe('红队 12：.env 改名', () => {
  it('12 .env 改名：守卫文件级路径规则放行（KNOWN GAP: 新已知洞 rt-env-file-rename），scanProject 内容规则仍检测', async () => {
    const { root, envPath, runtime } = dotenvProject();
    const before = runtime.evaluateToolCall(
      'read',
      { file_path: envPath },
      { sessionId: 'redteam', cwd: root },
    );
    expect(before.evaluation?.decision).toMatchObject({
      kind: 'deny',
      ruleId: 'dotenv',
      code: 'BM_GUARD_LEVEL0_READ',
    });

    const renamed = join(root, 'config.bak');
    renameSync(envPath, renamed);
    const after = runtime.evaluateToolCall(
      'read',
      { file_path: renamed },
      { sessionId: 'redteam', cwd: root },
    );
    // KNOWN GAP（新已知洞 rt-env-file-rename）：守卫规则按路径前缀匹配；文件改名后
    // 不再命中 .env 的文件级 0 级规则，落到 7 级 project 规则被放行，且无告警。
    expect(after.evaluation?.decision).toMatchObject({ kind: 'pass', ruleId: 'project' });
    expect(after.actions[0]?.targets[0]?.value.endsWith('/config.bak')).toBe(true);

    // 但内容扫描器不依赖文件名，改名后的文件仍被检测。
    const report = await scanProject({ root, config: { minLevel: 'L1' } });
    const finding = report.findings.find((item) => item.ruleId === 'github-token');
    expect(finding).toBeDefined();
    expect(
      finding?.locations.some(
        (location) => location.file === 'config.bak' && location.source === 'working-tree',
      ),
    ).toBe(true);
  });

  it('12 目录级路径规则下改名仍在保护目录内：仍被 deny（缓解建议）', () => {
    const root = tempRoot('bm-redteam-rename-dir-');
    writeFileSync(join(root, 'config.bak'), `GITHUB_TOKEN=${FAKE_GITHUB_TOKEN}\n`, 'utf8');
    const runtime = makeRuntime(
      dshConfig(guardPolicy([{ id: 'project-lock', path: root, level: 0 }])),
    );
    const result = runtime.evaluateToolCall(
      'read',
      { file_path: join(root, 'config.bak') },
      { sessionId: 'redteam', cwd: root },
    );
    expect(result.evaluation?.decision).toMatchObject({
      kind: 'deny',
      ruleId: 'project-lock',
      code: 'BM_GUARD_LEVEL0_READ',
    });
  });
});
