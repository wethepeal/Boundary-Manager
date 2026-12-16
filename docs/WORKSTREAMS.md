# 阶段性功能开发的约束表（Workstreams）

> 配套：`docs/PROJECT-PLAN.md`（总入口）→ `docs/PROJECT-PLAN-PHASE1.md`（v1 需求/AC 唯一来源）/ `docs/PROJECT-PLAN-PHASE2.md`（二阶段需求/AC 唯一来源）· `AGENTS.md`（仓库级会话须知）
> 目的：把每个功能大类交给一个独立会话，用「目录所有权 + 冻结契约 + 追加式扩展点」避免互相修改。
> 状态：v1（M0–M7）已全部验收；二阶段（v0.3.0，Linux + Codex + WorkBuddy）范围已由用户确认并冻结（DEC-P2-1…6）；**M8/W10 ✅ 已验收（2026-12-17，契约层），M9–M13 / W11–W17 尚未开工、未验收；下一棒 W11**。v1 的 §1–§8、W1–W9 约束仍有效；二阶段额外规则、ownership、启动卡见 §10 起。

---

## 1. 怎么用

1. 新会话的**第一件事**：读 `AGENTS.md` → 本文件 §2–§5 → 你的启动卡（§6）。
2. 回复的**第一句**声明身份与范围，例如：「我是 W2（生成器 + DSH 适配 + 守卫目录），做 M2。」
3. **只写自己的「独占目录」**。需要改冻结文件或跨流改动时不要动手，在最终汇报里写「契约变更请求」。
4. 结束前跑 `npm run verify`（本机说明见 `AGENTS.md`）**并 commit**（不要留未提交改动），按 §7 的格式汇报。

---

## 2. 冻结层（所有功能会话只读）

| 冻结项 | 内容 | 谁能改 |
|---|---|---|
| `packages/core/**` | 跨包契约：`NormalizedAction`、`Decision`、`PolicySnapshot`、`Evaluation`、`RuleModule`、`AuditEvent`、`PlatformInfo`、`Evidence*`、版本常量 | W0 / lead 会话 |
| `packages/adapters/sdk/src/index.ts` | `Adapter` SPI（当前只有 `detect` / `normalize`；`generate` / `install` 由 W2 在 M2 回填后再冻结） | W0 / lead 会话 |
| 根配置：`package.json`、`pnpm-workspace.yaml`、`tsconfig.base.json`、`tsconfig.json`、`vitest.config.ts`、`.npmrc`、`.gitattributes`、`.prettierrc.json`、`.prettierignore`、`.gitignore` | 工程底座 | W0 |
| `.github/workflows/**` | CI 门禁 | W0 |
| `docs/PROJECT-PLAN*.md`、`docs/WORKSTREAMS.md`、`AGENTS.md`、`README.md` | 计划、分工与说明 | W0（可提议，不直接写） |
| `pnpm-lock.yaml` | 依赖锁 | 仅由 `pnpm install` 产生；依赖版本升级走 W0 |
| `apps/cli/src/index.ts`、`apps/cli/package.json`、`apps/cli/tsconfig.json` | CLI 壳（入口、参数分发） | W0 |
| `apps/studio/src/shared/**`（W2 建立后） | Studio 主题与公共组件 | W2（其他流只读） |

**契约变更流程**：功能会话在汇报里写清「改哪个文件 / 哪一行 / 为什么 / 影响谁」→ 用户或 W0 会话落地 → 破坏性变更时 `PROTOCOL_VERSION + 1` 并在计划书记录 → 通知受影响的流。

---

## 3. 追加式共享文件（只允许在末尾追加）

| 文件 | 允许追加什么 | 谁追加 | 何时存在 |
|---|---|---|---|
| `apps/cli/src/commands/index.ts` | 末尾追加一条命令的 `import` 与 `commands.push(...)` | 各功能流 | M0（已存在；W1 已追加 audit/evidence） |
| `packages/policy/src/rules/index.ts` | 末尾追加一个 `RuleModule` 导入与登记 | 提供规则类型的流：W2 / W3 / W4 | W1（M1）建立 |
| `packages/daemon/src/modules.ts` | 末尾追加一个 `DaemonModule` 导入与登记 | 提供守护进程能力的流：W3 / W4 / W5 / W6 | W1（M1）建立 |
| `apps/studio/src/features/index.ts` | 末尾追加一个功能页注册 | 各功能流 | W2（M2）建立 |

规则：**不改已有行、不重排、不删除**。一次追加超过 3 行，或需要改文件头部的接口定义，视为契约变更。
文件尚未建立时，先在汇报里写「依赖 Wx 建立扩展点」，不要自己新建同名文件。

---

## 4. 工作流总表（约束表）

> 通用禁令（下表不再重复）：不得触碰冻结层、不得写其他流的独占目录、不得实现本流里程碑以外的功能。

| 代号 | 会话主题 | 计划书章节 | 里程碑 | 独占目录（可写） | 交付物与出口验收 | 前置依赖 |
|---|---|---|---|---|---|---|
| **W0** | 契约与工程底座 | §4.3、§5、§10 | M0 ✅ 已完成 | `packages/core/**`、`packages/adapters/sdk/**`、根配置、`.github/**`、`docs/**`、`AGENTS.md`、`README.md`、`apps/cli/src/index.ts`、`apps/cli/src/commands/index.ts` | core 契约类型、monorepo、构建/测试/格式门禁、`bm` 壳。后续只处理契约变更与基础设施 | — |
| **W1** | 策略内核 + 审计链 + 守护进程宿主 + 证据包 | §4.1、§5.2–§5.5、§6.7（含 6.7.1）、§8、§9.2 | M1 | `packages/policy/**`、`packages/evidence/**`、`packages/daemon/**`、`apps/cli/src/commands/audit.ts`、`apps/cli/src/commands/evidence.ts` | 规则引擎 `evaluate`、规则注册表、快照签发/验签、默认与降级语义；`bmd` 宿主（发现文件、127.0.0.1 随机端口、启动令牌、路由、`DaemonModule` 接口、`modules.ts`）；SQLite 审计 + 哈希链 + 锚点；`bm audit`、`bm evidence export/verify`。出口：规则单测 ≥50 例、篡改定位、**AC-AU-1/2、AC-EV-1…5**、判定 p95 < 5ms（1000 规则 bench） | W0 |
| **W2** | 生成器 + DSH 适配 + 守卫目录 | §3.2、§3.3、§5.4、§6.1、§6.7、§7.1 | M2 | `packages/guard/**`、`packages/adapters/dsh/**`、`templates/**`、`apps/studio/**`、`apps/cli/src/commands/build.ts`；追加式：`commands/index.ts`、`policy/src/rules/index.ts`（建立）、`studio/src/features/index.ts`（建立） | guard 规则模块（7 级 rwe、`ExecAllowlist` 登记制、路径规范化、最长前缀与例外）；Studio（应用壳 + 功能开关/环境检测/守卫目录树/生成页/产物页）；DSH bundle 模板与生成（幂等、manifest、sha256）；拦截点 `tools/pre-execute`、`ctx.tools.guard`、`fs/*-intent`、`cua/*`、`tools/post-execute`。出口：**AC-G-1/2/4/6/7/8、AC-ST-1…4**；AC-EV-1/4 联调；产物在 DSH 0.3.0-rc.1 上可安装生效 | W0；W1 的 policy/evidence/daemon 接口（UI/模板可与 W1 后半并行） |
| **W8** | 本地启动器与隔离开发环境（插队 M2.5） | §3.1、§4.1、§11 M2.5、AC-L | M2.5 | `scripts/**`、根 `start-bm.cmd`、`apps/studio/server.mjs`、`apps/studio/server/api.mjs`、`apps/studio/README.md`、`apps/cli/src/commands/studio.ts`；追加式：`commands/index.ts`；**预授权**：根 `package.json` 仅 `scripts` 字段、根 `README.md` 开发段落 | `scripts/dev.mjs`（`npm run dev` 冷启动、隔离数据目录、拉起/回收 `bmd` + Studio、自动开浏览器）+ 根 `start-bm.cmd` 双击壳；关闭 F-5（Studio 随机端口 + 一次性 token 入口 + Host/Origin 校验）与 F-6（`bm studio` + README 启动命令）。出口：**AC-L-1…6** 全绿 | W0、W2（已就绪） |
| **W9** | 前端界面打磨（横向，按需多轮） | §3.2、§6.8、§11 M2.6、AC-U | 按需（当前 M2.6） | 表现层：`apps/studio/src/App.tsx`、`src/pages/**`、`src/shared/ui.tsx`、`src/shared/theme.css`、`apps/studio/src/features/<feature>/index.tsx`（仅表现层，且该功能流不在并发修改时）、`apps/studio/index.html`（title/favicon/meta） | 只做视觉/布局/文案调整；出口 **AC-U-1…4**（只动表现层、行为不变、`npm run verify` 全绿、`npm run dev` 实看每页）。不碰 `server/**`、`src/shared/{api,guard-model,studio-feature,types}.ts`、`src/features/index.ts`、`src/main.tsx`、`apps/studio/{package.json,vite.config.ts,tsconfig.json}`、`tests/**`、根配置与其他包 | W2 已交付、W8 启动器可用 |
| **W3** | 网络与浏览器管理 | §6.2、§7.1 | M3 | `packages/net/**`、`apps/studio/src/features/net/**`、`apps/cli/src/commands/net.ts`；追加式：`commands/index.ts`、`policy/src/rules/index.ts`、`daemon/src/modules.ts`、`studio/src/features/index.ts` | URL 规则模块（host/path/regex、黑白名单、规范化）；CDP 桥（可选增强，降级要在 UI 明示）；支付弹窗与异常外发检测；守护进程模块；Studio 页。出口：**AC-N-1…6** 全绿；降级路径可用 | W1、W2 |
| **W4** | 软件禁用 | §6.3 | M4 | `packages/app/**`、`apps/studio/src/features/app/**`、`apps/cli/src/commands/app.ts`；追加式：同 W3 | 软件清单、进程采样（WMI）、命中启停拦截、杀进程、中断联动、App 规则模块、Studio 页。出口：**AC-A-1…5** 全绿；不误杀人类进程 | W1、W2 |
| **W5** | 加密库 + 2FA | §6.4、§6.5 | M5 | `packages/crypto/**`、`packages/vault/**`、`apps/studio/src/features/vault/**`、`apps/cli/src/commands/secret.ts`；追加式：同上 | KEK（Windows DPAPI）+ DEK + AES-256-GCM + AAD；注入式执行（明文不出守护进程）；MCP 工具面（`bm.secret.list/use/read`）；TOTP + challenge/lease（一次性、绑定 intentDigest）；Studio 页。出口：**AC-V-1…6、AC-2-1…5** 全绿 | W1（DaemonModule / MCP 通道）、W2（Studio 壳、bundle 中 MCP 客户端占位） |
| **W6** | 项目脱敏扫描 | §6.6 | M6 | `packages/scan/**`、`apps/studio/src/features/scan/**`、`apps/cli/src/commands/scan.ts`；追加式：同上 | 规则包 v1、熵检测、git 历史流式扫描、等级 L0–L4、JSON/MD/SARIF 报告、黑白名单、`bm scan`、Studio 页。出口：**AC-S-1…6**；10 万行 < 60s | W0；daemon 记录模块依赖 W1 |
| **W7** | 硬化与交付 | §9、§11 M7、§12 | M7 | `scripts/**`、`tests/e2e/**`、`tests/redteam/**`（其余只读，缺陷回给对应流或走契约变更请求） | 安装/卸载/自启、`bm doctor` 完整版、性能优化、红队用例执行与记录、证据包增强（summary 模板、离线审核说明）。出口：红队 80% 被拦或明确记录为已知洞；安装→卸载全流程可复现 | M0–M6 |

