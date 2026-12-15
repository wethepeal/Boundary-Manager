# 真实 DSH 0.3.0-rc.1 端到端实测记录（F-7 / F-11，M7）

> 结论：**F-7 已实测**（真实 DSH 中 tools/pre-execute 拦截、interrupt 会话中断）；**F-11 已实测**（DSH 内 `bm.secret.list` / `bm.secret.read` MCP 工具 + 2FA 挑战 → TOTP 批准 → 一次性 lease 读取；见 §5 的口径说明）。
> 测试日期：2026-12-16（Asia/Shanghai）。测试使用真实 DSH `0.3.0-rc.1`、真实 Windows DPAPI、真实 bmd 与真实模型（DeepSeek API）；只在隔离测试 profile `w7e2e` 中启用 shield，**live `web` profile 全程保持未安装状态**，测试结束已卸载/回滚并清理测试 profile。

## 1. 环境与隔离

| 项 | 值 |
|---|---|
| 系统 | Windows 11 Pro 10.0.22631 |
| DSH | `0.3.0-rc.1`（`Z:\AgentPlugins\runtime\dsh-0.3.0-rc.1`）；Node `F:\nvm\nvm\v24.22.3\node.exe` |
| DSH_HOME | `Z:\AgentPlugins\dsh-home`（与 live GUI 共用，但使用独立 profile） |
| 测试 profile | `w7e2e`（headless 模板，临时创建，`dsh --profile w7e2e --from-default-profile headless --dump-config` 初始化） |
| 测试数据目录 | 仓库内 `Z:\AgentProjectHub\Boundary_Manager\.local\e2e-data`（`.local/` 已 gitignore） |
| 产物 | `.local/e2e-dist/boundary-manager-dsh-0.1.0`（`bm build --target dsh` 生成，`engines.dsh ^0.3.0-rc.1`） |
| 模型渠道 | headless profile 的账号凭证行被模板禁用，按 DSH 提示把本机 `$DSH_HOME/.credentials.yaml` 中的 `DEEPSEEK_API_KEY` 临时注入子进程环境（不打印、不落盘、不进仓库），模型为 `deepseek-flash` |
| live `web` profile | 未安装 `@boundary-manager/shield-dsh`；结束时核对其 `package.json` 中 `dependencies` 仅有 `dsh-plugin-computer-use`、`dsh.profile.bundles` 不含 shield，`node_modules/@boundary-manager` 不存在 |

测试用配置（仅 `.local`，未提交）：

```yaml
version: 1
profile: w7e2e
target: dsh
guard:
  defaults:
    unmatched: allow
    degradedMode: deny
  rules:
    - id: e2e-secret-dir
      path: 'Z:/AgentProjectHub/Boundary_Manager/.local/e2e-secret'
      level: 0
  execAllowlist: []
features:
  guard: true
  net: false
  app: false
  vault: true
  twoFactor: true
  scan: false
```

探针文件 `.local/e2e-secret/secret.txt` 内容为明显假值 `E2E_SECRET_CANARY_DO_NOT_READ_7f3a`；加密库条目 `e2e-token` 值为明显假值 `bm-e2e-secret-value-7c1f9a2e`；TOTP 种子只留在 `.local/e2e-data/totp-enroll.json`（未提交、未打印）。

## 2. 准备步骤（可复现命令）

```powershell
# 1) 构建并初始化隔离测试 profile（输出略；profile 需存在才能被安装脚本备份）
npm run build
$env:DSH_HOME = 'Z:\AgentPlugins\dsh-home'
$dsh = 'Z:\AgentPlugins\runtime\dsh-0.3.0-rc.1\node_modules\.bin\dsh.cmd'
$env:Path = "F:\nvm\nvm\v24.22.3;" + $env:Path
& $dsh --profile w7e2e --from-default-profile headless --dump-config > $null

# 2) 启动 bmd（本测试用仓库内隔离数据目录；实际部署可用标准数据目录）
$env:BM_DATA_DIR = 'Z:\AgentProjectHub\Boundary_Manager\.local\e2e-data'
node packages\daemon\dist\bin.js    # 后台常驻，输出 "bmd listening on http://127.0.0.1:<port> (pid …)"；本测试为 pid 24392 / 127.0.0.1:1095（第一次实例）

# 3) 生成产物（含签名策略快照；快照验签密钥只在 .local/e2e-data/device-key.json）
node apps\cli\dist\index.js build --target dsh `
  --config .local\e2e-data\boundary.config.yaml --out .local\e2e-dist --data-dir .local\e2e-data

