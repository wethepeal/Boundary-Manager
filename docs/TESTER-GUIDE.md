# Boundary Manager 测试者指南（开发 / 验收环境）

> 面向：开发、QA、验收测试者。
> 适用环境：Windows 10 22H2 / Windows 11；DSH `0.3.0-rc.1`；Node 24；仓库根目录的 PowerShell。
> 日常用户请看 [`docs/USER-GUIDE.md`](USER-GUIDE.md)。安装/卸载/回滚的完整实测记录见 [`docs/INSTALL.md`](INSTALL.md)、[`docs/E2E-DSH.md`](E2E-DSH.md)。

**测试第一原则**：所有手工测试都使用隔离数据目录（`.local\...`）和隔离 DSH profile；不要改用户的 live `web` profile，不要用真实密码/令牌，不要把 `.local` 或测试凭据提交进仓库。

---

## 0. 当前状态（2026-12-16）

- M0–M7 已验收（tag `m0`…`m7`）；W9（M2.6 前端打磨）是可选横向任务，尚未开始，不阻塞功能测试。
- F-1/F-7/F-10/F-11 已收口；F-12（shell 解析误报）与 F-13（证据包已知洞/缓解口径）已收口。
- 最近一次 `npm run verify`：**527 tests / 56 files** 全绿（含 `tests/e2e`、`tests/redteam` 与 Studio build/typecheck）。
- 证据索引、AC 证据与当前遗留见 [`docs/PROGRESS.md`](PROGRESS.md)。
- 真实 DSH 0.3.0-rc.1 的拦截/中断/MCP+2FA 实测见 [`docs/E2E-DSH.md`](E2E-DSH.md)。本指南第 7 节给出复测摘要，细节以该文件为准。

---

## 1. 环境准备

### 1.1 必备条件

| 项 | 要求 / 说明 |
|---|---|
| 操作系统 | Windows 10 22H2 / Windows 11；仅 Windows v1 |
| Node.js | 仓库要求 `>= 24`；本机开发测试用 24.11.0。DSH 0.3.0-rc.1 自身要求 `^24.22.3 || >=26.13.1`，本机 DSH 运行时用 `F:\nvm\nvm\v24.22.3\node.exe` |
| pnpm | 10.34.10；本机全局 pnpm 12 可执行文件损坏，使用仓库内 `node .local\pnpm\package\bin\pnpm.cjs ...` |
| DSH | 0.3.0-rc.1；本机路径 `Z:\AgentPlugins\runtime\dsh-0.3.0-rc.1\node_modules\.bin\dsh.cmd`，`DSH_HOME=Z:\AgentPlugins\dsh-home` |
| git | 用于测试 git 历史扫描与构建；Windows 自带/已装 |
| 终端 | **普通 PowerShell 窗口**（不要在 DSH 工具的受限沙箱里测 DPAPI / 子进程注入 / app 采样 / DSH E2E——会出现 `spawn EPERM`） |

> 本机参考路径（换机器时按实际安装位置替换）：

```powershell
$repo = 'Z:\AgentProjectHub\Boundary_Manager'
$dsh  = 'Z:\AgentPlugins\runtime\dsh-0.3.0-rc.1\node_modules\.bin\dsh.cmd'
$env:DSH_HOME = 'Z:\AgentPlugins\dsh-home'
# 仅在运行 DSH 时把 DSH 自带的 Node 前置（不要用它替代仓库 Node 做 npm run verify）
$env:Path = 'F:\nvm\nvm\v24.22.3;' + $env:Path
```

### 1.2 首次拉取构建

```powershell
Set-Location $repo
node .local\pnpm\package\bin\pnpm.cjs install --frozen-lockfile
npm run verify
```

- 没有 `.local\pnpm` 的新机器：用可用的 pnpm 10.34.10（或按 README 安装）；不要用坏掉的全局 pnpm。
- `npm run verify` = `tsc -b` + Studio typecheck + `vite build apps/studio` + `vitest run` + `prettier --check .`。
- 构建后用 `node apps\cli\dist\index.js --help` 确认 CLI 可用。

### 1.3 测试目录约定

