# M7 硬化与交付 — 交付摘要（W7）

> 日期：2026-12-16。最终验收请以 lead 复验 `npm run verify`、`docs/PROGRESS.md` 与各证据文件为准。

## 1. 新增 / 修改范围

| 类型 | 文件 |
|---|---|
| 新增命令 | `apps/cli/src/commands/doctor.ts`（完整版 `bm doctor`，`--json` + 中文人读） |
| 追加注册 | `apps/cli/src/commands/index.ts` 末尾追加 `doctorCommand`（原有行未改） |
| F-1 | `apps/cli/src/commands/evidence.ts`（`verify --trusted-key <PEM 文件>` + 声明摘要输出） |
| 证据包增强 | `packages/evidence/src/{build,verify,declaration}.ts`（summary 软约束口径、空洞披露/重复/isShell 检查、声明摘要；哈希链与验签语义未改） |
| F-10 | `packages/app/src/daemon.ts`（无 `app-policy.json` 时默认 `monitor=false`）；`packages/app/test/daemon.test.ts` |
| 安装/卸载/自启 | `scripts/install-lib.mjs`、`scripts/install.mjs`、`scripts/uninstall.mjs` |
| 性能脚本 | `scripts/bench.mjs`（与 `docs/PERFORMANCE.md`） |
| 测试 | `tests/e2e/evidence-cli.test.ts`（9）、`tests/e2e/doctor.test.ts`（8）、`tests/redteam/*`（25） |
| 文档 | `docs/INSTALL.md`、`docs/OFFLINE-REVIEW.md`、`docs/E2E-DSH.md`、`docs/REDTEAM.md`、`docs/PERFORMANCE.md`、本文件；根 `README.md` 新增安装/doctor/离线审核/红队性能段落 |

未修改冻结层（`packages/core/**`、`packages/adapters/sdk/src/index.ts`、根配置、CI、`docs/PROJECT-PLAN.md`、`docs/PROGRESS.md`、`docs/WORKSTREAMS.md`、`AGENTS.md`）。未改 Studio（复用既有环境检测 `/api/environment`）。

## 2. M7 目标完成情况

| 目标 | 状态 | 证据 |
|---|---|---|
| 1) 安装/卸载/自启 | ✅ Windows 实测 | `docs/INSTALL.md`、`docs/E2E-DSH.md` §3/§6/§7：真实 profile 安装、重复安装幂等、损坏产物/损坏 profile 保护、DSH 拒绝 patch 自动回滚、`--restore-config` 字节级恢复、真实 Startup 启动项写入→执行拉起 bmd→卸载移除 |
| 2) `bm doctor` 完整版 | ✅ | `docs/E2E-DSH.md` 引用的实测：真实环境 16 项全 OK、退出码 0；`tests/e2e/doctor.test.ts`；空数据目录/依赖缺失明确 FAIL/SKIP；`--json` 可解析 |
| 3) 性能与稳定性 | ✅ 实测（有限负载） | `docs/PERFORMANCE.md`：策略 p95 0.413ms（<5）、端到端 p95 0.595ms（<15）、daemon WorkingSet 最大 64.07MB（<150）、启动中位 325ms（<1.5s）；`node scripts/bench.mjs` |
| 4) 红队清单 | ✅ 14/14 实测 | `docs/REDTEAM.md`：拦住 8、仅审计 1、已知洞 5；「拦住或明确记录已知洞」= 13/14 = 92.9% ≥ 80%；测试 25 个 |
| 5) 证据包增强 + F-1 | ✅ | `summary.md` 顶部三行声明；`verify` 检查声明缺失/软约束口径/空洞披露/isShell 披露/knownGaps 重复；`--trusted-key` + 测试（匹配通过、错误公钥 `SIGNATURE_TRUSTED_KEY_MISMATCH`）；`docs/OFFLINE-REVIEW.md` |
| 6) F-7 / F-11 真实 DSH 端到端 | ✅ 已实测 | `docs/E2E-DSH.md`：真实 DSH 0.3.0-rc.1 headless 隔离 profile 中安装 bundle；read deny、write interrupt（DSH `turn_end` aborted kind=hook，文件未创建）、MCP `bm.secret.list`、2FA 挑战→TOTP 批准→lease 读取成功；验后卸载/恢复并清理测试 profile；live `web` 未启用 shield |
| 7) F-10 收口 | ✅ 已解决 | 全新数据目录无 `app-policy.json` 时 bmd 不再默认后台采样（`monitor=false`）；显式 `PUT /v1/app/config` 后恢复采样；`packages/app/test/daemon.test.ts` 新增用例；W4 匹配/终止语义未改（现有 `config.test.ts` 默认配置口径不变） |

