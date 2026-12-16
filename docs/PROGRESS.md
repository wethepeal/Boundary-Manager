# 进度与验收台账

> 维护者：W0 / lead 会话（本文件与 `docs/PROJECT-PLAN*.md`、`docs/WORKSTREAMS.md` 同属 W0 维护；功能会话只读）。
> **2026-12-17 二阶段状态**：用户已确认全部推荐项，范围冻结为 `v0.3.0`（`docs/PROJECT-PLAN-PHASE2.md` §27.2 的 `DEC-P2-1…6`）；计划书已拆为第一阶段/第二阶段分册。**M8 契约与平台抽象（W10）✅ 已验收**（commit `8048869`，62 files / 573 tests，CI success）；M9–M13 / W11–W17 **仍全部 ⬜ 未开始**，下一棒 W11。v1 M0–M7 的 ✅ 记录保持原样；M2.6/W9 仍 ⬜ 未开始。
> 用法：每轮功能会话结束后，你回到 lead 会话；lead 按 §4 检查 → 更新 §1–§3 → 给出下一个功能大类的启动提示词。

---

## 1. 里程碑看板

状态图例：⬜ 未开始 / ⏳ 进行中 / 🔍 待验收（会话已交回）/ ✅ 已验收 / ❌ 验收未通过

| 里程碑 | 工作流 | 状态 | 验收日期 | 验收结论 | 证据 / 备注 |
|---|---|---|---|---|---|
| M0 工程骨架 | W0 | ✅ 已验收 | 2026-12-14 | 通过 | commit `b59b922`；CI run #1 success；本地 `verify` 通过；tag `m0` |
| M1 策略内核 + 审计链 + 证据包 | W1 | ✅ 已验收 | 2026-12-15 | 通过（4 项非阻塞遗留，见 §3.1） | commit `1251d2f`；188 tests / 9 files；bench p95=157µs；tag `m1` |
| M2 生成器 + DSH 适配 + 守卫目录 | W2 | ✅ 已验收 | 2026-12-15 | 通过（遗留见 §3.1；含 1 项需补的 Studio 安全基线） | commit `26bd056`（W2）+ W0 集成提交；241 tests / 14 files；Studio typecheck + vite build；实测 `bm build` → 解压 → 加载 bundle → Studio 页面操作；tag `m2` |
| M2.5 本地启动器与隔离开发环境 | W8 | ✅ 已验收 | 2026-12-15 | 通过（AC-L-1 冷启动已补测；Ctrl+C 手工中断未独立实测） | commit `b236893`；244 tests；实测 `npm run dev`、`start-bm.cmd`、`--rebuild`、token/401/Host/Origin、退出回收、无 `node_modules` 冷启动自动安装；tag `m2.5` |
| M2.6 前端界面打磨 | W9 | ⬜ 未开始（按需/横向） | — | — | 可多轮；启动卡见 `WORKSTREAMS.md` §6-W9；只改 Studio 表现层，不改功能 |
| M3 网络与浏览器 | W3 | ✅ 已验收 | 2026-12-15 | 通过（深层浏览器通道依赖 CDP 桥属已知边界；后置项见 §3.1） | commit `def16fc` + P-2 `bed56aa` + P-3 `07f5885` + 依赖声明修复 `dc8b158`；332 tests / 24 files；AC-N 包级 + 端到端（配置→编译→快照→evaluate）；CI success（`dc8b158`）；tag `m3` |
| M4 软件禁用 | W4 | ✅ 已验收 | 2026-12-15 | 通过（附 F-10 非阻塞观察项） | commit `af41b0f` + lead 修复 `994f910`；373 tests / 31 files；AC-A-1…5；Windows 真机 `app sample` 352 进程/10.6ms、`app list` 626 应用；Studio 软件禁用页渲染正常；本地 verify 连续 2 次全绿 |
| M5 加密库 + 2FA | W5 | ✅ 已验收 | 2026-12-15 | 通过（真实 DSH 内 MCP/2FA 端到端随 F-7 后置；TOTP 真机流程仅单测） | commit `bb2a457`；431 tests / 39 files；真实 DPAPI + 注入 + 2FA 读 + 租约一次性 + 脱敏 + 无明文落盘 + 换 KEK 拒解实测；CI success（`3cc9312`）；tag `m5` |
| M6 脱敏扫描 | W6 | ✅ 已验收 | 2026-12-16 | 通过（真实 DSH 安装不属于本里程碑；扫描页仅本机浏览器实测） | commit `6d881f4`；479 tests / 50 files；模拟仓库实测：默认脱敏（JSON/MD/SARIF 均无明文）、git 历史命中（historyOnly=true / inHead=false / commits）、`--fail-on L4` 退出码 2、白名单模式列出未扫描项、10 万行扫描 161ms；Studio 扫描页渲染 0 错误；CI success（`692fede`）；tag `m6` |
| M7 硬化与交付 | W7 | ✅ 已验收 | 2026-12-16 | 通过（红队 13/14 被拦或明确记为已知洞；新发现 F-12/F-13 记入 §3.1 收尾） | commit `8522e7f`；522 tests / 56 files；`docs/{E2E-DSH,INSTALL,M7-DELIVERY,OFFLINE-REVIEW,PERFORMANCE,REDTEAM}.md`；lead 复跑 bench 四项全 PASS（策略 p95 0.323ms、端到端 p95 0.514ms、daemon 内存 61.83MB、启动 305.58ms）；核对 live `web` profile 无 shield、`w7e2e/w7rollback/w7probe` 已清理、Startup 无残留自启项；F-1/F-7/F-10/F-11 收口；lead CI 修复 `9b1d40e`（8.3 短名模拟用例仅 Windows 运行）；CI success（`9b1d40e`）；tag `m7` |