建议所有手工测试放在仓库内 `.local\manual-test\`（已被 `.gitignore` 忽略）：

| 路径 | 用途 |
|---|---|
| `.local\manual-test\data\` | 测试数据目录（bmd 的 `runtime.json`、审计、设备密钥等） |
| `.local\manual-test\dist\` | 手工生成的 DSH 产物 |
| `.local\manual-test\protected\secret.txt` | 守卫目录测试文件（明显假值） |
| `.local\manual-test\evidence\` | 证据包导出 |
| `.local\manual-test\startup\` | 测试自启用的临时 Startup 目录 |

**不要**把 `.local\manual-test` 或任何测试秘密复制到正式目录或提交到 git。

---

## 2. 快速启动隔离开发环境

在**普通 PowerShell** 的仓库根目录：

```powershell
Set-Location $repo
npm run dev -- --no-open
```

`npm run dev` / `node scripts\dev.mjs` 会：

1. 检查 Node；缺 `node_modules` 时安装；缺构建产物时构建；
2. 用隔离数据目录 `.local\dev-data`（不是正式 `%LOCALAPPDATA%\BoundaryManager`）；
3. 启动或复用 `bmd`（已运行则复用，不重复启动）；
4. 在随机端口启动 Studio，打印**一次性入口地址**；
5. Ctrl+C 时回收本次启动的 bmd 与 Studio。

常用选项：

```text
--port <n>        固定 Studio 端口（默认随机）
--data-dir <dir>  数据目录（默认 <repo>\.local\dev-data）
--config <file>   配置文件（默认 <data-dir>\boundary.config.yaml）
--no-open         不自动打开浏览器
--rebuild         强制重新构建
```

也可以使用自定义测试目录：

```powershell
npm run dev -- --no-open --data-dir .local\manual-test\data --config .local\manual-test\data\boundary.config.yaml
```

打开终端打印的 `http://127.0.0.1:<port>/?token=...`。一次性 token 用过即失效；重启 Studio 会生成新的。Studio 的 API 只接受同源、带鉴权 cookie 的请求；需要命令行操作时，CLI 通过 `--data-dir` 读取 `runtime.json` 找到 bmd。

**只启动 Studio / 只启动 bmd（分别排障时）：**

```powershell
# 终端 A：只启动 bmd（测试数据目录）
$env:BM_DATA_DIR = (Join-Path $repo '.local\manual-test\data')
node packages\daemon\dist\bin.js

# 终端 B：只启动 Studio（同数据目录；先 npm run build）
node apps\cli\dist\index.js studio --data-dir .local\manual-test\data --config .local\manual-test\data\boundary.config.yaml
```

> 不要用 `%LOCALAPPDATA%\BoundaryManager` 做测试；那是正式数据。不要修改 live `web` profile。

---

## 3. 仓库地图、命令与数据目录

### 3.1 目录速查

| 目录 | 内容 |
|---|---|
| `apps/studio` | 本地网页 Studio（React 前端 + `server/api.mjs`、`server.mjs`） |
| `apps/cli` | `bm` CLI；入口 `node apps\cli\dist\index.js` |
| `packages/core` | 冻结的跨包契约类型 |
| `packages/policy` | 策略求值、快照、规则注册表 |
| `packages/evidence` | 证据包导出/校验、`declaration.json` 的 `KNOWN_GAPS`（当前 9 项） |
| `packages/daemon` | `bmd` 宿主：随机端口、runtime.json、SQLite 审计、模块注册 |
| `packages/guard` / `net` / `app` | 守卫目录 / 网络与浏览器 / 软件禁用 |
| `packages/crypto` / `vault` | DPAPI KEK、AES-GCM、加密库、2FA、MCP |
| `packages/scan` | 脱敏扫描（规则、熵、git 历史、报告） |
| `packages/adapters/dsh` | DSH 适配、工具动作规范化、插件运行时、产物生成 |
| `templates/dsh-bundle` | DSH 插件模板（含 `mcp-bridge.cjs`） |
| `scripts` | `dev.mjs`、`install.mjs`、`uninstall.mjs`、`install-lib.mjs`、`bench.mjs` |
| `tests/e2e`、`tests/redteam` | 端到端与红队测试 |

### 3.2 常用命令

```powershell
# 全量验证 / 单测 / 某文件
npm run verify
node node_modules\vitest\vitest.mjs run tests/e2e tests/redteam
node node_modules\vitest\vitest.mjs run packages\guard\test\guard.test.ts

# 性能（会起临时 bmd，结束后清理临时目录；不要与其他写测试并发）
node scripts\bench.mjs

# CLI（必须先 npm run build；所有命令可加 --help）
node apps\cli\dist\index.js doctor --data-dir <dir> --config <file>
node apps\cli\dist\index.js build --target dsh --config <file> --out <dir> --data-dir <dir>
node apps\cli\dist\index.js audit tail --limit 20 --data-dir <dir>
node apps\cli\dist\index.js audit verify --data-dir <dir>
node apps\cli\dist\index.js evidence export --session <标签> --from <时间> --to <时间> --out <dir> --data-dir <dir>
node apps\cli\dist\index.js evidence verify <dir> [--trusted-key <pem>] [--json]
```

CLI 功能命令：`doctor`、`build`、`studio`、`audit`、`evidence`、`net`、`app`、`secret`、`twofa`、`scan`。各命令都支持 `--help`；通用 `--data-dir` 默认取 `BM_DATA_DIR` 或 `%LOCALAPPDATA%\BoundaryManager`，**测试时一定显式传测试目录**。

### 3.3 数据目录里的文件（理解排障用）

