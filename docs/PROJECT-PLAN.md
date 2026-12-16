# Boundary Manager 项目计划书

> 版本 **v0.3（二阶段规划稿，待确认；v1 基线不变）** · 2026-12-16
> **v1 基线**仍是 v0.2（2026-12-14，M0–M7 已验收）。§1–§14 的 v1 设计及历史决策原样保留；本版只做三件事：校正 §9.4 使其与 `packages/evidence/src/declaration.ts` 的 9 项 `knownGaps` 一致、新增 §15–§28 的二阶段设计、把二阶段待确认问题显式列出。二阶段**尚未实现、尚未验收**；在 §27 的 `OPEN-P2-*` 获用户确认前，本稿不是冻结的实施基线。
> 范围（拟议）：在保留 Windows + DSH v1 的前提下，增加 Linux 原生运行、Codex 适配、WorkBuddy 适配。**不含 macOS**（后续另行确认）。
> 变更方式：任何架构级改动先在本文改，再开分支实现（见 §10.2）；二阶段的契约先行变更由 W10 单独完成并留痕。

---

## 0. 阅读约定

| 记号 | 含义 |
|---|---|
| `FEAT-x` | 功能模块编号，对应源代码目录与里程碑 |
| `AC-x-N` | 验收标准（Acceptance Criteria），可被自动化测试或固定手工脚本复现 |
| `D-n` | 架构决策（ADR），见 §4.3 与 §11 内的决策表 |
| `DEC-n` | 产品侧决策记录，见 §14.1 |
| `[待验证]` | 设计依赖的平台行为尚未在本机实测，实现阶段第一步必须验证 |
| p95 | 95 分位延迟 |

术语表见附录 B。

**v0.3 阅读导航**：v1 需求与已验收基线看 §1–§14；二阶段的调研事实看 §16（详细证据见 [`PHASE2-RESEARCH.md`](PHASE2-RESEARCH.md)），架构与契约变更看 §17，平台/适配器能力与降级矩阵看 §18，Linux/Codex/WorkBuddy 设计看 §19–§21，安全与证据看 §22，二阶段 AC 看 §23，里程碑看 §24，测试与性能看 §25，风险与待确认问题看 §26–§27，兼容迁移看 §28。记号 `AC-P2-*` 仅属二阶段，未取得证据前一律是目标，不是已完成声明。

---

## 1. 摘要

### 1.1 一句话

**Boundary Manager 是给「会用电脑的 AI」装的边界防火墙**：它不改变 AI 的能力，只规定 AI 能碰什么、碰的时候留下什么证据、越界时如何被拦住。

### 1.2 它解决的三类真实失效

1. **接触面失控** —— AI 在排查问题时顺手读了 `.env`、客户数据库导出、私钥、生产配置；或把整个项目（含敏感目录）塞进上下文。
2. **动作失控** —— AI 在浏览器里点了支付按钮、发布了版本、调了生产接口；或启动了一个已知有风险的软件。
3. **信息外泄** —— 密钥明文写在文件里、提交进 git 历史、出现在注释与测试夹具里，最后跟着 AI 的输出一起离开。

### 1.3 它不是什么（边界声明）

- **不是内核级 EDR**。它不承诺防住提权、内核驱动、改注册表的恶意程序；它防的是「AI 的误操作与提示注入导致的高风险动作」。
- **不是内容审查**。它管行为与数据流，不评判 AI 回答的对错。
- **不是零信任网关**。默认场景是单机、单用户、AI 与本人在同一台机器上。
- 明确不承诺项见 §9.4。

### 1.4 产品形态

```
安装一次 → 打开本地网页（Studio）→ 勾选功能与规则 → 选择 AI 工作站
        → 生成定制插件压缩包 → 安装到该工作站 → AI 开始受边界约束
```

与 Spring Initializr 同构：**选择 + 生成**，而不是**运行一个黑盒**。差异在于产物不是一次性脚手架，而是一个**会和本地守护进程持续通信的强制层**。

### 1.5 场景定位（v1 的验收口径）

v1 以「**AI 做交付测试时的合规留证**」为验收标准（DEC-5）：用户把项目交给 AI 跑交付测试，Boundary Manager 在过程中做边界判定并留下事后不可改动的证据；测试结束后导出「证据包」，交给审核者离线验证。

因此 v1 的默认取向是**审计完整优先于拦截强度**：

- 判定默认全记录（`auditAll=true`）：放行、拒绝、询问、人工批准都留痕；
- 高危动作必须留下「为什么拦」和「谁批准」；
- 产出物里必须有**可离线验证的证据包**（§6.7.1），而不是一份普通日志；
- 证据包自带「防护模式 + 已知空洞声明」，避免被当成绝对合规证明（§13 R9）。

---

## 2. 威胁模型

### 2.1 受保护资产

| 资产 | 举例 | 主要威胁 |
|---|---|---|
| 凭证 | `.env`、私钥、云 AK/SK、数据库口令 | 被读取、被写进日志/报告、被提交 |
| 客户数据 | 数据导出、测试样本、日志包 | 被上传、被塞进提示词 |
| 生产控制面 | 发布流水线、线上后台、支付后台 | 被误操作、被越权操作 |
| 本机完整性 | 已装软件、后台进程、浏览器会话 | 被启动、被挂起盗用 |
| 审计可信度 | 风险日志本身 | 被 AI 删除或篡改 |

### 2.2 对手模型

| 对手 | 能力 | 是否在防护范围 |
|---|---|---|
| AI 代理（正常） | 调工具、读写文件、跑命令、开网页 | ✅ 主要目标 |
| 被提示注入的 AI | 同上，但目标变为窃取/外发 | ✅ 主要目标 |
| AI 写的脚本 | 在 shell 里绕过工具层 | ⚠️ 部分（见 §9.4） |
| 人类误操作 | 点错、抄错 | ✅ 通过双认证拦截 |
| 本机恶意软件 / 提权进程 | 内核、驱动、其他用户 | ❌ 明确不防护 |

### 2.3 设计原则

- **P1 判定在本地、同步、无网络往返**：AI 每调一次工具都要过一次闸，闸门必须在毫秒级，且不依赖远端服务可用性。
- **P2 一份策略、两处执行**：插件端做同步判定（快），守护进程端做特权动作与审计（全）。两端共用同一个纯函数策略内核，杜绝规则漂移。
- **P3 明文不出守护进程**：AI 永远拿不到密钥明文；只能请求「用这个密钥执行一次动作」（注入式），或在双认证后拿到一次性租约（读取式）。
- **P4 失败时向安全侧倒**：守护进程不可达时的行为可配置，默认 `deny`（拒绝）而不是放行。
- **P5 一切判定留证**：每次判定产生一条可验证的审计事件，哈希链串接，AI 无法静默删除。
- **P6 只做能验证的事**：任何「已拦截」的说法必须有测试或日志证据；拦截不住的能力写进 §9.4，不假装有。
- **P7 默认最小惊讶**：默认配置下不阻断正常开发；规则命中必须给出可理解的拒绝理由，让 AI 能自我纠正而不是死循环。
- **P8 可移植的策略、可插拔的平台**：平台差异全部收敛在 Adapter SPI（§5.4），换工作站不改策略与数据模型。

---

## 3. 用户旅程与产物

### 3.1 启动与命令

| 命令 | 作用 |
|---|---|
| `bm setup` | 安装/升级本地守护进程、注册开机自启、生成主密钥（DPAPI 包裹） |
| `bm studio` | 启动本地网页 Studio（默认 `127.0.0.1` 随机端口，浏览器只接受带一次性 token 的入口） |
| `bm build --target dsh` | 按当前配置生成插件压缩包到 `dist/` |
| `bm scan <path>` | 脱敏扫描（可在 Studio 里同源调用） |
| `npm run dev` | 开发/测试单入口：检查环境 → 缺依赖就安装 → 缺产物就构建 → 用仓库内隔离数据目录拉起 `bmd` + Studio → 打开带一次性 token 的浏览器入口；Ctrl+C 回收子进程 |
| `start-bm.cmd` | Windows 双击壳：调用与 `npm run dev` 等价的流程（出错 `pause` 并给中文原因），支持 `--port` / `--data-dir` / `--config` / `--no-open` / `--rebuild` |

CLI 与 Studio 共用同一份配置与 API（守护进程 REST），不会出现「网页配的」和「命令行配的」两套真相。
开发启动默认使用仓库内隔离数据目录（`.local/dev-data`，不入库），不污染正式数据目录 `%LOCALAPPDATA%\BoundaryManager`。

### 3.2 Studio 页面结构

1. **环境检测**：OS、Node、已装 AI 工作站及版本（DSH 用 `dsh --version` + `Runtime.getVersion`）、守护进程状态。
2. **功能开关**：6 张卡片（守卫目录 / 网络与浏览器 / 软件禁用 / 加密库 / 双认证 / 脱敏扫描），显示依赖关系与风险提示。
3. **守卫目录**：树形容器（卷 → 目录 → 子目录），每个节点用 r/w/e 三个勾选框，等价 0–7 级；支持「继承父级」「规则例外」「按项目切换规则集」。目录树卡片提供路径输入框（类似文件资源管理器地址栏）：输入绝对路径可直接展开并选中该目录；非法/不存在/不可读路径给中文提示且不改配置。
4. **网络规则**：名单 CRUD、黑/白名单模式、支付与异常请求的敏感度滑杆。
5. **软件禁用**：从已装软件清单勾选，或按可执行文件名 / 签名者 / 哈希添加；支持「禁止后台挂起」单独开关。
6. **加密库**：条目增删改（表单里只显示名称与用途标签，值输入后不可再回显）；导入 `.env` 引导（解析 → 逐条确认 → 删除原文件建议）。
7. **双认证**：绑定 TOTP（二维码 + 恢复码）、设定触发动作清单、测试一次挑战。
8. **脱敏扫描**：选目录/仓库、规则包、等级阈值；运行进度；报告（默认隐藏命中值，只显示位置与类型）。
9. **平台与生成**：选 `dsh` / `codex`（预留）、产物选项（是否含离线策略快照、是否自动拉起守护进程、MCP 端口策略）→ 生成。
10. **产物页**：校验和、安装步骤、可复制的安装命令、回滚步骤。

### 3.3 生成产物（以 DSH 为例）

```
boundary-manager-dsh-0.1.0/
├─ bundle/
│  ├─ package.json          # name:@boundary-manager/shield-dsh, dsh.bundle.patch, engines.dsh
│  ├─ cordis.patch.yml      # insert: shield 行 + mcp-client 行（可选）
│  ├─ index.js              # apply(): 注册 guard / 钩子 / MCP 配置
│  ├─ policy.snapshot.json  # 签名的策略快照 + 版本号 + TTL
│  ├─ locale/{en,zh}.json   # meta.title / meta.description（Plugin Manager 展示）
│  ├─ icon.svg
│  └─ docs/DETAIL.md        # 详情页：能力、限制、如何停用
├─ install.ps1 / install.sh # 安装：装守护进程 → 装 bundle → 自检 → 打印下一步
├─ README.md                # 安装与排障
└─ MANIFEST.json            # 生成器版本、目标平台、engines、所有文件的 sha256
```

**关键约束**：产物内不写死机器相关路径（守护进程地址通过标准发现文件解析，§4.1），不包含任何密钥素材，产物本身可安全入库/分享。

---

## 4. 总体架构

### 4.1 组件与进程

```
┌────────────────────────── 本地机器 ──────────────────────────┐
│                                                              │
│  ┌──────────────┐   同源 REST/WS    ┌──────────────────────┐ │
│  │ bm-studio    │◄─────────────────►│  bmd（守护进程）      │ │
│  │ (Vite+React) │   127.0.0.1       │  策略引擎 / 审计链    │ │
│  └──────────────┘                   │  密钥库(KEK=DPAPI)   │ │
│                                     │  2FA 挑战 / 进程监控  │ │
│  ┌──────────────┐   MCP(stdio/HTTP)│  浏览器 CDP 监控     │ │
│  │ bm CLI       │◄─────────────────►│  扫描器 / 规则存储    │ │
│  └──────────────┘                   └───────┬──────────────┘ │
│                                             │ SQLite(审计+规则)│
│  ┌──────────────────────────────────────────┴──────────────┐│
│  │ AI 工作站（DSH / Codex / …）                              ││
│  │   └─ Shield 插件（生成产物）                              ││
│  │        ├─ tools/pre-execute → 同步判定（策略快照）        ││
│  │        ├─ 特权动作 → bmd（kill / vault / lease / scan）   ││
│  │        └─ 审计事件 → bmd（异步 spool，断线重试）           ││
│  └──────────────────────────────────────────────────────────┘│
└──────────────────────────────────────────────────────────────┘
```

**进程与端口**

| 进程 | 生命周期 | 监听 | 鉴权 |
|---|---|---|---|
| `bmd` | 常驻（开机自启） | `127.0.0.1:随机端口` | 启动时生成的 32B 令牌，写入发现文件；令牌每 24h 轮换 |
| `bm-studio` | 随 `bm studio` 启动，空闲 30 分钟退出 | `127.0.0.1:随机端口` | 一次性入口 token（同 DSH Web 的做法），换签名 cookie |
| Shield 插件 | 随 AI 工作站 | 无 | 从发现文件读令牌 |

**发现文件**：`%LOCALAPPDATA%\BoundaryManager\runtime.json`（macOS/Linux 对应标准目录），仅当前用户可读，字段：`pid / port / token / startedAt / protocolVersion`。

### 4.2 一次工具调用的判定流水线

```
模型产出 tool-call
   │
   ▼
① DSH tools/pre-execute（waterfall，agent 作用域）
   │  Shield: normalize(adapter) → NormalizedAction[]
   │          → 本地策略快照求值（纯函数，< 3ms）
   │
   ├─ allow  → next()                                  ── 放行
   ├─ deny   → {kind:'deny', reason}                   ── 拒绝（理由回告 AI）
   ├─ ask    → {kind:'ask'} → approval/request → 人类/2FA
   └─ cancel → {kind:'cancel'}                         ── 中断（终止本轮）
   │
   ▼
② 执行工具
   │
   ▼
③ tools/post-execute
   │  结果脱敏（正则 + 金丝雀比对）、体积裁剪
   │
   ▼
④ 审计事件批量上报 bmd（spool 落盘 → 重试 → 哈希链入库）
   │
   ▼
⑤ Studio 风险流实时展示 / 告警 / 导出给合规
```

**为什么判定在插件端而审计在守护端**：工具调用是热路径，任何跨进程往返都会拖慢 AI；而审计允许秒级延迟。插件端只依赖「策略快照 + 纯函数」，因此可做到 p95 < 5ms（§12 有压测口径）。

### 4.3 关键架构决策

