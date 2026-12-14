export type GuardLevel = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

export type GuardPermission = 'read' | 'write' | 'exec';

export const GUARD_READ = 4;
export const GUARD_WRITE = 2;
export const GUARD_EXEC = 1;

export interface GuardBits {
  readonly read: boolean;
  readonly write: boolean;
  readonly exec: boolean;
}

export function isGuardLevel(value: unknown): value is GuardLevel {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 7;
}

export function levelToBits(level: GuardLevel): GuardBits {
  return {
    read: (level & GUARD_READ) !== 0,
    write: (level & GUARD_WRITE) !== 0,
    exec: (level & GUARD_EXEC) !== 0,
  };
}

export function bitsToLevel(bits: GuardBits): GuardLevel {
  return ((bits.read ? GUARD_READ : 0) |
    (bits.write ? GUARD_WRITE : 0) |
    (bits.exec ? GUARD_EXEC : 0)) as GuardLevel;
}

export function hasGuardPermission(level: GuardLevel, permission: GuardPermission): boolean {
  switch (permission) {
    case 'read':
      return (level & GUARD_READ) !== 0;
    case 'write':
      return (level & GUARD_WRITE) !== 0;
    case 'exec':
      return (level & GUARD_EXEC) !== 0;
  }
}

export function levelLabel(level: GuardLevel): string {
  return `${level & GUARD_READ ? 'r' : '-'}${level & GUARD_WRITE ? 'w' : '-'}${
    level & GUARD_EXEC ? 'e' : '-'
  }`;
}

/** 同级规则冲突时取更严格者：权限位按位与，只保留双方都允许的权限。 */
export function strictestLevel(levels: readonly GuardLevel[]): GuardLevel {
  if (levels.length === 0) return 0;
  let result = 7;
  for (const level of levels) result &= level;
  return result as GuardLevel;
}
