# 二阶段（v0.3）只读事实调研附录

> 日期：2026-12-16（Asia/Shanghai）。维护：W0 / lead。用途：给 [`PROJECT-PLAN-PHASE2.md`](PROJECT-PLAN-PHASE2.md) §16–§28 的平台/适配器计划提供可追溯输入。
> 本附录只记录**调研事实与来源**，不是验收证据，也不表示任何二阶段能力已经实现。本轮未修改任何 live profile、未安装/卸载真实插件、未写真实凭据。

## 1. 方法与边界

- 本机检查只读：命令/路径探测、安装记录、目录名与插件清单元数据；未打开 `.codex/config.toml`、`.workbuddy/settings.json`、DSH live profile 或凭据文件的内容（对 JSON 只提取顶层键名/安全字段）。
- 为判断 WorkBuddy 实际可扩展面，读取了其插件缓存里的 `.codebuddy-plugin/plugin.json` 与内置插件的 `hooks/hooks.json`（非凭据、非 live 内容改写）。没有运行 WorkBuddy 会话或改其配置。
- 官方资料以公开文档为准；本次部分 OpenAI 文档域名对本环境返回 403/超时，相关事实来自官方页面/官方索引摘要（下文标注“检索摘要”）。这类事实在 W15/W16 必须用目标版本实测复核，计划中均按“待验证/文档”处理。

## 2. 本机发现

### 2.1 DSH

| 项 | 事实 | 来源/备注 |
|---|---|---|
| 包版本 | `@deepseek-ai/dsh` **0.3.0-rc.1** | 读 `DSH_INSTALL_DIR/package.json`；`engines.node = ^24.22.3 \|\| >=26.13.1` |
| 安装位置 | `Z:\AgentPlugins\runtime\dsh-0.3.0-rc.1\node_modules\@deepseek-ai\dsh`（`lib/bin.js` 存在） | 环境变量 `DSH_INSTALL_DIR`（本轮会话） |
| 数据/宿主 | `DSH_HOME=Z:\AgentPlugins\dsh-home`；当前 profile 名 `web`（环境变量）；文档记录已有真实 DSH E2E 在隔离 headless profile 完成、live `web` 未启用 shield | `docs/E2E-DSH.md`、`docs/PROGRESS.md`；本轮没再读写 live profile |
| 结论 | v1 基线保留；Linux 无真实 DSH E2E 证据 | 不能把 Windows E2E 复用到 Linux |

### 2.2 WorkBuddy

| 项 | 事实 | 来源/备注 |
|---|---|---|
| 桌面版版本 | **5.8.3** | Windows 卸载记录 `DisplayName=WorkBuddy 5.8.3`、`DisplayVersion=5.8.3`；`.workbuddy/app/renderer-version.json` 为 `{"version":"5.8.3"}` |
| 安装位置 | 卸载记录 `DisplayIcon=F:\workbuddy\WorkBuddy.exe`；开始菜单快捷方式指向同一路径 | `Get-Command workbuddy`/`WorkBuddy` 不在 PATH；本会话对该目录的读取返回 Access denied，未提权绕过，因此未检查二进制/资源内容 |
| 用户数据根 | `%USERPROFILE%\.workbuddy` | 只读列目录；含 `settings.json`、`plugins/`、`binaries/`、`app/`、`sessions/`、`logs/` 等 |
| 设置顶层键 | `sandbox`、`claw`、`autoLaunchDefaultApplied`、`enabledPlugins`、`officeMarkdownDefaultClaimAttempted`、`officeFileAssociationsRepairMarker`（未读值） | 本机 `settings.json` 当前**没有顶层 `hooks` 字段**；不代表插件可提供的 hooks 不存在 |
| 已安装插件索引 | `plugins/installed_plugins.json` 顶层 `version/plugins`；`plugins` 有 40 个键 | 记录字段如 `scope/installPath/version/installedAt/lastUpdated`；未展开第三方外链或凭据 |
| 插件清单/钩子 | 缓存中有 `.codebuddy-plugin/plugin.json`，部分内置清单的 `hooks` 为 `./hooks/hooks.json`；可见插件目录 `codebuddy-plugins-official`、`workbuddy-builtin`、`workbuddy-wecom-unified` | 只读清单与内置 hook 文件 |
| 内置 hook 实际事件 | `subscription-gate`：`PreToolUse`（matcher `Skill`）等；`wecom-a2a-auth`：`PreToolUse` matcher `^A2A(SendMessage\|GetTask\|CancelTask)$`；`workbuddy-docx`：`SessionStart`；`workbuddy-sheetagent`：`SessionStart`/`UserPromptSubmit`/`SubagentStop` | 均为 `"type":"command"`；命令使用 `node "${CODEBUDDY_PLUGIN_ROOT}/..."`；这说明 **5.8.3 Desktop 的插件运行时确实读并执行 hook 配置**（至少内置插件如此） |
| 内置 MCP | `mcp-miora` 清单 `.mcp.json` 用 `${CODEBUDDY_PLUGIN_ROOT}` 定位 stdio 服务；`.codebuddy-plugin/plugin.json` 描述其为 WorkBuddy bundled MCP app | 说明 Desktop 插件可绑 MCP；**不证明任意第三方插件可安装/会生效** |
| WorkBuddy Code CLI | PATH 上没有 `codebuddy`/`workbuddy`，未安装 | 官方文档另述 `@tencent-ai/codebuddy-code`，命令 `codebuddy`/`cbc`，配置 `~/.codebuddy`，有 Linux 安装入口；这是与 Desktop 5.8.3 不同的形态 |