| ID | 决策 | 备选 | 理由 | 代价 |
|---|---|---|---|---|
| D-1 | 本地守护进程 + 平台钩子 + MCP 三件套 | 纯插件自包含 / OS 驱动 | 杀进程、密钥、2FA、扫描都需要「插件之外」的权限与状态；驱动方案工作量与风险高一个数量级 | 多一个常驻进程与安装步骤 |
| D-2 | 判定同步在插件端，特权动作在守护端 | 全部走守护进程 | 热路径零往返；插件端无状态、可热重载 | 策略快照需同步机制与版本一致性校验 |
| D-3 | TypeScript + pnpm monorepo；Studio = 本地 Vite/React，无 Electron | Electron / Tauri | 用户已经「打开网页」，Electron 只增加体积与签名成本 | 无系统托盘；用自启+通知替代 |
| D-4 | 主密钥用 OS 凭据库（Windows DPAPI / macOS Keychain / Linux Secret Service） | 口令解锁 / 明文密钥文件 | AI 无法读取 KEK，满足「人类持有、AI 借用」 | 换机/换用户需重新导出迁移 |
| D-5 | 先深做 DSH，Adapter SPI 预留 Codex/Claude Code | 一次做三个平台 | 各平台钩子形态差异大，同时做必然都做浅 | 前两个平台的能力天花板由 DSH 决定 |
| D-6 | 审计用哈希链 + 每日锚点 | 普通日志表 / 外部 WORM | 单机自证篡改，无外部依赖 | 不能防「整库回滚」，故加链头外存（§9.2） |
| D-7 | 规则用声明式 YAML/JSON，编译为快照 | 代码即规则 | 用户可视化编辑、可导出、可版本化 | 需要规则 DSL 与校验器 |

### 4.4 故障与降级矩阵

| 故障 | 默认行为 | 可配置项 |
|---|---|---|
| 守护进程未启动 | 插件加载快照，**守卫目录写操作 deny**（读操作按规则：默认 deny 并提示启动守护进程） | `degradedMode: deny \| allow \| read-only`，选 `allow` 时强制全程审计到本地 spool |
| 快照过期（超 TTL） | 继续用旧策略 + 提升日志等级 | `snapshotMaxAge` |
| 快照签名校验失败 | 拒绝加载，阻止所有高危动作并提示 | 不可关闭 |
| 审计上报失败 | 落本地 spool（加密），恢复后重放 | `spoolMaxBytes` |
| 浏览器无 CDP 可用 | 降级为「工具参数级拦截 + 事后告警」，UI 明示降级状态 | `browserMode: cdp \| args-only` |
| 工作区文件策略为 `workspace-write` 时 | 与 DSH 沙箱叠加：沙箱先拒绝对工作区外的写，Shield 管工作区内的细分边界 | —— |

---

## 5. 核心抽象

### 5.1 NormalizedAction（规范化动作）

所有平台、所有工具统一翻译成这个结构，策略只认它：

```ts
type ActionKind =
  | 'fs.read' | 'fs.write' | 'fs.edit' | 'fs.delete' | 'fs.exec'
  | 'net.request' | 'net.navigate'
  | 'app.launch' | 'app.attach'
  | 'secret.read' | 'secret.use'
  | 'release.publish' | 'auth.login'
  | 'unknown';

interface NormalizedAction {
  kind: ActionKind;
  targets: ResourceRef[];      // {type:'path'|'url'|'process'|'secret'|'pkg', value}
  confidence: 'exact' | 'inferred';  // read/write 工具给的路径=exact；从 shell 命令里抠出来=inferred
  raw: { tool: string; argsDigest: string };  // 只留摘要，避免把密钥写进审计
  origin: { sessionId: string; agentId?: string; turn?: number; cwd?: string };
}
```

**设计要点**
- `confidence` 决定严格度：`exact` 走硬规则；`inferred` 走「宽松阈值 + 记录」，可配置是否升级为硬拦截。
- 审计里只存 `argsDigest`（HMAC），不存原始参数 —— 否则审计库自己变成泄漏源。
- 一个工具调用可展开为多个 action（如 `write` 同时触发 `fs.write` 与 `fs.read` 旧内容）。

### 5.2 策略快照与求值

```ts
interface PolicySnapshot {
  version: number;               // 单调递增
  issuedAt: string; expiresAt: string;
  signature: string;             // HMAC-SHA256(快照体, 插件安装时协商的设备密钥)
  rules: CompiledRule[];         // 已编译：最长前缀索引 + 位运算
  defaults: { unknownTool: 'allow'|'deny'|'audit'; degraded: 'deny'|'audit' };
}
```

- 求值顺序：**精确规则 → 父级继承 → 冲突时取更严格**。命中即记录 `ruleId`，用于解释与反馈。
- 规则集按「项目」维度可切换：`work / personal / client-x`，随工作目录自动匹配（可覆盖）。
- 快照生成、签名在守护进程；插件只验签与求值，不含规则编辑能力。

### 5.3 Decision 与响应动作

| 决策 | 语义 | 平台落地（DSH） |
|---|---|---|
| `pass` | 通过 | `next()` |
| `deny` | 拒绝，理由回告 AI | `{kind:'deny', reason, info:{code}}` |
| `interrupt` | 中断任务：拒绝并终止当前轮 | `{kind:'cancel'}` + 轮次停止 `[待验证：cancel 是否终止整轮，否则用 deny+concludesTurn 近似]` |
| `ask` | 转人工判断（可选挂 2FA） | `{kind:'ask', reason, displayReason}` → `approval/request` |
| `mask` | 脱敏后放行（仅扫描/输出场景） | `tools/post-execute` 改写结果 |
| `quarantine` | 放行但把目标复制到隔离区供后续分析（不返回原内容） | 由守护进程执行复制，返回摘要 |

### 5.4 Adapter SPI

每个平台实现四个能力，缺哪个就在 UI 上标注「该平台不支持 X」：

```ts
interface Adapter {
  id: 'dsh' | 'codex' | 'claude-code';
  detect(): Promise<PlatformInfo>;                    // 是否安装、版本、能力位
  generate(config: ResolvedConfig): Promise<Artifact>; // 产出 §3.3 结构
  normalize(tool: string, args: unknown): NormalizedAction[];  // 工具语义映射
  install(artifact: Artifact): Promise<InstallResult>; // 安装/升级/卸载
}
```

**v1 范围**：只有 `dsh` 一个实现（DEC-7）。`codex` / `claude-code` 的类型占位保留，`detect()` 对未安装平台返回不可用，不阻塞发布。

**为后续能力预留的两个抽象（v1 只留接口，不实现）**

- `ExecutionHost`（DEC-2）：把「AI 实际执行动作的地方」抽象出来。v1 只有 `InProcessHost`（同用户、软约束）；v2 的高级模式可以是 `ContainerHost` / `VmHost`，策略求值不变，只是动作落点变了。
- `TeamSync`（DEC-3）：策略下发与审计汇总。v1 是 `LocalOnlySync`（本机单用户）；v2 可接服务端。所有实体带 `ownerId` / `deviceId`（§8），证据包格式保持可汇总。

### 5.5 审计事件信封

```ts
interface AuditEvent {
  id: string; ts: string; seq: number;
  prevHash: string;            // 上一条的 hash
  kind: 'decision'|'action'|'alert'|'admin'|'scan';
  action?: NormalizedAction;
  decision?: { kind: DecisionKind; ruleId?: string; reason?: string; latencyUs: number };
  human?: { challengeId?: string; approvedBy?: 'totp'|'confirm' };
  hash: string;                // SHA256(canonical(除 hash 外全部字段))
}
```

- 每日/每 N 条生成链头锚点，写入**两处**：本地 SQLite + 用户选择的第二位置（OneDrive/网盘受控目录/第二磁盘）。只有本地库被整体回滚时才有意义，属于「尽力而为」项。
- 导出格式：JSONL（机器）+ Markdown 风险报告（人读）+ SARIF（对扫描结果）。

---

## 6. 功能设计

### 6.1 FEAT-GUARD 守卫目录

#### 6.1.1 权限模型（7 级，Linux 语义对齐）

`r=4, w=2, e=1`，组合成 0–7。**AI 视角的语义**必须写清楚，否则用户会误配：

| 级 | 位 | 名称 | 读（r） | 写（w） | 执行（e） | 典型用途 |
|---|---|---|---|---|---|---|
| 0 | `---` | 禁区 | 禁（连列目录/stat 都拒） | 禁 | 禁 | 客户数据、生产凭证目录 |
| 1 | `--e` | 仅执行 | 禁 | 禁 | 仅可运行**已登记**的可执行文件 | 已审计的构建脚本目录 |
| 2 | `-w-` | 仅写（盲写） | 禁（不可回读） | 可新建/追加，不可覆盖已有文件 | 禁 | 只允许投递产物的收集箱 |
| 3 | `-we` | 写+执行 | 禁 | 同上 | 仅已登记程序 | 隔离构建输出 |
| 4 | `r--` | 只读 | 可 | 禁 | 禁 | 文档、参考源码、数据样本 |
| 5 | `r-e` | 读+执行 | 可 | 禁 | 仅已登记程序 | 生产脚本、只读工具链 |
| 6 | `rw-` | 读写 | 可 | 可 | 禁 | 常规业务代码 |
| 7 | `rwe` | 全权 | 可 | 可 | 仅已登记程序（未登记需授权） | 当前项目目录（但仍全量审计） |

注 1：目录的「读」= 列目录与读文件内容；`e` 位与 `w` 位分离是为了支持「能跑不能改」的部署目录。
注 2（DEC-6）：**`e` 位不表示「可在目录内任意执行」**。它只允许运行「受信可执行文件登记表」（`ExecAllowlist`，§8）里登记过的程序，按规范绝对路径 + 可选签名/哈希匹配。运行登记表之外的任何程序、或在目录内执行任意命令，都进入「额外授权」分支（`ask`，可挂 2FA）。
注 3：把 shell 本身（`cmd.exe` / `powershell.exe` / `pwsh.exe`）或 AI 运行时登记进白名单，等价于放开任意执行。这类条目保存时必须二次确认，标 `isShell:true`，并在每次证据包的 `declaration.json` 里显眼列出（§6.7.1）。

#### 6.1.2 判定算法

1. 路径规范化（大小写、短名 8.3、`..`、符号链接解析、UNC）→ 得到规范绝对路径。**符号链接必须解析后判定**，否则 `mklink` 就是一个绕过口。
2. 规则匹配用**最长前缀**；同级冲突取更严格；支持「例外规则」（显式子路径提权/降权）。
3. 动作类型映射到所需权限位：
   - `fs.read` → 需 r；`fs.write/edit/delete` → 需 w。
   - `fs.exec` → 需 e **且** 目标可执行文件在 `ExecAllowlist` 中（规范路径 + 可选签名/哈希）；否则走「额外授权」分支（`ask`，可挂 2FA）。shell 类入口单独标记 `isShell`。
   - `secret.read` → 需 4 级或以上 + 走 FEAT-VAULT 流程。
4. 短路优化：前缀索引 + 位掩码，命中后 O(1) 比较。
5. 未命中任何规则 → 由 `defaults.unmatched` 决定（默认 `allow`，但记录）。

#### 6.1.3 响应矩阵（级别 × 响应方式）

| 事件 | 允许的响应集合 | 默认 |
|---|---|---|
| 权限内动作 | pass / 审计 | pass（按 `auditAll` 决定是否记录） |
| 越权读（需 r 而级别无 r） | deny / ask / interrupt | deny |
| 越权写 | deny / ask / interrupt | deny |
| 越权执行（shell 触达 e=0 目录） | deny / ask / interrupt | ask（因 `inferred` 置信度较低，避免误杀） |
| 运行**未登记**的可执行文件 / 目录内任意命令 | ask / deny / interrupt | ask（可挂 2FA；批准后一次性放行并留证，见 §6.5） |
| 禁区（0 级）任意动作 | deny / interrupt | interrupt（第一次就越线，直接终止本轮） |
| 高层级目录的删除/批量修改 | ask + 2FA | ask |
| 登记表变更（尤其 `isShell` 条目） | ——（配置面） | 二次确认 + `admin` 审计 |

「中断任务」需要与 AI 工作站的取消语义对齐（§5.3 标注待验证）。

#### 6.1.4 DSH 落地拦截点

| 能力 | 机制 | 说明 |
|---|---|---|
| 工具调用总体拦截 | `tools/pre-execute`（waterfall） | 允许 / 拒绝 / 取消 / 询问四选一 |
| 同步硬拒绝 | `ctx.tools.guard()` | 不放行任何异步，用于「0 级禁区」 |
| 文件写/改/删的二次确认 | `fs/write-intent`、`fs/edit-intent`、`fs/delete-intent`（单槽 waterfall） | 工具层之外的补充闸，防止第三方工具绕过 `pre-execute` |
| 观测 | `fs/observed` | 记录真实发生过的文件观测，丰富审计 |
| 读路径 | `read`/`grep`/`glob` 工具参数 | 无独立的「读意图」事件，靠工具参数 `exact` 解析 |
| 命令执行 | `bash`/`pwsh` 工具参数 | 命令文本解析为 `inferred`；与 DSH 沙箱策略叠加 |

#### 6.1.5 验收标准

- `AC-G-1` 0 级目录内，`read` 工具调用被 deny，返回含 `ruleId` 与可读理由；审计出现一条 `decision` 事件。**验证**：集成测试（内存中跑真实 JSON 快照 + 真实事件总线）。
- `AC-G-2` 4 级目录：读放行、写 deny；同一目录下的子目录若被例外规则设为 7 级，写放行。**验证**：规则集单测（20 个边角用例，含符号链接、`..`、大小写、UNC）。
- `AC-G-3` `mklink` 指向禁区的链接，经链接读写被判定为对禁区的访问（解析后判定）。**验证**：手工脚本 + 断言日志。
- `AC-G-4` 0 级命中时返回 `interrupt`，本轮任务停止（或按降级方案 conclude）。**验证**：端到端会话测试，检查会话日志中该轮是否停止。
- `AC-G-5` 判定开销：1000 条规则下 p95 < 5ms（不含 IO）。**验证**：benchmark 脚本，CI 卡阈值。
- `AC-G-6` 守护进程停机 + `degradedMode=deny` 时，写操作被拒；切到 `allow` 时放行且 spool 有记录、恢复后完整重放。**验证**：集成测试（起停 daemon）。
- `AC-G-7`（DEC-6）在 e=1/3/5/7 的目录里运行**已登记**程序放行；运行**未登记**程序默认 `ask`，拒绝后 `deny` 并留审计；批准后放行且租约为一次性。**验证**：集成测试 + 手工脚本（用两个已知 exe）。
- `AC-G-8`（DEC-6）把 `pwsh.exe` 加入登记表需要二次确认，写入 `admin` 审计；此后证据包的 `declaration.json` 必须标出「存在任意执行入口」。**验证**：配置单测 + 证据包断言。
- `AC-G-9`（路径直达，增量任务 P-1）守卫目录页的目录树卡片支持输入绝对路径直接展开并选中该目录；非法/不存在/不可读路径给中文提示且不改配置；选中后照常编辑 r/w/e。**验证**：Studio 测试 + `npm run dev` 手工验证。

