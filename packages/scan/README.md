# @boundary-manager/scan（FEAT-SCAN 项目脱敏扫描）

M6 交付：规则包 v1、熵检测、git 历史流式扫描、等级 L0–L4、JSON / Markdown / SARIF 报告、
白/黑名单、`bm scan` CLI、守护进程 `/v1/scan/*` 模块与 Studio 脱敏扫描页。

## 默认安全口径

- **默认不联网**：扫描器不调用任何外部 API / fetch；git 命令只读本地对象库。
- **默认报告不含明文**：命中值不进入报告，只有 fingerprint（`sha256(ruleId + "\n" + 值)` 前 16 位）；
  `--show-secrets`（CLI）或显式 `showSecrets + confirmShowSecrets`（bmd API）才会把明文写入报告，
  且开启行为先写入审计链（`scan` 事件，`scan.show-secrets` / `scan.run`）；审计写入失败则中止（fail-closed）。
- **不修改被扫描文件**；不跟随符号链接（避免越界扫描）。
- 二进制与超大文件/ blob 不会静默跳过：记入报告的 `skipped`（`binary` / `too-large` / `unreadable` / `symlink`）。

## 等级 L0–L4

| 等级 | 含义 |
| --- | --- |
| L0 | 提示 |
| L1 | 低（内网 IP / 内部域名等） |
| L2 | 中（手机号、地址、敏感文件类型等） |
| L3 | 高（JWT、通用密钥赋值、身份证/银行卡、高熵串等） |
| L4 | 严重（AWS/GCP/Azure/GitHub/GitLab 令牌、私钥、带口令 DSN 等） |

上下文加权：测试 / 示例 / 文档路径与整行注释降一级；生产代码与配置扩展名升一级（封顶 L4 / 下限 L0）。
`scan.minLevel`（或 CLI `--min-level`）过滤报告命中，`--fail-on` 用于 CI 退出码（2）。

## 规则包 v1

- 凭证：AWS Access Key ID / Secret Access Key、GCP API Key、Azure Storage AccountKey / SAS token、
  GitHub token、GitLab token、Slack token、Stripe live key、JWT、PEM/OpenPGP 私钥块、
  数据库/消息队列 DSN（含口令）、SMTP/邮箱口令、Bearer token、通用高熵密钥赋值。
- 个人信息（中国场景）：18 位身份证（校验位）、11 位手机号、13–19 位银行卡（Luhn）、
  省市区+路+门牌号地址组合。
- 内网信息：RFC1918 私网 IPv4、`.internal/.intranet/.local/.corp/.lan/.home.arpa` 内部域名、
  `.kdbx` / `.pem` / `.p12` / `.pfx` / `.ppk` / `.jks` / `.ovpn` / SSH 私钥文件名。
- 自定义：`scan.rules.custom`，`type: keyword | regex`，`level` L0–L4，regex 支持 `i/m/s`。
- 熵检测：base64 / hex，长度 ≥ 20，默认阈值 4.0 bits/char（hex 字母表上限 4 bits/char，按阈值 - 1 判定；
  阈值可调）；排除 UUID、32/40/64/128 位 hex 摘要、摘要上下文中的 base64 摘要、CSS 色值、
  `data:image/...` base64 与已命中其他规则的区间。

强结构规则（固定前缀 token、私钥块、AWS 文档示例键等）不做占位符过滤，保证已知测试向量命中；
通用赋值/DSN/熵检测会跳过占位符（`example` / `changeme` / `your_...` / `${...}` / `process.env` 等）。

## 白 / 黑名单

```yaml
scan:
  mode: blacklist            # 默认；whitelist 时必须提供 include
  include: [src/, "*.ts"]    # 仅 whitelist 生效；未覆盖文件列入报告 unscannedPaths
  exclude:
    - path: vendor/          # 路径或 glob
      reason: 外部 vendored 代码，已人工审阅   # 必填，否则配置校验失败（BM_SCAN_EXCLUSION_REASON_REQUIRED）
  excludedRules:             # 按规则 id 排除（黑名单的「排除规则」），每条同样必须有 reason
    - id: private-ip
      reason: 内部示例数据，已人工审阅
  entropyEnabled: true
  entropyThreshold: 4.0
  maxFileBytes: 4194304
  maxBlobBytes: 1048576
  history: false
  minLevel: L0
  llmReview:
    enabled: false           # 默认关闭；扫描器自身不联网，复核器只能通过 API 注入
  rules:
    custom:
      - id: custom-acme
        name: 项目代号
        type: keyword
        pattern: ACME-CONFIDENTIAL
        level: L2
```

内置默认忽略目录（`node_modules` / `.git` / `dist` / `build` / `out` / `coverage` / `.local` /
`.pnpm-store` / `artifacts` 等）以 `source: builtin` 与原因列入报告 `exclusions`。
白名单模式下不在 `include` 范围内的文件逐条列入 `unscannedPaths`（报告 Markdown 有独立章节）。

