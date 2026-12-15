import { describe, expect, it } from 'vitest';
import type { NormalizedAction } from '@boundary-manager/core';
import {
  compileVaultPolicyRules,
  evaluateVaultRules,
  secretRuleModule,
  validateTwoFactorPolicy,
  validateVaultPolicy,
  type VaultPolicyConfig,
} from '../src/index.js';

function secretAction(kind: 'secret.read' | 'secret.use', name: string): NormalizedAction {
  return {
    kind,
    targets: [{ type: 'secret', value: name }],
    confidence: 'exact',
    raw: { tool: `mcp:${kind}`, argsDigest: 'sha256:test' },
    origin: { sessionId: 's-policy' },
  };
}

function fsAction(kind: 'fs.read' | 'fs.write', path: string): NormalizedAction {
  return {
    kind,
    targets: [{ type: 'path', value: path }],
    confidence: 'exact',
    raw: { tool: 'pwsh', argsDigest: 'sha256:test' },
    origin: { sessionId: 's-policy' },
  };
}

describe('vault 配置校验', () => {
  it('接受合法 vault / twoFactor 配置，非法字段报具体 path', () => {
    expect(validateVaultPolicy(undefined)).toEqual([]);
    expect(validateTwoFactorPolicy(undefined)).toEqual([]);
    expect(
      validateVaultPolicy({
        mode: 'whitelist',
        allowUse: true,
        readRequiresTwoFactor: true,
        rules: [{ name: 'API_KEY', mode: 'allow', actions: ['read', 'use'] }],
        protectedPaths: ['vault.db'],
      }),
    ).toEqual([]);
    const issues = validateVaultPolicy({
      mode: 'graylist',
      rules: [{ name: '', mode: 'deny', actions: ['steal'] }],
      protectedPaths: [''],
    });
    expect(issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining([
        'vault.mode',
        'vault.rules[0].name',
        'vault.rules[0].actions[0]',
        'vault.protectedPaths[0]',
      ]),
    );
    expect(validateTwoFactorPolicy({ challengeTtlMs: 10, totpDigits: 4 })).toHaveLength(2);
  });
});