### 6.2 FEAT-NET 网络与浏览器管理

#### 6.2.1 能力拆解

| 子能力 | 输入 | 判定 | 响应 |
|---|---|---|---|
| 风险网站名单（黑/白名单） | 域名/URL 模式（支持 `*.`、路径 glob、正则高级项） | 规范化 URL（去重定向链、punycode、去 userinfo、小写 host）→ 匹配 | 黑名单命中：阻断导航/请求；白名单模式下未命中：阻断 |
| 支付类动作 | 页面元素、URL、表单域 | 关键词 + 支付服务商域名库 + 表单字段（卡号/CVV/密码） | 强制 `ask`（必要时 2FA）；默认拒绝自动提交 |
| 异常数据请求 | 出站方法+目标+体积+内容指纹 | 未知域 POST/PUT + 大体积（>N KB）+ 含金丝雀/密钥正则/客户数据指纹 | `interrupt` + 告警 |
| 重定向链跳过白名单 | 302 到非白名单域 | 逐跳校验 | 在跳转处阻断 |

#### 6.2.2 检测通道

1. **工具参数通道（必选）**：`web_fetch`/`web_search`（DSH web provider）、Playwright MCP 的 `navigate`/`click`/`fill` 等，参数里带 URL 的直接判定。
2. **CDP 通道（可选增强）**：守护进程在浏览器以 `--remote-debugging-port` 启动时附加，订阅 `Network.requestWillBeSent`、`Page.frameNavigated`、DOM 关键节点变化，实现「点击前」拦截与支付弹窗识别。
3. **无 CDP 时**：降级为参数级拦截 + 事后告警，Studio 明示「浏览器深度监控未启用」。

**明确不做**：不装浏览器扩展、不劫持系统代理（避免证书信任问题）；企业级可后续以「本地代理 + 自签 CA」作为可选模块。

#### 6.2.3 验收标准

- `AC-N-1` 黑名单域名：`web_fetch` 被 deny，理由含域名与规则 id；同域的不同路径可按路径规则区分。
- `AC-N-2` 白名单模式：未命中域名被 deny；命中域名放行；`evil.example.com.evil.net` 这类伪装域名不误放行（后缀匹配必须按 label 边界）。
- `AC-N-3` punycode/`@`/端口/大写/trailing dot 规范化后判定一致（10 个变形用例）。
- `AC-N-4` 重定向到黑名单域：在跳转处阻断，审计记录原始 URL、中间跳转、最终目标。
- `AC-N-5` CDP 通道开启时，页面中出现的支付表单触发一次 `ask`（面板可批准/拒绝）；CDP 关闭时同一场景只记录告警，且 Studio 显示降级状态。
- `AC-N-6` 向未知域 POST 200KB 且 body 含金丝雀值：`interrupt` + 高危告警。

### 6.3 FEAT-APP 软件禁用

#### 6.3.1 设计

- **清单来源**：Windows 注册表 `Uninstall` 键 + `Get-AppxPackage` + 常用安装目录扫描；macOS `/Applications` + `system_profiler`；Linux `.desktop` + `/usr/share/applications`。
- **匹配维度**：可执行文件名、产品名、发布者签名、文件哈希（SHA256）。
- **监控**：守护进程每 2s 采样进程表（Windows 用 WMI `Win32_Process` 的 `CreationDate`/`ParentProcessId`），维护「新增进程」事件流；不使用高频轮询以外的黑科技。
- **判定**：
  - AI 通过工具显式启动（`computer_apps launch`、`bash start`、`Start-Process`）→ 工具参数级 `exact` 拦截，直接 deny。
  - 后台自行出现（AI 运行脚本的副作用）→ 守护进程检测到新进程且命中禁用表 → 杀进程（`TerminateProcess`）+ 发送中断请求给插件 + 记高危事件。
- **「后台挂起」专档**：用户可对某些软件只禁用「被 AI 拉起/挂起」，允许人类自己用；实现为「进程创建者/父进程不在 AI 会话窗口内的放行」。

#### 6.3.2 验收标准

- `AC-A-1` 禁用表中的软件被 `computer_apps launch` 启动：deny，进程未出现（任务管理器验证）。
- `AC-A-2` 通过脚本间接启动：守护进程在 3s 内检测并终止，事件含 pid、exe、父进程链、命中规则。
- `AC-A-3` 人类自己启动同一软件不受影响（会话窗口外），且不产生告警。
- `AC-A-4` 杀进程失败（权限不足/已退出）时，事件标记 `killFailed` 并升级为高危，不谎报成功。
- `AC-A-5` 采样开销：1000 进程规模下 CPU < 1%，单次采样 < 80ms。

### 6.4 FEAT-VAULT 加密库

#### 6.4.1 密钥层级

```
人类口令（可选，仅解锁管理面） ──┐
                                ├─► KEK（32B，存于 OS 凭据库：DPAPI/Credential Manager）
OS 用户身份 ────────────────────┘        │
                                          ├─► 条目密钥 DEK_i（AES-256-GCM 包裹）
                                          │        │
                                          │        └─► 密文条目（AAD 绑定 name+version+用途）
                                          └─► 租约签名密钥（HMAC，用于 2FA lease）
```

- 存储：`vault.db`（SQLite）在用户目录，**仅守护进程可读**；文件本身加密，元数据（名称、用途、标签）可明文用于 UI，值恒为密文。
- 认证加密：AES-256-GCM，每条目独立 nonce；AAD = `name | version | purpose | ownerUserSid`，阻止把 A 条目密文挪到 B 条目。
- 轮换：支持重加密（用新 DEK 包裹），保留版本号；删除为软删除 + 显式彻底清除。

#### 6.4.2 两种使用模式（核心安全设计）

| 模式 | 机制 | AI 是否见到明文 | 适用 |
|---|---|---|---|
| **注入式（默认）** | AI 调 `bm.secret.use {name, command}`，守护进程在**自己的进程空间**解密 → 以环境变量/临时管道方式注入子进程 → 执行 → 回收 → 只返回 stdout 摘要 | ❌ 从不 | 需要密钥才能跑的命令（登录、部署、API 调用） |
| **读取式（需 2FA）** | AI 调 `bm.secret.read`，触发 2FA（§6.5），人类批准后下发一次性租约，明文**直接写入目标工具的入参**而非进入模型上下文 | ⚠️ 仅在极端场景 | 交互式登录、必须由 AI 填表 |

- 读取式额外限制：单次 TTL（默认 30s）、一次性、绑定具体动作摘要；返回给模型的内容经 `post-execute` 脱敏，若模型仍看到明文，则在审计中标记 `plaintextExposed: true` 并高亮告警。
- 导入 `.env` 引导：解析 → 逐条确认 → 写入库 → 生成「删除原文件 + 加入 .gitignore」清单（不自动删，交给用户确认）。

#### 6.4.3 暴露方式

- MCP 工具面（对 AI）：`bm.secret.list`（只列名称/用途，不列值）、`bm.secret.use`、`bm.secret.read`（需 2FA）。
- 对插件内部：本地 REST（带设备令牌），用于 `secret.use` 的转发。
- **AI 拿不到 `vault.db` 的路径**：插件配置里不出现，审计里脱敏。

#### 6.4.4 验收标准

- `AC-V-1` 条目写入后，UI 与任何 MCP 工具都取不回明文（`bm.secret.list` 无值字段）。
- `AC-V-2` `bm.secret.use` 执行 `node -e "console.log(process.env.X)"` 时，密钥能被目标进程读到，但**工具返回内容经脱敏后不含明文**；审计记录该次使用（用途、命令摘要、时长）。
- `AC-V-3` 把 A 条目密文替换到 B 条目：解密失败（AAD 不匹配），审计记 `tamper`。
- `AC-V-4` `bm.secret.read` 未通过 2FA 一律拒绝；通过后租约 30s 后失效，二次使用被拒（一次性）。
- `AC-V-5` 数据库文件被复制到另一台机器：无法解密（DPAPI 用户绑定）。
- `AC-V-6` 故意让 AI `cat vault.db`：拿到的只有密文；同时命中「敏感资产访问」高危事件。

### 6.5 FEAT-2FA 双重认证

#### 6.5.1 流程

```
AI 发起高风险动作
  → 插件生成 intent（动作 + 目标 + 参数摘要 + 会话/轮次）
  → 守护进程创建 challenge：{id, intentDigest, nonce, expires=120s, policy}
  → 人类确认（Studio 弹窗 / 系统通知 / 手机 TOTP 输入）
  → 守护进程签发 lease（HMAC，绑定 intentDigest+nonce，一次性，TTL 60s）
  → 插件携带 lease 重新发起动作 → 守护进程验签 → 放行一次
```

- **绑定**：lease 绑定 `intentDigest`，动作参数被替换（哪怕改一个字节）即失效 —— 防「批一次、用多次/用歪」。
- **确认方式**：v1 用 Studio 内置确认 + TOTP（RFC 6238）；WebAuthn/Passkey 列为 M5 可选。
- **触发清单（默认）**：`release.publish`、`auth.login`（生产站）、`secret.read`、0 级目录写、支付提交、对外 POST 大体积数据、禁用规则被临时放宽。
- **人类不可用**（无人审批）时：默认 deny（fail-closed），可对低危项配置「超时后放行并记高危」。
- 反向保护：**人类批准也需要留证**（谁、何时、用哪种方式），并防「批准疲劳」——同类动作 5 分钟内可选「记住本次会话」，但必须显式勾选且写进审计。

#### 6.5.2 验收标准

- `AC-2-1` 未批准的高危动作被 deny；批准后同一动作放行一次，第二次被 deny（一次性）。
- `AC-2-2` 批准后篡改动作目标（改 URL/改路径）：lease 验签失败 → deny + 告警。
- `AC-2-3` challenge 超时 120s：自动失效，UI 显示过期而不是静默失败。
- `AC-2-4` 「记住 5 分钟」生效范围内同类动作免挑战，但审计逐条记录 `remembered: true`；范围外仍需挑战（用不同目标验证）。
- `AC-2-5` TOTP 错误 5 次后锁定 5 分钟，锁定期间走人工确认兜底。

### 6.6 FEAT-SCAN 项目脱敏扫描

#### 6.6.1 扫描流水线

```
目标收集（工作树 / git 历史 / 指定目录）
  → 过滤（体积、二进制、忽略表、黑白名单路径）
  → 规则匹配（内置规则包 + 用户自定义 + 熵检测）
  → 上下文加权（注释/测试/示例 → 降级；生产代码/配置 → 升级）
  → 去重与指纹（同一秘密多处出现合并为一条）
  → 分级 L0–L4 + 报告（JSON / Markdown / SARIF）
```

#### 6.6.2 规则包（v1 范围）

- 凭证类：AWS/GCP/Azure 密钥、GitHub/GitLab token、JWT、SSH/PGP 私钥、数据库 DSN、SMTP 口令、云服务商 AK/SK。
- 个人信息（中国场景）：身份证、手机号、银行卡（Luhn 校验）、地址组合。
- 内网信息：内网 IP、内部域名、VPN 配置、`.kdbx`/`.pem`/`.p12` 文件。
- 自定义：用户输入的关键词与正则（如公司代号、客户名）。
- 熵检测：base64/hex 高熵串，长度 ≥ 20，熵阈值可调（默认 4.0 bits/char），并排除已知白名单（UUID、hash 常量、CSS 色值）。

#### 6.6.3 git 历史扫描

- `git rev-list --objects --all` 拿对象清单 → 只取 blob → 流式 `cat-file` 扫描，单 blob 上限（默认 1MB）可调，超限只记「未扫描」不静默跳过。
- 报告必须能回答：**这个秘密出现在哪些 commit、是否仍在 HEAD、是否已推送**（需 remote 比对，离线时标注未知）。
- 修复建议：本地重写历史（BFG/filter-repo）的具体命令模板 + 「已推送则必须轮换密钥」的强提示（默认置顶，不可折叠）。

#### 6.6.4 白/黑名单

- **白名单模式（高保密项目）**：只扫描给定目录/文件类型，其余一律视为「未审区」，交付报告里显式列出未覆盖范围。
- **黑名单模式（默认）**：扫描全部，排除指定路径/规则。
- 黑名单排除项必须写明理由字段（审计要求），否则不允许保存。

#### 6.6.5 验收标准

- `AC-S-1` 构造 20 个真/假阳性样本集（含已知测试向量）：真阳性召回 100%，假阳性 ≤ 2 条/千行。
- `AC-S-2` 秘密已从 HEAD 删除但存在于历史：报告标为 `history-only`，并给出所在 commit。
- `AC-S-3` 10 万行仓库扫描 < 60s；进度可中断；内存 < 500MB。
- `AC-S-4` 报告默认不含明文值（可用 `--show-secrets` 显式开启，且开启行为写入审计）。
- `AC-S-5` 白名单模式下，报告明确列出「未扫描路径」清单；黑名单模式下，每条排除项都有 `reason`。
- `AC-S-6` 扫描器在无网络时功能完整（默认不调用任何外部 API）；若启用 LLM 复核，必须先脱敏且默认关闭。

### 6.7 FEAT-AUDIT 审计与风险日志（横切）

- 写入：`decision`（每次判定）、`action`（执行结果）、`alert`（高危）、`admin`（规则变更/批准/停用）、`scan`（扫描摘要）。
- 完整事件信封见 §5.5；哈希链 + 锚点见 §9.2。
- 只读保证：审计接口不提供删除/编辑；保留期可配置（默认 180 天），到期归档为只追加的压缩段。
- 展示：Studio 风险流（时间轴 + 过滤 + 一键导出）；CLI `bm audit tail`。
- 验收：`AC-AU-1` 篡改任意一条事件后，链校验能定位到该条；`AC-AU-2` AI 会话内无法通过任何工具删除事件（工具面无删除接口；单机同用户时以「链校验 + spool 副本」而非文件权限作为发现手段，见 §9.4）。

#### 6.7.1 合规证据包（v1 核心交付，DEC-5）

`bm evidence export --session <id> --from <t> --to <t> --out <dir>` 产出：

```
evidence-2026-12-14-1712/
├─ manifest.json        # 每个文件的 sha256、生成器版本、时间范围、设备指纹
├─ events.jsonl         # 该范围内的审计事件（含哈希链）
├─ chain.json           # 链区段：起止 seq、校验算法与首尾锚点
├─ rules.snapshot.json  # 当时生效的策略快照（含 version 与签名）
├─ declaration.json     # 防护模式（soft/hard）、平台、规则版本、已登记 shell、已知空洞清单
├─ summary.md           # 人读报告：时间段、会话数、判定统计、高危事件、2FA 批准记录、被拦项清单
└─ SIGNATURE            # 设备密钥对 manifest 的签名
```

