import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type {
  AuditEvent,
  EvidenceDeclaration,
  EvidenceFileEntry,
  EvidenceManifest,
  PolicySnapshot,
} from '@boundary-manager/core';
import { buildChainFile, canonicalAuditEventLine, type EvidenceChainFile } from './chain.js';
import {
  EvidenceError,
  hasShellAllowlistEntry,
  KNOWN_GAPS,
  validateDeclaration,
} from './declaration.js';
import { sha256Tagged } from './hash.js';
import {
  createSignatureFile,
  fingerprintPublicKey,
  type EvidenceSignatureFile,
  type EvidenceSigningKey,
} from './signature.js';

export const EVIDENCE_FORMAT_VERSION = 1;
export const EVIDENCE_GENERATOR_VERSION = '0.0.0';

export const EVIDENCE_FILES = Object.freeze({
  manifest: 'manifest.json',
  events: 'events.jsonl',
  chain: 'chain.json',
  snapshot: 'rules.snapshot.json',
  declaration: 'declaration.json',
  summary: 'summary.md',
  signature: 'SIGNATURE',
});

/** manifest.json 必须逐一列出的内容文件（不含 manifest 自身与 SIGNATURE）。 */
export const EVIDENCE_CONTENT_FILES: readonly string[] = Object.freeze([
  'events.jsonl',
  'chain.json',
  'rules.snapshot.json',
  'declaration.json',
  'summary.md',
]);

/** 在 core EvidenceManifest 形状上的非破坏性扩展（计划书 §6.7.1 要求设备指纹）。 */
export interface EvidenceManifestDocument extends EvidenceManifest {
  readonly deviceFingerprint: string;
  readonly sessionId?: string;
}

export interface EvidenceExportInput {
  readonly sessionId: string;
  readonly from: string;
  readonly to: string;
  readonly events: readonly AuditEvent[];
  readonly snapshot: PolicySnapshot;
  readonly declaration: EvidenceDeclaration;
  readonly signingKey: EvidenceSigningKey;
  readonly generatorVersion?: string;
  readonly createdAt?: string;
}

export interface EvidenceBundleBuild {
  /** 全部 7 个文件（含 manifest.json 与 SIGNATURE）的 UTF-8 内容。 */
  readonly files: Readonly<Record<string, string>>;
  readonly manifest: EvidenceManifestDocument;
  readonly signatureFile: EvidenceSignatureFile;
  readonly manifestSha256: string;
  readonly createdAt: string;
  readonly eventCount: number;
  readonly sessionId: string;
  readonly range: { readonly from: string; readonly to: string };
}

export interface EvidenceWriteResult {
  readonly dir: string;
  readonly manifestSha256: string;
  readonly files: readonly string[];
  readonly eventCount: number;
  readonly sessionId: string;
  readonly range: { readonly from: string; readonly to: string };
  readonly createdAt: string;
}

function parseTime(value: string, field: string): number {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new EvidenceError('BM_EVIDENCE_INVALID_INPUT', `${field} 不是合法时间：${value}`);
  }
  return ms;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateSnapshotShape(value: unknown): string[] {
  const issues: string[] = [];
  if (!isRecord(value)) return ['rules.snapshot.json 不是对象'];
  if (typeof value.version !== 'number' || !Number.isInteger(value.version) || value.version < 0) {
    issues.push('snapshot.version 必须是非负整数');
  }
  if (typeof value.issuedAt !== 'string' || !Number.isFinite(Date.parse(value.issuedAt))) {
    issues.push('snapshot.issuedAt 非法');
  }
  if (typeof value.expiresAt !== 'string' || !Number.isFinite(Date.parse(value.expiresAt))) {
    issues.push('snapshot.expiresAt 非法');
  }
  if (typeof value.signature !== 'string' || !/^hmac-sha256:[0-9a-f]{64}$/.test(value.signature)) {
    issues.push('snapshot.signature 缺失或格式非法');
  }
  if (!('body' in value) || value.body === undefined) issues.push('snapshot.body 缺失');
  return issues;
}

function oneLine(value: unknown, max = 240): string {
  const text = typeof value === 'string' ? value : String(value ?? '');
  const normalized = text.replace(/\s+/g, ' ').trim();
  return normalized.length > max ? `${normalized.slice(0, max)}…` : normalized;
}

function decisionCounts(events: readonly AuditEvent[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const event of events) {
    if (event.decision !== undefined) {
      counts.set(event.decision.kind, (counts.get(event.decision.kind) ?? 0) + 1);
    }
  }
  return counts;
}

