@echo off
rem Boundary Manager root launcher shim (double-click entry).
rem All logic and Chinese messages live in scripts\start-bm.cmd, which is kept with
rem CRLF line endings (see scripts\.gitattributes) so cmd.exe parses it correctly.
rem Usage: start-bm.cmd [--port N] [--data-dir DIR] [--config FILE] [--no-open] [--rebuild]
setlocal EnableExtensions
set "BM_SCRIPT=%~dp0scripts\start-bm.cmd"
if not exist "%BM_SCRIPT%" (
  echo [start-bm] Missing "%~dp0scripts\start-bm.cmd". The repository checkout is incomplete.
  pause
  exit /b 1
)
call "%BM_SCRIPT%" %*
set "BM_EXIT=%ERRORLEVEL%"
endlocal & exit /b %BM_EXIT%