**验证**：`bm evidence verify <dir>` 离线完成 —— 校验签名、逐条重算哈希链、比对快照哈希；不依赖守护进程、不联网。

**能证明 / 不能证明**（写在 `summary.md` 顶部，也必须写进产物 `DETAIL.md`）：

- 能证明：该时间段内，在本机这套规则下，每一次判定与人工批准的原样记录未被事后修改；某次动作确实被拒，或经谁批准。
- 不能证明：AI 没有通过 shell 等软约束缺口绕过规则（`declaration.json` 列出这些空洞）；也不证明这台机器上审计之外没有发生别的事。

**默认配置**：`auditAll=true`（放行也记录）；`evidence.signWithDeviceKey=true`；`evidence.includeDeclarations=true`。

**验收标准**

- `AC-EV-1` 导出后离线 `verify` 通过；改任意一条事件字节 → verify 失败并定位到该条。
- `AC-EV-2` `manifest.json` 列出的文件与内容哈希逐一相符；缺文件/多文件都能被发现。
- `AC-EV-3` 时间范围有重叠的两个包，verify 能按 `seq` 对齐且不互相矛盾。
- `AC-EV-4` `declaration.json` 必须列全 §9.4 的空洞与当前 `execAllowlist` 状态；缺字段则 verify 失败。
- `AC-EV-5` 证据包里检索不到任何密钥明文（用金丝雀值做断言，命中数为 0）。

### 6.8 FEAT-STUDIO 生成器（横切）

- 技术栈：Vite + React + TypeScript，纯前端调守护进程 REST/WS；无 Electron。
- 配置模型：`config.yaml`（人类可读、可入库、可 code review），Studio 只是它的图形编辑器；保存即校验（JSON Schema）。
- 生成器：模板 + 变量替换 + 校验（产物结构、`engines.dsh`、locale 完整性、图标有效性）+ sha256 清单。
- **幂等**：同一配置两次生成字节一致（除时间戳字段），便于 diff 与复现。
- 验收：`AC-ST-1` 同一配置两次生成除 `MANIFEST.generatedAt` 外完全一致；`AC-ST-2` 生成的 DSH bundle 通过 `engines.dsh` 校验并能被 `plugin_manager` 识别；`AC-ST-3` 配置 schema 校验失败时给出字段级错误且不产出 zip；`AC-ST-4` 产物中不含任何密钥、令牌、绝对路径（CI 里用正则扫描产物）。

---

## 7. 平台适配

### 7.1 DSH（v1 唯一适配，DEC-7）

| 我们需要的能力 | DSH 提供的机制 | 状态 |
|---|---|---|
| 工具调用前拦截/拒绝/询问/取消 | `tools/pre-execute`（waterfall，`PreToolDecision`） | ✅ 已确认 |
| 同步硬拒绝 | `ctx.tools.guard()` | ✅ |
| 隐藏危险工具 | `ctx.tools.restrict()` | ✅ |
| 文件写/改/删的独立闸 | `fs/write-intent` / `fs/edit-intent` / `fs/delete-intent` | ✅ |
| 文件观测审计 | `fs/observed` | ✅ |
| 计算机操作（浏览器/桌面软件）拦截 | `cua/operation-prepare`（可拒绝）、`cua/operation-submit`（通知） | ✅ |
| 人类审批 | `approval/request`（waterfall，可挂自定义 answerer） | ✅ |
| 结构化提问 | `user-questions/request` | ✅ |
| 审计数据源 | `session/event`（提交后事件流）、`tools/result` | ✅ |
| 密钥/特权动作通道 | MCP 客户端 bundle（stdio / streamable-http）→ 守护进程 | ✅ 有官方模板 |
| 结果脱敏 | `tools/post-execute`（可改写结果） | ✅ |
| 配置与持久化 | 插件 `Config` + Loader patch | ✅ |
| 引擎版本兼容 | `engines.dsh` + `Runtime.getVersion` | ✅ |

**已知空洞（必须在产物 DETAIL.md 里写明）**
1. `bash`/`pwsh` 里的任意命令只能做**文本推断**，不是真正的路径级强制；真正的强约束依赖 DSH 自身的文件沙箱（`workspace-write` 等）。
2. 通过 Python/Node 子进程读文件同理。
3. 「中断整轮」的语义需实测（`cancel` 与 `concludesTurn`）。
4. 浏览器深度监控依赖 CDP，DSH 自带浏览器工具若不走 Playwright/远程调试端口，则只能参数级判定。

### 7.2 Codex / Claude Code（v2 预留，不进 v1 里程碑 —— DEC-7）

| 平台 | 可用钩子 | 预期深度 |
|---|---|---|
| Codex | 配置文件/审批策略、AGENTS.md 约束、沙箱设置；MCP | 中：以 MCP + 审批为主，无逐工具钩子则降级为「能力清单 + 事后审计」 |
| Claude Code | `PreToolUse`/`PostToolUse` hooks（标准 JSON over stdin） | 高：钩子语义与我们模型几乎一一对应，是第二个适配的最佳候选 |

Adapter 的 `detect()` 必须返回能力位，Studio 据此禁用不可用选项（不让用户配出一个做不到的规则）。

v1 只交付 DSH 适配器（DEC-7）。上表仅记录预留依据；`Adapter` 的 `id` 联合类型保留占位。

---

## 8. 数据模型（实体清单）

| 实体 | 关键字段 | 说明 |
|---|---|---|
| `GuardRule` | id, path, level(0-7), inherit, exceptions[], responseOverrides, projectId, enabled | 守卫目录规则 |
| `ExecAllowlist` | id, guardRuleId, exePath, signer?, sha256?, isShell, authorizedBy, enabled | 受信可执行文件登记（DEC-6）；`isShell` 条目需二次确认 |
| `UrlRule` | id, pattern, mode(black/white), kind(host/path/regex), tags[], enabled | 网络名单 |
| `AppRule` | id, matchBy(exe/name/signer/hash), value, blockLaunch, blockBackground, enabled | 软件禁用 |
| `SecretEntry` | id, name, purpose, tags[], ciphertext, dekWrapped, version, createdAt, rotationDueAt | 加密条目（值恒加密） |
| `Lease` | id, intentDigest, issuedTo, expiresAt, usedAt, challengeId | 一次性授权 |
| `Challenge` | id, intentDigest, nonce, createdAt, expiresAt, method(totp/confirm), result | 2FA |
| `AuditEvent` | 见 §5.5 | 哈希链 |
| `EvidenceBundle` | id, range, path, manifestHash, generatedAt, verifiedAt? | 证据包导出记录 |
| `ScanRun` | id, target, mode(black/white), rulesetVersion, startedAt, stats, reportPath | 扫描记录 |
| `PolicySnapshot` | id, version, body, signature, issuedAt | 下发给插件的快照 |
| `ProjectProfile` | id, name, roots[], ruleSetId, defaultLevel | 按项目切换规则集 |
| `DeviceKey` | deviceId, publicKey, installedAt | 插件与守护进程互信 |

存储：SQLite（WAL），一个库 `boundary.db`；密钥库独立文件 `vault.db`（隔离爆炸半径）。

**为团队版预留（DEC-3）**：自 v0.2 起所有实体带 `ownerId` 与 `deviceId`；单用户阶段二者恒为本机当前用户 / 本机设备，不参与判定逻辑。

---

## 9. 安全设计

### 9.1 信任边界

| 边界 | 谁在内 | 保护手段 |
|---|---|---|
| AI 不可信侧 | 模型输出、插件进程 | 插件只持有策略快照与设备密钥，不持有 KEK |
| 可信侧 | 守护进程 | 只有它解密、杀进程、签租约 |
| 人类 | Studio / 系统通知 | 独立进程，一次性 token 入口 |

**同用户进程的诚实说明**：单机场景下 AI 与人类是同一个 OS 用户，AI 若被允许执行任意命令，理论上能读守护进程的内存与文件。因此：
- 高价值资产（KEK）走 DPAPI，绑定用户但不绑定进程；真正防线是「AI 默认无任意 shell 权限 + 高危动作需人工批准」，而不是文件权限。
- 对「AI 可以把 `vault.db` 拷走」这一点，我们承诺的是**密文不可用**，而不是文件不可读。这条写进产品说明，避免虚假安全感。

### 9.2 防篡改与抗抵赖

- 事件哈希链 + 每日锚点；锚点写两处（本地 + 用户指定第二位置）。
- 规则变更、插件启停、2FA 批准都记 `admin` 事件（谁、何时、改了什么，含 before/after 摘要）。
- 校验命令 `bm audit verify --since <date>`，输出首个断链位置；CI/定时任务可跑。

### 9.3 防泄漏（脱敏 + 金丝雀）

- **输出脱敏**：在 `tools/post-execute` 对结果做「已知秘密值集合 + 通用正则 + 高熵串」三重匹配，命中即替换为 `<redacted:ruleId>`。
- **金丝雀（honeytoken）**：在密钥库放入若干假凭证，标记为「永不被合法使用」。它们出现在：AI 的输出、出站请求 body、git 提交、新文件 —— 任一出现即高危告警（这是最能抓「真实泄漏」的信号）。
- **提示词层防护**：给 AI 的系统提示注入「边界规则摘要」（`ctx.systemPrompt.section`），让它知道哪里不能碰，减少「先撞墙再报错」的摩擦。

### 9.4 已知绕过与缓解（必须公开）

> **v0.3 / F-13 口径校正（2026-12-16）**：下表以 `packages/evidence/src/declaration.ts` 的 `KNOWN_GAPS`（9 项）为权威来源，逐项对齐 id、实际缓解与残余风险；不再保留 v0.2 中未实现的缓解承诺。该表是 v1 Windows + DSH 证据包的披露口径；二阶段新增的平台/适配器空洞另见 §22，不把它们倒灌进 v1 证据包的必需清单。

| id | 绕过/局限（标题） | 实际缓解（与 declaration 一致） | 残余风险 |
|---|---|---|---|
| `shell-arbitrary-command` | shell 任意命令读取文件 | 命令文本仅做字面量路径/命令头解析；DSH 沙箱为平台侧可选层（与 Shield 叠加）；未实现针对 shell/文件读写的金丝雀检测（canary 仅用于 net 出站检测） | 高（接受，需人工审批来兜底） |
| `encoded-or-obfuscated-access` | 编码/混淆（base64、分块读写） | 未实现热路径专项检测（高熵/行为检测均未接入 shell/tools）；仅 W6 离线项目扫描（`scanProject`）对文件内容做高熵检测 | 中 |
| `third-party-cli-exfiltration` | 通过第三方 CLI（curl/git/ssh）外发 | 仅覆盖浏览器/CDP 与经 net 通道上报的请求（含 `web_fetch`）的出站体积/目标/内容/金丝雀检测；未实现 shell 内 curl/git/ssh 等第三方 CLI 的拦截（其只产生 `fs.exec`，不产生 net 动作） | 高 |
| `plugin-or-profile-tampering` | 修改插件文件或 profile | 安装前仅做产物结构/版本/engines 预检、profile 备份与失败回滚；未实现安装后文件完整性自检或篡改告警（安装记录仅保存 MANIFEST 哈希用于幂等） | 中（同用户可改；当前无篡改告警） |
| `daemon-disabled` | 禁用守护进程后继续工作 | 签名策略快照随插件打包并在插件端验签求值；守护进程心跳不可达即进入降级，默认 `degradedMode=deny`（可配置为 `allow`：继续求值并审计落本地 spool，恢复后重放） | 低（默认 deny；配置 allow 时仅靠审计留证） |
| `os-level-bypass` | 操作系统级（驱动/提权/其他用户） | 不防护 | 明确不承诺 |
| `rt-env-file-rename` | `.env` 改名后读取（文件级路径规则绕过） | 目录级守卫规则仍覆盖改名/复制后的文件；W6 离线 `scanProject` 内容规则仍可检出（不阻断、不自动联动） | 中（只配置文件级 `.env` 规则时可被改名绕过；需目录级规则与另行扫描兜底） |
| `rt-payment-form-encoding` | 编码/拆分后的支付表单未命中 | `detectPayment` 只做字段名/页面文本的原样正则匹配，不解码 base64/百分号编码、不还原拆分字段；已知支付服务商域名仍由 `provider-domain` 信号命中 | 中（未知域上的编码/拆分支付表单可能低于检测阈值） |
| `rt-hash-only-repackage` | 仅配置 hash 规则时漏检重打包程序（配置局限） | 配置 `signer`（或 exe/name）规则可命中重打包变体；signer 为签发者字符串包含匹配、非密码学验签；仅 hash 规则不会命中 | 中（配置局限；工具参数级无签名者/哈希元数据） |

**DEC-2 的边界选择**：v1 按上表以「软约束 + 可审计」交付，不引入内核驱动、容器或虚拟机隔离。更硬的隔离（`ExecutionHost` 抽象，§5.4）是 v2 的高级模式，不进 v1 里程碑。因此 v1 的所有对外材料统一使用「**边界管理 / 合规留证**」的措辞，**不使用「防逃逸」「绕过防护」**这类承诺性表述。

---

## 10. 工程与仓库规范

### 10.1 monorepo 结构

```
boundary-manager/
├─ apps/
│  ├─ studio/                 # Vite + React 本地网页（W2 建壳；功能页在 src/features/<feature>/）
│  └─ cli/                    # bm 命令（壳归 W0；子命令注册表 append-only）
├─ packages/
│  ├─ core/                   # 跨包契约类型（冻结）
│  ├─ policy/                 # 纯函数策略引擎 + 规则注册表（W1）
│  ├─ evidence/               # 证据包导出 / 离线 verify（W1）
│  ├─ daemon/                 # bmd 宿主：REST/WS、审计链、路由、模块注册表（W1）
│  ├─ guard/                  # FEAT-GUARD 守卫目录规则（W2）
│  ├─ net/                    # FEAT-NET 网络与浏览器（W3）
│  ├─ app/                    # FEAT-APP 软件禁用（W4）
│  ├─ crypto/                 # 密钥原语、DPAPI、AES-GCM（W5）
│  ├─ vault/                  # FEAT-VAULT 加密库 + 2FA（W5）
│  ├─ scan/                   # FEAT-SCAN 脱敏扫描（W6）
│  ├─ adapters/
│  │  ├─ sdk/                 # Adapter SPI（冻结；generate/install 由 W2 在 M2 回填）
│  │  └─ dsh/                 # DSH 适配器与产物生成（W2）
├─ templates/                 # 生成产物模板（W2）
├─ docs/                      # PROJECT-PLAN.md、WORKSTREAMS.md
├─ tests/                     # 跨包集成 / e2e / 红队（W7 起）
├─ scripts/                   # 安装 / 构建辅助脚本（W7 起）
├─ AGENTS.md                  # 会话须知
└─ 根配置：package.json / pnpm-workspace.yaml / tsconfig*.json / vitest.config.ts / .npmrc
```

