import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PolicySnapshot } from '@boundary-manager/core';
import { resolveBoundaryConfig } from './config.js';
import {
  DSH_ADAPTER_VERSION,
  DSH_BUNDLE_NAME,
  DSH_ENGINES_RANGE,
  type BoundaryConfig,
  type DshArtifactManifest,
  type DshArtifactResult,
  type DshGenerateInput,
  type DshInstallPlan,
} from './types.js';
import { createZip } from './zip.js';
import { collectPluginModules } from './module-bundler.js';

// 通过 workspace junction 导入时 import.meta.url 可能是 node_modules 下的链接路径；
// 先解析真实路径，再定位仓库根目录的 templates/。
const MODULE_FILE = realpathSync.native(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(dirname(MODULE_FILE), '..', '..', '..', '..');
const DEFAULT_TEMPLATES_DIR = resolve(REPO_ROOT, 'templates');

function sha256Tagged(data: string | Uint8Array): string {
  const hash = createHash('sha256');
  hash.update(typeof data === 'string' ? Buffer.from(data, 'utf8') : data);
  return `sha256:${hash.digest('hex')}`;
}

function readTemplate(templatesDir: string, relative: string): string {
  return readFileSync(join(templatesDir, relative), 'utf8').replace(/\r\n/g, '\n');
}

function replaceTokens(text: string, tokens: Readonly<Record<string, string>>): string {
  let result = text;
  for (const [token, value] of Object.entries(tokens)) {
    result = result.split(token).join(value);
  }
  return result;
}

function validateSnapshot(snapshot: PolicySnapshot): void {
  if (typeof snapshot !== 'object' || snapshot === null) {
    throw new Error('BM_ARTIFACT_INVALID_SNAPSHOT: 策略快照必须是对象');
  }
  if (!Number.isInteger(snapshot.version) || snapshot.version < 0) {
    throw new Error('BM_ARTIFACT_INVALID_SNAPSHOT: 快照 version 必须是非负整数');
  }
  if (
    typeof snapshot.issuedAt !== 'string' ||
    !Number.isFinite(Date.parse(snapshot.issuedAt)) ||
    typeof snapshot.expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(snapshot.expiresAt))
  ) {
    throw new Error('BM_ARTIFACT_INVALID_SNAPSHOT: 快照 issuedAt/expiresAt 非法');
  }
  if (
    typeof snapshot.signature !== 'string' ||
    !/^hmac-sha256:[0-9a-f]{64}$/.test(snapshot.signature)
  ) {
    throw new Error('BM_ARTIFACT_INVALID_SNAPSHOT: 快照签名格式非法（需要设备密钥签发）');
  }
  if (snapshot.body === undefined) {
    throw new Error('BM_ARTIFACT_INVALID_SNAPSHOT: 快照 body 缺失');
  }
}

function bundlePlugin(repoRoot: string): {
  readonly plugin: string;
  readonly modules: Readonly<Record<string, string>>;
} {
  return collectPluginModules(join(repoRoot, 'packages', 'adapters', 'dsh', 'dist', 'plugin.js'));
}

/**
 * 生成 DSH 插件产物：bundle/ + install 脚本 + README + MANIFEST.json + 确定性 zip。
 * 同一 config 与同一 snapshot 下，除 MANIFEST.generatedAt 外全部字节一致。
 */