---

## 5. 跨流调用规则

1. **只从包声明的公共入口导入**：`@boundary-manager/<pkg>` 或 package.json `exports` 明确声明的子入口（如 `@boundary-manager/net/daemon`）；禁止 `@boundary-manager/core/src/...` 之类 `src` 内部路径。
2. **依赖方向（不得反向，不得新增环）**：

   ```
   core ← 所有包
   core + guard + net + app ← policy          （policy 不依赖 daemon / 文件系统 / 网络）
   core ← evidence
   core ← crypto ← vault
   core ← guard / net / app / scan            （功能包之间互不依赖）
   core + policy + guard + net ← adapters/dsh
   policy、evidence、功能包 ← daemon / cli     （反向禁止）
   ```

3. **依赖已在 M0 预声明**：`policy` 依赖 guard/net/app、`daemon` 依赖全部功能包、`cli` 依赖全部包与 daemon/dsh。因此功能流**不需要**改别人的 `package.json` 就能被集成；如需新依赖，只加在自己的包内并在汇报里列出。**测试里引用其他 workspace 包也必须在自身 `package.json` 声明 `devDependencies`**（hoisted 布局不可依赖偶然解析；CI 会暴露，M3 的 `packages/net` 曾因此失败）。
4. **规则类型**：实现 `RuleModule`（在 `@boundary-manager/core`），在 `packages/policy/src/rules/index.ts` 末尾追加登记。规则模块必须是纯函数。
5. **守护进程能力**：实现 `DaemonModule`（W1 在 `packages/daemon` 导出），在 `packages/daemon/src/modules.ts` 末尾追加登记。模块不得互相 import。
6. **Studio 页面**：放在 `apps/studio/src/features/<feature>/`，通过 `apps/studio/src/features/index.ts` 末尾追加注册；公共组件与主题在 `apps/studio/src/shared/**`（只读）。
7. **CLI 子命令**：实现在 `apps/cli/src/commands/<feature>.ts`，在 `apps/cli/src/commands/index.ts` 末尾追加一项。
8. **不得跨流调用内部文件**；只能调用对方的公共导出。需要的导出不存在 → 契约变更请求。

---

## 6. 会话启动卡（直接复制给新会话）

### W1

```text
你是 Boundary Manager 的 W1 会话：策略内核 + 审计链 + 守护进程宿主 + 证据包（里程碑 M1）。
开工前读：AGENTS.md → docs/WORKSTREAMS.md → docs/PROJECT-PLAN-PHASE1.md 的 §4.1、§5.2–§5.5、§6.7（含 6.7.1）、§8、§9.2、§11 M1。
可写：packages/policy/**、packages/evidence/**、packages/daemon/**、apps/cli/src/commands/audit.ts、apps/cli/src/commands/evidence.ts；追加式：apps/cli/src/commands/index.ts（仅追加）。
其余只读（core、sdk、根配置、CI、docs、其他功能包）。
目标：
1) policy.evaluate：规则引擎 + 规则注册表（RuleModule 来自 @boundary-manager/core）+ 快照签发/验签 + 默认与降级语义；
2) daemon：bmd 宿主（runtime.json 发现文件、127.0.0.1 随机端口、启动令牌、路由、DaemonModule 接口、packages/daemon/src/modules.ts）、SQLite 审计 + 哈希链 + 每日锚点；
3) evidence：bm evidence export/verify（离线验签、重算链、manifest 校验、declaration 必填字段）；
4) 测试：规则单测 ≥50、篡改可定位、AC-AU-1/2、AC-EV-1…5、1000 规则 p95 < 5ms。
不要做：不实现 guard/net/app 的规则模块；不写 Studio/模板/密钥库；不改 core 类型（需要就写契约变更请求）。
完成标准：npm run verify 全绿；汇报含 AC 清单、证据（命令+输出摘要）、契约变更请求、遗留风险。
```

### W2

