param(
    [string]$Profile = "web",
    [string]$DshCommand = "dsh",
    [string]$DataDir = $env:BM_DATA_DIR
)

$ErrorActionPreference = "Stop"
$bundle = Join-Path $PSScriptRoot "bundle"
$manifest = Join-Path $bundle "package.json"
if (-not (Test-Path $manifest)) {
    throw "未找到 bundle/package.json；请从解压后的产物根目录运行本脚本。"
}

if ([string]::IsNullOrWhiteSpace($DataDir)) {
    if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        throw "无法解析数据目录：请设置 BM_DATA_DIR 或 LOCALAPPDATA。"
    }
    $DataDir = Join-Path $env:LOCALAPPDATA "BoundaryManager"
}

$deviceKey = Join-Path $DataDir "device-key.json"
if (-not (Test-Path $deviceKey)) {
    throw "未找到设备密钥：$deviceKey。请先启动 bmd 完成初始化（策略快照的验签密钥不会随压缩包下发）。"
}
if (-not (Test-Path (Join-Path $DataDir "runtime.json"))) {
    Write-Warning "未发现 runtime.json；插件会按降级策略运行。建议先启动 bmd。"
}

Write-Host "安装 Boundary Shield 到 DSH profile '$Profile'..."
& $DshCommand plugin --profile $Profile add $bundle
if ($LASTEXITCODE -ne 0) {
    throw "dsh plugin add 失败（退出码 $LASTEXITCODE）。请检查 DSH 版本与 profile。"
}

Write-Host "安装完成。下一步："
Write-Host "  1. 打开 DSH -> Plugins，确认 'Boundary Shield' 已启用；"
Write-Host "  2. 确认 bmd 正在运行（插件将从 $DataDir 读取验签密钥与发现文件）；"
Write-Host "  3. 回滚命令：$DshCommand plugin --profile $Profile remove @boundary-manager/shield-dsh"
