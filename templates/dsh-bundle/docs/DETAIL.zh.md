![Boundary Manager 守卫目录边界示意图](preview.svg)

## 功能

Boundary Shield 按本机签名策略快照里的守卫规则、网络规则与 ExecAllowlist，检查 DSH 工具调用（read、write、edit、apply_patch、glob、grep、bash/pwsh、web_fetch/web_search、Playwright MCP 带 URL 的 browser navigate/browser_tabs 与电脑操控）。

- 拒绝理由带命中的规则 id；读写执行权限按 0-7 的 r/w/e 级模型判定。
- 0 级读取被拒绝；0 级的其他操作可取消当前轮。
- 文件路径在匹配前解析符号链接、8.3 短名并进行 Windows 大小写规范化。
- 登记为 shell 或脚本运行时的可执行文件会标 `isShell: true` 并要求二次确认；证据包会显眼标出“已放开任意执行”。
- 工具结果在交给模型前扫描常见凭证模式并脱敏。
- 浏览器 URL 规则在工具层覆盖 Playwright MCP 的 navigate/新标签页 URL；支付表单、重定向链与异常外发等深度检查需要守护进程的 CDP 桥，未启用时按降级处理。
- 判定事件上报本机守护进程的审计哈希链；守护进程不可用时写入本地 spool，恢复后重放。

## 加密库与 2FA（MCP）

bundle 还会插入一条名为 `boundary-manager` 的 MCP 客户端行。其 stdio 桥每次请求都从 `runtime.json` 读取本机守护进程的随机端口与轮换令牌，因此无需把机器路径或端口写死在产物里。

- MCP 工具面保持最小：`bm.secret.list`（只列元数据，永不返回值）、`bm.secret.use`（守护进程把明文注入子进程环境变量，只返回脱敏输出摘要）、`bm.secret.read`（必须取得一次性 2FA 租约后才返回明文）。
- 没有获批租约时 `bm.secret.read` 返回 2FA 挑战错误；批准后签发的租约绑定动作的 `intentDigest`、一次性且带有效期。
- 读取 `vault.db` 只会拿到密文，但会在审计链写入“敏感资产访问”高危告警；写入/删除受保护的加密库文件会被 secret 规则拒绝。

## 限制

- shell 命令只做文本推断，不能替代 DSH 自身的文件沙箱。
- shell 内的直接读取、Python/Node 子进程、编码载荷与第三方 CLI 属于已知空洞（证据包的 `declaration.json` 会列出）。
- DSH 0.3.0 的 `cua/operation-prepare` 是观察事件，监听者拒绝不会阻止操作；CUA 主要在 `tools/pre-execute` 拦截，在 prepare/submit 做尽力取消。
- 设备密钥或快照缺失/非法时 fail-closed。HMAC 验签密钥只保存在本机守护进程数据目录，不会随本压缩包下发。
- 加密库 KEK 只存在于守护进程进程内；Windows 上由 DPAPI 按当前用户保护且不出本机。被复制的 `vault.db` 无法在其他用户/机器解密。
- 经批准的 `bm.secret.read` 返回的明文会到达 MCP 调用方（模型上下文）；审计理由中会记录 `plaintextExposed: true`，仅用于极端场景。

## 停用

在 DSH 的 Plugins 中停用或移除 “Boundary Shield”，或执行 `install.ps1` 打印的回滚命令。移除插件不会删除审计数据。