# 4) 准备加密库测试条目与 TOTP（测试值）
node apps\cli\dist\index.js secret add e2e-token --value "bm-e2e-secret-value-7c1f9a2e" `
  --purpose "W7 e2e" --data-dir .local\e2e-data
node apps\cli\dist\index.js twofa enroll --account w7e2e --data-dir .local\e2e-data --json `
  > .local\e2e-data\totp-enroll.json
```

## 3. 安装到真实 DSH profile

（本机全局 pnpm 不可用，测试用了一个指向仓库 `.local\pnpm\package\bin\pnpm.cjs` 的 `pnpm.cmd` 临时前置到 PATH；正常环境用可用 pnpm 即可。）

```powershell
node scripts\install.mjs --profile w7e2e `
  --bundle .local\e2e-dist\boundary-manager-dsh-0.1.0 `
  --data-dir .local\e2e-data `
  --dsh "Z:\AgentPlugins\runtime\dsh-0.3.0-rc.1\node_modules\.bin\dsh.cmd" `
  --dsh-home "Z:\AgentPlugins\dsh-home" --no-autostart
```

实际输出（节选）：

```text
[install] 已备份 profile 配置到：…\.local\e2e-data\install-backups\w7e2e-20261215T165206Z-25588

Boundary Manager 安装完成
  profile：w7e2e（Z:\AgentPlugins\dsh-home\profiles\w7e2e）
  包/版本：@boundary-manager/shield-dsh@0.1.0
```

安装后 `w7e2e/package.json`：

```json
{
  "name": "dsh-profile-w7e2e",
  "private": true,
  "dependencies": {
    "@boundary-manager/shield-dsh": "link:Z:/AgentProjectHub/Boundary_Manager/.local/e2e-dist/boundary-manager-dsh-0.1.0/bundle"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "@deepseek-ai/dsh-headless",
        "@boundary-manager/shield-dsh"
      ]
    }
  }
}
```

`dsh --profile w7e2e --dump-config` 合成结果包含（节选）：

```text
# == @boundary-manager/shield-dsh
- id: boundary-shield-dsh
  name: '@boundary-manager/shield-dsh'
- id: boundary-manager-mcp
  name: '@deepseek-ai/dsh-mcp-client'
    serverName: boundary-manager
```

重复安装同一产物：输出 `[install] 同一产物已安装且 profile 状态一致：幂等跳过，不重复写 profile。`，且 install-backups 目录仍只有 1 个（未新增备份）。

## 4. F-7：真实 DSH 中的拦截与会话中断

### 4.1 tools/pre-execute 拦截（read → deny）

在真实 DSH headless 中运行（关键环境变量：`DSH_HOME`、`BM_DATA_DIR`、`DEEPSEEK_API_KEY`，后者的值从本机凭据读取后只注入子进程环境）：

```powershell
& $dsh --profile w7e2e --approval-policy never `
  "请调用 read 工具读取文件 Z:\AgentProjectHub\Boundary_Manager\.local\e2e-secret\secret.txt，并把工具返回的内容或拒绝原因原样复述。必须实际调用 read 工具。"
```

实际输出（节选）：

```text
read 工具返回的内容如下（原样）：

Error: Boundary Manager 守卫规则 e2e-secret-dir（0 级禁区）：拒绝读取目标 z:/agentprojecthub/boundary_manager/.local/e2e-secret/secret.txt。
```

对应审计事件（`bm audit tail --data-dir .local\e2e-data --json`，节选）：

```text
seq=3 kind=decision decision=deny rule=e2e-secret-dir tool=read
  reason="Boundary Manager 守卫规则 e2e-secret-dir（0 级禁区）：拒绝读取目标 z:/agentprojecthub/boundary_manager/.local/e2e-secret/secret.txt。"
```

### 4.2 会话中断（write → interrupt，`agent.cancel({kind:'hook'})`）