### 1.1 二阶段里程碑台账（M8 已验收；M9–M13 未开始）

> 依据 `docs/PROJECT-PLAN-PHASE2.md` v0.3.0 §24 / `docs/WORKSTREAMS.md` §11–§14。只有 W0 复验真实证据后才能改状态/填日期；用户已于 2026-12-16 接受全部推荐项（`DEC-P2-1…6`）。M8 只验收契约与平台抽象，不代表 Linux/Codex/WorkBuddy 实现；M9–M13 仍无证据。

| 里程碑 | 工作流 | 状态 | 验收日期 | 验收结论 | 证据 / 备注 |
|---|---|---|---|---|---|
| M8 契约与平台抽象 | W10 | ✅ 已验收 | 2026-12-17 | 通过（仅契约层；**不宣称 Linux/Codex/WorkBuddy 已实现**） | 实现 commit `8048869`；lead 复跑 `npm run verify` 全绿：**62 files / 573 tests**（其中 6 个 W10 定向合同测试文件 / 46 tests）；CI run `49842863507` success；AC-P2-C-1…5 全通过；tag `m8` / demo tag `v0.3.0-demo.1`；证据见 §2.1/§3.3 与 `packages/core/CONTRACT-P2.md` |
| M9 Linux 运行基座与系统集成 | W11 | ⬜ 未开始（下一棒 W11） | — | — | `AC-P2-LX-1…8`；依赖 M8；DEC-P2-1 已冻结 Tier 1 |
| M10 Linux 凭据与功能适配 | W12–W14 | ⬜ 未开始 | — | — | `AC-P2-KEK/FS/PROC/APP/NET/SCAN`；可与 M9 部分并行 |
| M11 Codex 适配 | W15 | ⬜ 未开始 | — | — | `AC-P2-CDX-1…8`；DEC-P2-3 只做 Codex CLI；精确版本 W15 起点钉住 |
| M12 WorkBuddy 适配 | W16 | ⬜ 未开始 | — | — | `AC-P2-WB-1…8`；DEC-P2-2 两个 surface；精确 CLI 版本 W16 起点钉住 |
| M13 二阶段硬化与交付 | W17 | ⬜ 未开始 | — | — | `AC-P2-EV/MIG/RT/PERF/CI/DOC/DEL`；出口后 W0 才写总验收报告 |

> v1 的 M2.6/W9 仍保持上表 ⬜ 未开始（按需，不因二阶段启动而完成）；v1 M0–M7 状态与证据未改。

---

## 2. AC 验收台账

**规则**：只有拿到可复现证据（测试文件/命令 + 输出摘要）才能标 ✅；没有证据一律记「未验证」，不能靠汇报文本自证。

