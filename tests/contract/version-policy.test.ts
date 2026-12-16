import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ADAPTER_CONTRACT_VERSION,
  CONFIG_SCHEMA_VERSION,
  EVIDENCE_DECLARATION_FORMAT_VERSIONS,
  P2_VERSION_POLICY,
  PROTOCOL_VERSION,
  isEvidenceDeclarationV2,
  type AuditEvent,
  type EvidenceDeclaration,
  type EvidenceDeclarationV2,
} from '../../packages/core/src/index.js';
import { validateBoundaryConfig } from '../../packages/adapters/dsh/src/index.js';
import {
  KNOWN_GAPS,
  hashAuditEvent,
  validateDeclaration,
  verifyAuditEventHash,
} from '../../packages/evidence/src/index.js';

function fixture(...segments: string[]): string {
  return fileURLToPath(new URL(`./fixtures/${segments.join('/')}`, import.meta.url));
}

function readFixture<T>(...segments: string[]): T {
  return JSON.parse(readFileSync(fixture(...segments), 'utf8')) as T;
}

describe('C-P2-06 版本策略与兼容结论', () => {
  it('PROTOCOL/CONFIG 保持 1，ADAPTER_CONTRACT_VERSION=2，证据格式并行 1/2', () => {
    expect(PROTOCOL_VERSION).toBe(1);
    expect(CONFIG_SCHEMA_VERSION).toBe(1);
    expect(ADAPTER_CONTRACT_VERSION).toBe(2);
    expect(EVIDENCE_DECLARATION_FORMAT_VERSIONS).toEqual([1, 2]);
    expect(P2_VERSION_POLICY).toEqual({
      protocolVersion: 1,
      configSchemaVersion: 1,
      adapterContractVersion: 2,
      evidenceDeclarationFormats: [1, 2],
    });
  });

  it('v1 配置 fixture 在 AdapterId/契约扩展后仍通过现有校验', () => {
    const config = readFixture<{ version: number; target: string }>('v1', 'config.json');
    expect(config.version).toBe(1);
    expect(config.target).toBe('dsh');
    expect(validateBoundaryConfig(config)).toEqual([]);
  });

  it('v1 证据声明 fixture（9 项 knownGaps）继续通过现有 v1 校验且顺序/文本不变', () => {
    const declaration = readFixture<EvidenceDeclaration>('v1', 'declaration.json');
    expect(declaration.formatVersion).toBe(1);
    expect(validateDeclaration(declaration)).toEqual([]);
    expect(declaration.knownGaps).toEqual(KNOWN_GAPS.map((gap) => gap.id));
    expect(declaration.knownGaps).toHaveLength(9);
    expect(KNOWN_GAPS).toHaveLength(9);
  });

  it('v1 审计事件 canonical hash 不因 ActionOrigin 新增可选字段改变', () => {
    const event = readFixture<AuditEvent>('v1', 'audit-event.json');
    expect(hashAuditEvent(event)).toBe(event.hash);
    expect(verifyAuditEventHash(event)).toBe(true);
    const newEvent: AuditEvent = {
      ...event,
      action: {
        ...event.action!,
        origin: {
          ...event.action!.origin,
          adapterId: 'codex',
          surface: 'cli',
          toolCallId: 'call-fixture',
          productVersion: 'fixture-0.0.0',
        },
      },
    };
    const { hash: _oldHash, ...newWithoutHash } = newEvent;
    const newHash = hashAuditEvent(newWithoutHash);
    expect(newHash).not.toBe(event.hash);
    expect(verifyAuditEventHash({ ...newWithoutHash, hash: newHash })).toBe(true);
  });

  it('v2 声明 fixture 类型可判别；旧 v1 verifier 明确拒绝 formatVersion 2', () => {
    const v2 = readFixture<EvidenceDeclarationV2>('v2', 'declaration.example.json');
    expect(isEvidenceDeclarationV2(v2)).toBe(true);
    expect(v2.formatVersion).toBe(2);
    expect(v2.host.platform).toBe('linux');
    expect(v2.adapter.contractVersion).toBe(ADAPTER_CONTRACT_VERSION);
    expect(v2.capabilities.claims['hook.failClosed']?.level).toBe('unknown');
    expect(v2.capabilities.degraded).toContain('fixture-degraded-example');
    expect(v2.kek.osBound).toBe(true);
    expect(v2.hookTrust?.status).toBe('trusted');
    expect(v2.knownGaps.length).toBeGreaterThanOrEqual(9);
    const issues = validateDeclaration(v2);
    expect(issues.map((issue) => issue.code)).toContain('DECLARATION_FORMAT_VERSION');
    // v1 必需空洞语义未被 v2 示例破坏（示例仍含全部 9 项 v1 gap）
    expect(issues.map((issue) => issue.code)).not.toContain('DECLARATION_GAP_MISSING');
  });
});
