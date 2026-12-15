import {
  DEFAULT_CHALLENGE_TTL_MS,
  DEFAULT_LEASE_TTL_MS,
  DEFAULT_PROTECTED_PATHS,
  DEFAULT_READ_LEASE_TTL_MS,
  DEFAULT_REMEMBER_TTL_MS,
  DEFAULT_TOTP_DIGITS,
  DEFAULT_TOTP_LOCK_MS,
  DEFAULT_TOTP_MAX_FAILURES,
  DEFAULT_TOTP_PERIOD_SECONDS,
  VAULT_SETTINGS_RULE_ID,
  VaultConfigError,
  type NormalizedTwoFactorPolicy,
  type NormalizedVaultPolicy,
  type SecretAction,
  type SecretRuleConfig,
  type TwoFactorPolicyConfig,
  type VaultConfigIssue,
  type VaultPolicyConfig,
} from './types.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function issue(issues: VaultConfigIssue[], code: string, path: string, message: string): void {
  issues.push({ code, path, message });
}

function validatePositiveInt(
  value: unknown,
  path: string,
  issues: VaultConfigIssue[],
  min: number,
  max: number,
): void {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    issue(issues, 'BM_VAULT_INVALID_POLICY', path, `必须是 ${min}–${max} 的整数`);
  }
}

function validateRule(rule: unknown, index: number, issues: VaultConfigIssue[]): void {
  const field = `vault.rules[${index}]`;
  if (!isRecord(rule)) {
    issue(issues, 'BM_VAULT_INVALID_RULE', field, '规则必须是对象');
    return;
  }
  if (rule.id !== undefined) {
    if (typeof rule.id !== 'string' || rule.id.trim() === '') {
      issue(issues, 'BM_VAULT_INVALID_RULE', `${field}.id`, 'id 若存在必须是非空字符串');
    } else if (rule.id.trim() === VAULT_SETTINGS_RULE_ID) {
      issue(
        issues,
        'BM_VAULT_INVALID_RULE',
        `${field}.id`,
        `id 不能使用保留值：${VAULT_SETTINGS_RULE_ID}`,
      );
    }
  }
  if (
    typeof rule.name !== 'string' ||
    rule.name.trim() === '' ||
    (rule.name !== '*' && /\s/.test(rule.name))
  ) {
    issue(issues, 'BM_VAULT_INVALID_RULE', `${field}.name`, 'name 必须是非空字符串或 *');
  }
  if (rule.mode !== 'allow' && rule.mode !== 'deny') {
    issue(issues, 'BM_VAULT_INVALID_RULE', `${field}.mode`, 'mode 必须是 allow | deny');
  }
  if (rule.actions !== undefined) {
    if (!Array.isArray(rule.actions) || rule.actions.length === 0) {
      issue(issues, 'BM_VAULT_INVALID_RULE', `${field}.actions`, 'actions 必须是非空数组');
    } else {
      rule.actions.forEach((action, actionIndex) => {
        if (action !== 'read' && action !== 'use') {
          issue(
            issues,
            'BM_VAULT_INVALID_RULE',
            `${field}.actions[${actionIndex}]`,
            'action 只能是 read | use',
          );
        }
      });
    }
  }
  if (rule.enabled !== undefined && typeof rule.enabled !== 'boolean') {
    issue(issues, 'BM_VAULT_INVALID_RULE', `${field}.enabled`, 'enabled 必须是布尔值');
  }
  if (rule.note !== undefined && typeof rule.note !== 'string') {
    issue(issues, 'BM_VAULT_INVALID_RULE', `${field}.note`, 'note 必须是字符串');
  }
}

export function validateVaultPolicy(input: unknown): VaultConfigIssue[] {
  if (input === undefined) return [];
  const issues: VaultConfigIssue[] = [];
  if (!isRecord(input)) {
    issue(issues, 'BM_VAULT_INVALID_POLICY', 'vault', 'vault 配置必须是对象');
    return issues;
  }
  if (input.mode !== undefined && input.mode !== 'blacklist' && input.mode !== 'whitelist') {
    issue(issues, 'BM_VAULT_INVALID_POLICY', 'vault.mode', 'mode 必须是 blacklist | whitelist');
  }
  for (const key of ['allowUse', 'readRequiresTwoFactor'] as const) {
    if (input[key] !== undefined && typeof input[key] !== 'boolean') {
      issue(issues, 'BM_VAULT_INVALID_POLICY', `vault.${key}`, `${key} 必须是布尔值`);
    }
  }
  if (input.rules !== undefined) {
    if (!Array.isArray(input.rules)) {
      issue(issues, 'BM_VAULT_INVALID_POLICY', 'vault.rules', 'rules 必须是数组');
    } else {
      input.rules.forEach((rule, index) => validateRule(rule, index, issues));
    }
  }
  if (input.protectedPaths !== undefined) {
    if (!Array.isArray(input.protectedPaths)) {
      issue(issues, 'BM_VAULT_INVALID_POLICY', 'vault.protectedPaths', 'protectedPaths 必须是数组');
    } else {
      input.protectedPaths.forEach((item, index) => {
        if (typeof item !== 'string' || item.trim() === '') {
          issue(
            issues,
            'BM_VAULT_INVALID_POLICY',
            `vault.protectedPaths[${index}]`,
            '必须是非空字符串',
          );
        }
      });
    }
  }
  return issues;
}

