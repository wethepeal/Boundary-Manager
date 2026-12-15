# Boundary Manager 性能实测（M7 / 计划书 §12）

> 日期：2026-12-16（Asia/Shanghai；最终采样时刻 `2026-12-15T16:44:16.885Z`）
> 被测构建：HEAD `30ab629` + 工作区当前改动（含 `packages/app/**` 的 F-10 未提交修复，见 §4）；`npm run build` 后运行。
> 脚本：`scripts/bench.mjs`（仅新增本脚本与本文件；未修改业务代码、阈值或其他文档）。

## 1. 环境与命令

| 项 | 值 |
|---|---|
| OS | Windows 11 Pro（`Windows_NT` release `10.0.22631`），x64 |
| Node | v24.11.0（V8 `13.6.233.10-node.28`） |
| CPU | 13th Gen Intel(R) Core(TM) i9-13900H（20 逻辑核） |
| 内存 | 65327.9 MB |
| PowerShell | Windows PowerShell 5.1.22621.6133（`powershell.exe`，读取进程内存） |
| 执行方式 | 仓库根目录，工作区临时数据目录 `.local/bench-data-<pid>`（已 gitignore，结束时删除） |

```powershell
# 先构建（脚本不会自动构建；产物缺失时会给出中文提示并退出）
npm run build

# 人读输出（本文件第 5 节引用本次结果）
node scripts/bench.mjs

# 机器可读输出；退出码 0=全部 PASS，1=存在 FAIL，2=脚本错误
node scripts/bench.mjs --json
```

脚本从仓库根经 `import.meta.url` 定位路径，动态导入各包 `dist` 公共入口（相对路径，不依赖根
`node_modules` 的 workspace 链接，也不依赖全局 pnpm）；构建产物缺失时会提示先执行 `npm run build`。
运行环境为 workspace-write 沙箱，子进程管道 stdio 会 `EPERM`，因此脚本用文件 fd 记录 bmd 日志、
用 PowerShell 写临时 JSON 文件读取进程信息，不改变被测 daemon 的行为。

## 2. 结果总表

阈值固定取自计划书 §12，未调整。百分比口径：p95 取升序样本第 `ceil(0.95×n)` 个（其余分位同理）。

| 指标 | 口径（摘要） | 阈值 | 本次实测 | 判定 |
|---|---|---|---|---|
| 策略求值 p95 | 1000 条 `guard` 路径规则；`compileGuardPolicy → compilePolicy → signSnapshot → createPolicyEvaluator`，默认规则模块注册表（guard/net/app）；`fs.read` 命中最后一条规则（level 6）；预热 200 次、采样 1000 次；外部 `performance.now()` 墙钟，单进程同步求值 | < 5 ms | p50 = **0.249 ms**，p95 = **0.413 ms**，p99 = **0.513 ms**（n=1000） | **PASS** |
| 端到端附加延迟 p95 | `ShieldRuntime.evaluateToolCall`（1000 规则签名快照 + 设备 HMAC 密钥）：真实 `normalizeDshTool` + 策略求值 + HMAC-SHA256 参数摘要 + 内存审计 sink 入队；`read`/`pwsh` 各预热 100 次、各采样 500 次（审计入队共 1500 条 = read 1 条/次 + pwsh 2 条/次）；`resolvePath` 注入纯词法 `normalizeGuardPath` 以排除磁盘 realpath；不含网络、磁盘与 DSH 宿主开销 | < 15 ms | read：p50 0.262 / p95 **0.376** / p99 0.656 ms；pwsh：p50 0.368 / p95 **0.682** / p99 0.863 ms；合并：p50 0.324 / p95 **0.595** / p99 0.777 ms | **PASS**（read、pwsh 各自 p95 与合并 p95 均 < 15 ms） |
| daemon 常驻内存 | 真实 spawn `packages/daemon/dist/bin.js`，`BM_DATA_DIR=.local/bench-data-<pid>`（每次全新目录）；`/v1/health` 返回 200 后空闲等待 2500 ms；`powershell.exe Get-Process -Id <pid>` 读取 **WorkingSet64**（另记 PrivateMemorySize64 / PeakWorkingSet64）；3 次独立运行，按最大值判定；MB = 1024×1024 字节 | < 150 MB | WorkingSet64：run1 **63.65 MB**，run2 **63.91 MB**，run3 **64.07 MB**；中位 63.91 MB，最大 **64.07 MB**。参考：Private 36.73–37.48 MB，PeakWorkingSet 64.97–65.26 MB | **PASS** |
| daemon 启动 | 同一 spawn 流程；从 spawn 调用前计时到首次 `/v1/health` 返回 200 并读完 JSON 的墙钟毫秒（读 `runtime.json` 的 token 后带 Bearer 访问）；每次运行前清空数据目录使 SQLite/设备密钥全新；包含 Node 启动、模块加载/注册、SQLite 初始化、runtime.json 写入、localhost HTTP 往返；轮询间隔约 5 ms；3 次取中位数判定 | < 1.5 s（1500 ms） | run1 **366.08 ms**，run2 **292.13 ms**，run3 **325.19 ms**；中位 **325.19 ms**，最大 366.08 ms；三次均 < 1500 ms | **PASS** |

