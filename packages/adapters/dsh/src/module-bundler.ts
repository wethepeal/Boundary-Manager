import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import { dirname, relative, resolve, sep } from 'node:path';

const BUILTINS = new Set<string>([
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
  'node:test',
]);

function isBuiltin(specifier: string): boolean {
  return specifier.startsWith('node:') || BUILTINS.has(specifier);
}

function toPosix(value: string): string {
  return value.split(sep).join('/');
}

function specifierFromLine(line: string): string | undefined {
  if (!/^\s*(?:import|export)\b/.test(line)) return undefined;
  const match = /^(\s*(?:import|export)\s+(?:[^'"]+?\s+from\s+)?)(['"])([^'"]+)\2(.*)$/.exec(line);
  return match?.[3];
}

/**
 * 无子进程的轻量模块打包器：
 * 从编译产物 plugin.js 出发，复制所有相对/workspace 依赖到 bundle/shield/，
 * 并把 import/export 的模块说明符改写成产物内的相对路径。
 * 输入是 Node 24 可直接执行的 ESM，输出仍是 ESM；仅依赖 node:* 内建模块。
 */
export function collectPluginModules(entryFile: string): {
  readonly plugin: string;
  readonly modules: Readonly<Record<string, string>>;
} {
  if (!existsSync(entryFile)) {
    throw new Error(`BM_BUNDLE_ENTRY_MISSING: 缺少插件编译产物 ${entryFile}；请先执行构建`);
  }
  const outputs = new Map<string, string>();
  const files = new Map<string, string>();
  const queue: string[] = [];
  let counter = 0;
  const register = (file: string, outputPath: string): string => {
    const canonical = realpathSync.native(file);
    const existing = outputs.get(canonical);
    if (existing !== undefined) return existing;
    outputs.set(canonical, outputPath);
    queue.push(canonical);
    return outputPath;
  };

  register(entryFile, 'plugin.js');
  while (queue.length > 0) {
    const file = queue.shift();
    if (file === undefined) break;
    const outputPath = outputs.get(file);
    if (outputPath === undefined) continue;
    const req = createRequire(file);
    const source = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const transformed = source
      .split('\n')
      .map((line) => {
        const specifier = specifierFromLine(line);
        if (specifier === undefined || isBuiltin(specifier)) return line;
        let resolved: string;
        if (specifier.startsWith('.') || specifier.startsWith('/')) {
          resolved = resolve(dirname(file), specifier);
        } else {
          try {
            resolved = req.resolve(specifier);
          } catch (error) {
            throw new Error(
              `BM_BUNDLE_RESOLVE_FAILED: 无法解析模块 ${specifier}（来自 ${file}）：${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        }
        if (!existsSync(resolved)) {
          throw new Error(`BM_BUNDLE_RESOLVE_FAILED: 模块文件不存在 ${resolved}`);
        }
        if (!/\.(?:m?js|cjs)$/i.test(resolved)) {
          throw new Error(`BM_BUNDLE_UNSUPPORTED_MODULE: 仅支持 JS 模块，遇到 ${resolved}`);
        }
        let depOutput = outputs.get(realpathSync.native(resolved));
        if (depOutput === undefined) {
          depOutput = `shield/${counter}.js`;
          counter += 1;
          depOutput = register(resolved, depOutput);
        }
        let relativePath = toPosix(relative(dirname(outputPath), depOutput));
        if (!relativePath.startsWith('.')) relativePath = `./${relativePath}`;
        const prefix = line.slice(0, line.indexOf(specifier) - 1);
        const quote = line[line.indexOf(specifier) - 1] ?? "'";
        const suffix = line.slice(line.indexOf(specifier) + specifier.length + 1);
        return `${prefix}${quote}${relativePath}${quote}${suffix}`;
      })
      .join('\n');
    files.set(outputPath, transformed);
  }
  const modules: Record<string, string> = {};
  for (const [key, value] of files.entries()) {
    if (key.startsWith('shield/')) modules[key] = value;
  }
  return { plugin: files.get('plugin.js') ?? '', modules };
}
