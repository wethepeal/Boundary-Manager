import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryKekProvider } from '@boundary-manager/crypto';
import { handleMcpMessage, MCP_TOOL_DEFINITIONS, VaultService } from '../src/index.js';
import type { CommandRunner } from '../src/command-runner.js';
import {
  cleanupRoots,
  createClock,
  createFakeAudit,
  createTestService,
  keyFromSeed,
  tempDir,
} from './helpers.js';

afterEach(() => cleanupRoots());

function mcpText(response: { body?: unknown }): {
  readonly text: string;
  readonly parsed: Record<string, any>;
  readonly isError: boolean;
} {
  const body = response.body as {
    result?: { content?: Array<{ text?: string }>; isError?: boolean };
  };
  const text = body.result?.content?.[0]?.text ?? '';
  return {
    text,
    parsed: JSON.parse(text) as Record<string, any>,
    isError: body.result?.isError === true,
  };
}

describe('AC-V：加密库核心（服务 + 注入执行 + 2FA 读取）', () => {
  it('AC-V-1：条目写入后列表/状态/MCP list 都取不回明文', async () => {
    const { service, dataDir } = createTestService();
    try {
      const secretValue = 'acv1-super-secret-value-do-not-leak';
      service.putEntry({ name: 'API_KEY', value: secretValue, purpose: 'deploy' });
      expect(JSON.stringify(service.listEntries())).not.toContain(secretValue);
      expect(JSON.stringify(service.getStatus())).not.toContain(secretValue);
      const dbBytes = readFileSync(join(dataDir, 'vault.db')).toString('latin1');
      expect(dbBytes).not.toContain(secretValue);

      const list = await handleMcpMessage(service, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'bm.secret.list', arguments: {} },
      });
      const { text, parsed, isError } = mcpText(list);
      expect(isError).toBe(false);
      expect(text).not.toContain(secretValue);
      expect(parsed.entries).toEqual([
        expect.objectContaining({ name: 'API_KEY', purpose: 'deploy', version: 1 }),
      ]);
      expect(parsed.entries[0]).not.toHaveProperty('value');
      expect(parsed.entries[0]).not.toHaveProperty('ciphertext');
    } finally {
      service.close();
    }
  });

  it('AC-V-2：bm.secret.use 把明文注入目标进程 env，返回值/审计脱敏且不含明文', async () => {
    const { service, audit } = createTestService();
    try {
      const secretValue = 'sk-acv2-secret-value-0123456789';
      service.putEntry({ name: 'API_KEY', value: secretValue, purpose: 'deploy' });
      const script = [
        "const v = process.env.BM_SECRET_API_KEY || '';",
        "console.log('len=' + v.length);",
        'console.log(v);',
      ].join(' ');
      const result = await service.useSecret({
        name: 'API_KEY',
        command: process.execPath,
        args: ['-e', script],
        envVar: 'BM_SECRET_API_KEY',
        purpose: 'acv2-deploy',
        sessionId: 's-acv2',
      });
      expect(result.ok).toBe(true);
      expect(result.exitCode).toBe(0);
      expect(result.envVar).toBe('BM_SECRET_API_KEY');
      expect(result.stdout).toContain(`len=${secretValue.length}`);
      expect(result.stdout).toContain('[redacted:secret]');
      expect(result.stdout).not.toContain(secretValue);
      expect(result.stderr).not.toContain(secretValue);
      expect(result.commandDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(JSON.stringify(result)).not.toContain(secretValue);

      const useEvent = audit.events.find(
        (event) =>
          event.kind === 'decision' &&
          event.action?.kind === 'secret.use' &&
          event.decision?.ruleId === 'secret-use',
      );
      expect(useEvent).toBeDefined();
      expect(useEvent?.action?.targets).toEqual([{ type: 'secret', value: 'API_KEY' }]);
      expect(useEvent?.decision?.reason).toContain('用途=acv2-deploy');
      expect(useEvent?.decision?.reason).toContain(`命令摘要=${result.commandDigest}`);
      expect(useEvent?.decision?.reason).toMatch(/时长=\d+ms/);
      expect(JSON.stringify(audit.events)).not.toContain(secretValue);
      expect(audit.events.some((event) => JSON.stringify(event).includes('[redacted'))).toBe(false);
    } finally {
      service.close();
    }
  });

  it('AC-V-2 补充：注入式执行租约是一次性的（内部签发后立即消费）', () => {
    const { service } = createTestService();
    try {
      service.putEntry({ name: 'X', value: 'value-x' });
      const lease = service.twofa.issueLeaseForIntent({
        intentDigest: 'sha256:internal-use',
      });
      expect(service.twofa.verifyLease(lease.token, 'sha256:internal-use').ok).toBe(true);
      expect(service.twofa.verifyLease(lease.token, 'sha256:internal-use')).toMatchObject({
        ok: false,
        code: 'BM_LEASE_ALREADY_USED',
      });
    } finally {
      service.close();
    }
  });

  it('AC-V-4：未通过 2FA 的 read 拒绝下发明文；批准后租约 30s 失效且一次性', () => {
    const { service, audit, clock } = createTestService();
    try {
      const secretValue = 'acv4-secret-value-read-once';
      service.putEntry({ name: 'READ_ME', value: secretValue, purpose: 'login' });
      const pending = service.readSecret({ name: 'READ_ME', sessionId: 's-read' });
      expect(pending.status).toBe('pending');
      if (pending.status !== 'pending') throw new Error('unreachable');
      expect(JSON.stringify(pending)).not.toContain(secretValue);
      expect(pending.challenge.status).toBe('pending');
      expect(audit.events.some((event) => event.decision?.kind === 'ask')).toBe(true);

      const approved = service.twofa.approveChallenge(pending.challenge.id, {
        method: 'confirm',
      });
      const leaseTtlMs = Date.parse(approved.lease.expiresAt) - clock.currentMs();
      expect(leaseTtlMs).toBe(30_000);

      const ok = service.readSecret({
        name: 'READ_ME',
        lease: approved.lease.token,
        sessionId: 's-read',
      });
      expect(ok.status).toBe('ok');
      if (ok.status !== 'ok') throw new Error('unreachable');
      expect(ok.value).toBe(secretValue);
      expect(ok.leaseId).toBe(approved.lease.leaseId);
      const readEvent = audit.events.find(
        (event) =>
          event.kind === 'decision' &&
          event.action?.kind === 'secret.read' &&
          event.decision?.ruleId === 'secret-read',
      );
      expect(readEvent?.decision?.reason).toContain('plaintextExposed: true');
      expect(JSON.stringify(readEvent)).not.toContain(secretValue);

      expect(() =>
        service.readSecret({
          name: 'READ_ME',
          lease: approved.lease.token,
          sessionId: 's-read',
        }),
      ).toThrowError(expect.objectContaining({ code: 'BM_LEASE_ALREADY_USED' }));
      expect(
        audit.events.some(
          (event) => event.kind === 'alert' && event.decision?.ruleId === '2fa-lease-reused',
        ),
      ).toBe(true);

      clock.advance(30_001);
      expect(() =>
        service.readSecret({
          name: 'READ_ME',
          lease: approved.lease.token,
          sessionId: 's-read',
        }),
      ).toThrowError(expect.objectContaining({ code: 'BM_LEASE_EXPIRED' }));
    } finally {
      service.close();
    }
  });

  it('AC-V-4 补充：MCP bm.secret.read 无租约返回 2FA 错误，批准后一次性返回明文', async () => {
    const { service } = createTestService();
    try {
      const secretValue = 'mcp-read-secret-value';
      service.putEntry({ name: 'MCP_READ', value: secretValue });
      const first = await handleMcpMessage(service, {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'bm.secret.read', arguments: { name: 'MCP_READ', sessionId: 'mcp-s' } },
      });
      const firstText = mcpText(first);
      expect(firstText.isError).toBe(true);
      expect(firstText.parsed.error.code).toBe('BM_SECRET_2FA_REQUIRED');
      expect(firstText.parsed.challengeId).toBeDefined();
      expect(firstText.text).not.toContain(secretValue);

      const approved = service.twofa.approveChallenge(firstText.parsed.challengeId as string, {
        method: 'confirm',
      });
      const second = await handleMcpMessage(service, {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: {
          name: 'bm.secret.read',
          arguments: {
            name: 'MCP_READ',
            lease: approved.lease.token,
            sessionId: 'mcp-s',
          },
        },
      });
      const secondText = mcpText(second);
      expect(secondText.isError).toBe(false);
      expect(secondText.parsed.value).toBe(secretValue);
      const third = await handleMcpMessage(service, {
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: {
          name: 'bm.secret.read',
          arguments: {
            name: 'MCP_READ',
            lease: approved.lease.token,
            sessionId: 'mcp-s',
          },
        },
      });
      const thirdText = mcpText(third);
      expect(thirdText.isError).toBe(true);
      expect(thirdText.parsed.error.code).toBe('BM_LEASE_ALREADY_USED');
    } finally {
      service.close();
    }
  });

  it('AC-V-4 补充：篡改读取目标（name 变化）→ lease 绑定失败', () => {
    const { service } = createTestService();
    try {
      service.putEntry({ name: 'ONE', value: 'value-one' });
      service.putEntry({ name: 'TWO', value: 'value-two' });
      const pending = service.readSecret({ name: 'ONE', sessionId: 's' });
      if (pending.status !== 'pending') throw new Error('expected pending');
      const approved = service.twofa.approveChallenge(pending.challenge.id, { method: 'confirm' });
      expect(() =>
        service.readSecret({ name: 'TWO', lease: approved.lease.token, sessionId: 's' }),
      ).toThrowError(expect.objectContaining({ code: 'BM_LEASE_INTENT_MISMATCH' }));
    } finally {
      service.close();
    }
  });
});