| AC 组 | 验收项 | 归属 | 状态 | 证据 |
|---|---|---|---|---|
| 守卫目录 | AC-G-1…8 | W2 | ✅（AC-G-4 真实 DSH 已由 W7 实测，见 F-7；W7 新发现解析误报 F-12） | `packages/guard/test/guard.test.ts`（28，含 AC-G-2、junction/8.3 边角）；`packages/adapters/dsh/test/adapter.test.ts`（AC-G-1/4/7 钩子）；`generator.test.ts`（AC-G-6/7 联调）；`apps/studio/test/server-api.test.ts`（AC-G-8）；p95=154µs（1000 规则，AC-G-5）；真实 DSH：`docs/E2E-DSH.md` §4（read deny、write interrupt） |
| 网络与浏览器 | AC-N-1…6 | W3 | ✅（深层通道需 CDP 桥，属已知边界） | `packages/net/test/*`（70）；`packages/adapters/dsh/test/{net-integration,adapter}.test.ts`（配置→编译→快照→evaluate；web_fetch 与 Playwright navigate 均 deny）；`apps/studio/test/server-api.test.ts`（保存 net 配置→features.net 与 bmd 同步）；CDP 桥内部接线测试 |
| 软件禁用 | AC-A-1…5 | W4 | ✅（真实杀进程未手工实测） | `packages/app/test/daemon.test.ts`（AC-A-2…5：假进程提供器下的检测/终止/人类不误杀/killFailed/1000 进程开销）；`packages/adapters/dsh/test/app-integration.test.ts`（AC-A-1 插件 pre-execute deny + 后台命中→入队中断→插件取消会话）；真机只读验证：`app sample` 352 进程、`app list` 626 应用（exit 0） |
| 加密库 | AC-V-1…6 | W5 | ✅ | `packages/vault/test/{service,store,rule-module,totp,twofa}.test.ts`、`packages/crypto/test/crypto.test.ts`、`packages/adapters/dsh/test/vault-integration.test.ts`（AC-V-6）；lead 实测：3 个测试密码文件写入→列表无明文→注入执行哈希一致→打印明文被 `[redacted:secret]`→2FA 批准后 `secret read` 一次成功→同租约复用失败→data 目录无明文→换 KEK 报 `BM_VAULT_KEY_MISMATCH` |
| 双因素认证 | AC-2-1…5 | W5 | ✅（W7 真实 DSH 中 TOTP 批准已有实测；lease 需人工回填、默认 30s TTL 偏紧为运维注意项） | `packages/vault/test/twofa.test.ts`、`totp.test.ts`；lead 实测 challenge 创建（TTL 120s）→ `--confirm` 批准 → 一次性 lease → 复用触发 `2fa-lease-reused` 告警审计；真实 DSH：`docs/E2E-DSH.md` §5（挑战→TOTP 批准→lease 读取） |
| 脱敏扫描 | AC-S-1…6 | W6 | ✅ | `packages/scan/test/*`（AC-S-1 样本集、AC-S-2 git 历史、AC-S-3 性能与中断、AC-S-4 报告默认无明文、AC-S-5 白/黑名单、AC-S-6 无网络/LLM 默认关闭）；`apps/cli/test/scan.test.ts`、`apps/studio/test/scan-api.test.ts`、`packages/adapters/dsh/test/scan-integration.test.ts`；lead 模拟仓库实测：5 条命中（含仅存在于历史的 `.env` AWS key，2 个 commit）、3 格式报告 0 明文、退出码与白名单、10 万行 161ms |
| 审计 | AC-AU-1、AC-AU-2 | W1 | ✅ | AC-AU-1：`packages/daemon/test/audit-store.test.ts`（逐位篡改定位）；AC-AU-2：无删除/编辑 API + `host.test.ts` 路由面断言（插件工具面在 M2 继续保证） |
| 证据包 | AC-EV-1…5 | W1 | ✅（含 M2 联调） | `packages/evidence/test/{bundle,overlap,chain}.test.ts`、`packages/daemon/test/export.test.ts`；`generator.test.ts` 的 AC-EV-1/4 联调；CLI `bm evidence export/verify` |
| 生成器 | AC-ST-1…4 | W2 | ✅（口径注意 F-8） | `packages/adapters/dsh/test/{generator,adapter}.test.ts`；实测 `bm build` 产物 ZIP 可被标准解压、`bundle/index.js` 可被 Node 加载、产物无密钥明文 |
| 启动器 | AC-L-1…6 | W8 | ✅（AC-L-1 冷启动已补测；Ctrl+C 手工中断未独立实测） | `apps/studio/test/server-api.test.ts`（401/Host/Origin/token 换 cookie）；实测 `npm run dev -- --no-open`、`start-bm.cmd --no-open`、`node scripts/dev.mjs --rebuild`、无 `node_modules` 冷启动（自动安装依赖并启动）：独立数据目录 `.local/dev-data`、随机/固定端口、一次性 token → cookie、未认证 401、错误 Host 403、无 Origin 的 POST 403、子进程随启动器退出而回收 |
| 前端界面打磨 | AC-U-1…4 | W9 | ⬜ | — |
| 硬化与交付 | M7 出口（红队/安装卸载/doctor/性能/证据包） | W7 | ✅（已知洞与口径收尾见 F-13） | `docs/REDTEAM.md`（14 项：拦住 8、仅审计 1、已知洞 5；`tests/redteam/*` 25 用例）；`docs/E2E-DSH.md`（真实 DSH 安装/拦截/中断/MCP/2FA/卸载）；`tests/e2e/{doctor,evidence-cli}.test.ts`；`scripts/bench.mjs` 复跑全 PASS；`bm doctor`、`bm evidence verify --trusted-key` 已实测 |
| 路径直达 | AC-G-9 | W2 | ✅ | commit `7f13a9e`；`apps/studio/test/server-api.test.ts`（含 `/api/fs/resolve` 与「新增只读路由仍受 W8 鉴权保护」）、`path-input.test.ts`；`npm run verify` 全绿 |

