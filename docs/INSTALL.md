# 安装、卸载与自启（Windows v1，M7）

> 适用：Windows 10 22H2 / Windows 11；DSH 0.3.0-rc.1（`engines.dsh ^0.3.0-rc.1`）；Node >= 24（DSH 运行时需 `^24.22.3 || >=26.13.1`）。
> 一键脚本：`scripts/install.mjs`、`scripts/uninstall.mjs`；共享逻辑：`scripts/install-lib.mjs`。
> 实测记录见 [`docs/E2E-DSH.md`](E2E-DSH.md)（真实 DSH 0.3.0-rc.1 安装/卸载/回滚、自启拉起 bmd）。

## 1. 前置条件

1. 已安装 DSH 0.3.0-rc.1，`dsh` 在 `PATH` 中（或可传 `--dsh <完整路径>`），目标 profile 已初始化（打开过一次该 profile；测试 profile 可用 `dsh --profile <p> --from-default-profile web --dump-config` 初始化）。
2. 本机 pnpm 可用（`dsh plugin` 会转发给 pnpm；本机如果全局 pnpm 损坏，可把可用 pnpm 放到 `PATH` 前面，见 `AGENTS.md`）。
3. 已构建：`npm run build`（至少需要 `packages/daemon/dist/bin.js` 与 `apps/cli/dist/index.js`）。
4. bmd 已完成初始化：至少启动过一次（数据目录出现 `device-key.json`）。默认数据目录是 `%LOCALAPPDATA%\BoundaryManager`；可用 `--data-dir` 或 `BM_DATA_DIR` 指定。插件从该目录读取验签密钥与发现文件，**密钥不随压缩包下发**。
5. 已生成 DSH 产物：

   ```powershell
   node apps\cli\dist\index.js build --target dsh --config boundary.config.yaml --out dist
   # 或在 Studio 生成；脚本默认会在 <repo>\dist 与 <data-dir>\studio\artifacts 中找最新产物
   ```

## 2. 安装

```powershell
# 最小用法：装进 web profile，并写当前用户登录启动项（默认）
node scripts\install.mjs --profile web

# 显式指定产物 / 不写自启 / 指定 DSH 命令与数据目录
node scripts\install.mjs --profile web --bundle dist\boundary-manager-dsh-0.1.0 `
  --dsh "Z:\AgentPlugins\runtime\dsh-0.3.0-rc.1\node_modules\.bin\dsh.cmd" `
  --data-dir "$env:LOCALAPPDATA\BoundaryManager" --no-autostart
```

安装动作：

1. 预检产物完整性（`bundle/package.json`、`dsh.bundle.patch`、`cordis.patch.yml`、`index.js`、`plugin.js`、MANIFEST 列出的必需项、`engines.dsh` 与 DSH 版本）。
2. 备份目标 profile 的 `package.json`、`cordis.patch.yml`、`cordis.yml`、`pnpm-lock.yaml`、`pnpm-workspace.yaml` 到
   `<data-dir>\install-backups\<profile>-<UTC时间戳>-<pid>\`，并写 `record.json`。
3. 通过官方 `dsh plugin --profile <profile> add <bundle>` 安装（由 DSH 自己把包加入 `dsh.profile.bundles` 并登记 patch）。
4. 安装后校验：`dependencies` 含 `@boundary-manager/shield-dsh`、`dsh.profile.bundles` 含该包、`node_modules` 中版本一致、patch 文件存在。
5. 默认写登录启动项 `<Startup>\BoundaryManager-bmd.cmd`（内容：设置 `BM_DATA_DIR`，最小化启动 `node <repo>\packages\daemon\dist\bin.js`）。

成功输出（节选，真实实测）：

```text
Boundary Manager 安装完成
  profile：w7e2e（Z:\AgentPlugins\dsh-home\profiles\w7e2e）
  包/版本：@boundary-manager/shield-dsh@0.1.0
  备份：Z:\AgentProjectHub\Boundary_Manager\.local\e2e-data\install-backups\w7e2e-20261215T165206Z-25588
  回滚命令：node scripts/uninstall.mjs --profile w7e2e
  完整恢复：node scripts/uninstall.mjs --profile w7e2e --restore-config
