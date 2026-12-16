# Boundary Manager 项目计划书 · 第二阶段（Linux + Codex + WorkBuddy）

> 版本 **v0.3.0（已冻结实施基线）** · 2026-12-16
> 本文件是 v1 的 [PROJECT-PLAN-PHASE1.md](PROJECT-PLAN-PHASE1.md) 的续篇。为避免单文件过大（Typora 卡顿），章节号沿用跨阶段编号 **§15–§28**；v1 的 §0–§14 与附录 A/B 留在第一阶段文件，术语、配置与 v1 历史以那里为准。
> **用户已于 2026-12-16 确认接受全部推荐项**：范围/目标平台/宿主 surface 已按 §27.2 的 DEC-P2-1…6 冻结（详见 §27）；架构决策见 §27.1 的 D-8…D-16。**M8（W10）已于 2026-12-17 验收通过，仅完成契约与平台抽象；M9–M13 仍全部 ⬜ 未开始。二阶段整体尚未实现/验收。** 本文件写的是实施基线与验收目标，不是二阶段完成声明。
> 变更方式：任何架构级改动先在本文改并经 W0 评审，再开分支实现；已冻结决策如需更改，必须新增 DEC 变更记录并说明影响，不得静默放宽。

---

## 15. 二阶段范围与完成定义（v0.3.0 已冻结）

### 15.1 范围

二阶段（以下简称 P2）的输入是用户 2026-12-16 确定的四项目标：

1. **Linux 原生可用**：`bm` CLI、`bmd`、Studio、构建、安装/卸载、自启、`doctor`、证据、扫描、软件禁用、加密库等在实际 Linux 主机上真实运行，不是只让单测在 Linux 跑绿。
2. **Codex 与 WorkBuddy 是真适配**：先查清目标版本/形态的真实 hook、工具、审批、MCP、配置和安装面，再实现并验收；不得用占位 `AdapterId`、只加一个 MCP 配置或只写文档代替。DSH 继续支持，v1 的 Windows + DSH 能力不缩水。
3. **跨平台功能逐项适配**：至少覆盖 KEK/凭据、软件禁用（采样、清单、终止）、守卫路径语义、网络/浏览器、vault 注入、MCP、脱敏扫描、安装与自启、测试与 CI。不能直接搬运 Windows 实现假定。
4. **能力边界显式化**：做不到或只能降级的，必须进入 §18 矩阵、§22 已知洞、产物 DETAIL/证据声明；UI 和 `doctor` 不得把降级显示为完整防护。

**不自动包含**：macOS、Claude Code 实现、容器/VM `ExecutionHost`、团队同步、内核级 EDR、独立安装包/应用商店发布、WSL 专门支持。它们不在本计划的里程碑或承诺内；Claude Code 的 `AdapterId` 仅作为历史占位保留，不可被选择为已支持目标。本轮范围已按 §27.2 的 DEC 冻结，不自行扩范围。

### 15.2 完成定义（只有 M13 通过才可称“二阶段已交付”）

- 选定的 Linux 发行版/架构上，用隔离数据目录完成 **安装 → bmd/Studio 启动 → 配置保存 → 生成 → 安装适配器 → 实际拦截/审批 → 证据导出与离线验证 → 卸载/回滚** 的端到端验收；有命令、输出摘要、版本与证据索引。
- 选定的 Codex/WorkBuddy 形态+版本上，同样跑通真实隔离环境；没有真实宿主证据的能力只能列“未验证”，不能列入“已完成”。
- 现有 v1 Windows + DSH 的 M0–M7 证据链、tag `m7`、527 tests / 56 files 基线不被破坏；v1 的 9 项 `knownGaps` 不被改写。
- CI 在 Windows 与 Linux 两个必需平台通过；真实凭据不进入测试、日志或仓库；没有修改用户 live profile 的自动化默认行为。

### 15.3 规划原则

- **先契约、后平台、再适配器、最后总集成**：能力/版本协商和 provider seam 不先定，Linux 与两个宿主各自长出一套，会把 v1 冻结层冲垮。
- **能力来自探测，不来自产品名**：同一产品的桌面版与 CLI、不同版本可能有不同 hook 语义；`PlatformInfo` 要能表达 `unknown`，不能用“没报错”推断“支持”。
- **宁可真降级，不要假完整**：例如外部 hook 进程被宿主跳过/超时后是否 fail-open，由宿主决定；若不能扭转，就写进声明并降低能力等级，不宣称 fail-closed。
- **插件端热路径仍然本地判定**：策略必须在 bundle 内的签名快照上求值；审批/审计/特权动作走 bmd。不能把每次工具调用改成网络往返。

---

## 16. 二阶段事实基线（2026-12-16，只读调研）

> 本节是计划输入，不是实现结果。详细命令、官方来源、冲突与未验证项见 [`PHASE2-RESEARCH.md`](PHASE2-RESEARCH.md)。调研没有修改 live profile、没有安装/卸载插件、没有写真实凭据。

**16.1 关键事实（完整命令、版本限制与来源见 [`PHASE2-RESEARCH.md`](PHASE2-RESEARCH.md) §2–§3）**：

- **DSH**：`0.3.0-rc.1`，M0–M7 已验收；Linux 没有真实 E2E，必须新做。
- **WorkBuddy Desktop 5.8.3**（Windows）：本机内置插件确有 `PreToolUse` command hook 与插件 MCP，第三方插件受支持的安装/信任/卸载流程待 W16 验证；按 DEC-P2-2 只做 Windows。WorkBuddy Code CLI 本机未安装，官方有 Beta hooks 与 Linux 安装入口，作为 Windows/Linux 的第二 surface；精确版本 W16 起点钉住。
- **Codex**：本机存在二进制/插件缓存，但 `codex.exe --version` 以 `0xC0000005` 退出，版本未知。官方 Hooks 有真实 `PreToolUse` 等事件，但非托管 hook 按定义哈希需 `/hooks` 审查，`PreToolUse` 文档未列 `ask`，未提供通用输出改写；Windows 存在 exit 2 被 shell 包装变 1 的社区复现。故用 JSON deny、降级 ask/中断/输出能力，并在 W15 钉住 Codex CLI 稳定版；只做 CLI（DEC-P2-3）。
- **基线**：v1 已验收，CI 只有 Linux 单作业，非 Windows 有 `file-degraded` KEK 与 `/proc`/终止/自启缺口；本阶段按 §17–§28 补齐。

**16.2 证据等级**：`已验收`（仅 v1 Windows+DSH）、`目标·待验收`（写入里程碑/AC，无完成证据）、`降级`（已获用户接受，须显式披露）、`待实测`（版本细节，不作承诺）。§18 的 T/T? 都不是完成声明。

---

## 17. 二阶段目标架构与契约变更

### 17.1 组件与依赖

```
           DSH bundle       Codex plugin/bundle       WorkBuddy plugin/bundle
                \                   |                          /
                 +----- 适配器宿主契约（packages/adapters/sdk，v2 additive）
                 |                   |                          |
                 +----------> packages/adapters/kit（共享 hook/MCP 运行时）
                 |                   |                          |
                 |         core + policy + guard/net/app 的纯求值
                 |                   |
                 |         bmd（审计/2FA/lease/vault/scan/证据）
                 |                   |
           packages/platform：HostPaths / Process / Keystore / Autostart /
                              BrowserOpener / PackageInventory / HostInfo
                 |                   |                          |
               Windows              Linux（systemd user / XDG / /proc / Secret Service）
```

建议的新增包（名称与 package 边界在 W10 契约稿中冻结；不得让功能包绕过 provider 直接读 `/proc` 或 `HOME`）：

- `packages/platform`：平台服务接口 + 默认 provider；纯路径/权限/会话探测可单测。v1 `daemon.resolveDataDir`、`install-lib`、`dsh.local-env`、`mcp-bridge` 中重复的路径逻辑应收敛到这里。
- `packages/adapters/kit`：供 Codex/WorkBuddy 复用的签名快照加载、策略求值、hook 输入输出抽象、审计 spool/上报、一次性 2FA lease 桥接、MCP stdio 桥的共享运行时。**不依赖 DSH adapter**；DSH 仍可保留自己的实现，不在本阶段为了“统一”重写已验证的 v1。
- `packages/adapters/codex`、`packages/adapters/workbuddy`：只做探测、动作规范化、模板/安装计划与宿主协议映射。两者不得互相导入。

依赖方向保持无环：`core ← platform ← 功能包`；`core + policy + guard/net/app ← adapters/kit`；`adapters/kit + platform ← adapters/{codex,workbuddy}`；`policy` 仍不得依赖文件系统/网络/daemon。现有 DSH 适配器通过最小的 `platform` 注入获取新语义，不反向 import 新适配器。

### 17.2 平台服务抽象（契约骨架）

W10 需要冻结的**能力语义**（名字可微调，语义不能少）：

| 服务 | 目的 | 至少表达 |
|---|---|---|
| `HostInfo` | 探测环境，供 UI/doctor/矩阵 | `platform`、发行版/版本（Linux 可未知）、arch、会话类型（systemd/XDG/无桌面）、是否会写盘 |
| `HostPaths` | XDG/Windows 路径与安全文件 | 配置根、数据根、state/runtime 根、权限模式；原子写/权限收紧/拒绝 symlink；显式 `--data-dir` 可覆盖 |
| `KekProvider`（扩展现有） | 系统凭据绑定 | `id`、`osBound`、可用性/锁定/不可用原因；`loadOrCreate`；Linux 无隐式明文回退 |
| `ProcessBackend` | 采样与身份 | 采样、可执行路径、boot/start-time、权限失败原因；可注入 fake |
| `ProcessKiller` | 终止 | 身份校验（pid + start-time/boot-id）、先 TERM 后 KILL、后代集合、结果 `ok/error/code/stillRunning`；不得只靠 pid |
| `PackageInventoryProvider` | 软件清单 | 来源状态与错误、desktop/package 条目、能力位（signer 是否可用）；禁止把不可用来源报告为成功 0 条 |
| `AutostartDriver` | 登录自启 | 安装/检查/移除/回滚；只拥有自己创建的文件；不请求 root |
| `BrowserOpener` | 打开 Studio | 平台命令候选、失败回退、只做 argv 不做 shell 拼接 |

### 17.3 适配器能力模型（新增，取代“只靠 `Capability[]` 布尔位”的推断）

v1 的 `PlatformInfo.capabilities: Capability[]` 只表达 DSH 的固定能力名，无法表达“支持 deny 但不支持 ask”“hook 进程失败会不会放行”“只支持参数级推断”。二阶段新增结构化报告（放 `core` 类型；`PlatformInfo.capabilities` 原字段不删，避免破坏 v1 消费者）：

```ts
type CapabilityLevel = 'enforce' | 'observe' | 'infer' | 'none' | 'unknown';
type CapabilityKey =
  | 'tool.beforeVeto' | 'tool.askNative' | 'tool.afterRewrite'
  | 'turn.interrupt' | 'fs.intent' | 'cua.prepare' | 'mcp.tools'
  | 'session.start' | 'session.stop' | 'hook.trustReview' | 'hook.failClosed';
interface CapabilityClaim {
  level: CapabilityLevel;
  reason?: string;
  probeId?: string;          // 哪次只读探测/契约 fixture 支持这个结论
  versionRange?: string;     // 只在被测版本范围成立
}
interface AdapterCapabilityReport {
  adapterId: AdapterId; surface: string; productVersion?: string;
  host: { platform: 'win32' | 'linux'; distro?: string; arch: string };
  claims: Partial<Record<CapabilityKey, CapabilityClaim>>;
  probedAt: string; trustedHooks?: 'trusted' | 'needs-review' | 'unknown';
}
```

约束：没有探测证据的能力只能是 `unknown`，不能生成“完整防护”的报告；`enforce` 必须由至少一个目标宿主验收用例证明；`hook.failClosed` 为 `none` 时必须在矩阵与证据声明中出现。具体字段/签名由 W10 在契约测试中冻结，W15/W16 只能填真实探测结果。

### 17.4 Adapter SPI v2（additive）

保留 v1 的 `Adapter { id; detect(); normalize() }` 导出与 `DshAdapter`，不破坏已有 DSH 生成器。新增 `AdapterV2`（或同义的版本化接口，W10 定稿）承载二阶段真需要的能力：

1. `detect()`/`probe()`：**只读**，返回安装位置、产品/版本、配置根、候选 surface、上述 capability report；不得初始化 profile 或写配置。
2. `normalize(tool, args, ctx)`：工具名、参数 schema、cwd 与会话信息映射成 `NormalizedAction[]`；未知工具落 `unknown`，按策略默认处理，不静默放行。
3. `generate(input)`：产出可审阅的 bundle/zip/清单；确定性、不含密钥/绝对机器路径（自启动例外由 installer 写，不进 bundle）。
4. `installPlan(profile, env)` / apply / verify / uninstall：先返回可审阅计划（目标路径、会改哪些文件/配置、后备/回滚点），再由安装驱动执行；应用后必须验证宿主真的加载且有 hook 信任状态，不能只看文件存在。

