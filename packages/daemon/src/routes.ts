import { PRODUCT_NAME, PROTOCOL_VERSION, type AuditEvent } from '@boundary-manager/core';
import { PolicyConfigError, type PolicyConfigInput } from '@boundary-manager/policy';
import { sanitizeAuditEventDraft, type AuditStore } from './audit-store.js';
import { DaemonError, HttpError } from './errors.js';
import type { Router } from './router.js';
import type { SnapshotService } from './snapshots.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(message: string): HttpError {
  return new HttpError(400, 'BM_INVALID_REQUEST', message);
}

function summarizeEvent(event: AuditEvent): { id: string; seq: number; hash: string } {
  return { id: event.id, seq: event.seq, hash: event.hash };
}

export interface BuiltinRouteInfo {
  readonly pid: number;
  readonly startedAt: string;
}

/**
 * 内建路由（仅审计 + 策略下发；无删除/编辑审计事件的接口 —— AC-AU-2）：
 *   GET  /v1/health
 *   GET  /v1/policy/snapshot
 *   POST /v1/policy/snapshot
 *   GET  /v1/audit/events
 *   POST /v1/audit/events
 */
export function registerBuiltinRoutes(
  router: Router,
  audit: AuditStore,
  snapshots: SnapshotService,
  info: BuiltinRouteInfo,
): void {
  router.add({
    method: 'GET',
    path: '/v1/health',
    handler: () => ({
      body: {
        ok: true,
        product: PRODUCT_NAME,
        protocolVersion: PROTOCOL_VERSION,
        pid: info.pid,
        startedAt: info.startedAt,
      },
    }),
  });

  router.add({
    method: 'GET',
    path: '/v1/policy/snapshot',
    handler: () => {
      const snapshot = snapshots.getActive();
      if (snapshot === undefined) {
        throw new HttpError(404, 'BM_NO_SNAPSHOT', '当前没有可用的策略快照');
      }
      return { body: snapshot };
    },
  });

  router.add({
    method: 'POST',
    path: '/v1/policy/snapshot',
    handler: (req) => {
      if (!isRecord(req.body)) throw invalid('请求体必须是 JSON 对象');
      const body = req.body;
      if (!Array.isArray(body.rules)) throw invalid('rules 必须是数组');
      if (body.defaults !== undefined && !isRecord(body.defaults)) {
        throw invalid('defaults 必须是对象');
      }
      let ttlMs: number | undefined;
      if (body.ttlSeconds !== undefined) {
        if (
          typeof body.ttlSeconds !== 'number' ||
          !Number.isFinite(body.ttlSeconds) ||
          body.ttlSeconds <= 0
        ) {
          throw invalid('ttlSeconds 必须是正数');
        }
        ttlMs = Math.round(body.ttlSeconds * 1000);
      }
      const input: PolicyConfigInput = {
        rules: body.rules as PolicyConfigInput['rules'],
        ...(body.defaults === undefined
          ? {}
          : { defaults: body.defaults as PolicyConfigInput['defaults'] }),
      };
      try {
        const snapshot = snapshots.issue(input, ttlMs === undefined ? {} : { ttlMs });
        return { status: 201, body: snapshot };
      } catch (error) {
        if (error instanceof PolicyConfigError) {
          throw new HttpError(400, error.code, error.message);
        }
        if (error instanceof DaemonError) {
          if (error.code === 'BM_SNAPSHOT_VERSION_CONFLICT') {
            throw new HttpError(409, error.code, error.message);
          }
          if (error.code === 'BM_INVALID_ARGUMENT') {
            throw new HttpError(400, error.code, error.message);
          }
        }
        throw error;
      }
    },
  });

  router.add({
    method: 'GET',
    path: '/v1/audit/events',
    handler: (req) => {
      const afterSeqRaw = req.query.get('afterSeq');
      const limitRaw = req.query.get('limit');
      let afterSeq: number | undefined;
      if (afterSeqRaw !== null) {
        if (!/^\d+$/.test(afterSeqRaw)) throw invalid('afterSeq 必须是非负整数');
        afterSeq = Number(afterSeqRaw);
      }
      let limit = 100;
      if (limitRaw !== null) {
        if (!/^\d+$/.test(limitRaw)) throw invalid('limit 必须是正整数');
        limit = Number(limitRaw);
        if (limit < 1 || limit > 1000) throw invalid('limit 必须在 1..1000 之间');
      }
      const events = audit.listEvents({
        ...(afterSeq === undefined ? {} : { afterSeq }),
        limit,
      });
      return {
        body: {
          events,
          count: events.length,
          lastSeq: events.length === 0 ? null : events[events.length - 1]?.seq,
        },
      };
    },
  });

  router.add({
    method: 'POST',
    path: '/v1/audit/events',
    handler: (req) => {
      let rawEvents: unknown;
      if (Array.isArray(req.body)) {
        rawEvents = req.body;
      } else if (isRecord(req.body) && Array.isArray(req.body.events)) {
        rawEvents = req.body.events;
      } else {
        throw invalid('请求体需为 { events: [...] } 或事件数组');
      }
      const rawList = rawEvents as unknown[];
      let drafts: ReturnType<typeof sanitizeAuditEventDraft>[];
      try {
        drafts = rawList.map((raw) => sanitizeAuditEventDraft(raw));
      } catch (error) {
        if (error instanceof DaemonError) {
          throw new HttpError(400, error.code, error.message);
        }
        throw error;
      }
      try {
        const result = audit.appendEvents(drafts);
        return {
          status: result.appended.length > 0 ? 201 : 200,
          body: {
            accepted: result.appended.length + result.duplicates.length,
            appended: result.appended.map((event) => summarizeEvent(event)),
            duplicates: result.duplicates.map((event) => summarizeEvent(event)),
          },
        };
      } catch (error) {
        if (error instanceof DaemonError) {
          if (error.code === 'BM_AUDIT_DUPLICATE_CONFLICT') {
            throw new HttpError(409, error.code, error.message);
          }
          if (error.code === 'BM_INVALID_AUDIT_EVENT') {
            throw new HttpError(400, error.code, error.message);
          }
        }
        throw error;
      }
    },
  });
}
