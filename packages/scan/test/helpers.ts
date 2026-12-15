import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const tempRoots: string[] = [];

export function tempDir(prefix = 'bm-scan-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

export function writeFile(root: string, relativePath: string, content: string | Buffer): string {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  return target;
}

export function cleanupTempRoots(): void {
  for (const root of tempRoots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

export const BENIGN_LINE_COUNT = 1600;

/** 构造 1600 行良性代码/文档，用作假阳性样本（无真实密钥）。 */
export function buildBenignLines(): string[] {
  const lines: string[] = [];
  const add = (line: string): void => {
    lines.push(line);
  };
  for (let i = 0; i < 80; i += 1) {
    add(`// module ${i}: see https://docs.example.com/guide/section-${i} for details`);
    add(
      `const id_${i} = "${String(i).padStart(8, '0')}-1234-4abc-9def-${String(i).padStart(12, '0')}";`,
    );
    add(`const sha_${i} = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";`);
    add(`const md5_${i} = "d41d8cd98f00b204e9800998ecf8427e";`);
    add(`const color_${i} = "#a1b2c3"; /* CSS color ${i} */`);
    add(`const api_key_${i} = process.env.API_KEY_${i} ?? "";`);
    add(`password: changeme`);
    add(`const placeholder_${i} = "your_api_key_here_${i}";`);
    add(`const url_${i} = "https://example.com/assets/${i}/script.min.js?v=1234567890abcdef";`);
    add(
      `import { readFileSync as readFile_${i} } from "node:fs"; // long identifier readFile_${i}_helper_function`,
    );
    add(`export interface Options${i} { readonly timeoutMs?: number; readonly retries?: number; }`);
    add(`  description: "用户服务模块，负责查询用户信息并返回结果（第 ${i} 条）",`);
    add(
      `const data_${i} = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";`,
    );
    add(`export const version_${i} = "v1.2.3-beta.${i}";`);
    add(`const date_${i} = new Date("2026-12-16T00:00:00.000Z");`);
    add(`// commit e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 (${i})`);
    add(`const css_class_${i} = "bm-feature-card--wide bm-mode-${i}";`);
    add(`const long_word_${i} = "internationalizationlocalizationconfiguration_${i}";`);
    add(`const ratio_${i} = 172.15; // out of private range, not an IP`);
    add(`const phone_like_${i} = 1234567890123456789012345; // long numeric id`);
  }
  return lines;
}
