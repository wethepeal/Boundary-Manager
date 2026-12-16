# 证据包离线审核说明（M7）

> 适用版本：v1（Windows + DSH）；对应 `bm evidence export` / `bm evidence verify`
> 相关：`docs/PROJECT-PLAN-PHASE1.md` §6.7、§9.4、§12（总入口 `docs/PROJECT-PLAN.md`）；`packages/evidence/**`（`summary.md` 模板、`declaration.json` 空洞检查、`SIGNATURE`/manifest 校验）。

## 1. 证据包里有什么

一次导出得到 7 个文件（`manifest.json` 列出 5 个内容文件的 SHA-256）：

| 文件 | 作用 |
|---|---|
| `events.jsonl` | 时间范围内连续链段的审计事件（规范 JSON，逐行一条） |
| `chain.json` | 事件哈希链摘要（`eventCount` / `firstSeq` / `lastSeq` / `lastHash`） |
| `rules.snapshot.json` | 导出时的策略快照（HMAC 签名；验签密钥不在包内） |
| `declaration.json` | 声明：`protectionMode`、`platform`、`adapterVersion`、`rulesVersion`、`execAllowlist`、**全部必需 `knownGaps`（§9.4 六项 + 红队新增三项 `rt-*`，共 9 项）** |
| `summary.md` | 人读摘要；顶部固定写「能证明 / 不能证明 / 软约束口径」 |
| `manifest.json` | 文件清单 + 每文件 SHA-256 + 设备指纹 + 生成器版本 |
| `SIGNATURE` | 对 `manifest.json` 字节的 Ed25519 签名与包内公钥 |

> 审计库每日锚点（`bm audit verify` 会校验）**不在离线证据包里**；离线审核只能校验包内事件哈希链与 manifest 签名。

## 2. 离线校验能证明什么 / 不能证明什么

- **能证明**：该时间段内，在本机这套规则下，每一次判定与人工批准的原样记录未被事后修改；某次动作确实被拒，或经谁批准。
- **不能证明**：AI 没有通过 shell 等软约束缺口绕过规则（`declaration.json` 的 `knownGaps` 列出这些空洞）；也不证明这台机器上审计之外没有发生别的事。
- **软约束口径**：本产品按「边界管理 / 合规留证」交付，不是防逃逸或强隔离（计划书 §9.4）。shell 命令文本推断、编码/混淆访问、第三方 CLI 外发等同用户软约束缺口不在证明范围内。

审核时请把这三段当作证据包的「封面声明」；不要把它解读为「绝对合规 / 系统无漏洞」的证明。

## 3. 先固定信任锚：`--trusted-key`

默认 `bm evidence verify <dir>` 只证明**包内自洽**（签名与 manifest、文件哈希、事件哈希链一致）。
由于签名私钥就在本机 `device-key.json` 里，任何拿到本机数据目录的人（或自签一对 Ed25519 密钥的人）都能造出「自洽」的证据包。要证明「由某台已知设备签发」，必须从可信渠道提前固定该设备的**公钥**：

```powershell
# 首次在可信设备上导出公钥（device-key.json 的 ed25519PublicKeyPem 字段；私钥不离开本机）
node -e "const d=JSON.parse(require('node:fs').readFileSync(process.env.LOCALAPPDATA+'/BoundaryManager/device-key.json','utf8')); require('node:fs').writeFileSync('device-public.pem', d.ed25519PublicKeyPem)"

# 离线机器上带上固定的公钥校验（可用 --json 给自动化）
node apps\cli\dist\index.js evidence verify .\bundle --trusted-key .\device-public.pem
```

- 提供 `--trusted-key` 时，包内 `SIGNATURE.publicKeyPem` 必须与指定公钥一致，否则报
  `SIGNATURE_TRUSTED_KEY_MISMATCH` 且退出码 1。
- **不要**从证据包自身或导出它的同一台机器上临时取公钥作为「可信公钥」——那样只是自证。
- 公钥丢失/更换意味着旧证据包无法再与「已知设备」绑定；请保留设备公钥并随审核记录归档。

## 4. 建议的离线审核步骤

1. 在**不启动 bmd** 的临时目录中解压/放置证据包，核对目录里只有 7 个预期文件。
2. 运行带信任锚的校验：

   ```powershell
   node apps\cli\dist\index.js evidence verify .\bundle --trusted-key .\device-public.pem --json
   ```

   退出码 0 表示通过；1 表示失败（看 `bundles[].result.issues` 与 `firstBadEvent`）。
