import type { AppMatchBy, NormalizedAppRule } from './types.js';

/** 匹配输入：工具参数级只有 name/exe（同一个字符串）；后台进程可带签名者与哈希。 */
export interface AppMatchInput {
  readonly name?: string;
  readonly exe?: string;
  readonly productName?: string;
  readonly signer?: string;
  readonly hash?: string;
  readonly aliases?: readonly string[];
}

export interface AppMatchRuleLike {
  readonly matchBy: AppMatchBy;
  readonly value: string;
}

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\\/g, '/');
}

function stripExe(value: string): string {
  return value.endsWith('.exe') ? value.slice(0, -4) : value;
}

function basename(value: string): string {
  const normalized = normalizeText(value);
  const slash = normalized.lastIndexOf('/');
  return slash === -1 ? normalized : normalized.slice(slash + 1);
}

function nameKeys(value: string): string[] {
  const normalized = normalizeText(value);
  if (normalized === '') return [];
  const base = basename(value);
  return [normalized, stripExe(normalized), base, stripExe(base)].filter(
    (item, index, all) => item !== '' && all.indexOf(item) === index,
  );
}

function intersects(left: readonly string[], right: readonly string[]): boolean {
  const set = new Set(left);
  return right.some((item) => set.has(item));
}

function exeKeys(input: AppMatchInput): string[] {
  const keys: string[] = [];
  for (const value of [input.exe, input.name, ...(input.aliases ?? [])]) {
    if (typeof value !== 'string' || value.trim() === '') continue;
    keys.push(...nameKeys(value));
  }
  return [...new Set(keys)];
}

function displayNameKeys(input: AppMatchInput): string[] {
  const keys: string[] = [];
  for (const value of [input.name, input.productName, ...(input.aliases ?? [])]) {
    if (typeof value !== 'string' || value.trim() === '') continue;
    keys.push(...nameKeys(value));
  }
  if (typeof input.exe === 'string' && input.exe.trim() !== '') {
    keys.push(...nameKeys(input.exe));
  }
  return [...new Set(keys)];
}

/**
 * 单条 AppRule 的匹配（纯函数）：
 * - exe：规则值不含路径分隔符时按 basename 匹配（忽略大小写与 .exe 后缀）；
 *   含路径分隔符时要求规范化后的完整路径相等。
 * - name：匹配显示名 / 产品名 / 进程名（忽略大小写与 .exe）。
 * - signer：输入签名者主体包含规则值（忽略大小写）即命中；工具参数级没有签名者 → 不命中。
 * - hash：输入 SHA256 与规则值相等（忽略大小写）；工具参数级没有哈希 → 不命中。
 */
export function matchAppRule(rule: AppMatchRuleLike, input: AppMatchInput): boolean {
  const value = rule.value.trim();
  if (value === '') return false;
  switch (rule.matchBy) {
    case 'exe': {
      const ruleValue = normalizeText(value);
      if (ruleValue.includes('/')) {
        const candidates = [input.exe, input.name, ...(input.aliases ?? [])]
          .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
          .map(normalizeText);
        return candidates.includes(ruleValue);
      }
      return intersects(exeKeys(input), nameKeys(value));
    }
    case 'name': {
      return intersects(displayNameKeys(input), nameKeys(value));
    }
    case 'signer': {
      if (typeof input.signer !== 'string' || input.signer.trim() === '') return false;
      return normalizeText(input.signer).includes(normalizeText(value));
    }
    case 'hash': {
      if (typeof input.hash !== 'string' || input.hash.trim() === '') return false;
      return input.hash.trim().toLowerCase() === value.toLowerCase();
    }
  }
}

/** 找出第一条命中的规则；rules 顺序即配置顺序（先到先得）。 */
export function findMatchingAppRule<T extends AppMatchRuleLike>(
  rules: readonly T[],
  input: AppMatchInput,
): T | undefined {
  for (const rule of rules) {
    if (matchAppRule(rule, input)) return rule;
  }
  return undefined;
}

/** 工具参数级匹配输入：只有一个目标字符串（如 computer_apps launch 的 query）。 */
export function toolAppMatchInput(target: string): AppMatchInput {
  return { name: target, exe: target };
}

/** 从进程名剥离路径与 .exe，用于展示/匹配辅助。 */
export function appBaseName(value: string): string {
  return stripExe(basename(value));
}

export type AppNormalizedRule = NormalizedAppRule;