export function validateTwoFactorPolicy(input: unknown): VaultConfigIssue[] {
  if (input === undefined) return [];
  const issues: VaultConfigIssue[] = [];
  if (!isRecord(input)) {
    issue(issues, 'BM_TWOFA_INVALID_POLICY', 'twoFactor', 'twoFactor 配置必须是对象');
    return issues;
  }
  validatePositiveInt(input.challengeTtlMs, 'twoFactor.challengeTtlMs', issues, 1000, 3_600_000);
  validatePositiveInt(input.leaseTtlMs, 'twoFactor.leaseTtlMs', issues, 1000, 3_600_000);
  validatePositiveInt(input.readLeaseTtlMs, 'twoFactor.readLeaseTtlMs', issues, 1000, 3_600_000);
  validatePositiveInt(input.rememberTtlMs, 'twoFactor.rememberTtlMs', issues, 1000, 3_600_000);
  validatePositiveInt(input.totpMaxFailures, 'twoFactor.totpMaxFailures', issues, 1, 20);
  validatePositiveInt(input.totpLockMs, 'twoFactor.totpLockMs', issues, 1000, 86_400_000);
  validatePositiveInt(input.totpPeriodSeconds, 'twoFactor.totpPeriodSeconds', issues, 10, 120);
  validatePositiveInt(input.totpDigits, 'twoFactor.totpDigits', issues, 6, 8);
  return issues;
}

export function normalizeVaultPolicy(config: VaultPolicyConfig | undefined): NormalizedVaultPolicy {
  const input = config ?? {};
  const rules: (SecretRuleConfig & {
    readonly actions: readonly SecretAction[];
    readonly enabled: boolean;
  })[] = (input.rules ?? []).map((rule) => ({
    ...(rule.id === undefined ? {} : { id: rule.id }),
    name: rule.name,
    mode: rule.mode,
    actions: rule.actions === undefined ? (['read', 'use'] as const) : [...rule.actions],
    enabled: rule.enabled !== false,
    ...(rule.note === undefined ? {} : { note: rule.note }),
  }));
  return {
    mode: input.mode ?? 'blacklist',
    allowUse: input.allowUse !== false,
    readRequiresTwoFactor: input.readRequiresTwoFactor !== false,
    rules,
    protectedPaths:
      input.protectedPaths === undefined
        ? [...DEFAULT_PROTECTED_PATHS]
        : input.protectedPaths.map((item) => item.trim()),
  };
}

export function normalizeTwoFactorPolicy(
  config: TwoFactorPolicyConfig | undefined,
): NormalizedTwoFactorPolicy {
  const input = config ?? {};
  return {
    challengeTtlMs: input.challengeTtlMs ?? DEFAULT_CHALLENGE_TTL_MS,
    leaseTtlMs: input.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS,
    readLeaseTtlMs: input.readLeaseTtlMs ?? DEFAULT_READ_LEASE_TTL_MS,
    rememberTtlMs: input.rememberTtlMs ?? DEFAULT_REMEMBER_TTL_MS,
    totpMaxFailures: input.totpMaxFailures ?? DEFAULT_TOTP_MAX_FAILURES,
    totpLockMs: input.totpLockMs ?? DEFAULT_TOTP_LOCK_MS,
    totpPeriodSeconds: input.totpPeriodSeconds ?? DEFAULT_TOTP_PERIOD_SECONDS,
    totpDigits: input.totpDigits ?? DEFAULT_TOTP_DIGITS,
  };
}

export interface CompiledVaultRule {
  readonly id: string;
  readonly kind: 'secret';
  readonly params: Record<string, unknown>;
}

export function compileVaultPolicyRules(
  config: VaultPolicyConfig | undefined,
  options: { readonly twoFactorEnabled?: boolean } = {},
): readonly CompiledVaultRule[] {
  const issues = validateVaultPolicy(config);
  if (issues.length > 0) throw new VaultConfigError(issues);
  const policy = normalizeVaultPolicy(config);
  const rules: CompiledVaultRule[] = [
    {
      id: VAULT_SETTINGS_RULE_ID,
      kind: 'secret',
      params: {
        type: 'settings',
        mode: policy.mode,
        allowUse: policy.allowUse,
        readRequiresTwoFactor: policy.readRequiresTwoFactor,
        twoFactorEnabled: options.twoFactorEnabled === true,
        protectedPaths: [...policy.protectedPaths],
      },
    },
  ];
  policy.rules.forEach((rule, index) => {
    const ruleId = rule.id ?? `vault-rule-${index + 1}`;
    rules.push({
      id: ruleId,
      kind: 'secret',
      params: {
        type: 'secret-rule',
        ruleId,
        name: rule.name,
        mode: rule.mode,
        actions: [...rule.actions],
        enabled: rule.enabled,
        ...(rule.note === undefined ? {} : { note: rule.note }),
      },
    });
  });
  return rules;
}

export function publicVaultPolicy(policy: NormalizedVaultPolicy): {
  readonly mode: NormalizedVaultPolicy['mode'];
  readonly allowUse: boolean;
  readonly readRequiresTwoFactor: boolean;
  readonly protectedPaths: readonly string[];
  readonly rules: readonly {
    readonly id?: string;
    readonly name: string;
    readonly mode: 'allow' | 'deny';
    readonly actions: readonly SecretAction[];
    readonly enabled: boolean;
    readonly note?: string;
  }[];
} {
  return {
    mode: policy.mode,
    allowUse: policy.allowUse,
    readRequiresTwoFactor: policy.readRequiresTwoFactor,
    protectedPaths: [...policy.protectedPaths],
    rules: policy.rules.map((rule) => ({
      ...(rule.id === undefined ? {} : { id: rule.id }),
      name: rule.name,
      mode: rule.mode,
      actions: [...rule.actions],
      enabled: rule.enabled,
      ...(rule.note === undefined ? {} : { note: rule.note }),
    })),
  };
}
