#!/usr/bin/env node
import { startDaemon } from './host.js';

async function main(): Promise<void> {
  const envDataDir = process.env.BM_DATA_DIR;
  const handle = await startDaemon(
    envDataDir !== undefined && envDataDir.trim() !== '' ? { dataDir: envDataDir } : {},
  );
  console.log(`bmd listening on ${handle.baseUrl} (pid ${handle.pid}, data ${handle.dataDir})`);
  let stopping = false;
  const shutdown = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    try {
      await handle.stop();
      process.exit(0);
    } catch (error) {
      console.error(`bmd: 停止失败：${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  };
  process.once('SIGINT', () => {
    void shutdown();
  });
  process.once('SIGTERM', () => {
    void shutdown();
  });
}

await main().catch((error: unknown) => {
  console.error(`bmd: 启动失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