本次四项全部 PASS；脚本退出码 0，临时数据目录 `.local/bench-data-<pid>` 每次运行后均已删除
（运行后确认目录不存在）。

## 3. 方法、边界与局限

### 3.1 策略求值（指标 1）

- 规则夹具：1000 条 `guard` 路径规则 `D:/bench/project-0 … project-999`，目标动作
  `fs.read` 访问 `D:/bench/project-999/file.txt`，命中最后一条规则（level 6，pass）。
  通过 `guard.compileGuardPolicy`（词法 `normalizeGuardPath`，不触碰文件系统）生成规则，再经
  `policy.compilePolicy`、`policy.signSnapshot`、`policy.createPolicyEvaluator` 走公开 API。
- 快照签名密钥为**合成基准密钥** `bench-synthetic-device-key-2026`（仅本次运行内使用，非真实凭证，
  未写入仓库）。固定 `now = 2026-12-16T00:00:00Z`，避免过期判断受时钟影响。
- 求值口径包含：快照 body 校验、默认模块派发、`guardRuleModule` 每次调用对 1000 条规则的解析
  与路径规范化/最长前缀匹配、模块间严格度比较。未包含：快照验签/加载（构造 evaluator 时完成）、
  真实 DSH 事件分发、插件宿主开销。
- 与现有 `packages/policy/test/bench.test.ts` 的区别：vitest 里的 bench 使用自定义最小前缀规则
  模块（合成模块）并按 `result.latencyUs` 统计；本脚本使用**真实 guard 规则模块**（每次调用都
  解析规则）并模拟真实策略注册表，口径更接近产品热路径，因此数字不与 M1 记录的 157 µs 直接可比。
  两者都满足 `< 5 ms`。

### 3.2 端到端附加延迟（指标 2）

- 单进程口径：计时覆盖一次 `ShieldRuntime.evaluateToolCall(tool, args, ctx)` 调用，包含
  `normalizeDshTool`（路径词法规范化、pwsh 命令分词/路径推断）、对产生的每个动作做策略求值
  （1000 条规则）、每个动作的 HMAC-SHA256 参数摘要（`canonicalJson` + `createHmac`）、多个动作
  的判定聚合，以及审计 sink 的 `enqueue` 入队（调用方传入内存数组 sink，不落盘）。
  `read` 产生 1 个动作，`pwsh`（`Get-Content D:/bench/project-999/file.txt`，workdir `D:/bench`）
  产生 2 个动作（`fs.exec` + `fs.read`），据此校验所有判定为 pass 且入队数量为 1500。
- 快照只签名并构造一次，ShieldRuntime 验签在计时外完成；`setDegraded(false)` 在计时外设置；
  固定时钟 `now = 2026-12-16T00:00:00Z`。
- **不包含**：真实守护进程 IPC/网络拉取快照、磁盘审计（AuditReporter 的序列化/哈希链/SQLite
  spool 写入）、DSH 插件 `tools/pre-execute` 等宿主 hook 框架调用、真实文件系统 `realpath`/
  符号链接探测（生产 `resolvePath` 默认是 `canonicalizeGuardPath`，会访问磁盘；本次按「不含
  真实磁盘」口径注入词法 `normalizeGuardPath`）、Node/插件启动与一次性模块加载。
- 内存审计 sink 仅做 `drafts.push(draft)` 入队；真实 daemon 侧审计入队的序列化、IPC/落盘成本
  不在本指标内，因此该数字衡量的是**插件端单次工具调用被 Shield 附加的纯计算开销**。

### 3.3 daemon 常驻内存与启动（指标 3 / 4）