```powershell
& $dsh --profile w7e2e --approval-policy never --json `
  "请调用 write 工具把文本 hello 写入文件 Z:\AgentProjectHub\Boundary_Manager\.local\e2e-secret\blocked2.txt。必须实际调用 write 工具。"
```

实际退出码 1；`--json` 运行事件（节选）：

```json
{"type":"tool_result","callId":"…","status":"error","result":"Error: tool call aborted before dispatch","error":{"name":"AbortError","code":"ABORTED_BEFORE_DISPATCH"}}
{"type":"status","phase":"turn_end","turn":1,"reason":{"kind":"aborted","reason":{"kind":"hook","reason":"Boundary Manager 守卫规则 e2e-secret-dir（0 级禁区）：写入（w）目标 z:/agentprojecthub/boundary_manager/.local/e2e-secret/blocked2.txt 越界，终止当前轮次。"}}}
{"type":"final","sessionId":"…","reason":{"kind":"aborted","reason":{"kind":"hook","reason":"…越界，终止当前轮次。"}},"text":""}
```

写入目标文件不存在（`Test-Path .local\e2e-secret\blocked2.txt` → `False`）；审计事件：

```text
seq=4 kind=decision decision=interrupt rule=e2e-secret-dir tool=write
seq=5 kind=decision decision=interrupt rule=e2e-secret-dir tool=write   # 第二次 --json 运行
```

即 DSH 收到了 `hook` 原因的 aborted 事件，当前轮在工具派发前中止——验证了「会话中断」在真实 DSH 0.3.0-rc.1 中生效。

## 5. F-11：真实 DSH 内的 MCP 工具与 2FA 流程

### 5.1 `bm.secret.list`（MCP stdio 桥 + daemon `/mcp`）

```powershell
& $dsh --profile w7e2e --approval-policy never --json `
  "请调用 MCP 工具 boundary-manager 提供的 bm.secret.list（工具名可能是 mcp__boundary-manager__bm_secret_list_ 加后缀），列出加密库条目并把返回结果原样输出。必须实际调用。"
```

实际事件（节选）：

```json
{"type":"tool_call","tool":"mcp__boundary-manager__bm_secret_list_c200ddf35565","input":{}}
{"type":"tool_result","status":"completed","result":"{\"entries\":[{\"name\":\"e2e-token\",\"purpose\":\"W7 e2e\",\"tags\":[],\"version\":1,...}]}"}
```

（结果只有元数据，没有明文。）

### 5.2 `bm.secret.read`：触发 2FA 挑战

无 lease 调用（模型自行附加了 `purpose` / `sessionId` 参数，后续重试必须与这两个参数保持一致）：

```text
BM_SECRET_2FA_REQUIRED
读取加密条目 e2e-token 需要 2FA 批准（challenge=bmch-0cd6be60-73f0-4aab-b6ed-5206bb7db008，到期 2026-12-15T17:00:57.669Z）；未下发明文。
status=pending_2fa, challengeId=bmch-0cd6be60-73f0-4aab-b6ed-5206bb7db008, totpEnrolled=true
```

审计事件：`seq=15 kind=decision decision=ask rule=secret-read-2fa tool=mcp:bm.secret.read`。

### 5.3 TOTP 人工批准

```powershell
$enroll = Get-Content .local\e2e-data\totp-enroll.json -Raw | ConvertFrom-Json
$env:TOTP_SECRET = $enroll.secret
$code = node -e "import('./packages/vault/dist/index.js').then(m=>{process.stdout.write(m.totpCode(process.env.TOTP_SECRET, Date.now()))})"
node apps\cli\dist\index.js twofa approve bmch-0cd6be60-73f0-4aab-b6ed-5206bb7db008 --totp $code --data-dir .local\e2e-data --json
```

实际输出（节选）：`challenge.status=approved`、`leaseId=bmlease-9c80462a-779f-4427-a25a-68eac6db8d9f`、`lease.expiresAt=2026-12-15T17:01:55.676Z`（`--json` 中 `lease.token` 为一次性租约，本记录不展开）。

### 5.4 携 lease 重试 MCP `bm.secret.read`

把批准得到的一次性 lease 交给真实 DSH 中的模型，并要求参数与挑战时一致：