| 文件 | 说明 |
|---|---|
| `runtime.json` | bmd 的 pid、随机端口、启动 token、协议版本；CLI 用它找 bmd |
| `device-key.json` | 设备 Ed25519 签名密钥（公钥字段 `ed25519PublicKeyPem`）与指纹；插件验签与证据签名依赖它，不要泄漏 |
| `boundary.db`（+`-wal`/`-shm`） | SQLite 审计链、锚点、证据导出记录等 |
| `vault.db`（+`-wal`/`-shm`） | 加密库条目密文、2FA 种子密文 |
| `kek.key` | Windows DPAPI 保护的 KEK 密文（绑定当前 Windows 用户） |
| `boundary.config.yaml` | Studio 配置（功能开关、guard/net/app/vault/twoFactor/scan 段） |
| `vault-policy.json`、`app-policy.json` | 各守护进程模块的同步配置 |
| `studio/artifacts/` | Studio 生成的 DSH 产物 |
| `install-backups/<profile>-<时间>-<pid>/` | 安装/升级 DSH 插件前的 profile 备份与 `record.json` |
| `studio-runtime.json` | Studio 进程的运行信息（含一次性入口 URL；勿泄露） |
| `anchors/` | 每日审计锚点文件 |

测试结束清理：**先停止本次启动的 bmd/Studio**，再删除对应 `.local\manual-test`。不要删除正式数据目录；不要动 live DSH profile。

---

## 4. 自动化测试与红队/性能（先跑）

| 命令 | 覆盖 |
|---|---|
| `npm run verify` | 全量类型/构建/单测/e2e/红队/格式；本机 Linux CI 跑 56 个测试文件，本机 Windows 额外执行 8.3 短名测试（Linux 会 skip） |
| `node node_modules\vitest\vitest.mjs run tests/e2e` | 真实导出/校验、可信公钥、`bm doctor` 等 |
| `node node_modules\vitest\vitest.mjs run tests/redteam` | 14 项红队清单（25 个用例） |
| `node scripts\bench.mjs` | 策略 p95、端到端附加 p95、daemon WorkingSet、冷启动；退出码 0 = 全 PASS |

预期参考（W7 复验时复跑）：策略 p95 ≈ 0.3ms、端到端 p95 ≈ 0.5ms、daemon 内存约 62MB、启动约 0.3s。性能不是真实网络/磁盘/长时运行结论，边界见 [`docs/PERFORMANCE.md`](PERFORMANCE.md)。

---

## 5. Studio + CLI 手工测试（不依赖真实 DSH 的部分）

本节可在 `npm run dev` 的隔离环境完成；所有涉及“AI 真正被拦截”的验证需要第 7 节的真实 DSH 测试 profile。**在 Studio 改完配置后：保存 → 生成页重新生成 → 重新安装/重启 DSH** 才会让新规则生效。

> 下面命令统一以 `.local\manual-test\data` 为测试数据目录。如果你使用默认 `npm run dev`（数据目录 `.local\dev-data`），请把命令里的 `--data-dir` 换成 `.local\dev-data`，配置文件为 `.local\dev-data\boundary.config.yaml`。

### 5.1 入口鉴权 / 基础环境

1. 启动 `npm run dev -- --no-open`，复制一次性入口地址，在浏览器打开。
2. **一次性 token**：把同一地址再在另一个浏览器/隐私窗口打开，应返回 401/无效；重启 Studio 用新地址可正常进入。
3. **未认证 API**：不携带 cookie 请求（把 `<port>` 换成终端里的 Studio 端口）：

   ```powershell
   node -e "fetch('http://127.0.0.1:<port>/api/config').then(async r => console.log(r.status, await r.text()))"
   ```

   应返回 401（`BM_UNAUTHORIZED`）。Host/Origin/CSRF 的完整矩阵由 `apps/studio/test/server-api.test.ts` 覆盖。
4. 「总览」环境检测、六个开关应能加载；`bm doctor` 在隔离数据目录上运行应无 FAIL（空目录会因缺数据/配置按预期 FAIL，属正常）。

### 5.2 守卫目录（AC-G）

准备一个假文件：`.local\manual-test\protected\secret.txt`（内容用 `CANARY_DO_NOT_READ`）。

1. Studio「守卫目录」→ 目录树卡片粘贴该目录绝对路径并定位（路径直达）；不存在/无权限路径应给中文错误且不改配置。
2. 选中目录，取消全部 r/w/e 勾选，保存为 0 级禁区；确认配置写入 `boundary.config.yaml`。
3. 另外测试：规则级别（0–7 读/写/执行组合）、子目录例外、继承、`ExecAllowlist` 与 shell 条目的二次确认（`isShell` 写入 admin 审计）。
4. 生成产物后，在真实 DSH 测试 profile 中用 `read`/`write` 验证（第 7 节）；查看审计：

   ```powershell
   node apps\cli\dist\index.js audit tail --limit 20 --data-dir .local\manual-test\data
   ```

   期望：越权读 → `decision=deny`；越权写 → `decision=interrupt`（当前轮终止）；不要把“只有审计记录”当成拦截。

### 5.3 网络与浏览器（AC-N）

