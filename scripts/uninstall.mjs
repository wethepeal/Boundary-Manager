#!/usr/bin/env node
/**
 * Boundary Manager 一键卸载/回滚脚本（Windows v1）。
 *
 * 默认：通过官方 `dsh plugin --profile <p> remove @boundary-manager/shield-dsh` 卸载，
 *       校验 dependency 与 dsh.profile.bundles 均已移除，并删除本脚本写入的登录启动项。
 * --restore-config：额外把 profile 的 package.json / cordis.patch.yml / pnpm-lock.yaml 等
 *       恢复为首次安装 Boundary Shield 之前的备份，再执行 dsh plugin install 重新同步依赖。
 *       （若没有「安装前未含 shield」的备份，则跳过文件恢复并明确告知。）
 * 卸载失败时自动回退到备份恢复。备份目录保留不删，便于人工核对。
 */
import { copyFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  AUTOSTART_ENTRY_NAME,
  AUTOSTART_MARKER,
  PACKAGE_NAME,
  errorMessage,
  installedPackageVersion,
  listInstallRecords,
  parseArgs,
  printCommandFailure,
  readProfileState,
  resolveDataDir,
  resolveDshHome,
  resolveProfileDir,
  resolveStartupDir,
  restoreProfileFiles,
  runExternal,
} from './install-lib.mjs';

const USAGE = `用法: node scripts/uninstall.mjs [选项]

从 DSH profile 卸载 Boundary Shield，并可回滚 profile 配置与登录启动项。

选项:
  --profile <name>        DSH profile 名称（默认 web）
  --dsh <command>         dsh CLI（默认 dsh；可传完整路径）
  --data-dir <dir>        bmd 数据目录（缺省 BM_DATA_DIR 或 %LOCALAPPDATA%\\BoundaryManager）
  --dsh-home <dir>        DSH_HOME（缺省 DSH_HOME 或 %USERPROFILE%\\.dsh）
  --startup-dir <dir>     登录启动项目录（缺省当前用户 Startup 目录）
  --restore-config        额外把 profile 配置恢复为首次安装前备份（然后重新同步依赖）
  --keep-autostart        保留 bmd 登录启动项
  --help                  显示此帮助`;

function removeAutostart(entryPath, record) {
  if (!existsSync(entryPath)) return '不存在（无需移除）';
  let content = '';
  try {
    content = readFileSync(entryPath, 'utf8');
  } catch (error) {
    return `无法读取（${errorMessage(error)}）`;
  }
  if (!content.includes(AUTOSTART_MARKER)) {
    return '已存在但不是 Boundary Manager 创建的，未删除';
  }
  if (record !== undefined && typeof record.record.previousAutostartFile === 'string') {
    const previousPath = join(record.dir, record.record.previousAutostartFile);
    if (existsSync(previousPath)) {
      copyFileSync(previousPath, entryPath);
      return '已恢复安装前的登录启动项';
    }
  }
  rmSync(entryPath, { force: true });
  return '已移除';
}