## git 历史扫描

要求本地有 `git`。流程：
`git rev-list --objects --all`（对象清单）→ `git cat-file --batch-check`（类型/大小，过滤非 blob 与超限）
→ 按 ≤ 8MB 分块 `git cat-file --batch` 流式读取 → 与工作树共用规则引擎扫描 → 去重合并。
`HEAD` 树由 `git ls-tree -r --full-tree HEAD` 得到：命中 blob 不在 HEAD 树中且工作树也没有该值 →
标为 **history-only**；所在 commit 由 `git log --all --find-object=<oid>` 得出；
是否已推送仅依据本地 `refs/remotes/*`（无远端引用时标 `unknown`，离线不联网比对，引用可能过期）。
单 blob 超过 `maxBlobBytes`（默认 1MB）与二进制 blob 记入 `skipped`，不静默跳过。

## CLI

```text
bm scan [path] [--format md|json|sarif] [--out <file|dir>] [--history]
        [--show-secrets] [--audit] [--min-level L0-L4] [--fail-on L0-L4]
        [--mode blacklist|whitelist] [--include <glob>]...
        [--entropy-threshold <n>] [--no-entropy]
        [--max-file-bytes <n>] [--max-blob-bytes <n>]
        [--config <boundary.config.yaml>] [--data-dir <dir>] [--progress] [--json]
```

- 退出码：0 成功；1 错误；2 `--fail-on` 命中阈值；130 扫描被中断（Ctrl+C，返回部分报告）。
- `--show-secrets` / `--audit` 的审计事件优先走运行中的 bmd `POST /v1/scan/audit`，失败则直接追加到
  本地审计链；写审计失败则不输出报告。
- 默认读取 `<data-dir>/boundary.config.yaml` 的 `scan` 段（存在时），可用 `--config` 指定。

## 守护进程模块（`@boundary-manager/scan/daemon`）

在 `packages/daemon/src/modules.ts` 末尾注册 `scanDaemonModule`（id=`scan`，不新增进程/端口）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/v1/scan/status` | 模块状态、规则包摘要、已同步配置 |
| PUT | `/v1/scan/config` | 校验并持久化 scan 配置与 `features.scan`（`<dataDir>/scan-config.json`） |
| POST | `/v1/scan/runs` | 启动异步扫描任务（`path` + `config` + 可选 `showSecrets`/`confirmShowSecrets`/`history`/`minLevel`） |
| GET | `/v1/scan/runs` | 最近任务列表（内存，最多 20 个，TTL 30 分钟） |
| GET | `/v1/scan/runs/:id` | 任务进度与（完成后）报告 |
| POST | `/v1/scan/runs/:id/cancel` | 取消运行中的任务（返回 cancelled 部分报告） |
| POST | `/v1/scan/runs/:id/report` | 渲染报告文本（`format: json|md|sarif`） |
| POST | `/v1/scan/audit` | 追加 `scan` 审计事件（供 CLI 使用） |

所有路由默认要求宿主 Bearer 令牌；扫描任务在 bmd 进程内执行，报告只保存在内存中。
`scan` 配置不进入热路径策略快照（扫描不是每次工具调用的判定动作）。

## 测试索引

- `test/sample-set.test.ts`：AC-S-1（20 个真阳性样本 + 1600 行良性样本；召回 100%、假阳性 0）、去重与指纹。
- `test/git-history.test.ts`：AC-S-2（history-only、所在 commit、仍在 HEAD、二进制/超限 skipped、取消、pushed）。
- `test/perf.test.ts`：AC-S-3（10 万行 < 60s，独立子进程 RSS 测量 < 500MB，进度可中断）。
- `test/reports.test.ts`：AC-S-4（JSON/MD/SARIF 默认无明文、showSecrets 显式开启、minLevel/上下文加权、无网络、LLM 脱敏载荷）。
- `test/whitelist-blacklist.test.ts`：AC-S-5（白名单未扫描路径清单、黑名单排除理由、跳过记录）。
- `test/daemon.test.ts`：守护进程路由、配置持久化、异步任务/取消/报告、showSecrets 审计。
- `test/config-entropy.test.ts`：配置字段级校验、glob、熵检测与排除项。
- `apps/cli/test/scan.test.ts`：`bm scan` CLI（含 `--show-secrets` 审计、格式、`--fail-on`、白名单）。
- `apps/studio/test/scan-api.test.ts`、`scan-save-config.test.ts`：Studio 配置保存同步、扫描代理路由、W8 鉴权。
- `packages/adapters/dsh/test/scan-integration.test.ts`：配置模型/YAML 往返/快照不影响既有规则语义。
