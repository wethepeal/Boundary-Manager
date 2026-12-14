# __ARTIFACT_NAME__

这是 Boundary Manager 为 DeepSeek Harness 生成的边界插件压缩包。策略快照带有设备 HMAC 签名，压缩包本身不包含任何密钥、令牌或机器相关绝对路径。

## 安装前

1. 确认本机已运行或初始化过 `bmd`，数据目录中存在 `device-key.json` 与 `runtime.json`。
2. 确认真实 DSH 版本满足 `engines.dsh`：`__DSH_RANGE__`。

## 安装

PowerShell：

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Profile web
```

`install.ps1` 会检查本机设备密钥，然后通过 `dsh plugin --profile <profile> add <bundle 目录>` 安装。也可以在 DSH 的 Plugins 页面选择“Add plugin”并指向本目录下的 `bundle` 目录。

安装后在 Plugins 中确认 “Boundary Shield” 已启用。首次加载时插件会：

- 从本机数据目录读取 `device-key.json` 中的 HMAC 设备密钥，校验 `policy.snapshot.json`；
- 解析 daemon 发现文件 `runtime.json`，连接审计接口并上报判定事件；
- 若 `bmd` 不可达，按快照中的 `degradedMode` 降级；判定事件写入数据目录的 `spool/shield-events.jsonl`，恢复后自动重放。

## 验签密钥（F-3）

压缩包与 `MANIFEST.json` 不包含验签密钥。密钥只存在于本机 `%LOCALAPPDATA%\BoundaryManager\device-key.json`（或 `BM_DATA_DIR` / 平台标准目录），由 `bmd` 生成并保持当前用户可读。插件随 DSH 启动时读取该文件；缺失或损坏时直接 fail-closed。这样产物可以安全入库、分享或复制到别处，拿到产物的人无法伪造快照，也无法解密任何本机密钥。

## 回滚

```powershell
__ROLLBACK_COMMAND__
```

或在 DSH Plugins 中停用/移除 “Boundary Shield”。移除插件不会删除审计数据。

## 排障

- 插件加载后所有工具被拒：检查 `policy.snapshot.json` 与本机 `device-key.json` 是否匹配，以及 `bmd` 是否运行。
- `boundary-shield` 只做软约束与留证：shell 命令只做文本推断，无法替代 DSH 自身的文件沙箱；已知空洞见 `bundle/docs/DETAIL.md` 与证据包 `declaration.json`。
- 需要放行某个可执行文件时，在 Studio 的守卫目录页登记到 ExecAllowlist；登记 shell/脚本运行时必须二次确认，并会在证据包中标记“存在任意执行入口”。
