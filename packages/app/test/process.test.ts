import { describe, expect, it } from 'vitest';
import {
  buildParentChain,
  diffNewProcesses,
  formatProcessChain,
  type ProcessInfo,
} from '../src/process.js';

function proc(pid: number, ppid: number, name: string, createTime = 1): ProcessInfo {
  return { pid, ppid, name, createTime };
}

describe('进程采样差异与父进程链', () => {
  it('新增进程按 pid 判定；同 pid 但创建时间变化视为 PID 复用', () => {
    const previous = [proc(1, 0, 'a.exe', 100), proc(2, 1, 'b.exe', 200)];
    const current = [proc(1, 0, 'a.exe', 100), proc(2, 1, 'b.exe', 999), proc(3, 2, 'c.exe', 300)];
    expect(diffNewProcesses(previous, current).map((item) => item.pid)).toEqual([2, 3]);
    expect(diffNewProcesses(previous, previous)).toEqual([]);
    expect(diffNewProcesses([], current)).toHaveLength(3);
  });

  it('父进程链沿 ppid 向上，防循环、未知父进程中止在 unknown', () => {
    const processes = [proc(10, 5, 'child.exe'), proc(5, 3, 'parent.exe'), proc(3, 0, 'root.exe')];
    const chain = buildParentChain(processes[0]!, processes);
    expect(chain.map((entry) => entry.name)).toEqual(['parent.exe', 'root.exe']);
    expect(formatProcessChain(processes[0]!, chain)).toBe(
      'child.exe(10) <- parent.exe(5) <- root.exe(3)',
    );

    const cyclic = [proc(7, 8, 'a.exe'), proc(8, 7, 'b.exe')];
    expect(buildParentChain(cyclic[0]!, cyclic).map((entry) => entry.pid)).toEqual([8]);

    const orphan = [proc(20, 999, 'orphan.exe')];
    expect(buildParentChain(orphan[0]!, orphan)).toEqual([{ pid: 999, ppid: 0, name: 'unknown' }]);
  });

  it('父进程链包含 exe（若已知）并限制深度', () => {
    const processes: ProcessInfo[] = [];
    for (let index = 1; index <= 30; index += 1) {
      processes.push({
        pid: index,
        ppid: index - 1,
        name: `p${index}.exe`,
        ...(index % 5 === 0 ? { exe: `C:\\Apps\\p${index}.exe` } : {}),
      });
    }
    const chain = buildParentChain(processes[29]!, processes, 5);
    expect(chain).toHaveLength(5);
    expect(chain[0]).toMatchObject({ pid: 29, name: 'p29.exe' });
    expect(chain[4]).toMatchObject({ pid: 25, name: 'p25.exe', exe: 'C:\\Apps\\p25.exe' });
  });
});