function buildSummaryMarkdown(args: {
  sessionId: string;
  from: string;
  to: string;
  createdAt: string;
  generatorVersion: string;
  events: readonly AuditEvent[];
  declaration: EvidenceDeclaration;
  snapshot: PolicySnapshot;
}): string {
  const { sessionId, from, to, createdAt, generatorVersion, events, declaration, snapshot } = args;
  const lines: string[] = [];
  lines.push('# Boundary Manager 合规证据包摘要');
  lines.push('');
  lines.push(
    '> **能证明**：该时间段内，在本机这套规则下，每一次判定与人工批准的原样记录未被事后修改；某次动作确实被拒，或经谁批准。',
  );
  lines.push(
    '> **不能证明**：AI 没有通过 shell 等软约束缺口绕过规则（`declaration.json` 的 `knownGaps` 列出这些空洞）；也不证明这台机器上审计之外没有发生别的事。',
  );
  lines.push(
    '> **软约束口径**：本产品按「边界管理 / 合规留证」交付，不是防逃逸或强隔离（计划书 §9.4）。本包证明的是本机这套规则、钩子与审批流程下发生的判定与留证；shell 命令文本推断、编码/混淆访问、第三方 CLI 外发等同用户软约束缺口不在证明范围内。',
  );
  lines.push('');
  lines.push('## 范围');
  lines.push('');
  lines.push(`- 目标会话：\`${sessionId}\``);
  lines.push(`- 时间段（UTC，含端点）：${from} ~ ${to}`);
  lines.push(`- 生成时间：${createdAt}`);
  lines.push(`- 生成器版本：${generatorVersion}`);
  lines.push(`- 事件数：${events.length}`);
  const sessionIds = new Set<string>();
  for (const event of events) {
    if (event.action?.origin.sessionId !== undefined) {
      sessionIds.add(event.action.origin.sessionId);
    }
  }
  lines.push(`- 事件覆盖会话数：${sessionIds.size}`);
  lines.push(`- 防护模式：${declaration.protectionMode}`);
  lines.push(`- 平台：${declaration.platform}`);
  lines.push(`- 适配器版本：${declaration.adapterVersion}`);
  lines.push(`- 规则快照版本：${snapshot.version}`);
  lines.push('');

  lines.push('## 判定统计');
  lines.push('');
  const counts = decisionCounts(events);
  lines.push('| 判定 | 数量 |');
  lines.push('|---|---|');
  for (const kind of ['pass', 'deny', 'interrupt', 'ask', 'mask', 'quarantine']) {
    lines.push(`| ${kind} | ${counts.get(kind) ?? 0} |`);
  }
  lines.push('');

  const highRisk = events.filter(
    (event) =>
      event.kind === 'alert' ||
      (event.decision !== undefined &&
        ['deny', 'interrupt', 'ask', 'quarantine'].includes(event.decision.kind)),
  );
  lines.push('## 高危事件');
  lines.push('');
  if (highRisk.length === 0) {
    lines.push('- 无');
  } else {
    for (const event of highRisk) {
      lines.push(
        `- seq ${event.seq} · ${event.ts} · ${event.kind}${
          event.decision === undefined ? '' : ` · ${event.decision.kind}`
        }${event.decision?.ruleId === undefined ? '' : ` · rule=${event.decision.ruleId}`}${
          event.decision?.reason === undefined ? '' : ` · ${oneLine(event.decision.reason)}`
        }`,
      );
    }
  }
  lines.push('');

  lines.push('## 2FA / 人工批准记录');
  lines.push('');
  const approvals = events.filter((event) => event.human?.approvedBy !== undefined);
  if (approvals.length === 0) {
    lines.push('- 无');
  } else {
    for (const event of approvals) {
      lines.push(
        `- seq ${event.seq} · ${event.ts} · approvedBy=${event.human?.approvedBy}${
          event.human?.challengeId === undefined ? '' : ` · challenge=${event.human.challengeId}`
        }${event.decision === undefined ? '' : ` · decision=${event.decision.kind}`}`,
      );
    }
  }
  lines.push('');

  lines.push('## 被拦项清单');
  lines.push('');
  const blocked = events.filter(
    (event) => event.decision?.kind === 'deny' || event.decision?.kind === 'interrupt',
  );
  if (blocked.length === 0) {
    lines.push('- 无');
  } else {
    for (const event of blocked) {
      lines.push(
        `- seq ${event.seq} · ${event.ts} · ${event.decision?.kind ?? ''}${
          event.decision?.ruleId === undefined ? '' : ` · rule=${event.decision.ruleId}`
        }${event.action === undefined ? '' : ` · action=${event.action.kind}/${event.action.raw.tool}`}${
          event.decision?.reason === undefined ? '' : ` · ${oneLine(event.decision.reason)}`
        }`,
      );
    }
  }
  lines.push('');

  lines.push('## execAllowlist 状态');
  lines.push('');
  if (declaration.execAllowlist.length === 0) {
    lines.push('- 空（未登记任何可执行文件）');
  } else {
    if (hasShellAllowlistEntry(declaration)) {
      lines.push('- **注意：存在 isShell 登记项，等价于放开任意执行，需人工审批兜底。**');
    }
    for (const entry of declaration.execAllowlist) {
      lines.push(
        `- \`${entry.exePath}\` · isShell=${entry.isShell}${
          entry.isShell ? '（等价于放开任意执行）' : ''
        }`,
      );
    }
  }
  lines.push('');

  lines.push('## 已知空洞（§9.4）');
  lines.push('');
  lines.push(
    '> 以下 mitigation 按当前源码实际覆盖口径列示（未实现的缓解已明确标注）；rt-* 为 W7 红队实测新增已知洞/配置局限。',
  );
  lines.push('');
  const listed = new Set(declaration.knownGaps);
  for (const gap of KNOWN_GAPS) {
    if (!listed.has(gap.id)) continue;
    lines.push(
      `- \`${gap.id}\` ${gap.title} · 缓解：${gap.mitigation} · 残余风险：${gap.residualRisk}`,
    );
  }
  for (const extra of declaration.knownGaps) {
    if (!KNOWN_GAPS.some((gap) => gap.id === extra)) {
      lines.push(`- \`${extra}\`（扩展空洞）`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

function validateEvents(events: readonly AuditEvent[]): AuditEvent[] {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  for (let index = 1; index < sorted.length; index += 1) {
    const previous = sorted[index - 1];
    const current = sorted[index];
    if (previous === undefined || current === undefined) continue;
    if (current.seq === previous.seq) {
      throw new EvidenceError('BM_EVIDENCE_DUPLICATE_SEQ', `事件 seq 重复：${current.seq}`);
    }
    if (current.seq !== previous.seq + 1) {
      throw new EvidenceError(
        'BM_EVIDENCE_NON_CONTIGUOUS_CHAIN',
        `事件链不连续：seq ${previous.seq} 之后是 ${current.seq}`,
      );
    }
  }
  return sorted;
}

/** 在内存中构造完整证据包（7 个文件的字符串内容），不写盘。 */
export function buildEvidenceBundle(input: EvidenceExportInput): EvidenceBundleBuild {
  if (typeof input.sessionId !== 'string' || input.sessionId.trim() === '') {
    throw new EvidenceError('BM_EVIDENCE_INVALID_INPUT', 'sessionId 不能为空');
  }
  const fromMs = parseTime(input.from, 'from');
  const toMs = parseTime(input.to, 'to');
  if (fromMs > toMs) {
    throw new EvidenceError('BM_EVIDENCE_INVALID_INPUT', 'from 不能晚于 to');
  }
  const from = new Date(fromMs).toISOString();
  const to = new Date(toMs).toISOString();
  const createdAt = input.createdAt ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(createdAt))) {
    throw new EvidenceError('BM_EVIDENCE_INVALID_INPUT', 'createdAt 不是合法时间');
  }
  const generatorVersion = input.generatorVersion ?? EVIDENCE_GENERATOR_VERSION;
  if (typeof generatorVersion !== 'string' || generatorVersion.trim() === '') {
    throw new EvidenceError('BM_EVIDENCE_INVALID_INPUT', 'generatorVersion 不能为空');
  }

  const events = validateEvents(input.events);
  const declarationIssues = validateDeclaration(input.declaration);
  if (declarationIssues.length > 0) {
    throw new EvidenceError(
      'BM_DECLARATION_INVALID',
      declarationIssues.map((issue) => `${issue.path}: ${issue.message}`).join('; '),
    );
  }
  const snapshotIssues = validateSnapshotShape(input.snapshot);
  if (snapshotIssues.length > 0) {
    throw new EvidenceError('BM_SNAPSHOT_INVALID', snapshotIssues.join('; '));
  }
  if (input.declaration.rulesVersion !== input.snapshot.version) {
    throw new EvidenceError(
      'BM_DECLARATION_RULES_VERSION_MISMATCH',
      `declaration.rulesVersion=${input.declaration.rulesVersion} 与快照版本 ${input.snapshot.version} 不一致`,
    );
  }
  if (
    typeof input.signingKey !== 'object' ||
    input.signingKey === null ||
    typeof input.signingKey.privateKeyPem !== 'string' ||
    typeof input.signingKey.publicKeyPem !== 'string'
  ) {
    throw new EvidenceError('BM_EVIDENCE_SIGNING_KEY_INVALID', '签名密钥缺失');
  }
  let deviceFingerprint: string;
  try {
    deviceFingerprint = fingerprintPublicKey(input.signingKey.publicKeyPem);
  } catch {
    throw new EvidenceError('BM_EVIDENCE_SIGNING_KEY_INVALID', 'Ed25519 公钥非法');
  }

  const eventsJsonl =
    events.length === 0
      ? ''
      : `${events.map((event) => canonicalAuditEventLine(event)).join('\n')}\n`;
  const chainFile: EvidenceChainFile = buildChainFile(events);
  const chainJson = `${JSON.stringify(chainFile, null, 2)}\n`;
  const snapshotJson = `${JSON.stringify(input.snapshot, null, 2)}\n`;
  const declarationJson = `${JSON.stringify(input.declaration, null, 2)}\n`;
  const summary = buildSummaryMarkdown({
    sessionId: input.sessionId,
    from,
    to,
    createdAt,
    generatorVersion,
    events,
    declaration: input.declaration,
    snapshot: input.snapshot,
  });

  const contentFiles: Record<string, string> = {
    'events.jsonl': eventsJsonl,
    'chain.json': chainJson,
    'rules.snapshot.json': snapshotJson,
    'declaration.json': declarationJson,
    'summary.md': summary,
  };
  const fileEntries: EvidenceFileEntry[] = EVIDENCE_CONTENT_FILES.map((path) => ({
    path,
    sha256: sha256Tagged(contentFiles[path] ?? ''),
  })).sort((a, b) => a.path.localeCompare(b.path));

  const manifest: EvidenceManifestDocument = {
    formatVersion: EVIDENCE_FORMAT_VERSION,
    generatorVersion,
    createdAt,
    range: { from, to },
    files: fileEntries,
    deviceFingerprint,
    sessionId: input.sessionId,
  };
  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  const manifestBytes = Buffer.from(manifestJson, 'utf8');
  const signatureFile = createSignatureFile(manifestBytes, input.signingKey);
  const signatureJson = `${JSON.stringify(signatureFile, null, 2)}\n`;

  const files: Record<string, string> = {
    ...contentFiles,
    'manifest.json': manifestJson,
    SIGNATURE: signatureJson,
  };
  return {
    files,
    manifest,
    signatureFile,
    manifestSha256: sha256Tagged(manifestBytes),
    createdAt,
    eventCount: events.length,
    sessionId: input.sessionId,
    range: { from, to },
  };
}

/** 写出证据包到 outDir（必须不存在或为空目录）。 */
export function writeEvidenceBundle(
  outDir: string,
  input: EvidenceExportInput,
): EvidenceWriteResult {
  if (typeof outDir !== 'string' || outDir.trim() === '') {
    throw new EvidenceError('BM_EVIDENCE_OUT_INVALID', '输出目录不能为空');
  }
  const resolved = resolve(outDir);
  if (existsSync(resolved)) {
    if (!statSync(resolved).isDirectory()) {
      throw new EvidenceError('BM_EVIDENCE_OUT_INVALID', `输出路径不是目录：${resolved}`);
    }
    if (readdirSync(resolved).length > 0) {
      throw new EvidenceError('BM_EVIDENCE_OUT_NOT_EMPTY', `输出目录非空：${resolved}`);
    }
  } else {
    mkdirSync(resolved, { recursive: true });
  }
  const bundle = buildEvidenceBundle(input);
  const names = Object.keys(bundle.files).sort((a, b) => a.localeCompare(b));
  for (const name of names) {
    writeFileSync(join(resolved, name), bundle.files[name] ?? '', 'utf8');
  }
  return {
    dir: resolved,
    manifestSha256: bundle.manifestSha256,
    files: names,
    eventCount: bundle.eventCount,
    sessionId: bundle.sessionId,
    range: bundle.range,
    createdAt: bundle.createdAt,
  };
}
