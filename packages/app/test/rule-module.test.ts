import { describe, expect, it } from 'vitest';
import type { NormalizedAction } from '@boundary-manager/core';
import { compilePolicy, evaluate, signSnapshot } from '@boundary-manager/policy';
import {
  APP_RULE_INVALID_RULE_ID,
  compileAppPolicy,
  compileAppPolicyRules,
  evaluateAppLaunch,
  evaluateAppRules,
  parseAppCompiledRules,
  type AppPolicyConfig,
} from '../src/index.js';

function action(kind: NormalizedAction['kind'], target: string): NormalizedAction {
  return {
    kind,
    targets: [{ type: 'process', value: target }],
    confidence: 'exact',
    raw: { tool: 'computer_apps', argsDigest: 'sha256:test' },
    origin: { sessionId: 's-app' },
  };
}

const CONFIG: AppPolicyConfig = {
  rules: [
    { id: 'app-notepad', matchBy: 'exe', value: 'notepad.exe' },
    { id: 'app-chrome-name', matchBy: 'name', value: 'Google Chrome' },
    { id: 'app-notepad-full', matchBy: 'exe', value: 'C:\\Windows\\System32\\notepad.exe' },
    { id: 'app-hash', matchBy: 'hash', value: 'a'.repeat(64) },
    { id: 'app-signer', matchBy: 'signer', value: 'CN=Acme' },
    { id: 'app-attach-allowed', matchBy: 'exe', value: 'calc.exe', blockLaunch: false },
    { id: 'app-disabled', matchBy: 'exe', value: 'disabled.exe', enabled: false },
  ],
};

describe('软件禁用规则模块（app.launch / app.attach 判定）', () => {
  it('exe 匹配忽略大小写与 .exe；完整路径规则只匹配规范化路径', () => {
    const rules = compileAppPolicy(CONFIG).rules;
    for (const target of ['notepad', 'NOTEPAD.EXE', 'C:\\Windows\\notepad.exe']) {
      const hit = evaluateAppRules(action('app.launch', target), rules);
      expect(hit?.decision.kind).toBe('deny');
      expect(hit?.decision.ruleId).toBe('app-notepad');
      expect(hit?.decision.code).toBe('BM_APP_DISABLED');
      expect(hit?.decision.reason).toContain('notepad');
    }
    const fullPathHit = evaluateAppRules(
      action('app.launch', 'C:\\Windows\\System32\\notepad.exe'),
      compileAppPolicy({ rules: [CONFIG.rules![2]!] }).rules,
    );
    expect(fullPathHit?.decision.kind).toBe('deny');
    expect(
      evaluateAppRules(
        action('app.launch', 'D:\\Apps\\notepad.exe'),
        compileAppPolicy({ rules: [CONFIG.rules![2]!] }).rules,
      ),
    ).toBeUndefined();
    const basenameOnly = evaluateAppRules(
      action('app.launch', 'notepad.exe'),
      compileAppPolicy({ rules: [CONFIG.rules![2]!] }).rules,
    );
    expect(basenameOnly).toBeUndefined();
  });

  it('name 匹配显示名 / 产品名 / 进程名；signer 与 hash 在工具参数级不命中', () => {
    const rules = compileAppPolicy(CONFIG).rules;
    const hit = evaluateAppRules(action('app.launch', 'Google Chrome'), rules);
    expect(hit?.decision.ruleId).toBe('app-chrome-name');
    expect(evaluateAppRules(action('app.launch', 'completely-unknown'), rules)).toBeUndefined();
    // 工具参数级没有签名者 / 哈希，不能凭名字误判 signer/hash 规则
    expect(evaluateAppRules(action('app.launch', 'CN=Acme'), rules)).toBeUndefined();
    expect(evaluateAppRules(action('app.launch', 'a'.repeat(64)), rules)).toBeUndefined();
  });

  it('app.attach 使用 blockLaunch；blockLaunch=false / disabled 规则不拦截', () => {
    const rules = compileAppPolicy(CONFIG).rules;
    const attach = evaluateAppRules(action('app.attach', 'notepad.exe'), rules);
    expect(attach?.decision.kind).toBe('deny');
    expect(attach?.decision.ruleId).toBe('app-notepad');
    expect(evaluateAppRules(action('app.launch', 'calc.exe'), rules)).toBeUndefined();
    expect(evaluateAppRules(action('app.launch', 'disabled.exe'), rules)).toBeUndefined();
    expect(evaluateAppRules(action('fs.read', 'notepad.exe'), rules)).toBeUndefined();
  });

  it('快照含非法 app 规则时对 app 动作 fail-closed', () => {
    const parsed = parseAppCompiledRules([
      { id: 'bad', kind: 'app', params: { type: 'rule', ruleId: 'bad', matchBy: 'nope' } },
    ]);
    expect(parsed.invalidRuleIds).toEqual(['bad']);
    const hit = evaluateAppRules(action('app.launch', 'anything'), [
      { id: 'bad', kind: 'app', params: { type: 'rule', ruleId: 'bad', matchBy: 'nope' } },
    ]);
    expect(hit?.ruleId).toBe(APP_RULE_INVALID_RULE_ID);
    expect(hit?.decision.code).toBe('BM_APP_RULE_INVALID');
    expect(evaluateAppRules(action('fs.read', 'anything'), [])).toBeUndefined();
  });

  it('evaluateAppLaunch 离线试算：默认 allow，命中 deny', () => {
    expect(evaluateAppLaunch(undefined, 'notepad.exe')).toMatchObject({ status: 'allow' });
    const denied = evaluateAppLaunch(CONFIG, 'notepad');
    expect(denied).toMatchObject({
      status: 'deny',
      ruleId: 'app-notepad',
      code: 'BM_APP_DISABLED',
    });
    const attach = evaluateAppLaunch(CONFIG, 'Google Chrome', 'app.attach');
    expect(attach.status).toBe('deny');
  });

  it('联调：AppPolicyConfig → compilePolicy → 签名快照 → evaluate(app.launch) 得 deny', () => {
    const body = compilePolicy({
      defaults: { unknownTool: 'allow', degraded: 'audit' },
      rules: compileAppPolicyRules(CONFIG),
    });
    const snapshot = signSnapshot(body, 'app-rule-module-test-key', {
      version: 1,
      issuedAt: '2026-12-15T00:00:00.000Z',
      expiresAt: '2099-01-01T00:00:00.000Z',
    });
    const result = evaluate(snapshot, action('app.launch', 'notepad.exe'));
    expect(result.decision.kind).toBe('deny');
    expect(result.decision.ruleId).toBe('app-notepad');
    expect(result.decision.code).toBe('BM_APP_DISABLED');
    expect(result.decision.reason).toContain('app-notepad');
    const allowed = evaluate(snapshot, action('app.launch', 'mspaint.exe'));
    expect(allowed.decision.kind).toBe('pass');
  });
});