1. Studio「网络与浏览器」开启功能，添加黑名单域名 `evil.example`（再试 `host`/`path`/`regex` 与白名单模式）。
2. 保存后查看同步状态；CLI 检查：

   ```powershell
   node apps\cli\dist\index.js net status --data-dir .local\manual-test\data
   node apps\cli\dist\index.js net rules --data-dir .local\manual-test\data
   node apps\cli\dist\index.js net check https://evil.example/steal --config .local\manual-test\data\boundary.config.yaml
   ```

   离线 `net check` 期望 DENY；`https://example.com/` 放行（没有其他规则命中时）。
3. 生成产物并在测试 DSH profile 里让 AI 用 `web_fetch` 访问 `https://evil.example/steal` → 应 deny；正常 URL 放行。
4. **降级验证**：不连接 CDP 时 `bm net status` / Studio 应明示浏览器深度通道降级。可选连接 `bm net cdp connect` 后测试支付表单 `ask` 与审批（`bm net approvals` / `approve` / `reject`）；没有真实浏览器时，这部分以 `packages/net/test` 与红队测试为准。
5. 测试 URL 规范化边界：大小写、尾点、punycode、`@` userinfo、重定向链（测试与 `docs/REDTEAM.md` 有逐项用例）。

### 5.4 软件禁用（AC-A）

**风险提示**：真实杀进程可能影响你正在使用的软件；手工测试只用无害的测试程序或非关键应用（如无未保存工作的记事本），不要对系统关键进程/你的工作软件配规则。

1. Studio「软件禁用」开启并保存；检查 `bm app status --data-dir .local\manual-test\data`：默认监控在收到 Studio/配置同步后才开启（F-10：全新数据目录默认 `monitor=false`）。
2. 用 `bm app list --json --data-dir .local\manual-test\data` 查看软件清单；`bm app sample --json --data-dir .local\manual-test\data` 查看进程采样耗时（正常终端可运行；受限沙箱会报 `spawn EPERM`）。
3. 添加一条 `exe=notepad.exe` 规则（匹配方式/后台开关/人类放行策略按需），保存并查看 `bm app rules`。
4. 离线试算：`bm app check notepad.exe --data-dir .local\manual-test\data`；工具参数层只对 exe/name 生效，`signer`/`hash` 只在后台有元数据时命中（仅 hash 规则的配置局限见已知洞）。
5. 在第 7 节测试 DSH profile 里让 AI 通过 `computer_apps` 启动该程序：预期工具层 `deny`；测试后台启动命中（需要测试程序/测试进程；自动化用假提供器覆盖 `packages/app/test/daemon.test.ts` 与 `tests/redteam/app-redteam.test.ts`）。
6. 人工从开始菜单启动同一程序：默认策略下不应被杀、不应产生误报事件；只有显式改成 `humanLaunch=block` 才拦。
7. 看事件：`bm app events --limit 20 --data-dir .local\manual-test\data`；`killFailed:true` 必须如实显示，不当作已终止。

### 5.5 加密库与双认证（AC-V / AC-2）

**必须在普通 PowerShell 中运行**（DPAPI 通过 Windows PowerShell 子进程，沙箱内会 `spawn EPERM`）。建议用独立测试数据目录并先启动 bmd（例如通过 `npm run dev -- --data-dir .local\manual-test\data`）。

准备假密码文件（不要用真实密码）：

```powershell
New-Item -ItemType Directory -Force .local\manual-test\in | Out-Null
Set-Content -NoNewline -Encoding ascii .local\manual-test\in\db.env 'FAKE_MANUAL_DB_PASSWORD_7f3a'
$data = '.local\manual-test\data'
cmd /c "node apps\cli\dist\index.js secret add db_password --value-stdin --purpose manual --tags manual-test --data-dir $data < .local\manual-test\in\db.env"
```

验证以下内容：

1. **条目与状态**：`secret status` 显示 `windows-dpapi`（`osBound=true`）；`secret list` 只有名称/用途/标签/版本，无明文。
2. **注入使用**：写一个只打印长度和 SHA-256 前缀的助手 `.local\manual-test\inject-check.mjs`：

   ```js
   import { createHash } from 'node:crypto';
   const v = process.env.BM_SECRET ?? '';
   console.log(JSON.stringify({ len: v.length, sha12: createHash('sha256').update(v).digest('hex').slice(0, 12) }));
   ```

   然后：

   ```powershell
   node apps\cli\dist\index.js secret use db_password --env-var BM_SECRET --purpose manual --data-dir .local\manual-test\data -- node .local\manual-test\inject-check.mjs
   ```

   对比源文件的长度/SHA-256；输出应只含摘要。再让助手 `console.log(process.env.BM_SECRET)` 做脱敏测试：CLI 输出应为 `[redacted:secret]`，不能出现明文。
