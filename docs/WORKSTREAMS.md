# 阶段性功能开发的约束表（Workstreams）

> 配套：`docs/PROJECT-PLAN.md`（需求与验收的唯一来源）· `AGENTS.md`（仓库级会话须知）
> 目的：把每个功能大类交给一个独立会话，用「目录所有权 + 冻结契约 + 追加式扩展点」避免互相修改。
> 状态：2026-12-14 M0 骨架已落地；M1 起按本表施工。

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
| `docs/PROJECT-PLAN.md`、`docs/WORKSTREAMS.md`、`AGENTS.md`、`README.md` | 计划、分工与说明 | W0（可提议，不直接写） |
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
开工前读：AGENTS.md → docs/WORKSTREAMS.md → docs/PROJECT-PLAN.md 的 §4.1、§5.2–§5.5、§6.7（含 6.7.1）、§8、§9.2、§11 M1。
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
开工前读：AGENTS.md → docs/WORKSTREAMS.md → docs/PROGRESS.md §3.1（M1 验收遗留 F-1…F-4）→ docs/PROJECT-PLAN.md 的 §3.2、§3.3、§5.4、§6.1、§6.7、§7.1、§11 M2。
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
开工前读：AGENTS.md → docs/WORKSTREAMS.md → docs/PROGRESS.md §3.1（F-5、F-6）→ docs/PROJECT-PLAN.md 的 §3.1、§4.1、§11 M2.5 与 AC-L。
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
开工前读：AGENTS.md → docs/WORKSTREAMS.md → docs/PROGRESS.md §3.1 → docs/PROJECT-PLAN.md 的 §3.2、§6.8、§11 M2.6 与 AC-U。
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
开工前读：AGENTS.md → docs/WORKSTREAMS.md → docs/PROGRESS.md §3.1 → docs/PROJECT-PLAN.md 的 §6.2、§7.1、§11 M3。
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
开工前读：AGENTS.md → docs/WORKSTREAMS.md → docs/PROGRESS.md §3.1/§3.2（P-2/P-3 的集成接法）→ docs/PROJECT-PLAN.md 的 §6.3、§11 M4。
可写：packages/app/**、apps/studio/src/features/app/**、apps/cli/src/commands/app.ts；追加式：commands/index.ts、policy/src/rules/index.ts、daemon/src/modules.ts、studio/src/features/index.ts（四处仅追加）。
按 P-2/P-3 模式预授权的集成触点：packages/adapters/dsh/**（types/config/policy-compile 增加 app 段与 features.app、调用 @boundary-manager/app 的校验/规则编译并入快照；package.json/tsconfig 加 workspace 依赖与项目引用，并执行 node .local\pnpm\package\bin\pnpm.cjs install 更新锁文件）、apps/studio/src/pages/OverviewPage.tsx（app 卡片可切换）、apps/studio/src/shared/api.ts（如需新调用封装）、apps/studio/server/api.mjs（如需 app 配置同步到 daemon；不改 W8 鉴权）、相关测试。其余只读；超出范围写契约变更请求。
目标：软件清单（注册表/AppX/安装目录）；WMI 进程采样与新增进程事件；禁用命中时杀进程并联动中断；人类自行启动不误杀；Studio 页；CLI 命令；**把 app 规则接入配置校验 → 快照编译 → 插件 evaluate（与 net 相同接法），并补「配置→编译→快照→evaluate(app.launch)」联调测试**。
出口：AC-A-1…5 全绿；采样开销达标；杀进程失败要如实上报；端到端 app 规则生效有证据。
完成标准：npm run verify 全绿；已 commit（建议 feat(m4): ...）；汇报含 AC 清单、证据、契约变更请求、遗留风险。
```

### W5

```text
你是 Boundary Manager 的 W5 会话：加密库 + 双因素认证（里程碑 M5）。
开工前读：AGENTS.md → docs/WORKSTREAMS.md → docs/PROGRESS.md §3.1/§3.2（P-2/P-3 的集成接法）→ docs/PROJECT-PLAN.md 的 §6.4、§6.5、§9、§11 M5、AC-V、AC-2。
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
开工前读：AGENTS.md → docs/WORKSTREAMS.md → docs/PROGRESS.md §3.1/§3.2（集成接法）→ docs/PROJECT-PLAN.md 的 §6.6、§11 M6、AC-S。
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
开工前读：AGENTS.md → docs/WORKSTREAMS.md → docs/PROGRESS.md §3.1（F-1/F-7/F-10/F-11）→ docs/PROJECT-PLAN.md 的 §9、§11 M7、§12、§13。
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
