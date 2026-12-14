import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type {
  ActionKind,
  AuditDecision,
  AuditEvent,
  AuditEventKind,
  AuditHuman,
  DecisionKind,
  NormalizedAction,
  ResourceType,
} from '@boundary-manager/core';
import {
  AUDIT_EVENT_KINDS,
  canonicalJson,
  GENESIS_PREV_HASH,
  hashAuditEvent,
} from '@boundary-manager/evidence';
import { openDaemonDb } from './db.js';
import { DaemonError } from './errors.js';

export type AuditEventDraft = Omit<AuditEvent, 'seq' | 'prevHash' | 'hash'>;

export interface AppendEventsResult {
  readonly appended: readonly AuditEvent[];
  readonly duplicates: readonly AuditEvent[];
}

export interface AuditQuery {
  readonly from?: string | number | Date;
  readonly to?: string | number | Date;
  readonly afterSeq?: number;
  readonly limit?: number;
  readonly sessionId?: string;
}

export type ChainBreakReason =
  | 'HASH_MISMATCH'
  | 'PREV_HASH_MISMATCH'
  | 'SEQ_GAP'
  | 'GENESIS_MISMATCH'
  | 'PREV_EVENT_MISSING'
  | 'ANCHOR_EVENT_MISSING'
  | 'ANCHOR_MISMATCH';

export interface ChainBreak {
  readonly seq?: number;
  readonly id?: string;
  readonly reason: ChainBreakReason;
  readonly message: string;
  readonly expected?: string;
  readonly actual?: string;
}

export interface AuditVerifyResult {
  readonly ok: boolean;
  readonly checkedEvents: number;
  readonly checkedAnchors: number;
  readonly firstSeq: number | null;
  readonly lastSeq: number | null;
  readonly firstBreak?: ChainBreak;
  readonly breaks: readonly ChainBreak[];
}

export interface AuditAnchor {
  readonly anchorId: number;
  readonly seq: number;
  readonly eventHash: string;
  readonly createdAt: string;
  readonly reason: string;
  readonly mirrorPath?: string;
}

export interface CreateAnchorOptions {
  readonly mirrorPath?: string;
  readonly now?: Date;
}

export interface EvidenceBundleRecord {
  readonly id: string;
  readonly range: { readonly from: string; readonly to: string };
  readonly path: string;
  readonly manifestHash: string;
  readonly generatedAt: string;
  readonly verifiedAt?: string | null;
}

export interface AuditStoreOptions {
  readonly readOnly?: boolean;
}

const ACTION_KINDS: readonly ActionKind[] = Object.freeze([
  'fs.read',
  'fs.write',
  'fs.edit',
  'fs.delete',
  'fs.exec',
  'net.request',
  'net.navigate',
  'app.launch',
  'app.attach',
  'secret.read',
  'secret.use',
  'release.publish',
  'auth.login',
  'unknown',
]);

const RESOURCE_TYPES: readonly ResourceType[] = Object.freeze([
  'path',
  'url',
  'process',
  'secret',
  'pkg',
]);