3. **2FA 读取**：
   - `secret read db_password --purpose manual --data-dir .local\manual-test\data --json` → 返回 `status=pending`、挑战 id 与 `intentDigest`，不返回明文。
   - Studio「双认证」登记 TOTP（生成/重置种子，把显示的密钥/otpauth 链接导入验证器；只显示一次，绝不写入仓库）；或用 `bm twofa enroll --account manual --data-dir $data --json`（保守密钥）。
   - 在 Studio 挑战列表批准，或 CLI：`node apps\cli\dist\index.js twofa approve <challengeId> --confirm --data-dir $data --json`（登记 TOTP 后应测试 `--totp <6位>`；错误 5 次锁定 5 分钟，锁定期间人工确认兜底）。
   - 用返回的 `lease.token` 重试 `secret read ... --lease <lease> --json`：应成功且明文只在这次响应中（不要打印到终端/仓库）；同一 lease 再次使用应失败（exit 1，审计 `2fa-lease-reused` / `BM_LEASE_ALREADY_USED`）。默认读取租约 30 秒，超时返回 `BM_LEASE_EXPIRED`，重新批准再试。
   - 若读取时 `purpose`/`sessionId` 与创建挑战时不一致，应拒绝（`BM_LEASE_INTENT_MISMATCH`）。
4. **落盘与审计**：在测试数据目录与审计事件里检索测试明文，应为 0 命中；证据包导出/校验后也不应含明文（见 5.8）。
5. **KEK 绑定（可选，破坏性测试）**：停掉 bmd，把测试数据目录的 `vault.db`（连同 WAL/SHM）复制到新的目录并删除 `kek.key`，在新目录启动 bmd：条目元数据可见，但 `secret use` 应报 `BM_VAULT_KEY_MISMATCH`，不能解密。测试完删除临时目录。
6. **轮换/版本/删除**：`secret rotate`、`secret versions`、`secret remove`/`purge --yes` 与 Studio 对应按钮；确认审计与版本行为。

> 提醒：Studio 的 TOTP 种子与 `device-key.json`、`kek.key` 都是一次性/不可外泄材料；不要提交到 git，也不要贴进汇报。测试可用 `--confirm` 人工确认跳过 TOTP 输入，但发布前建议至少用真实 TOTP 走一遍批准。

### 5.6 脱敏扫描（AC-S）

可在任意隔离临时目录创建模拟 git 仓库（明显假值；例如先提交含假 AWS key 的 `.env`，再删除它并提交）：

```powershell
node apps\cli\dist\index.js scan .local\manual-test\scan-demo --history --format json --out .local\manual-test\reports\scan.json
node apps\cli\dist\index.js scan .local\manual-test\scan-demo --history --format md --out .local\manual-test\reports\scan.md
node apps\cli\dist\index.js scan .local\manual-test\scan-demo --history --format sarif --out .local\manual-test\reports\scan.sarif
```

核对：

- JSON 的 `git`/`findings[].history` 表明历史已扫描（被删除的 `.env` 命中应 `historyOnly=true`、`inHead=false`、`commits` 非空）；`summary` 有级别与类别统计。
- 三种报告默认都不含测试明文；`network.externalCalls=0`、`llmReview.enabled=false`。
- `--fail-on L4` 触发退出码 **2**；`--min-level L4` 过滤低等级。
- `--mode whitelist --include "src/**" --no-history` 只扫白名单文件，并在 `unscannedPaths` 列出未扫路径。
- 默认单文件上限 4MB（大文件会跳过；用 `--max-file-bytes` 提高）。
- 10 万行性能：生成约 5–6MB 的文本文件，设 `--max-file-bytes 10485760`，应远低于 60s（W6 参考 ~160ms）。
- `--show-secrets` 是显式危险选项：会显示明文并写审计，前提是审计可用；验证审计原因字段不写明文、报告中才含明文。
- Studio 脱敏扫描页：填路径/勾选 git 历史/选择格式并运行；确认输出与 CLI 等价。

### 5.7 生成产物与策略快照（AC-ST）

```powershell
node apps\cli\dist\index.js build --target dsh --config .local\manual-test\data\boundary.config.yaml --out .local\manual-test\dist --data-dir .local\manual-test\data
```

核对：

- 产物目录 + `MANIFEST.json` + zip；包含 `bundle/`、`index.js`、`cordis.patch.yml`（含 shield 行与 `boundary-manager-mcp` 客户端行）、`mcp-bridge.cjs`、`policy.snapshot.json`；不包含 `device-key.json` 或任何密钥明文。
- 同一配置生成两次，除 MANIFEST `generatedAt` 外一致（确定性）。
- 非法配置（例如错误字段）应在 Studio 给出字段级错误且不产出压缩包；CLI `--json` 退出非 0。
- `features` 开关决定快照里是否编译对应规则：guard 默认开、net/app/vault/twoFactor/scan 未启用时不应有对应规则（除非配置启用并重新生成）。

### 5.8 审计与证据包（AC-AU / AC-EV，含 F-1/F-13）

先执行一些会产生判定的操作（5.2–5.6），然后：

