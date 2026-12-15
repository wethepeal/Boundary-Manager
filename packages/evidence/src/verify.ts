import { existsSync, readdirSync, readFileSync, statSync, type Dirent } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AuditEvent, EvidenceFileEntry } from '@boundary-manager/core';
import {
  AUDIT_EVENT_KINDS,
  buildChainFile,
  canonicalAuditEventLine,
  GENESIS_PREV_HASH,
  hashAuditEvent,
} from './chain.js';
import { EvidenceError, validateDeclaration } from './declaration.js';
import { sha256Tagged } from './hash.js';
import {
  publicKeysEqual,
  verifyManifestBytes,
  fingerprintPublicKey,
  type EvidenceSignatureFile,
} from './signature.js';
import {
  EVIDENCE_CONTENT_FILES,
  EVIDENCE_FILES,
  EVIDENCE_FORMAT_VERSION,
  type EvidenceManifestDocument,
} from './build.js';

export interface EvidenceVerifyIssue {
  readonly code: string;
  readonly message: string;
  readonly file?: string;
  readonly path?: string;
  readonly seq?: number;
  readonly eventId?: string;
  readonly line?: number;
}

export interface EvidenceFirstBadEvent {
  readonly code: string;
  readonly seq?: number;
  readonly id?: string;
  readonly line?: number;
  readonly message?: string;
}

export interface EvidenceVerifyResult {
  readonly ok: boolean;
  readonly dir: string;
  readonly issues: readonly EvidenceVerifyIssue[];
  readonly checkedFiles: number;
  readonly eventCount: number;
  readonly firstBadEvent?: EvidenceFirstBadEvent;
  readonly range?: { readonly from: string; readonly to: string };
  readonly manifestSha256?: string;
  /** declaration.json 的空洞检查摘要（便于离线审核报告直接引用）。 */
  readonly declaration?: EvidenceDeclarationSummary;
}

export interface EvidenceDeclarationSummary {
  readonly protectionMode?: string;
  readonly platform?: string;
  readonly adapterVersion?: string;
  readonly rulesVersion?: number;
  readonly knownGaps: readonly string[];
  readonly execAllowlistCount: number;
  readonly shellAllowlistEntries: number;
}

export interface EvidenceVerifyOptions {
  /** 期望的签名公钥（PEM）；提供时必须与包内公钥一致。 */
  readonly trustedPublicKeyPem?: string;
}

export interface EvidenceOverlapCheck {
  readonly a: string;
  readonly b: string;
  readonly rangesOverlap: boolean;
  readonly commonSeqCount: number;
  readonly ok: boolean;
  readonly issues: readonly EvidenceVerifyIssue[];
}