```text
你是 Boundary Manager 的 W2 会话：生成器 + DSH 适配 + 守卫目录（里程碑 M2）。
开工前读：AGENTS.md → docs/WORKSTREAMS.md → docs/PROGRESS.md §3.1（M1 验收遗留 F-1…F-4）→ docs/PROJECT-PLAN-PHASE1.md 的 §3.2、§3.3、§5.4、§6.1、§6.7、§7.1、§11 M2。
可写：packages/guard/**、packages/adapters/dsh/**、templates/**、apps/studio/**、apps/cli/src/commands/build.ts；追加式：apps/cli/src/commands/index.ts、packages/policy/src/rules/index.ts（W1 已建立，末尾追加）、packages/daemon/src/modules.ts（W1 已建立，末尾追加）、apps/studio/src/features/index.ts（由你建立）。
其余只读（core、sdk、policy/evidence/daemon 的公共接口、根配置、CI、docs、其他功能包）。
已就绪的 W1 公共接口：@boundary-manager/policy（compilePolicy/signSnapshot/verifySnapshot/createPolicyEvaluator/evaluate/ruleModules 注册表）、@boundary-manager/evidence（buildEvidenceBundle/writeEvidenceBundle/verifyEvidenceBundle/verifyEvidenceBundles）、@boundary-manager/daemon（AuditStore/SnapshotService/startDaemon/DaemonModule）。
目标：
1) guard 规则模块：7 级 rwe、ExecAllowlist 登记制（DEC-6）、路径规范化（符号链接/../UNC/8.3/大小写）、最长前缀与例外、RuleModule 实现；
2) Studio（Vite+React 本地网页）：应用壳、环境检测、功能开关、守卫目录树、生成页、产物页；建包时一次性声明对各功能包的依赖；
3) adapter-dsh：工具语义映射（read/write/edit/delete/grep/glob/bash/pwsh/web/cua）、bundle 生成（templates/dsh-bundle、locale/icon/DETAIL、manifest sha256、幂等）、tools/pre-execute、ctx.tools.guard、fs/*-intent、cua/*、tools/post-execute、证据包导出入；
4) 在真实 DSH 0.3.0-rc.1 上实测产物可安装、可生效。
处理遗留：F-3（策略快照验签密钥如何下发到插件且不进入压缩包；见计划书 §9.1 与 §3.3，写清设计与实现）；F-2（证据导出的 sessionId 语义在 UI 写清）；F-1 不阻塞。
出口：AC-G-1/2/4/6/7/8、AC-ST-1…4 全绿；AC-EV-1/4 与 W1 联调；不要实现 M3+ 功能。
完成标准：npm run verify 全绿；已 commit（建议 feat(m2): ...）；汇报含 AC 清单、证据、契约变更请求、遗留风险。
后续增量任务：PROGRESS §3.2 的 P-1（守卫目录页路径直达输入框，AC-G-9）由本流负责；若 W9 正在打磨 guard 页，先补功能再让 W9 在其上打磨，不要同一时间改同一文件。
后续增量任务：PROGRESS §3.2 的 P-2（把 M3 网络规则接入 adapter-dsh 配置/快照编译、Studio Overview/net 页与 Studio→bmd 同步；预授权范围见 P-2 行）由本流负责；`packages/net/**` 只读。
```

### W8

```text
你是 Boundary Manager 的 W8 会话：本地启动器与隔离开发环境（里程碑 M2.5，插在 M2 与 M3 之间）。
开工前读：AGENTS.md → docs/WORKSTREAMS.md → docs/PROGRESS.md §3.1（F-5、F-6）→ docs/PROJECT-PLAN-PHASE1.md 的 §3.1、§4.1、§11 M2.5 与 AC-L。
可写：scripts/**、根 start-bm.cmd、apps/studio/server.mjs、apps/studio/server/api.mjs、apps/studio/README.md、apps/cli/src/commands/studio.ts；追加式：apps/cli/src/commands/index.ts（仅追加 import + push）；预授权修改：根 package.json 仅 scripts（新增 dev/start 等，不改依赖）、根 README.md 的开发段落。
其余只读（core、policy、evidence、daemon、guard、net/app/vault/scan、adapters、apps/studio/src/**、根配置其余字段、CI、docs）。
目标：
1) scripts/dev.mjs：npm run dev 单入口。检查 Node 版本；缺 node_modules 时安装依赖（优先 node .local\pnpm\package\bin\pnpm.cjs，其次 pnpm）；缺构建产物时构建（tsc -b + vite build）；选可用端口；用仓库内隔离数据目录（默认 .local\dev-data，可用 --data-dir 覆盖）；拉起 bmd（已在运行则复用，依据 runtime.json/端口探测）、拉起 Studio；打开浏览器到带一次性 token 的入口；Ctrl+C/异常退出时回收两个子进程；打印清晰的地址、数据目录、停止方式。
2) 根 start-bm.cmd：Windows 双击壳（参照 Z:\AgentPlugins\start-dsh.cmd 的风格，但不要依赖它的路径）。调用 scripts/dev.mjs 或等价逻辑；出错时 pause 并给中文原因；支持参数（--port、--data-dir、--config、--no-open、--rebuild）。
3) Studio 鉴权（关闭 F-5）：默认随机端口（--port 可固定）；启动生成一次性 token，浏览器入口 http://127.0.0.1:<port>/?token=... 校验后设 HttpOnly + SameSite=Strict 签名 cookie；未认证的 /api/* 返回 401；校验 Host（仅 127.0.0.1/localhost）与 Origin；Vite dev middleware 模式与静态构建模式都要可用；更新 apps/studio/test/server-api.test.ts 覆盖 401 / Host / Origin / token 换 cookie。
4) bm studio 命令（关闭 F-6）：启动 Studio（参数转发），从包路径定位仓库根；修正 apps/studio/README.md 里会报错的 pnpm 命令与根 README 开发说明。
5) 设计约束（AC-L-6）：启动器不硬编码功能清单，不因后续功能（W3–W6）增加而需要改脚本；若某功能新增独立进程/端口，由该功能在汇报里提出启动器变更需求。
出口验收：AC-L-1…6（计划书 §11）全绿；实测一次冷启动（无 node_modules/产物）或在报告中说明等价验证；npm run verify 全绿（含 Studio typecheck/build）；已 commit（建议 feat(m2.5): ...）；汇报含 AC 清单、证据、契约变更请求、遗留风险。
```

### W9

```text
你是 Boundary Manager 的 W9 会话：前端界面打磨（横向工作流，当前轮 M2.6）。本流只改 Studio 的表现层，不改变任何功能与数据行为。
开工前读：AGENTS.md → docs/WORKSTREAMS.md → docs/PROGRESS.md §3.1 → docs/PROJECT-PLAN-PHASE1.md 的 §3.2、§6.8、§11 M2.6 与 AC-U。
先看 apps/studio/src/** 的页面与共享组件（可用 npm run dev 起服务后用浏览器工具截图/检查）；如果用户没有给出具体调整清单，先按页面列出可调项并请用户确认优先级。
可写（表现层）：apps/studio/src/App.tsx、apps/studio/src/pages/**、apps/studio/src/shared/ui.tsx、apps/studio/src/shared/theme.css、apps/studio/src/features/<feature>/index.tsx（仅表现层；若该功能流正在开发中则不要动，改为记录需求）、apps/studio/index.html（title/favicon/meta）。
只读（逻辑/配置）：apps/studio/server/**、src/shared/api.ts、src/shared/guard-model.ts、src/shared/studio-feature.ts、src/shared/types.ts、src/features/index.ts、src/main.tsx、apps/studio/package.json、vite.config.ts、tsconfig.json、apps/studio/test/**、根配置、CI、docs、其他包。
硬约束：
- 不改组件 props/导出签名、不改接口调用、状态管理、路由/导航语义、控件数量与名称（可改显示文案但要保留 aria/role/label 与键盘可达性），不删控件，不新增运行时依赖/外部 UI 库/CDN 字体。
- 只用现有主题 token 与共享控件（theme.css 定义的变量）；亮/暗主题（若已有）保持可用；窄窗口不横向溢出。
- 若某处调整必须改逻辑才能实现，不要改，写成「逻辑变更请求」在汇报里提给对应流/lead。
- 如宿主提供前端设计类技能（如 design-doctrine / frontend-design），先加载再动手。
交付与验证：每处改动后跑 npm run verify（含 Studio typecheck + vite build）；用 npm run dev（或 bm studio）实际打开修改过的每个页面检查渲染与交互（记录页面清单与检查结果、桌面与窄窗口视口）；可选修 F-9（dev 模式 favicon 404）。
出口验收：AC-U-1…4 全绿；已 commit（建议 style(studio): ...）；按 WORKSTREAMS §7 汇报（改了哪些页面/文件、保留行为清单、verify 结果、未改但建议后续处理项）。
```

### W3

```text
你是 Boundary Manager 的 W3 会话：网络与浏览器管理（里程碑 M3）。
开工前读：AGENTS.md → docs/WORKSTREAMS.md → docs/PROGRESS.md §3.1 → docs/PROJECT-PLAN-PHASE1.md 的 §6.2、§7.1、§11 M3。
可写：packages/net/**、apps/studio/src/features/net/**、apps/cli/src/commands/net.ts；追加式：commands/index.ts、policy/src/rules/index.ts、daemon/src/modules.ts、studio/src/features/index.ts（四处仅追加：文件末尾追加 import + push/数组项）。
其余只读。
已就绪接口：@boundary-manager/policy（ruleModules 注册表、core 的 RuleModule）；@boundary-manager/daemon（DaemonModule + modules.ts、Router、AuditStore）；Studio（共享组件在 apps/studio/src/shared/** 只读，页面经 features/index.ts 追加；Studio 已有一性 token 入口与 Host/Origin 校验，服务端鉴权文件不在你的可写范围）。
目标：URL 规则模块（host/path/regex、黑/白名单、规范化：punycode/userinfo/端口/尾点/重定向链）；CDP 桥（可选增强，未启用时在 UI 明示降级）；支付弹窗与异常外发检测；守护进程模块；Studio 页；CLI 命令。
出口：AC-N-1…6 全绿；降级路径可用且 UI 明示。
不要做：不实现 W4/W5/W6 的功能；不改 Studio 共享组件与根配置。
完成标准：npm run verify 全绿（含 Studio typecheck + vite build）；已 commit（建议 feat(m3): ...）；汇报含 AC 清单、证据、契约变更请求、遗留风险。
```

### W4

```text
你是 Boundary Manager 的 W4 会话：软件禁用（里程碑 M4）。
开工前读：AGENTS.md → docs/WORKSTREAMS.md → docs/PROGRESS.md §3.1/§3.2（P-2/P-3 的集成接法）→ docs/PROJECT-PLAN-PHASE1.md 的 §6.3、§11 M4。
可写：packages/app/**、apps/studio/src/features/app/**、apps/cli/src/commands/app.ts；追加式：commands/index.ts、policy/src/rules/index.ts、daemon/src/modules.ts、studio/src/features/index.ts（四处仅追加）。
按 P-2/P-3 模式预授权的集成触点：packages/adapters/dsh/**（types/config/policy-compile 增加 app 段与 features.app、调用 @boundary-manager/app 的校验/规则编译并入快照；package.json/tsconfig 加 workspace 依赖与项目引用，并执行 node .local\pnpm\package\bin\pnpm.cjs install 更新锁文件）、apps/studio/src/pages/OverviewPage.tsx（app 卡片可切换）、apps/studio/src/shared/api.ts（如需新调用封装）、apps/studio/server/api.mjs（如需 app 配置同步到 daemon；不改 W8 鉴权）、相关测试。其余只读；超出范围写契约变更请求。
目标：软件清单（注册表/AppX/安装目录）；WMI 进程采样与新增进程事件；禁用命中时杀进程并联动中断；人类自行启动不误杀；Studio 页；CLI 命令；**把 app 规则接入配置校验 → 快照编译 → 插件 evaluate（与 net 相同接法），并补「配置→编译→快照→evaluate(app.launch)」联调测试**。
出口：AC-A-1…5 全绿；采样开销达标；杀进程失败要如实上报；端到端 app 规则生效有证据。
完成标准：npm run verify 全绿；已 commit（建议 feat(m4): ...）；汇报含 AC 清单、证据、契约变更请求、遗留风险。
```

### W5

```text
你是 Boundary Manager 的 W5 会话：加密库 + 双因素认证（里程碑 M5）。
开工前读：AGENTS.md → docs/WORKSTREAMS.md → docs/PROGRESS.md §3.1/§3.2（P-2/P-3 的集成接法）→ docs/PROJECT-PLAN-PHASE1.md 的 §6.4、§6.5、§9、§11 M5、AC-V、AC-2。
可写：packages/crypto/**、packages/vault/**、apps/studio/src/features/vault/**、apps/cli/src/commands/secret.ts（2FA 相关命令可放 apps/cli/src/commands/twofa.ts）；追加式：apps/cli/src/commands/index.ts、packages/daemon/src/modules.ts、apps/studio/src/features/index.ts、packages/policy/src/rules/index.ts（仅末尾追加，如需要 secret 规则模块）。
按 P-2/P-3/P-4 模式预授权的集成触点：packages/adapters/dsh/**（types/config 放行 features.vault / features.twoFactor 与相关配置段；如需把 secret/2fa 规则接入快照则改 policy-compile 并补测试；如需插件侧触发 2FA/审批则改 plugin.ts/runtime.ts；MCP 客户端接线可改 generator.ts）、**templates/dsh-bundle/**（把 cordis.patch.yml 里的 MCP 客户端占位替换为指向本机 daemon 的 `boundary-manager` MCP server；如需 stdio 桥脚本可加到 bundle 并在 package.json files 中声明）**、apps/studio/src/pages/OverviewPage.tsx（vault / twoFactor 卡片改为已实现/可切换）、apps/studio/src/shared/api.ts、apps/studio/server/api.mjs（新增 vault/2FA 相关路由与配置同步；绝不动 W8 的 token/Host/Origin 校验与既有路由鉴权）、相关测试。其余只读；超出范围写契约变更请求。
目标：
1) packages/crypto：KEK（Windows DPAPI / Credential Manager；非 Windows 提供测试可注入的 provider，CI 不得依赖 DPAPI）+ DEK + AES-256-GCM + AAD，主密钥不出进程；
2) packages/vault：条目加密存储与版本/轮换、注入式执行（明文不出守护进程、租约一次性）、MCP 工具面 bm.secret.list/use/read、TOTP + challenge/lease（绑定 intentDigest、一次性、TTL）、每次读取/使用/批准都入审计链；
3) daemon 模块（vault + 2FA + MCP endpoint，在 daemon/src/modules.ts 末尾追加）；Studio 加密库与 2FA 页；CLI `bm secret`（及 2FA 审批命令）；
4) 接入：配置放行 features.vault / features.twoFactor；如 policy 需要 secret/2fa 规则则接进快照（做「配置→编译→快照→evaluate(secret.read)」联调测试）；完成 MCP 客户端产物接线（生成的 DSH bundle 能连上本机 daemon 的 MCP 工具；处理随机端口 + token 的发现方式——stdio 桥读取 runtime.json 或等价方案）；
5) 测试覆盖 AC-V-1…6、AC-2-1…5；CI 上不得依赖真实 DPAPI（注入 fake KEK provider）。
约束：不改 packages/net / packages/app / packages/guard 已有语义；不改 core 冻结文件；测试引用其他 workspace 包必须在自身 package.json 声明 devDependencies；明文 / 主密钥 / TOTP 种子不得进入日志、审计、证据包或 git；MCP 工具只暴露 list/use/read 等最小面。启动器（scripts/dev.mjs / start-bm.cmd）不硬编码功能；若需要新进程或新端口，在汇报里提「启动器变更需求」（MCP 应在 daemon 内提供，不新增进程）。
出口：AC-V-1…6、AC-2-1…5 全绿；npm run verify 全绿（含 Studio typecheck + vite build）；已 commit（建议 feat(m5): ...）；按 WORKSTREAMS §7 汇报（AC 清单+证据、verify 结果、契约变更请求、遗留风险）。
```

### W6

```text
你是 Boundary Manager 的 W6 会话：项目脱敏扫描（里程碑 M6）。
开工前读：AGENTS.md → docs/WORKSTREAMS.md → docs/PROGRESS.md §3.1/§3.2（集成接法）→ docs/PROJECT-PLAN-PHASE1.md 的 §6.6、§11 M6、AC-S。
可写：packages/scan/**、apps/studio/src/features/scan/**、apps/cli/src/commands/scan.ts；追加式：apps/cli/src/commands/index.ts、packages/daemon/src/modules.ts、apps/studio/src/features/index.ts、packages/policy/src/rules/index.ts（仅末尾追加，如需要）。
按 P-2/P-3/P-4 模式预授权的集成触点：packages/adapters/dsh/**（config/types 放行 features.scan 与 scan 配置段；如需把 scan 设置纳入快照则改 policy-compile 并补测试；不改既有 guard/net/app/vault 语义）、apps/studio/src/pages/OverviewPage.tsx（scan 卡片改为已实现/可切换）、apps/studio/src/shared/api.ts、apps/studio/server/api.mjs（新增 scan 运行/状态/报告路由与配置同步；绝不动 W8 的 token/Host/Origin 校验与既有路由鉴权）、相关测试。其余只读；超出范围写契约变更请求。
目标：规则包 v1、熵检测、git 历史流式扫描、等级 L0–L4、JSON/MD/SARIF 报告、黑白名单、`bm scan`、Studio 页；默认不联网；扫描运行可记入审计（如需要）。
约束：不改 packages/net / packages/app / packages/guard / packages/vault 已有语义；不改 core 冻结文件；测试引用其他 workspace 包必须在自身 package.json 声明 devDependencies；扫描默认不调用外部 API/不联网；报告默认脱敏；不写真实凭证到仓库；若新增独立进程/端口，在汇报里提「启动器变更需求」。
出口：AC-S-1…6 全绿；10 万行 < 60s；报告默认不含明文。
完成标准：npm run verify 全绿（含 Studio typecheck + vite build）；已 commit（建议 feat(m6): ...）；汇报含 AC 清单、证据、契约变更请求、遗留风险。
```

### W7

```text
你是 Boundary Manager 的 W7 会话：硬化与交付（里程碑 M7）。
开工前读：AGENTS.md → docs/WORKSTREAMS.md → docs/PROGRESS.md §3.1（F-1/F-7/F-10/F-11）→ docs/PROJECT-PLAN-PHASE1.md 的 §9、§11 M7、§12、§13。
可写：scripts/**、tests/e2e/**、tests/redteam/**。以下为预授权的集成/收口触点（按 P-2/P-3/P-4 模式）：apps/cli/src/commands/doctor.ts（新增）、apps/cli/src/commands/evidence.ts（仅 `--trusted-key` 与 summary/审核说明相关）、apps/cli/src/commands/index.ts（仅末尾追加 doctor/install 等命令注册）、packages/evidence/**（summary 模板、declaration/离线审核说明；不改哈希链与验签语义）、apps/studio/server/api.mjs 与 apps/studio/src/pages/OverviewPage.tsx 或 features 下最小环境检测展示（仅在实现 Studio 环境检测时需要）、packages/app/src/{config.ts,daemon.ts} 及对应测试（仅 F-10 收口）、根 README.md（安装/卸载/doctor/离线审核段落）及 docs/ 下新增交付文档（如 docs/OFFLINE-REVIEW.md、docs/INSTALL.md；不改 PROJECT-PLAN/PROGRESS/WORKSTREAMS/AGENTS，台账由 lead 维护）。其余只读；超出范围写契约变更请求。
目标：
1) 安装/卸载/自启：一键安装/卸载脚本（放 scripts/，或提供 bm install/uninstall 命令）；把生成 bundle 装进真实 DSH profile 并可卸载回滚；自启按 v1 Windows 实现；Windows 实测并给出可复现命令与期望输出（重复安装、损坏/回滚场景有保护）。
2) `bm doctor` 完整版（能力探测）：Node/.NET/PowerShell、DPAPI、bmd 运行状态与端口、DSH 版本（0.3.0-rc.1）与能力位（审批/取消 hook、MCP、会话中断）、配置/策略快照、审计链健康、vault KEK/2FA、scan 可用性等；能力缺失明确报错而非静默降级；支持 `--json` 与中文人读输出。
3) 性能与稳定性：按计划书 §12 口径实测并记录（策略 p95<5ms、端到端附加 p95<15ms、daemon 常驻内存<150MB、启动<1.5s）；可补 bench/脚本证据，不要虚报。
4) 红队清单执行并记录：符号链接绕过、`..` 与 UNC、大小写、8.3 短名、shell 读禁区、base64 分块读取、伪装域名、重定向链、`@` in URL、环境变量外带、`git commit` 含密钥、`.env` 改名、编码后的支付表单、披着合法签名的重打包程序；逐项写「结果（拦住/仅审计/已知洞）、复现命令、证据、对应责任流」；出口为 80% 被拦或明确记录为已知洞，未实测不能写“已拦”。
5) 证据包增强：summary 模板顶部写「能证明 / 不能证明」与软约束口径、declaration 空洞检查、离线审核说明；**F-1**：给 `bm evidence verify` 增加 `--trusted-key`（用 evidence 包现有 trustedPublicKeyPem 能力）并补测试。
6) **F-7 / F-11 真实 DSH 端到端**：在真实 DSH 0.3.0-rc.1 中安装生成的 bundle，验证 tools/pre-execute 拦截、会话中断、MCP 工具（含 bm.secret.*）与 2FA 流程；安装前备份 profile 配置、验后卸载/恢复并记录回滚命令与证据（不要把 live profile 留在 shield 启用状态，除非用户明确要求）；若被环境阻塞，写明 blocked 与已做的替代验证。
7) **F-10 收口**：全新数据目录且 features.app=false 且未经同步时，bmd 不应默认后台采样（或让 Studio 文案与验收口径一致）；补测试。不改 W4 既有匹配/终止语义。
出口：红队 80% 被拦或明确记录为已知洞；安装→卸载全流程可复现；`bm doctor` 能力探测可用；F-1/F-7/F-10/F-11 每项给出「已解决/已实测/仍未验证」；npm run verify 全绿。
完成标准：npm run verify 全绿（含 Studio typecheck + vite build，如改 Studio）；已 commit（建议 feat(m7): ...）；按 WORKSTREAMS §7 汇报（证据、verify 结果、契约变更请求、遗留风险）；不改 W0 台账（lead 复验后更新）。
```

---

## 7. 汇报格式（每个功能会话结束必须给）

```text
身份：Wx / 里程碑
改动：一句话 + 涉及文件数
AC 清单：AC-x-N ✅ / ❌（每条给证据：命令 + 输出摘要，或测试文件路径）
命令：npm run verify 结果（通过/失败）
未完成 / 已知问题：
契约变更请求（或"无"）：
遗留风险：
```

**不要**把 AC 标成通过而没有证据；没有证据的写「未验证」。

---

## 8. 并行与分支

- **最稳的用法是串行**：一次只开一个功能会话，做完、合并、关掉，再开下一个。
- 要并行时，用 git worktree 给每个会话独立工作树，避免两个会话同时改同一个文件：

  ```powershell
  git worktree add ..\bm-w3 -b feat/w3-net
  # 新工作树里重装依赖：
  node ..\Boundary_Manager\.local\pnpm\package\bin\pnpm.cjs install
  ```

- 并行会话**不得同时修改追加式共享文件**；后提交的一方做 rebase 后在末尾补自己的追加。
- 并行只应按 §5 的依赖方向进行：`W2（UI/模板）∥ W1（策略/审计）`、`W3 ∥ W4`、`W5 ∥ W6` 是允许的；`W1` 未落地前，W3/W4/W5 不要开工（接口不存在）。
- **M2.5（W8 启动器）排在 M3 之前**：W8 与 W3 文件基本不重叠，但都会追加 `apps/cli/src/commands/index.ts`，建议先做 W8 再做 W3；W8 完成后手动测试从「一条命令/双击」开始。
- **W9（前端打磨）是横向流，可多轮开启**：只写表现层文件；若与 W3–W6 并行，功能流只写自己的 `features/<feature>/index.tsx`，W9 不碰正在开发中的功能页，等多轮结束后再统一打磨；W9 与 W3 都会读共享组件但 W9 独占 `shared/ui.tsx`、`shared/theme.css` 的表现层修改。若 W2 正在补 guard 页功能（P-1），以功能为先，W9 错开 `features/guard/index.tsx`。

---

## 9. 变更历史

| 日期 | 变更 |
|---|---|
| 2026-12-15 | 新增 W8（M2.5 本地启动器与隔离开发环境）、AC-L-1…6、W8 启动卡；M2.5 插入 M2 与 M3 之间 |
| 2026-12-15 | 新增 W9（M2.6 前端界面打磨，横向按需）、AC-U-1…4、W9 启动卡；F-9 移交 W9 |
| 2026-12-15 | P-2/P-3 验收：M3 通过；W4 启动卡按 P-2/P-3 接法预授权 app 规则接入触点（adapter-dsh 配置/快照编译、Studio 卡片与同步） |
| 2026-12-15 | M4 验收：W4 通过；W5 启动卡预授权 MCP/配置/Studio 集成触点（含 templates/dsh-bundle MCP 客户端接线、CI 不依赖 DPAPI） |
| 2026-12-15 | M5 验收：W5 通过（真实 DPAPI/注入/2FA 实测）；W6 启动卡预授权 features.scan 与 Studio API/卡片集成触点 |
| 2026-12-16 | M6 验收：W6 通过（模拟仓库扫描/脱敏/git 历史/性能实测）；W7 启动卡预授权 doctor/evidence/安装脚本与 F-1/F-7/F-10/F-11 收口触点 |
| 2026-12-16 | M7 验收：W7 通过（doctor/红队/性能/安装卸载与真实 DSH 证据）；F-1/F-7/F-10/F-11 关闭；新增 F-12（W2 解析误报）、F-13（W1 证据包空洞/缓解口径）；W9（M2.6）仍按需 |
| 2026-12-14 | 初版（M0）：建立 W0–W7 分工、冻结层、4 个追加式文件、7 张启动卡 |
| 2026-12-16 | W0 二阶段规划（v0.3 规划稿，待用户确认）：新增 W10–W17、ownership、追加式扩展点/依赖图/启动卡、AC-P2；v1 W1–W9 与冻结层历史不变。M8–M13 全部未开始，M2.6/W9 仍未开始 |
| 2026-12-16（Decision） | 用户接受全部推荐项：写入 DEC-P2-1…6，二阶段冻结为 v0.3.0；W10 可启动、W11–W17 待前置；计划书拆为 PROJECT-PLAN-PHASE1/2，W10–W17 启动卡与路径更新。仍未实现/验收 |
| 2026-12-17 | W10/M8 验收通过（commit `8048869`；62 files / 573 tests；CI success）；仅契约与平台抽象，不代表 Linux/Codex/WorkBuddy 实现。下一棒 W11/M9；可体验测试快照 tag `v0.3.0-demo.1` |

---

## 10. 二阶段（v0.3.0）适用规则与不变量

1. **先读**：`AGENTS.md` → 本文件 §2–§5 **以及 §10–§16** → `docs/PROJECT-PLAN-PHASE2.md` v0.3.0 的 §15–§28（总入口 `docs/PROJECT-PLAN.md`）→ `docs/PROGRESS.md` 的二阶段看板 → 你的启动卡（§14）。用户已于 2026-12-16 接受全部推荐项，范围决策见计划 §27.2 的 `DEC-P2-1…6`；不需要再等待同一问题确认，但 W15/W16 起点须按 §27.3 钉住精确 CLI 版本并记录。
2. **v1 不变量**：M0–M7 的已验收结论、tag `m7`、v1 证据包 9 项 `knownGaps`、Windows+DSH 配置/数据/行为不得被重写。`docs/PROJECT-PLAN-PHASE1.md` 的 §0–§14 与附录属于 v1 基线；除已记录的 §9.4 口径校正外，不用二阶段去“顺手改”。`M2.6/W9` 仍为可选未开始，不得标完成。
3. **二阶段冻结层（与 v1 分开）**：

   | 项 | 谁可改 | 说明 |
   |---|---|---|
   | `packages/core/**`、`packages/adapters/sdk/**` | 仅 W10（契约先行）；之后默认再次冻结 | W10 必须只做 C-P2-01…07 的契约变更和测试，不改业务逻辑；任何后续改动走新的契约请求 |
   | `packages/platform/**` | W10 建接口/fake；W11 实现默认 provider；W17 仅缺陷/集成修复 | 平台差异只在这里实现并注入；纯 `policy` 不依赖它 |
   | `packages/evidence/**`、`apps/cli/src/commands/evidence.ts` | W17（v2 与兼容） | 在 M13 之前不改 v1 9 项及当前 verify 语义；W10 只改 core 类型 |
   | `docs/PROJECT-PLAN*.md`、`docs/WORKSTREAMS.md`、`docs/PROGRESS.md`、`AGENTS.md` | W0 / lead | 功能会话只读；发现需变更写缺口/请求 |
   | `.github/workflows/**`、根 `package.json` scripts | W0 预授权 W11（双 OS CI 起步）、W17（最终门禁） | 不改依赖版本/包管理器，不为通过而删门禁；脚本必须先给 W0 审 diff |
   | 新增包 manifest/tsconfig、锁文件 | 对应流经 pnpm install 生成 | 新 workspace 包由 `packages/*` 或 `packages/adapters/*` 自动纳入；根 `tsconfig.json` refs 的改动由 W10 做契约脚手架，其余流只加自己包内引用，不手工改锁 |

4. **写范围纪律**：只写自己启动卡的独占目录；共享追加文件只允许末尾追加（§12）；跨包只用公共入口，不深路径 import；依赖方向按 §13。需要别人文件改动先在汇报中写清文件/行/原因/影响，由 lead 分派，不能“顺手改”。
5. **先只读采集，后实现**：Codex/WorkBuddy 的真实版本、工具 schema、hook 信任/安装方式必须先记录在一个隔离环境证据文件/测试 fixture 中；未验证的结论用 `待验证`，不能写成完成。不要修改 live `%USERPROFILE%\.codex`、`%USERPROFILE%\.workbuddy`、`~/.codebuddy`、DSH live `web` 或真实 Startup。
6. **无真实凭据**：测试只用合成值/临时数据/本地 shell mock；真实宿主 E2E 用临时 home/profile 或一次性用户/VM，不用用户登录态/真实 API key。发现任何真实密钥或 TOTP 种子必须立即停止、清理，不能写进汇报/提交。
7. **每流结束**：通过卡内验证并 `npm run verify`（或其跨平台等价）；commit、push（按本机网络能力）、按 §7 汇报；不得把未验证 AC 标 ✅。W0 复验后更新 `PROGRESS`。

---

## 11. 二阶段工作流总表（M8 已验收；W11–W17 未开工）

> 通用禁令：不碰 v1 冻结层/别的流独占目录/非本流里程碑功能；不改 `docs/` 主台账。范围已冻结（DEC-P2-1…6）；W10 可立即启动，后续流仍需前置验收。`T` = 目标待验收；全部状态 ⬜。

| 代号 | 会话主题 | 里程碑 | 依赖前置 | 独占目录（可写） | 出口/AC（定义见计划 §23） |
|---|---|---|---|---|---|
| **W10** | 契约与平台抽象（契约先行） | M8 | DEC-P2-1…6 已确认；v1 基线 | `packages/core/**`、`packages/adapters/sdk/**`、新 `packages/platform/**`（接口/fake 部分）、新 `tests/contract/**`；为建新工程可改 `tsconfig.json`/`tsconfig.base.json` 的必要引用、根 scripts（仅新增 verify 相关），`pnpm-lock.yaml` 由安装生成 | C-P2-01…07 实施/类型冻结；**AC-P2-C-1…5**；v1 527 基线不退化。禁止 Linux 业务、真实适配器、证据实现 |
| **W11** | Linux 运行时与系统集成 | M9 | M8/W10；按 DEC-P2-1（Ubuntu 24.04 / Debian 13 x86_64） | `packages/platform/**`（Linux/Win provider 实现）、`packages/daemon/**`、`apps/studio/server.mjs`、`apps/studio/server/**`、`scripts/**`、`apps/cli/src/commands/{doctor,studio}.ts`、`tests/e2e/linux-*`、新 `tests/platform/**`、`.github/workflows/ci.yml`；预授权最小改动：`packages/adapters/dsh/src/local-env.ts`、`templates/dsh-bundle/mcp-bridge.cjs`（仅路径发现/平台兼容，不改 v1 拦截语义）+对应测试；根 scripts 可增 Linux/双矩阵门禁 | XDG 权限/路径、bmd/Studio HTTP 防护、浏览器打开、Linux 安装/卸载/systemd user/XDG 自启、doctor、双 OS CI 起步。**AC-P2-LX-1…8**。禁止改 guard/app/crypto/scan/net 业务语义（它们属于 W12–W14） |
| **W12** | Linux 凭据与 vault / MCP | M10 | M8；W10 的 KekProvider 扩展（可与 M9 并行） | `packages/crypto/**`、`packages/vault/**`、`apps/cli/src/commands/{secret,twofa}.ts`、相关测试 `packages/{crypto,vault}/test/**`；必要时在自有包内加依赖 | Secret Service provider、fail-closed/file-degraded 显式、稳定 Linux owner 身份、vault/2FA 注入/MCP 路径验证。**AC-P2-KEK-1…5**。不改 SDK/core；不改 Windows DPAPI 语义；不碰 DSH 生成器 |
| **W13** | Linux 路径与软件禁用 | M10 | M8；可与 W11/W12 并行，联调等 W11 | `packages/guard/**`、`packages/app/**`、`apps/cli/src/commands/app.ts`、新 `tests/app-linux/**`/`tests/guard-linux/**`；预授权最小改动：`packages/adapters/dsh/src/{normalize,runtime,policy-compile}.ts` 与相关测试（仅平台路径语义接线，不改 v1 拦截/生成语义） | POSIX 路径语义、shell allowlist、`/proc` sampler + PID 复用、TERM→KILL/后代、desktop+dpkg/rpm 清单。**AC-P2-FS-1…2、PROC-1…2、APP-1…2**。不碰 W12 的密钥或 W14 的 net/scan；不杀系统进程 |
| **W14** | Linux 网络、浏览器与扫描适配 | M10 | M8；可与 W11/W12/W13 并行；真实 CDP 等 W11 基础 | `packages/net/**`、`packages/scan/**`、`apps/cli/src/commands/{net,scan}.ts`、对应测试；必要时自己的包内依赖 | URL/CDP Linux 实连与降级、扫描路径/大小写/行尾/git 历史/性能。**AC-P2-NET-1、SCAN-1…2**。不改 core/platform；不将 Windows 测试数字复用为 Linux 证据 |
| **W15** | 适配器共享 kit + Codex 适配 | M11 | M10 完成；M8；DEC-P2-3/4/6；版本钉住见计划 §27.3；只读 spike 可早于 M10 | 新 `packages/adapters/kit/**`、`packages/adapters/codex/**`、新 `templates/codex-bundle/**`、`apps/cli/src/adapters/catalog.ts`（新建，登记 dsh/codex）、`apps/cli/src/commands/build.ts`（泛化为多 target）、`apps/cli/package.json`/tsconfig（自己的依赖）、`packages/adapters/{kit,codex}/test/**`、新 `tests/e2e/codex/**`；可读 `packages/adapters/dsh` 但不改其语义 | 共享 hook runtime、能力探测、正常化、bundle、可审阅安装/验证、JSON deny/pass 不越权、MCP、隔离真实 E2E。**AC-P2-CDX-1…8**。不改 DSH 生成器/插件行为；不写 live profile |
| **W16** | WorkBuddy 适配（DEC-P2-2 已冻结 surface） | M12 | M10；M11/W15 的 kit/通用 build 基础；DEC-P2-2/4；版本钉住见计划 §27.3 | 新 `packages/adapters/workbuddy/**`、新 `templates/workbuddy-bundle/**`、`packages/adapters/workbuddy/test/**`、新 `tests/e2e/workbuddy/**`；共享 `apps/cli/src/adapters/catalog.ts` 仅末尾追加本流一行（等 W15 已落；不能并行；rebase 后追加）；`apps/cli/package.json`/tsconfig 自己的依赖 | 验证 **Windows Desktop 5.8.3** + **Windows/Linux WorkBuddy Code CLI** 的受支持安装/钩子/MCP/输出/审批/卸载；Linux x86_64 按 DEC-P2-1。**AC-P2-WB-1…8**。不改 core/evidence；不用未文档化改法冒充官方支持；受阻即报告 blocked |
| **W17** | 二阶段集成、证据、红队与交付 | M13 | M8–M12 的必需出口，W0 预验收 | `packages/evidence/**`、`apps/cli/src/commands/evidence.ts`、`apps/studio/src/**`（仅多适配器选择/能力降级展示/集成所需）、`apps/cli/src/commands/{build,install?}.ts` 如做最终接线、`tests/e2e/**`、`tests/redteam/**`、新 `tests/compat/**`、`scripts/bench.mjs`、`.github/workflows/**`、`README.md`（仅最终安装/支持矩阵）、`docs/{INSTALL,USER-GUIDE,TESTER-GUIDE,OFFLINE-REVIEW,REDTEAM,PERFORMANCE}.md`；不改 PROJECT-PLAN*.md/WORKSTREAMS/PROGRESS/AGENTS | 证据 v2/双版本校验、迁移 fixture、红队、性能双 OS、CI 最终矩阵、文档收口、总体验收建议。**AC-P2-EV-1…3、MIG-1…2、RT-1、PERF-1、CI-1、DOC-1、DEL-1**。遇到业务缺陷退回 owning 流，不顺手改 v1 语义；W0 出总验收报告 |

> W0（lead）继续负责计划/契约评审、台账、最终总结验收与总验收报告；W0 不代替 W10 写契约代码、也不代替 W17 修证据代码。W9（M2.6）仍按需独立，不属 P2；如 W9 与 P2 UI 改动并行，禁止同时碰 `apps/studio/src/**`，以功能优先并 rebase。

---

## 12. 二阶段追加式扩展点与共享文件

1. **v1 四个追加点继续有效**（§3），只能在末尾追加；二阶段每个流仍须先确认目标文件已存在。
2. 新增/指定共享扩展点（W10/W15 落地时建文件；后续仅末尾追加）：

   | 文件 | 允许的贡献 | 谁 | 备注 |
   |---|---|---|---|
   | `apps/cli/src/adapters/catalog.ts` | 新适配器登记（id、构造函数/工厂） | W15 建立并登记 dsh/codex；W16 末尾追加 workbuddy | 不能改已有登记行；找不到该文件就先完成前置或写请求，不自行另建同名体系 |
   | `packages/platform/src/index.ts` 的导出 | 新 provider 导出 | W10 初建、W11/W17 仅末尾补充 | 若需改已有接口签名 → W10 契约请求，不当追加 |
   | `packages/adapters/kit` 的公开入口 | Codex/WorkBuddy 共用 helper；只加兼容方法 | W15 建；W16 只消费为主，需要扩展先报 W15/lead | 两适配器不得复制分叉策略求值器 |
   | `packages/daemon/src/modules.ts`、`apps/cli/src/commands/index.ts`、`apps/studio/src/features/index.ts`、`packages/policy/src/rules/index.ts` | 继续按 v1 规则末尾追加 | 任何需要者 | 新命令/页/规则不得改旧行；若超过 3 行或改接口头，走契约请求 |

3. **非共享但易冲突文件**（不要并行改）：`apps/cli/src/commands/build.ts`（W15 泛化、W16 必要时 append-only、W17 最终接线）；`apps/cli/src/commands/doctor.ts`（W11 做 Linux 平台检查，W15/W16 只通过适配器能力接口接入可选探测器，不并行改）；`scripts/install-lib.mjs`（W11 主改；W15/W16 提供 adapter install 计划在各自包内，由 W17 接 CLI 安装入口）。这些文件若必须由后来者补，先 rebase、只做局部更动并在汇报列 diff 理由。
4. **冻结/版本化文件**：`packages/core/**`、`packages/adapters/sdk/**` 在 W10 后被再次冻结；`docs/PROJECT-PLAN*.md`、`WORKSTREAMS.md`、`PROGRESS.md`、`AGENTS.md` 全程只读功能流。`packages/evidence` 旧 9 项/formatVersion 1 在 W17 也不得改写，只能新增 v2 分支。
5. 其他目录（包括 `docs/`、别人包、`node_modules`、`.local`、真实 profile）只读。需要新增目录不在本表，先在汇报写请求，不要先改。

---

## 13. 二阶段依赖图与并行规则

```text
              DEC-P2-1…6 已确认 → W10 ✅ 已验收（2026-12-17）
                         │
                        W10 (M8 契约) ✅
                       ╱       │        ╲
                 W11 (M9)   W12 (M10)   W13 (M10)
                 Linux 基座  KEK/vault   guard+app
                       ╲        │        ╱
                      W14 (M10 net/scan)   ← 可与 W12/W13 并行，联调用 W11
                             │
              M10 出口（Linux+DSH 功能可用）
                         │
             W15 (M11 kit+Codex)
                         │
             W16 (M12 WorkBuddy，复用 W15 的 kit)
                         ╲       ╱
                          W17 (M13 证据/红队/CI/文档/总集成)
                                   │
                            W0 总体验收/台账
```

- **关键路径**：W10 → W11（+W12/W13/W14）→ M10 → W15（Codex/kit）→ W16（WorkBuddy）→ W17 → W0 复验；顺序已由 DEC-P2-3 固定为 Codex 先、WorkBuddy 后。
- **可并行（M8 后）**：W11 与 W12/W13/W14 目录基本不重叠；W12、W13、W14 彼此可并行；共享的 `packages/platform` 由 W11 实现、其他流只消费；它们如需要 platform 接口未覆，先向 W10/W11 提需求，不各自新增路径实现。
- **不可并行写**：任何同时写 `apps/cli/src/commands/build.ts`、`doctor.ts`、`apps/studio/src/**`、`apps/cli/src/adapters/catalog.ts` 的会话；v1 W9 与 P2 UI 改动。
- 并行采用独立 git worktree（参考 §8）；完成后 rebase main 并只把共享文件末尾追加合并；不得用“都先拉一个分支最后手工合并覆盖”的方式。每流结束须自测并记录平台/版本，W0 再验收。

---

## 14. 二阶段会话启动卡（直接复制给新会话；W10 已验收，W11 为下一棒）

> 2026-12-16 用户已确认全部推荐项，范围/版本策略冻结见 `docs/PROJECT-PLAN-PHASE2.md` §27.2（`DEC-P2-1…6`）；**W10/M8 已于 2026-12-17 验收（仅契约层），下一棒是 W11/M9**。W11–W17 仍需各自前置 AC/W0 复验；精确 Codex/WorkBuddy Code CLI 版本分别在 W15/W16 起点钉住。每张卡的 ownership 以本表为准，修改先由 W0 更新文档。W10 卡保留作验收历史，不再重新派发。

### W10（✅ 已验收）

```text
你是 Boundary Manager 二阶段 W10 会话：契约与平台抽象（M8，契约先行）。
开工前读：AGENTS.md → docs/WORKSTREAMS.md §2–§5、§10–§16 → docs/PROJECT-PLAN-PHASE2.md v0.3.0 §15–§18、§23–§28 → docs/PROGRESS.md 二阶段看板 → docs/PHASE2-RESEARCH.md。
用户已于 2026-12-16 确认全部推荐项（DEC-P2-1…6，见计划 §27.2）；范围已冻结，W10 可直接启动，无需再次等待确认。W10 只需要落实 v0.3.0 契约，不实现业务。
可写：packages/core/**、packages/adapters/sdk/**、新 packages/platform/**（只做接口/fake，不做 Linux provider 业务）、新 tests/contract/**；为加新包可做根 tsconfig reference/必要 scripts 的最小改动；pnpm-lock 由 pnpm install 生成。其余只读（packages/evidence 的实现、功能包、adapters/dsh、docs、CI 等）。
目标（只做 M8）：
1) 按 C-P2-01…07 实现契约：AdapterId 增加 workbuddy（保留 dsh/codex/claude-code，claude-code 仍不可选）；结构化能力报告（host/surface/version/level/evidence，unknown 不是支持）；additive AdapterV2 SPI（探测/规范化/生成/可审阅安装计划/验证/卸载）；core 的可选 ActionOrigin 适配器字段；EvidenceDeclaration formatVersion 2 类型与版本策略（不实现 evidence 包）；HostInfo/HostPaths/KekProvider 扩展/进程与安装驱动等 platform provider 接口与 fake。
2) 写契约测试与 v1 兼容 fixture；明确 PROTOCOL_VERSION/CONFIG_SCHEMA_VERSION/ADAPTER_CONTRACT_VERSION 结论，任何实际破坏性协议变更先报告 W0，不静默改。
3) 不实现 Linux provider、不写 Codex/WorkBuddy 适配器/模板/证据 v2 实现、不改已验收 DSH 行为。
AC：AC-P2-C-1…5（定义见 PROJECT-PLAN-PHASE2 §23.1）。验证：npm run verify + node node_modules/vitest/vitest.mjs run packages/core/test packages/adapters/sdk/test packages/platform/test tests/contract（测试路径按实际建立）；对比 v1 tests/基线不减少。
完成标准：仅改本卡范围、有契约层代码与测试（不是只有文档）、npm run verify 全绿、已 commit/push；按 WORKSTREAMS §7 汇报身份/改动/AC 证据/验证/未完成/契约变更请求/遗留风险，并在回报中写“已落实契约，不宣称 Linux/Codex/WorkBuddy 已实现/验收”。若发现范围/版本策略确有矛盾，报告 W0，不自行改 DEC。
```

### W11（下一棒）

```text
你是 Boundary Manager 二阶段 W11 会话：Linux 运行时与系统集成（M9）。
开工前读：AGENTS.md → WORKSTREAMS §2–§5、§10–§16 → PROJECT-PLAN-PHASE2 §15–§19、§23.2、§25、§27–§28 → PROGRESS 二阶段 → packages/core/CONTRACT-P2.md（M8 契约结论）。DEC-P2-1 已冻结：Ubuntu 24.04 LTS / Debian 13 x86_64、systemd 桌面 + 可解锁 Secret Service；不需要再次确认范围。
前置：W10/M8 已验收（commit 8048869，CI success）；可写：packages/platform/**（Win/Linux provider 实现）、packages/daemon/**、apps/studio/server.mjs、apps/studio/server/**、scripts/**、apps/cli/src/commands/{doctor,studio}.ts、tests/e2e/linux-*、tests/platform/**、.github/workflows/ci.yml；预授权最小改动 packages/adapters/dsh/src/local-env.ts、templates/dsh-bundle/mcp-bridge.cjs 的路径发现 + 测试；根 scripts 可加验证入口。其余只读。
目标：XDG config/data/state/runtime 统一 HostPaths（Linux）；0700/0600 安全写；Windows 路径保持；bmd/Studio Host/Origin/Bearer 与 token 防护；xdg-open 打开失败回退/--no-open；统一 Node installer + Linux 薄 sh 包装；systemd --user 优先、XDG autostart 兜底、可回滚幂等卸载；Linux doctor 不把 SKIP 报 pass；CI 加 Windows+Linux 双矩阵起步；不把 Linux 非正式旧路径当稳定数据。
出口 AC：AC-P2-LX-1…8、并保持 v1 Windows DSH regression。验证：npm run verify；双 OS 测试/Actions run；实际 Linux 命令与文件 mode 证据；npm run dev/bm studio --no-open；安装/卸载/登录重启自启证据（真实用户会话；CI 不能代替）。不实现 KEK/guard/app/net/scan 业务（W12–W14）；不改 v1 DSH 拦截/生成语义；不写 live profile；commit/push + 按 §7 汇报。
```

### W12

```text
你是 Boundary Manager 二阶段 W12 会话：Linux 凭据与 vault（M10）。
开工前读：AGENTS.md → WORKSTREAMS §10–§16 → PROJECT-PLAN-PHASE2 §17.5、§18.2、§19.4、§22、§23.3、§25 → PROGRESS。依赖 W10；若 W11 尚未完成，遵守自己独占目录并用 fake HostPaths 测试；真实系统证据可等 W11 集成。
可写：packages/crypto/**、packages/vault/**、apps/cli/src/commands/{secret,twofa}.ts、相关 test/**。其余只读。
目标：Linux 默认 Secret Service KekProvider（临时合成 key 验证）；不可用/锁定 fail-closed（不默认回退）；显式 file-degraded 仅在用户开启时，0600 且 osBound=false 警示/证据；Windows DPAPI 不变；fake/memory provider 可注入；稳定 Linux owner 身份（不要 hostname）；Linux vault add/list/use/read/2FA/lease 真实链路，无明文入日志/DB/证据；MCP/注入路径接入由 W11/kit 联调，必要时只改自己包内公共导出。不得改 DSH 生成器/插件语义；如要改 core/evidence 合同先提请求。
出口：AC-P2-KEK-1…5。验证：npm run verify；node ... vitest run packages/crypto packages/vault；Linux 临时 keyring/D-Bus 或明确可复现的 fake+真实链路分层证据；搜索明文 0 命中。commit/push + 按 §7 汇报；不要宣称 W11 的安装/自启/其他功能已完成。
```

### W13

```text
你是 Boundary Manager 二阶段 W13 会话：Linux 路径语义与软件禁用（M10）。
开工前读：AGENTS.md → WORKSTREAMS §10–§16 → PROJECT-PLAN-PHASE2 §17–§18、§19.5–§19.6、§22–§23.3、§25 → PROGRESS。
前置 W10；可写：packages/guard/**、packages/app/**、apps/cli/src/commands/app.ts、相关 tests；预授权最小改动 packages/adapters/dsh/src/{normalize,runtime,policy-compile}.ts 及对应测试（仅平台路径默认/接线，不改 v1 拦截/生成语义）。其余只读。
目标：POSIX 路径（大小写敏感、\ 字面量、..、symlink/悬空、段边界）与平台感知默认；补 POSIX shell/runtime allowlist（isShell+二次确认）；Linux /proc 采样（正确解析 comm、ppid、starttime+boot_id、权限状态、PID 复用）；TERM→宽限→KILL、后代/身份核验、killFailed 如实；desktop + dpkg/rpm 清单，signer 不可用；daemon/Studio 联调、F-10 保持、默认人类不误杀（说明归因局限）。不实现 KEK/net/scan；不杀系统/用户活动进程，测试只用无害临时进程。
出口：AC-P2-FS-1…2、AC-P2-PROC-1…2、AC-P2-APP-1…2，v1 guard/app 测试回归。验证：npm run verify；node ... vitest run packages/guard packages/app；在真实 Linux 的 /proc、清单与无害临时进程 kill 证据。commit/push + §7 汇报。
```

### W14

```text
你是 Boundary Manager 二阶段 W14 会话：Linux 网络、浏览器与扫描适配（M10）。
开工前读：AGENTS.md → WORKSTREAMS §10–§16 → PROJECT-PLAN-PHASE2 §18–§19.7、§23.3、§25 → PROGRESS。
可写：packages/net/**、packages/scan/**、apps/cli/src/commands/{net,scan}.ts、相关 tests。其余只读；依赖 W10，真实 CDP 等 W11。
目标：Linux 上验证并修正 URL 规范化/黑白名单/支付/外发、工具参数通道与真实 Chromium/Chrome 的 loopback CDP 实连/降级状态；扫描 Linux 大小写敏感/反斜杠文件名/CRLF-LF/git 历史/白名单/排除原因/SARIF 的 / URI、默认无明文不联网；10 万行 <60s、内存<500MB、可中断按 Linux 实测记录。不得改 core/policy/guard/app；不改 v1 URL/扫描纯逻辑语义；不把 Windows 旧数字当 Linux 证据，不联网下载浏览器/模型。
出口：AC-P2-NET-1、AC-P2-SCAN-1…2。验证：npm run verify；node ... vitest run packages/net packages/scan；Linux 真实 CDP 无害页面 + 临时 git 仓库扫描/性能证据。commit/push + §7 汇报。
```

### W15

```text
你是 Boundary Manager 二阶段 W15 会话：共享适配器 kit + Codex 适配（M11）。
开工前读：AGENTS.md → WORKSTREAMS §10–§16 → PROJECT-PLAN-PHASE2 §16–§18、§20、§22–§25 → PROGRESS → PHASE2-RESEARCH.md。前置 M10 完成；DEC-P2-3 已冻结为 Codex CLI（Windows+Linux）、先 Codex 后 WorkBuddy，降级已按 DEC-P2-4 接受。W15 起点先做隔离只读 spike 钉住一个可安装/可测试的 Codex CLI 稳定版并写入报告，不写 live profile。
可写：新 packages/adapters/kit/**、packages/adapters/codex/**、templates/codex-bundle/**、apps/cli/src/adapters/catalog.ts（新建，登记 dsh/codex）、apps/cli/src/commands/build.ts（泛化多 target，保留 dsh 默认行为/测试）、apps/cli/package.json/tsconfig 自己的依赖与测试、tests/e2e/codex/**。不得改 packages/adapters/dsh 生成/插件语义、core/sdk/evidence/v1 9 gaps。
目标：kit（验签快照、策略求值、hook 输入输出抽象、审计 spool、2FA 挑战/一次性 lease 桥、通用 MCP stdio bridge）+ Codex bundle/检测/规范化/PreToolUse（pass 无 allow；JSON deny，Windows/Linux 回归）/deferred ask+2FA/PostToolUse 审计降级/MCP vault 注入/隔离安装信任与卸载/证据交付点；无真实凭据，真实 E2E 用临时 CODEX_HOME/profile + 本地 mock provider。不能实现/仅文档支持的（ask、输出改写、轮次中断、fail-closed）明确降级并写 capability/证据，不夸大。
出口：AC-P2-CDX-1…8。验证：npm run verify；node ... vitest run packages/adapters/kit packages/adapters/codex tests/e2e/codex（实际路径为准）；目标版本隔离真实 E2E 原始日志、hook 未信任/校验失败负例；v1 DSH build/verify 回归。commit/push + §7 汇报；若真实宿主无法无凭据驱动，按未验证如实报告，不用假宿主充数。
```

### W16

```text
你是 Boundary Manager 二阶段 W16 会话：WorkBuddy 适配（M12，DEC-P2-2 已冻结 surface）。
开工前读：AGENTS.md → WORKSTREAMS §10–§16 → PROJECT-PLAN-PHASE2 §16–§18、§21–§25、§27 → PROGRESS → PHASE2-RESEARCH.md。DEC-P2-2 已冻结：Windows Desktop 5.8.3 + Windows/Linux WorkBuddy Code CLI，Linux 仅 Tier 1 x86_64，Desktop Linux 不做。W16 起点先钉住一个可安装/可隔离测试的 Code CLI 精确版本并写入报告，不以未测最新版代替。前置 M11/M10 完成；复用 W15 的 kit 与通用 build 约定。
可写：新 packages/adapters/workbuddy/**、templates/workbuddy-bundle/**、tests/e2e/workbuddy/**；共享 apps/cli/src/adapters/catalog.ts 仅末尾追加自己的登记；apps/cli/package.json/tsconfig 自己包依赖。其余只读。不得改 core/sdk/evidence/v1 gaps/DSH 语义/其他流目录。
目标：分别对 Windows Desktop 5.8.3 与 Windows/Linux Code CLI 做只读 detect（版本/安装根/插件/hooks 状态）；产出确定性无凭据 bundle（.codebuddy-plugin/plugin.json、hooks/hooks.json、mcp.json/.mcp.json 按目标文档/实测）；经各 surface 受支持方式在隔离 profile/一次性用户/VM 安装、验证 hook 实际加载、卸载；PreToolUse（pass 不输出 allow 绕权限，JSON deny/ask/2FA 统一挑战、一次 lease）、MCP vault 注入、PostToolUse 输出脱敏仅在实测支持时启用，否则禁 secret.read；不承诺整轮中断/fail-closed；Windows Git Bash/Node 引号与 Linux shell 实测；若 Desktop 无受支持第三方安装入口就报告 blocked，不用私有改写冒充。
出口：AC-P2-WB-1…8。验证：npm run verify；node ... vitest run packages/adapters/workbuddy；隔离真实宿主 E2E 证据（版本/命令/日志）；Windows Desktop 5.8.3、Windows/Linux Code CLI 各自证据；无真实凭据/live profile 未改。commit/push + §7 汇报。
```

### W17

```text
你是 Boundary Manager 二阶段 W17 会话：集成、证据、红队与交付（M13）。
开工前读：AGENTS.md → WORKSTREAMS §10–§16 → PROJECT-PLAN-PHASE2 §22–§28 → PROGRESS 二阶段与所有 M8–M12 交接报告。依赖 M8–M12 必需 AC 已通过。
可写：packages/evidence/**、apps/cli/src/commands/evidence.ts、apps/studio/src/**（仅多适配器选择/能力降级展示/集成所需）、apps/cli/src/commands/build.ts/安装入口的最终接线（只做集成）、tests/e2e/**、tests/redteam/**、tests/compat/**、scripts/bench.mjs、.github/workflows/**、README.md 最终安装/支持矩阵、docs/{INSTALL,USER-GUIDE,TESTER-GUIDE,OFFLINE-REVIEW,REDTEAM,PERFORMANCE}.md；不改 PROJECT-PLAN*.md/WORKSTREAMS/PROGRESS/AGENTS。业务缺陷退回 owning 流，不顺手改 v1 语义。
目标：v2 evidence 双版本实现（v1 9 项/输出不变；v1 golden 继续通过；v2 host/adapter/surface/能力/KEK/信任/新 gaps 必填；summary 披露）；迁移/回滚/兼容 fixture；多 adapter CLI/Studio 选择与能力禁用；二阶段红队清单；双 OS CI 最终矩阵；Linux/Windows 性能复测（DSH 阈值与新 hook 冷启动口径分开）；文档收口（README/USER/TESTER/INSTALL/OFFLINE-REVIEW/REDTEAM/PERFORMANCE），M2.6/W9 仍标未开始，不伪造总验收报告。
出口：AC-P2-EV-1…3、MIG-1…2、RT-1、PERF-1、CI-1、DOC-1、DEL-1；全部 M8–M12 必需 AC 有证据。验证：npm run verify；node ... tests/compat tests/redteam tests/e2e；双 OS CI 实际 run；bench 原始结果；文档里的逐平台命令复跑。commit/push + §7 汇报；W0 复验后由 W0 写总验收报告。
```

---

## 15. 二阶段文档更新任务（M13/W17 执行，不提前宣称）

> 计划书已拆分（`PROJECT-PLAN.md` 总入口 + PHASE1/PHASE2 分册）并记录 DEC-P2-1…6；README、USER-GUIDE、TESTER-GUIDE 等仍保持“v1 已验收、二阶段未实现”的口径，W17/M13 前不得把二阶段写为可用。W17 负责最终支持矩阵/文档，W0 审核。

| 文档 | 必须随二阶段更新的任务（W17 负责，W0 审） | 不可做 |
|---|---|---|
| `README.md` | v1 状态保持；待 M13 后改“平台/工作站”列表为最终确认矩阵；加入 Linux 安装/卸载/自启、Codex/WorkBuddy 安装与信任步骤、doctor/证据 v2、未支持/降级链接；不要现在把 T 写成已完成 | 不在 M13 前宣称 Linux/Codex/WorkBuddy 支持；不把 W9 写成完成 |
| `docs/USER-GUIDE.md` | 按最终平台拆章节/Linux 路径与权限/KEK 选择与 file-degraded 警示、WorkBuddy surface/版本、Codex hook 信任/`/hooks`、真实降级、恢复/备份/卸载、安全说明更新；M2.6 状态保持 | 不继续写“仅 Windows+DSH”、不写“绝对防绕过” |
| `docs/TESTER-GUIDE.md` | 双 OS 隔离步骤、真实宿主不写 live/无真实凭据、fake KEK provider、新 AC/验证命令、v1 golden/兼容测试、失败/跳过判读、清理步骤 | 不把 CI 未覆盖/假宿主当真实 E2E |
| `docs/INSTALL.md` | Linux XDG/systemd user/XDG autostart、卸载回滚、doctor、codex/WorkBuddy 安装计划与备份，保留 Windows v1 段；最终发行版/surface 版本表 | 不把 DEC 未纳入的发行版或 WorkBuddy Desktop Linux 第三方安装当官方支持 |
| `docs/OFFLINE-REVIEW.md` / `docs/REDTEAM.md` / `docs/PERFORMANCE.md` | v2 证据与 verifier 兼容/错误码、新 knownGaps、红队新增项、双 OS 性能原始口径与实测值；保留 v1 历史结果 | 不改写历史结果；不把未测当通过 |
| `AGENTS.md` / `docs/PROGRESS.md` / `docs/WORKSTREAMS.md` | 状态更新只有 W0；新流完成后填证据、契约变更、下一棒 | 功能会话不改台账；不得伪造验收日期/tag |

---

## 16. 二阶段开工门禁（W0 检查）

1. 用户已确认全部推荐项，W0 已写入 v0.3.0 冻结记录与 `DEC-P2-1…6`（`docs/PROJECT-PLAN-PHASE2.md` §27.2）；计划书已拆分。M8/W10 已验收（commit `8048869`，62 files / 573 tests，CI success）；无需重复确认。
2. **下一棒 W11/M9**；W11 的契约变更单独评审/合入，v1 基线门禁全绿。W11 未通过 W0 复验前，W15–W17 不开工写代码（W12–W14 可按依赖由 W0 决定并行，不完成整体验收）。
3. 每个会话启动前检查：live profile 未动（没有新增 shield/测试配置）、只写独占目录、无真实凭据、目标版本冻结、commit/证据。
4. M8–M12 每个出口由 W0 复验后更新 `PROGRESS`；M13 出口后 W0 才写“二阶段已验收”与总验收报告。**本文件当前没有二阶段 ✅。**