```powershell
node apps\cli\dist\index.js audit verify --data-dir .local\manual-test\data
# 导出：session 只是标签，事件集是时间范围内连续链段；from/to 用 ISO 时间，
# 请换成本次测试的实际时间范围（下面是 2026-12-16 测试的示例）
node apps\cli\dist\index.js evidence export --session manual --from "2026-12-16T00:00:00Z" --to "2026-12-17T00:00:00Z" --out .local\manual-test\evidence --data-dir .local\manual-test\data
node apps\cli\dist\index.js evidence verify .local\manual-test\evidence
```

额外检查：

1. 证据目录应有 7 个文件：`events.jsonl`、`chain.json`、`rules.snapshot.json`、`declaration.json`、`summary.md`、`manifest.json`、`SIGNATURE`。
2. `summary.md` 顶部三段：能证明 / 不能证明 / 软约束口径；`declaration.json` 的 `knownGaps` 应包含当前 **9 项**（6 项 §9.4 + `rt-env-file-rename`、`rt-payment-form-encoding`、`rt-hash-only-repackage`），并检查 `execAllowlist`/`isShell` 披露。
3. **信任锚**：用测试数据目录里的设备公钥自测：

   ```powershell
   $k = Get-Content .local\manual-test\data\device-key.json -Raw | ConvertFrom-Json
   $k.ed25519PublicKeyPem | Set-Content -Encoding ascii .local\manual-test\device-public.pem
   node apps\cli\dist\index.js evidence verify .local\manual-test\evidence --trusted-key .local\manual-test\device-public.pem
   ```

   正确的公钥 → 通过；换一份错误的公钥 → `SIGNATURE_TRUSTED_KEY_MISMATCH`、退出码 1。注意：这只能证明“与这把公钥匹配”；真实审核应从可信渠道提前固定公钥（见 `docs/OFFLINE-REVIEW.md`）。
4. **篡改检测**：复制证据包，改 `events.jsonl` 某行/某事件的字节，`verify` 应失败并定位到首个问题事件/文件；删掉一个文件/多放一个文件也应被发现（AC-EV-1/2）。
5. **无明文**：在证据目录中搜索测试口令/密钥明文应为 0 命中（AC-EV-5）；审计事件里也不应有明文。
6. **离线**：停掉 bmd 后在临时目录运行 `verify` 仍可通过；不要依赖原数据目录或私钥。

### 5.9 破坏性与边界检查（建议手工做）

- **停 daemon**：`deny` 降级模式下 AI 写入应被拒；`allow` 模式放行并写本地 spool，bmd 恢复后重放（自动化：`packages/adapters/dsh` / daemon 测试覆盖）。
- **篡改审计链**：对 `boundary.db` 的副本做改动后 `audit verify` 应定位断点（不要改测试/正式原始库除非你是在一次性副本里）。
- **配置损坏**：给 Studio/CLI 非法字段，检查字段级错误、不产出损坏包、不覆盖旧配置。
- **权限**：未认证 `/api/*` 401、错误 Host 403、带 Origin 的跨源请求被拒（自动化测试矩阵见 `apps/studio/test/server-api.test.ts`）。

---

## 6. 真实 DSH 端到端（F-7 / F-11，最后再做）

这一节会真正改动一个 DSH profile，**只对隔离测试 profile 做**（例如 `bm-manual`）；**不要修改 live `web`**。完整步骤、命令原文、实际输出摘录见 [`docs/E2E-DSH.md`](E2E-DSH.md)；以下为复测摘要。

### 6.1 准备隔离 profile（本机参考）

```powershell
$repo = 'Z:\AgentProjectHub\Boundary_Manager'
$dsh  = 'Z:\AgentPlugins\runtime\dsh-0.3.0-rc.1\node_modules\.bin\dsh.cmd'
$env:DSH_HOME = 'Z:\AgentPlugins\dsh-home'
$env:Path = 'F:\nvm\nvm\v24.22.3;' + $env:Path
Set-Location $repo

# 仅初始化一个隔离测试 profile（headless 模板；不要用 live web）
& $dsh --profile bm-manual --from-default-profile headless --dump-config > $null
```

- headless 模板禁用了账号凭据；如果要用真实模型驱动 DSH 会话，按 `docs/E2E-DSH.md` §1 从本机 `$DSH_HOME\.credentials.yaml` 读取 `DEEPSEEK_API_KEY` 临时注入**子进程环境**，不打印、不落盘、不进仓库。也可以在测试 profile 中配置你自己的测试渠道。
- 如果只验证策略/插件加载，可用测试用 prompt；不要求托管真实模型时，按 E2E 文档执行即可。

### 6.2 启动测试 bmd、生成产物、安装

```powershell
# 终端 A（普通 PowerShell；保持运行）
$env:BM_DATA_DIR = (Join-Path $repo '.local\manual-test\data')
node packages\daemon\dist\bin.js

# 终端 B：配置/生成（也可使用 Studio）
node apps\cli\dist\index.js build --target dsh --config .local\manual-test\data\boundary.config.yaml --out .local\manual-test\dist --data-dir .local\manual-test\data
# 安装到隔离 profile；不写真实 Startup；如要测自启用 --startup-dir .local\manual-test\startup
node scripts\install.mjs --profile bm-manual --bundle .local\manual-test\dist\boundary-manager-dsh-0.1.0 --data-dir .local\manual-test\data --dsh $dsh --dsh-home $env:DSH_HOME --no-autostart
# --bundle 的目录名以实际生成结果为准（上面是默认包版本 0.1.0 的示例）
```

