import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // 沙箱环境禁止 fork 子进程（spawn EPERM）；threads 在线程内运行，无需子进程。
    pool: 'threads',
    include: ['packages/**/test/**/*.test.ts', 'apps/**/test/**/*.test.ts', 'tests/**/*.test.ts'],
    passWithNoTests: true,
  },
});