export async function generateDshArtifact(input: DshGenerateInput): Promise<DshArtifactResult> {
  const resolvedConfig = resolveBoundaryConfig(input.config);
  validateSnapshot(input.snapshot);
  const templatesDir = input.templatesDir ?? DEFAULT_TEMPLATES_DIR;
  const repoRoot = REPO_ROOT;
  const now = input.now ?? new Date();
  const generatedAt = now.toISOString();
  const packageVersion = resolvedConfig.artifact.packageVersion;
  const artifactName = `boundary-manager-dsh-${packageVersion}`;
  const outDir = resolve(input.outDir);
  const artifactDir = resolve(outDir, artifactName);
  if (dirname(artifactDir) !== outDir) {
    throw new Error('BM_ARTIFACT_OUT_INVALID: 产物目录越界');
  }

  const packageJson = JSON.parse(
    replaceTokens(readTemplate(templatesDir, 'dsh-bundle/package.json'), {
      __PACKAGE_VERSION__: packageVersion,
      __DSH_RANGE__: DSH_ENGINES_RANGE,
    }),
  ) as {
    name: string;
    version: string;
    files: string[];
    engines: Record<string, string>;
  };
  packageJson.files = [
    'index.js',
    'plugin.js',
    'mcp-bridge.cjs',
    'shield',
    'cordis.patch.yml',
    'locale/*.json',
    'icon.svg',
    'docs',
    ...(resolvedConfig.artifact.includeOfflineSnapshot ? ['policy.snapshot.json'] : []),
  ];

  const snapshotJson = `${JSON.stringify(input.snapshot, null, 2)}\n`;
  const snapshotSha256 = sha256Tagged(snapshotJson);
  const bundled = bundlePlugin(repoRoot);
  if (!bundled.plugin || Object.keys(bundled.modules).length === 0) {
    throw new Error('BM_BUNDLE_BUILD_FAILED: 未收集到插件模块');
  }
  const rollbackCommand = 'dsh plugin --profile web remove @boundary-manager/shield-dsh';
  const readme = replaceTokens(readTemplate(templatesDir, 'shared/README.md'), {
    __ARTIFACT_NAME__: artifactName,
    __DSH_RANGE__: DSH_ENGINES_RANGE,
    __ROLLBACK_COMMAND__: rollbackCommand,
  });

  const bridgeSource = readTemplate(templatesDir, 'dsh-bundle/mcp-bridge.cjs');
  const inlineBridge = `${bridgeSource}\ncreateBridge();\n`;
  const cordisPatch = replaceTokens(readTemplate(templatesDir, 'dsh-bundle/cordis.patch.yml'), {
    __MCP_BRIDGE_SOURCE__: JSON.stringify(inlineBridge),
  });
  const files: Record<string, string> = {
    'bundle/package.json': `${JSON.stringify(packageJson, null, 2)}\n`,
    'bundle/cordis.patch.yml': cordisPatch,
    'bundle/index.js': readTemplate(templatesDir, 'dsh-bundle/index.js'),
    'bundle/plugin.js': bundled.plugin,
    'bundle/mcp-bridge.cjs': bridgeSource,
    'bundle/locale/en.json': readTemplate(templatesDir, 'dsh-bundle/locale/en.json'),
    'bundle/locale/zh.json': readTemplate(templatesDir, 'dsh-bundle/locale/zh.json'),
    'bundle/icon.svg': readTemplate(templatesDir, 'dsh-bundle/icon.svg'),
    'bundle/docs/DETAIL.md': readTemplate(templatesDir, 'dsh-bundle/docs/DETAIL.md'),
    'bundle/docs/DETAIL.zh.md': readTemplate(templatesDir, 'dsh-bundle/docs/DETAIL.zh.md'),
    'bundle/docs/preview.svg': readTemplate(templatesDir, 'dsh-bundle/docs/preview.svg'),
    'install.ps1': readTemplate(templatesDir, 'shared/install.ps1'),
    'install.sh': readTemplate(templatesDir, 'shared/install.sh'),
    'README.md': readme,
  };
  for (const [path, content] of Object.entries(bundled.modules)) {
    files[`bundle/${path}`] = content;
  }
  if (resolvedConfig.artifact.includeOfflineSnapshot) {
    files['bundle/policy.snapshot.json'] = snapshotJson;
  }

  const artifactFiles = Object.keys(files).sort((a, b) => a.localeCompare(b));
  const manifestFiles = artifactFiles.map((path) => {
    const content = files[path] ?? '';
    return {
      path,
      sha256: sha256Tagged(content),
      size: Buffer.byteLength(content, 'utf8'),
    };
  });
  const manifest: DshArtifactManifest = {
    formatVersion: 1,
    generator: {
      name: '@boundary-manager/adapter-dsh',
      version: DSH_ADAPTER_VERSION,
    },
    generatorVersion: DSH_ADAPTER_VERSION,
    target: 'dsh',
    packageName: DSH_BUNDLE_NAME,
    packageVersion,
    engines: { dsh: DSH_ENGINES_RANGE },
    generatedAt,
    files: manifestFiles,
    options: {
      includeOfflineSnapshot: resolvedConfig.artifact.includeOfflineSnapshot,
      autoStartDaemon: resolvedConfig.artifact.autoStartDaemon,
      mcpPortPolicy: resolvedConfig.artifact.mcpPortPolicy,
    },
    snapshot: {
      version: input.snapshot.version,
      issuedAt: input.snapshot.issuedAt,
      expiresAt: input.snapshot.expiresAt,
      signature: input.snapshot.signature,
      sha256: snapshotSha256,
      included: resolvedConfig.artifact.includeOfflineSnapshot,
    },
  };
  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  files['MANIFEST.json'] = manifestJson;
  const allFiles = [...artifactFiles, 'MANIFEST.json'].sort((a, b) => a.localeCompare(b));

  if (existsSync(artifactDir)) {
    rmSync(artifactDir, { recursive: true, force: true });
  }
  mkdirSync(artifactDir, { recursive: true });
  for (const path of allFiles) {
    const target = join(artifactDir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, files[path] ?? '', 'utf8');
  }

  const zipEntries = allFiles.map((path) => ({
    path,
    data: Buffer.from(files[path] ?? '', 'utf8'),
  }));
  const zip = createZip(zipEntries, `${artifactName}/`);
  const zipPath = resolve(outDir, `${artifactName}.zip`);
  if (dirname(zipPath) !== outDir) {
    throw new Error('BM_ARTIFACT_OUT_INVALID: 压缩包路径越界');
  }
  writeFileSync(zipPath, zip);

  return {
    name: DSH_BUNDLE_NAME,
    version: packageVersion,
    outDir,
    artifactDir,
    zipPath,
    zipSha256: sha256Tagged(zip),
    manifest,
    manifestSha256: sha256Tagged(manifestJson),
    files: allFiles,
    snapshotVersion: input.snapshot.version,
    generatedAt,
  };
}

export function createDshInstallPlan(profile = 'web'): DshInstallPlan {
  const installCommand = `powershell -ExecutionPolicy Bypass -File .\\install.ps1 -Profile ${profile}`;
  const rollbackCommand = `dsh plugin --profile ${profile} remove ${DSH_BUNDLE_NAME}`;
  return {
    installCommand,
    rollbackCommand,
    steps: [
      '解压产物并确认 DSH 版本满足 engines.dsh',
      '确认 bmd 已初始化（数据目录存在 device-key.json）',
      '运行 install.ps1（或在 DSH Plugins 中选择 bundle 目录）',
      '在 DSH Plugins 中确认 Boundary Shield 已启用并检查运行状态',
      '回滚时执行 remove 命令或在 Plugins 中移除',
    ],
  };
}
