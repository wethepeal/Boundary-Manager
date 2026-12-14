import { describe, expect, it } from 'vitest';
import {
  bitsFromLevel,
  effectiveRuleForPath,
  flattenRules,
  levelFromBits,
  levelLabel,
  normalizePathKey,
} from '../src/shared/guard-model';
import type { BoundaryConfig } from '../src/shared/types';

const config: BoundaryConfig = {
  version: 1,
  target: 'dsh',
  guard: {
    defaults: { unmatched: 'allow', degradedMode: 'deny' },
    rules: [
      {
        id: 'work',
        path: 'D:/work',
        level: 4,
        exceptions: [{ id: 'work-public', path: 'D:/work/public', level: 7 }],
      },
      { id: 'secret', path: 'D:/secret', level: 0 },
    ],
    execAllowlist: [],
  },
};

describe('Studio 守卫模型', () => {
  it('0-7 级与 r/w/e 位互转', () => {
    expect(bitsFromLevel(5)).toEqual({ read: true, write: false, exec: true });
    expect(levelFromBits({ read: true, write: false, exec: true })).toBe(5);
    expect(levelLabel(7)).toBe('rwe');
  });

  it('路径键遵守 Windows 大小写、分隔符与 .. 语义', () => {
    expect(normalizePathKey('D:\\Work\\Project\\..\\Secret\\')).toBe('d:/work/secret');
    expect(normalizePathKey('\\\\Server\\Share\\A')).toBe('//server/share/a');
    expect(normalizePathKey('D:\\')).toBe('d:/');
  });

  it('最长前缀与例外优先', () => {
    expect(effectiveRuleForPath(config, 'D:/work/project/a').level).toBe(4);
    const exception = effectiveRuleForPath(config, 'D:/work/public/a');
    expect(exception.level).toBe(7);
    expect(exception.rule?.exception).toBe(true);
    expect(effectiveRuleForPath(config, 'D:/secret/x').level).toBe(0);
    expect(effectiveRuleForPath(config, 'D:/other/x').level).toBe(7);
    expect(flattenRules(config).map((rule) => rule.id)).toEqual(['work', 'work-public', 'secret']);
  });
});
