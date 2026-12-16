# Boundary Manager 项目计划书 · 第一阶段（v1 已验收基线）

> 版本 **v0.2（已验收基线；2026-12-16 从合并稿拆出并同步 §9.4 F-13 校正）** · 原决策日期 2026-12-14
> 本文件只覆盖 **v1：Windows + DSH 的 M0–M7**，是已验收历史需求/验收标准基线；保留 §0–§14 与附录 A/B 的原章节号和 7 项 DEC。除已记录的 §9.4 口径校正外，不把二阶段内容回写进本文件。
> **二阶段（Linux + Codex + WorkBuddy）见 [`PROJECT-PLAN-PHASE2.md`](PROJECT-PLAN-PHASE2.md) v0.3.0（M8 已验收，仅契约层；M9–M13 未开始，整体未完成）**；两份分开是为了避免单文件过大导致 Typora 卡顿。总入口和阅读规则见 [`PROJECT-PLAN.md`](PROJECT-PLAN.md)。
> 变更方式：任何架构级改动先在对应阶段计划改并经评审，再开分支实现（见 §10.2）。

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

**二阶段阅读导航**：本文件不包含 §15–§28；请直接打开 [`PROJECT-PLAN-PHASE2.md`](PROJECT-PLAN-PHASE2.md)（v0.3.0 已冻结；M8 已验收，M9–M13 未开始，整体未完成）。该分册包含二阶段调研基线、架构契约、能力矩阵、设计、安全、AC-P2、M8–M13、风险、DEC-P2 与迁移；记号 `AC-P2-*` 在取得证据前一律是目标，不是已完成声明。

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

> **v0.3 / F-13 口径校正（2026-12-16）**：下表以 `packages/evidence/src/declaration.ts` 的 `KNOWN_GAPS`（9 项）为权威来源，逐项对齐 id、实际缓解与残余风险；不再保留 v0.2 中未实现的缓解承诺。该表是 v1 Windows + DSH 证据包的披露口径；二阶段新增的平台/适配器空洞另见 [`PROJECT-PLAN-PHASE2.md`](PROJECT-PLAN-PHASE2.md) §22，不把它们倒灌进 v1 证据包的必需清单。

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
├─ docs/                      # PROJECT-PLAN*.md、WORKSTREAMS.md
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

> **v0.3 注**：二阶段把“Codex / WorkBuddy 适配”和“Linux”从本条路线移入 [`PROJECT-PLAN-PHASE2.md`](PROJECT-PLAN-PHASE2.md) 的 §15–§28 / M8–M13 规划；Claude Code、macOS、团队协同、容器/VM 高级宿主仍留在后续，不在本轮。v1 的 M0–M7 历史不变。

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

*本文件是 v1 阶段分册（原 v0.2 决策闭环稿；§9.4 已同步 F-13 校正），M0–M7 已验收（证据见 `docs/PROGRESS.md`）。二阶段 v0.3.0 已拆到 [`PROJECT-PLAN-PHASE2.md`](PROJECT-PLAN-PHASE2.md)，M8 契约层已验收、其余尚未完成；v1 既有结论与历史不因此改写。*
