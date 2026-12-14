import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AdapterId, Capability, NormalizedAction, PlatformInfo } from '@boundary-manager/core';
import type { Adapter } from '@boundary-manager/adapter-sdk';
import { compileBoundaryPolicy, type CompiledBoundaryPolicy } from './policy-compile.js';
import { normalizeDshTool, type DshNormalizeContext } from './normalize.js';
import { createDshInstallPlan, generateDshArtifact } from './generator.js';
import {
  DSH_ADAPTER_VERSION,
  type BoundaryConfig,
  type DshArtifactResult,
  type DshGenerateInput,
  type DshInstallPlan,
} from './types.js';

function readDshVersionFromEnv(): string | undefined {
  const installDir = process.env.DSH_INSTALL_DIR;
  if (typeof installDir === 'string' && installDir.trim() !== '') {
    try {
      const manifest = JSON.parse(readFileSync(join(installDir, 'package.json'), 'utf8')) as {
        readonly name?: unknown;
        readonly version?: unknown;
      };
      if (
        manifest.name === '@deepseek-ai/dsh' &&
        typeof manifest.version === 'string' &&
        manifest.version !== ''
      ) {
        return manifest.version;
      }
    } catch {
      // fall through to CLI probe
    }
  }
  return undefined;
}

function probeDshCli(): { readonly installed: boolean; readonly version?: string } {
  const envVersion = readDshVersionFromEnv();
  if (envVersion !== undefined) return { installed: true, version: envVersion };
  try {
    const output =
      process.platform === 'win32'
        ? execFileSync('cmd.exe', ['/d', '/s', '/c', 'dsh --version'], {
            encoding: 'utf8',
            timeout: 5000,
            windowsHide: true,
          }).trim()
        : execFileSync('dsh', ['--version'], {
            encoding: 'utf8',
            timeout: 5000,
            windowsHide: true,
          }).trim();
    const match = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(output);
    return match?.[1] === undefined ? { installed: true } : { installed: true, version: match[1] };
  } catch {
    return { installed: false };
  }
}

const DSH_CAPABILITIES: readonly Capability[] = Object.freeze([
  'tool.preExecute',
  'tool.guard',
  'fs.intent',
  'cua.prepare',
  'approval',
  'postExecute',
]);

/**
 * DSH 适配器（Adapter SPI 的 M2 实现；SDK 仍冻结为 detect/normalize，
 * generate/installPlan 是本实现的扩展方法，待 W0 回填到 SDK）。
 */
export class DshAdapter implements Adapter {
  readonly id: AdapterId = 'dsh';

  async detect(): Promise<PlatformInfo> {
    const probe = probeDshCli();
    return {
      adapter: 'dsh',
      installed: probe.installed,
      ...(probe.version === undefined ? {} : { version: probe.version }),
      capabilities: probe.installed ? [...DSH_CAPABILITIES] : [],
    };
  }

  normalize(tool: string, args: unknown): readonly NormalizedAction[] {
    return normalizeDshTool(tool, args);
  }

  normalizeTool(
    tool: string,
    args: unknown,
    context: DshNormalizeContext = {},
  ): readonly NormalizedAction[] {
    return normalizeDshTool(tool, args, context);
  }

  compilePolicy(
    config: BoundaryConfig,
    options: Parameters<typeof compileBoundaryPolicy>[1] = {},
  ): CompiledBoundaryPolicy {
    return compileBoundaryPolicy(config, options);
  }

  async generate(input: DshGenerateInput): Promise<DshArtifactResult> {
    return generateDshArtifact(input);
  }

  installPlan(profile = 'web'): DshInstallPlan {
    return createDshInstallPlan(profile);
  }
}

export const adapterVersion = DSH_ADAPTER_VERSION;
export function dshAdapter(): DshAdapter {
  return new DshAdapter();
}