### 17.5 必须改的冻结契约：请求清单

> 这些是二阶段的**契约变更请求**，由独立 W10/M8 任务先行落地；在 W10 验收前，W11–W17 不得私自改 `packages/core` 或 SDK。下面是已冻结的设计方向，**尚未改代码**。

| 请求 | 现契约/现状 | 变更 | 兼容/版本策略 |
|---|---|---|---|
| C-P2-01 | `AdapterId = 'dsh' \| 'codex' \| 'claude-code'`；`workbuddy` 不存在 | 扩展为 `'dsh' \| 'codex' \| 'workbuddy' \| 'claude-code'`；保留 `claude-code` 占位但不可选 | 纯增量联合类型；TS 穷尽分支会显式报错，便于清点；v1 配置只用 `dsh`，仍合法。不要重命名/删除旧成员 |
| C-P2-02 | `PlatformInfo.capabilities: Capability[]` 只有 7 个布尔式名称 | 新增 §17.3 capability report（含 surface/version/level/evidence/trust）；旧字段原样保留并由适配器兼容填充 | additive；旧消费者不受影响；新消费者不得仅凭旧数组断言完整能力 |
| C-P2-03 | `packages/adapters/sdk` 只有 `detect/normalize`，无生成/安装统一接口 | 新增版本化 `AdapterV2`（探测/报告/规范化/生成/可审阅安装计划/验证/卸载）；DSH 提供兼容 facade，不在本轮重写其已验证生成器 | additive；`ADAPTER_CONTRACT_VERSION = 2`；v1 DSH 路径保持 produce 相同产物 |
| C-P2-04 | 动作来源只有 `sessionId/agentId/turn/cwd`；无法在证据中分辨适配器 | `ActionOrigin` 增加**可选** `adapterId?`、`surface?`、`toolCallId?` 等；新适配器必须写 `adapterId` | 缺失字段的旧事件 canonical hash 不变；新事件审计仍是同一哈希链，只 hash 实际字段 |
| C-P2-05 | `EvidenceDeclaration.formatVersion: 1`；`KNOWN_GAPS` 全局固定 9 项；`PlatformInfo` 不能表达降级 | 新增 `formatVersion: 2`：含 host（os/distro/arch）、adapter{id,surface,version}、能力/降级摘要、KEK 提供者、hook 信任状态、v2 gap 清单。`formatVersion:1` 及 9 项清单保持冻结 | **并行版本**：新 verifier 接受 v1 与 v2；v2 必须用新 verifier，旧 verifier 不要求读 v2；不得把 P2 新空洞追加成 v1 必需项。旧 v1 证据包（F-13 后 9 项）继续通过；6 项的 F-13 前旧包仍按现行 v1 规则拒绝 |
| C-P2-06 | `PROTOCOL_VERSION=1`、`CONFIG_SCHEMA_VERSION=1`、证据没有独立格式版本语义 | 保持现有 HTTP 协议直到出现真正的破坏性 wire 改动；新增可选字段/路由先按兼容变更处理；新增 `ADAPTER_CONTRACT_VERSION=2`；证据版本走独立 `formatVersion` | 若 W10/W12 发现必须改既有请求/响应/链格式，先写 ADR 并 `PROTOCOL_VERSION+1`；不得以“新字段”为名改变旧语义。config 仅允许可选新字段；若必须破坏性改 schema，再升 `CONFIG_SCHEMA_VERSION` |
| C-P2-07 | `KekProvider` 只有 `id/osBound/description/loadOrCreate`；非 Windows 默认静默 `file-degraded` | 扩展可选能力/错误分类（unavailable/locked/corrupt）或新 `KekProviderV2`；Linux 默认不再返回 file provider | 保持 Windows DPAPI 行为与现有 fake provider 测试；需要新 provider 的调用点经 W12 改动；不改变既有密文格式 |

---

## 18. 平台 × 适配器能力与降级矩阵（目标）

> 图例：**已验收**=仅 v1 Windows+DSH 已有证据；**T**=目标，尚未实现/验收；**T?**=目标但依赖目标版本实测，当前不得宣传；**D**=已获用户接受的降级替代（须显式披露）；**—**=本阶段不做/不提供。§27.2 的 DEC-P2-1…6 已冻结范围；下面所有 T/T? 都不是完成声明。

### 18.1 宿主与操作系统支持目标

| 宿主 | Windows 10 22H2 / 11 x64 | Linux x64（Tier 1：Ubuntu 24.04 / Debian 13） | 备注 |
|---|---|---|---|
| DSH 0.3.0-rc.1 | **已验收**（v1） | **T**：M8–M10；实际选定的 Linux 发行版上跑通 | 保留 `engines.dsh` 约束；Linux 新端到端证据不能沿用 Windows E2E |
| Codex CLI（稳定版在 W15 起点钉住并记录） | **T?** | **T?**：M11 | DEC-P2-3：本阶段只做 Codex CLI，Desktop/IDE 后续；Windows+Linux |
| WorkBuddy Desktop | **T?**：Windows 5.8.3；第三方插件安装/信任待验证 | **—**：不纳入 Linux | DEC-P2-2：桌面端只做 Windows 5.8.3；官方 Linux 桌面仅 UOS/麒麟，不属于本轮 Tier 1 |
| WorkBuddy Code CLI（文档命令 `codebuddy`，包 `@tencent-ai/codebuddy-code`） | **T?**：M12 | **T?**：M12（Tier 1 x86_64） | DEC-P2-2：与 Desktop 5.8.3 分别验收；精确版本在 W16 起点钉住并记录，不能把两者 hook 结论互套 |
| macOS | —（后续另议） | — | 不因代码可编译就声称支持 |
| WSL / 容器宿主 | — | — | 非原生 Linux 桌面发行版；后续另议 |

### 18.2 Windows 与 Linux 的 DSH 功能目标

