import { describe, expect, it } from 'vitest';
import {
  APP_SETTINGS_RULE_ID,
  AppConfigError,
  compileAppPolicy,
  compileAppPolicyRules,
  normalizeAppPolicy,
  validateAppPolicy,
} from '../src/index.js';

describe('软件禁用配置校验与编译', () => {
  it('默认配置：monitor=true、2s 采样、15s 会话窗口、无规则；undefined 不编译任何规则', () => {
    const normalized = normalizeAppPolicy(undefined);
    expect(normalized.monitor).toBe(true);
    expect(normalized.pollIntervalMs).toBe(2000);
    expect(normalized.sessionWindowMs).toBe(15000);
    expect(normalized.rules).toEqual([]);
    expect(compileAppPolicy(undefined).rules).toEqual([]);
    expect(compileAppPolicyRules(undefined)).toEqual([]);
  });

  it('逐字段校验返回问题清单与路径', () => {
    const issues = validateAppPolicy({
      monitor: 'yes',
      pollIntervalMs: 10,
      sessionWindowMs: -1,
      rules: [
        null,
        { id: '', value: 'x' },
        { value: '', matchBy: 'weird' },
        { value: 'not-a-hash', matchBy: 'hash' },
        { id: 'dup', value: 'a.exe', blockLaunch: 'yes' },
        { id: 'dup', value: 'b.exe', humanLaunch: 'maybe', tags: ['', 3] },
        { id: APP_SETTINGS_RULE_ID, value: 'c.exe' },
      ],
    });
    const paths = issues.map((issue) => issue.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        'app.monitor',
        'app.pollIntervalMs',
        'app.sessionWindowMs',
        'app.rules[0]',
        'app.rules[1].id',
        'app.rules[2].value',
        'app.rules[2].matchBy',
        'app.rules[3].value',
        'app.rules[4].blockLaunch',
        'app.rules[5].humanLaunch',
        'app.rules[5].tags[0]',
        'app.rules[5].tags[1]',
        'app.rules[6].id',
      ]),
    );
    const codes = issues.map((issue) => issue.code);
    expect(codes).toContain('BM_APP_INVALID_POLICY');
    expect(codes).toContain('BM_APP_INVALID_RULE');
    expect(codes).toContain('BM_APP_DUPLICATE_RULE_ID');
    expect(validateAppPolicy(undefined)).toEqual([]);
    expect(validateAppPolicy([])).not.toEqual([]);
  });

  it('重复 id / 保留 id 抛 AppConfigError；默认值补全', () => {
    expect(() =>
      normalizeAppPolicy({
        rules: [
          { id: 'dup', value: 'a.exe' },
          { id: 'dup', value: 'b.exe' },
        ],
      }),
    ).toThrow(AppConfigError);
    expect(() =>
      normalizeAppPolicy({ rules: [{ id: APP_SETTINGS_RULE_ID, value: 'a.exe' }] }),
    ).toThrow(AppConfigError);

    const normalized = normalizeAppPolicy({
      pollIntervalMs: 5000,
      sessionWindowMs: 0,
      rules: [
        { value: 'notepad.exe' },
        {
          id: 'chrome',
          matchBy: 'name',
          value: 'Google Chrome',
          blockLaunch: false,
          blockBackground: true,
          humanLaunch: 'block',
          enabled: false,
          tags: [' 浏览器 '],
          note: '测试',
        },
      ],
    });
    expect(normalized.pollIntervalMs).toBe(5000);
    expect(normalized.sessionWindowMs).toBe(0);
    expect(normalized.rules[0]).toMatchObject({
      id: 'app-rule-1',
      matchBy: 'exe',
      value: 'notepad.exe',
      blockLaunch: true,
      blockBackground: true,
      humanLaunch: 'allow',
      enabled: true,
      tags: [],
    });
    expect(normalized.rules[1]).toMatchObject({
      id: 'chrome',
      matchBy: 'name',
      blockLaunch: false,
      blockBackground: true,
      humanLaunch: 'block',
      enabled: false,
      tags: ['浏览器'],
      note: '测试',
    });
  });

  it('编译：settings 规则 + 已启用规则；禁用规则不进快照；禁止重复 id 由 compilePolicy 兜底', () => {
    const compiled = compileAppPolicy({
      monitor: false,
      rules: [
        { id: 'app-notepad', matchBy: 'exe', value: 'notepad.exe' },
        {
          id: 'app-chrome',
          matchBy: 'name',
          value: 'Google Chrome',
          blockLaunch: false,
          tags: ['browser'],
        },
        { id: 'off', value: 'calc.exe', enabled: false },
      ],
    });
    expect(compiled.rules.map((rule) => rule.id)).toEqual([
      APP_SETTINGS_RULE_ID,
      'app-notepad',
      'app-chrome',
    ]);
    expect(compiled.rules[0]?.params).toEqual({ type: 'settings', monitor: false });
    expect(compiled.rules[1]?.params).toMatchObject({
      type: 'rule',
      ruleId: 'app-notepad',
      matchBy: 'exe',
      value: 'notepad.exe',
      blockLaunch: true,
      blockBackground: true,
      humanLaunch: 'allow',
    });
    expect(compiled.rules[2]?.params).toMatchObject({
      ruleId: 'app-chrome',
      matchBy: 'name',
      blockLaunch: false,
      blockBackground: true,
      tags: ['browser'],
    });
    expect(compiled.normalized.rules).toHaveLength(3);
    expect(compileAppPolicyRules({ rules: [{ value: 'a.exe' }] })).toEqual([
      { id: APP_SETTINGS_RULE_ID, kind: 'app', params: { type: 'settings', monitor: true } },
      {
        id: 'app-rule-1',
        kind: 'app',
        params: {
          type: 'rule',
          ruleId: 'app-rule-1',
          matchBy: 'exe',
          value: 'a.exe',
          blockLaunch: true,
          blockBackground: true,
          humanLaunch: 'allow',
        },
      },
    ]);
  });

  it('getter 值非法时 compile 抛 AppConfigError 且带 issues', () => {
    try {
      compileAppPolicy({ rules: [{ value: 'ok.exe' }], pollIntervalMs: 999999 });
      throw new Error('应当抛错');
    } catch (error) {
      expect(error).toBeInstanceOf(AppConfigError);
      const configError = error as AppConfigError;
      expect(configError.code).toBe('BM_APP_INVALID_POLICY');
      expect(configError.issues.length).toBeGreaterThan(0);
      expect(configError.field).toBe('app.pollIntervalMs');
    }
  });
});