测试前先确认 config 里 guard 启用、需要测试的功能（net/vault/twoFactor）已开启，并已重新 `build` 生成产物。安装前 scripts 会备份该 profile；成功后用 `dsh --profile bm-manual --dump-config` 应能看到 `boundary-shield-dsh` 与 `boundary-manager-mcp` 行。

### 6.3 必测场景

1. **守卫读取拒绝**：在测试 profile 中让 AI 调用 `read` 读 `.local\manual-test\protected\secret.txt`（0 级规则目录内）→ 工具返回拒绝错误，例如“Boundary Manager 守卫规则 … 0 级禁区…拒绝读取”；`audit tail` 应有 `decision=deny`。
2. **守卫写入中断**：让 AI 调用 `write` 往禁区写 `.local\manual-test\protected\blocked.txt` → 工具调用在派发前中止（`ABORTED_BEFORE_DISPATCH`/AbortError），DSH 输出 `turn_end`/`final` 的 reason 为 `aborted` + `hook`；目标文件**不存在**；审计有 `decision=interrupt`。这同时验证了 AC-G-4 真实会话中断。
3. **MCP + 2FA（F-11）**：
   - 让 AI 调用 MCP 工具 `bm.secret.list`（工具名在 DSH 中可能规范化为 `mcp__boundary-manager__bm_secret_list_<hash>`）→ 只返回条目元数据，无明文。
   - 调用 `bm.secret.read`（无 lease）→ 返回 2FA 挑战（`pending_2fa`、challengeId），不返回明文。
   - 用 Studio 或 CLI 批准（`twofa approve <id> --totp <code>` / `--confirm`）；把返回的一次性 lease 通过 prompt 交回模型，要求用**相同 name/purpose/sessionId** 重试 → 读取成功。若参数不一致应报 `BM_LEASE_INTENT_MISMATCH`。
   - 默认 `readLeaseTtlMs=30s`，多轮对话容易过期（`BM_LEASE_EXPIRED`）；复测时可在批准后立刻重试，或按 `docs/E2E-DSH.md` §5.5 临时调大测试数据目录的 `readLeaseTtlMs`（不要改正式配置）。
4. **网络（如需）**：配置黑名单域名后让 AI 通过联网工具访问；应由工具参数层 deny。CDP 浏览器深层检查按第 5.3 节另测。

### 6.4 卸载与清理（必须做）

```powershell
node scripts\uninstall.mjs --profile bm-manual --restore-config --data-dir .local\manual-test\data --dsh $dsh --dsh-home $env:DSH_HOME
```

确认：

- profile 不再含 `@boundary-manager/shield-dsh` / `boundary-manager-mcp`，`package.json`/`cordis.patch.yml`/`cordis.yml` 等恢复为安装前备份（scripts 会打印校验）；
- 删除隔离测试 profile 目录（如 `Z:\AgentPlugins\dsh-home\profiles\bm-manual`），**不要删 `web`、`headless`**；
- 删除 `.local\manual-test` 与测试启动项目录；
- 核对 live `web` profile 未含 shield（可参考 `docs/E2E-DSH.md` §6 的核对项）。W7 复验时已确认 `web` 无 `@boundary-manager/shield-dsh`、`dsh.profile.bundles`、`node_modules/@boundary-manager`，且 Startup 无残留 `BoundaryManager-bmd.cmd`。
- 真实安装/回滚保护（损坏产物、损坏 profile、DSH 拒绝 patch 自动回滚、`--restore-config` 字节级恢复、登录启动项写入/执行/移除）按 [`docs/INSTALL.md`](INSTALL.md)、[`docs/E2E-DSH.md`](E2E-DSH.md) §7 复测；做自启测试建议用 `--startup-dir .local\manual-test\startup`，避免动真实 Startup。

---

## 7. 验收标准与证据索引