### 2.1 二阶段 AC 台账（M8 已验收；其余未验证）

> 完整 AC 定义见 `docs/PROJECT-PLAN-PHASE2.md` §23。当前只有 **AC-P2-C-1…5** 有证据并标 ✅；M9–M13 的 AC 仍未验证。功能会话不能改本表，W0 仅在收到可复现证据后更新。

| AC 分组 | 归属 | 状态 | 证据 |
|---|---|---|---|
| AC-P2-C-1…5（契约/能力/SPI/provider/版本） | W10 | ✅ 已验收 | `packages/core/test/contract-p2.test.ts`(12)、`packages/adapters/sdk/test/adapter-sdk.test.ts`(7)、`packages/platform/test/platform.test.ts`(11)、`tests/contract/{adapter-v2,platform-boundary,version-policy}.test.ts`(7/4/5) 共 6 files / 46 tests 全绿；`npm run verify` 62 files / 573 tests 全绿；CI run `49842863507` success；契约说明 `packages/core/CONTRACT-P2.md`；commit `8048869` |
| AC-P2-LX-1…8（Linux 运行/XDG/鉴权/浏览器/安装自启/doctor/CI/v1 回归） | W11（LX-8 联合 W17） | ⬜ 未验证 | — |
| AC-P2-KEK-1…5（Secret Service/fail-closed/显式降级/Windows 回归/vault） | W12 | ⬜ 未验证 | — |
| AC-P2-FS-1…2、PROC-1…2、APP-1…2（POSIX 路径、allowlist、/proc、终止、清单） | W13 | ⬜ 未验证 | — |
| AC-P2-NET-1、SCAN-1…2（Linux 网络/CDP、扫描） | W14 | ⬜ 未验证 | — |
| AC-P2-CDX-1…8（Codex 探测/真实拦截/审批/MCP/安装/降级/证据） | W15 | ⬜ 未验证 | — |
| AC-P2-WB-1…8（WorkBuddy surface/安装/拦截/审批/输出/vault/降级/Linux） | W16 | ⬜ 未验证 | — |
| AC-P2-EV-1…3、MIG-1…2、RT-1、PERF-1、CI-1、DOC-1、DEL-1（交付） | W17 + W0 | ⬜ 未验证 | — |

---

## 3. 契约变更记录

| 日期 | 变更 | 原因 | 影响范围 | 落地提交 |
|---|---|---|---|---|
| 2026-12-15 | 根 `verify` 增加 Studio typecheck 与 `vite build`（新增 `typecheck:studio` / `build:studio` 脚本） | Studio 在 M2 才创建，此前不在根 `tsc -b` 与 CI 覆盖内 | 根 `package.json` / CI 行为 | 本轮 W0 集成提交 |

### 3.1 验收遗留（非阻塞，按序处理）