### 2.3 Codex

| 项 | 事实 | 来源/备注 |
|---|---|---|
| 安装痕迹 | `%USERPROFILE%\.codex` 存在（顶层含 `config.toml`、`plugins/`、`sessions/` 等）；`%LOCALAPPDATA%\OpenAI\Codex\bin\...\codex.exe` 存在；`.codex/plugins/.plugin-appserver/codex.exe` 存在 | 未读 `config.toml` 内容/登录凭据/会话 |
| 版本探测 | 执行 `.codex/plugins/.plugin-appserver/codex.exe --version` 无 stdout，退出码 **-1073741819**（0xC0000005）；文件版本元数据为空 | **没有取得可信安装版本**；不写“Codex x.y.z 已安装” |
| PATH/安装记录 | `Get-Command codex` 无结果；常见卸载键未找到 Codex/OpenAI 条目；`Get-StartApps` 无 Codex；`%LOCALAPPDATA%\Programs` 无 Codex | 安装来源/是否有 Desktop 入口待 W15 在隔离测试环境确认 |
| 插件/扩展迹象 | `.codex/plugins/cache/openai-bundled/**/.codex-plugin/plugin.json`，`openai-primary-runtime/**`；`codex-app-tools/.mcp.json` 展示 MCP 服务及 `tools.<tool>.approval_mode` 示例 | 只能证明本机有 Codex 插件缓存；缓存含多个版本目录，不能据此断言当前 CLI 加载了哪个版本 |
| 结论 | 用户已确认只做 Codex CLI；W15 起点必须在可隔离环境钉住精确稳定版并记录（DEC-P2-3 / §27.3） | 本机状态不作为任何已支持声明，也不作为版本依据 |

### 2.4 仓库/CI 基线（只读核对）