3. 人工抽读 `summary.md` 顶部「能证明 / 不能证明 / 软约束口径」，并阅读 `declaration.json`：
   - `knownGaps` 必须包含全部 9 个必需空洞：§9.4 的 `shell-arbitrary-command`、`encoded-or-obfuscated-access`、`third-party-cli-exfiltration`、`plugin-or-profile-tampering`、`daemon-disabled`、`os-level-bypass`，以及 W7 红队新增的 `rt-env-file-rename`、`rt-payment-form-encoding`、`rt-hash-only-repackage`；重复/缺失都会报错。`summary.md` 中的 mitigation 文案按当前源码实际覆盖口径列示（未实现的缓解会明确写出，不保留历史承诺）。
   - `execAllowlist` 列出被登记的可执行文件；**任何 `isShell=true` 条目都等价于放开任意执行**，`summary.md` 必须显著披露（`DECLARATION_SHELL_ALLOWLIST_UNDISCLOSED` 检查），审核时应重点看这一项。
   - `protectionMode` 应为 `soft`（v1 软约束）；`hard` 只作标签，不代表具备强隔离。

   > **旧证据包兼容性（F-13）**：本补充只提高 `declaration.json` 的必需空洞清单（6 → 9）并修订 mitigation 文案，不改变哈希链、manifest 文件清单或 Ed25519 签名语义，`formatVersion` 仍为 1。F-13 之前导出的证据包其 `declaration.json` 只含旧 6 项，新版 `bm evidence verify` 会因缺少 `rt-env-file-rename`、`rt-payment-form-encoding`、`rt-hash-only-repackage` 报 3 个 `DECLARATION_GAP_MISSING` 而失败（旧包自身的签名、文件哈希与事件哈希链仍通过）。请用当前版本 `bm evidence export` 从审计库重新导出，不要就地补写旧包（会改变 manifest 哈希与 SIGNATURE）。新导出的 9 项包仍可被旧版 verify 接受（旧版只强制旧 6 项且允许额外 id）。
4. 若一次审核多个时间段/多个会话的证据包，可一次传入多个目录；工具会按 `seq` 对齐时间范围重叠的包并报告矛盾（`OVERLAP_EVENT_MISMATCH` / `OVERLAP_SEQ_MISSING`）：

   ```powershell
   node apps\cli\dist\index.js evidence verify .\bundle-a .\bundle-b --trusted-key .\device-public.pem
   ```

5. 如需定位篡改：校验会报告 `file` / `line` / `seq` / `eventId`，`firstBadEvent` 给出首个问题事件；`EVENT_NON_CANONICAL` 表示事件行字节被改写或重排。

## 5. 常见问题码（出现即未通过）

| 代码 | 含义 |
|---|---|
| `SIGNATURE_TRUSTED_KEY_MISMATCH` | 包内签名公钥与 `--trusted-key` 不一致（可能是另一台设备/自签包） |
| `SIGNATURE_INVALID` / `SIGNATURE_MANIFEST_HASH_MISMATCH` | manifest 的 Ed25519 签名失败或哈希不一致 |
| `EVIDENCE_FILE_HASH_MISMATCH` / `EVIDENCE_FILE_MISSING` / `EVIDENCE_FILE_UNEXPECTED` | 文件被改、缺失或夹带未登记文件 |
| `EVENT_HASH_MISMATCH` / `EVENT_PREV_HASH_MISMATCH` / `EVENT_SEQ_GAP` / `CHAIN_MISMATCH` | 事件或哈希链被改写/不连续 |
| `EVENT_NON_CANONICAL` | 事件行不是规范 JSON（被重排/重写） |
| `DECLARATION_GAP_MISSING` / `DECLARATION_KNOWN_GAPS_DUPLICATE` | `knownGaps` 缺失必需空洞（含 3 个 `rt-*`；F-13 前旧包会命中）或出现重复 |
| `DECLARATION_FIELD_MISSING` / `DECLARATION_RULES_VERSION_MISMATCH` | declaration 必填字段缺失或与快照版本不一致 |
| `SUMMARY_DISCLAIMER_MISSING` / `SUMMARY_SOFT_CONSTRAINT_MISSING` | `summary.md` 缺少「能证明/不能证明」或「软约束口径」 |
| `SUMMARY_GAP_UNDISCLOSED` | `summary.md` 未披露 `declaration.json` 中的某个空洞 |
| `DECLARATION_SHELL_ALLOWLIST_UNDISCLOSED` | 存在 `isShell=true` 登记项但 `summary.md` 未显著披露 |

完整问题列表以 `--json` 输出的 `issues[].code` 为准。

## 6. 输出示例（真实导出的证据包）

```text
✓ .local\e2e-evidence\bundle-real：校验通过（事件 21 条，文件 5 个，签名公钥与 --trusted-key 一致）
  声明：protectionMode=soft · platform=win32 · rulesVersion=1 · knownGaps=9 · execAllowlist=0（isShell=0）
```

固定错误公钥时：

```text
✗ .local\e2e-evidence\bundle-real：校验失败（1 个问题）
  - [SIGNATURE_TRUSTED_KEY_MISMATCH] SIGNATURE：包内公钥与调用方指定的可信公钥不一致
```

## 7. 局限

- 证据包证明的是**记录本身**未被篡改以及签名归属；不证明同用户下的 AI 无法读取/篡改本机数据目录或内存（见计划书 §9.1）。
- 快照的 HMAC 验签需要设备密钥，离线审核只检查快照形状与签名格式，不重算 HMAC；设备密钥不应交给审核方。
- `knownGaps` 只能披露已登记的空洞，不代表已经覆盖所有未知绕过；红队新增的 `rt-*` 已纳入 `KNOWN_GAPS` 与 `declaration.json`，未来新增绕过仍需更新声明并重新导出后才能随包披露。
