#!/usr/bin/env node
/**
 * Boundary Manager 一键安装脚本（Windows v1）。
 *
 * 把生成的 DSH 产物（boundary-manager-dsh-*）的 bundle 安装进真实 DSH profile：
 *   1) 预检：产物完整性、数据目录设备密钥、DSH CLI 与版本、profile 可解析；
 *   2) 备份 profile 配置（package.json / cordis.patch.yml / pnpm-lock.yaml 等）到
 *      <dataDir>/install-backups/<profile>-<时间戳>/；
 *   3) 通过官方 `dsh plugin --profile <p> add <bundle>` 安装（由 DSH 自己登记 bundle）；
 *   4) 验后校验：dependency + dsh.profile.bundles + node_modules 版本；失败自动回滚；
 *   5) 可选（默认开启）写 Windows 登录启动项 <Startup>/BoundaryManager-bmd.cmd。
 *
 * 保护：重复安装同一产物为幂等（不再改 profile）；升级前也会备份；任何一步失败都尝试恢复备份。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AUTOSTART_ENTRY_NAME,
  AUTOSTART_MARKER,
  PACKAGE_NAME,
  backupProfileFiles,
  buildAutostartEntry,
  errorMessage,
  installedPackageVersion,
  listInstallRecords,
  parseArgs,
  printCommandFailure,
  readJsonFile,
  readProfileState,
  resolveBundleArtifact,
  resolveDataDir,
  resolveDshHome,
  resolveProfileDir,
  resolveStartupDir,
  restoreProfileFiles,
  runExternal,
  satisfiesCaretRange,
  updateRecord,
  validateBundle,
} from './install-lib.mjs';

const USAGE = `用法: node scripts/install.mjs [选项]

把生成的 DSH 产物安装进真实 DSH profile，并可选注册 bmd 开机自启（Windows 登录启动项）。

选项:
  --bundle <dir>          产物目录（含 bundle/ 与 MANIFEST.json）；缺省自动选择
                          仓库 dist/ 与 <data-dir>/studio/artifacts 中最新的 boundary-manager-dsh-*
  --profile <name>        DSH profile 名称（默认 web）
  --dsh <command>         dsh CLI（默认 dsh；可传完整路径，如 ...\\dsh.cmd）
  --data-dir <dir>        bmd 数据目录（缺省 BM_DATA_DIR 或 %LOCALAPPDATA%\\BoundaryManager）
  --dsh-home <dir>        DSH_HOME（缺省 DSH_HOME 或 %USERPROFILE%\\.dsh）
  --startup-dir <dir>     登录启动项目录（缺省当前用户 Startup 目录；测试可覆盖）
  --no-autostart          不写登录启动项
  --skip-device-key-check 跳过 device-key.json 预检（不建议）
  --help                  显示此帮助

重复安装：同一产物（bundle 目录、版本、MANIFEST 哈希一致且 profile 已安装）会幂等跳过。
回滚：node scripts/uninstall.mjs --profile <name> [--restore-config]`;

function printSummary(value) {
  console.log('');
  console.log('Boundary Manager 安装完成');
  for (const [label, text] of Object.entries(value)) {
    console.log(`  ${label}：${text}`);
  }
  console.log('');
}

function prepareAutostart(dataDir, profileDir, profile, startupDir, backupDir, record) {
  if (process.platform !== 'win32') return undefined;
  const entryPath = join(startupDir, AUTOSTART_ENTRY_NAME);
  const content = buildAutostartEntry(dataDir);
  let previousAutostartFile;
  if (existsSync(entryPath)) {
    const existing = readFileSync(entryPath, 'utf8');
    if (!existing.includes(AUTOSTART_MARKER)) {
      throw new Error(
        `登录启动项 ${entryPath} 已存在且不是 Boundary Manager 创建的；为避免覆盖，安装中止。请先人工处理该文件。`,
      );
    }
    previousAutostartFile = 'autostart-previous.cmd';
    writeFileSync(join(backupDir, previousAutostartFile), existing, 'utf8');
  }
  return {
    entryPath,
    content,
    previousAutostartFile,
    write() {
      mkdirSync(startupDir, { recursive: true });
      writeFileSync(entryPath, content, 'utf8');
      updateRecord(record.recordPath, {
        autostartEntry: entryPath,
        ...(previousAutostartFile === undefined ? {} : { previousAutostartFile }),
      });
    },
    rollback() {
      try {
        if (previousAutostartFile !== undefined) {
          writeFileSync(
            entryPath,
            readFileSync(join(backupDir, previousAutostartFile), 'utf8'),
            'utf8',
          );
        } else if (existsSync(entryPath)) {
          const existing = readFileSync(entryPath, 'utf8');
          if (existing.includes(AUTOSTART_MARKER)) rmSync(entryPath, { force: true });
        }
      } catch {
        // 自启回滚失败不掩盖主错误；备份目录可人工恢复。
      }
    },
  };
}

function main() {
  const args = parseArgs(
    process.argv.slice(2),
    ['bundle', 'profile', 'dsh', 'data-dir', 'dsh-home', 'startup-dir'],
    ['no-autostart', 'skip-device-key-check', 'help'],
  );
  if (args.has('help')) {
    console.log(USAGE);
    return 0;
  }
  if (process.platform !== 'win32') {
    throw new Error('v1 仅支持 Windows；install.mjs 需要在 Windows 上运行。');
  }
  const profile = args.get('profile') ?? 'web';
  const dsh = args.get('dsh') ?? 'dsh';
  const dataDir = resolveDataDir(args.get('data-dir'));
  const dshHome = resolveDshHome(args.get('dsh-home'));
  const profileDir = resolveProfileDir(dshHome, profile);
  const startupDir = resolveStartupDir(args.get('startup-dir'));
  const autostartEnabled = !args.has('no-autostart');

  console.log(`[install] 数据目录：${dataDir}`);
  console.log(`[install] DSH profile：${profile}（${profileDir}）`);

  const artifact = resolveBundleArtifact(dataDir, args.get('bundle'));
  const bundle = validateBundle(artifact.payloadDir);
  const manifestPkg = artifact.manifest;
  if (
    manifestPkg !== undefined &&
    typeof manifestPkg.packageVersion === 'string' &&
    manifestPkg.packageVersion !== bundle.packageJson.version
  ) {
    throw new Error(
      `产物不一致：MANIFEST.packageVersion=${manifestPkg.packageVersion}，bundle/package.json version=${bundle.packageJson.version}`,
    );
  }
  if (manifestPkg !== undefined && Array.isArray(manifestPkg.files)) {
    for (const required of [
      'bundle/package.json',
      'bundle/cordis.patch.yml',
      'bundle/index.js',
      'bundle/plugin.js',
    ]) {
      if (!manifestPkg.files.some((entry) => entry?.path === required)) {
        throw new Error(`产物损坏：MANIFEST.json 未列出 ${required}`);
      }
    }
  }
  console.log(
    `[install] 产物：${artifact.artifactDir}（bundle ${bundle.packageJson.version}${
      artifact.manifestSha256 === undefined
        ? ''
        : `，MANIFEST ${artifact.manifestSha256.slice(0, 19)}…`
    }）`,
  );
  if (manifestPkg?.snapshot?.expiresAt !== undefined) {
    const expiresMs = Date.parse(manifestPkg.snapshot.expiresAt);
    if (Number.isFinite(expiresMs) && expiresMs < Date.now()) {
      console.warn(
        `[install] 警告：产物内策略快照已于 ${manifestPkg.snapshot.expiresAt} 过期；安装后请尽快重新生成产物。`,
      );
    }
  }

  if (!args.has('skip-device-key-check') && !existsSync(join(dataDir, 'device-key.json'))) {
    throw new Error(
      `未找到设备密钥 ${join(dataDir, 'device-key.json')}。请先启动 bmd 完成初始化（node packages/daemon/dist/bin.js），再重新运行本脚本。策略快照验签密钥不会随压缩包下发。`,
    );
  }

  const versionResult = runExternal(dsh, ['--version'], { timeoutMs: 60_000 });
  if (!versionResult.ok) {
    printCommandFailure(`[install] 无法运行 DSH CLI（${dsh}）`, versionResult);
    throw new Error(
      'DSH CLI 不可用；请用 --dsh 指定 dsh 命令完整路径，并确保其 Node 版本满足 DSH engines.node。',
    );
  }
  const dshVersion = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(versionResult.stdout)?.[1];
  const enginesRange = manifestPkg?.engines?.dsh ?? bundle.packageJson.engines?.dsh;
  if (typeof enginesRange === 'string' && dshVersion !== undefined) {
    const satisfied = satisfiesCaretRange(dshVersion, enginesRange);
    if (satisfied === false) {
      throw new Error(
        `DSH 版本 ${dshVersion} 不满足产物 engines.dsh ${enginesRange}；请使用 DSH 0.3.0-rc.1（0.3.x）。`,
      );
    }
  }
  console.log(`[install] DSH CLI：${dsh}（版本 ${dshVersion ?? '未识别'}）`);

  const state = readProfileState(profileDir);
  if (!state.exists) {
    throw new Error(
      `DSH profile '${profile}' 尚未初始化（${profileDir}/package.json 不存在）。请先打开该 profile 一次或在确认后运行 dsh --profile <p> --from-default-profile web --dump-config 初始化。`,
    );
  }
  if (state.corrupt) {
    throw new Error(
      `DSH profile '${profile}' 配置损坏：${state.error}。请先人工修复 ${profileDir}/package.json。`,
    );
  }

  const installedVersion = installedPackageVersion(profileDir);
  const records = listInstallRecords(dataDir, profile);
  const latestRecord = records.length === 0 ? undefined : records[records.length - 1];
  const sameArtifact =
    latestRecord !== undefined &&
    typeof latestRecord.record.bundleDir === 'string' &&
    latestRecord.record.bundleDir === artifact.payloadDir &&
    latestRecord.record.packageVersion === bundle.packageJson.version &&
    (latestRecord.record.bundleManifestSha256 ?? null) === (artifact.manifestSha256 ?? null) &&
    state.hasDependency &&
    state.hasBundle &&
    installedVersion === bundle.packageJson.version &&
    existsSync(join(profileDir, 'node_modules', ...PACKAGE_NAME.split('/'), 'cordis.patch.yml'));

  if (sameArtifact) {
    console.log('[install] 同一产物已安装且 profile 状态一致：幂等跳过，不重复写 profile。');
    if (autostartEnabled) {
      try {
        const existingEntry = join(startupDir, AUTOSTART_ENTRY_NAME);
        const content = buildAutostartEntry(dataDir);
        if (
          !existsSync(existingEntry) ||
          !readFileSync(existingEntry, 'utf8').includes(AUTOSTART_MARKER)
        ) {
          prepareAutostart(
            dataDir,
            profileDir,
            profile,
            startupDir,
            latestRecord.dir,
            latestRecord,
          ).write();
          console.log(`[install] 已补齐登录启动项：${existingEntry}`);
        }
      } catch (error) {
        console.warn(`[install] 警告：补齐登录启动项失败：${errorMessage(error)}`);
      }
    }
    printSummary({
      产物: artifact.artifactDir,
      profile: `${profile}（${profileDir}）`,
      '包/版本': `${PACKAGE_NAME}@${bundle.packageJson.version}`,
      备份: latestRecord.recordPath,
      回滚命令: `node scripts/uninstall.mjs --profile ${profile}`,
    });
    return 0;
  }

  if (state.installed) {
    console.log(
      `[install] 检测到 profile 已有 ${PACKAGE_NAME}（当前版本 ${installedVersion ?? '未知'}）；将先备份再${state.hasDependency ? '升级/重装' : '补登记'}。`,
    );
  }

  const backup = backupProfileFiles(profileDir, dataDir, profile, {
    previousInstalled: state.installed,
    previousVersion: installedVersion ?? null,
    dshHome,
    dshCommand: dsh,
    dataDir,
    bundleDir: artifact.payloadDir,
    artifactDir: artifact.artifactDir,
    packageVersion: bundle.packageJson.version,
    bundleManifestSha256: artifact.manifestSha256 ?? null,
    autostartRequested: autostartEnabled,
  });
  console.log(`[install] 已备份 profile 配置到：${backup.backupDir}`);

  let autostart;
  try {
    autostart = autostartEnabled
      ? prepareAutostart(dataDir, profileDir, profile, startupDir, backup.backupDir, backup)
      : undefined;
  } catch (error) {
    // 预检失败：profile 尚未改动，直接清理本次空备份目录并报错。
    rmSync(backup.backupDir, { recursive: true, force: true });
    throw error;
  }

  const rollback = (reason) => {
    console.error(`[install] 安装校验失败：${reason}`);
    console.error('[install] 正在回滚 profile 配置…');
    try {
      const restored = restoreProfileFiles(backup.record, backup.backupDir);
      console.error(`[install] 已恢复文件：${restored.join(', ') || '（无）'}`);
    } catch (error) {
      console.error(
        `[install] 恢复备份文件失败：${errorMessage(error)}；备份仍保留在 ${backup.backupDir}`,
      );
    }
    autostart?.rollback();
    const reinstall = runExternal(dsh, ['plugin', '--profile', profile, 'install'], {
      timeoutMs: 600_000,
    });
    if (!reinstall.ok) {
      printCommandFailure('[install] 回滚后重装 profile 依赖失败（请手动排查）', reinstall);
    } else {
      console.error('[install] 已重新同步 profile 依赖（dsh plugin install）。');
    }
    const after = readProfileState(profileDir);
    if (after.exists && !after.corrupt && !after.installed) {
      console.error('[install] 回滚后校验：profile 已不含 Boundary Shield。');
    } else {
      console.error(
        `[install] 回滚后校验仍未清除干净；请检查 ${backup.backupDir} 与 profile ${profileDir}，或执行 node scripts/uninstall.mjs --profile ${profile} --restore-config。`,
      );
    }
    updateRecord(backup.recordPath, { failedAt: new Date().toISOString(), failure: reason });
  };

  const add = runExternal(dsh, ['plugin', '--profile', profile, 'add', artifact.payloadDir], {
    timeoutMs: 600_000,
  });
  if (!add.ok) {
    printCommandFailure('[install] dsh plugin add 失败', add);
    rollback('dsh plugin add 失败');
    throw new Error('安装未完成，已尝试回滚；请查看上方输出与备份目录。');
  }

  const after = readProfileState(profileDir);
  const afterVersion = installedPackageVersion(profileDir);
  const installedPatch = join(
    profileDir,
    'node_modules',
    ...PACKAGE_NAME.split('/'),
    'cordis.patch.yml',
  );
  const verified =
    after.exists &&
    !after.corrupt &&
    after.hasDependency === true &&
    after.hasBundle === true &&
    afterVersion === bundle.packageJson.version &&
    existsSync(installedPatch);
  if (!verified) {
    rollback(
      `安装后校验未通过（dependency=${String(after.hasDependency)}，bundles=${String(
        after.hasBundle,
      )}，node_modules 版本=${afterVersion ?? '缺失'}，patch=${existsSync(installedPatch)}）`,
    );
    throw new Error('安装后校验失败，已尝试回滚；请查看上方输出与备份目录。');
  }

  if (autostart !== undefined) {
    try {
      autostart.write();
      console.log(`[install] 已写入登录启动项：${autostart.entryPath}`);
    } catch (error) {
      rollback(`写入登录启动项失败：${errorMessage(error)}`);
      throw new Error('写入登录启动项失败，已尝试回滚 profile。');
    }
  }

  updateRecord(backup.recordPath, {
    completedAt: new Date().toISOString(),
    installedVersion: afterVersion,
    autostartEntry: autostart?.entryPath ?? null,
  });

  printSummary({
    产物: artifact.artifactDir,
    profile: `${profile}（${profileDir}）`,
    '包/版本': `${PACKAGE_NAME}@${bundle.packageJson.version}`,
    备份: backup.backupDir,
    登录启动项: autostart?.entryPath ?? '未设置（--no-autostart）',
    回滚命令: `node scripts/uninstall.mjs --profile ${profile}`,
    完整恢复: `node scripts/uninstall.mjs --profile ${profile} --restore-config`,
    下一步:
      '启动 / 重启 DSH 该 profile，确认 Plugins 中 Boundary Shield 已启用；bmd 需处于运行状态',
  });
  return 0;
}

let exitCode = 0;
try {
  exitCode = main();
} catch (error) {
  console.error(`[install] 失败：${errorMessage(error)}`);
  exitCode = 1;
}
process.exitCode = exitCode;