- `git rev-parse HEAD` 为 `92ad2b4`，main 与 origin/main 一致；F-13 相关提交 `94cbcb7` 已修改 `KNOWN_GAPS` 为 9 项。
- `.github/workflows/ci.yml` 当前仅 `ubuntu-latest` 单作业，Node 24 / pnpm 10.34.10 / `pnpm verify`；没有 Windows CI job（Windows 本地验证记录在 v1 文档中）。
- `packages/core/src/platform.ts` 当前 `AdapterId='dsh'|'codex'|'claude-code'`；`packages/adapters/sdk/src/index.ts` 当前只有 `detect/normalize`；`packages/crypto/src/kek.ts` 的非 Windows 默认仍是 `createFileKekProvider`（`file-degraded`，0600 明文 KEK）。
- `packages/app/src/process.ts` 非 Windows 分支为 unsupported sampler（只在注入 provider 的测试下可用）；`packages/app/src/inventory.ts` 为 Linux 只有有限的 `.desktop` 目录扫描；`packages/guard/src/path.ts` 默认大小写不敏感并把 `\` 换 `/`。
- `scripts/install.mjs` 当前拒绝非 Windows；`scripts/dev.mjs` 已有 `xdg-open` 雏形但整体流程没有 Linux 实机验收；`templates/dsh-bundle/mcp-bridge.cjs` 已有 Linux `XDG_STATE_HOME/BoundaryManager` 兜底路径。
- 以上是计划要改/验收的现状依据，本轮未改这些业务文件。

## 3. 官方资料摘要（访问日 2026-12-16）

### 3.1 OpenAI Codex

| 来源 | 可确认内容 | 本次访问/限制 |
|---|---|---|
| [Hooks | ChatGPT Learn](https://learn.chatgpt.com/docs/hooks)（官方索引/检索摘要） | 事件族含 `PreToolUse`、`PermissionRequest`、`PostToolUse`、`PreCompact`、`PostCompact`、`SessionStart`、`SubagentStart`、`SubagentStop`、`UserPromptSubmit`、`Stop`、`Interrupt`；`PreToolUse` 可用 `hookSpecificOutput.permissionDecision="deny"` + reason；`PermissionRequest` 在本来就要弹审批时可用 allow/deny/decline-to-decide；`PostToolUse` 可 `decision:"block"`/`systemMessage`/`additionalContext`，未看到通用 `updatedToolOutput`；`Interrupt` 是观察事件，不支持 matcher；PreToolUse/PermissionRequest 不支持 `continue/stopReason/suppressOutput` 等通用字段（返回会被记为 hook 失败并继续） |
| 同上「Review and trust hooks」 | Codex 记录 hook 定义当前哈希的信任；新/修改 hook 标记待审查并**skip until trusted**；CLI `/hooks` 用来审查/信任/禁用；可用 `--dangerously-bypass-hook-trust` 仅限外部已审查的自动化场景 | 我们在安装后必须报告未信任状态，不自动用 bypass |
| 同上（插件 hooks 摘录） | 启用插件可带 hooks（如 `.codex-plugin/plugin.json` 的 `hooks` 或默认 `hooks/hooks.json`），与其他 hook 合并、走同一信任审查 | 可用插件作为交付载体；真实安装入口待在目标 CLI 版本验证 |
| [Codex 配置参考](https://developers.openai.com/codex/config-reference) / [高级配置](https://developers.openai.com/codex/config-advanced)（检索摘要） | `config.toml` 的用户级位置 `~/.codex/config.toml`、项目级 `.codex/config.toml`；`features.hooks` 为布尔开关（旧名 `features.codex_hooks`）；`hooks` 支持内联 TOML 与 `hooks.json`；Windows `commandWindows` 可给覆盖命令；`hooks.managed_dir` 等托管目录不在用户计划范围 | 计划以用户级 non-managed hooks 为主，展示信任审查；不假设可自动化绕过审查 |
| [Codex MCP 文档](https://developers.openai.com/codex/mcp)（检索摘要） | MCP server 可配 `default_tools_approval_mode`（auto/prompt/approve）及 `tools.<tool>.approval_mode` 逐工具覆盖 | MCP 审批配置与 BM 2FA 分开；可作为额外宿主审批层，不等于我们的租约 |
| [Codex 插件/Plugin 文档](https://learn.chatgpt.com/docs/plugins) 与 Codex Manual 检索摘要 | 插件可捆绑 skills、MCP、hooks；CLI 有 `/plugins` 浏览/安装 UI，`codex plugin` / marketplace 为实验性 CLI；安装与启用状态是分开的 | 插件/配置安装按目标版本选稳定路径；未验证前不承诺一键 CLI 安装 |
| [openai/codex issue #54072](https://github.com/openai/codex/issues/54072)（社区问题，不是官方契约） | Windows 上 hook 经 PowerShell/`-Command` 包装，exit code 2 可能变成 1，最终 hook 状态失败而工具继续；JSON deny 不依赖 exit code 2 | 二阶段用 JSON deny，并在 Windows 真实回归；该问题可能随版本修复，必须按钉住版本验证 |
| [openai/codex issue #32360](https://github.com/openai/codex/issues/32360)（社区问题） | `PreToolUse` 的 `exec_command` 输入可能只有命令、cwd 用 turn cwd，而不是命令实际 workdir | Codex normalizer 不把 cwd 当确定值；W15 复现后记录/走安全侧 |

> 直接 `web_fetch` `developers.openai.com/codex/config-advanced`/`.../codex-manual.md` 本次返回 HTTP 403、`learn.chatgpt.com` 直连超时；上表引用的具体句子来自搜索结果中的官方页面摘要与官方 URL。无法打开全文不改变“需要版本实测”的结论。

### 3.2 WorkBuddy / WorkBuddy Code

| 来源 | 可确认内容 | 对设计的约束 |
|---|---|---|
| [WorkBuddy 桌面端插件（官方）](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Plug-In) | 插件组件包含技能、MCP 连接、快捷指令、自动化规则（Hooks）、智能体；市场可安装/启停/更新 | 证明 Desktop 产品面有 hooks；未给本地第三方插件安装/开发格式 |
| [WorkBuddy Code 插件参考（官方）](https://www.workbuddy.cn/docs/cli/plugins-reference) | 插件可提供 Skills、Agents、Hooks、MCP、LSP；Hooks 位于 `hooks/hooks.json` 或 `plugin.json` 内联；事件表含 `PreToolUse`/`PermissionRequest`/`PostToolUse`/`PostToolUseFailure`/`SessionStart`/`Stop` 等；插件 MCP 用 `mcp.json`（优先）或 `.mcp.json`，路径用 `${CODEBUDDY_PLUGIN_ROOT}`/`${CODEBUDDY_PLUGIN_DATA}`；CLI 有 `codebuddy plugin install/disable/uninstall/list`；清单位置 `.codebuddy-plugin/plugin.json`（也识别 `.workbuddy-plugin` 等） | WorkBuddy Code CLI 的安装/钩子基础面；不要把它直接当 Desktop 5.8.3 的配置格式 |
| [WorkBuddy Code Hook 参考（官方）](https://www.workbuddy.cn/docs/cli/hooks) | 文档针对 CodeBuddy Code v1.16.0+，标注 **Beta**；支持 27+ 事件；`PreToolUse` 输出 `permissionDecision: allow\|deny\|ask`、`permissionDecisionReason`、`modifiedInput`；`PostToolUse` 支持 `additionalContext`/`updatedToolOutput`；`allow` 绕过权限系统；退出码 2 阻断、其他非零继续（部分事件例外）；Windows command hook 强制 Git Bash（文档安全指南）；多来源 hook 合并、外部修改需 `/hooks` 审查；`prompt` hooks 调用 LLM（有网络/数据外发风险） | 我们的命令 hook 不用 prompt 类型，避免把工具输入发给模型；使用 JSON 输出；`ask` 存在但不等于 BM 2FA；输出改写可用性必须按目标版本实测 |
| [WorkBuddy Code CLI 安装指南（官方）](https://www.workbuddy.cn/docs/cli/installation) | npm 包 `@tencent-ai/codebuddy-code`（命令 `codebuddy`/`cbc`/`codebuddy-code`）；原生二进制 Beta 支持 macOS/Linux（arm64/x86_64）/Windows x86_64；默认配置目录 macOS/Linux `~/.codebuddy`、Windows `%USERPROFILE%\.codebuddy`；可由 `CODEBUDDY_CONFIG_DIR` 覆盖；Node 要求 ≥18.20（仅该工具自身，不是 BM 的 Node 要求） | 已由 DEC-P2-2 选为 Windows/Linux 的 WorkBuddy surface；官方只说明支持 Linux 平台类别，实际验收限 DEC-P2-1 的 Ubuntu 24.04/Debian 13 x86_64；精确 CLI 版本 W16 起点钉住；BM 仍需 Node ≥24 |
| [WorkBuddy 企业版安装指南（官方）](https://www.workbuddy.cn/docs/enterprise/215235198401355776) | WorkBuddy 桌面端支持 Windows/macOS/Linux/鸿蒙；Linux 环境要求列统信 UOS、银河麒麟桌面操作系统 V10、x86_64/ARM64；其他发行版可从官网下载 `.deb`，并注明具体兼容范围随版本变化 | **不能说 WorkBuddy Desktop 在 Ubuntu 等主线发行版受支持**；若用户要 Linux Desktop，需确认国产发行版/架构/测试环境 |
| [WorkBuddy Code CLI 权限模式/安全文档索引](https://www.workbuddy.cn/docs/cli/security) | 仅确认文档存在，不作为本次细节依据 | W16 启动时按目标版本补读权限/工具/审批具体页 |

> 版本差异提醒：`workbuddy.cn/docs/cli` 页面 title 仍可见“CodeBuddy”，安装包命令也是 `codebuddy`；官方 WorkBuddy Desktop 文档和本地 Desktop 数据根是 `.workbuddy`。本计划统一用 **WorkBuddy Code CLI** 指该 CLI 产品族，但 `codebuddy` 命令名/配置根是实际事实。

## 4. 调研结论与必须带到实现期的验证点

1. Codex **有**真实的一等 hooks，不只是“MCP/审批/事后审计”占位；但支持的响应语义比 WorkBuddy Code/DSH 窄（`ask`、输出改写、取消轮次不能预设），且 hooks 信任按哈希要求审查。W15 可做出真正适配，必须先钉版本并实测。
2. WorkBuddy 在本机 Desktop 5.8.3 有真实插件 hook 证据；同时 WorkBuddy Code CLI 文档提供更丰富的 Beta hook 面与 Linux 入口。二者架构、配置根和验收需分开；用户必须先选形态/版本。若要求 Desktop 且要主流 Linux，需面对官方只列 UOS/麒麟的边界。
3. Linux 工作不是“改路径字符串”：KEK、XDG 权限、systemd/XDG、自启、`/proc`、终止、清单、路径大小写和 CI 都是独立工作项；v1 的现有非 Windows 兜底（特别是 `file-degraded` 默认）不能直接当二阶段答案。
4. 证据 v2 必须与 v1 并行；F-13 已证明“向旧已知洞清单追加必填项”会破坏旧包，故不能重复该做法。
5. 本轮只做只读调研，没有修改任何业务代码、live profile 或真实凭据。**2026-12-16 用户随后确认接受全部推荐项**：范围/平台/surface/降级/测试隔离/版本策略均已冻结为 `DEC-P2-1…6`（见 `PROJECT-PLAN-PHASE2.md` §27.2）。精确 Codex CLI 与 WorkBuddy Code CLI 版本分别在 W15/W16 起点钉住（§27.3）；在钉住前，不把这些版本细节当作已验证。