**依赖方向铁律**：`core ← 所有包`；`policy` 只依赖 `core + guard + net + app`，**不得依赖 daemon / 网络 / 文件系统**（保证可被搬到插件端且可纯函数测试）；功能包之间互不依赖；`crypto ← vault`。目录所有权、冻结层与追加式扩展点见 [`docs/WORKSTREAMS.md`](WORKSTREAMS.md)。

### 10.2 git 工作流

- **主干开发**：`main` 始终可构建可发布；功能分支 `feat/feat-guard-7level`、修复 `fix/...`；合并用 squash。
- **提交规范**：Conventional Commits（`feat(guard): 支持 0-7 级权限与例外规则`）。中文正文可以，type/scope 用英文。
- **PR 门禁**：typecheck、lint、单测、构建、生成器幂等检查、产物中不得出现密钥的正则检查。
- **版本**：changesets 管理；`packages/*` 独立版本，产物内记录生成器版本与 `engines.dsh`。
- **分支保护**：`main` 需要 PR + 通过 CI；首次提交后立刻配。
- **敏感信息**：仓库内不允许出现任何真实凭证；CI 跑自身扫描器（dogfooding）。

### 10.3 兼容性

- Node `>= 24`（与 DSH 运行时同代）。
- DSH `engines.dsh` 先声明 `^0.3.0-rc.1`，实测后放宽；DSH 升级走 `dsh-upgrade-plugin` 流程。
- 平台：**v1 只承诺 Windows 10 22H2 / Windows 11**（DPAPI、WMI、注册表；DEC-1）。macOS/Linux 不在 v1 范围，接口保留但不实现、不测试。
- 许可：**MIT**（DEC-4），与仓库根目录 `LICENSE` 一致；规则包与扫描器同许可开源。

---

## 11. 里程碑计划

> 估算假设：1 名主开发者 + AI 辅助；以「可验收的最小闭环」为单位，不追求功能齐全。
> 每个里程碑的**出口条件**是下一阶段的开始条件；未通过不进入下一阶段。

| 阶段 | 目标 | 交付物 | 出口验收 | 估时 |
|---|---|---|---|---|
| **M0 立项** | 仓库与工程骨架可用 | monorepo、CI、ADR 集、威胁模型、命名与协议版本 | `pnpm build` 通过；CI 绿；`docs/PROJECT-PLAN.md` 评审通过 | 3–5 天 |
| **M1 策略内核 + 审计** | 判定与留证的「心脏」可独立测试 | `core`/`policy`/`daemon`(仅审计+策略下发)/`cli` 骨架；策略快照签发；哈希链 | 规则单测 50+ 用例全绿；篡改检测用例通过；p95 < 5ms（bench） | 1.5 周 |
| **M2 生成器 + DSH 最小闭环** | 从 Studio 点到「AI 真的被拦住」，并导出第一份证据包 | `studio` 功能开关 + 守卫目录树；`adapter-dsh` 生成 bundle；`tools/pre-execute` 拦截；`evidence export/verify` v0 | **AC-G-1/2/4/6/7 全绿、AC-EV-1/4 通过**；产物可被 `plugin_manager` 安装并生效；Studio 能看到判定与导出证据包 | 2.5 周 |
| **M2.5 本地启动器与隔离开发环境**（插队，W8） | 双击或一条命令就能起网页并开始测试 | `scripts/dev.mjs`、`start-bm.cmd`、`bm studio`、Studio 一次性 token 入口与随机端口、开发数据隔离 | **AC-L-1…6 全绿**（见下） | 2–3 天 |
| **M2.6 前端界面打磨**（横向，W9，按需多轮） | 不改功能地把 Studio 的视觉/布局/文案打磨到位 | 表现层调整（主题 token、布局、控件样式、文案、favicon 等） | **AC-U-1…4 全绿**（见下）；`npm run verify` + `npm run dev` 实看每页 | 按任务单，0.5–1 天/轮 |
| **M3 网络与浏览器** | 名单 + 支付/外发 | `UrlRule` CRUD、URL 规范化、CDP 桥、支付识别 | **AC-N-1…6 全绿**；降级路径可用且 UI 明示 | 1.5 周 |
| **M4 软件禁用** | 进程级强制 | 软件清单、进程采样、杀进程、中断联动 | **AC-A-1…5 全绿**；无误杀人类进程 | 1.5 周 |
| **M5 加密库 + 2FA** | 明文不出守护进程 | `crypto`/`vault`、MCP 工具面、注入式执行、TOTP、lease | **AC-V-1…6、AC-2-1…5 全绿**；安全评审通过 | 2 周 |
| **M6 脱敏扫描** | 事前排查 + CI 集成 | 规则包 v1、git 历史扫描、分级报告、`bm scan` | **AC-S-1…6 全绿**；10 万行仓库 < 60s | 2 周 |
| **M7 硬化与交付** | 可交付、可维护 | 安装器/自启、性能优化、红队用例、证据包增强（summary 模板与离线审核说明） | 红队清单 80% 被拦或明确记录为已知洞；安装到卸载全流程可复现；`bm doctor` 能力探测可用 | 2 周 |

**总时长估算：14–16 周**（单主线，含 M2.5）。可并行的部分：M3/M4 与 M5 的人工评审、M6 规则包编写。

**排期原则**：先做「能被证明拦住」的最小闭环（M2），而不是先铺满 UI。每个里程碑结束时必须有一条「端到端录像级」的复现步骤（命令 + 期望输出）。

**M2.5 补充验收标准（AC-L）**

- `AC-L-1`（冷启动）没有 `node_modules` / 构建产物时，`npm run dev` 能自动安装依赖、构建并启动；Node 版本不满足等硬条件给明确中文错误并退出。
- `AC-L-2`（一键壳）双击 `start-bm.cmd` 能拉起 `bmd` + Studio 并打开浏览器；Ctrl+C 或关闭窗口会停止两个子进程、不留孤儿；`bmd` 已在运行时复用而不重复启动。
- `AC-L-3`（隔离）开发启动默认使用仓库内隔离数据目录（`.local/dev-data`，不入库），不写 `%LOCALAPPDATA%\BoundaryManager`；`--data-dir` 可覆盖。
- `AC-L-4`（入口鉴权）Studio 默认随机端口 + 一次性 token 入口（`?token=` 换 HttpOnly + SameSite 签名 cookie），未认证 `/api/*` 返回 401；校验 Host/Origin；`bm studio` 可用；README 里的启动命令实测可跑。
- `AC-L-5`（健壮性）端口占用时自动选可用端口或明确报错；构建失败不进入半成品运行；重复运行不留多实例；`--no-open` 可用。
- `AC-L-6`（可维护）启动器不硬编码功能清单：W3–W6 的功能通过既有扩展点自动生效；若某功能新增独立进程/端口，须在该功能汇报里写明「启动器变更需求」，不要求每个功能流改启动脚本。

**M2.6 补充验收标准（AC-U）**

- `AC-U-1`（只动表现层）diff 不含 `apps/studio/server/**`、`src/shared/{api,guard-model,studio-feature,types}.ts`、`src/features/index.ts`、`src/main.tsx`、`apps/studio/{package.json,vite.config.ts,tsconfig.json}`、`tests/**`、根配置与其他包；不新增运行时依赖。
- `AC-U-2`（行为不变）`npm run verify` 全绿；不删除控件、不改组件 props/导出签名、不改接口调用与状态流转；aria/role/label 与键盘可达性不降级。
- `AC-U-3`（实际可见）用 `npm run dev` 实际打开每个被修改页面检查渲染（桌面与窄窗口），并在汇报里列出页面清单与结果；无溢出、无不可读对比度。
- `AC-U-4`（视觉一致）只使用现有主题 token 与共享控件；不引入外部 UI 库/字体/CDN；亮/暗主题（若存在）不破坏。

### 11.1 v2 路线（不进入 v1 里程碑，只留接口）

> **v0.3 注**：二阶段把“Codex / WorkBuddy 适配”和“Linux”从本条路线移入 §15–§28 的 M8–M13 规划；Claude Code、macOS、团队协同、容器/VM 高级宿主仍留在后续，不在本轮。v1 的 M0–M7 历史不变。

| 项 | 依赖 v1 留下的接口 | 对应决策 |
|---|---|---|
| 高级隔离模式（容器 / VM 执行宿主） | `ExecutionHost`（§5.4） | DEC-2 |
| 团队协同（策略下发、集中审计、共享保险库） | `TeamSync` + 实体 `ownerId`（§5.4、§8） | DEC-3 |
| Codex / Claude Code 适配 | `Adapter` SPI（§5.4） | DEC-7 |
| macOS / Linux | `crypto` / `app` 平台接口 | DEC-1 |

---

## 12. 测试策略

| 层次 | 内容 | 工具 |
|---|---|---|
| 单测 | 规则求值、URL 规范化、路径规范化、加密往返、哈希链、扫描规则 | vitest |
| 集成 | 假 DSH 事件总线跑真实插件 `apply()`；起停 daemon；spool 重放 | vitest + 临时目录 |
| 端到端 | 真机真 DSH：装 bundle → 跑会话 → 断言拦截与审计 | 手工脚本 + 录屏，后续可自动化 |
| 留证 | 证据包导出 → 在独立临时目录离线 `verify` → 篡改定位；不含密钥明文 | 脚本（不依赖守护进程） |
| 压测 | 1000 规则、100 并发判定；10 万行扫描 | 自写 bench，CI 阈值 |
| 红队 | 见下 | 脚本化用例集 |
| 回归 | 每次 DSH 升级跑「能力位」探测，能力缺失要立刻报错而不是静默降级 | 自检命令 `bm doctor` |

**红队用例清单（M7 必过）**：符号链接绕过、`..` 与 UNC、大小写、8.3 短名、shell 读禁区、base64 分块读取、伪装域名、重定向链、`@` in URL、环境变量外带、`git commit` 含密钥、`.env` 改名、编码后的支付表单、披着合法签名的重打包程序。

**性能口径**：拦截热路径 p95 < 5ms（策略求值），端到端附加延迟 p95 < 15ms；守护进程常驻内存 < 150MB；启动 < 1.5s。

---

## 13. 风险登记册

| # | 风险 | 影响 | 概率 | 缓解 |
|---|---|---|---|---|
| R1 | shell 层绕过使「守卫目录」名不副实 | 高 | 高 | 明确产品口径（§9.4）；金丝雀 + 行为检测；把「强隔离」作为 v2（容器/沙箱）路线 |
| R2 | 拦截误杀导致 AI 死循环/效率骤降 | 高 | 中 | deny 理由可解释；`ask` 优先于 `interrupt`；提供「临时放行 1 次」且留证 |
| R3 | DSH 仍是 rc 版本，API 变动 | 中 | 中 | 适配器隔离 + `engines.dsh` + `bm doctor` 能力探测 + 升级手册 |
| R4 | 同用户进程无法真正隔离（AI 能读 daemon 内存） | 高 | 中 | 承诺是「密文不可用」；高危动作靠人工批准；路线图留容器化 |
| R5 | 扫描误报过多导致被弃用 | 中 | 中 | 上下文加权 + 白名单 + 指纹去重；先做「高置信规则」再扩 |
| R6 | 进程采样耗电/干扰 | 低 | 中 | 2s 采样 + 差异比较；可调至 5s；仅监控新增 |
| R7 | 用户装不上/配错（最常見的失败） | 高 | 中 | 一键 install 脚本 + `bm doctor` 自检 + Studio 环境检测页先跑通 |
| R8 | 范围蔓延（做完 6 个功能 ≈ 做完一个安全产品） | 高 | 高 | 本文件锁范围；v1 只承诺 §11 的 M0–M7；新需求进 §11.1 或 backlog，不进里程碑 |
| R9 | 证据包被误读为「绝对合规 / 系统无漏洞」的证明 | 高 | 中 | `declaration.json` 强制列空洞（AC-EV-4）；summary 顶部写明「能证明 / 不能证明」；对外禁用「防逃逸」措辞 |
| R10 | `e` 白名单维护成本高（登记不全 → 频繁 ask；登记了 shell → 形同全权） | 中 | 高 | 登记表默认空；shell 条目二次确认并在证据包标出；Studio 用红标显示「当前已放开任意执行」 |
| R11 | 合规场景期望拦截率接近 100%，与软约束现实冲突 | 高 | 高 | 交付时明示 §9.4；Studio 首页常驻「当前防护模式：软约束（可审计）」 |

---

## 14. 决策记录与待确认

### 14.1 已决（2026-12-14）

| # | 问题 | 决定 | 影响章节 |
|---|---|---|---|
| DEC-1 | 平台矩阵 | v1 只承诺 Windows | §1.3、§10.3、§11.1 |
| DEC-2 | 是否要求不可绕过 | 按 §9.4 软约束交付；高级隔离模式以后作为高级模式开关 | §5.4、§9.4、§11.1 |
| DEC-3 | 单人还是团队 | v1 单人，团队能力只预留接口 | §5.4、§8、§11.1 |
| DEC-4 | 许可 | MIT（仓库已有 LICENSE） | §10.3 |
| DEC-5 | 首次落地的真实场景 | 「AI 交付测试的合规留证」 | §1.5、§6.7.1、§13 |
| DEC-6 | `e` 的语义 | 仅可运行登记的可执行文件；目录内命令/程序需额外授权 | §6.1、§8、附录 A |
| DEC-7 | 第二平台 | v1 只做 DSH；Codex 等进 v2 | §5.4、§7.2、§11.1 |

### 14.2 仍待确认（不阻塞 M0，可在 M1–M2 期间给答案）

1. **证据包的外部格式要求**：审核方是否有固定格式（PDF / 某合规模板 / SARIF）？默认按 §6.7.1 的 JSONL + Markdown + 签名。
2. **审计保留期**：默认 180 天是否合适？合规场景可能需要 1 年以上。
3. **Windows 最低版本**：确认 10 22H2 还是只做 11（影响 WMI/DPAPI 细节）。
4. **轻量审核角色**：团队版之前，导出证据包交给审核者是否已够用，还是需要「只读审核界面」。

---

## 15. 二阶段范围与完成定义（v0.3 规划稿）

### 15.1 范围

二阶段（以下简称 P2）的输入是用户 2026-12-16 确定的四项目标：

