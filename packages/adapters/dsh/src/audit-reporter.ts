import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { AuditEvent } from '@boundary-manager/core';
import { localBoundaryBaseUrl, readBoundaryRuntime } from './local-env.js';

type AuditDraft = Omit<AuditEvent, 'seq' | 'prevHash' | 'hash'>;

export interface AuditReporterOptions {
  readonly dataDir: string;
  readonly fetchImpl?: typeof fetch;
  readonly spoolPath?: string;
  readonly onError?: (message: string) => void;
}

type PostResult = 'ok' | 'retry' | 'drop';

/**
 * 审计上报：优先 POST 到 bmd；失败时追加本地 spool，daemon 恢复后重放。
 * 上报在独立 promise 队列中串行执行，不阻塞工具调用热路径。
 */
export class AuditReporter {
  private readonly dataDir: string;
  private readonly fetchImpl: typeof fetch;
  private readonly onError: (message: string) => void;
  readonly spoolPath: string;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: AuditReporterOptions) {
    this.dataDir = options.dataDir;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.onError = options.onError ?? (() => {});
    this.spoolPath = options.spoolPath ?? join(options.dataDir, 'spool', 'shield-events.jsonl');
  }

  enqueue(draft: AuditDraft): void {
    this.queue = this.queue
      .then(() => this.deliver(draft))
      .catch((error: unknown) => {
        this.onError(
          `audit report failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
  }

  flush(): Promise<void> {
    return this.queue;
  }

  /** 重放 spool；失败时保留文件等待下次重试。 */
  replaySpool(): Promise<void> {
    this.queue = this.queue
      .then(() => this.replayNow())
      .catch((error: unknown) => {
        this.onError(
          `audit spool replay failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    return this.queue;
  }

  pendingSpoolCount(): number {
    if (!existsSync(this.spoolPath)) return 0;
    try {
      return readFileSync(this.spoolPath, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '').length;
    } catch {
      return 0;
    }
  }

  private async deliver(draft: AuditDraft): Promise<void> {
    const result = await this.postEvents([draft]);
    if (result === 'ok') return;
    if (result === 'drop') {
      this.onError(`audit event rejected by daemon and dropped: ${draft.id}`);
      return;
    }
    this.appendSpool([draft]);
  }

  private async postEvents(events: readonly AuditDraft[]): Promise<PostResult> {
    if (events.length === 0) return 'ok';
    const runtime = readBoundaryRuntime(this.dataDir);
    if (runtime === undefined) return 'retry';
    const url = `${localBoundaryBaseUrl(runtime.port)}/v1/audit/events`;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${runtime.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ events }),
      });
    } catch {
      return 'retry';
    }
    if (response.status === 401) return 'retry';
    if (response.ok) return 'ok';
    if (response.status >= 500 || response.status === 429) return 'retry';
    return 'drop';
  }

  private appendSpool(events: readonly AuditDraft[]): void {
    try {
      mkdirSync(dirname(this.spoolPath), { recursive: true });
      appendFileSync(
        this.spoolPath,
        `${events.map((event) => JSON.stringify(event)).join('\n')}\n`,
        'utf8',
      );
    } catch (error) {
      this.onError(
        `audit spool write failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async replayNow(): Promise<void> {
    if (!existsSync(this.spoolPath)) return;
    let lines: string[];
    try {
      lines = readFileSync(this.spoolPath, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '');
    } catch {
      return;
    }
    if (lines.length === 0) {
      try {
        rmSync(this.spoolPath, { force: true });
      } catch {
        // ignore
      }
      return;
    }
    const events: AuditDraft[] = [];
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as AuditDraft;
        if (
          typeof parsed === 'object' &&
          parsed !== null &&
          typeof parsed.id === 'string' &&
          typeof parsed.ts === 'string' &&
          typeof parsed.kind === 'string'
        ) {
          events.push(parsed);
        }
      } catch {
        // 跳过损坏行，避免 spool 永久卡住
      }
    }
    if (events.length === 0) {
      try {
        rmSync(this.spoolPath, { force: true });
      } catch {
        // ignore
      }
      return;
    }
    const chunkSize = 100;
    let consumed = 0;
    for (let offset = 0; offset < events.length; offset += chunkSize) {
      const chunk = events.slice(offset, offset + chunkSize);
      const result = await this.postEvents(chunk);
      if (result === 'retry') break;
      consumed += chunk.length;
    }
    if (consumed === 0) return;
    if (consumed >= events.length) {
      try {
        rmSync(this.spoolPath, { force: true });
      } catch {
        // ignore
      }
      return;
    }
    const remaining = events.slice(consumed);
    const temp = `${this.spoolPath}.${process.pid}.tmp`;
    try {
      writeFileSync(
        temp,
        `${remaining.map((event) => JSON.stringify(event)).join('\n')}\n`,
        'utf8',
      );
      renameSync(temp, this.spoolPath);
    } catch {
      try {
        rmSync(temp, { force: true });
      } catch {
        // ignore
      }
    }
  }
}
