import { createHash } from 'node:crypto';

export function canonicalString(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return JSON.stringify(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalString(item))).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalString(record[key])}`);
    return `{${entries.join(',')}}`;
  }
  return 'null';
}

export interface SecretIntentInput {
  readonly action: 'secret.read' | 'secret.use' | 'release.publish' | 'auth.login' | string;
  readonly name?: string;
  readonly sessionId?: string;
  readonly purpose?: string;
  readonly commandDigest?: string;
  readonly extra?: unknown;
}

/** 把动作/目标/参数固定成稳定的意图摘要（用于 2FA 绑定）。 */
export function intentDigestOf(input: SecretIntentInput): string {
  const payload = {
    v: 1,
    action: input.action,
    ...(input.name === undefined ? {} : { name: input.name }),
    sessionId: input.sessionId ?? 'unknown',
    ...(input.purpose === undefined ? {} : { purpose: input.purpose }),
    ...(input.commandDigest === undefined ? {} : { commandDigest: input.commandDigest }),
    ...(input.extra === undefined ? {} : { extra: input.extra }),
  };
  return `sha256:${sha256Hex(canonicalString(payload))}`;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}