function main() {
  const args = parseArgs(
    process.argv.slice(2),
    ['profile', 'dsh', 'data-dir', 'dsh-home', 'startup-dir'],
    ['restore-config', 'keep-autostart', 'help'],
  );
  if (args.has('help')) {
    console.log(USAGE);
    return 0;
  }
  const profile = args.get('profile') ?? 'web';
  const dsh = args.get('dsh') ?? 'dsh';
  const dataDir = resolveDataDir(args.get('data-dir'));
  const dshHome = resolveDshHome(args.get('dsh-home'));
  const profileDir = resolveProfileDir(dshHome, profile);
  const startupDir = resolveStartupDir(args.get('startup-dir'));
  const restoreConfig = args.has('restore-config');
  const keepAutostart = args.has('keep-autostart');

  console.log(`[uninstall] 数据目录：${dataDir}`);
  console.log(`[uninstall] DSH profile：${profile}（${profileDir}）`);

  const records = listInstallRecords(dataDir, profile);
  const latest = records.length === 0 ? undefined : records[records.length - 1];
  const cleanBackup = records.find((entry) => entry.record.previousInstalled === false);
  const autostartRecord =
    [...records].reverse().find((entry) => typeof entry.record.autostartEntry === 'string') ??
    latest;
  const autostartEntry =
    typeof autostartRecord?.record.autostartEntry === 'string'
      ? autostartRecord.record.autostartEntry
      : join(startupDir, AUTOSTART_ENTRY_NAME);

  let state = readProfileState(profileDir);
  let usedFallbackRestore = false;
  let removedVersion = installedPackageVersion(profileDir);

  const wasInstalled =
    (state.exists && !state.corrupt && state.installed) ||
    records.some((entry) => entry.record.previousInstalled === true || entry.record.packageVersion);

  if (state.exists && !state.corrupt && state.installed) {
    console.log('[uninstall] 运行 dsh plugin remove …');
    const remove = runExternal(dsh, ['plugin', '--profile', profile, 'remove', PACKAGE_NAME], {
      timeoutMs: 600_000,
    });
    if (!remove.ok) {
      printCommandFailure('[uninstall] dsh plugin remove 失败', remove);
    }
    state = readProfileState(profileDir);
    if (!state.exists || state.corrupt || state.installed) {
      // 卸载未干净：回退到安装前备份（如有），再同步依赖。
      const fallback = cleanBackup ?? latest;
      if (fallback === undefined) {
        console.error(
          `[uninstall] profile 仍包含 ${PACKAGE_NAME}，且没有可用的安装前备份；请人工检查 ${profileDir}/package.json。`,
        );
        return 1;
      }
      console.warn(
        `[uninstall] dsh plugin remove 未彻底移除；尝试从备份恢复 profile 配置（${fallback.dir}）并重新同步依赖…`,
      );
      const restored = restoreProfileFiles(fallback.record, fallback.dir);
      console.warn(`[uninstall] 已恢复文件：${restored.join(', ') || '（无）'}`);
      const reinstall = runExternal(dsh, ['plugin', '--profile', profile, 'install'], {
        timeoutMs: 600_000,
      });
      if (!reinstall.ok)
        printCommandFailure('[uninstall] 回退后 dsh plugin install 失败', reinstall);
      usedFallbackRestore = true;
      state = readProfileState(profileDir);
      if (state.exists && !state.corrupt && state.installed) {
        console.error('[uninstall] 回退失败：profile 仍包含 Boundary Shield；请人工处理。');
        return 1;
      }
    }
  } else if (!state.exists) {
    console.warn(
      `[uninstall] profile 目录不存在：${profileDir}（可能已手动删除）；仅清理自启与记录。`,
    );
  } else if (state.corrupt) {
    console.warn(`[uninstall] profile package.json 损坏（${state.error}）；尝试用备份恢复…`);
    const fallback = cleanBackup ?? latest;
    if (fallback === undefined) {
      console.error('[uninstall] 没有备份可用于恢复损坏的 profile。');
      return 1;
    }
    restoreProfileFiles(fallback.record, fallback.dir);
    const reinstall = runExternal(dsh, ['plugin', '--profile', profile, 'install'], {
      timeoutMs: 600_000,
    });
    if (!reinstall.ok) {
      printCommandFailure('[uninstall] 恢复损坏 profile 后 dsh plugin install 失败', reinstall);
      return 1;
    }
    usedFallbackRestore = true;
    state = readProfileState(profileDir);
  }

  if (!keepAutostart) {
    const autostartResult = removeAutostart(autostartEntry, autostartRecord);
    console.log(`[uninstall] 登录启动项（${autostartEntry}）：${autostartResult}`);
  } else {
    console.log('[uninstall] 按 --keep-autostart 保留 bmd 登录启动项。');
  }

  if (restoreConfig && !usedFallbackRestore) {
    if (cleanBackup === undefined) {
      console.warn(
        '[uninstall] 没有「安装前未含 Boundary Shield」的完整备份；跳过 --restore-config（只完成卸载）。',
      );
    } else {
      const restored = restoreProfileFiles(cleanBackup.record, cleanBackup.dir);
      console.log(`[uninstall] 已恢复安装前 profile 配置：${restored.join(', ') || '（无文件）'}`);
      const reinstall = runExternal(dsh, ['plugin', '--profile', profile, 'install'], {
        timeoutMs: 600_000,
      });
      if (!reinstall.ok) {
        printCommandFailure('[uninstall] 恢复配置后 dsh plugin install 失败', reinstall);
        console.error(
          `[uninstall] 配置已恢复但依赖同步失败；请手动运行（在 profile 目录运行 pnpm install，或 dsh plugin --profile ${profile} install）。`,
        );
        return 1;
      }
    }
  }

  const finalState = readProfileState(profileDir);
  const finalInstalled =
    finalState.exists && !finalState.corrupt && (finalState.hasDependency || finalState.hasBundle);
  if (finalInstalled) {
    console.error('[uninstall] 校验失败：profile 仍包含 Boundary Shield。');
    return 1;
  }

  console.log('');
  console.log('Boundary Manager 卸载完成');
  console.log(`  profile：${profile}（${profileDir}）`);
  console.log(`  卸载前版本：${removedVersion ?? '未知'}`);
  console.log(
    wasInstalled
      ? `  校验：profile 已不含 ${PACKAGE_NAME}（package.json 与 dsh.profile.bundles 均无）`
      : `  校验：未发现已安装的 ${PACKAGE_NAME}（幂等）`,
  );
  if (restoreConfig) {
    console.log(
      `  配置恢复：${
        cleanBackup === undefined
          ? '无安装前备份，未恢复文件'
          : `已恢复（${cleanBackup.dir}${usedFallbackRestore ? '，已通过回退路径恢复' : ''}）`
      }`,
    );
  } else {
    console.log(`  配置备份：${latest?.dir ?? '（无）'}（保留；完整回滚可加 --restore-config）`);
  }
  console.log(`  回滚命令：node scripts/uninstall.mjs --profile ${profile} --restore-config`);
  console.log('');
  return 0;
}

let exitCode = 0;
try {
  exitCode = main();
} catch (error) {
  console.error(`[uninstall] 失败：${errorMessage(error)}`);
  exitCode = 1;
}
process.exitCode = exitCode;