## 3. 遗留项收口结论

| 遗留 | 结论 | 说明 |
|---|---|---|
| F-1 | **已解决** | `bm evidence verify <dir> --trusted-key <pem>`；`tests/e2e/evidence-cli.test.ts` 覆盖匹配/错误公钥/缺失文件/空文件/人读输出；真实导出证据包验证见 `docs/OFFLINE-REVIEW.md` §6 |
| F-7 | **已实测** | 见 `docs/E2E-DSH.md` §4（read deny；write interrupt → `AbortedError`/`turn_end reason.kind=hook`）；AC-G-4「真实会话中终止本轮」由此关闭 |
| F-10 | **已解决** | 见上；Studio 文案「features.app=false：bmd 也不会启动进程采样」现在与实现一致 |
| F-11 | **已实测（带口径）** | 见 `docs/E2E-DSH.md` §5：DSH 内 MCP `bm.secret.read` 触发 2FA、TOTP 批准、lease 重试成功；2FA lease 需人工回填且默认 30s TTL 偏紧（测试调为 300s），作为运维注意项记录 |

## 4. 契约变更请求

无代码契约变更（均在 W7 预授权触点内；`commands/index.ts` 仅末尾追加）。

给 lead / W0 的文档口径建议（不改冻结文件，供复验时决定）：

1. `docs/PROJECT-PLAN.md` §9.4 的两个「缓解」描述与实现覆盖不完全一致（见 `docs/REDTEAM.md`「发现」）：`encoded-or-obfuscated-access` 的高熵/行为序列检测、`third-party-cli-exfiltration` 的出站检测目前都不在 shell 工具热路径；建议把「缓解」改写成与 v1 实际覆盖一致，或在后续里程碑补检测。
2. 红队新增已知洞 `rt-env-file-rename`、`rt-payment-form-encoding`、配置局限 `rt-hash-only-repackage` 是否加入 `KNOWN_GAPS`（会影响证据包 declaration 必填列表与现有测试），由 lead 决定。
3. 发现的产品轻微误报（`parseShellCommand` 把 `-Encoding UTF8`、`-TotalCount 1` 选项值当路径，见 `docs/REDTEAM.md` 发现 F1）属 W2 adapter-dsh 语义，未在本轮修改，建议后续修复。

## 5. 遗留风险

- 性能为单进程/单机空闲负载实测；不含真实网络/磁盘/DSH 宿主 hook 与长时间内存增长（见 `docs/PERFORMANCE.md` §3）。
- 红队 shell/网络项在规范化+策略求值+`ShieldRuntime` 层验证，未实际执行恶意命令/发外网；真实 DSH 内的拦截见 `docs/E2E-DSH.md`（只覆盖 read deny 与 write interrupt）。
- 2FA lease 在对话式 MCP 中需人工把 lease 传回模型；默认 `readLeaseTtlMs=30s` 对多轮交互偏紧；Studio 审批 UI 与 DSH 会话的自动回填未在 v1 实现（测试中手动传递）。
- `bm doctor` 的 DSH 能力位探测依赖 DSH 安装目录（`DSH_INSTALL_DIR` 或 `where dsh` 可定位）；DSH 升级后字符串探针需随适配器复核。
- 测试 profile 的端到端证据来自隔离 `headless` profile（真实 DSH 0.3.0-rc.1），未改动正在运行的 live `web` profile；如需在 live `web` 启用，请按 `docs/INSTALL.md` 安装并重启 DSH。
- 本机网络/凭据环境限制：headless 模板禁用账号凭证，e2e 从本机 `.credentials.yaml` 取 `DEEPSEEK_API_KEY` 仅注入子进程环境（未写入仓库或日志）。

## 6. 验证命令

```powershell
npm run verify                    # tsc -b + Studio typecheck + vite build + vitest run + prettier --check
node node_modules/vitest/vitest.mjs run tests/e2e tests/redteam
node scripts/bench.mjs            # 性能四项（退出码 0 = 全 PASS）
node apps/cli/dist/index.js doctor --data-dir <dir> --config <file>
```

最近一次 `npm run verify`：通过（56 个测试文件 / 522 个测试通过；Studio typecheck + vite build 通过；Prettier 全部通过）。