- **状态与 AC 证据**：看 [`docs/PROGRESS.md`](PROGRESS.md) §1 看板、§2 AC 台账。当前 M0–M7 全部 ✅；M2.6/W9（AC-U）为可选未开始。
- **本次已知洞（9 项）** 的权威来源是 `packages/evidence/src/declaration.ts` 的 `KNOWN_GAPS` 与证据包 `declaration.json`；说明见 [`docs/OFFLINE-REVIEW.md`](OFFLINE-REVIEW.md) 与 [`docs/REDTEAM.md`](REDTEAM.md)。`docs/PROJECT-PLAN-PHASE1.md` §9.4 已于 v0.3 与 declaration 的 9 项口径对齐；二阶段的新增空洞/降级另见 `docs/PROJECT-PLAN-PHASE2.md`，尚未实施。
- **红队结果**：14 项中拦住 8、仅审计 1（扫描检测已提交密钥不阻断 `git commit`）、已知洞 5；出口要求“80% 被拦或明确记为已知洞”满足（13/14）。已知洞、配置局限不要误判为测试失败，但发现**新的**放行变体请报给 W2/W3/W4/W7。
- **真实 DSH 端到端证据**：`docs/E2E-DSH.md`（隔离 headless profile；本次验收没有在 live `web` 启用 shield）。
- **性能边界**：`docs/PERFORMANCE.md`（单机空闲负载；未覆盖真实网络、持续运行、真实 DSH hook）。
- **已知运维注意**：2FA lease 人工回填、默认 30s 可能偏紧；DPAPI 依赖普通 PowerShell；严格沙箱下 vault/app 采样/注入会 `spawn EPERM`；测试用 profile 不可污染 live profile。

---

## 8. 常见测试坑

| 现象 | 原因 / 处理 |
|---|---|
| `spawn EPERM` | 在 DSH 受限沙箱/无子进程权限环境运行 bmd；改在普通 PowerShell 启动 bmd（DPAPI、注入、app 采样、DSH E2E 都需要子进程） |
| 改了 Studio 规则但测试 DSH 仍按旧规则 | 没重新 `bm build`/重新安装，或 DSH 会话/profile 未重启；按“保存 → 生成 → 安装 → 重启” |
| Studio 保存后提示 `netSync/appSync/unavailable` | 该功能未同步到运行中的 bmd；确保测试 bmd 用同一个 `--data-dir` 且已启动（端口/ token 从 runtime.json 读取） |
| 访问 `http://127.0.0.1:<port>` 报 401 | token 一次性、Studio 重启或 cookie 失效；复制最新入口 URL；不要手工拼 URL |
| 证据包 `verify` 报 `SUMMARY_*` / `DECLARATION_*` | M7 后证据格式更严格；用新版 `bm evidence export` 重新导出，及检查 `KNOWN_GAPS` 9 项是否齐全 |
| `SIGNATURE_TRUSTED_KEY_MISMATCH` | `--trusted-key` 不是该设备的公钥；用导出时的设备 `ed25519PublicKeyPem` 核对（测试时不要随便信包里自带的公钥） |
| 8.3 短名/真实路径测试在 Linux skip | 正常：仅 Windows 支持；CI 是 Linux，这些用例在 Windows 本机执行 |
| 测试 app 监控没反应 | F-10：全新数据目录默认 `monitor=false`；在 Studio 保存/同步 app 配置（或设置 `monitor:true`）才会开启采样 |
| 端口绑定失败 | 本机 Hyper-V/WinNAT 保留 3021–3120 等端口；使用随机端口或不在此范围的固定端口；Studio 随机端口默认即可 |
| 测试网络代理导致 401/连接失败 | 本机 GitHub 代理与验证无关；本地 Studio/bmd 请求无需走系统代理；推送仓库用可用代理，不要改项目代码 |

---

## 9. 手工测试记录模板

每次发现异常，请记录：

```text
提交/版本：git rev-parse --short HEAD（并注明是否有本地改动）
环境：Windows 版本 / Node / pnpm / DSH 版本 / DSH profile / 是否普通 PowerShell
数据目录：<测试数据目录>（不要附带密钥、token、真实密码）
步骤：1) ... 2) ... 3) ...
期望：...
实际：...（终端原文 / 截图 / 审计 seq / 证据包校验错误码）
能否重复：每次都出现 / 偶发（频率）
```

复现问题优先用自动化测试或隔离目录复现；如果是 `docs/PROGRESS.md` 已记录的已知洞/边界，不算新缺陷，但请把新的绕过样例反馈给对应流（guard/net/app → W2/W3/W4；加密/2FA → W5；scan → W6；证据/安装/doctor → W7/W1）。不要附带测试 token、TOTP 种子或任何真实凭据。

---

## 10. 相关文档

- 用户日常使用：[`docs/USER-GUIDE.md`](USER-GUIDE.md)
- 安装、卸载、回滚、自启：[`docs/INSTALL.md`](INSTALL.md)
- 证据包离线审核：[`docs/OFFLINE-REVIEW.md`](OFFLINE-REVIEW.md)
- 真实 DSH 端到端实测：[`docs/E2E-DSH.md`](E2E-DSH.md)
- 红队与已知洞：[`docs/REDTEAM.md`](REDTEAM.md)
- 性能：[`docs/PERFORMANCE.md`](PERFORMANCE.md)
- 交付摘要：[`docs/M7-DELIVERY.md`](M7-DELIVERY.md)
- 台账与 AC 证据：[`docs/PROGRESS.md`](PROGRESS.md)
- 需求与验收标准：[`docs/PROJECT-PLAN.md`](PROJECT-PLAN.md)
- Studio 技术说明：[`apps/studio/README.md`](../apps/studio/README.md)