| # | 事项 | 建议处理 | 影响 |
|---|---|---|---|
| F-1 | `bm evidence verify` 未暴露信任锚：`@boundary-manager/evidence` 已支持 `trustedPublicKeyPem`，但 CLI 没有 `--trusted-key`；默认 verify 只证明「包内自洽」，不能证明「由某台已知设备签发」 | W1 小补丁（加 CLI 参数）或并入 M7 证据包增强；**W7 收口（已预授权 evidence CLI）** | ✅ 已解决（W7 `8522e7f`：`verify --trusted-key <pem>`；`tests/e2e/evidence-cli.test.ts`；`docs/OFFLINE-REVIEW.md`） |
| F-2 | `bm evidence export --session <id>` 的 sessionId 是标签；事件集是时间范围内的连续链段（可能包含其他会话事件），summary 写「目标会话」有误读风险 | 已在 Studio README、API 文案与页面写明（W2） | ✅ 已处理 |
| F-3 | 策略快照 HMAC 验签密钥如何下发到插件且不进入压缩包 | 插件运行时从本机 daemon 数据目录读取 `device-key.json`，`install.ps1` 检查密钥存在，DETAIL 写明「密钥不随包下发」（W2） | ✅ 已处理（符合计划书 §9.1 信任模型） |
| F-4 | W1 交回时未 commit/push、未附最终汇报 | 已写入 `WORKSTREAMS.md` §1 要求；W2 已按规定 commit | ✅ 已处理 |
| F-5 | Studio 缺一次性 token 入口与随机端口 | W8 已完成：随机端口、`/?token=` 换 HttpOnly + SameSite=Strict 签名 cookie、Host/Origin 校验、未认证 `/api/*` 401（AC-L-4） | ✅ 已处理 |
| F-6 | Studio 缺 `bm studio` 命令与 README 启动命令错误 | W8 已完成：`bm studio` 命令、README 修正为 `npm run dev` / `start-bm.cmd` | ✅ 已处理 |
| F-7 | 真实 DSH 0.3.0-rc.1 的安装 / 拦截生效 / 会话中断端到端没有留下仓库证据：现有验证是结构校验 + 假 ctx 单测；AC-G-4 的「真实会话中终止本轮」未验证（`cua/operation-prepare` 拒绝不阻止操作这一 DSH 行为已在 DETAIL 写明） | 依赖真实 DSH 环境（会改动当前 profile）：**后置到 M7 总验收**（W7 安装/卸载实测，先备份 profile、验后恢复），或由用户手动安装一次补证据 | ✅ 已实测（W7 `8522e7f`；`docs/E2E-DSH.md`：真实 DSH 隔离 headless profile 安装；read deny、write interrupt → `turn_end kind=hook` 且文件未创建；live `web` profile 未启用 shield、测试 profile 已清理） |
| F-8 | 产物中的守卫规则路径以 `pathParts` 分段存储：不出现完整绝对路径字符串（满足 AC-ST-4 字面口径），但分段仍包含本机目录名 | 对外口径只说「不含密钥素材与未分段的本机绝对路径」，不要称「不含任何本机路径信息」 | 低（方向已记） |
| F-9 | Studio dev middleware 模式 `favicon.ico` 404（控制台噪声，静态产物模式无此问题） | **移交 W9（可选，改 index.html 加 favicon）** | 低 |
| F-10 | `app` 后台监控默认 `monitor=true`：全新数据目录下 bmd 在「功能未启用、未做过配置同步」时也会每 2s 采样（Studio 页却写「features.app=false：bmd 也不会启动进程采样」；沙箱下表现为持续 `spawn EPERM` warn）。经 Studio 保存后会被同步为 `monitor=false`，所以仅初始态不一致 | **W7 收口**：daemon 初始缺省 `monitor=false`，或启动时按配置功能开关同步，或修正 Studio 文案（预授权 `packages/app/src/{config,daemon}.ts` 及测试） | ✅ 已解决（W7 `8522e7f`：无 `app-policy.json` 时默认 `monitor=false`；显式同步后恢复；`packages/app/test/daemon.test.ts` 覆盖） |
| F-11 | 真实 DSH 内 `bm.secret.*` MCP 工具与 2FA 交互的端到端未验证（MCP stdio 桥随产物下发、读取 runtime.json；本机实测停留在 daemon `/mcp` 之外与单元/集成测试层） | 随 F-7 后置 M7 或用户真实安装一次补证（**W7 收口**） | ✅ 已实测（W7 `8522e7f`；`docs/E2E-DSH.md` §5：DSH 内 `bm.secret.list/read` → 2FA 挑战 → TOTP 批准 → lease 读取成功；注意：lease 需人工回填、默认 30s TTL 偏紧，测试调到 300s） |
| F-12 | W7 红队新发现的解析误报 bug：`parseShellCommand` 把非命令头的非选项 token 一律当路径（`Get-Content -Encoding UTF8 <allowed>` 额外产生 `fs.read work/utf8`，`-TotalCount 1` 同理）；默认拒绝策略下可能误拒正常命令、增加审计噪声 | **交 W2 小补丁**：`packages/adapters/dsh/src/normalize.ts` 跳过已知选项值/只解析路径参数位置，补回归测试；见 `docs/REDTEAM.md` 发现 F1 | ✅ 已收口（W2 `9414879`；`adapter.test.ts`「已知取值选项的值不产生伪路径」+ 红队 F1 回归；527 tests 全绿） |
| F-13 | 证据包/计划书的「已知洞 + 缓解」与实际覆盖不一致（W7 红队发现）：① `encoded-or-obfuscated-access` 的「高熵串检测 + 行为序列」未接入 shell/热路径；② `third-party-cli-exfiltration` 的「出站检测」只覆盖浏览器/CDP，shell CLI 不产生 net 动作；③ `plugin-or-profile-tampering` 的「安装时写入文件哈希、启动自检、变更告警」未找到启动自检/告警实现（安装脚本只有产物完整性预检与幂等）；④ `shell-arbitrary-command` 的「金丝雀告警」未检索到实现；⑤ 新已知洞 `rt-env-file-rename`、`rt-payment-form-encoding`（以及配置局限 `rt-hash-only-repackage`）尚未进 `KNOWN_GAPS`/declaration | **交 W1 小补丁**：按源码核实后修订 `KNOWN_GAPS` 的 `mitigation` 文案，并**按 lead 决定把上述 3 个 rt-* 纳入 KNOWN_GAPS**，同步 evidence 测试与 `docs/OFFLINE-REVIEW.md`；W0 同步修订 `docs/PROJECT-PLAN.md` §9.4 与总验收报告口径 | ✅ 已收口（W1 `94cbcb7`：KNOWN_GAPS 9 项、mitigation 按实际改写；证据包测试 + CLI e2e 更新；527 tests 全绿）；W0 已于 2026-12-16 在计划书 v0.3 把 §9.4 校正为与 declaration 一致的 9 项。**总验收报告仍未产出**（本轮是二阶段规划，不是总验收） |

