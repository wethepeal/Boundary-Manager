#!/usr/bin/env bash
set -euo pipefail

# v1 只承诺 Windows；此脚本为 macOS/Linux 预留并明确提示。
if [ "$(uname -s)" != "MINGW"* ] && [ "$(uname -s)" != "MSYS"* ] && [ "$(uname -s)" != "CYGWIN"* ]; then
  echo "Boundary Shield v1 只支持 Windows + DSH；请改用 install.ps1。" >&2
  exit 2
fi

PROFILE="${DSH_PROFILE:-web}"
DSH_COMMAND="${DSH_COMMAND:-dsh}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_DIR="$SCRIPT_DIR/bundle"

if [ ! -f "$BUNDLE_DIR/package.json" ]; then
  echo "未找到 bundle/package.json；请从解压后的产物根目录运行本脚本。" >&2
  exit 1
fi

echo "安装 Boundary Shield 到 DSH profile '$PROFILE'..."
"$DSH_COMMAND" plugin --profile "$PROFILE" add "$BUNDLE_DIR"
echo "回滚：$DSH_COMMAND plugin --profile $PROFILE remove @boundary-manager/shield-dsh"