```

### 重复安装与保护

- **同一产物重复安装**：bundle 目录、版本、MANIFEST 哈希一致且 profile 已安装时幂等跳过，不重复写 profile：

  ```text
  [install] 同一产物已安装且 profile 状态一致：幂等跳过，不重复写 profile。
  ```

- **升级/换版本**：会先备份当前 profile（含旧版本状态），再 `dsh plugin add`，失败时回滚本次备份。
- **损坏产物**：在改动 profile 之前报错退出（如 `bundle 损坏：缺少 patch 文件 …`），profile 不变、不产生新备份。
- **损坏 profile**：`package.json` 无法解析时在备份/安装之前报错（`DSH profile '<p>' 配置损坏：…`），提示先人工修复。
- **DSH 拒绝激活（patch/YAML 损坏、版本不兼容等）**：`dsh plugin add` 失败后脚本自动恢复备份文件、执行 `dsh plugin --profile <p> install` 重新同步依赖并校验 profile 已不含 shield；备份目录保留。实测输出节选：

  ```text
  [install] dsh plugin add 失败（退出码 1）
  [install] 正在回滚 profile 配置…
  [install] 已恢复文件：package.json, cordis.patch.yml, cordis.yml, pnpm-workspace.yaml
  [install] 已重新同步 profile 依赖（dsh plugin install）。
  [install] 回滚后校验：profile 已不含 Boundary Shield。
  ```

- **启动项冲突**：若 Startup 目录已有同名文件且不是 Boundary Manager 创建的，安装中止，不覆盖。

## 3. 卸载 / 回滚

```powershell
# 默认：dsh plugin remove + 校验 bundle/dependency 已移除 + 移除本脚本写入的登录启动项
node scripts\uninstall.mjs --profile web

# 完整回滚：再把 profile 配置恢复为「首次安装 Boundary Shield 之前」的备份并重新同步依赖
node scripts\uninstall.mjs --profile web --restore-config
```

- `--restore-config` 只在存在「安装前未安装 shield」的备份时恢复文件；如果只有升级前的备份，会明确提示并跳过，不会把旧版 shield 又装回去。
- `dsh plugin remove` 失败时自动尝试从备份恢复并 `dsh plugin install`；仍失败则给出非零退出码和人工处理提示。
- 默认卸载**不**用备份覆盖用户在安装后做的其它 profile 修改；需要严格回滚到安装前就加 `--restore-config`。
- 备份目录保留在 `<data-dir>\install-backups\` 供人工核对；安装记录 `record.json` 含安装时间、版本、备份文件列表、自启路径。
- 实测：`--restore-config` 后 `package.json` / `cordis.patch.yml` / `cordis.yml` / `pnpm-workspace.yaml` 与安装前备份 SHA-256 完全一致。

## 4. bmd 开机自启（v1 Windows）

- 位置（当前用户，无需管理员）：`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\BoundaryManager-bmd.cmd`
- 内容（示例）：

  ```bat
  @echo off
  rem Boundary Manager bmd autostart (installed by scripts/install.mjs)
  set "BM_DATA_DIR=Z:\AgentProjectHub\Boundary_Manager\.local\e2e-data"
  start "" /min "F:\nvm\nvm\v24.22.3\node.exe" "Z:\AgentProjectHub\Boundary_Manager\packages\daemon\dist\bin.js"
  ```

- 登录后以最小化窗口启动 bmd；`bm doctor` 可检查 bmd 是否已就绪。启动项使用安装时的绝对路径：移动仓库或更换 Node 路径后请重新运行 `install.mjs`（或 `uninstall.mjs` 后重装）。
- `--no-autostart` 可跳过写启动项；`--startup-dir <dir>` 仅供测试覆盖；卸载默认删除由本脚本写入的启动项（`--keep-autostart` 保留）。
- 实测：直接执行生成的 `BoundaryManager-bmd.cmd` 后，bmd 在约 1 秒内启动并响应 `/v1/health`（`started-pid=14296 port=10691`、`health-ok=True`）；测试后进程已停止，卸载后 Startup 文件已移除。

## 5. 安装后自检

```powershell
node apps\cli\dist\index.js doctor --data-dir "$env:LOCALAPPDATA\BoundaryManager" --config .\boundary.config.yaml
```

确认 `bmd`、`DSH 版本`、`DSH 能力位`（tools/pre-execute、tools.guard、fs.intent、cua.prepare、approval、postExecute、mcp、sessionInterrupt）、`配置`、`策略快照`、`审计链`、`vault KEK`、`双因素认证`、`MCP 工具面`、`scan` 等为 `OK`；任何能力缺失都会以 `FAIL` 明确报出（不会静默降级）。详见 `bm doctor --help`。

## 6. 常见问题

| 现象 | 处理 |
|---|---|
| `未找到设备密钥 …\device-key.json` | 先启动一次 bmd（`node packages\daemon\dist\bin.js`，可设 `BM_DATA_DIR`），再重跑安装 |
| `DSH CLI 不可用` / pnpm 找不到 | 用 `--dsh <dsh.cmd 完整路径>`；确保 `PATH` 中的 Node 满足 DSH `engines.node`，pnpm 可用 |
| `DSH profile '…' 尚未初始化` | 先打开该 profile 一次，或 `dsh --profile <p> --from-default-profile web --dump-config`（仅测试 profile） |
| 安装后 DSH 没加载插件 | 重启该 DSH profile；检查 `dsh --profile <p> --dump-config` 是否含 `boundary-shield-dsh` / `boundary-manager-mcp` 行 |
| 想回滚到安装前 profile | `node scripts\uninstall.mjs --profile <p> --restore-config` |