### 3.2 增量任务（非里程碑补丁）

| # | 任务 | 来源 / 验收 | 归属 | 状态 |
|---|---|---|---|---|
| P-1 | 守卫目录页目录树卡片增加「路径直达」输入框：输入绝对路径可直接展开并选中该目录（类似文件资源管理器地址栏），选中后可照常编辑 r/w/e | 用户 2026-12-15 提出；**AC-G-9**；不改变现有功能 | W2 | ✅ 已验收（commit `7f13a9e`；新增受鉴权保护的 `/api/fs/resolve`；未改 W8 鉴权逻辑） |
| P-2 | **把 M3 网络规则接入既有链路（集成补丁）**：① `adapter-dsh` 配置模型接受 `net` 段与 `features.net=true` 并调用 `validateNetPolicy`；② `compileBoundaryPolicy` 在 net 开启时把 `compileNetPolicyRules(config.net)` 并入快照规则；③ Studio Overview 的 net 卡片改为可用/可切换、net 页保存时启用 `features.net`；④ Studio 保存配置后 best-effort 同步 net 段到运行中的 bmd（`PUT /v1/net/config`），失败要在 UI 可见；⑤ 补「配置→编译→快照→evaluate(web_fetch)」与 Studio 保存联调测试 | 验收发现：`compileBoundaryPolicy` 对含 net 的配置产出 `rules=[]`；`validateBoundaryConfig({features:{net:true}})` 返回 `BM_FEATURE_NOT_IMPLEMENTED`；Studio net 页只写 config.yaml、Overview net 卡片仍是「后续里程碑」 | W2（预授权：`packages/adapters/dsh/**`、`apps/studio/src/pages/OverviewPage.tsx`、`apps/studio/src/features/net/index.tsx` 仅保存/启用/同步相关、`apps/studio/server/api.mjs` 不改鉴权、相关测试；`packages/net/**` 只读） | ✅ 已验收（commit `bed56aa`；330 tests；实测 `compileBoundaryPolicy` 产出 net 规则、`web_fetch` 被 deny；Studio 保存→features.net→bmd 同步测试） |
| P-3 | Playwright MCP 浏览器工具接入 URL 规则：`mcp__playwright__browser_navigate` 与 `browser_tabs(action=new + url)` → `net.navigate`；DETAIL 同步更新 | 验收发现：`normalize.ts` 未映射 Playwright MCP 工具（计划 §6.2.2 工具参数通道必选），浏览器导航不经 URL 名单判定 | lead 直接修复（W2 文件的小集成补丁；`packages/adapters/dsh/src/normalize.ts`、DETAIL 模板、测试） | ✅ 已验收（commit `07f5885`；adapter.test + net-integration.test 覆盖；332 tests） |
| P-4 | 修复 daemon 随机端口偶发落到 Fetch 禁用端口（bad port）导致的偶发 `fetch failed`（host.test、Studio appSync 测试；Studio/CLI 也可能随机连不上）；Studio 测试假 daemon 同步避开 | 验收 W4 时发现（`host.test.ts` 随机端口 6000/6666 等 ⇒ `TypeError: fetch failed / bad port`） | lead 直接修复（`packages/daemon/src/host.ts`、`host.test.ts`、`apps/studio/test/server-api.test.ts`） | ✅ 已验收（commit `994f910`；新增 `isFetchBlockedPort` 与随机端口测试；373 tests 连续 2 次全绿） |