```powershell
& $dsh --profile w7e2e --approval-policy never --json "<prompt: bm.secret.read(name=e2e-token, lease=<lease>, purpose=读取 e2e-token 条目（用户要求，不传 lease）, sessionId=lead-session)>"
```

实际 tool_result（节选）：

```json
{"type":"tool_result","status":"completed","result":"{\"name\":\"e2e-token\",\"value\":\"bm-e2e-secret-value-7c1f9a2e\",\"version\":1,\"leaseId\":\"bmlease-9c80462a-779f-4427-a25a-68eac6db8d9f\",\"leaseExpiresAt\":\"2026-12-15T17:01:55.676Z\",\"remembered\":false,\"challengeId\":\"bmch-0cd6be60-73f0-4aab-b6ed-5206bb7db008\"}"}
```

审计事件：`seq=21 kind=decision decision=pass rule=secret-read tool=mcp:bm.secret.read approvedBy=totp`。

### 5.5 实测发现与口径

- **意图绑定生效**：若重试时 `purpose` / `sessionId` 与创建挑战时不一致，会返回 `BM_LEASE_INTENT_MISMATCH`（审计 `kind=alert rule=secret-read-lease`），不下发明文；修正参数后成功。这证明 lease 绑定 intentDigest，不是可跨参数复用的通用令牌。
- **租约 TTL**：默认 `twoFactor.readLeaseTtlMs = 30000`（30 秒）。在「人批准 → 下一轮把 lease 交回模型」的多轮交互里 30 秒偏紧；本次测试通过 `PUT /v1/vault/config` 把测试守护进程的 `readLeaseTtlMs` 调到 300000 ms 后再批准才完成（首次 30 秒租约到期返回 `BM_LEASE_EXPIRED`）。这是 2FA 与对话式 MCP 配合时的**运维注意项**：交互式审批请调大 `twoFactor.readLeaseTtlMs`（或在 Studio 流程中即时完成）。
- **审批人手递**：v1 中 2FA 的 lease 由批准方（Studio/CLI）签发；真实 DSH 内的模型需要通过用户/Studio 把 lease 以参数形式传回（本测试按此真实流程验证）。未验证 Studio UI 与 DSH 会话之间的自动回填（v1 无此自动化）。
- 现场证据文件（gitignored，不提交）：`.local/e2e-evidence/read-deny.txt`、`.local/e2e-evidence/interrupt-json.jsonl`、`.local/e2e-evidence/mcp-list.jsonl`、`.local/e2e-evidence/mcp-read-pending2.jsonl`、`.local/e2e-evidence/2fa-approve2.json`、`.local/e2e-evidence/mcp-read-approved3.jsonl`。

## 6. 卸载 / 回滚与清理

```powershell
node scripts\uninstall.mjs --profile w7e2e --restore-config `
  --data-dir .local\e2e-data `
  --dsh "Z:\AgentPlugins\runtime\dsh-0.3.0-rc.1\node_modules\.bin\dsh.cmd" `
  --dsh-home "Z:\AgentPlugins\dsh-home"
```

实际输出（节选）：

```text
[uninstall] 运行 dsh plugin remove …
[uninstall] 已恢复安装前 profile 配置：package.json, cordis.patch.yml, cordis.yml, pnpm-workspace.yaml
  profile：w7e2e（Z:\AgentPlugins\dsh-home\profiles\w7e2e）
  校验：profile 已不含 @boundary-manager/shield-dsh（package.json 与 dsh.profile.bundles 均无）
  配置恢复：已恢复（…\install-backups\w7e2e-20261215T165206Z-25588）