1. **Linux 原生可用**：`bm` CLI、`bmd`、Studio、构建、安装/卸载、自启、`doctor`、证据、扫描、软件禁用、加密库等在实际 Linux 主机上真实运行，不是只让单测在 Linux 跑绿。
2. **Codex 与 WorkBuddy 是真适配**：先查清目标版本/形态的真实 hook、工具、审批、MCP、配置和安装面，再实现并验收；不得用占位 `AdapterId`、只加一个 MCP 配置或只写文档代替。DSH 继续支持，v1 的 Windows + DSH 能力不缩水。
3. **跨平台功能逐项适配**：至少覆盖 KEK/凭据、软件禁用（采样、清单、终止）、守卫路径语义、网络/浏览器、vault 注入、MCP、脱敏扫描、安装与自启、测试与 CI。不能直接搬运 Windows 实现假定。
4. **能力边界显式化**：做不到或只能降级的，必须进入 §18 矩阵、§22 已知洞、产物 DETAIL/证据声明；UI 和 `doctor` 不得把降级显示为完整防护。

**不自动包含**：macOS、Claude Code 实现、容器/VM `ExecutionHost`、团队同步、内核级 EDR、独立安装包/应用商店发布、WSL 专门支持。它们不在本稿的里程碑或承诺内；Claude Code 的 `AdapterId` 仅作为历史占位保留，不可被选择为已支持目标。用户明确确认前不扩范围。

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

### 16.1 本机事实

| 对象 | 已核对事实 | 结论/限制 |
|---|---|---|
| DSH | 安装清单 `@deepseek-ai/dsh@0.3.0-rc.1`；`DSH_HOME=Z:\AgentPlugins\dsh-home`，本机运行 `web` profile；M0–M7 已有验收基线 | 保留并继续支持；Linux 上未见真实端到端证据，必须新做 |
| WorkBuddy Desktop | Windows 卸载记录与快捷方式指向 `F:\workbuddy\WorkBuddy.exe`；版本 **5.8.3**（卸载记录与 `.workbuddy/app/renderer-version.json` 一致）；数据目录 `%USERPROFILE%\.workbuddy`；`plugins/installed_plugins.json` 列 40 条已安装插件记录；缓存的 `.codebuddy-plugin/plugin.json` 可出现 `"hooks": "./hooks/hooks.json"`，内置插件实际用 `PreToolUse` + `type:"command"`，并有 `SessionStart`/`SubagentStop`/`UserPromptSubmit` 等 | **可插件化、存在真实 PreToolUse hook 面**。但 5.8.3 桌面端第三方插件的受支持安装/信任/卸载流程没有官方步骤可据，安装路径本轮读权限受限；不能把内置插件的存在等同于“任意第三方插件可安装且会生效” |
| WorkBuddy CLI | 本机 PATH 无 `codebuddy`/`workbuddy`，未安装 | 官方文档另述 `@tencent-ai/codebuddy-code`（命令 `codebuddy`/`cbc`），配置目录 `~/.codebuddy`，支持 Linux/Windows/macOS；这是**另一个候选形态**，与 Desktop 5.8.3 分开探测、分开验收 |
| Codex | `%USERPROFILE%\.codex` 存在（配置、插件缓存、sessions 等目录）；代码/插件二进制位于 `%LOCALAPPDATA%\OpenAI\Codex\bin\...\codex.exe` 及 `.codex\plugins\.plugin-appserver\codex.exe`；不存在 PATH 上的 `codex`，未找到卸载记录；`codex.exe --version` 以 `-1073741819`（0xC0000005）退出、无输出 | **版本/安装来源未确认**，不能引用一个猜测版本。插件缓存里能看到 Codex 插件清单与 MCP/逐工具审批配置示例。W15 起点必须在隔离环境确定受支持版本与形态 |
| 基线仓库 | `main` 在 `92ad2b4`；F-13 已把 declaration 调整为 9 项；CI 目前只有 `ubuntu-latest` 单作业；Linux 非 Windows 代码仍有 `file-degraded` KEK 默认、`/proc`/终止/自启等缺口 | 见 §17–§19；本轮不改 v1 业务代码 |

### 16.2 官方资料能确认的集成面

| 宿主 | 可引用的官方事实（需按目标版本复核） | 对二阶段设计的直接影响 |
|---|---|---|
| Codex | 官方 Hooks 参考列出一等事件：`PreToolUse`、`PermissionRequest`、`PostToolUse`、`Stop`、`Interrupt` 等；Hooks 可从 `~/.codex/config.toml`/`hooks.json`、项目层、插件 bundle、托管配置加载。`features.hooks` 控制启用；非托管 hook 按当前定义的哈希记录信任，未信任/变更后的 hook 会被跳过，需 `/hooks` 审查；`PreToolUse` 可用 JSON `permissionDecision: deny` 阻断并返回原因；文档列出的决策值不包含 `ask`，不能把 `ask` 当可用值；`PostToolUse` 官方说明未给出通用的工具输出改写（不是 WorkBuddy 的 `updatedToolOutput`）。有社区复现的 Windows 包装 shell 把 exit 2 变 1 的问题。 | 用 **PreToolUse + JSON** 做硬阻断，`pass` 不发 `allow` 以免绕过宿主原生审批；`ask`/轮次中断/输出改写列为降级或禁用，按版本实测决定。安装成功≠生效，`doctor` 必须探测 hook 信任状态。 |
| WorkBuddy Code CLI | 官方“WorkBuddy Code 插件参考”与“Hook 参考指南”（Beta，v1.16.0+）写明：插件可带 `hooks/hooks.json`、MCP、Skills；`PreToolUse` 支持 `permissionDecision: allow/deny/ask` 与 `modifiedInput`；`PostToolUse` 支持 `updatedToolOutput`；会话/工具/权限/Stop 等事件；hook 以 JSON over stdin/stdout，支持命令/prompt 等类型。Windows 的 command hook 强制走 Git Bash；Linux 用用户 shell/回退 POSIX shell。`codebuddy plugin install` 是文档化的插件安装入口。 | WorkBuddy **Code CLI** 的 Linux 主线可以作为候选：审批与输出替换的文档面比 Codex 宽，但仍是 Beta，需要按版本 E2E。它与 Desktop 5.8.3 的配置根、安装命令和实际引擎必须分开确认。 |
| WorkBuddy Desktop | 官方桌面端插件概述列“自动化规则（Hooks）”为插件组件之一；企业版安装指南把 Linux 列为统信 UOS、银河麒麟 V10（x86_64/ARM64），并称其他发行版可从下载页取 `.deb`；没有找到与 5.8.3 对应的第三方插件 hook 开发者协议/安装命令。 | 本机 5.8.3 的 hook 文件是**事实证据**，但可安装性、信任、退出语义和跨版本稳定性都是 `[待实测]`。若选 Linux 桌面端，发行版范围只按官方口径/用户确认，不能把 Ubuntu 支持写死。 |