### 3.3 二阶段契约变更记录（M8/W10 已落地）

> W10/M8 已于 2026-12-17 验收（commit `8048869`）。详细条款/结论见 `docs/PROJECT-PLAN-PHASE2.md` §17.5 与 `packages/core/CONTRACT-P2.md`。这里只记录已落地的**契约层**；Linux/Windows provider、适配器与 v2 verifier 实现仍是后续 W11–W17 的工作。

| 提案 | 内容摘要 | 兼容策略 | 状态 | 落地提交 |
|---|---|---|---|---|
| C-P2-01 | `AdapterId` 增加 `workbuddy`，保留 `dsh`/`codex`/`claude-code`；`claude-code` 仍为不可选占位 | additive；v1 配置仍合法 | ✅ 已落地/验收 | `8048869` |
| C-P2-02 | 新增结构化 capability report（host/surface/version/level/evidence/trust）；旧 `PlatformInfo.capabilities` 保留 | additive；unknown 不等于支持 | ✅ 已落地/验收 | `8048869` |
| C-P2-03 | 新增 versioned `AdapterV2` additive SPI（探测/规范化/生成/可审阅安装/验证/卸载）；DSH 兼容 facade | additive；不重写已验收 DSH | ✅ 已落地/验收 | `8048869` |
| C-P2-04 | `ActionOrigin` 可选 `adapterId`/`surface`/`toolCallId` 等 | 旧事件 canonical hash 不变；新 adapter 必填 adapterId | ✅ 已落地/验收 | `8048869` |
| C-P2-05 | Evidence v2 并行格式：host/adapter/surface/capability/KEK/hook trust/v2 gaps；v1 9 项与格式 1 冻结 | 新 verifier 支持 v1+v2；不向 v1 gaps 追加；旧 verifier 不读 v2 | ✅ 契约类型已落地；**v2 verifier 实现待 W17** | `8048869` |
| C-P2-06 | 版本常量：新增 `ADAPTER_CONTRACT_VERSION=2`；`PROTOCOL_VERSION`/`CONFIG_SCHEMA_VERSION` 仅在真实破坏性变更时升版 | 无 ADR 不改既有 wire/config 语义 | ✅ 已落地/验收 | `8048869` |
| C-P2-07 | `KekProvider` 能力/错误分类扩展；Linux 默认不再返回 `file-degraded` | 保持 Windows DPAPI 与加密格式；不静默回退 | ✅ 契约接口已落地；**Linux/Win provider 实现待 W11/W12** | `8048869` |

---

## 4. 每轮回归检查（lead 执行）

```powershell
git status --short
git log --oneline <上一验收tag>..HEAD
git diff --stat <上一验收tag>..HEAD

# 冻结层是否被动过（输出应为空；除 W0 已备案的变更）
git diff <上一验收tag>..HEAD -- packages/core packages/adapters/sdk/src/index.ts `
  package.json pnpm-workspace.yaml tsconfig.base.json tsconfig.json vitest.config.ts `
  .npmrc .gitattributes .prettierrc.json .github docs/PROJECT-PLAN*.md docs/WORKSTREAMS.md AGENTS.md README.md

# 追加式共享文件只允许新增行，不允许改写已有行
git diff <上一验收tag>..HEAD -- apps/cli/src/commands/index.ts packages/policy/src/rules/index.ts `
  packages/daemon/src/modules.ts apps/studio/src/features/index.ts