export interface EvidenceBundlesVerifyResult {
  readonly ok: boolean;
  readonly bundles: readonly { readonly dir: string; readonly result: EvidenceVerifyResult }[];
  readonly overlaps: readonly EvidenceOverlapCheck[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseTimeMs(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

function isSafeRelativePath(value: string): boolean {
  if (value === '' || value.startsWith('/') || value.includes('\\')) return false;
  return value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

function listFilesRecursive(root: string): string[] {
  const out: string[] = [];
  const walk = (relative: string): void => {
    const absolute = relative === '' ? root : join(root, relative);
    let entries: Dirent[];
    try {
      entries = readdirSync(absolute, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const childRelative = relative === '' ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(childRelative);
      } else {
        out.push(childRelative);
      }
    }
  };
  walk('');
  return out;
}

function readBuffer(root: string, relative: string): Buffer | undefined {
  try {
    return readFileSync(join(root, relative));
  } catch {
    return undefined;
  }
}

function parseJson(text: string): { value?: unknown; error?: string } {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function validateAuditEventShape(value: unknown): string | undefined {
  if (!isRecord(value)) return '事件不是 JSON 对象';
  if (typeof value.id !== 'string' || value.id === '') return 'id 缺失或为空';
  if (typeof value.ts !== 'string' || parseTimeMs(value.ts) === undefined) return 'ts 非法';
  if (typeof value.seq !== 'number' || !Number.isInteger(value.seq) || value.seq < 1) {
    return 'seq 非法';
  }
  if (typeof value.prevHash !== 'string' || value.prevHash === '') return 'prevHash 缺失';
  if (
    typeof value.kind !== 'string' ||
    !AUDIT_EVENT_KINDS.includes(value.kind as AuditEvent['kind'])
  ) {
    return 'kind 非法';
  }
  if (typeof value.hash !== 'string' || value.hash === '') return 'hash 缺失';
  for (const field of ['action', 'decision', 'human'] as const) {
    if (value[field] !== undefined && !isRecord(value[field])) return `${field} 不是对象`;
  }
  return undefined;
}

interface BundleInspection {
  readonly result: EvidenceVerifyResult;
  readonly manifest?: EvidenceManifestDocument;
  readonly range?: { readonly from: string; readonly to: string };
  readonly events: readonly AuditEvent[];
}

function inspectBundle(dir: string, options: EvidenceVerifyOptions): BundleInspection {
  const issues: EvidenceVerifyIssue[] = [];
  let firstBadEvent: EvidenceFirstBadEvent | undefined;
  let checkedFiles = 0;
  let parsedEvents: AuditEvent[] = [];
  let manifestForOverlap: EvidenceManifestDocument | undefined;
  let manifestRange: { from: string; to: string } | undefined;
  let manifestSha256: string | undefined;

  const resolved = resolve(dir);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    issues.push({
      code: 'EVIDENCE_DIR_MISSING',
      message: `证据包目录不存在或不是目录：${resolved}`,
    });
    return {
      result: {
        ok: false,
        dir,
        issues,
        checkedFiles: 0,
        eventCount: 0,
      },
      events: [],
    };
  }

  const actualFiles = listFilesRecursive(resolved);
  const actualSet = new Set(actualFiles);

  const recordEventIssue = (issue: EvidenceVerifyIssue): void => {
    issues.push(issue);
    if (firstBadEvent === undefined) {
      firstBadEvent = {
        code: issue.code,
        ...(issue.seq === undefined ? {} : { seq: issue.seq }),
        ...(issue.eventId === undefined ? {} : { id: issue.eventId }),
        ...(issue.line === undefined ? {} : { line: issue.line }),
        ...(issue.message === undefined ? {} : { message: issue.message }),
      };
    }
  };

  // ---- manifest.json ----
  const manifestBuffer = readBuffer(resolved, EVIDENCE_FILES.manifest);
  if (manifestBuffer === undefined) {
    issues.push({
      code: 'EVIDENCE_FILE_MISSING',
      file: EVIDENCE_FILES.manifest,
      message: '缺少 manifest.json',
    });
  }
  let listedFiles: EvidenceFileEntry[] = [];
  let manifestRecord: Record<string, unknown> | undefined;
  if (manifestBuffer !== undefined) {
    manifestSha256 = sha256Tagged(manifestBuffer);
    const parsed = parseJson(manifestBuffer.toString('utf8'));
    if (parsed.error !== undefined) {
      issues.push({
        code: 'MANIFEST_INVALID_JSON',
        file: EVIDENCE_FILES.manifest,
        message: `manifest.json 不是合法 JSON：${parsed.error}`,
      });
    } else if (!isRecord(parsed.value)) {
      issues.push({
        code: 'MANIFEST_INVALID',
        file: EVIDENCE_FILES.manifest,
        message: 'manifest.json 必须是 JSON 对象',
      });
    } else {
      manifestRecord = parsed.value;
    }
  }

  if (manifestRecord !== undefined) {
    const manifest = manifestRecord;
    if (manifest.formatVersion !== EVIDENCE_FORMAT_VERSION) {
      issues.push({
        code: 'MANIFEST_INVALID',
        file: EVIDENCE_FILES.manifest,
        path: 'formatVersion',
        message: 'manifest.formatVersion 必须为 1',
      });
    }
    if (typeof manifest.generatorVersion !== 'string' || manifest.generatorVersion.trim() === '') {
      issues.push({
        code: 'MANIFEST_INVALID',
        file: EVIDENCE_FILES.manifest,
        path: 'generatorVersion',
        message: 'generatorVersion 缺失或为空',
      });
    }
    if (parseTimeMs(manifest.createdAt) === undefined) {
      issues.push({
        code: 'MANIFEST_INVALID',
        file: EVIDENCE_FILES.manifest,
        path: 'createdAt',
        message: 'createdAt 缺失或不是合法时间',
      });
    }
    if (isRecord(manifest.range)) {
      const fromMs = parseTimeMs(manifest.range.from);
      const toMs = parseTimeMs(manifest.range.to);
      if (fromMs === undefined || toMs === undefined) {
        issues.push({
          code: 'MANIFEST_RANGE_INVALID',
          file: EVIDENCE_FILES.manifest,
          path: 'range',
          message: 'range.from / range.to 不是合法时间',
        });
      } else if (fromMs > toMs) {
        issues.push({
          code: 'MANIFEST_RANGE_INVALID',
          file: EVIDENCE_FILES.manifest,
          path: 'range',
          message: 'range.from 不能晚于 range.to',
        });
      } else {
        manifestRange = {
          from: manifest.range.from as string,
          to: manifest.range.to as string,
        };
      }
    } else {
      issues.push({
        code: 'MANIFEST_RANGE_INVALID',
        file: EVIDENCE_FILES.manifest,
        path: 'range',
        message: 'range 缺失或不是对象',
      });
    }
    if (
      typeof manifest.deviceFingerprint !== 'string' ||
      !/^sha256:[0-9a-f]{64}$/.test(manifest.deviceFingerprint)
    ) {
      issues.push({
        code: 'MANIFEST_DEVICE_FINGERPRINT_INVALID',
        file: EVIDENCE_FILES.manifest,
        path: 'deviceFingerprint',
        message: 'deviceFingerprint 缺失或格式非法',
      });
    }
    if (
      manifest.sessionId !== undefined &&
      (typeof manifest.sessionId !== 'string' || manifest.sessionId.trim() === '')
    ) {
      issues.push({
        code: 'MANIFEST_INVALID',
        file: EVIDENCE_FILES.manifest,
        path: 'sessionId',
        message: 'sessionId 若存在必须是非空字符串',
      });
    }
    if (!Array.isArray(manifest.files)) {
      issues.push({
        code: 'MANIFEST_FILES_INVALID',
        file: EVIDENCE_FILES.manifest,
        path: 'files',
        message: 'files 缺失或不是数组',
      });
    } else {
      const seenPaths = new Set<string>();
      manifest.files.forEach((rawEntry: unknown, index: number) => {
        if (!isRecord(rawEntry)) {
          issues.push({
            code: 'MANIFEST_FILES_INVALID',
            file: EVIDENCE_FILES.manifest,
            path: `files[${index}]`,
            message: '文件条目必须是对象',
          });
          return;
        }
        const entryPath = rawEntry.path;
        const entryHash = rawEntry.sha256;
        let entryValid = true;
        if (typeof entryPath !== 'string' || !isSafeRelativePath(entryPath)) {
          issues.push({
            code: 'MANIFEST_FILES_INVALID',
            file: EVIDENCE_FILES.manifest,
            path: `files[${index}].path`,
            message: '文件路径非法（必须为安全的相对路径）',
          });
          entryValid = false;
        }
        if (typeof entryHash !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(entryHash)) {
          issues.push({
            code: 'MANIFEST_FILES_INVALID',
            file: EVIDENCE_FILES.manifest,
            path: `files[${index}].sha256`,
            message: 'sha256 缺失或格式非法',
          });
          entryValid = false;
        }
        if (!entryValid) return;
        const path = entryPath as string;
        if (seenPaths.has(path)) {
          issues.push({
            code: 'MANIFEST_FILES_INVALID',
            file: EVIDENCE_FILES.manifest,
            path: `files[${index}].path`,
            message: `文件条目重复：${path}`,
          });
          return;
        }
        seenPaths.add(path);
        if (path === EVIDENCE_FILES.manifest || path === EVIDENCE_FILES.signature) {
          issues.push({
            code: 'MANIFEST_FILES_INVALID',
            file: EVIDENCE_FILES.manifest,
            path: `files[${index}].path`,
            message: `manifest.files 不得列出 ${path}`,
          });
          return;
        }
        listedFiles.push({ path, sha256: entryHash as string });
      });
    }
    manifestForOverlap = manifest as unknown as EvidenceManifestDocument;
  }

  // ---- SIGNATURE ----
  const signatureBuffer = readBuffer(resolved, EVIDENCE_FILES.signature);
  if (signatureBuffer === undefined) {
    issues.push({
      code: 'EVIDENCE_FILE_MISSING',
      file: EVIDENCE_FILES.signature,
      message: '缺少 SIGNATURE',
    });
  } else {
    const parsed = parseJson(signatureBuffer.toString('utf8'));
    if (parsed.error !== undefined || !isRecord(parsed.value)) {
      issues.push({
        code: 'SIGNATURE_INVALID',
        file: EVIDENCE_FILES.signature,
        message: 'SIGNATURE 不是合法 JSON 对象',
      });
    } else {
      const sig = parsed.value;
      const shapeOk =
        sig.formatVersion === 1 &&
        sig.algorithm === 'ed25519' &&
        sig.signedFile === EVIDENCE_FILES.manifest &&
        typeof sig.publicKeyPem === 'string' &&
        typeof sig.signature === 'string' &&
        typeof sig.manifestSha256 === 'string';
      if (!shapeOk) {
        issues.push({
          code: 'SIGNATURE_INVALID',
          file: EVIDENCE_FILES.signature,
          message: 'SIGNATURE 字段不完整或算法不是 ed25519/manifest.json',
        });
      } else {
        const signatureFile = sig as unknown as EvidenceSignatureFile;
        if (manifestBuffer !== undefined) {
          const actualManifestHash = sha256Tagged(manifestBuffer);
          if (signatureFile.manifestSha256 !== actualManifestHash) {
            issues.push({
              code: 'SIGNATURE_MANIFEST_HASH_MISMATCH',
              file: EVIDENCE_FILES.signature,
              message: `manifestSha256 与 manifest.json 实际哈希不一致`,
            });
          }
          if (
            !verifyManifestBytes(
              manifestBuffer,
              signatureFile.signature,
              signatureFile.publicKeyPem,
            )
          ) {
            issues.push({
              code: 'SIGNATURE_INVALID',
              file: EVIDENCE_FILES.signature,
              message: 'manifest.json 的 Ed25519 签名校验失败',
            });
          }
          try {
            const fingerprint = fingerprintPublicKey(signatureFile.publicKeyPem);
            if (
              manifestRecord !== undefined &&
              typeof manifestRecord.deviceFingerprint === 'string' &&
              manifestRecord.deviceFingerprint !== fingerprint
            ) {
              issues.push({
                code: 'SIGNATURE_DEVICE_FINGERPRINT_MISMATCH',
                file: EVIDENCE_FILES.signature,
                message: 'manifest.deviceFingerprint 与 SIGNATURE 公钥不匹配',
              });
            }
          } catch {
            issues.push({
              code: 'SIGNATURE_INVALID',
              file: EVIDENCE_FILES.signature,
              message: 'SIGNATURE.publicKeyPem 不是合法公钥',
            });
          }
        }
        if (
          options.trustedPublicKeyPem !== undefined &&
          !publicKeysEqual(options.trustedPublicKeyPem, signatureFile.publicKeyPem)
        ) {
          issues.push({
            code: 'SIGNATURE_TRUSTED_KEY_MISMATCH',
            file: EVIDENCE_FILES.signature,
            message: '包内公钥与调用方指定的可信公钥不一致',
          });
        }
      }
    }
  }

  // ---- manifest.files 内容哈希 / 缺失 / 多余文件 ----
  const listedPaths = new Set(listedFiles.map((entry) => entry.path));
  for (const entry of listedFiles) {
    checkedFiles += 1;
    const bytes = readBuffer(resolved, entry.path);
    if (bytes === undefined || !actualSet.has(entry.path)) {
      issues.push({
        code: 'EVIDENCE_FILE_MISSING',
        file: entry.path,
        message: `manifest 列出的文件缺失：${entry.path}`,
      });
      continue;
    }
    const actualHash = sha256Tagged(bytes);
    if (actualHash !== entry.sha256) {
      issues.push({
        code: 'EVIDENCE_FILE_HASH_MISMATCH',
        file: entry.path,
        message: `文件内容哈希不匹配：期望 ${entry.sha256}，实际 ${actualHash}`,
      });
    }
  }
  for (const file of actualFiles) {
    if (file === EVIDENCE_FILES.manifest || file === EVIDENCE_FILES.signature) continue;
    if (!listedPaths.has(file)) {
      issues.push({
        code: 'EVIDENCE_FILE_UNEXPECTED',
        file,
        message: `目录中存在 manifest 未列出的文件：${file}`,
      });
    }
  }
  if (manifestRecord !== undefined && Array.isArray(manifestRecord.files)) {
    for (const required of EVIDENCE_CONTENT_FILES) {
      if (!listedPaths.has(required)) {
        issues.push({
          code: 'MANIFEST_REQUIRED_FILE_MISSING',
          file: EVIDENCE_FILES.manifest,
          message: `manifest.files 缺少必需文件：${required}`,
        });
      }
    }
  }

  // ---- declaration.json ----
  let declarationRecord: Record<string, unknown> | undefined;
  const declarationText = readText(resolved, EVIDENCE_FILES.declaration);
  if (declarationText !== undefined) {
    const parsed = parseJson(declarationText);
    if (parsed.error !== undefined) {
      issues.push({
        code: 'DECLARATION_INVALID_JSON',
        file: EVIDENCE_FILES.declaration,
        message: `declaration.json 不是合法 JSON：${parsed.error}`,
      });
    } else {
      if (isRecord(parsed.value)) declarationRecord = parsed.value;
      for (const declarationIssue of validateDeclaration(parsed.value)) {
        issues.push({
          code: declarationIssue.code,
          file: EVIDENCE_FILES.declaration,
          path: declarationIssue.path,
          message: declarationIssue.message,
        });
      }
    }
  }

  // ---- rules.snapshot.json ----
  const snapshotText = readText(resolved, EVIDENCE_FILES.snapshot);
  if (snapshotText !== undefined) {
    const parsed = parseJson(snapshotText);
    if (parsed.error !== undefined) {
      issues.push({
        code: 'SNAPSHOT_INVALID',
        file: EVIDENCE_FILES.snapshot,
        message: `rules.snapshot.json 不是合法 JSON：${parsed.error}`,
      });
    } else if (!isRecord(parsed.value)) {
      issues.push({
        code: 'SNAPSHOT_INVALID',
        file: EVIDENCE_FILES.snapshot,
        message: 'rules.snapshot.json 必须是对象',
      });
    } else {
      const snapshot = parsed.value;
      if (
        typeof snapshot.version !== 'number' ||
        !Number.isInteger(snapshot.version) ||
        snapshot.version < 0
      ) {
        issues.push({
          code: 'SNAPSHOT_INVALID',
          file: EVIDENCE_FILES.snapshot,
          path: 'version',
          message: '快照 version 缺失或非法',
        });
      } else if (
        declarationRecord !== undefined &&
        typeof declarationRecord.rulesVersion === 'number' &&
        declarationRecord.rulesVersion !== snapshot.version
      ) {
        issues.push({
          code: 'DECLARATION_RULES_VERSION_MISMATCH',
          file: EVIDENCE_FILES.declaration,
          path: 'declaration.rulesVersion',
          message: `declaration.rulesVersion=${declarationRecord.rulesVersion} 与快照版本 ${snapshot.version} 不一致`,
        });
      }
      if (
        typeof snapshot.issuedAt !== 'string' ||
        parseTimeMs(snapshot.issuedAt) === undefined ||
        typeof snapshot.expiresAt !== 'string' ||
        parseTimeMs(snapshot.expiresAt) === undefined
      ) {
        issues.push({
          code: 'SNAPSHOT_INVALID',
          file: EVIDENCE_FILES.snapshot,
          message: '快照 issuedAt / expiresAt 非法',
        });
      }
      if (
        typeof snapshot.signature !== 'string' ||
        !/^hmac-sha256:[0-9a-f]{64}$/.test(snapshot.signature)
      ) {
        issues.push({
          code: 'SNAPSHOT_INVALID',
          file: EVIDENCE_FILES.snapshot,
          path: 'signature',
          message: '快照 signature 缺失或格式非法',
        });
      }
      if (!('body' in snapshot) || snapshot.body === undefined) {
        issues.push({
          code: 'SNAPSHOT_INVALID',
          file: EVIDENCE_FILES.snapshot,
          path: 'body',
          message: '快照 body 缺失',
        });
      }
    }
  }

  // ---- summary.md ----
  const summaryText = readText(resolved, EVIDENCE_FILES.summary);
  if (summaryText !== undefined) {
    if (!summaryText.includes('能证明') || !summaryText.includes('不能证明')) {
      issues.push({
        code: 'SUMMARY_DISCLAIMER_MISSING',
        file: EVIDENCE_FILES.summary,
        message: 'summary.md 顶部缺少「能证明 / 不能证明」声明',
      });
    }
    if (!summaryText.includes('软约束口径')) {
      issues.push({
        code: 'SUMMARY_SOFT_CONSTRAINT_MISSING',
        file: EVIDENCE_FILES.summary,
        message: 'summary.md 缺少「软约束口径」声明（不得把证据包解读为防逃逸/强隔离证明）',
      });
    }
  }
  let declarationSummary: EvidenceDeclarationSummary | undefined;
  if (declarationRecord !== undefined) {
    const gaps = Array.isArray(declarationRecord.knownGaps)
      ? declarationRecord.knownGaps.filter((gap): gap is string => typeof gap === 'string')
      : [];
    const allowlist = Array.isArray(declarationRecord.execAllowlist)
      ? declarationRecord.execAllowlist
      : [];
    const shellAllowlistEntries = allowlist.filter(
      (entry) => isRecord(entry) && entry.isShell === true,
    ).length;
    declarationSummary = {
      ...(typeof declarationRecord.protectionMode === 'string'
        ? { protectionMode: declarationRecord.protectionMode }
        : {}),
      ...(typeof declarationRecord.platform === 'string'
        ? { platform: declarationRecord.platform }
        : {}),
      ...(typeof declarationRecord.adapterVersion === 'string'
        ? { adapterVersion: declarationRecord.adapterVersion }
        : {}),
      ...(typeof declarationRecord.rulesVersion === 'number'
        ? { rulesVersion: declarationRecord.rulesVersion }
        : {}),
      knownGaps: gaps,
      execAllowlistCount: allowlist.length,
      shellAllowlistEntries,
    };
    if (summaryText !== undefined) {
      for (const gap of gaps) {
        if (!summaryText.includes(gap)) {
          issues.push({
            code: 'SUMMARY_GAP_UNDISCLOSED',
            file: EVIDENCE_FILES.summary,
            message: `summary.md 未披露 declaration.json 中的空洞：${gap}`,
          });
        }
      }
      if (
        shellAllowlistEntries > 0 &&
        (!summaryText.includes('isShell') || !summaryText.includes('任意执行'))
      ) {
        issues.push({
          code: 'DECLARATION_SHELL_ALLOWLIST_UNDISCLOSED',
          file: EVIDENCE_FILES.summary,
          message:
            'execAllowlist 含 isShell=True 登记项，但 summary.md 未显著披露「等价于放开任意执行」',
        });
      }
    }
  }

  // ---- events.jsonl ----
  const eventsText = readText(resolved, EVIDENCE_FILES.events);
  let eventsContent = '';
  if (eventsText !== undefined) {
    eventsContent = eventsText;
    const lines: string[] = [];
    if (eventsContent !== '') {
      const split = eventsContent.split('\n');
      if (split[split.length - 1] === '') split.pop();
      lines.push(...split);
    }
    let previous: AuditEvent | undefined;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? '';
      const lineNumber = index + 1;
      if (line === '') {
        recordEventIssue({
          code: 'EVENT_MALFORMED',
          file: EVIDENCE_FILES.events,
          line: lineNumber,
          message: 'events.jsonl 出现空行',
        });
        continue;
      }
      const parsed = parseJson(line);
      if (parsed.error !== undefined) {
        recordEventIssue({
          code: 'EVENT_JSON_INVALID',
          file: EVIDENCE_FILES.events,
          line: lineNumber,
          message: `事件行不是合法 JSON：${parsed.error}`,
        });
        continue;
      }
      const shapeError = validateAuditEventShape(parsed.value);
      if (shapeError !== undefined) {
        const maybeSeq =
          isRecord(parsed.value) && typeof parsed.value.seq === 'number'
            ? parsed.value.seq
            : undefined;
        recordEventIssue({
          code: 'EVENT_MALFORMED',
          file: EVIDENCE_FILES.events,
          line: lineNumber,
          ...(maybeSeq === undefined ? {} : { seq: maybeSeq }),
          message: `事件字段非法：${shapeError}`,
        });
        continue;
      }
      const event = parsed.value as AuditEvent;
      if (line !== canonicalAuditEventLine(event)) {
        recordEventIssue({
          code: 'EVENT_NON_CANONICAL',
          file: EVIDENCE_FILES.events,
          line: lineNumber,
          seq: event.seq,
          eventId: event.id,
          message: '事件行字节与规范 JSON 不一致（被改写或重排）',
        });
      }
      const expectedHash = hashAuditEvent(event);
      if (event.hash !== expectedHash) {
        recordEventIssue({
          code: 'EVENT_HASH_MISMATCH',
          file: EVIDENCE_FILES.events,
          line: lineNumber,
          seq: event.seq,
          eventId: event.id,
          message: `事件哈希不匹配：期望 ${expectedHash}，实际 ${event.hash}`,
        });
      }
      if (previous === undefined) {
        if (event.seq === 1 && event.prevHash !== GENESIS_PREV_HASH) {
          recordEventIssue({
            code: 'EVENT_GENESIS_MISMATCH',
            file: EVIDENCE_FILES.events,
            line: lineNumber,
            seq: event.seq,
            eventId: event.id,
            message: '首条事件 seq=1 的 prevHash 不是创世值',
          });
        }
      } else {
        if (event.seq !== previous.seq + 1) {
          recordEventIssue({
            code: 'EVENT_SEQ_GAP',
            file: EVIDENCE_FILES.events,
            line: lineNumber,
            seq: event.seq,
            eventId: event.id,
            message: `事件 seq 不连续：上一条为 ${previous.seq}`,
          });
        }
        if (event.prevHash !== previous.hash) {
          recordEventIssue({
            code: 'EVENT_PREV_HASH_MISMATCH',
            file: EVIDENCE_FILES.events,
            line: lineNumber,
            seq: event.seq,
            eventId: event.id,
            message: `prevHash 与上一条事件哈希不一致：期望 ${previous.hash}，实际 ${event.prevHash}`,
          });
        }
      }
      previous = event;
      parsedEvents.push(event);
    }
  }

  // ---- chain.json ----
  const chainText = readText(resolved, EVIDENCE_FILES.chain);
  if (chainText !== undefined) {
    const parsed = parseJson(chainText);
    if (parsed.error !== undefined || !isRecord(parsed.value)) {
      issues.push({
        code: 'CHAIN_INVALID',
        file: EVIDENCE_FILES.chain,
        message: 'chain.json 不是合法 JSON 对象',
      });
    } else {
      const chain = parsed.value;
      const shapeOk =
        chain.formatVersion === 1 &&
        chain.algorithm === 'sha256' &&
        typeof chain.eventCount === 'number' &&
        (chain.firstSeq === null || typeof chain.firstSeq === 'number') &&
        (chain.lastSeq === null || typeof chain.lastSeq === 'number') &&
        (chain.firstPrevHash === null || typeof chain.firstPrevHash === 'string') &&
        (chain.lastHash === null || typeof chain.lastHash === 'string');
      if (!shapeOk) {
        issues.push({
          code: 'CHAIN_INVALID',
          file: EVIDENCE_FILES.chain,
          message: 'chain.json 字段不完整或算法不是 sha256',
        });
      } else {
        const expected = buildChainFile(parsedEvents);
        const mismatches: string[] = [];
        for (const field of [
          'eventCount',
          'firstSeq',
          'lastSeq',
          'firstPrevHash',
          'lastHash',
        ] as const) {
          if (chain[field] !== expected[field]) {
            mismatches.push(
              `${field}: chain=${String(chain[field])} 实际=${String(expected[field])}`,
            );
          }
        }
        if (mismatches.length > 0) {
          issues.push({
            code: 'CHAIN_MISMATCH',
            file: EVIDENCE_FILES.chain,
            message: `chain.json 与 events.jsonl 不一致（${mismatches.join('；')}）`,
          });
        }
      }
    }
  }

  const result: EvidenceVerifyResult = {
    ok: issues.length === 0,
    dir,
    issues,
    checkedFiles,
    eventCount: parsedEvents.length,
    ...(firstBadEvent === undefined ? {} : { firstBadEvent }),
    ...(manifestRange === undefined ? {} : { range: manifestRange }),
    ...(manifestSha256 === undefined ? {} : { manifestSha256 }),
    ...(declarationSummary === undefined ? {} : { declaration: declarationSummary }),
  };
  return {
    result,
    ...(manifestForOverlap === undefined ? {} : { manifest: manifestForOverlap }),
    ...(manifestRange === undefined ? {} : { range: manifestRange }),
    events: parsedEvents,
  };
}

function readText(root: string, relative: string): string | undefined {
  const buffer = readBuffer(root, relative);
  return buffer === undefined ? undefined : buffer.toString('utf8');
}

/** 离线校验单个证据包：签名、manifest 文件哈希、声明必填字段、事件哈希链、快照一致性。 */
export function verifyEvidenceBundle(
  dir: string,
  options: EvidenceVerifyOptions = {},
): EvidenceVerifyResult {
  return inspectBundle(dir, options).result;
}

/** 校验多个证据包，并按 seq 对齐时间范围重叠的包（AC-EV-3）。 */
export function verifyEvidenceBundles(
  dirs: readonly string[],
  options: EvidenceVerifyOptions = {},
): EvidenceBundlesVerifyResult {
  if (dirs.length === 0) {
    throw new EvidenceError('BM_EVIDENCE_NO_BUNDLES', '至少提供一个证据包目录');
  }
  const inspections = dirs.map((dir) => inspectBundle(dir, options));
  const bundles = inspections.map((inspection, index) => ({
    dir: dirs[index] ?? '',
    result: inspection.result,
  }));
  const overlaps: EvidenceOverlapCheck[] = [];

  for (let i = 0; i < inspections.length; i += 1) {
    for (let j = i + 1; j < inspections.length; j += 1) {
      const a = inspections[i];
      const b = inspections[j];
      if (a === undefined || b === undefined) continue;
      const dirA = dirs[i] ?? '';
      const dirB = dirs[j] ?? '';
      const rangeA = a.range;
      const rangeB = b.range;
      let rangesOverlap = false;
      if (rangeA !== undefined && rangeB !== undefined) {
        const fromA = Date.parse(rangeA.from);
        const toA = Date.parse(rangeA.to);
        const fromB = Date.parse(rangeB.from);
        const toB = Date.parse(rangeB.to);
        rangesOverlap = Math.max(fromA, fromB) <= Math.min(toA, toB);
      }
      const overlapIssues: EvidenceVerifyIssue[] = [];
      let commonSeqCount = 0;
      if (rangesOverlap) {
        const mapA = new Map<number, AuditEvent>();
        for (const event of a.events) mapA.set(event.seq, event);
        const mapB = new Map<number, AuditEvent>();
        for (const event of b.events) mapB.set(event.seq, event);
        const seqsA = [...mapA.keys()].sort((x, y) => x - y);
        const seqsB = [...mapB.keys()].sort((x, y) => x - y);
        const shared = seqsA.filter((seq) => mapB.has(seq));
        for (const seq of shared) {
          commonSeqCount += 1;
          const eventA = mapA.get(seq);
          const eventB = mapB.get(seq);
          if (
            eventA === undefined ||
            eventB === undefined ||
            canonicalAuditEventLine(eventA) !== canonicalAuditEventLine(eventB)
          ) {
            overlapIssues.push({
              code: 'OVERLAP_EVENT_MISMATCH',
              seq,
              message: `seq ${seq} 在两个证据包中内容不一致`,
            });
          }
        }
        if (seqsA.length > 0 && seqsB.length > 0) {
          const minA = seqsA[0] ?? 0;
          const maxA = seqsA[seqsA.length - 1] ?? 0;
          const minB = seqsB[0] ?? 0;
          const maxB = seqsB[seqsB.length - 1] ?? 0;
          const lo = Math.max(minA, minB);
          const hi = Math.min(maxA, maxB);
          for (let seq = lo; seq <= hi; seq += 1) {
            if (!mapA.has(seq) || !mapB.has(seq)) {
              overlapIssues.push({
                code: 'OVERLAP_SEQ_MISSING',
                seq,
                message: `seq ${seq} 位于两个包的 seq 区段交集内，但至少一个包缺失该事件`,
              });
            }
          }
        }
      }
      overlaps.push({
        a: dirA,
        b: dirB,
        rangesOverlap,
        commonSeqCount,
        ok: overlapIssues.length === 0,
        issues: overlapIssues,
      });
    }
  }
  const ok = bundles.every((bundle) => bundle.result.ok) && overlaps.every((check) => check.ok);
  return { ok, bundles, overlaps };
}