describe('VaultService：策略执行与 MCP 最小面', () => {
  it('features.vault=false / 规则拒绝 / allowUse=false / twoFactor=false 都按策略拒绝并写审计', async () => {
    const disabled = createTestService({ seed: 'policy-disabled' });
    try {
      disabled.service.putEntry({ name: 'API_KEY', value: 'value-1' });
      disabled.service.setConfig({ features: { vault: false, twoFactor: true } });
      await expect(
        disabled.service.useSecret({ name: 'API_KEY', command: 'x', args: [] }),
      ).rejects.toMatchObject({ code: 'BM_VAULT_DISABLED' });
      expect(() => disabled.service.readSecret({ name: 'API_KEY' })).toThrowError(
        expect.objectContaining({ code: 'BM_VAULT_DISABLED' }),
      );
    } finally {
      disabled.service.close();
    }

    const denied = createTestService({
      seed: 'policy-denied',
      config: {
        vault: {
          rules: [
            { id: 'secret-deny-db', name: 'DB_PASSWORD', mode: 'deny', actions: ['read', 'use'] },
          ],
        },
      },
    });
    try {
      denied.service.putEntry({ name: 'DB_PASSWORD', value: 'db-password-value' });
      await expect(
        denied.service.useSecret({ name: 'DB_PASSWORD', command: 'x', args: [] }),
      ).rejects.toMatchObject({ code: 'BM_SECRET_DENIED' });
      expect(() => denied.service.readSecret({ name: 'DB_PASSWORD' })).toThrowError(
        expect.objectContaining({ code: 'BM_SECRET_DENIED' }),
      );
      expect(
        denied.audit.events.some(
          (event) =>
            event.kind === 'decision' &&
            event.decision?.kind === 'deny' &&
            event.decision?.ruleId === 'secret-deny-db',
        ),
      ).toBe(true);
    } finally {
      denied.service.close();
    }

    const noTwoFactor = createTestService({
      seed: 'policy-no-2fa',
      config: { features: { vault: true, twoFactor: false } },
    });
    try {
      noTwoFactor.service.putEntry({ name: 'API_KEY', value: 'value-2' });
      expect(() => noTwoFactor.service.readSecret({ name: 'API_KEY' })).toThrowError(
        expect.objectContaining({ code: 'BM_SECRET_TWO_FACTOR_REQUIRED' }),
      );
    } finally {
      noTwoFactor.service.close();
    }
  });

  it('setConfig 持久化 vault-policy.json 并在重启后生效', () => {
    const dataDir = tempDir();
    const first = createTestService({ dataDir, seed: 'config-persist' });
    first.service.setConfig({
      vault: {
        mode: 'whitelist',
        rules: [{ name: 'API_KEY', mode: 'allow', actions: ['read', 'use'] }],
      },
      twoFactor: { challengeTtlMs: 30_000, readLeaseTtlMs: 20_000 },
      features: { vault: true, twoFactor: true },
    });
    const status = first.service.getStatus();
    expect(status.config.vault.mode).toBe('whitelist');
    expect(status.config.twoFactor.challengeTtlMs).toBe(30_000);
    first.service.close();
    const second = createTestService({ dataDir, seed: 'config-persist' });
    try {
      expect(second.service.getConfigInput().vault.mode).toBe('whitelist');
      expect(second.service.getConfigInput().twoFactor.readLeaseTtlMs).toBe(20_000);
    } finally {
      second.service.close();
    }
  });

  it('MCP tools/list 只暴露 bm.secret.list/use/read；通知 202；未知方法 JSON-RPC 错误', async () => {
    const { service } = createTestService();
    try {
      expect(MCP_TOOL_DEFINITIONS.map((tool) => tool.name)).toEqual([
        'bm.secret.list',
        'bm.secret.use',
        'bm.secret.read',
      ]);
      const init = await handleMcpMessage(service, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test' } },
      });
      expect(
        (init.body as { result: { serverInfo: { name: string } } }).result.serverInfo.name,
      ).toBe('boundary-manager');
      const list = await handleMcpMessage(service, {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      });
      const tools = (list.body as { result: { tools: { name: string }[] } }).result.tools;
      expect(tools.map((tool) => tool.name)).toEqual([
        'bm.secret.list',
        'bm.secret.use',
        'bm.secret.read',
      ]);
      const notification = await handleMcpMessage(service, {
        jsonrpc: '2.0',
        method: 'notifications/initialized',
        params: {},
      });
      expect(notification).toEqual({ status: 202 });
      const unknown = await handleMcpMessage(service, {
        jsonrpc: '2.0',
        id: 3,
        method: 'resources/list',
        params: {},
      });
      expect((unknown.body as { error: { code: number } }).error.code).toBe(-32601);
      const unknownTool = await handleMcpMessage(service, {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'bm.secret.delete_all', arguments: {} },
      });
      expect(mcpText(unknownTool).isError).toBe(true);
    } finally {
      service.close();
    }
  });

  it('MCP bm.secret.use 返回脱敏 JSON 摘要（注入假 runner 验证 env 传递与输出脱敏）', async () => {
    const calls: Array<{ envVar: string; secretValue: string }> = [];
    const runner: CommandRunner = async (input) => {
      calls.push({ envVar: input.envVar, secretValue: input.secretValue });
      return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        durationMs: 7,
        stdout: `echo:${input.secretValue}`,
        stderr: '',
        truncated: false,
      };
    };
    const { service } = createTestService({ commandRunner: runner });
    try {
      const secretValue = 'mcp-use-secret-value';
      service.putEntry({ name: 'USE_ME', value: secretValue });
      const response = await handleMcpMessage(service, {
        jsonrpc: '2.0',
        id: 20,
        method: 'tools/call',
        params: {
          name: 'bm.secret.use',
          arguments: {
            name: 'USE_ME',
            command: 'node',
            args: ['-e', 'noop'],
            purpose: 'mcp-use',
            sessionId: 'mcp-use-session',
          },
        },
      });
      const { text, parsed, isError } = mcpText(response);
      expect(isError).toBe(false);
      expect(calls).toEqual([{ envVar: 'BM_SECRET_USE_ME', secretValue }]);
      expect(parsed.ok).toBe(true);
      expect(parsed.stdout).toBe('echo:[redacted:secret]');
      expect(text).not.toContain(secretValue);
    } finally {
      service.close();
    }
  });

  it('状态接口暴露最小信息且不含任何条目值', () => {
    const { service } = createTestService();
    try {
      service.putEntry({ name: 'API_KEY', value: 'status-secret-value' });
      const status = service.getStatus();
      expect(status).toMatchObject({
        ok: true,
        module: 'vault',
        mcp: { endpoint: '/mcp' },
      });
      expect(status.mcp.tools).toEqual(['bm.secret.list', 'bm.secret.use', 'bm.secret.read']);
      expect(status.kekProvider.id).toBe('memory');
      expect(JSON.stringify(status)).not.toContain('status-secret-value');
    } finally {
      service.close();
    }
  });
});

describe('VaultService 构造与密钥提供器注入', () => {
  it('使用注入的 memory KEK provider（CI 不触碰 DPAPI）', () => {
    const dataDir = tempDir();
    const clock = createClock();
    const audit = createFakeAudit();
    const service = new VaultService({
      dataDir,
      kekProvider: createMemoryKekProvider(keyFromSeed('injected-key')),
      ownerUserSid: 'S-1-5-21-injected',
      audit,
      now: clock.now,
    });
    try {
      service.putEntry({ name: 'X', value: 'value-x' });
      expect(service.store.decryptedValue('X').value).toBe('value-x');
      expect(service.getStatus().kekProvider).toMatchObject({ id: 'memory', osBound: false });
    } finally {
      service.close();
    }
  });
});