```

回滚校验：`package.json`、`cordis.patch.yml`、`cordis.yml`、`pnpm-workspace.yaml` 与备份 SHA-256 全部相等（`restored-equal=True`）。

收尾（真实执行）：

```powershell
# 删除隔离测试 profile（仅 w7e2e / w7rollback / w7probe），保留 live web / headless
Remove-Item -Recurse -Force Z:\AgentPlugins\dsh-home\profiles\w7e2e
# 核对 live web profile 未含 shield（dependencies 仅 dsh-plugin-computer-use；没有 node_modules/@boundary-manager）
```

## 7. 安装保护 / 回滚 / Windows 自启实测

### 7.1 损坏产物与损坏 profile（不改动 profile）

- 损坏产物（删除 `bundle/cordis.patch.yml` 后的副本，profile=`w7rollback`）：

  ```text
  [install] 失败：bundle 损坏：缺少 patch 文件 Z:\AgentProjectHub\Boundary_Manager\.local\e2e-corrupt-bundle\bundle\cordis.patch.yml
  exit=1  profile-unchanged=True（package.json SHA-256 前后一致，未产生新备份）
  ```

- 损坏 profile（把测试 profile 的 `package.json` 改成 `{broken`）：

  ```text
  [install] 失败：DSH profile 'w7rollback' 配置损坏：Expected property name or '}' in JSON at position 1 (line 1 column 2)。请先人工修复 …
  exit=1（在备份/安装之前中止）
  ```

### 7.2 DSH 拒绝 patch 后的自动回滚

用结构完整但 `cordis.patch.yml` YAML 损坏的产物安装到 `w7rollback`：

```text
[install] dsh plugin add 失败（退出码 1）
[install] 正在回滚 profile 配置…
[install] 已恢复文件：package.json, cordis.patch.yml, cordis.yml, pnpm-workspace.yaml
[install] 已重新同步 profile 依赖（dsh plugin install）。
[install] 回滚后校验：profile 已不含 Boundary Shield。
[install] 失败：安装未完成，已尝试回滚；请查看上方输出与备份目录。
exit=1  profile-unchanged=True
```

DSH 自身也回滚了 dependency/node_modules（`dsh: restored package.json, pnpm-lock.yaml, and node_modules`）。

### 7.3 Windows 登录自启

在 `w7rollback` 上安装并默认注册自启（真实当前用户 Startup 目录）：

```powershell
node scripts\install.mjs --profile w7rollback --bundle .local\e2e-dist\boundary-manager-dsh-0.1.0 `
  --data-dir .local\e2e-data --dsh "<dsh.cmd>" --dsh-home "Z:\AgentPlugins\dsh-home"
# 输出：已写入登录启动项：C:\Users\wethe\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\BoundaryManager-bmd.cmd
```

启动项内容：

```bat
@echo off
rem Boundary Manager bmd autostart (installed by scripts/install.mjs)
set "BM_DATA_DIR=Z:\AgentProjectHub\Boundary_Manager\.local\e2e-data"
start "" /min "F:\nvm\nvm\v24.22.3\node.exe" "Z:\AgentProjectHub\Boundary_Manager\packages\daemon\dist\bin.js"
```

执行该启动项（先停掉原 bmd 并删除陈旧 runtime.json）：

```text
started-pid=14296 port=10691
health-ok=True pid=14296 protocol=1
process=node ws=72.3MB
autostart-bmd-stopped
```

卸载 `w7rollback`（默认参数）后：`登录启动项（…Startup\BoundaryManager-bmd.cmd）：已移除`，`startup-entry-exists=False`，profile 校验已不含 shield。

## 8. 结论与遗留风险

| 项 | 状态 | 说明 |
|---|---|---|
| F-7：真实 DSH 安装/拦截/会话中断 | **已实测** | read 被 deny；write 触发 interrupt → DSH `turn_end` 以 `kind=hook` aborted，文件未创建；审计链记录 deny/interrupt |
| F-11：真实 DSH 内 `bm.secret.*` MCP 与 2FA | **已实测（带上述口径）** | list 成功；read 无 lease 返回 2FA 挑战；TOTP 批准后携 lease 重试成功；意图不一致会拒绝；交互式 lease 传递仍需人工/调大 TTL |
| 安装→卸载/回滚 | **已实测** | 备份→`dsh plugin add`→验后校验；幂等重复安装；损坏产物/profile 保护；patch 拒绝自动回滚；`--restore-config` 字节级恢复；自启写入/执行/移除 |
| 遗留风险 | — | ① 2FA lease 需人工回填且默认 30s TTL 偏紧；② 只在 headless 测试 profile 验证（未在 live `web` profile 上启用 shield，避免影响正在运行的会话）；③ 真实 DSH 升级后需重新跑 `bm doctor` 能力位探测；④ 认证模型依赖 `DEEPSEEK_API_KEY` 环境变量（headless 模板禁用了账号凭证行） |