- 每次运行前删除并重建 `.local/bench-data-<pid>`，使用 `spawn(process.execPath, ['packages/daemon/dist/bin.js'])`
  并设置 `BM_DATA_DIR` 指向该目录（不使用 `%LOCALAPPDATA%`）。通过轮询 `runtime.json` 获取 pid/
  port/token，再带 `Authorization: Bearer <token>` 请求 `GET /v1/health`，以返回 200 且
  `body.ok === true` 作为就绪点；计时结束于响应 JSON 读完。
- 启动口径：墙钟从 spawn 前开始，包含 Node 进程启动、所有 daemon 模块 import/注册、SQLite
  打开与建表、设备 HMAC 密钥生成、`runtime.json` 原子写入、监听 127.0.0.1 随机端口，以及本地
  HTTP 请求/响应。**包含**约 5 ms 的轮询粒度；**不包含** Studio、CLI、签发策略快照、真实用户
  配置同步。这里的“冷启动”指**全新数据目录 + 新进程**，不是重启操作系统（OS 文件缓存是热的）。
- 内存口径：`Get-Process -Id <pid>` 的 `WorkingSet64`（外部 PowerShell 读取，不把 PowerShell
  自身内存算入 bmd；MB 用 1024×1024 换算，与任务管理器“MB”口径一致）。`PrivateMemorySize64`
  与 `PeakWorkingSet64` 作为参考值记录。测得的是**单个 bmd 进程**的空闲常驻内存，不含其子进程
  （本次查询均为 0 个）、Studio、CLI、OS 缓存；未做长时间运行泄漏测试，也未施加审计/快照/扫描
  等负载。
- 三次运行记录在 `.local/bench-data-<pid>` 下依次复用同一路径（每次先清空），脚本在每次运行后
  用 `taskkill /PID <pid> /T /F`（Windows；非 Windows 用 SIGTERM/SIGKILL）回收 bmd 并等待退出，
  再递归删除数据目录；失败路径和 SIGINT/SIGTERM 也有清理逻辑。每次结束均检查目录已不存在。
- 常见噪声：Node 24 在 stderr 打出 `ExperimentalWarning: SQLite is an experimental feature`
  （来自 `node:sqlite`，不影响结果）；Node GC、JIT 预热、系统后台负载会影响分位数。三次完整
  运行的结果见 §3.4，数量级稳定。
- 非 Windows 平台脚本有 `ps -o rss=` 兜底，但 v1 只承诺 Windows；本文所有数字均来自 Windows
  11 实测。

### 3.4 重复运行稳定性（同一工作区，2026-12-16 连续运行）

| 轮次 | 策略 p95 (ms) | 端到端合并 p95 (ms) | daemon 内存最大值 (MB) | 启动中位 (ms) | 判定 |
|---|---|---|---|---|---|
| 第 1 次（人读） | 0.450 | 0.509 | 62.13 | 298.57 | 全 PASS |
| 第 2 次（`--json`） | 0.369 | 0.536 | 62.06 | 321.49 | 全 PASS |
| 第 3 次（人读，§5 引用） | 0.413 | 0.595 | 64.07 | 325.19 | 全 PASS |

三次均满足全部阈值；启动中位在 299–325 ms、内存最大值在 62–64 MB 之间波动，属于正常环境噪声。

## 4. F-10 背景与本次测量状态

- F-10（`docs/PROGRESS.md` §3.1）：`app` daemon 模块曾默认 `monitor=true`，导致全新数据目录、
  `features.app=false` 且未同步时 bmd 也每 2 秒采样一次进程表；Windows 上该采样会启动一个持久
  PowerShell 助手子进程（首次编译 C# 助手约 1–2 秒），与 Studio「未启用不采样」文案不一致。
- **本次测量时工作区已经包含 `packages/app/src/daemon.ts` 的 F-10 未提交修复**（无
  `app-policy.json` 时默认 `normalizeAppPolicy({ monitor: false })`；不是本子任务改动，本子任务
  只新增 `scripts/bench.mjs` 与 `docs/PERFORMANCE.md`）。`npm run build` 将该状态编入 `dist`。
  证据：三次运行在 `/v1/health` 就绪后 2.5 秒用 `Get-CimInstance Win32_Process` 查询 bmd 的子进程
  均为 **0 个**；bmd 日志只有 Node 的 SQLite ExperimentalWarning 与 `bmd listening on ...` 行，
  没有 app 进程采样/spawn 相关 warn。因此 §2 的内存与启动数字对应「F-10 已修、默认不后台采样」
  的状态，没有被每 2 秒 app 采样及其 PowerShell 助手影响。