const DECISION_KINDS: readonly DecisionKind[] = Object.freeze([
  'pass',
  'deny',
  'interrupt',
  'ask',
  'mask',
  'quarantine',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(message: string): DaemonError {
  return new DaemonError('BM_INVALID_AUDIT_EVENT', message);
}

function sanitizeAction(value: unknown): NormalizedAction {
  if (!isRecord(value)) throw invalid('action 必须是对象');
  if (!ACTION_KINDS.includes(value.kind as ActionKind)) throw invalid('action.kind 非法');
  if (!Array.isArray(value.targets)) throw invalid('action.targets 必须是数组');
  const targets = value.targets.map((target, index) => {
    if (!isRecord(target)) throw invalid(`action.targets[${index}] 必须是对象`);
    if (!RESOURCE_TYPES.includes(target.type as ResourceType)) {
      throw invalid(`action.targets[${index}].type 非法`);
    }
    if (typeof target.value !== 'string')
      throw invalid(`action.targets[${index}].value 必须是字符串`);
    return { type: target.type as ResourceType, value: target.value };
  });
  if (value.confidence !== 'exact' && value.confidence !== 'inferred') {
    throw invalid('action.confidence 必须是 exact 或 inferred');
  }
  if (!isRecord(value.raw)) throw invalid('action.raw 必须是对象');
  if (typeof value.raw.tool !== 'string' || typeof value.raw.argsDigest !== 'string') {
    throw invalid('action.raw 需要 tool 与 argsDigest（不得包含原始参数）');
  }
  if (!isRecord(value.origin)) throw invalid('action.origin 必须是对象');
  if (typeof value.origin.sessionId !== 'string' || value.origin.sessionId === '') {
    throw invalid('action.origin.sessionId 缺失');
  }
  const origin: {
    sessionId: string;
    agentId?: string;
    turn?: number;
    cwd?: string;
  } = { sessionId: value.origin.sessionId };
  if (value.origin.agentId !== undefined) {
    if (typeof value.origin.agentId !== 'string') throw invalid('action.origin.agentId 非法');
    origin.agentId = value.origin.agentId;
  }
  if (value.origin.turn !== undefined) {
    if (typeof value.origin.turn !== 'number' || !Number.isFinite(value.origin.turn)) {
      throw invalid('action.origin.turn 非法');
    }
    origin.turn = value.origin.turn;
  }
  if (value.origin.cwd !== undefined) {
    if (typeof value.origin.cwd !== 'string') throw invalid('action.origin.cwd 非法');
    origin.cwd = value.origin.cwd;
  }
  return {
    kind: value.kind as ActionKind,
    targets,
    confidence: value.confidence,
    raw: { tool: value.raw.tool, argsDigest: value.raw.argsDigest },
    origin,
  };
}

function sanitizeDecision(value: unknown): AuditDecision {
  if (!isRecord(value)) throw invalid('decision 必须是对象');
  if (!DECISION_KINDS.includes(value.kind as DecisionKind)) throw invalid('decision.kind 非法');
  const decision: {
    kind: DecisionKind;
    ruleId?: string;
    reason?: string;
    latencyUs?: number;
  } = { kind: value.kind as DecisionKind };
  if (value.ruleId !== undefined) {
    if (typeof value.ruleId !== 'string') throw invalid('decision.ruleId 非法');
    decision.ruleId = value.ruleId;
  }
  if (value.reason !== undefined) {
    if (typeof value.reason !== 'string') throw invalid('decision.reason 非法');
    decision.reason = value.reason;
  }
  if (value.latencyUs !== undefined) {
    if (typeof value.latencyUs !== 'number' || !Number.isFinite(value.latencyUs)) {
      throw invalid('decision.latencyUs 非法');
    }
    decision.latencyUs = value.latencyUs;
  }
  return decision;
}

function sanitizeHuman(value: unknown): AuditHuman {
  if (!isRecord(value)) throw invalid('human 必须是对象');
  const human: { challengeId?: string; approvedBy?: 'totp' | 'confirm' } = {};
  if (value.challengeId !== undefined) {
    if (typeof value.challengeId !== 'string') throw invalid('human.challengeId 非法');
    human.challengeId = value.challengeId;
  }
  if (value.approvedBy !== undefined) {
    if (value.approvedBy !== 'totp' && value.approvedBy !== 'confirm') {
      throw invalid('human.approvedBy 必须是 totp 或 confirm');
    }
    human.approvedBy = value.approvedBy;
  }
  return human;
}

/**
 * 清洗并校验审计事件草稿：只保留 AuditEvent 契约字段，忽略多余字段
 * （seq/prevHash/hash 由守护进程分配；原始参数不得入库）。
 */
export function sanitizeAuditEventDraft(input: unknown): AuditEventDraft {
  if (!isRecord(input)) throw invalid('审计事件必须是对象');
  if (typeof input.id !== 'string' || input.id.trim() === '' || input.id.length > 512) {
    throw invalid('id 缺失、为空或过长');
  }
  if (typeof input.ts !== 'string') throw invalid('ts 必须是字符串');
  if (!Number.isFinite(Date.parse(input.ts))) throw invalid('ts 不是合法时间');
  if (!AUDIT_EVENT_KINDS.includes(input.kind as AuditEventKind)) {
    throw invalid('kind 必须是 decision|action|alert|admin|scan');
  }
  const draft: {
    id: string;
    ts: string;
    kind: AuditEventKind;
    action?: NormalizedAction;
    decision?: AuditDecision;
    human?: AuditHuman;
  } = { id: input.id, ts: input.ts, kind: input.kind as AuditEventKind };
  if (input.action !== undefined) draft.action = sanitizeAction(input.action);
  if (input.decision !== undefined) draft.decision = sanitizeDecision(input.decision);
  if (input.human !== undefined) draft.human = sanitizeHuman(input.human);
  return draft;
}

function draftBase(event: AuditEvent | AuditEventDraft): Record<string, unknown> {
  const base: Record<string, unknown> = {
    id: event.id,
    ts: event.ts,
    kind: event.kind,
  };
  if (event.action !== undefined) base.action = event.action;
  if (event.decision !== undefined) base.decision = event.decision;
  if (event.human !== undefined) base.human = event.human;
  return base;
}

function toMs(value: string | number | Date, field: string): number {
  const ms =
    value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(ms)) throw new DaemonError('BM_INVALID_ARGUMENT', `${field} 不是合法时间`);
  return ms;
}

type Row = Record<string, unknown>;

function rowToEvent(row: Row): AuditEvent {
  const event: Record<string, unknown> = {
    id: row.id,
    ts: row.ts,
    seq: row.seq,
    prevHash: row.prev_hash,
    kind: row.kind,
  };
  if (typeof row.action_json === 'string') event.action = JSON.parse(row.action_json);
  if (typeof row.decision_json === 'string') event.decision = JSON.parse(row.decision_json);
  if (typeof row.human_json === 'string') event.human = JSON.parse(row.human_json);
  event.hash = row.hash;
  return event as unknown as AuditEvent;
}

function rowToAnchor(row: Row): AuditAnchor {
  const anchor: {
    anchorId: number;
    seq: number;
    eventHash: string;
    createdAt: string;
    reason: string;
    mirrorPath?: string;
  } = {
    anchorId: Number(row.anchor_id),
    seq: Number(row.seq),
    eventHash: String(row.event_hash),
    createdAt: String(row.created_at),
    reason: String(row.reason),
  };
  if (typeof row.mirror_path === 'string') anchor.mirrorPath = row.mirror_path;
  return anchor;
}

/**
 * SQLite 审计存储：只提供追加与读取，不提供删除/编辑接口（AC-AU-2）。
 * 哈希链：hash = sha256(canonical(除 hash 外全部字段))，prevHash 指向上一条 hash。
 */
export class AuditStore {
  private readonly db: DatabaseSync;
  private readonly readOnly: boolean;
  private closed = false;

  constructor(dbPath: string, options: AuditStoreOptions = {}) {
    this.readOnly = options.readOnly === true;
    this.db = openDaemonDb(dbPath, { readOnly: this.readOnly });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  private assertOpen(): void {
    if (this.closed) throw new DaemonError('BM_DB_CLOSED', '审计数据库已关闭');
  }

  private assertWritable(): void {
    this.assertOpen();
    if (this.readOnly) throw new DaemonError('BM_DB_READ_ONLY', '只读连接不能写入审计链');
  }

  private lastRow(): Row | undefined {
    const row = this.db.prepare('SELECT * FROM audit_events ORDER BY seq DESC LIMIT 1').get() as
      Row | undefined;
    return row;
  }

  private existingById(id: string): AuditEvent | undefined {
    const row = this.db.prepare('SELECT * FROM audit_events WHERE id = ?').get(id) as
      Row | undefined;
    return row === undefined ? undefined : rowToEvent(row);
  }

  private prepareInsert(draft: AuditEventDraft, seq: number, prevHash: string): AuditEvent {
    const base: Record<string, unknown> = {
      id: draft.id,
      ts: draft.ts,
      seq,
      prevHash,
      kind: draft.kind,
    };
    if (draft.action !== undefined) base.action = draft.action;
    if (draft.decision !== undefined) base.decision = draft.decision;
    if (draft.human !== undefined) base.human = draft.human;
    const hash = hashAuditEvent(base as unknown as Omit<AuditEvent, 'hash'>);
    const event = { ...base, hash } as unknown as AuditEvent;
    const tsMs = Date.parse(draft.ts);
    this.db
      .prepare(
        `INSERT INTO audit_events
          (seq, id, ts, ts_ms, prev_hash, kind, action_json, decision_json, human_json, hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        seq,
        draft.id,
        draft.ts,
        tsMs,
        prevHash,
        draft.kind,
        draft.action === undefined ? null : JSON.stringify(draft.action),
        draft.decision === undefined ? null : JSON.stringify(draft.decision),
        draft.human === undefined ? null : JSON.stringify(draft.human),
        hash,
      );
    return event;
  }

  /** 追加单条事件（重复 id 且内容一致时幂等返回已有事件；内容冲突则报错）。 */
  appendEvent(draft: AuditEventDraft): AuditEvent {
    this.assertWritable();
    const safe = sanitizeAuditEventDraft(draft);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.existingById(safe.id);
      if (existing !== undefined) {
        if (canonicalJson(draftBase(existing)) !== canonicalJson(draftBase(safe))) {
          throw new DaemonError(
            'BM_AUDIT_DUPLICATE_CONFLICT',
            `事件 id 已存在且内容不一致：${safe.id}`,
          );
        }
        this.db.exec('COMMIT');
        return existing;
      }
      const last = this.lastRow();
      const seq = last === undefined ? 1 : Number(last.seq) + 1;
      const prevHash = last === undefined ? GENESIS_PREV_HASH : String(last.hash);
      const event = this.prepareInsert(safe, seq, prevHash);
      this.db.exec('COMMIT');
      return event;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // 事务可能已因错误自动回滚
      }
      throw error;
    }
  }

  /** 批量追加（单事务；重复 id 幂等；内容冲突整体回滚）。 */
  appendEvents(drafts: readonly AuditEventDraft[]): AppendEventsResult {
    this.assertWritable();
    const safeDrafts = drafts.map((draft) => sanitizeAuditEventDraft(draft));
    const appended: AuditEvent[] = [];
    const duplicates: AuditEvent[] = [];
    this.db.exec('BEGIN IMMEDIATE');
    try {
      let last = this.lastRow();
      const seenInBatch = new Map<string, AuditEvent>();
      for (const draft of safeDrafts) {
        const existing = this.existingById(draft.id) ?? seenInBatch.get(draft.id);
        if (existing !== undefined) {
          if (canonicalJson(draftBase(existing)) !== canonicalJson(draftBase(draft))) {
            throw new DaemonError(
              'BM_AUDIT_DUPLICATE_CONFLICT',
              `事件 id 已存在且内容不一致：${draft.id}`,
            );
          }
          duplicates.push(existing);
          continue;
        }
        const seq = last === undefined ? 1 : Number(last.seq) + 1;
        const prevHash = last === undefined ? GENESIS_PREV_HASH : String(last.hash);
        const event = this.prepareInsert(draft, seq, prevHash);
        appended.push(event);
        seenInBatch.set(event.id, event);
        last = {
          seq: event.seq,
          hash: event.hash,
        };
      }
      this.db.exec('COMMIT');
      return { appended, duplicates };
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw error;
    }
  }

  getEvent(seq: number): AuditEvent | undefined {
    this.assertOpen();
    const row = this.db.prepare('SELECT * FROM audit_events WHERE seq = ?').get(seq) as
      Row | undefined;
    return row === undefined ? undefined : rowToEvent(row);
  }

  getEventById(id: string): AuditEvent | undefined {
    this.assertOpen();
    return this.existingById(id);
  }

  lastEvent(): AuditEvent | undefined {
    this.assertOpen();
    const row = this.lastRow();
    return row === undefined ? undefined : rowToEvent(row);
  }

  count(): number {
    this.assertOpen();
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM audit_events').get() as Row;
    return Number(row.count);
  }

  listEvents(query: AuditQuery = {}): AuditEvent[] {
    this.assertOpen();
    if (query.afterSeq !== undefined && (!Number.isInteger(query.afterSeq) || query.afterSeq < 0)) {
      throw new DaemonError('BM_INVALID_ARGUMENT', 'afterSeq 必须是非负整数');
    }
    if (
      query.limit !== undefined &&
      (!Number.isInteger(query.limit) || query.limit < 0 || query.limit > 100000)
    ) {
      throw new DaemonError('BM_INVALID_ARGUMENT', 'limit 非法');
    }
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (query.from !== undefined) {
      clauses.push('ts_ms >= ?');
      params.push(toMs(query.from, 'from'));
    }
    if (query.to !== undefined) {
      clauses.push('ts_ms <= ?');
      params.push(toMs(query.to, 'to'));
    }
    if (query.afterSeq !== undefined) {
      clauses.push('seq > ?');
      params.push(query.afterSeq);
    }
    let sql = 'SELECT * FROM audit_events';
    if (clauses.length > 0) sql += ` WHERE ${clauses.join(' AND ')}`;
    sql += ' ORDER BY seq ASC';
    if (query.limit !== undefined) {
      sql += ' LIMIT ?';
      params.push(query.limit);
    }
    const rows = this.db.prepare(sql).all(...params) as Row[];
    const events = rows.map(rowToEvent);
    if (query.sessionId === undefined) return events;
    return events.filter((event) => event.action?.origin.sessionId === query.sessionId);
  }

  tailEvents(limit: number): AuditEvent[] {
    this.assertOpen();
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new DaemonError('BM_INVALID_ARGUMENT', 'limit 必须是正整数');
    }
    const rows = this.db
      .prepare(
        'SELECT * FROM (SELECT * FROM audit_events ORDER BY seq DESC LIMIT ?) ORDER BY seq ASC',
      )
      .all(limit) as Row[];
    return rows.map(rowToEvent);
  }

  /**
   * 取时间范围内的完整连续链段：先找范围内最小/最大 seq，再取该 seq 区间的全部事件。
   * 这样 events.jsonl 的哈希链始终连续可重算（即使时间戳与 seq 顺序不完全一致）。
   */
  listContiguousEventsInRange(
    from: string | number | Date,
    to: string | number | Date,
  ): AuditEvent[] {
    this.assertOpen();
    const fromMs = toMs(from, 'from');
    const toMsValue = toMs(to, 'to');
    if (fromMs > toMsValue) throw new DaemonError('BM_INVALID_ARGUMENT', 'from 不能晚于 to');
    const bounds = this.db
      .prepare(
        'SELECT MIN(seq) AS min_seq, MAX(seq) AS max_seq FROM audit_events WHERE ts_ms BETWEEN ? AND ?',
      )
      .get(fromMs, toMsValue) as Row | undefined;
    if (bounds === undefined || bounds.min_seq === null || bounds.max_seq === null) return [];
    const rows = this.db
      .prepare('SELECT * FROM audit_events WHERE seq BETWEEN ? AND ? ORDER BY seq ASC')
      .all(Number(bounds.min_seq), Number(bounds.max_seq)) as Row[];
    return rows.map(rowToEvent);
  }

  /**
   * 校验哈希链与锚点。since 指定起始时间时从第一条 >= since 的事件开始，
   * 并以其前驱校验链接。返回首个断点（firstBreak）与全部断点。
   */
  verifyChain(options: { since?: string | number | Date } = {}): AuditVerifyResult {
    this.assertOpen();
    const rows = this.db.prepare('SELECT * FROM audit_events ORDER BY seq ASC').all() as Row[];
    const events = rows.map(rowToEvent);
    const breaks: ChainBreak[] = [];
    const addBreak = (item: ChainBreak): void => {
      breaks.push(item);
    };
    let startIndex = 0;
    if (options.since !== undefined) {
      const sinceMs = toMs(options.since, 'since');
      startIndex = events.findIndex((event) => Date.parse(event.ts) >= sinceMs);
      if (startIndex === -1) {
        const anchors = this.verifyAnchors(events, addBreak);
        return {
          ok: breaks.length === 0,
          checkedEvents: 0,
          checkedAnchors: anchors,
          firstSeq: null,
          lastSeq: null,
          ...(breaks[0] === undefined ? {} : { firstBreak: breaks[0] }),
          breaks,
        };
      }
    }
    const predecessor = startIndex > 0 ? events[startIndex - 1] : undefined;
    let previous: AuditEvent | undefined = predecessor;
    let firstSeq: number | null = null;
    let lastSeq: number | null = null;
    let checkedEvents = 0;
    for (let index = startIndex; index < events.length; index += 1) {
      const event = events[index];
      if (event === undefined) continue;
      const recomputed = hashAuditEvent(event);
      if (event.hash !== recomputed) {
        addBreak({
          seq: event.seq,
          id: event.id,
          reason: 'HASH_MISMATCH',
          message: `seq ${event.seq} 事件哈希与内容不一致`,
          expected: recomputed,
          actual: event.hash,
        });
      }
      let expectedPrevSeq: number;
      if (previous === undefined) {
        expectedPrevSeq = 1;
        if (event.seq !== 1) {
          addBreak({
            seq: event.seq,
            id: event.id,
            reason: 'SEQ_GAP',
            message: `链首缺失：第一条事件 seq=${event.seq}（期望 1）`,
          });
        }
        if (event.prevHash !== GENESIS_PREV_HASH) {
          addBreak({
            seq: event.seq,
            id: event.id,
            reason: 'GENESIS_MISMATCH',
            message: 'seq=1 的 prevHash 不是创世值',
            expected: GENESIS_PREV_HASH,
            actual: event.prevHash,
          });
        }
      } else {
        expectedPrevSeq = previous.seq + 1;
        if (event.seq !== expectedPrevSeq) {
          addBreak({
            seq: event.seq,
            id: event.id,
            reason: 'SEQ_GAP',
            message: `seq 不连续：上一条为 ${previous.seq}，当前为 ${event.seq}`,
          });
        }
        if (event.prevHash !== previous.hash) {
          addBreak({
            seq: event.seq,
            id: event.id,
            reason: 'PREV_HASH_MISMATCH',
            message: `seq ${event.seq} 的 prevHash 与前一条事件哈希不一致`,
            expected: previous.hash,
            actual: event.prevHash,
          });
        }
      }
      if (firstSeq === null) firstSeq = event.seq;
      lastSeq = event.seq;
      checkedEvents += 1;
      previous = event;
    }
    const checkedAnchors = this.verifyAnchors(events, addBreak);
    return {
      ok: breaks.length === 0,
      checkedEvents,
      checkedAnchors,
      firstSeq,
      lastSeq,
      ...(breaks[0] === undefined ? {} : { firstBreak: breaks[0] }),
      breaks,
    };
  }

  private verifyAnchors(
    events: readonly AuditEvent[],
    addBreak: (item: ChainBreak) => void,
  ): number {
    const anchors = this.listAnchors();
    const bySeq = new Map<number, AuditEvent>();
    for (const event of events) bySeq.set(event.seq, event);
    for (const anchor of anchors) {
      if (anchor.seq === 0) {
        if (anchor.eventHash !== GENESIS_PREV_HASH) {
          addBreak({
            seq: 0,
            reason: 'ANCHOR_MISMATCH',
            message: 'seq=0 的创世锚点哈希非法',
            expected: GENESIS_PREV_HASH,
            actual: anchor.eventHash,
          });
        }
        continue;
      }
      const event = bySeq.get(anchor.seq);
      if (event === undefined) {
        addBreak({
          seq: anchor.seq,
          reason: 'ANCHOR_EVENT_MISSING',
          message: `锚点引用的 seq ${anchor.seq} 事件不存在（可能被删除/回滚）`,
          expected: anchor.eventHash,
        });
        continue;
      }
      if (event.hash !== anchor.eventHash) {
        addBreak({
          seq: anchor.seq,
          id: event.id,
          reason: 'ANCHOR_MISMATCH',
          message: `seq ${anchor.seq} 的事件哈希与本地锚点不一致`,
          expected: anchor.eventHash,
          actual: event.hash,
        });
      }
    }
    return anchors.length;
  }

  /** 生成链头锚点（写入本地 SQLite，可选追加到第二位置 mirror 文件）。 */
  createAnchor(reason = 'manual', options: CreateAnchorOptions = {}): AuditAnchor {
    this.assertWritable();
    const last = this.lastEvent();
    const seq = last?.seq ?? 0;
    const eventHash = last?.hash ?? GENESIS_PREV_HASH;
    const createdAt = (options.now ?? new Date()).toISOString();
    const info = this.db
      .prepare(
        'INSERT INTO audit_anchors (seq, event_hash, created_at, reason, mirror_path) VALUES (?, ?, ?, ?, ?)',
      )
      .run(seq, eventHash, createdAt, reason, options.mirrorPath ?? null);
    const anchorId = Number(info.lastInsertRowid);
    if (options.mirrorPath !== undefined) {
      mkdirSync(dirname(options.mirrorPath), { recursive: true });
      const line = JSON.stringify({
        formatVersion: 1,
        anchorId,
        seq,
        eventHash,
        createdAt,
        reason,
      });
      appendFileSync(options.mirrorPath, `${line}\n`, 'utf8');
    }
    return {
      anchorId,
      seq,
      eventHash,
      createdAt,
      reason,
      ...(options.mirrorPath === undefined ? {} : { mirrorPath: options.mirrorPath }),
    };
  }

  listAnchors(): AuditAnchor[] {
    this.assertOpen();
    const rows = this.db
      .prepare('SELECT * FROM audit_anchors ORDER BY anchor_id ASC')
      .all() as Row[];
    return rows.map(rowToAnchor);
  }

  recordEvidenceBundle(record: EvidenceBundleRecord): void {
    this.assertWritable();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO evidence_bundles
          (id, range_from, range_to, path, manifest_hash, generated_at, verified_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.range.from,
        record.range.to,
        record.path,
        record.manifestHash,
        record.generatedAt,
        record.verifiedAt ?? null,
      );
  }

  listEvidenceBundles(): EvidenceBundleRecord[] {
    this.assertOpen();
    const rows = this.db
      .prepare('SELECT * FROM evidence_bundles ORDER BY generated_at ASC, id ASC')
      .all() as Row[];
    return rows.map((row) => ({
      id: String(row.id),
      range: { from: String(row.range_from), to: String(row.range_to) },
      path: String(row.path),
      manifestHash: String(row.manifest_hash),
      generatedAt: String(row.generated_at),
      verifiedAt:
        row.verified_at === null || row.verified_at === undefined ? null : String(row.verified_at),
    }));
  }
}