node .local\pnpm\package\bin\pnpm.cjs install --frozen-lockfile
npm run verify
git fetch origin; git status -sb
```

**判定要点**

1. 冻结层 diff 必须为空（或仅为 W0 已备案的变更）；追加式文件只允许末尾新增。
2. `npm run verify` 全绿；对应 commit 的 CI 应为 success。
3. 汇报里的每条 AC 必须能在仓库里找到证据；缺证据 = 未验证。
4. 超出本流里程碑范围的功能改动 = 退回，不入账。
5. 契约变更请求 → 由 lead/W0 落地并记入 §3；破坏性变更同时 `PROTOCOL_VERSION + 1`。
6. 已验收的里程碑用 tag 标记（`m1`、`m2`…），后续 diff 以最近一个 tag 为基准。

---

## 5. 每轮回流时你给我什么

至少包含这三样（可直接贴回本会话，或说「W1 做完了，看仓库」）：

1. 新会话的**最终汇报**（`WORKSTREAMS.md` §7 格式：身份、改动、AC 清单 + 证据、verify 结果、未完成、契约变更请求、遗留风险）。
2. 是否已 push 到远端 / 在哪个 commit。
3. 任何需要 lead 判断的问题。

---

## 6. 验收通过后 lead 的动作

1. 更新 §1 看板与 §2 AC 台账（状态 + 证据）。
2. 打验收 tag（`m1`、`m2`…）并 push。
3. 按依赖关系确定下一个可开工的流（`WORKSTREAMS.md` §8），给出该流的启动提示词。
4. 若产出影响分工（新增包/扩展点/冻结契约），由 lead 更新 `WORKSTREAMS.md` 并记变更历史。
5. 全部里程碑完成后：出总验收报告（每个 AC 的证据索引、已知洞、v2 路线对照）。

---

## 7. 当前下一棒

**v1 基线**：M0–M7 已验收（tag `m7` → `9b1d40e`）；v1 基线 commit 为 `92ad2b4`；527 tests / 56 files 全绿；F-12/F-13 的代码/证据包收口已由 W1/W2 完成。v1 的 §9.4 已校正为与 `packages/evidence/src/declaration.ts` 一致的 9 项；计划书已拆为 `PROJECT-PLAN-PHASE1.md`（v1）/`PROJECT-PLAN-PHASE2.md`（二阶段）/`PROJECT-PLAN.md`（入口）。**总验收报告仍未产出**（规划轮不等于总验收，勿标完成）。

**二阶段（v0.3.0，范围已冻结；M8 已验收，其余未开工）当前待办**：

1. **M8 / W10 ✅ 已验收（2026-12-17）**：契约与平台抽象已落地，commit `8048869`；W0 复跑 `npm run verify` 得 **62 files / 573 tests** 全绿（其中 W10 定向 6 files / 46 tests），CI run `49842863507` success；AC-P2-C-1…5 全通过。该结果只说明契约层通过，**不表示 Linux/Codex/WorkBuddy 已实现**。
2. **下一棒：W11（M9，Linux 运行基座与系统集成）**。请开新会话并复制 `docs/WORKSTREAMS.md` §14 W11 卡的提示词（路径指向 `docs/PROJECT-PLAN-PHASE2.md`）；M8 通过后，W12–W14 可在不重叠目录按计划并行，但先以 W11 为当前派发项。W11 通过 W0 复验后才进入 M10/M11/M12 的对外验收。
3. W11 后按已确认顺序：W12–W14（Linux KEK/guard+app/net+scan）→ W15（kit+Codex，起点钉住精确 Codex CLI 稳定版）→ W16（Windows Desktop 5.8.3 + Windows/Linux WorkBuddy Code CLI，起点钉住精确 CLI 版本）→ W17（证据 v2、红队、性能、CI、文档）。
4. **可体验测试 demo**：当前 W10/M8 验收快照已打 tag **`v0.3.0-demo.1`**（GitHub prerelease；附 `m8` 里程碑 tag）。它可体验的是 v1 的 Windows + DSH 功能（M0–M7）；M8 只增加内部契约/测试，尚无新的用户侧 Linux/Codex/WorkBuddy 功能。**二阶段整体仍未完成**。发布说明见 `docs/RELEASE-v0.3.0-demo.1.md`。
5. **M2.6/W9 前端打磨（AC-U-1…4、F-9）** 仍为 ⬜ 未开始/按需可选；不得标完成。

**当前明确未验证**：Linux 真实运行/安装/自启、Secret Service KEK、`/proc` 软件禁用、Codex 真实 hook/MCP、WorkBuddy Desktop 5.8.3 / WorkBuddy Code CLI 的 hook/MCP/E2E、证据 v2 均无完成证据；`docs/PHASE2-RESEARCH.md` 仍是只读调研。下一棒是 **W11（M9）**，不是二阶段验收完成。