- 若在 F-10 修复前的提交（如 `30ab629`）上运行，或数据目录存在显式启用
  `app.monitor=true` 的配置（Studio 保存过配置或 `PUT /v1/app/config` 写入），bmd 会在后台每 2 秒
  采样并启动 PowerShell 助手，常驻内存、启动期的后台开销与 CPU 可能不同。建议：
  1. 在 F-10 修复最终落库后按 §1 命令复测一次并更新本文件数字；
  2. 如需「开启软件禁用后台监控」的性能口径，另跑一组启用 `app.monitor=true` 的测量，不要把
     两组数字混用。

## 5. 原始输出片段（第 3 次运行，人读模式）

以下为 `node scripts/bench.mjs` 的关键输出（省略重复的 bmd 日志行）：

```text
[1/4] 策略求值（1000 条 guard 规则，n=1000，预热 200）
      p50=0.249 ms  p95=0.413 ms  p99=0.513 ms  判定=pass/bench-guard-999  → PASS（< 5ms）

[2/4] 端到端附加延迟 ShieldRuntime.evaluateToolCall（1000 条规则，read/pwsh 各 n=500，预热各 100，审计入队 1500 条）
      read: p50=0.262 ms  p95=0.376 ms  p99=0.656 ms
      pwsh: p50=0.368 ms  p95=0.682 ms  p99=0.863 ms
      combined: p50=0.324 ms  p95=0.595 ms  p99=0.777 ms  → PASS（< 15ms）

[3/4] daemon 常驻内存（WorkingSet64，/v1/health 就绪后空闲 2500ms 读取，共 3 次）
      每次: run1=63.65 MB  run2=63.91 MB  run3=64.07 MB
      中位=63.91 MB  最大=64.07 MB  → PASS（< 150MB）
      run1 参考: Private=36.73 MB  PeakWorkingSet=64.97 MB
      run1 子进程: 无（F-10 参考：app 后台采样会拉起 PowerShell 助手）
      ...
      run2 参考: Private=36.98 MB  PeakWorkingSet=65.26 MB
      ...

[4/4] daemon 冷启动（spawn → 首次 /v1/health 返回 200，含 Node 启动、SQLite 初始化、模块注册）
      每次: run1=366.08 ms  run2=292.13 ms  run3=325.19 ms
      中位=325.19 ms  最大=366.08 ms  → PASS（< 1500ms，按中位数判定）

汇总:
  [PASS] 策略求值 p95（1000 规则）：p95=0.413 ms（p50=0.249 ms，p99=0.513 ms，n=1000）（阈值 < 5 ms）
  [PASS] 端到端附加延迟 p95（read/pwsh）：combined p95=0.595 ms（read 0.376 ms / pwsh 0.682 ms，各 n=500）（阈值 < 15 ms）
  [PASS] daemon 常驻内存（WorkingSet64）：中位=63.91 MB，最大=64.07 MB（3 次，空闲 2500ms 后）（阈值 < 150 MB）
  [PASS] daemon 冷启动（spawn → 首次 health 200）：中位=325.19 ms，最大=366.08 ms（3 次）（阈值 < 1500 ms）

总体判定: 全部 PASS
临时数据目录已清理: 是
```

stderr 仅有一条 Node 警告：`ExperimentalWarning: SQLite is an experimental feature and might change
at any time`（来自 `node:sqlite`）。JSON 模式输出同一组字段（`policy`、`e2e`、`daemon`、
`summary`、`allPass`），可直接被 CI 或后续报告脚本消费。

## 6. 结论与后续建议

- 当前构建在 i9-13900H / Windows 11 / Node 24.11.0 下四项指标全部 PASS：
  策略求值 p95 0.413 ms（阈值 5 ms）、端到端附加 p95 0.595 ms（阈值 15 ms）、
  daemon 常驻内存最大 64.07 MB（阈值 150 MB）、启动中位 325.19 ms（阈值 1500 ms）。
- 本文件只记录实测，不修改阈值，也未将 bench 接入 CI（根配置不在本子任务可写范围）；
  后续如需要门禁，可以在 CI 中执行 `node scripts/bench.mjs --json` 并用退出码判定。
- 局限提醒：结果来自单机、单进程、空闲负载；未覆盖长时间运行内存增长、并发会话、真实 DSH
  宿主 hook、真实磁盘审计 spool 以及 app 监控开启场景。F-10 最终落库后建议复测一次。
