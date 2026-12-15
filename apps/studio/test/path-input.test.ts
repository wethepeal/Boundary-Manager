import { describe, expect, it } from 'vitest';
import { parseDirectoryInput } from '../src/shared/api';

describe('路径直达输入解析', () => {
  it('容忍首尾空格、首尾引号、混用分隔符与尾随分隔符', () => {
    expect(parseDirectoryInput('  "C:/Users\\wethe/"  ')).toEqual({
      ok: true,
      path: 'C:\\Users\\wethe',
    });
    expect(parseDirectoryInput("  'C:\\Users\\wethe\\'  ")).toEqual({
      ok: true,
      path: 'C:\\Users\\wethe',
    });
    expect(parseDirectoryInput(' C:/Users/wethe/// ')).toEqual({
      ok: true,
      path: 'C:\\Users\\wethe',
    });
    expect(parseDirectoryInput(' "C:\\" ')).toEqual({ ok: true, path: 'C:\\' });
    expect(parseDirectoryInput(' "\\\\server\\share\\" ')).toEqual({
      ok: true,
      path: '\\\\server\\share',
    });
    expect(parseDirectoryInput(' /tmp/demo/ ')).toEqual({ ok: true, path: '/tmp/demo' });
  });

  it('只做语法清洗，不探测文件系统', () => {
    expect(parseDirectoryInput('C:\\definitely-not-existing-here')).toEqual({
      ok: true,
      path: 'C:\\definitely-not-existing-here',
    });
  });

  it('空输入、相对路径和 NUL 字符给出中文错误', () => {
    const empty = parseDirectoryInput('   ');
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.message).toContain('请输入');

    const relative = parseDirectoryInput('Users\\wethe');
    expect(relative.ok).toBe(false);
    if (!relative.ok) expect(relative.message).toContain('绝对');

    const driveRelative = parseDirectoryInput('C:');
    expect(driveRelative.ok).toBe(false);
    if (!driveRelative.ok) expect(driveRelative.message).toContain('绝对');

    const nul = parseDirectoryInput('C:\\bad\0path');
    expect(nul.ok).toBe(false);
    if (!nul.ok) expect(nul.message).toContain('非法字符');
  });
});
