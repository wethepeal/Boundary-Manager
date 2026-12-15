import { readFileSync } from 'node:fs';
import YAML from 'yaml';
import { validateAppPolicy } from '@boundary-manager/app';
import { validateGuardPolicy, type GuardPolicyConfig } from '@boundary-manager/guard';
import { validateNetPolicy } from '@boundary-manager/net';
import { validateTwoFactorPolicy, validateVaultPolicy } from '@boundary-manager/vault';
import {
  BoundaryConfigError,
  DSH_DEFAULT_PACKAGE_VERSION,
  type BoundaryConfig,
  type BoundaryConfigIssue,
  type FeatureName,
  type ResolvedBoundaryConfig,
} from './types.js';

export const FEATURE_NAMES: readonly FeatureName[] = Object.freeze([
  'guard',
  'net',
  'app',
  'vault',
  'twoFactor',
  'scan',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSemver(value: string): boolean {
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value);
}

export function validateBoundaryConfig(input: unknown): BoundaryConfigIssue[] {
  const issues: BoundaryConfigIssue[] = [];
  if (!isRecord(input)) {
    return [
      {
        code: 'BM_CONFIG_INVALID',
        path: 'config',
        message: '配置必须是 YAML/JSON 对象',
      },
    ];
  }
  if (input.version !== 1) {
    issues.push({
      code: 'BM_CONFIG_INVALID',
      path: 'config.version',
      message: 'version 必须为 1',
    });
  }
  if (input.target !== 'dsh') {
    issues.push({
      code: 'BM_CONFIG_UNSUPPORTED_TARGET',
      path: 'config.target',
      message: 'M2 仅支持 target: dsh（codex / claude-code 为 v2 预留）',
    });
  }
  if (input.profile !== undefined && (typeof input.profile !== 'string' || input.profile === '')) {
    issues.push({
      code: 'BM_CONFIG_INVALID',
      path: 'config.profile',
      message: 'profile 若存在必须是非空字符串',
    });
  }

  if (!isRecord(input.guard)) {
    issues.push({
      code: 'BM_CONFIG_INVALID',
      path: 'config.guard',
      message: 'guard 配置必须是对象',
    });
  } else {
    issues.push(...validateGuardPolicy(input.guard));
  }

  if (input.net !== undefined) {
    issues.push(...validateNetPolicy(input.net));
  }
  if (input.app !== undefined) {
    issues.push(...validateAppPolicy(input.app));
  }
  if (input.vault !== undefined) {
    issues.push(...validateVaultPolicy(input.vault));
  }
  if (input.twoFactor !== undefined) {
    issues.push(...validateTwoFactorPolicy(input.twoFactor));
  }

  if (input.artifact !== undefined) {
    if (!isRecord(input.artifact)) {
      issues.push({
        code: 'BM_CONFIG_INVALID',
        path: 'config.artifact',
        message: 'artifact 必须是对象',
      });
    } else {
      const artifact = input.artifact;
      if (
        artifact.packageVersion !== undefined &&
        (typeof artifact.packageVersion !== 'string' || !isSemver(artifact.packageVersion))
      ) {
        issues.push({
          code: 'BM_CONFIG_INVALID',
          path: 'config.artifact.packageVersion',
          message: 'packageVersion 必须是合法 SemVer',
        });
      }
      for (const key of ['includeOfflineSnapshot', 'autoStartDaemon'] as const) {
        if (artifact[key] !== undefined && typeof artifact[key] !== 'boolean') {
          issues.push({
            code: 'BM_CONFIG_INVALID',
            path: `config.artifact.${key}`,
            message: `${key} 必须是布尔值`,
          });
        }
      }
      if (
        artifact.mcpPortPolicy !== undefined &&
        !['none', 'placeholder'].includes(artifact.mcpPortPolicy as string)
      ) {
        issues.push({
          code: 'BM_CONFIG_INVALID',
          path: 'config.artifact.mcpPortPolicy',
          message: 'M2 仅支持 none | placeholder',
        });
      }
    }
  }

  if (input.snapshot !== undefined) {
    if (!isRecord(input.snapshot)) {
      issues.push({
        code: 'BM_CONFIG_INVALID',
        path: 'config.snapshot',
        message: 'snapshot 必须是对象',
      });
    } else if (
      input.snapshot.ttlSeconds !== undefined &&
      (typeof input.snapshot.ttlSeconds !== 'number' ||
        !Number.isFinite(input.snapshot.ttlSeconds) ||
        input.snapshot.ttlSeconds <= 0)
    ) {
      issues.push({
        code: 'BM_CONFIG_INVALID',
        path: 'config.snapshot.ttlSeconds',
        message: 'ttlSeconds 必须是正数',
      });
    }
  }

  if (input.evidence !== undefined) {
    if (!isRecord(input.evidence)) {
      issues.push({
        code: 'BM_CONFIG_INVALID',
        path: 'config.evidence',
        message: 'evidence 必须是对象',
      });
    } else {
      for (const key of ['auditAll', 'signWithDeviceKey', 'includeDeclarations'] as const) {
        if (input.evidence[key] !== undefined && typeof input.evidence[key] !== 'boolean') {
          issues.push({
            code: 'BM_CONFIG_INVALID',
            path: `config.evidence.${key}`,
            message: `${key} 必须是布尔值`,
          });
        }
      }
      if (
        input.evidence.retentionDays !== undefined &&
        (typeof input.evidence.retentionDays !== 'number' ||
          !Number.isInteger(input.evidence.retentionDays) ||
          input.evidence.retentionDays <= 0)
      ) {
        issues.push({
          code: 'BM_CONFIG_INVALID',
          path: 'config.evidence.retentionDays',
          message: 'retentionDays 必须是正整数',
        });
      }
    }
  }

  if (input.features !== undefined) {
    if (!isRecord(input.features)) {
      issues.push({
        code: 'BM_CONFIG_INVALID',
        path: 'config.features',
        message: 'features 必须是对象',
      });
    } else {
      for (const feature of FEATURE_NAMES) {
        const value = input.features[feature];
        if (value !== undefined && typeof value !== 'boolean') {
          issues.push({
            code: 'BM_CONFIG_INVALID',
            path: `config.features.${feature}`,
            message: `${feature} 必须是布尔值`,
          });
        }
        if (
          value === true &&
          feature !== 'guard' &&
          feature !== 'net' &&
          feature !== 'app' &&
          feature !== 'vault' &&
          feature !== 'twoFactor'
        ) {
          issues.push({
            code: 'BM_FEATURE_NOT_IMPLEMENTED',
            path: `config.features.${feature}`,
            message: `${feature} 尚未实现（当前支持 guard / net / app / vault / twoFactor）`,
          });
        }
      }
    }
  }
  return issues;
}

/** 解析 YAML/JSON 文本并校验；YAML 是默认的人类可读配置格式。 */
export function parseBoundaryConfigText(text: string, source = 'config.yaml'): BoundaryConfig {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new BoundaryConfigError([
      {
        code: 'BM_CONFIG_EMPTY',
        path: source,
        message: '配置文件为空',
      },
    ]);
  }
  let parsed: unknown;
  if (source.toLowerCase().endsWith('.json') || /^\s*[{[]/.test(text)) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch (error) {
      throw new BoundaryConfigError([
        {
          code: 'BM_CONFIG_PARSE',
          path: source,
          message: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}`,
        },
      ]);
    }
  } else {
    try {
      parsed = YAML.parse(text) as unknown;
    } catch (error) {
      throw new BoundaryConfigError([
        {
          code: 'BM_CONFIG_PARSE',
          path: source,
          message: `YAML 解析失败：${error instanceof Error ? error.message : String(error)}`,
        },
      ]);
    }
  }
  const issues = validateBoundaryConfig(parsed);
  if (issues.length > 0) throw new BoundaryConfigError(issues);
  return parsed as BoundaryConfig;
}

export function loadBoundaryConfigFile(filePath: string): BoundaryConfig {
  let text: string;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new BoundaryConfigError([
      {
        code: 'BM_CONFIG_READ_FAILED',
        path: filePath,
        message: `无法读取配置文件：${error instanceof Error ? error.message : String(error)}`,
      },
    ]);
  }
  return parseBoundaryConfigText(text, filePath);
}

export function stringifyBoundaryConfig(config: BoundaryConfig): string {
  const issues = validateBoundaryConfig(config);
  if (issues.length > 0) throw new BoundaryConfigError(issues);
  return YAML.stringify(config, { lineWidth: 0 });
}

/** 补全默认值，供生成器与 Studio 使用。 */
export function resolveBoundaryConfig(config: BoundaryConfig): ResolvedBoundaryConfig {
  const issues = validateBoundaryConfig(config);
  if (issues.length > 0) throw new BoundaryConfigError(issues);
  const guard: GuardPolicyConfig = config.guard ?? {};
  const features: Record<FeatureName, boolean> = {
    guard: config.features?.guard !== false,
    net: config.features?.net === true,
    app: config.features?.app === true,
    vault: config.features?.vault === true,
    twoFactor: config.features?.twoFactor === true,
    scan: config.features?.scan === true,
  };
  return {
    version: 1,
    profile: config.profile ?? 'work',
    target: 'dsh',
    guard: {
      defaults: {
        unmatched: guard.defaults?.unmatched ?? 'allow',
        degradedMode: guard.defaults?.degradedMode ?? 'deny',
      },
      rules: guard.rules ?? [],
      execAllowlist: guard.execAllowlist ?? [],
    },
    ...(config.net === undefined ? {} : { net: config.net }),
    ...(config.app === undefined ? {} : { app: config.app }),
    ...(config.vault === undefined ? {} : { vault: config.vault }),
    ...(config.twoFactor === undefined ? {} : { twoFactor: config.twoFactor }),
    artifact: {
      packageVersion: config.artifact?.packageVersion ?? DSH_DEFAULT_PACKAGE_VERSION,
      includeOfflineSnapshot: config.artifact?.includeOfflineSnapshot !== false,
      autoStartDaemon: config.artifact?.autoStartDaemon === true,
      mcpPortPolicy: config.artifact?.mcpPortPolicy ?? 'none',
    },
    snapshot: {
      ttlSeconds: config.snapshot?.ttlSeconds ?? 24 * 60 * 60,
    },
    evidence: {
      auditAll: config.evidence?.auditAll !== false,
      signWithDeviceKey: config.evidence?.signWithDeviceKey !== false,
      includeDeclarations: config.evidence?.includeDeclarations !== false,
      retentionDays: config.evidence?.retentionDays ?? 180,
    },
    features,
  };
}

/** Studio 的默认配置：守卫已启用但没有任何规则（默认不阻断正常开发）。 */
export function createDefaultBoundaryConfig(profile = 'work'): BoundaryConfig {
  return {
    version: 1,
    profile,
    target: 'dsh',
    guard: {
      defaults: { unmatched: 'allow', degradedMode: 'deny' },
      rules: [],
      execAllowlist: [],
    },
    features: {
      guard: true,
      net: false,
      app: false,
      vault: false,
      twoFactor: false,
      scan: false,
    },
  };
}