describe('secret 规则模块（快照策略）', () => {
  it('blacklist 模式：deny 规则阻止、未命中默认放行；allow 规则显式放行', () => {
    const config: VaultPolicyConfig = {
      mode: 'blacklist',
      rules: [
        { id: 'secret-deny-db', name: 'DB_PASSWORD', mode: 'deny', actions: ['read', 'use'] },
        { id: 'secret-allow-api', name: 'API_KEY', mode: 'allow', actions: ['use'] },
      ],
    };
    const rules = compileVaultPolicyRules(config, { twoFactorEnabled: true });
    expect(rules.map((rule) => rule.kind)).toEqual(['secret', 'secret', 'secret']);
    expect(rules[0]?.id).toBe('vault-policy-settings');
    const denied = evaluateVaultRules(secretAction('secret.use', 'DB_PASSWORD'), rules);
    expect(denied?.decision).toMatchObject({
      kind: 'deny',
      ruleId: 'secret-deny-db',
      code: 'BM_SECRET_DENIED',
    });
    const allowed = evaluateVaultRules(secretAction('secret.use', 'API_KEY'), rules);
    expect(allowed?.decision).toMatchObject({ kind: 'pass', ruleId: 'secret-allow-api' });
    const defaultAllowed = evaluateVaultRules(secretAction('secret.read', 'OTHER'), rules);
    expect(defaultAllowed?.decision.kind).toBe('pass');
  });

  it('whitelist 模式：未命中允许规则时拒绝', () => {
    const rules = compileVaultPolicyRules(
      {
        mode: 'whitelist',
        rules: [{ name: 'API_KEY', mode: 'allow', actions: ['read'] }],
      },
      { twoFactorEnabled: true },
    );
    const allowed = evaluateVaultRules(secretAction('secret.read', 'API_KEY'), rules);
    expect(allowed?.decision.kind).toBe('pass');
    const denied = evaluateVaultRules(secretAction('secret.use', 'API_KEY'), rules);
    expect(denied?.decision).toMatchObject({ kind: 'deny', code: 'BM_SECRET_NOT_ALLOWED' });
    const wrongName = evaluateVaultRules(secretAction('secret.read', 'OTHER'), rules);
    expect(wrongName?.decision).toMatchObject({ kind: 'deny', code: 'BM_SECRET_NOT_ALLOWED' });
  });

  it('allowUse=false 禁止注入式执行', () => {
    const rules = compileVaultPolicyRules({ allowUse: false }, { twoFactorEnabled: true });
    expect(
      evaluateVaultRules(secretAction('secret.use', 'API_KEY'), rules)?.decision,
    ).toMatchObject({ kind: 'deny', code: 'BM_SECRET_USE_DISABLED' });
    expect(evaluateVaultRules(secretAction('secret.read', 'API_KEY'), rules)?.decision.kind).toBe(
      'pass',
    );
  });

  it('readRequiresTwoFactor 且 features.twoFactor=false：secret.read 拒绝', () => {
    const rules = compileVaultPolicyRules(
      { readRequiresTwoFactor: true },
      {
        twoFactorEnabled: false,
      },
    );
    expect(
      evaluateVaultRules(secretAction('secret.read', 'API_KEY'), rules)?.decision,
    ).toMatchObject({
      kind: 'deny',
      code: 'BM_SECRET_TWO_FACTOR_REQUIRED',
      ruleId: 'secret-read-requires-2fa',
    });
    expect(evaluateVaultRules(secretAction('secret.use', 'API_KEY'), rules)?.decision.kind).toBe(
      'pass',
    );
    const enabled = compileVaultPolicyRules(
      { readRequiresTwoFactor: true },
      {
        twoFactorEnabled: true,
      },
    );
    expect(evaluateVaultRules(secretAction('secret.read', 'API_KEY'), enabled)?.decision.kind).toBe(
      'pass',
    );
  });

  it('非法 secret 规则按 fail-closed 拒绝', () => {
    const rules = [
      { id: 'bad', kind: 'secret', params: { type: 'secret-rule', name: '', mode: 'deny' } },
    ];
    expect(
      evaluateVaultRules(secretAction('secret.read', 'API_KEY'), rules)?.decision,
    ).toMatchObject({ kind: 'deny', code: 'BM_VAULT_RULE_INVALID' });
  });

  it('敏感资产访问：读取 vault.db 放行并标记高危代码，写入被拒绝；其他文件不受影响', () => {
    const rules = compileVaultPolicyRules({}, { twoFactorEnabled: true });
    const read = evaluateVaultRules(fsAction('fs.read', 'D:/data/BoundaryManager/vault.db'), rules);
    expect(read?.decision).toMatchObject({
      kind: 'pass',
      ruleId: 'vault-asset-access',
      code: 'BM_SENSITIVE_ASSET_ACCESS',
    });
    expect(read?.decision.reason).toContain('敏感资产访问');
    expect(read?.decision.reason).toContain('vault.db');
    const write = evaluateVaultRules(fsAction('fs.write', 'D:/data/vault.db'), rules);
    expect(write?.decision).toMatchObject({
      kind: 'deny',
      code: 'BM_SENSITIVE_ASSET_PROTECTED',
    });
    expect(evaluateVaultRules(fsAction('fs.read', 'D:/work/readme.txt'), rules)).toBeUndefined();
  });

  it('secretRuleModule 实现纯函数接口；空规则不干预', () => {
    expect(secretRuleModule.evaluate(secretAction('secret.read', 'X'))).toBeUndefined();
    const rules = compileVaultPolicyRules({}, { twoFactorEnabled: true });
    const hit = secretRuleModule.evaluateWithContext(secretAction('secret.read', 'X'), {
      rules,
    });
    expect(hit?.decision.kind).toBe('pass');
  });
});