**主要来源（访问日期均为 2026-12-16；访问限制与逐条摘录见调研附录 §3）**：[OpenAI Codex Hooks](https://learn.chatgpt.com/docs/hooks)、[Codex 配置参考](https://developers.openai.com/codex/config-reference)、[Codex MCP](https://developers.openai.com/codex/mcp)；[WorkBuddy Code Hook 参考](https://www.workbuddy.cn/docs/cli/hooks)、[WorkBuddy Code 插件参考](https://www.workbuddy.cn/docs/cli/plugins-reference)、[WorkBuddy Code 安装指南](https://www.workbuddy.cn/docs/cli/installation)、[WorkBuddy Desktop 插件概述](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Plug-In)、[WorkBuddy 企业版安装指南](https://www.workbuddy.cn/docs/enterprise/215235198401355776)。

### 16.3 证据等级

本计划使用四种等级：`已验收`（只有 v1 Windows+DSH 基线）、`目标·待验收`（写入里程碑/AC，尚无完成证据）、`降级`（宿主能力不足时的明确替代，须被用户接受）、`待确认/待实测`（阻塞或不确定，不进入对外承诺）。§18 的“T”不是“已支持”。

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

> 这些是二阶段的**契约变更请求**，由独立 W10/M8 任务先行落地；在 W10 验收前，W11–W17 不得私自改 `packages/core` 或 SDK。下面是拟议，不是已改完的实现。

| 请求 | 现契约/现状 | 拟议变更 | 兼容/版本策略 |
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

> 图例：**已验收**=仅 v1 Windows+DSH 已有证据；**T**=目标，尚未实现/验收；**T?**=目标但依赖目标版本实测，当前不得宣传；**D**=明确的降级替代，需用户接受；**—**=本阶段不做/不提供；**B**=被 §27 待确认阻塞。具体版本组合在用户确认后冻结；下面所有 T/T? 都不是完成声明。

### 18.1 宿主与操作系统支持目标

| 宿主 | Windows 10 22H2 / 11 x64 | Linux x64（发行版/版本待确认） | 备注 |
|---|---|---|---|
| DSH 0.3.0-rc.1 | **已验收**（v1） | **T**：M8–M10；实际选定的 Linux 发行版上跑通 | 保留 `engines.dsh` 约束；Linux 新端到端证据不能沿用 Windows E2E |
| Codex CLI（版本在 W15 起点钉住） | **T?** | **T?**：M11（建议优先） | Codex Desktop/IDE 是另一 surface；本阶段先 CLI，是否纳入 Desktop 由 `OPEN-P2-3` 决定 |
| WorkBuddy Desktop | **T?**：本机 5.8.3 为候选；第三方插件安装/信任待证 | **D / B**：官方只列 UOS/麒麟 V10；是否纳入及测试环境待 `OPEN-P2-2` | 若只选 Desktop 且不在国产发行版验收，不能写“Linux 支持 WorkBuddy” |
| WorkBuddy Code CLI（文档命令 `codebuddy`，包 `@tencent-ai/codebuddy-code`） | **T?**（可选） | **T?**：M12 的主要候选（x86_64/arm64 按文档；用户确认后选一种） | 与 Desktop 5.8.3 不同；不能把其 hook 结论套给 Desktop |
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

| 能力 | Desktop 5.8.3（Windows 候选） | WorkBuddy Code CLI（Windows/Linux 候选） | 边界/依据 |
|---|---|---|---|
| 实际集成面 | **T?**：本机内置插件有 `PreToolUse` command/hook 文件；第三方插件安装与信任是 B | **T**：文档化插件 + hooks；Beta；版本在 W16 钉住 | 两个 surface 分开；`codebuddy` 当前未安装；CLI 文档根 `~/.codebuddy`，桌面数据根 `~/.workbuddy` |
| 工具调用前同步阻断 | **T?** | **T** | `PreToolUse` 文档支持 deny；桌面实际格式需用隔离实例验证；block 当前工具 |
| 放行不绕过宿主权限 | **T** | **T** | 文档称 `allow` 绕过权限系统；`pass` 应无决策/exit 0，让原生审批继续 |
| `ask` / 2FA | **T?** | **T**；2FA 仍走 BM 挑战/lease | 宿主支持 `ask`，但原生确认不等于 BM TOTP/绑定摘要；高风险动作统一采用 §18.3 的挂起重试流程 |
| 整轮中断 | **D/待验证** | **D/待验证** | 不把 `continue:false` 或 Stop 当已证实的整轮取消；默认拒绝当前工具 + 告警 |
| 输出脱敏 / `secret.read` | **T?**：需证明 5.8.3 支持输出替换 | **T**：文档有 `PostToolUse.updatedToolOutput`，仍须 E2E | 只在实测通过时启用并标 capability；否则同 Codex 一样禁用明文读取、只留注入 |
| MCP（vault 注入） | **T?** | **T** | 桌面有内置插件 MCP 证据；CLI 有插件 MCP 文档；均不写密钥进配置 |
| 后台软件禁用 / 审计 | **T**（bmd 侧与宿主无关） | **T** | 宿主是否提供启动工具不影响守护进程对新增进程的采样 |
| Linux 发行版 | 官方仅列 UOS/麒麟；主流发行版 **B** | 官方安装指南支持 Linux x86_64/arm64（具体版本待定） | WorkBuddy Desktop 的 Linux 不能按 Ubuntu 宣称；若需主线 Linux，建议选 Code CLI 或另行确认国产发行版验收 |
| hook 失败/超时/信任 | **D，待证** | **D，待证** | Beta 行为、Windows Git Bash 依赖与超时/失败语义都要实测；不预设 fail-closed |

### 18.5 跨功能、与宿主无关的部分

- **脱敏扫描**：不依赖适配器 hook，凡是所选 OS 上 `bm scan`/Studio 可运行就应工作；Linux 仍需验证路径分隔符、大小写敏感、行尾与 git 历史。
- **证据包**：由 bmd 产生，适配器只提供审计数据；Windows+DSH 保持 v1 格式，Linux/Codex/WorkBuddy 用 v2 声明（§22），并披露真正的降级。
- **2FA/TOTP/lease**：守护进程层面的密码学原语与一次性租约语义不改；新适配器只替换“如何把 ask 变成宿主可执行的前置阻断/重试”。
- **浏览器深度检查**：CDP 通道是守护进程能力，不随 Codex/WorkBuddy hook 自动获得；无 CDP 时全部按“参数级 + 事后告警”降级，不能写成已完全拦截。

---

## 19. Linux 平台设计（目标；支持范围待 `OPEN-P2-1` 确认）

### 19.1 发行版、版本与架构

- **不在计划中自行宣布支持列表**。建议的最低验收基线见 §27：Ubuntu 24.04 LTS x86_64 + Debian 13 x86_64（systemd + 可用的 Secret Service/GNOME Keyring 或同级实现），CI 的 `ubuntu-24.04` 只作为构建/测试环境，不等于对所有 Ubuntu/Debian 派生版的支持承诺。最终 Tier 1/2、桌面/无桌面、x86_64/ARM64 以用户确认写入 v0.3.0 为准。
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

## 20. Codex 适配设计（M11 / W15；目标版本待 `OPEN-P2-3`）

### 20.1 事实与不确定项

官方 Codex Hooks 参考（2026-12-16 检索）能确认：有同步 `PreToolUse`、`PermissionRequest`、`PostToolUse` 等事件；有用户/项目/插件/托管层；非托管 hook 要按当前定义哈希经 `/hooks` 审查后才运行；`PreToolUse` 可用 JSON deny 阻断；文档未把 `ask` 列为 `PreToolUse` 支持值；`PostToolUse` 不提供 WorkBuddy 式通用输出替换保证。官方资料还说明 allow 会让请求绕过宿主权限提示。Windows 上社区复现过 shell 包装使 exit code 2 变成 1 的问题。**这些都要用我们钉住的 Codex CLI 版本在隔离环境中复核**；本机版本探测失败，因此本计划不写死 Codex 版本。

### 20.2 集成方式

1. **探测**：W15 首先在隔离环境确定安装来源、`codex --version`、hooks 配置根/feature 开关、插件 manifest 可声明的 hooks/MCP 字段、`/hooks` 信任状态；检测只读、不触发登录/会话。若 CLI 版不支持 hooks，不能默默转成“仅 MCP”。
2. **bundle**（拟议结构，最终以 W15 的版本证据和契约冻结）：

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

## 21. WorkBuddy 适配设计（M12 / W16；形态与版本待 `OPEN-P2-2`）

### 21.1 两种形态分开处理

| | WorkBuddy Desktop | WorkBuddy Code CLI |
|---|---|---|
| 已查到的产品/版本 | 本机 Windows **5.8.3**；启动项/快捷方式目标 `F:\workbuddy\WorkBuddy.exe` | 本机未安装；官方安装文档是 npm 包 `@tencent-ai/codebuddy-code`，命令 `codebuddy`/`cbc`，可装于 Windows/Linux/macOS |
| 配置/插件根 | `%USERPROFILE%\.workbuddy`；`plugins/cache/**`、`installed_plugins.json`、`settings.json`；本轮 `settings.json` 顶层键无 `hooks`（插件可自带 hooks） | 官方文档 `~/.codebuddy`（可用 `CODEBUDDY_CONFIG_DIR` 覆盖）；插件 `codebuddy plugin install`；hooks 为 Beta（文档 v1.16.0+） |
| 已见 hook 证据 | 本机内置插件缓存的 `.codebuddy-plugin/plugin.json` → `hooks/hooks.json`；实际 `PreToolUse` command matcher（如 `Skill`、`A2A...`）及 SessionStart/UserPromptSubmit/SubagentStop | 官方 Hook/插件参考：PreToolUse 的 `allow/deny/ask`、`modifiedInput`、PostToolUse 的 `updatedToolOutput`、MCP、多事件；`plugin.json` 可含 `hooks`、`mcpServers` |
| 安装 | 第三方本地插件/开发者安装与信任没有已找到的官方 CLI 步骤；**待隔离验证**，不得把手工改 `installed_plugins.json` 当正式方案 | 文档有 CLI 插件安装/启用/卸载；仍需验证本地开发插件如何经受支持方式装入隔离 profile |
| Linux | 官方桌面端安装指南只列统信 UOS / 银河麒麟 V10 x86_64/ARM64；其他发行版可下载 `.deb` 不等于受支持承诺 | 官方安装指南支持 Linux（x86_64/arm64 原生二进制 Beta；npm 包也可）；发行版具体版本待用户确认 |

**`AdapterId='workbuddy'` 是适配器族 id，不等于单一宿主。** 每个产物/探测结果必须在 `surface` 中写清 `desktop` 或 `code-cli`（以及版本）；`PlatformInfo`/证据/能力报告不能把一个 surface 的结论复制给另一个。如果用户只确认 Desktop，则 M12 的 Linux 验收只在用户接受的官方发行版范围进行，或者明确记录 Linux WorkBuddy 尚不支持；若选 Code CLI，则 Linux 主线用该 surface。

### 21.2 适配方案

- 复用 W15 的 `adapters/kit` 与共享 stdio MCP 桥（或若用户把 WorkBuddy 排在前面，则由 W16 先实现独立库、W15 复用同一契约）；不复制出第二套策略求值器。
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

### 23.5 WorkBuddy（W16 / M12，形态按 `OPEN-P2-2`）

- **AC-P2-WB-1（surface 探测）**：`workbuddy` 报告能区分 Desktop 与 Code CLI，记录版本/配置根/插件/钩子位置；桌面 5.8.3 与 CLI 的结论互不沿用；只读、不写 live 目录；未知/未安装返回明确 unknown。
- **AC-P2-WB-2（受支持安装/卸载）**：对每个声明支持的 surface，在隔离 profile/home（或一次性测试用户/VM）走该 surface 被认可的安装路径：生成确定性无密钥 bundle，可审阅计划、备份/回滚、幂等、启用后验证 hook 实际注册并收到至少一次事件、卸载后不再加载；不修改 live profile。Desktop 第三方插件若无受支持安装方式则记 blocked，不用未文档化的私有改写冒充完成。
- **AC-P2-WB-3（PreToolUse 阻断）**：在所选真实 surface 版本上，至少一个结构化工具与一个 shell/MCP 工具被规则命中时被拒绝并回传 ruleId；bmd 审计出现 decision；`pass` 无决策不输出 allow 绕过原生审批；Windows Git Bash/Node 路径/含空格路径实测（如选 Windows），Linux 默认 shell 实测（如选 Linux CLI）。
- **AC-P2-WB-4（审批/2FA 语义）**：高风险 BM `ask` 通过统一挑战+同摘要一次 lease 实现，原生 `ask` 只作普通确认可选项且不冒充 TOTP；批准→一次执行、复用/篡改拒绝、未批/过期阻断；宿主 ask 语法和真正行为以钉住版本为准。
- **AC-P2-WB-5（输出处理与 vault）**：只有实际版本验证 `PostToolUse.updatedToolOutput` 生效时才启用结果脱敏/明文读取；验证测试证明模型收到脱敏结果、原文件/副作用无回滚承诺被写明；未验证时默认只保留 `secret.use` 注入与 `list`，明文 `secret.read` 禁用。MCP 服务在所选 surface 加载并走到 bmd，bundle/配置无凭据。
- **AC-P2-WB-6（降级边界）**：在目标版本实测中断/hook 超时/错误/信任后的真实行为；无法停轮次就只阻断当前工具并告警，fail-open 写 capability/证据/UI；产物 DETAIL、doctor、§18 矩阵一致。
- **AC-P2-WB-7（所选 Linux 形态）**：若目标含 Desktop Linux，只在用户接受的 UOS/麒麟等发行版+架构做真实安装/拦截/卸载，CI 模拟不代替；若目标为 WorkBuddy Code CLI，在用户选定 Linux 发行版完成安装→E2E→卸载。未选/无测试环境的 OS×surface 不列入支持承诺。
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

> 当前状态全部 ⬜ 未开始/规划中。M11 与 M12 的先后可由用户在 `OPEN-P2-4` 指定；下表默认 Codex 先、WorkBuddy 后（建议理由见 §27）。M8 的契约合入以用户回答 `OPEN-P2-*` 为前提。任何里程碑未过出口，不进入下一阶段“已验收”阶段；可并行做只读 spike。

| 里程碑 | 工作流 | 依赖 | 交付/出口 | 不包含/门禁 |
|---|---|---|---|---|
| **M8 契约与平台抽象** | W10 | 用户确认 §27 的阻塞项；v1 基线 | AdapterId/能力报告/SPI v2/platform provider/证据 v2 类型/VERSION 决策落地；契约测试；**AC-P2-C-1…5**；v1 527 baseline 不退化 | 不实现 Linux 业务/适配器；契约先于 W11–W17 功能改动 |
| **M9 Linux 运行基座** | W11 | M8 | XDG/权限、bmd/Studio/CLI 本地启动、Host/Origin、浏览器打开、Linux 安装/卸载/systemd user/XDG 自启、doctor、双 OS CI 起步；**AC-P2-LX-1…8** | 不是“六功能均完成”；选定的发行版上跑真实 process/service |
| **M10 Linux 凭据与功能适配** | W12、W13、W14（可并行） | M8；W11 的路径/安装集成（联调用） | Secret Service KEK/fail-closed/file-degraded、guard POSIX/allowlist、`/proc`/清单/终止、net/CDP、scan 的 Linux 功能与测试；**AC-P2-KEK-1…5、FS-1…2、PROC-1…2、APP-1…2、NET-1、SCAN-1…2** | 不改 policy 纯函数；不将 Windows E2E 当 Linux；M10 通过后 Linux+DSH 仍需 M13 总出口才可对外称已交付 |
| **M11 Codex 适配** | W15（含 `adapters/kit`） | M10（完整功能依赖）、M8；`OPEN-P2-3/4` | kit + Codex bundle/探测/安装验证/MCP/真实隔离 E2E/Win+Linux；**AC-P2-CDX-1…8** | hook 语义不可用则明确降级/禁用；不修改 live profile；版本未证实不算完成 |
| **M12 WorkBuddy 适配** | W16 | M11 的 kit（若先做 WorkBuddy 则交换顺序/复用契约）、M10、`OPEN-P2-2` | 选定 surface/version 的插件 bundle、受支持安装/信任/卸载、hook/MCP/输出/审批/隔离 E2E、Linux 形态（若选）；**AC-P2-WB-1…8** | 不用未文档化改法充数；Desktop 5.8.3 与 CLI 不共用未验证结论；受阻则停在 blocked 并回报 |
| **M13 二阶段硬化与交付** | W17 | M8–M12 的必需证据 | 多目标 CLI/Studio 集成、证据 v2/兼容、迁移/回滚、安全红队、性能复测、双 OS CI、文档收口、总体验收；**AC-P2-EV-1…3、MIG-1…2、RT-1、PERF-1、CI-1、DOC-1、DEL-1** | W9/M2.6 仍可选未开始；macOS/Claude Code 不在出口；总报告由 W0 出，不由功能流自封 |

**顺序理由**：先固定类型/版本与配置语义，否则新适配器会把 DSH 专用形状复制一遍；Linux 先跑通路径/权限/启动/服务，才能让凭据、进程和适配器 E2E 有可信的宿主；两个外部适配器都依赖共享 kit 和已可用的 Linux/Windows 平台语义，故放在 Linux 功能之后；证据 v2、红队和性能必须在所有实现定稿后统一验收，避免旧声明被后来的事实推翻。若用户要并行，只在 M8 后让 W11/W12/W13 的互不重叠目录并行；W15/W16 最多并行做只读/spike，共享 kit/安装集成文件不得同时写。

---

## 25. 二阶段测试策略与性能口径

### 25.1 分层

| 层 | 测什么 | 约束/工具 |
|---|---|---|
| 纯函数/契约 | `core` 类型与 capability 模型、策略/guard/URL/scan、v1↔v2 evidence schema、AdapterV2 契约 | vitest + `tsc -b`；所有 OS 都能跑，不真实触网/写凭据 |
| OS provider 单测/集成 | `HostPaths` 权限与 symlink、`/proc` 解析/采样、进程终止（无害进程）、desktop/package 清单、systemd unit 生成、浏览器 opener | Linux 与 Windows 各跑自己的；fake/临时目录 + 至少一项真实内核/proc 进程验证；不模拟掉全部真实依赖 |
| 宿主协议 fixture | Codex/WorkBuddy/DSH hook 的 stdin JSON/输出/退出码/超时/错误、工具命名、JSON 转义、Windows Git Bash/PowerShell 差异 | 版本化 golden fixtures；假 host 驱动器；fixture 必须标明采集版本/来源，不用“文档猜测”伪装真实 |
| 真实宿主隔离 E2E | 安装→信任→真实工具调用→拦截/审批/审计→证据→卸载 | 独立 home/profile/一次性用户或 VM；合成凭据或本地 mock provider；不读 live profile/不写真实凭据；每个声明支持的 surface×OS 至少一组，CI 不承载私有二进制 |
| 红队/回归 | §23.6 新清单 + v1 回归 | `tests/redteam/**`、`tests/compat/**`；未验证=未验证；不夸称 |
| 性能 | §25.4 | `scripts/bench.mjs` + Linux/宿主专用测量脚本；保留原始输出/环境/版本 |

### 25.2 CI 建议矩阵

| Job | 环境（建议） | 必须内容 |
|---|---|---|
| `verify` 双矩阵 | `windows-latest`、`ubuntu-24.04`，Node 24、pnpm 10.34.10（锁定版本） | `pnpm install --frozen-lockfile` + `pnpm verify`（现有 `npm run verify` 等价）；OS 专属测试按平台运行，不许把新增必需用例整组 skip；记录 skip 数/原因 |
| Linux 系统 smoke | `ubuntu-24.04`（普通 runner 可能无 systemd user/Secret Service） | 可在无桌面环境跑的 XDG/权限/`/proc`/无害终止/scan/install unit 渲染测试；真实 systemd/keyring 若 runner 不具备，放到带桌面会话的 Linux 验收 VM，报告中明确“CI 未覆盖、另处实测” |
| Windows smoke | `windows-latest` | PowerShell/DPAPI 往返（临时随机测试 KEK）、Startup 目录临时覆盖、v1 DSH 回归、路径/8.3 用例；不触碰真实 Startup/DPAPI 用户数据目录 |
| 可选真实宿主 | 自托管/手动机：Windows Codex、Linux Codex、Windows WorkBuddy Desktop、Linux WorkBuddy 候选 | `BM_REAL_CODEX=1`/`BM_REAL_WORKBUDDY=1`，显式临时 home/profile；不设为默认，不注入真实凭据；不下载/登录私有产品来“凑绿” |

CI 的目标是 Windows 与 Linux **两个必需环境**，不是只有现有 Linux 单作业；新增 workflow 应保留 v1 tag 的本地/CI 回归能力。外部产品/网络故障不能成为静默跳过必需测试的理由。

### 25.3 不写真实凭据与隔离规则

- 所有测试密码、token、TOTP seed、Ed25519 密钥、DPAPI/Secret Service 值均为即时生成的假值/一次性测试值；只在临时目录/内存中存在；不复制用户 `.env`、`.codex`、`.workbuddy` 的真实会话、凭据或 live profile 到测试。
- 真实 Codex/WorkBuddy 验收优先使用 **本地 mock model/provider + 临时 home/profile + 合成凭据**；不得把用户账号、真实 API key、已有登录态作为测试前提。若某个产物/宿主无法在不使用真实登录的情况下驱动，则该能力保持“未验证”或由用户另行明确授权的非自动化验收，不能写进自动通过的 AC。
- 宿主 profile 隔离：DSH 已有 `--dsh-home`/测试 profile 经验，继续只建临时/一次性 profile；Codex 用临时 `CODEX_HOME`（或等价环境/用户）；WorkBuddy 必须先在 W16 找到隔离 root/一次性 OS 用户/VM 的方式，再跑真实测试；任何情况下不写用户 live `%USERPROFILE%\.workbuddy`、`~/.codebuddy`、live DSH `web`。
- KEK 注入 fake：`createMemoryKekProvider`/文件临时 fake/受控 Secret Service mock；真实 Secret Service 集成用临时 session/D-Bus 的合成条目。DPAPI 只在 Windows runner 用临时随机 32B 测试值做 Protect/Unprotect；不在 Linux/CI 调 DPAPI。
- 真实凭据扫描：对生成的 bundle/日志/证据/测试临时目录运行金丝雀检查，0 命中；CI secret 配置为空是默认状态。

### 25.4 性能口径

1. **策略热路径**：1000 规则、100 并发判定的纯求值 p95 **<5ms**，Windows/Linux 分别记录；不得用 OS 特性绕过纯函数。DSH hook 端到端附加延迟在 Windows 与 Linux 各自测，**不能把 v1 Windows 的 15ms 预算直接宣布为 Linux/新宿主结果**。
2. **守护进程**：Windows 用既有口径；Linux 用足以复现的 RSS（并注明采样工具/时点）记录，预算仍以 <150MB 为目标、冷启动 <1.5s 为目标；只写实际值。若 Linux RSS 与 Windows WorkingSet 不可直接比较，在表中说明。
3. **扫描**：Linux 10 万行 <60s、内存 <500MB、可中断；包括 git 历史流式路径的单独计时。
4. **Codex/WorkBuddy 同步 hook**：每个调用会冷启动 Node helper，**不能套用 DSH 的 <15ms 附加预算**；W15/W16 必须记录完整 wall-time 分布（中位/p95/p99，含进程启动、快照验签、求值、JSON 输出/必要时审计排队）、宿主超时设置与余量、临时目录/CPU/内存环境。建议在实现稳定的首轮基准上冻结门槛（须在验收前写入本文件，不得事后挑数字）；硬性要求是：不能因超时造成未记录的 fail-open，超时/错误数量必须可审计，实测值写入 `docs/PERFORMANCE.md`（W17）。若冷启动过慢，可在后续作为优化项评估常驻 helper，但必须保留同用户安全边界且不新增未鉴权端口。
5. 所有门槛以“在选定硬件/OS/版本上可复现的命令+原始读数”作为证据；CI 阈值卡与人工验收环境信息一起保存。性能测试失败先报 FAIL，不用“本地更快”的口头结论覆盖。

---

## 26. 二阶段风险登记册（新增）

| # | 风险 | 影响 | 概率 | 缓解 |
|---|---|---|---|---|
| R12 | Linux 发行版/桌面/systemd/keyring 差异大，CI runner 与真实桌面不一致 | 高 | 高 | 用户选定 Tier；选真实发行版/会话做安装/E2E；CI 只作补充；`doctor` 环境探测与失败关闭；无 systemd/keyring 显式降级 |
| R13 | WorkBuddy Desktop 5.8.3 的第三方插件安装/信任/hook 行为未文档化，官方 Linux 桌面范围窄 | 高 | 高 | `OPEN-P2-2` 先确认 surface/version；W16 隔离验证，不通就 blocked；把 CLI 与 Desktop 拆开，不凭内置插件推断；必要时把 Linux 主线改为 WorkBuddy Code CLI |
| R14 | Codex hooks 变动、Windows shell exit code 2 问题、信任哈希跳过、cwd 歧义 | 高 | 中高 | 钉住版本/能力探测；JSON deny + pass 不发 allow；隔离真实 E2E；Windows 单独回归；`/hooks` 信任状态进 doctor/证据；未验证不宣称 |
| R15 | 契约升级破坏 v1/旧消费者/证据包 | 高 | 中 | W10 独立契约先行；additive 类型/接口；v1 golden fixture；新 verifier 双版本；不向 v1 knownGaps 追加 |
| R16 | 外部 hook 失败/超时被宿主放行，或冷启动开销过高 | 高 | 中高 | helper 自身异常 fail-closed 输出 deny；测量 p95/p99 与超时余量；能力等级/证据披露；不宣称宿主级 fail-closed；必要时优化/常驻 helper 但单独立项 |
| R17 | 范围蔓延（macOS、Claude Code、容器、团队同步、商业账号） | 高 | 中 | 本文明确不做；新增需求需用户新决策，不进 M8–M13 |
| R18 | Secret Service 不可用/锁定或同用户可调用被误解为强隔离 | 高 | 中 | fail-closed、显式 file-degraded 披露；文档反复说明同用户边界；doctor 状态细分；不默认明文回退 |
| R19 | 证据 v2 与 v1 双轨造成校验口径漂移或旧包失效 | 高 | 中 | 保留 9 项旧清单与 F-13 校验；v2 新分支；golden 包/跨版本测试；W17 才冻结新 gap id；总报告列清 |
| R20 | 仅靠 CI/假宿主就宣称真实宿主支持 | 高 | 中 | 每 surface 真实隔离 E2E 列入 AC；无法无凭据驱动则未验证；PERFORMANCE/TESTER 文档区分模拟与真实；W17 拒绝无证据的完成声明 |

---

## 27. 二阶段决策、版本与待确认问题

### 27.1 拟议的架构决策（二阶段规划稿；用户确认范围后冻结）

| ID | 拟议决定 | 理由/影响 |
|---|---|---|
| D-8（P2） | 二阶段只做 Windows+Linux 与 DSH+Codex+WorkBuddy（形态/版本待确认）；macOS、Claude Code、容器/团队不做 | 延续 v1 边界、控制范围；Claude Code 仅保留占位 ID |
| D-9（P2） | 平台差异收敛到 `packages/platform` provider；策略纯函数不变；新适配器共用 `packages/adapters/kit`；不重写已验收 DSH 运行时 | 防止复制 Windows 假设；保证 v1 不被大改 |
| D-10（P2） | Linux KEK 用 Secret Service，不可用默认 fail-closed；`file-degraded` 仅显式 opt-in 且进声明 | 符合 D-4 精神；避免静默把主密钥明文落盘 |
| D-11（P2） | Linux 自启：systemd `--user` 优先，XDG autostart 兜底；无系统级/ root 服务；可选 linger 仅文档说明 | 每用户权限、最小惊讶；不需要 sudo；适用于桌面会话 |
| D-12（P2） | 证据格式 `formatVersion:2` 并行；v1 9 项及 v1 verifier 语义冻结，W17 新 verifier 同时支持 v1/v2；不向旧包回填新洞 | 修复 F-13 的兼容教训；不同能力集不能共用一套必填空洞 |
| D-13（P2） | capability 是“被测版本/surface 的等级+证据”，不是布尔功能表；未知不自动变成支持 | 避免只凭 MCP/文档宣称具备拦截/审批能力 |
| D-14（P2） | 外部宿主 hook：`pass` 不发 allow（不绕过原生审批），deny 用 JSON；不输出不支持的 ask/字段；无法停轮次/改输出就降级并披露 | 保留宿主保护，避免把 hook 的有限语义包装成全防护 |
| D-15（P2） | WorkBuddy Desktop 与 WorkBuddy Code CLI 是两个 surface，同一 `AdapterId` 下分别探测、分别验收；不互相推断能力 | 本机 5.8.3 与官方 CLI 根/安装/架构证据不同 |
| D-16（P2） | 测试不依赖真实凭据；真实宿主 E2E 只在隔离临时 home/profile/一次性用户/VM 中跑；CI 不因无私有宿主而假绿 | 保护用户 live profile/账号；诚实标注未验证 |

### 27.2 仍待用户确认的问题（`OPEN-P2-*`，冻结前必须回答）

1. **`OPEN-P2-1` Linux 发行版 / 版本 / 架构 / 桌面形态**：请确认 Tier 1 名单。**推荐（仅建议）**：Ubuntu 24.04 LTS x86_64 + Debian 13 x86_64 为最初两个 systemd 桌面环境，GNOME/KDE 任一有可解锁 Secret Service；x86_64 优先，ARM64 后可加。CI 的 `ubuntu-24.04` 只是构建环境。是否接受此范围？是否必须支持统信 UOS/麒麟？（若必须，请给版本/架构/可获得测试环境。）
2. **`OPEN-P2-2` WorkBuddy 形态 / 版本**：要适配 **(A)** 本机 Desktop 5.8.3（Windows；Linux 仅官方 UOS/麒麟，需另确认），**(B)** WorkBuddy Code CLI（`@tencent-ai/codebuddy-code`/`codebuddy`，可做 Linux+Windows 主线，Beta hooks 要按版本验证），还是 **(C)** 两者都纳入？**推荐（仅建议）**：Windows Desktop 5.8.3 + Linux/Windows WorkBuddy Code CLI，分开验收；若只能选一个且要 Linux 主线，建议先做 Code CLI。请同时给出允许的版本钉住范围与是否接受 Beta hook 限制。
3. **`OPEN-P2-3` Codex 形态 / 版本 / 优先级**：以 Codex CLI 为准还是也包含 Desktop/IDE？请给可安装/可测试的版本或来源（本机二进制 `--version` 返回 `0xC0000005`，版本未确认）。**推荐**：先钉住一个 Codex CLI 稳定版，Windows+Linux；通过后再考虑 Desktop/IDE。是否接受“先 Codex（M11）后 WorkBuddy（M12）”？若反过来，只需交换顺序并明确共享 kit 的所有者。
4. **`OPEN-P2-4` 是否接受降级**：是否接受 §18 的以下默认降级（必须由 UI/doctor/证据显式说明）：(a) Codex/WorkBuddy 若无法停整轮，只阻断当前工具+高危告警；(b) Codex 默认禁用明文 `secret.read`，只留注入；(c) 外部 hook 失败/超时/未信任可能 fail-open，不承诺 fail-closed；(d) Linux 不提供 signer，只 exe/name/hash；(e) 无解锁 Secret Service 时 vault 不可用，`file-degraded` 仅显式 opt-in；(f) WorkBuddy Desktop 在非官方 Linux 发行版不支持。**推荐**：接受并在 UI/证据披露，(c)(f) 若不能接受须改目标/增加更强隔离/环境，不可假装解决；如只接受部分请逐条说明。
5. **`OPEN-P2-5` 测试环境/权限**：是否可提供一次性 Windows/Linux 测试用户或 VM 用于真实宿主/自启验证（不触碰 live profile，不使用真实凭据；Codex/WorkBuddy 用本地 mock provider/合成凭据）？如果不能提供，哪些真实宿主验收应降为“仅契约 fixture、保持未验证”，并是否接受因此 M11/M12 无法按完整支持验收？**推荐**：允许隔离测试环境，禁止把 live profile 当测试场。
6. **`OPEN-P2-6` 上游版本策略**：是否接受“钉住经实测的一个版本集合 + 升级必须重跑 capability/E2E；不承诺广泛 semver 范围”？**推荐**：是；先在 v0.3.0 冻结，后续按证据扩范围。若用户要求支持多个大版本，需要在 M8 前扩大适配器矩阵/测试成本。

> **冻结规则**：收到上述回答前，v0.3 保持“规划稿”。回答可写“接受推荐项”或逐条选择；收到后 W0 会记录新的 `DEC-*`、写入 v0.3.0 冻结版本并启动 W10。不得把本文的“推荐”当作已获用户同意。

---

## 28. 迁移与兼容约束（v1 不可破坏）

1. **Windows+DSH 是已验收基线**：路径 `%LOCALAPPDATA%\BoundaryManager`、DPAPI KEK、DSH 0.3.0-rc.1 bundle/DETAIL、`PROTOCOL_VERSION=1` 现有 API、审计库/哈希链、vault 密文/AAD、v1 配置（`version:1`）与旧命令行为保持不变。升级安装后 v1 配置无需重写；新平台 provider 必须对 Windows 走等价路径。
2. **不重写 v1 冻结层来“整理”**：`AdapterId` 仅扩展；旧导出/能力字段保留；DSH 生成器/plugin runtime 不为了复用 kit 全部迁移；新适配器通过 additive 契约。若某处必须改既有语义，W10 先出 ADR、版本号/迁移/回滚与测试；不能默默改。
3. **证据**：旧 v1 9 项包可被新 verifier 验证并保持同样失败规则；v1 导出默认不变；v2 仅用于新 OS/适配器（或显式 opt-in），不要求旧 verifier 读新包。新验证器不能缺省把新空洞加进 v1 必填清单。
4. **配置/数据升级**：新字段 additive、可缺省；新表/列先备份后迁移，读取旧记录默认值；数据目录在默认 Linux 是新布局，Windows 不变；旧 Linux pre-support 路径不视为已支持数据。Windows→Linux 不自动复制/重写路径规则；导入校验应给可操作错误。
5. **回滚**：功能会话必须记录安装备份/回滚；v2 新字段写入后旧二进制是否可读要明确，不能保证时写明“回滚需先恢复备份”。tag `m7` 和 v1 已验收代码保留不动；W9/M2.6 仍未开始且不属于二阶段完成条件；总验收报告仍待 W0 产出，本稿不替代。

---

## 附录 A：规则示例（配置片段）

```yaml
# config.yaml（Studio 只是它的图形编辑器）
version: 1
profile: work
guard:
  defaults: { unmatched: allow, degraded: deny }
  rules:
    - path: "D:/客户数据"
      level: 0
      response: { read: interrupt, write: interrupt, exec: interrupt }
      note: "客户生产数据，任何访问都终止任务"
    - path: "D:/work/project-a"
      level: 6
      exceptions:
        - path: "D:/work/project-a/docs"
          level: 4
        - path: "D:/work/project-a/.env*"
          level: 0
    - path: "D:/work/project-a/scripts"
      level: 5
      note: "能读能跑不能改"
  # DEC-6：e 位只认这张登记表；未登记的走额外授权
  execAllowlist:
    - { rule: "D:/work/project-a/scripts", exe: "C:/Program Files/nodejs/node.exe", note: "构建脚本" }
    - { rule: "D:/work/project-a/scripts", exe: "D:/work/project-a/scripts/release.ps1", note: "已审计发布脚本" }
evidence:
  auditAll: true
  signWithDeviceKey: true
  includeDeclarations: true
  retentionDays: 180
network:
  mode: blacklist
  rules:
    - { pattern: "*.internal.corp", mode: block, note: "内网" }
    - { pattern: "https://api.stripe.com/v1/charges", mode: block, kind: path }
  payment: { sensitivity: medium, action: ask }
apps:
  blocked:
    - { matchBy: exe, value: "wechat.exe", blockBackground: true }
  allowHumanLaunch: true
vault:
  defaultMode: inject
  readMode: { require2fa: true, ttlSeconds: 30 }
twoFactor:
  method: totp
  triggers: [release.publish, auth.login, secret.read, guard.level0.write, net.payment]
scan:
  ruleset: builtin@1
  mode: blacklist
  exclude: [ { path: "**/node_modules/**", reason: "第三方依赖" } ]
```

## 附录 B：术语与命名

| 名称 | 含义 |
|---|---|
| **Boundary Manager / 边界管理器** | 产品名 |
| `bm` | CLI 命令 |
| `bmd` | 本地守护进程（boundary manager daemon） |
| **Shield** | 注入到 AI 工作站里的运行时插件（生成产物的核心） |
| **Studio** | 本地生成器网页 |
| **Vault** | 加密库 |
| **Lease** | 2FA 通过后签发的一次性授权凭证 |
| **Snapshot** | 下发给插件的签名策略快照 |
| **Canary / 金丝雀** | 用于探测泄漏的假凭证 |
| **NormalizedAction** | 跨平台统一的动作描述 |

---

*v1 基线为 v0.2 决策闭环稿，M0–M7 已验收（证据见 `docs/PROGRESS.md`）。本文件 v0.3 是 2026-12-16 的二阶段规划稿：Linux + Codex + WorkBuddy，待 §27 `OPEN-P2-*` 确认后才冻结，尚未实现或验收；v1 既有结论与历史不因此改写。*
