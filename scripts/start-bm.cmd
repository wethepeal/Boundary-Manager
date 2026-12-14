@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Boundary Manager

rem ============================================================
rem  Boundary Manager 本地启动器（Windows 双击壳的实现）
rem  由仓库根的 start-bm.cmd 调用；调用本目录的 dev.mjs，不依赖仓库外部的路径或脚本。
rem  用法: start-bm.cmd [--port N] [--data-dir DIR] [--config FILE] [--no-open] [--rebuild]
rem ============================================================

set "BM_SCRIPTS=%~dp0"
for %%I in ("%BM_SCRIPTS%..") do set "BM_ROOT=%%~fI"
pushd "%BM_ROOT%" >nul 2>nul
if errorlevel 1 (
  echo [start-bm] 无法进入仓库目录：%BM_ROOT%
  echo [start-bm] 请确认 start-bm.cmd 位于仓库根目录且目录可读。
  pause
  exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
  echo [start-bm] 未找到 Node.js。请先安装 Node 24 或更高版本（https://nodejs.org/），然后重试。
  echo [start-bm] 安装完成后重新双击 start-bm.cmd 即可。
  pause
  popd >nul 2>nul
  exit /b 1
)

if not exist "%BM_ROOT%\scripts\dev.mjs" (
  echo [start-bm] 未找到启动脚本：%BM_ROOT%\scripts\dev.mjs
  echo [start-bm] 请确认本目录是完整的 Boundary Manager 仓库。
  pause
  popd >nul 2>nul
  exit /b 1
)

node "%BM_ROOT%\scripts\dev.mjs" %*
set "BM_EXIT=%ERRORLEVEL%"

if not "%BM_EXIT%"=="0" (
  echo.
  echo [start-bm] 启动失败或异常退出（退出码 %BM_EXIT%）。中文原因见上方提示，修复后可重新双击本文件。
  echo [start-bm] 若端口被占用，可加参数改用其他端口，例如：start-bm.cmd --port 4830
  pause
)

popd >nul 2>nul
endlocal & exit /b %BM_EXIT%
