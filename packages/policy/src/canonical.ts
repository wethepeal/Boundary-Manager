/**
 * 规范 JSON 序列化：对象键按 UTF-16 码元排序、无多余空白、数组保序。
 * 快照签名与审计事件哈希都依赖它，跨进程必须得到逐字节一致的结果。
 * 仅支持 JSON 可表达的值（null / boolean / finite number / string / array / plain object）。
 */
export function canonicalJson(value: unknown): string {
  const serialized = serialize(value, new Set<object>());
  if (serialized === undefined) {
    throw new TypeError('canonicalJson: value is not JSON-serializable');
  }
  return serialized;
}

function serialize(value: unknown, seen: Set<object>): string | undefined {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) {
        throw new TypeError('canonicalJson: non-finite numbers are not supported');
      }
      return JSON.stringify(value);
    case 'bigint':
      throw new TypeError('canonicalJson: bigint is not JSON-serializable');
    case 'undefined':
    case 'function':
    case 'symbol':
      return undefined;
    case 'object': {
      if (seen.has(value)) throw new TypeError('canonicalJson: cyclic structure');
      seen.add(value);
      try {
        if (Array.isArray(value)) {
          const items = value.map((item) => serialize(item, seen) ?? 'null');
          return `[${items.join(',')}]`;
        }
        const prototype = Object.getPrototypeOf(value) as unknown;
        if (prototype !== Object.prototype && prototype !== null) {
          throw new TypeError('canonicalJson: only plain objects are supported');
        }
        const record = value as Record<string, unknown>;
        const keys = Object.keys(record).sort();
        const parts: string[] = [];
        for (const key of keys) {
          const item = serialize(record[key], seen);
          if (item === undefined) continue;
          parts.push(`${JSON.stringify(key)}:${item}`);
        }
        return `{${parts.join(',')}}`;
      } finally {
        seen.delete(value);
      }
    }
    default:
      throw new TypeError('canonicalJson: unsupported value type');
  }
}