| 能力/功能 | Windows + DSH（v1） | Linux + DSH（P2 目标） |
|---|---|---|
| 启动器 / `bm studio` / 构建 / Studio | **已验收** | **T**：Node 入口、XDG、浏览器、无 Windows 依赖（§19） |
| 守卫目录 r/w/e 与登记表 | **已验收**（含已知洞） | **T**：POSIX 大小写敏感、`\` 为文件名字符、symlink/悬空路径；shell 仍仅推断；挂载别名/硬链为已知洞 |
| 网络与浏览器（参数级 + CDP） | **已验收**（深度依赖 CDP） | **T**：URL 规则复用；Linux Chromium CDP 实连；无 CDP 明示降级 |
| 软件禁用（工具参数 + 后台） | **已验收**（真实 kill 未手工全测） | **T**：`/proc` 采样、桌面项 + 包管理器清单、TERM→KILL、PID 复用防护；**signer 不提供**（D），hash/exe/name 可用 |
| 加密库 / 2FA / MCP | **已验收**（DPAPI，真实 DSH MCP/2FA） | **T**：Secret Service 默认；无解锁 keyring 则 vault 不可用；文件 KEK 仅显式降级（D）；2FA/lease/MCP 需 Linux 实跑 |
| 脱敏扫描 | **已验收** | **T**：Linux 路径/大小写/行尾/git 历史实跑，复测性能与内存 |
| 证据 / declaration | **已验收**，v1 9 项空洞 | **T**：v2 声明含 Linux/DSH，原 v1 包继续可验；不回写旧包 |
| 安装 / 卸载 / 自启 / doctor | **已验收**（Windows Startup） | **T**：systemd `--user` 优先 + XDG autostart 兜底，卸载可回滚；`doctor` 不把跳过项报成通过 |
| 性能 | v1 本地实测有记录（见 PERFORMANCE） | **T**：Linux 用其自身指标重新测；不直接引用 Windows 数字 |

### 18.3 Codex（Windows / Linux）能力目标

| 能力 | Windows + Codex | Linux + Codex | 边界/依据 |
|---|---|---|---|
| 安装/版本/hook 探测 | **T?** | **T?** | `features.hooks`、实际安装位置、`/hooks` 信任状态；本机版本目前未知 |
| 工具调用前同步阻断 | **T?** | **T?** | 官方文档的 `PreToolUse` + JSON `permissionDecision: deny`；W15 用隔离真实宿主证明 |
| 正常放行不绕过宿主审批 | **T** | **T** | `pass` 不发 `permissionDecision: allow`（官方说明 allow 可绕过权限系统），无输出/exit 0 让宿主正常流程继续；需实测 |
| 结构化文件读/改（含 `apply_patch`） | **T** | **T** | 依目标版本工具名/参数；`exec_command` 的每命令 workdir 是否正确传入需核（社区已报缺陷） |
| shell 命令路径推断 / 执行登记 | **T?**，有已知洞 | **T?**，有已知洞 | 只有命令文本推断，不是系统级强制；`fs.intent`/`cua.prepare` 无对应深钩子（D） |
| 人工审批 / TOTP 2FA | **D** + **T** | **D** + **T** | PreToolUse 的官方文档未列 `ask` 为支持值；统一采用“挂起挑战/拒绝并提示→Studio/TOTP 批准→同摘要重试一次”；`PermissionRequest` 只作为宿主原生审批通道，不能冒充 BM 2FA |
| 本轮中途中断 | **D** | **D** | 只能拒绝当前工具 + 高危告警；**不承诺停止整轮**，除非目标版本实测证明可取消（不能把 `Interrupt` 观察事件当控制指令） |
| 事后结果脱敏/改写 | **D**：观察/告警；不承诺替换 | **D**：同上 | 官方 Codex PostToolUse 未给通用 `updatedToolOutput`；`secret.read` 明文结果默认禁用（`—`），只保留 vault 注入式 `secret.use` |
| MCP 工具面（vault 注入、扫描等） | **T** | **T** | Codex 支持 MCP；插件可捆绑 MCP 与 hooks；stdio bridge 不写入凭据 |
| 后台软件禁用 / 审计 | **T** | **T** | 由 bmd 采样/终止/审计；不依赖宿主 hook 覆盖真实执行后副作用 |
| hook 失败/超时/未信任 | **D，待证** | **D，待证** | 宿主可能跳过未信任或失败 hook 后继续执行；helper 要做到本地异常时输出 deny，但宿主强杀/超时无法保证；作为 §22 新空洞，不宣称 `hook.failClosed` |

### 18.4 WorkBuddy（Desktop / Code CLI；Windows / Linux）能力目标

| 能力 | Desktop 5.8.3（Windows，目标） | WorkBuddy Code CLI（Windows/Linux，目标） | 边界/依据 |
|---|---|---|---|
| 实际集成面 | **T?**：本机内置插件有 `PreToolUse` command/hook 文件；第三方插件安装与信任是 B | **T**：文档化插件 + hooks；Beta；版本在 W16 钉住 | 两个 surface 分开；`codebuddy` 当前未安装；CLI 文档根 `~/.codebuddy`，桌面数据根 `~/.workbuddy` |
| 工具调用前同步阻断 | **T?** | **T** | `PreToolUse` 文档支持 deny；桌面实际格式需用隔离实例验证；block 当前工具 |
| 放行不绕过宿主权限 | **T** | **T** | 文档称 `allow` 绕过权限系统；`pass` 应无决策/exit 0，让原生审批继续 |
| `ask` / 2FA | **T?** | **T**；2FA 仍走 BM 挑战/lease | 宿主支持 `ask`，但原生确认不等于 BM TOTP/绑定摘要；高风险动作统一采用 §18.3 的挂起重试流程 |
| 整轮中断 | **D/待验证** | **D/待验证** | 不把 `continue:false` 或 Stop 当已证实的整轮取消；默认拒绝当前工具 + 告警 |
| 输出脱敏 / `secret.read` | **T?**：需证明 5.8.3 支持输出替换 | **T**：文档有 `PostToolUse.updatedToolOutput`，仍须 E2E | 只在实测通过时启用并标 capability；否则同 Codex 一样禁用明文读取、只留注入 |
| MCP（vault 注入） | **T?** | **T** | 桌面有内置插件 MCP 证据；CLI 有插件 MCP 文档；均不写密钥进配置 |
| 后台软件禁用 / 审计 | **T**（bmd 侧与宿主无关） | **T** | 宿主是否提供启动工具不影响守护进程对新增进程的采样 |
| Linux 发行版 | **—**：不纳入（官方仅列 UOS/麒麟，不属于本轮 Tier 1） | **T**：DEC-P2-1 的 Ubuntu 24.04 / Debian 13 x86_64；精确 CLI 版本在 W16 起点钉住 | WorkBuddy Desktop 不能按 Ubuntu 宣称；主线 Linux 只做 WorkBuddy Code CLI |
| hook 失败/超时/信任 | **D，待证** | **D，待证** | Beta 行为、Windows Git Bash 依赖与超时/失败语义都要实测；不预设 fail-closed |

### 18.5 跨功能、与宿主无关的部分

- **脱敏扫描**：不依赖适配器 hook，凡是所选 OS 上 `bm scan`/Studio 可运行就应工作；Linux 仍需验证路径分隔符、大小写敏感、行尾与 git 历史。
- **证据包**：由 bmd 产生，适配器只提供审计数据；Windows+DSH 保持 v1 格式，Linux/Codex/WorkBuddy 用 v2 声明（§22），并披露真正的降级。
- **2FA/TOTP/lease**：守护进程层面的密码学原语与一次性租约语义不改；新适配器只替换“如何把 ask 变成宿主可执行的前置阻断/重试”。
- **浏览器深度检查**：CDP 通道是守护进程能力，不随 Codex/WorkBuddy hook 自动获得；无 CDP 时全部按“参数级 + 事后告警”降级，不能写成已完全拦截。

---

## 19. Linux 平台设计（目标；支持范围由 DEC-P2-1 冻结）

### 19.1 发行版、版本与架构

- **已确认的 Tier 1（DEC-P2-1）**：Ubuntu 24.04 LTS x86_64 + Debian 13 x86_64，systemd 桌面会话，GNOME/KDE 之一有可解锁 Secret Service；CI 的 `ubuntu-24.04` 只作为构建/测试环境，不等于对所有 Ubuntu/Debian 派生版的支持承诺。首轮只承诺 x86_64；ARM64 后续按证据扩展。统信 UOS / 银河麒麟不在本轮范围，除非后续另立 DEC。
- 本阶段只做原生 Linux（systemd 用户会话或常规桌面登录），**不做 WSL、容器宿主、musl/Alpine 专门适配**；若以后纳入，需重新评估 systemd/keyring/CI。macOS 不在本阶段。
- 无 root 假设：安装、自启、bmd、Studio 都以当前用户运行；不以 `sudo` 启动服务或给目录提权。不允许把守护进程作为系统级服务安装。
- 依赖口径：仓库 Node `>=24`、`packageManager pnpm@10.34.10`；DSH 0.3.0-rc.1 自身要求 `^24.22.3 || >=26.13.1`。Linux 验收必须显式记录实际 Node/pnpm/DSH/宿主版本；`npm run verify` 在 Linux 上不依赖 Windows PowerShell、`.cmd` 或 DPAPI。

### 19.2 目录、文件权限与安全写入

**默认布局（Linux，不用 `--data-dir`/`BM_DATA_DIR` 时）**：

| 类别 | 路径 | 内容/权限 |
|---|---|---|
| 配置 | `${XDG_CONFIG_HOME:-$HOME/.config}/boundary-manager/config.yaml` | 配置与规则；目录 0700，文件 0600 |
| 数据 | `${XDG_DATA_HOME:-$HOME/.local/share}/boundary-manager/` | `boundary.db`、`vault.db`（含 WAL/SHM）、`device-key.json`、备份、artifacts；目录 0700，文件 0600 |
| 状态 | `${XDG_STATE_HOME:-$HOME/.local/state}/boundary-manager/` | 审计锚点、spool、诊断状态；目录 0700，文件 0600 |
| 运行时 | `${XDG_RUNTIME_DIR}/boundary-manager/runtime.json`、`studio-runtime.json` | 仅当前用户可见；目录 0700，文件 0600；`XDG_RUNTIME_DIR` 缺失/不可用时落到 state 根的 `run/`（0700），不得用 `/tmp` 固定文件名 |

- **显式隔离目录**：`--data-dir <dir>`/`BM_DATA_DIR` 仍是开发/测试的单根“便携布局”，配置、数据库、runtime 等都在该目录，保持 v1 测试与 `.local/dev-data` 方式；默认 Linux 安装才是 XDG 分根。各模块必须使用同一个 `HostPaths` 解析，不能在脚本/Studio/daemon/桥接里各写一份。
- **权限实施**：安装与启动用 `umask 077`；`mkdir` 后显式 `chmod 0700`、`write` 后 `chmod 0600`，不能只依赖受 umask 影响的创建 mode。SQLite WAL/SHM、备份、artifacts、证据导出与 token 文件同口径。Windows 保持原 ACL/DPAPI 行为，不做破坏性 chmod 语义改动。
- **路径完整性**：创建/读取敏感文件前校验用户归属与模式；数据根不得是 group/world-writable；拒绝把关键文件/目录做成指向外部的符号链接。用 `lstat`/安全打开（能用 `O_NOFOLLOW` 的 Unix 平台）避免“检查后被换链”；原子写用同目录临时文件 + rename，保留 0600。错误要显示可操作路径和原因，不静默降级为更宽松权限。
- **迁移**：v1 从未正式支持 Linux，因此现有非 Windows 开发兜底路径（`XDG_STATE_HOME/BoundaryManager`）不作为稳定数据契约；W11 如发现旧目录，不得静默抢用/搬迁，需显式提示或指定 `--data-dir`。Windows 路径与数据文件位置不动。

### 19.3 bmd / Studio / 本地 HTTP

- `bmd` 与 Studio 只监听 `127.0.0.1`（IPv4 loopback），默认随机端口；不在本阶段监听 `0.0.0.0`、`::` 或 Unix socket。随机端口避让由 OS 分配，显式 `--port` 冲突给出可操作错误。
- Studio 保留 v1：一次性 `?token=` → `HttpOnly + SameSite=Strict` 签名 cookie、未认证 `/api/*` 401、Host 仅 `127.0.0.1:<port>`/`localhost:<port>`、跨源/无 Origin 的非只读请求 403、写操作同源校验。Linux 不降低强度。
- `bmd` 在 Bearer 鉴权之外增加/统一 **Host 只允许 loopback** 的检查；若请求带 `Origin`，仅允许与当前 Studio/本机同源，不返回通配 CORS。CLI、stdio MCP bridge 不带 Origin，正常通过；浏览器的跨站请求失败。不得在日志/错误中回显 token。
- 运行时 token 文件只在 0600 的 runtime 目录；token 轮换、一次 Studio token、启动/退出删除规则沿用 v1。访问本机接口的客户端须绕过系统 HTTP 代理（`NO_PROXY` 文档/探测）；`doctor` 将错误代理导致的本地健康检查失败与 daemon 故障分开报。
- **打开浏览器**：Linux 默认 `xdg-open <entry-url>`；找不到/启动失败时保留并明确打印入口 URL，不阻塞 Studio。只做 argv 传递，绝不经 shell 拼接 URL。`--no-open` 和 SSH/无 `DISPLAY` 时只打印地址。`$BROWSER` 不是隐式命令执行入口；若以后支持，作为显式配置、按 argv 解析。

### 19.4 KEK、vault 与 Linux 用户身份

- **默认方案：Secret Service**（D-Bus `org.freedesktop.secrets`，可由 GNOME Keyring / KWallet 等实现）。随机 32B KEK 作为一个受用户登录会话保护的 secret item 保存/读取；属性至少标识产品、用途（vault KEK）、版本和用户范围；不得把 KEK 放进 bundle、`boundary.db`、审计、证据包或日志。
- **无静默降级**：Secret Service 不可用、被锁定、拒绝访问、条目损坏/类型不符时，vault/2FA 相关操作返回明确错误（如 `BM_KEK_UNAVAILABLE`、`BM_KEK_LOCKED`、`BM_KEK_CORRUPT`，最终错误码由 W12 定稿）；其他不依赖 KEK 的功能可继续。`bm doctor` 要区分可用/锁定/无 session bus/无 provider，不能把“跳过”算成 pass。
- **显式降级**：仅当用户明确选择 `file-degraded`（建议环境变量 `BM_KEK_BACKEND=file-degraded`，名字 W12 冻结）时允许 `kek.key` 明文 0600 文件；它不绑定 OS 用户、复制数据目录即可解密，`osBound=false`。UI、`doctor`、审计/证据声明必须显著标注；禁止默认回退、禁止仅因 keyring 暂时锁定就自动切换到文件。该选择进入 v2 已知洞。
- Windows 的 DPAPI 默认/格式/错误处理保持 v1；测试用 `createMemoryKekProvider`，Linux CI 不调用 DPAPI。Linux 的真正 Secret Service 集成用临时/合成测试 key 验证；伪造 provider 只用于测试/开发，不通过生产开关暴露。
- Linux 上 vault 的 `ownerUserSid` 语义目前是 `username@hostname`，主机名变化会导致 AAD 失配；W12 将其固定为稳定的本机用户身份（如 `uid` + `/etc/machine-id` 或其稳定派生值，缺失时用持久化安装 ID），不得用会变化的主机名/显示名。Windows v1 的 AAD/数据保持兼容；早先非正式 Linux 数据不承诺自动迁移。
- vault 注入、临时租约、一次性使用、输出脱敏、2FA 不因平台变化；Linux 上要实跑 `secret add/use/read` 与 MCP。`secret.read` 返回明文且不能被宿主脱敏时（如 Codex），默认不启用该能力（§18.3），只保留注入式使用。

### 19.5 守卫路径

- POSIX 规则路径不再默认小写、不再把 `\` 当分隔符：反斜杠是合法文件名字符；按 `/` 分段，折叠 `.`/`..` 但不得越过根；相对路径必须由显式 `cwd` 解析。Windows 规则仍保留盘符、UNC、大小写不敏感、8.3 短名语义；两个平台的规则解析器不得静默互认路径格式，导入时应报“平台不匹配”的明确校验错误，不做自动路径改写。
- 解析存在路径时用 `realpath` 展开 symlink（含链、目录链接、悬空路径的最近存在祖先）；路径判定看规范化的真实路径。注意：路径规范化后到工具实际打开之间存在 TOCTOU，bind mount/overlay/hard link 等别名不能还原成同一“源路径”；这是软约束边界，进入新已知洞，不宣称 inode 级同一性。
- 最长前缀仍按路径段边界匹配；Linux 大小写敏感测试要覆盖“仅大小写不同的两个目录”。`ExecAllowlist` 的 shell/运行时名单补齐 POSIX 常见入口（至少 `bash`、`dash`、`sh`、`zsh`、`pwsh`、`python3`、`node` 等；最终表 W13 冻结），登记即 `isShell` 并进证据 `execAllowlist`。
- 规则/编译结果仍用 `pathParts` 存分段；新 POSIX 规则不能依赖 Windows 的 case-fold。现有 DSH 适配器的 `canonicalizeGuardPath` 调用要用平台 provider 的默认，不把 Windows 默认值带进 Linux。

### 19.6 软件禁用：`/proc`、清单与终止

- **进程采样**（`linux-proc`）：读取 `/proc/<pid>/stat` 用“最后一个 `)`”定位 comm，正确解析含空格/括号的进程名；取 `state`、`ppid`、`starttime`（字段 22）与 boot 时间/`boot_id` 构造身份；`starttime + pid + boot` 作为 PID 复用防线。`createTime` 是展示值，不出于毫秒舍入丢弃身份。可读 `/proc/<pid>/exe` 时取真实 exe（`(deleted)` 需标明），不可读则记录权限错误并把 exe 视作未知，不伪造路径。轮询默认 2s，1000 进程/单次采样目标沿用 <80ms（在选定 Linux 基线上实测并记录）；`hidepid`、容器 proc 子集、权限不足要出现在 `sampler` 状态/`doctor`，不能当成“没有新进程”。
- **清单**：解析 XDG application 目录（至少 `/usr/share/applications`、`/usr/local/share/applications`、`$XDG_DATA_HOME/applications`；Flatpak/Snap 导出目录按选定发行版决定）中的 `.desktop`：仅 `Type=Application`、正确 section、`Name`/`Name[locale]`、`Exec` 去场码并解析 argv（不执行）、`TryExec`、`NoDisplay` 语义；去重并保留来源。支持 **包管理器来源**：Debian/Ubuntu 用只读 `dpkg-query`，RPM 系用只读 `rpm` 查询；每条记录 `source` 与 `sources[].ok/count/error`，不支持的来源标 `unsupported`，不伪报成功 0 条。包名/维护者/版本是元数据，**不是代码签名**。
- **匹配能力**：Linux 上 `exe`/`name`/`hash` 可用（hash 仅在需要时按路径算 SHA-256）；`signer` 无 Authenticode 等价物，明确标为不提供（UI 禁止选择或标“此平台不可用”），不把 Maintainer/包名当签名者。`rt-hash-only-repackage` 仍成立。
- **终止**：仅针对已确认归属的进程。先记录身份（pid + starttime + boot_id）再查同一批样本的后代链；优先向经核验的进程树/后代发送 `SIGTERM`，等待可配置短宽限（默认建议 500ms，W13 定稿），仍存活且身份未变再 `SIGKILL`，随后按身份复核。不要对整进程组/会话盲杀；PID 已复用或已退出分别记录为“无需终止/已被替换”，不能误杀新进程。权限不足（EPERM）、D-state 不可杀、仍存活必须记 `killFailed` 与高危审计，不谎报成功。
- 归因规则沿用 v1：有注册的 AI 进程祖先，或处于 AI 活动会话窗口；默认 `humanLaunch=block` 才拦人类。Linux 存在 daemonize/reparent 后父链丢失、人类恰在 AI 会话窗口内启动等归因局限，须在用户说明和新已知洞中写清；不要宣称“绝不会误杀”。验收只使用无害测试进程，不杀系统/用户正在用的程序。

### 19.7 网络、浏览器与脱敏扫描

- URL 规范化、黑白名单、支付/外发检测、`net.request`/`net.navigate` 规则是纯逻辑，重点是 Linux 实跑参数通道（DSH `web_fetch`/浏览器工具按可用版本）与 CDP 实连。`bm net cdp connect` 仍只连显式配置的 loopback CDP 端点；在 Linux 上用实际 Chromium/Chrome 验证，未提供 CDP 时显示降级而非假装开启。浏览器可执行路径不写死 `/usr/bin/google-chrome`；未来若加自动发现，按显式配置、`PATH` 候选取第一个并报实际路径，不能 shell 拼接。
- 扫描器使用本地 `git` 子进程（`shell:false`），不联网；Linux 上验证 `git rev-list/cat-file` 历史用例、CRLF/LF、路径大小写敏感与 glob 转义、白/名单未扫描清单、SARIF 的 `/` URI；保持默认不输出明文。10 万行扫描/内存/中断在 Linux 实测并记录，不直接套 Windows 时间。
- 平台无关规则仍可复用；若测试暴露 Windows 路径假设，由 W14 在 `packages/net/**`、`packages/scan/**` 内修正并补 Linux/Windows 两组用例。

### 19.8 安装、卸载、自启与 doctor

- **统一安装驱动**：保留 v1 Windows 命令可用，不删除 PowerShell/`.cmd` 路径；把平台分支收敛到 Node 实现（`scripts/install.mjs`/`uninstall.mjs`/`install-lib.mjs` 调用 `packages/platform`），Linux 只要求 Node/sh，不要求 PowerShell。新增薄的 `scripts/install.sh`、`uninstall.sh`、`start-bm.sh`（shebang + exec node；参数原样转发，必须能处理含空格路径）。`npm run dev`/`bm studio` 在 Linux 可直接运行；顶层 `start-bm.cmd` 仍仅 Windows。
- **自启驱动**：有可用 systemd user manager 时优先安装 `${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/boundary-manager-bmd.service`（`ExecStart=<绝对 node> <绝对 bmd 入口>`、`Environment=BM_DATA_DIR=...`、`UMask=0077`、`Restart=on-failure`；不写 root 单元），执行 `systemctl --user daemon-reload` 与 enable/start；没有 systemd 时才写 XDG autostart `${XDG_CONFIG_HOME:-~/.config}/autostart/boundary-manager-bmd.desktop`（只启动 bmd，不自动起 Studio），避免两套同时写导致双实例。`loginctl enable-linger` 需要额外权限/策略，默认不做，只在文档中说明“无人登录也要常驻”的可选步骤。无桌面/无 user bus 的服务器：明确说明需手动启动，不伪造自启。
- **所有权与幂等**：安装器只覆盖/删除自己带标记或与登记哈希一致的文件，遇到同名异主文件先报错；重复安装同一产物幂等，换版本先备份旧单元/配置，失败回滚。卸载执行 `systemctl --user disable --now`（若本安装使用）并只删除本安装拥有的 unit/autostart，随后 `daemon-reload`；保留数据目录与备份，显式清理需单独确认。不删除用户自定义的 unit、profile 或无关文件。
- **doctor**：在 Linux 检查平台/发行版/Node/pnpm、DSH 与所选适配器版本/能力、bmd 健康与 runtime 权限、配置/快照/审计链、KEK provider（Secret Service 可用/锁定/显式 file-degraded）、`/proc` 可读性、`systemd --user`/XDG、浏览器、扫描/git；`--json` 给机器读。Windows-only 检查在 Linux 是 `SKIP`（并说明原因），不能计作 `OK`；对所选支持目标必需但缺失的能力为 `FAIL` 并非零退出。
- **安全安装**：所有新写文件 0700/0600、无敏感值出现在 unit 的可见参数（token 不放 unit；只放 data dir 路径）。Shell/桌面文件用清晰的 argv 引号规则，不 eval 路径；不修改 `/etc`、不创建 root 服务、不调用 `sudo`。

---

## 20. Codex 适配设计（M11 / W15；DEC-P2-3 先 CLI；精确稳定版在 W15 起点钉住）

### 20.1 事实与不确定项

官方 Codex Hooks 参考（2026-12-16 检索）能确认：有同步 `PreToolUse`、`PermissionRequest`、`PostToolUse` 等事件；有用户/项目/插件/托管层；非托管 hook 要按当前定义哈希经 `/hooks` 审查后才运行；`PreToolUse` 可用 JSON deny 阻断；文档未把 `ask` 列为 `PreToolUse` 支持值；`PostToolUse` 不提供 WorkBuddy 式通用输出替换保证。官方资料还说明 allow 会让请求绕过宿主权限提示。Windows 上社区复现过 shell 包装使 exit code 2 变成 1 的问题。**这些都要用我们钉住的 Codex CLI 版本在隔离环境中复核**；本机版本探测失败，因此本计划不写死 Codex 版本。

### 20.2 集成方式

1. **探测**：W15 首先在隔离环境确定安装来源、`codex --version`、hooks 配置根/feature 开关、插件 manifest 可声明的 hooks/MCP 字段、`/hooks` 信任状态；检测只读、不触发登录/会话。若 CLI 版不支持 hooks，不能默默转成“仅 MCP”。
2. **bundle**（目标结构，字段/命令以 W15 的版本证据和契约冻结）：

   ```text
   boundary-manager-codex-<version>/
   ├─ .codex-plugin/plugin.json       # 插件元数据、hooks、MCP 声明（按目标版本 schema）
   ├─ hooks/hooks.json                # PreToolUse/PermissionRequest/PostToolUse/Stop/Interrupt 配置
   ├─ .mcp.json                       # boundary-manager stdio MCP（不含凭据）
   ├─ runtime/hook.cjs                # 只依赖 Node 的同步 hook 入口（由 kit 生成）
   ├─ runtime/mcp-bridge.cjs          # 复用/泛化的 stdio→bmd /mcp 桥
   ├─ policy.snapshot.json            # 本机设备密钥签名的快照
   ├─ docs/DETAIL.md                  # 支持/降级/如何禁用与卸载
   └─ MANIFEST.json                   # 每个文件 sha256、引擎/适配器版本
   ```

3. **PreToolUse 映射**：
   - `pass`：exit 0 且**不发 `permissionDecision: allow`**（避免绕过 Codex 原生审批）；不输出决策让宿主按原流程继续。
   - `deny`：exit 0、stdout JSON `hookSpecificOutput.permissionDecision = "deny"` + 可读 reason（含 ruleId），不走容易受 shell 包装影响的 exit 2；Windows 仍需真实回归。
   - `ask`：不输出官方文档未列支持的 `ask`。由 bmd 创建绑定 `session + tool + argsDigest + actionDigest` 的挑战；返回 deny/deferred + 明确“已挂起，请批准后重试”，Studio/TOTP 批准后对**同摘要**的下一次调用放行一次，参数变化拒。`PermissionRequest` 仅用于观察/适配宿主自己的审批提示；未验证前不得说原生“允许”等于 BM 2FA。
   - `interrupt`：默认降级为“阻断当前工具 + 高危告警”；不把 `Stop`/`Interrupt` 事件当取消正在运行工具的控制面。只有目标版本实测能停轮次才可提升 capability。
   - 未知工具：按 `unknown` + 策略默认（默认拒绝/审计按配置），不默认 `allow`。匹配器用真实工具名捕获，不靠猜。
4. **规范化**：实际捕获目标版本的 `Bash`/shell 工具的 `command`、`apply_patch` 变更、MCP 工具（`mcp__server__tool`）及本地 function tools 的 args；按 W13 的平台路径语义解析。`PreToolUse` 输入里常见的 workdir/cwd 可能与工具实际执行目录不一致（社区 issue），不得无证据地把所有相对路径都当 session cwd；对工作目录不确定的动作给 `inferred` 或安全侧结果，并在已知洞中写明。
5. **PostToolUse / 审计**：把工具结果摘要/失败事件送 bmd 审计；不能假定可改写模型将看到的完整结果。官方只给了 `additionalContext`/block 行为，Codex 的通用脱敏在 v0.3 不列为承诺。因此 Codex 上默认**禁用明文式 `bm.secret.read`**，保留 `secret.use` 注入；若某版本提供并实测成功，再经契约/AC 更新启用。
6. **MCP/vault**：`@boundary-manager` 的 stdio 桥从 0600 runtime 发现文件取端口/token，不写配置凭据，每请求重读以支持轮换；`bm.secret.use` 仍在 daemon 内解密并脱敏后执行，`bm.secret.list` 只回元数据。MCP 工具审批用 Codex 自身 `tools.<tool>.approval_mode` 配置，但不能代替 BM 2FA。
7. **安装与信任**：生成确定性 bundle；安装器只在隔离 `CODEX_HOME`/指定 profile 中新增/备份/回滚，优先通过 Codex 支持的插件/配置入口而非手改 live profile；若目标版本只支持插件市场安装，生成可导入的本地插件/市场并记录步骤。非托管 hook 的哈希变化会重新要求信任：安装成功但未 trust 时 `doctor` 为 FAIL/BLOCKED 并提示 `/hooks`，不得自动绕过（`--dangerously-bypass-hook-trust` 不在生产流程使用）。卸载要校验 hook 不再加载/配置已还原。
8. **Windows/Linux 差异**：hook 命令按平台配置（`commandWindows`/等价字段若存在则使用）、绝对 Node 路径与路径转义分开测试；Windows 优先 JSON deny 而非退出码 2；Linux 用默认 shell，command 中不出现未转义空格/引号。真实 E2E 用隔离 home/profile，不读用户 live 登录态。

### 20.3 明确不承诺（在目标版本实测推翻前）

- 不能停整轮；不能保证 PostToolUse 改写所有工具输出；不能提供官方文档未列支持的 PreToolUse 原生 `ask`；不能保证 hook helper 被宿主终止/超时后仍阻断（fail-open 风险）；不能把 `PermissionRequest`/宿主审批当 BM 2FA；不能覆盖所有工具/子代理/其他客户端；不能把 hook 层的阻断说成内核级沙箱。

---

## 21. WorkBuddy 适配设计（M12 / W16；DEC-P2-2 已冻结 surface 与版本策略）

### 21.1 两种形态分开处理

| | WorkBuddy Desktop | WorkBuddy Code CLI |
|---|---|---|
| 已查到的产品/版本 | 本机 Windows **5.8.3**；启动项/快捷方式目标 `F:\workbuddy\WorkBuddy.exe` | 本机未安装；官方安装文档是 npm 包 `@tencent-ai/codebuddy-code`，命令 `codebuddy`/`cbc`，可装于 Windows/Linux/macOS |
| 配置/插件根 | `%USERPROFILE%\.workbuddy`；`plugins/cache/**`、`installed_plugins.json`、`settings.json`；本轮 `settings.json` 顶层键无 `hooks`（插件可自带 hooks） | 官方文档 `~/.codebuddy`（可用 `CODEBUDDY_CONFIG_DIR` 覆盖）；插件 `codebuddy plugin install`；hooks 为 Beta（文档 v1.16.0+） |
| 已见 hook 证据 | 本机内置插件缓存的 `.codebuddy-plugin/plugin.json` → `hooks/hooks.json`；实际 `PreToolUse` command matcher（如 `Skill`、`A2A...`）及 SessionStart/UserPromptSubmit/SubagentStop | 官方 Hook/插件参考：PreToolUse 的 `allow/deny/ask`、`modifiedInput`、PostToolUse 的 `updatedToolOutput`、MCP、多事件；`plugin.json` 可含 `hooks`、`mcpServers` |
| 安装 | 第三方本地插件/开发者安装与信任没有已找到的官方 CLI 步骤；**待隔离验证**，不得把手工改 `installed_plugins.json` 当正式方案 | 文档有 CLI 插件安装/启用/卸载；仍需验证本地开发插件如何经受支持方式装入隔离 profile |
| Linux | **不纳入**：官方桌面端安装指南只列统信 UOS / 银河麒麟 V10，其他发行版 `.deb` 不等于受支持承诺 | 官方安装指南支持 Linux（x86_64 按 DEC-P2-1）；Windows Desktop 与 Code CLI 均分别验收；精确 CLI 版本在 W16 起点钉住 |

**`AdapterId='workbuddy'` 是适配器族 id，不等于单一宿主。** 每个产物/探测结果必须在 `surface` 中写清 `desktop` 或 `code-cli`（以及版本）；`PlatformInfo`/证据/能力报告不能把一个 surface 的结论复制给另一个。已冻结目标为：**Windows Desktop 5.8.3** + **Windows/Linux WorkBuddy Code CLI**；Linux 桌面端不纳入。

### 21.2 适配方案

- 复用 W15 的 `adapters/kit` 与共享 stdio MCP 桥；顺序固定为 W15→W16，不复制出第二套策略求值器。
- **规范化**：以目标版本捕获的真实工具名为准（WorkBuddy 文档常见 `Bash`、`Read`、`Write`、`Edit`、`WebFetch`、`WebSearch`、MCP `mcp__server__tool`；桌面内置 hook 也见 `Skill`、`A2A*` 等）。结构化路径 `exact`；shell 仅命令文本推断。未知工具 → `unknown` 策略，不默认放行。
- **PreToolUse**：`pass` 返回无决策/exit 0（官方文档说 `allow` 可绕过权限系统，不能为了“放行”替用户绕过原生审批）；`deny` 用结构化 JSON 阻断；策略 `ask` 在高风险/2FA 场景统一走后端挑战 + 同摘要一次性重试，原生 `ask` 仅作为宿主普通确认的可选能力，不冒充 TOTP。`modifiedInput` 本阶段不用于绕过已判定的动作（若用必须重新求值，W16 不做隐式改写）。
- **PostToolUse**：仅在所选 surface/版本实测 `updatedToolOutput` 生效时启用“读取/结果脱敏”类能力（写入前/后均可审计，脱敏替换模型可见内容；原工具副作用不可撤销）；若 5.8.3 桌面端不生效，则与 Codex 同样禁用明文 `secret.read`、只保留 `vault.use` 注入。不能只凭文档把桌面端标为可用。
- **interrupt**：不把 `continue:false`/Stop 当已证实的整轮取消；先按“拒绝当前工具 + 高危告警”实现。`ask` 的结果/超时和 hook 执行失败后的宿主行为（很可能 fail-open）逐版本实测，写 capability/gap。
- **MCP/vault**：按 surface 的插件 MCP 位置（`mcp.json`/`.mcp.json`/manifest 字段按目标版本文档）装 `boundary-manager` stdio 服务；只用 `${..._PLUGIN_ROOT}` 等宿主路径变量引用 bundle 内脚本，不把数据目录/密钥写进清单。stdio bridge 的 runtime 发现顺序与 Codex/DSH 共用（显式 `BM_DATA_DIR` > 平台默认 + runtime 目录），无 token 日志。
- **安装/信任**：
  - 优先用该 surface 的官方安装/卸载机制；正式安装前先输出可审阅计划（profile 根、文件、备份、会改的配置、回滚）。在隔离临时 home/profile 或一次性测试用户/VM 中验证实际加载；不写 live `%USERPROFILE%\.workbuddy` 或 `~/.codebuddy`。
  - WorkBuddy Code CLI：可评估受支持的本地插件/市场流程；不能用“直接拼 installed_plugins.json”当未文档化主路径。Desktop：W16 起点必须找到受支持的第三方插件安装/启用方式或官方开发插件入口；找不到就报告 blocked，并请用户明确是否接受“只支持 Code CLI / 手工安装说明 + 校验”的降级，不能声称已适配。
  - 桌面 Windows hook 按官方文档（WorkBuddy Code 同一 hook 体系）走 Git Bash；`doctor` 检查 Git Bash/Node/路径引号；hook 清单中的 `command` 要兼容含空格路径。Node 路径使用绝对路径与引号，不能依赖交互 shell PATH。
- **运维**：安装后验证“插件确实启用、hook 确实注册并收到一次测试事件”，而非只看文件；升级后版本/字段变化需重新探测，旧 capability 失效，需重新验收；插件加载的 `PolicySnapshot` 仍验签，设备密钥不经 bundle 传递（让本地 helper 从数据目录读取，或由用户批准的本机安装步骤提供路径；不可在产物中硬编码）。

### 21.3 待验证清单（W16 启动即做）

1. 用户选定的 surface/version 如何被隔离（独立 home/config 根或一次性 Windows 用户/VM），并重复安装/禁用/卸载；
2. Desktop 5.8.3 第三方插件是否可安装、hook 是否运行/能否被信任或审核、hook 失败/超时行为；CLI 的本地插件安装与钩子快照规则；
3. `PreToolUse` 的实际工具名、matcher、stdin JSON、`ask`/deny 输出对真实工具的影响，Windows Git Bash/Node 引号；
4. `PostToolUse.updatedToolOutput` 是否作用于模型可见输出与 MCP 结果（决定是否可启用 `secret.read`/输出脱敏）；
5. `interrupt`/Stop 是否真的停止当前轮（未证不宣称）；
6. MCP 插件服务加载、stdio bridge 请求到 bmd、工具命名与权限模式；
7. Linux 目标 surface/发行版的真实安装/启动/拦截证据与平台限制。

---

## 22. 二阶段威胁模型增量、已知洞与证据格式

### 22.1 新增/重新评估的信任边界

| 边界/对手 | 新增风险 | 本期处理/残余 |
|---|---|---|
| 同机其他本地用户 | 共享数据根、runtime token、证据/备份可被读或被替换 | XDG 目录 0700、文件 0600、归属/模式校验、拒绝敏感路径 symlink；Windows 仍由用户 ACL 管理 |
| 同用户的 AI（仍为主要对手） | 可读 0600 文件、调用 Secret Service/D-Bus、读进程内存、改 hook 配置、杀 hook 子进程；Linux 并没有比 DPAPI 更强的“同用户隔离” | **不承诺同用户不可读/不可改**。0600 只防其他用户与误操作；强隔离仍是软约束+人工批准+留证。Secret Service 只把 KEK 从明文落盘提升为用户会话凭据，不等于对同用户 AI 保密 |
| 恶意本地网页/扩展 | 浏览器页面向 loopback 发跨站写请求、DNS rebinding 伪装 Host、读 Studio/daemon | 只监听 127.0.0.1；bmd/Studio 校验 Host；Studio 写请求强制同源 Origin；bmd 带 Origin 也校验；不开放 CORS；随机端口/一次性 token/0600 文件。浏览器扩展/恶意本地程序仍属同用户边界 |
| 被替换/被摘除的 hook 配置 | Codex 未信任或 hash 变更的 hook 被跳过；用户/AI 改配置让 hook 失效；WorkBuddy 版本升级改 hook schema | adapter 探测 + `doctor` 的 hook 信任/加载检查；证据披露“未验证/降级”；不把安装文件存在当拦截生效。不宣称能抵抗同用户篡改 |
| 外部 hook 进程生命周期 | 宿主超时/杀死/启动失败/输出非法后可能继续执行工具（fail-open），与 DSH 进程内插件的失败语义可能不同 | helper 捕获自身异常并输出安全侧 deny；设计尽量短路径/超时；仍把不可控的宿主 fail-open 列为 `adapter-hook-fail-open`，降低 capability；不作 fail-closed 承诺 |
| Linux 非集成测试环境 | `/proc` 隐藏/权限不足、无 systemd user bus、无解锁 keyring、无桌面 | 可观测地报告 `FAIL/WARN/SKIP`/`unsupported`；默认不做不安全回退；支持目标必需项缺失即非零；选区明确 |
| 宿主/版本升级 | 工具名、hook 字段、审批语义、安装路径变化；按旧版本写的策略静默失配 | 版本钉住、每次升级重跑 capability probe 与真实隔离测试；`engines`/adapter contract 不匹配拒绝安装；未知能力不默认支持 |

### 22.2 已知洞清单（v1 九项保留；以下为 P2 候选新增，最终由 W17 冻结入 v2）

| 新 id（候选） | 标题 | 缓解/实际覆盖 | 残余风险 |
|---|---|---|---|
| `linux-kek-session-bound` | Secret Service 只保护到已解锁用户会话，同用户进程可能可调用；无登录会话不可用 | 默认要求可用 keyring；不可用/锁定时 vault 不可用，不回退明文；错误与 doctor 可诊断 | 中（同用户边界与 v1 一致；无桌面/无 keyring 时 vault 不可用） |
| `linux-kek-explicit-file-fallback` | 显式 `file-degraded` 用 0600 明文 KEK，不绑定 OS 用户 | 仅显式选择；UI/doctor/证据显著标注；不静默启用 | 高（有意降级；复制数据目录可解密） |
| `linux-proc-visibility` | `hidepid`/权限/命名空间/容器 proc 下进程不可见或不完整 | 采样失败/缺失记录到状态与 doctor；只把可见进程纳入判断；不把不可见当无事件 | 中（可漏检后台进程；不能绕过权限读取） |
| `linux-process-termination-limits` | daemonize/reparent、PID 复用、D-state、权限不足、宽限期竞态 | boot+starttime 身份、核验后代、TERM→KILL、终止失败如实 `killFailed`；轮询 2s。仅杀有证据归属的新进程 | 中高（归因/终止窗口内仍可能漏/失败；默认人类放行，但不保证绝不误杀） |
| `linux-path-alias-and-race` | bind mount、overlay、hard link 等别名与 realpath 后的 TOCTOU | realpath/最长前缀/拒绝含混路径；仍为路径级软约束；测试 symlink/`..`/悬空 | 中高（同 v1 的软约束边界；不承诺 inode 级一致） |
| `linux-app-signer-unavailable` | Linux 无 Authenticode 等价 signer；包维护者/desktop 元数据不是签名 | 只支持 exe/name/hash；signer 明确不可用；hash 需按需计算 | 中（hash-only 重打包仍漏，`rt-hash-only-repackage` 同类边界） |
| `adapter-hook-fail-open` | 外部 hook 被宿主跳过/超时/崩溃/未信任后工具可能继续执行 | helper 自身异常走 deny；`doctor` 探测信任/加载；证据声明；不能强制宿主对被杀 helper 的处置 | 中高（Codex/WorkBuddy 须按版本实测；不承诺 fail-closed） |
| `adapter-hook-coverage` | hook 只覆盖宿主提供的被钩工具/路径；子代理、未钩工具、其他客户端、后台副作用与 shell 真实语义不在内 | 版本化工具名探测；未知工具走策略默认；bmd 仍做后台采样/审计；UI 显示覆盖范围 | 高（与 v1 的 shell/第三方 CLI 已知洞同量级，不能宣称全量拦截） |
| `codex-hook-response-limits` | Codex 官方文档未列 PreToolUse `ask` 支持，不能保证整轮中断或通用输出改写；workdir/cwd 有已知歧义 | 采用挂起挑战+重试、deny 当前工具+告警；禁用明文读取；对 cwd 不确定动作取安全侧；不宣称有这些能力 | 中（具体以钉住版本实测；若上游补齐只能按新证据升级） |
| `workbuddy-hook-response-limits` | WorkBuddy 钩子/桌面 5.8.3 的 Beta 行为、surface 差异与安装方式未定；输出改写/中断只按逐版本证据 | 两个 surface 分开探测；按实测 capability 启用/禁用；默认不把原生 ask 当 BM 2FA、不承诺整轮中断 | 中高（M12 先做隔离验证；不可证实的 surface 不进支持承诺） |

> 以上新 id 是新契约的一部分，**不是已写进当前 `KNOWN_GAPS`**。W17 会在 `EvidenceDeclaration.formatVersion:2` 的验证分支冻结最终 id 与 mitigation 文本；不得修改现有 v1 的 `KNOWN_GAPS` 9 项或将新 id 列为 v1 的必需项。v1 已收口的 9 项（含 `rt-*`）对所有新适配器仍适用时继续披露（保守起见 v2 也包含这 9 项）。

### 22.3 证据包 v2（并行格式，保留 v1）

- `EvidenceDeclaration` 在 W10 类型层变为按 `formatVersion` 区分的联合：`1` 保持现有字段/9 项/生成逻辑；`2` 增加 `host: {platform:'win32'|'linux', distro?, release?, arch}`、`adapter: {id, surface, productVersion, contractVersion}`、`capabilities`（各能力等级/降级摘要）、`kek: {provider, osBound}`、`hookTrust`（如有）与 v2 knownGaps 完整集合。文件集/清单/manifest/SIGNATURE/哈希链算法尽量不变，避免无谓的格式分叉；若需改 manifest 字段同样走 v2 并做 golden 测试。
- 导出口默认：**Windows + DSH v1 继续产出格式 1**（保证旧工具/旧证据链路径）；Linux、Codex、WorkBuddy 产出格式 2。W17 决定是否给 v1 路径提供显式 `--evidence-format 2` 的 opt-in，但不能默认改变 v1。
- 验证器：读 `formatVersion:1` 时执行与现行 F-13 完全相同的规则（v1 9 项；6 项的历史包仍失败，不改变语义）；读 `2` 时执行 v2 规则（host/adapter/capability 必填、v2 gaps、summary 披露）。v1 与 v2 均可离线 verify、都可与 `--trusted-key` 使用；旧 v1 verifier 不承诺读 v2，文档必须注明“审核 v2 包用新版 verifier”。
- `declaration.json` 与 `summary.md` 要显式写出 **能力等级而非营销词**：例如 Codex 的 `turn.interrupt=none/degraded`、`hook.failClosed=none`；WorkBuddy Desktop 尚未验证时不生成“完整支持”声明；`secret.read` 被禁用的供应商/能力要在 summary 明示。证据包仍需通过“不含真实密钥明文”的扫描与无网络 verify。
- 兼容验证材料：保留 tag `m7`/当前 F-13 的 v1 golden 包 fixture（脱敏、不含真实密钥）；W17 在 `tests/compat/**` 以新 verifier 验过，并确认 `git diff` 不改写 9 项旧 id 的顺序/文本/语义。历史 6 项包按现存说明继续拒绝，不偷偷放宽。

---

## 23. 二阶段验收标准（AC-P2）

> 所有 AC 初始状态都是 `⬜ 未验证`（`docs/PROGRESS.md` 二阶段台账）；只有出现可复现测试/命令/日志摘要才可标 ✅。`T/T?` 的功能如果没有证据，最多写“目标”，不能写入验收结论。所有新自动化测试默认使用临时数据目录/隔离 profile，不放真实凭据。

### 23.1 契约与兼容（W10 / M8）

- **AC-P2-C-1（AdapterId 扩展）**：`workbuddy` 可用于 ID/配置类型，`dsh`/`codex`/`claude-code` 三个旧成员保留；所有穷尽映射/校验测试通过；`claude-code` 仍不可被选择为已支持目标；旧 v1 配置/数据/证据 fixture 不因类型扩展失效。
- **AC-P2-C-2（能力报告）**：每个适配器返回带 host/surface/version/level/evidence 的能力报告；未探测能力为 `unknown`，缺失/不支持不会被序列化成 `enforce`；生成的产物/UI 依据报告禁用不能做的能力。
- **AC-P2-C-3（SPI v2）**：additive `AdapterV2` 的契约测试覆盖探测只读、规范化、确定生成、可审阅安装计划、验证/卸载；v1 `Adapter` 导出和 DSH 既有测试/产物格式不破坏。
- **AC-P2-C-4（provider 边界）**：平台服务 fake provider 通过注入测试；`policy` 仍不依赖 fs/network/daemon；功能包不新增对 `/proc`/`HOME`/system 命令的绕过式硬编码（静态依赖检查 + 单测）。
- **AC-P2-C-5（版本策略）**：契约变更请求 C-P2-01…07 的版本/兼容结论落入代码/文档并有测试；若 W10 发现必须改既有协议语义，先有 ADR、版本号提升与迁移步骤，不得静默改 v1。

### 23.2 Linux 运行时、安装与自启（W11 / M9）

- **AC-P2-LX-1（Linux 原生运行）**：在用户选定的参考发行版上，干净工作树执行 `pnpm install --frozen-lockfile`、`npm run verify` 通过；`bm` CLI、`bmd`、`bm studio --no-open`、`npm run dev -- --no-open` 使用 Node 原生入口真实启动并完成认证访问，不要求 PowerShell/`.cmd`/Windows。记录发行版、Node/pnpm、端口与输出摘要。
- **AC-P2-LX-2（XDG 与权限）**：默认布局符合 §19.2；目录 0700、敏感文件 0600（含 runtime/token/DB WAL）；拒绝/纠正不安全目录模式与关键路径 symlink；`--data-dir` 隔离布局仍可用。用实际 `stat`/临时目录测试与安装后抽样核对，不仅在 mock 里断言。
- **AC-P2-LX-3（本地 HTTP 防护）**：bmd/Studio 仅绑定 127.0.0.1；未认证 `/api/*` 401，错误 Host 403，跨源/无 Origin 写请求 403，bmd 带非本机 Origin 被拒；不返回通配 CORS；一次性 Studio token→cookie 与 runtime token 文件权限符合要求。Windows 回归保持原行为。
- **AC-P2-LX-4（浏览器与 headless）**：Linux `npm run dev`/`bm studio` 可经 `xdg-open` 尝试打开入口；`xdg-open` 缺失/无 DISPLAY/启动失败时打印可用 URL 且服务不崩；`--no-open` 可用且不调用打开器；URL/路径含空格或 shell 元字符不产生命令注入。测试用假 opener 或真实 xdg-open，二者至少一个真实。
- **AC-P2-LX-5（安装/卸载/自启）**：Linux 上执行对应安装入口后，在可用 systemd user 会话创建/启用/启动用户 unit（无 systemd 时只有 XDG autostart），重启登录后 `bm doctor` 可见 bmd；重复安装幂等、失败回滚、卸载停用并移除仅自己创建的 unit/autostart、保留用户数据；不需要 root/sudo，不覆盖异主文件。包含路径含空格用例；至少一条真实 Linux 用户会话证据（CI 模拟只能作补充）。
- **AC-P2-LX-6（doctor 不误报）**：Linux `bm doctor --json` 给出平台/发行版/Node/pnpm/DSH/所选适配器/bmd/配置/审计链/KEK/`/proc`/systemd/browser/git/scan 的真实状态；Windows-only 项为 SKIP；所选支持目标必需项缺失为 FAIL 且非零退出；显式 file-degraded、锁定 keyring、无 user bus 均有明确区分。
- **AC-P2-LX-7（Windows+Linux CI）**：`.github/workflows/ci.yml` 在实际 Windows 与 Linux 两个 runner 上执行约定门禁并全绿；固定 Node 24/pnpm 10.34.10 版本，不用真实凭据，不访问 live profile；必需平台测试不会因 platform 条件被静默跳过（skip 数量/原因被记录）。CI 成功以实际 run 链接/结果为证。
- **AC-P2-LX-8（v1 回归）**：Windows 上 v1 的 527 tests/56 files 基线、格式检查、DSH 真实隔离 E2E、Windows DPAPI、Startup 自动启动/卸载不被新平台层破坏；如果有意修改测试，须证明覆盖没有减少并在台账说明。

### 23.3 Linux 凭据、路径、软件禁用与功能（W12–W14 / M10）

- **AC-P2-KEK-1（Secret Service 主路径）**：Linux 默认 provider 通过 Secret Service 创建/读取 32B KEK 并完成 vault 加解密往返；`kekProviderInfo` 显示 `osBound=true` 的 Linux provider；不存在明文 KEK 文件；用临时 D-Bus/合成 key 验证，不使用真实凭据/密钥。
- **AC-P2-KEK-2（fail-closed 与显式降级）**：会话无 keyring、条目锁定、拒绝访问时 vault/2FA 操作失败为明确可诊断错误且**不会自动创建/使用明文 KEK**；只有显式选择 file-degraded 才能落 0600 明文 KEK，并且 UI/doctor/证据标注 `osBound=false`/高风险。测试默认路径与显式 opt-in 两条分支。
- **AC-P2-KEK-3（Windows 与测试 provider）**：Windows DPAPI 既有真实往返/加密测试通过；Linux CI 不依赖 DPAPI，memory/fake provider 可注入；非 Windows 不再默认选 `file-degraded`。
- **AC-P2-KEK-4（Linux vault/2FA/MCP 真实链路）**：Linux 上用合成密码完成 `secret add → list（无明文）→ secret use 注入子进程（目标能拿到、输出脱敏、审计/证据无明文）→ secret read 需 2FA → 批准 → lease 一次成功/复用失败/摘要不匹配失败`；临时数据和日志中搜索不到测试明文。MCP 路径由 W12 对 Linux bmd 的 `/mcp` 直接调用（真实 HTTP/JSON-RPC）证明；经 DSH 或新适配器进真实宿主的 MCP E2E 在 M13 复验。
- **AC-P2-KEK-5（身份/迁移）**：Linux vault AAD 用户身份不依赖可变 hostname；持久化数据重开可解密、改 hostname 不导致 AAD 失配（通过实现/单测）；旧非正式 file-degraded 数据不会被静默切换，错误或显式迁移流程可审计。Windows 旧数据可解密。
- **AC-P2-FS-1（POSIX 路径语义）**：Linux 大小写敏感、反斜杠是文件名字符、`..`/`.`/双斜杠/尾斜杠/相对 base/悬空 symlink/真实 symlink/段边界前缀测试通过；Windows 盘符/UNC/8.3/大小写不敏感既有测试全绿；Linux 导入 Windows 路径给出明确校验错误而不是默默转换。
- **AC-P2-FS-2（执行登记）**：Linux 常见 shell/运行时入口被识别为 `isShell` 并需要二次确认；登记后证据 `execAllowlist`/summary 显式披露；无 Windows 专属后缀误判。实际权限/执行语义仍受已知洞限制。
- **AC-P2-PROC-1（/proc 采样）**：Linux sampler 从真实 `/proc` 采样成功（测试进程、名称含空格/括号、父子关系、权限不足项），使用 boot+starttime 识别 PID 复用；权限/hidepid 不完整时状态与 doctor 可见；1000 进程规模的采样时间在选定参考主机上记录并满足既定门槛（沿用单次 <80ms 目标，若环境不满足须如实 FAIL/调整前先走 ADR）。
- **AC-P2-PROC-2（终止与归因）**：用无害测试进程验证 TERM→宽限→KILL 后进程及其经验证后代消失、终止前身份复核、PID 被复用/已退出不误杀；模拟/实际权限失败产生 `killFailed=true` 与高危审计，不报成功；默认人类启动不杀且不告警（受 §22 归因局限约束）；后台新进程在 2s 轮询下 ≤3s 处理（真实边界用例或等价真实集成）。
- **AC-P2-APP-1（Linux 清单）**：真实 `/usr/share/applications` 与所选包管理器只读查询得到清单；`.desktop` 仅取应用、`Exec` 场码/引号解析正确、重复合并；`sources` 可见成功/失败/unsupported；不把不可用来源报 0 条；不执行被探测程序；`signer` 不可用且不会被当成已支持。fixture 覆盖无包管理器/本地化字段。
- **AC-P2-APP-2（Linux 软件禁用联调）**：F-10 语义保持（无配置默认 monitor=false）；Studio/daemon 同步后监控开启；后台命中→终止→中断/审计/事件含 pid/exe/父链/规则；失败状态真实；测试不把 user 正在使用的应用作为目标。
- **AC-P2-NET-1（Linux 网络/浏览器）**：URL 规范化/黑白名单/支付与出站检测的纯测在 Linux/Windows 均通过；在 Linux 上以真实 Chromium/Chrome 的 CDP（只连 loopback，合成无害页面）验证至少一个重定向/支付/外发场景，未启用 CDP 时状态明确“参数级+事后告警”。不依赖写死 Windows 浏览器路径。
- **AC-P2-SCAN-1（Linux 扫描）**：Linux 上对含历史秘密的临时 git 仓库生成 JSON/MD/SARIF，默认均无明文、历史命中 `historyOnly/inHead/commits` 正确、白名单未扫描清单、排除原因、`--fail-on L4` 退出码 2；大小写敏感路径与 CRLF/LF、SARIF `/` 路径不误判；不联网、无外部 LLM 默认。
- **AC-P2-SCAN-2（Linux 性能/中断）**：Linux 上 10 万行扫描 <60s、内存记录 <500MB、可中断（以实际输出/资源测量为证）；4MB 默认上限可调；结果只写实测值，不复制 Windows 的旧数字。

### 23.4 Codex（W15 / M11，默认顺序；版本钉住在卡内补充）

- **AC-P2-CDX-1（只读探测与版本）**：对钉住的 Codex CLI 版本，`detect/probe` 读出版本、安装/配置位置、hook feature 可用性与信任状态；不写 profile；无法确认时返回 `unknown/unsupported` 并给 `doctor` 可操作说明。fixture 覆盖未安装/未知版本/无 hooks。**本机 Codex 版本探测失败的状态不得被写成已验证版本。**
- **AC-P2-CDX-2（真实 PreToolUse 拦截）**：隔离 `CODEX_HOME`/临时 profile + 合成凭据或本地 mock provider 驱动真实 Codex，生成并启用的 bundle 在至少一个结构化文件工具、一个 shell 工具或 MCP 工具上命中规则时阻止实际执行并回传含 ruleId 的理由；bmd 审计出现对应 deny。禁止用真账号/真实 API key；无法无凭据驱动时此 AC 记未验证（不得以假宿主测试代替）。
- **AC-P2-CDX-3（不绕过宿主、Windows 路径）**：hook 对 BM `pass` 不输出 allow（隔离实测宿主原本会弹的审批/沙箱仍生效）；`deny` 用 JSON 输出，在 Windows 与 Linux 都确实阻止（不依赖 exit 2）；命令/Node/路径含空格引号正确；结果摘要记录工具名、标准输出/退出码、审计尾。
- **AC-P2-CDX-4（ask/2FA/lease）**：不发送官方文档未列支持的 `permissionDecision:"ask"`（目标版本若实测支持也须先更新契约/能力报告）；BM `ask` 创建待批准挑战并以 deny/deferred 提示；Studio/TOTP 批准后同 session+tool+args 摘要的重试成功一次，复用/改参数/过期为拒，未批准仍阻断。原 Codex 审批提示不被误当作 BM 2FA。
- **AC-P2-CDX-5（降级诚实）**：在钉住版本上验证整轮取消/通用输出改写是否可行；不可行时 capability 为降级/无、试图中断只阻止当前工具并留高危告警、`secret.read` 明文默认禁用、只保留 `secret.use` 注入及 `list` 元数据；产物 DETAIL、doctor、证据声明与 §18 一致，无夸大。
- **AC-P2-CDX-6（MCP/vault 可用）**：隔离 Codex 会话加载 `boundary-manager` MCP（stdio bridge），`bm.secret.list` 无值、`bm.secret.use` 成功注入且返回脱敏、审计/配置/bundle 无明文；MCP 工具调用可被 hook 规则命中；工具命名以实际捕获为准。
- **AC-P2-CDX-7（安装/信任/升级/卸载）**：在隔离配置根上生成确定性且无密钥的 bundle；安装计划可审阅、有备份/回滚、重复安装幂等、卸载后未启用/未加载；非托管 hook 未信任或 hash 变更时 doctor 报告并提示 `/hooks`，不自动绕过；不修改 live `%USERPROFILE%\.codex`。
- **AC-P2-CDX-8（能力/证据）**：capability report 与 v2 证据声明包含真实 Codex surface/version、`hook.failClosed=none`（如实测如此）、中断/输出脱敏降级；不足以支持的能力在 UI 生成处禁用且不可配置成“全防护”。

### 23.5 WorkBuddy（W16 / M12，DEC-P2-2：Windows Desktop 5.8.3 + Windows/Linux Code CLI）

- **AC-P2-WB-1（surface 探测）**：`workbuddy` 报告能区分 Desktop 与 Code CLI，记录版本/配置根/插件/钩子位置；桌面 5.8.3 与 CLI 的结论互不沿用；只读、不写 live 目录；未知/未安装返回明确 unknown。
- **AC-P2-WB-2（受支持安装/卸载）**：对每个声明支持的 surface，在隔离 profile/home（或一次性测试用户/VM）走该 surface 被认可的安装路径：生成确定性无密钥 bundle，可审阅计划、备份/回滚、幂等、启用后验证 hook 实际注册并收到至少一次事件、卸载后不再加载；不修改 live profile。Desktop 第三方插件若无受支持安装方式则记 blocked，不用未文档化的私有改写冒充完成。
- **AC-P2-WB-3（PreToolUse 阻断）**：在所选真实 surface 版本上，至少一个结构化工具与一个 shell/MCP 工具被规则命中时被拒绝并回传 ruleId；bmd 审计出现 decision；`pass` 无决策不输出 allow 绕过原生审批；Windows Git Bash/Node 路径/含空格路径实测（如选 Windows），Linux 默认 shell 实测（如选 Linux CLI）。
- **AC-P2-WB-4（审批/2FA 语义）**：高风险 BM `ask` 通过统一挑战+同摘要一次 lease 实现，原生 `ask` 只作普通确认可选项且不冒充 TOTP；批准→一次执行、复用/篡改拒绝、未批/过期阻断；宿主 ask 语法和真正行为以钉住版本为准。
- **AC-P2-WB-5（输出处理与 vault）**：只有实际版本验证 `PostToolUse.updatedToolOutput` 生效时才启用结果脱敏/明文读取；验证测试证明模型收到脱敏结果、原文件/副作用无回滚承诺被写明；未验证时默认只保留 `secret.use` 注入与 `list`，明文 `secret.read` 禁用。MCP 服务在所选 surface 加载并走到 bmd，bundle/配置无凭据。
- **AC-P2-WB-6（降级边界）**：在目标版本实测中断/hook 超时/错误/信任后的真实行为；无法停轮次就只阻断当前工具并告警，fail-open 写 capability/证据/UI；产物 DETAIL、doctor、§18 矩阵一致。
- **AC-P2-WB-7（已选 OS × surface）**：在 Ubuntu 24.04 或 Debian 13 x86_64 上对钉住的 WorkBuddy Code CLI 完成安装→E2E→卸载；在 Windows 上分别验收 Desktop 5.8.3 与钉住的 Code CLI。Linux Desktop 不验收/不宣称支持；CI 模拟不能代替真实宿主证据。
- **AC-P2-WB-8（能力/证据）**：capability report 和 v2 证据声明记录 surface、版本、hook 信任/加载、输出替换/ask/中断实测等级与全部新空洞；不把文档能力或内置插件行为外推到未测 surface。

### 23.6 二阶段交付、证据、红队与性能（W17 / M13）

- **AC-P2-EV-1（v1 不可破坏）**：用现行 F-13 的 v1 golden 包（带 9 项 knownGaps）在新版 verifier 下仍通过；缺失任一现有必需 gap、篡改事件/文件仍按现行错误码失败；`KNOWN_GAPS` 旧 9 项的 id/顺序/语义不变；Windows+DSH 导出仍走 v1 格式并可 `--trusted-key` 验证。
- **AC-P2-EV-2（v2 完整可验）**：Linux/Codex/WorkBuddy 导出 v2 包，逐文件 sha256、哈希链、签名、可信公钥、离线 verify 均通过；篡改/缺文件/多文件定位有效；包含 host/adapter/surface/能力/KEK/hook 信任与新 gap；摘要无明文与真实凭据；旧 v1 包在新版 verifier 下仍通过。
- **AC-P2-EV-3（降级披露）**：对 Codex 的不可中断/不可改写/禁用 `secret.read`、WorkBuddy 未验证项、Linux no-keyring/file-degraded、signer 不可用等构建代表性证据包，summary/declaration 必须显式披露且 verifier 检查必需项；不能出现“支持完整”的误导摘要。
- **AC-P2-MIG-1（v1 升级/回滚）**：Windows+DSH v1 配置无改动升级后仍可构建/加载/拦截/审批/导出；旧数据路径、DPAPI 加密数据、审计链、v1 9 项声明不变；任何新增表/字段为 additive 且有备份/回滚说明，不要求用户手动重写 v1 配置；回滚限制写明。配置文件跨 OS 不做自动路径转换并有错误提示。
- **AC-P2-MIG-2（基线回归）**：`git diff m7..`（或等价基线检查）确认 v1 的业务验收语义未被删改；所有 v1 测试（527 tests/56 files 基线）在 Windows 通过，新增测试不以删旧断言换绿；W9/M2.6 仍未开始，不被记为完成。
- **AC-P2-RT-1（二阶段红队）**：新增红队用例至少覆盖：Linux symlink/悬空/`..`/大小写/反斜杠/双斜杠、bind mount/hardlink（按已知洞记录）、PID 复用、/proc 权限/名称解析、无 keyring/显式 file-degraded、hook 未信任/被改/超时/崩溃、Codex Windows JSON-vs-exit2、WorkBuddy Git Bash 路径、PostToolUse 无脱敏时的 `secret.read` 禁用、MCP 不含明文/不泄 token。逐项标“拦住/仅审计/已知洞/未验证”，给出可复跑命令与证据。
- **AC-P2-PERF-1（性能复测）**：Windows+Linux 分别记录：1000 规则策略求值 p95（保持 <5ms 门槛）、DSH 端到端附加延迟（各 OS 复测，不自称继承 Windows 数字）、daemon 内存（Linux RSS/Windows 对应口径清楚）<150MB 与启动 <1.5s（按各平台正确计时）、10 万行扫描 Linux <60s、Codex/WorkBuddy 同步 hook 总 wall-time 与超时余量（包含 Node 冷启动，单独口径）。结果写进新性能表；新适配器不套用 <15ms 的 DSH 数字。
- **AC-P2-CI-1（交付门禁）**：最终必需门禁在 Windows 与 Linux 的双矩阵全绿；CI 不依赖真实凭据/私有宿主二进制；实际宿主验收用可选隔离作业/VM 并留版本与日志索引；产物在另一 OS 的离线 evidence verify 通过。没有未解决的高危缺陷/未披露失败。
- **AC-P2-DOC-1（文档收口）**：README、USER-GUIDE、TESTER-GUIDE、INSTALL、OFFLINE-REVIEW、REDTEAM、PERFORMANCE 按最终已验收矩阵更新（本规划轮不提前宣称），每项写明 OS/surface/版本、安装/卸载/回滚、降级/已知洞、确认后的发行版/版本与测试方法；M2.6/W9 仍标未开始。
- **AC-P2-DEL-1（出口）**：M8–M12 的全部必需 AC 有证据；`bm doctor` 在实际验收环境无未解释 FAIL；至少一条真实 Linux 安装→E2E→卸载/回滚与选定的 Codex/WorkBuddy surface 真实隔离 E2E；满足后才允许将二阶段标“已验收”并写总验收报告。W0 另出该总验收报告，本规划不代替它。

---

## 24. 二阶段里程碑（建议 M8–M13；依赖顺序）

> **当前状态：M8 已验收（2026-12-17，见 `PROGRESS.md`），M9–M13 仍 ⬜ 未开始。** 用户已确认全部推荐项（DEC-P2-1…6）：顺序为 Codex（M11）→ WorkBuddy（M12）；下一棒 W11/M9。任何里程碑未过出口，不进入下一阶段“已验收”阶段；可并行做只读 spike。

| 里程碑 | 工作流 | 依赖 | 交付/出口 | 不包含/门禁 |
|---|---|---|---|---|
| **M8 契约与平台抽象** | W10 | DEC-P2-1…6 已确认（§27.2）；v1 基线 | AdapterId/能力报告/SPI v2/platform provider/证据 v2 类型/VERSION 决策落地；契约测试；**AC-P2-C-1…5**；v1 527 baseline 不退化。**2026-12-17 已验收（commit `8048869`）** | 不实现 Linux 业务/适配器；契约先于 W11–W17 功能改动 |
| **M9 Linux 运行基座** | W11 | M8 | XDG/权限、bmd/Studio/CLI 本地启动、Host/Origin、浏览器打开、Linux 安装/卸载/systemd user/XDG 自启、doctor、双 OS CI 起步；**AC-P2-LX-1…8** | 不是“六功能均完成”；选定的发行版上跑真实 process/service |
| **M10 Linux 凭据与功能适配** | W12、W13、W14（可并行） | M8；W11 的路径/安装集成（联调用） | Secret Service KEK/fail-closed/file-degraded、guard POSIX/allowlist、`/proc`/清单/终止、net/CDP、scan 的 Linux 功能与测试；**AC-P2-KEK-1…5、FS-1…2、PROC-1…2、APP-1…2、NET-1、SCAN-1…2** | 不改 policy 纯函数；不将 Windows E2E 当 Linux；M10 通过后 Linux+DSH 仍需 M13 总出口才可对外称已交付 |
| **M11 Codex 适配** | W15（含 `adapters/kit`） | M10（完整功能依赖）、M8；DEC-P2-3/4/6 | kit + Codex CLI bundle/探测/安装验证/MCP/真实隔离 E2E/Win+Linux；**AC-P2-CDX-1…8** | 精确稳定版 W15 起点钉住；hook 语义不可用则明确降级/禁用；不修改 live profile；版本未证实不算完成 |
| **M12 WorkBuddy 适配** | W16 | M11 的 kit、M10；DEC-P2-2/4 | Windows Desktop 5.8.3 + Windows/Linux WorkBuddy Code CLI 的 bundle/受支持安装/信任/卸载、hook/MCP/输出/审批/隔离 E2E；**AC-P2-WB-1…8** | 精确 CLI 版本 W16 起点钉住；不用未文档化改法充数；Desktop 与 CLI 不共用未验证结论；受阻停在 blocked 并回报 |
| **M13 二阶段硬化与交付** | W17 | M8–M12 的必需证据 | 多目标 CLI/Studio 集成、证据 v2/兼容、迁移/回滚、安全红队、性能复测、双 OS CI、文档收口、总体验收；**AC-P2-EV-1…3、MIG-1…2、RT-1、PERF-1、CI-1、DOC-1、DEL-1** | W9/M2.6 仍可选未开始；macOS/Claude Code 不在出口；总报告由 W0 出，不由功能流自封 |

**顺序理由**：先固定类型/版本与配置语义，否则新适配器会把 DSH 专用形状复制一遍；Linux 先跑通路径/权限/启动/服务，才能让凭据、进程和适配器 E2E 有可信的宿主；两个外部适配器都依赖共享 kit 和已可用的 Linux/Windows 平台语义，故放在 Linux 功能之后；证据 v2、红队和性能必须在所有实现定稿后统一验收。M8 后 W11/W12/W13/W14 可在互不重叠目录并行；W15/W16 按已确认顺序串行，提前只读 spike 不写代码，共享 kit/安装集成文件不得同时写。

---

## 25. 二阶段测试策略与性能口径

- **分层**：纯函数/契约用 vitest+tsc 全平台跑；OS provider 用 fake + 真实临时目录/无害进程验证；宿主协议用带版本/来源的 golden fixture 与假 host；真实宿主隔离 E2E 用临时 home/profile 或一次性用户/VM + 本地 mock provider；红队/兼容测试见 §23.6。CI 不承载私有宿主二进制。
- **双 OS CI**：`windows-latest` + `ubuntu-24.04`，Node 24 / pnpm 10.34.10 锁定，跑 `pnpm install --frozen-lockfile` + `pnpm verify`；必需新增用例不得整组 skip。Linux smoke 覆盖 XDG/权限/`/proc`/无害终止/扫描/unit 渲染；真实 systemd/keyring 用带桌面会话的验收 VM 留证。Windows smoke 覆盖临时随机 KEK 的 DPAPI 往返、Startup 临时目录、v1 DSH 回归、8.3 路径；不碰真实 Startup/DPAPI 数据。可选真实宿主作业用 `BM_REAL_CODEX=1`/`BM_REAL_WORKBUDDY=1`，不默认、不注入真实凭据、不登录私有产品凑绿。
- **隔离/无真实凭据**：密码、token、TOTP seed、密钥、KEK 均即时生成的假值，只存在临时目录/内存；不复制真实凭据/live profile。Codex 用临时 `CODEX_HOME`（或等价），WorkBuddy 用 W16 验证的隔离 root/一次性用户或 VM；DPAPI 只在 Windows 用临时随机 KEK 往返，Linux 用 fake/临时 Secret Service。对 bundle/日志/证据/临时目录做金丝雀扫描，默认 0 命中。
- **性能口径**：策略纯求值 1000 规则/100 并发 p95 **<5ms**，Windows/Linux 分别记录；DSH hook 端到端附加延迟各 OS 复测，**不能把 v1 Windows 的 <15ms 预算宣布为 Linux/新宿主结果**。Linux daemon 用 RSS（注工具/时点）并仍以 <150MB、冷启动 <1.5s 为目标；Linux 扫描 10 万行 <60s、<500MB、可中断。
- **新适配器 hook**：Codex/WorkBuddy 每次同步 hook 会冷启动 Node helper，不套用 DSH 的 <15ms。W15/W16 记录中位/p95/p99（进程启动、验签、求值、JSON 输出/审计排队）、宿主超时余量、硬件/环境；门槛在首轮基准写入本文件且验收前冻结，不得事后挑数字；超时/错误必须可审计，不能有未记录的 fail-open，结果写 `docs/PERFORMANCE.md`。必要时另立优化项评估常驻 helper，但须保持同用户安全边界且不新增未鉴权端口。所有门槛以可复跑命令+原始读数为证，失败先报 FAIL。

---

## 26. 二阶段风险登记册（新增）

| # | 风险 | 影响 | 概率 | 缓解 |
|---|---|---|---|---|
| R12 | Linux 发行版/桌面/systemd/keyring 差异大，CI runner 与真实桌面不一致 | 高 | 高 | 用户选定 Tier；选真实发行版/会话做安装/E2E；CI 只作补充；`doctor` 环境探测与失败关闭；无 systemd/keyring 显式降级 |
| R13 | WorkBuddy Desktop 5.8.3 的第三方插件安装/信任/hook 行为未文档化；Code CLI Beta、版本待 W16 钉住 | 高 | 高 | 已按 DEC-P2-2 分 surface；W16 隔离验证，Desktop 安装入口不通就 blocked，不用私有改写；CLI 精确版本 W16 起点钉住并记录；不凭内置插件推断 |
| R14 | Codex hooks 变动、Windows shell exit code 2 问题、信任哈希跳过、cwd 歧义 | 高 | 中高 | 钉住版本/能力探测；JSON deny + pass 不发 allow；隔离真实 E2E；Windows 单独回归；`/hooks` 信任状态进 doctor/证据；未验证不宣称 |
| R15 | 契约升级破坏 v1/旧消费者/证据包 | 高 | 中 | W10 独立契约先行；additive 类型/接口；v1 golden fixture；新 verifier 双版本；不向 v1 knownGaps 追加 |
| R16 | 外部 hook 失败/超时被宿主放行，或冷启动开销过高 | 高 | 中高 | helper 自身异常 fail-closed 输出 deny；测量 p95/p99 与超时余量；能力等级/证据披露；不宣称宿主级 fail-closed；必要时优化/常驻 helper 但单独立项 |
| R17 | 范围蔓延（macOS、Claude Code、容器、团队同步、商业账号） | 高 | 中 | 本文明确不做；新增需求需用户新决策，不进 M8–M13 |
| R18 | Secret Service 不可用/锁定或同用户可调用被误解为强隔离 | 高 | 中 | fail-closed、显式 file-degraded 披露；文档反复说明同用户边界；doctor 状态细分；不默认明文回退 |
| R19 | 证据 v2 与 v1 双轨造成校验口径漂移或旧包失效 | 高 | 中 | 保留 9 项旧清单与 F-13 校验；v2 新分支；golden 包/跨版本测试；W17 才冻结新 gap id；总报告列清 |
| R20 | 仅靠 CI/假宿主就宣称真实宿主支持 | 高 | 中 | 每 surface 真实隔离 E2E 列入 AC；无法无凭据驱动则未验证；PERFORMANCE/TESTER 文档区分模拟与真实；W17 拒绝无证据的完成声明 |

---

## 27. 二阶段决策与版本记录

### 27.1 已冻结的架构决策

| ID | 已冻结决定 | 理由/影响 |
|---|---|---|
| D-8（P2） | 二阶段只做 Windows+Linux（x86_64）与 DSH+Codex CLI+WorkBuddy（Windows Desktop 5.8.3 / 跨平台 Code CLI）；macOS、Claude Code、容器/团队不做 | 延续 v1 边界、控制范围；Claude Code 仅保留不可选占位 |
| D-9（P2） | 平台差异收敛到 `packages/platform` provider；策略纯函数不变；Codex/WorkBuddy 共用 `packages/adapters/kit`；不重写已验收 DSH 运行时 | 防止复制 Windows 假设；保证 v1 不被大改 |
| D-10（P2） | Linux KEK 用 Secret Service，不可用默认 fail-closed；`file-degraded` 仅显式 opt-in 且进声明 | 符合 D-4 精神；避免静默把主密钥明文落盘 |
| D-11（P2） | Linux 自启：systemd `--user` 优先，XDG autostart 兜底；无系统级/ root 服务；可选 linger 仅文档说明 | 每用户权限、最小惊讶；不需要 sudo；适用于桌面会话 |
| D-12（P2） | 证据格式 `formatVersion:2` 并行；v1 9 项及 v1 verifier 语义冻结，W17 新 verifier 同时支持 v1/v2；不向旧包回填新洞 | 修复 F-13 的兼容教训；不同能力集不能共用一套必填空洞 |
| D-13（P2） | capability 是被测版本/surface 的等级+证据，不是布尔功能表；未知不自动变成支持 | 避免只凭 MCP/文档宣称具备拦截/审批能力 |
| D-14（P2） | 外部宿主 hook：`pass` 不发 allow（不绕过原生审批），deny 用 JSON；不输出不支持的 ask/字段；无法停轮次/改输出就降级并披露 | 保留宿主保护，避免把 hook 的有限语义包装成全防护 |
| D-15（P2） | WorkBuddy Desktop 与 WorkBuddy Code CLI 是两个 surface，同一 `AdapterId` 下分别探测、分别验收；不互相推断能力 | 5.8.3 与官方 CLI 的根目录/安装/架构证据不同 |
| D-16（P2） | 测试不依赖真实凭据；真实宿主 E2E 只在隔离临时 home/profile/一次性用户/VM 中跑；CI 不因无私有宿主而假绿 | 保护用户 live profile/账号；诚实标注未验证 |

### 27.2 用户已确认的范围/产品决策（原 `OPEN-P2-1…6` → `DEC-P2-1…6`）

> 用户于 **2026-12-16** 明确回复“全部接收推荐项”。以下从“待确认”改为“已确认实施约束”，W10 可直接据此冻结契约；不需要再向用户确认同一问题。

| ID | 已确认决定 |
|---|---|
| DEC-P2-1（Linux 基线） | Tier 1 = **Ubuntu 24.04 LTS x86_64 + Debian 13 x86_64**，systemd 桌面会话，GNOME/KDE 之一可解锁 Secret Service；首轮只承诺 x86_64，ARM64 后续；CI 的 `ubuntu-24.04` 只是构建环境。统信 UOS / 银河麒麟**不纳入**本轮范围。 |
| DEC-P2-2（WorkBuddy） | **Windows Desktop 5.8.3**（Windows only）+ **WorkBuddy Code CLI**（Windows + Linux x86_64），两 surface 分开验收；Desktop Linux 不纳入。接受 Code CLI 的 Beta hook 限制但必须显式降级；精确 CLI 版本在 W16 起点钉住并记录，不跨未测版本宣称。 |
| DEC-P2-3（Codex 与优先级） | 本阶段只做 **Codex CLI**（Windows + Linux），Desktop/IDE 后续；精确稳定版在 W15 起点钉住并记录。执行顺序 **W15/M11 Codex → W16/M12 WorkBuddy**；W15 拥有共享 `adapters/kit`。 |
| DEC-P2-4（接受的降级） | 接受 §18 并强制在 UI/doctor/证据披露：(a) Codex/WorkBuddy 无法停整轮时只阻断当前工具+高危告警；(b) Codex 默认禁用明文 `secret.read`，只留注入；(c) 外部 hook 失败/超时/未信任可能 fail-open，不承诺 fail-closed；(d) Linux 无 signer，只用 exe/name/hash；(e) 无解锁 Secret Service 时 vault 不可用，`file-degraded` 仅显式 opt-in；(f) WorkBuddy Desktop 不在 Linux 上支持。 |
| DEC-P2-5（隔离环境） | 允许使用一次性 Windows/Linux 测试用户或 VM 做真实宿主/自启验收；**不触碰 live profile、不用真实凭据**，宿主用本地 mock provider/合成凭据。实际环境由 W15/W16 起点确认；若无法提供，受影响 AC 保持未验证并阻止对外宣称，不自动豁免。 |
| DEC-P2-6（版本策略） | 钉住经实测的版本集合，升级须重跑 capability/E2E，不承诺宽泛 semver；v0.3.0 为范围冻结点，后续扩版本走新 DEC。Windows+DSH 保持 0.3.0-rc.1，WorkBuddy Desktop 保持 5.8.3；Codex CLI / WorkBuddy Code CLI 的精确版本分别在 W15/W16 起点钉住并写入报告。 |

### 27.3 实施前仍需记录的版本（不是待确认决策）

- **W15 起点**：选一个可安装、可隔离测试的 Codex CLI 稳定版，写入 W15 验收报告与 capability fixture；本机二进制版本探测失败不作为版本依据。
- **W16 起点**：选一个可安装、可隔离测试的 WorkBuddy Code CLI 版本，写入 W16 验收报告；不得只看官方最新文档就当成已验证版本。
- 任一钉住的版本升级/更换：必须重新跑 capability probe、隔离真实 E2E 与证据声明；版本之外的能力不能自动继承。

---

## 28. 迁移与兼容约束（v1 不可破坏）

1. **Windows+DSH 是已验收基线**：路径 `%LOCALAPPDATA%\BoundaryManager`、DPAPI KEK、DSH 0.3.0-rc.1 bundle/DETAIL、`PROTOCOL_VERSION=1` 现有 API、审计库/哈希链、vault 密文/AAD、v1 配置（`version:1`）与旧命令行为保持不变。升级安装后 v1 配置无需重写；新平台 provider 必须对 Windows 走等价路径。
2. **不重写 v1 冻结层来“整理”**：`AdapterId` 仅扩展；旧导出/能力字段保留；DSH 生成器/plugin runtime 不为了复用 kit 全部迁移；新适配器通过 additive 契约。若某处必须改既有语义，W10 先出 ADR、版本号/迁移/回滚与测试；不能默默改。
3. **证据**：旧 v1 9 项包可被新 verifier 验证并保持同样失败规则；v1 导出默认不变；v2 仅用于新 OS/适配器（或显式 opt-in），不要求旧 verifier 读新包。新验证器不能缺省把新空洞加进 v1 必填清单。
4. **配置/数据升级**：新字段 additive、可缺省；新表/列先备份后迁移，读取旧记录默认值；数据目录在默认 Linux 是新布局，Windows 不变；旧 Linux pre-support 路径不视为已支持数据。Windows→Linux 不自动复制/重写路径规则；导入校验应给可操作错误。
5. **回滚**：功能会话必须记录安装备份/回滚；v2 新字段写入后旧二进制是否可读要明确，不能保证时写明“回滚需先恢复备份”。tag `m7` 和 v1 已验收代码保留不动；W9/M2.6 仍未开始且不属于二阶段完成条件；总验收报告仍待 W0 产出，本分册不替代。

---
