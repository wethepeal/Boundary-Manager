import { describe, expect, it } from 'vitest';
import type { NormalizedAction, PolicySnapshot } from '@boundary-manager/core';
import { compilePolicy, evaluate, type PolicyRuleModule, type CompiledRule } from '../src/index.js';

/**
 * 压测口径（计划书 §12）：1000 条规则、策略求值 p95 < 5ms。
 * 这里的规则模块是一个最小前缀匹配器，用于衡量策略内核 + 模块遍历的热路径开销。
 */
describe('policy p95 benchmark (1000 rules)', () => {
  it('evaluates with p95 < 5ms over 1000 rules', () => {
    const rules: CompiledRule[] = [];
    for (let index = 0; index < 1000; index += 1) {
      rules.push({
        id: `bench-${index}`,
        kind: 'bench-prefix',
        params: { prefix: `D:/work/project-${index}/`, level: index % 8 },
      });
    }
    const body = compilePolicy({ rules });
    const snapshot: PolicySnapshot = {
      version: 1,
      issuedAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2099-01-01T00:00:00.000Z',
      signature: 'bench-signature',
      body,
    };
    const action: NormalizedAction = {
      kind: 'fs.read',
      targets: [{ type: 'path', value: 'D:/work/project-997/file.txt' }],
      confidence: 'exact',
      raw: { tool: 'read', argsDigest: 'sha256:bench' },
      origin: { sessionId: 'bench-session' },
    };

    const prefixModule: PolicyRuleModule = {
      kind: 'bench-prefix',
      evaluate: () => undefined,
      evaluateWithContext: (currentAction, context) => {
        const target = currentAction.targets[0]?.value ?? '';
        for (const rule of context.rules) {
          const params = rule.params as { prefix: string; level: number } | undefined;
          if (params !== undefined && target.startsWith(params.prefix)) {
            return {
              ruleId: rule.id,
              decision: {
                kind: params.level === 0 ? 'deny' : 'pass',
                reason: `matched ${rule.id}`,
              },
            };
          }
        }
        return undefined;
      },
    };

    const now = Date.parse('2026-12-14T00:00:00.000Z');
    // 预热（JIT）
    for (let index = 0; index < 100; index += 1) {
      evaluate(snapshot, action, { modules: [prefixModule], now });
    }

    const samples: number[] = [];
    const iterations = 500;
    for (let index = 0; index < iterations; index += 1) {
      const result = evaluate(snapshot, action, { modules: [prefixModule], now });
      expect(result.decision.ruleId).toBe('bench-997');
      samples.push(result.latencyUs);
    }
    samples.sort((a, b) => a - b);
    const p95 =
      samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))] ?? Infinity;
    // 在 CI 日志里留可核对的数字
    console.log(`policy-evaluate p95=${p95}us (n=${iterations}, rules=1000)`);
    expect(p95).toBeLessThan(5000);
  });
});
