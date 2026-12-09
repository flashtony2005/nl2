@echo off
REM ============================================================
REM  Rebuild cms-server and restart :8088  (one command)
REM
REM  - Stops the running server first (Windows cannot overwrite
REM    a running exe).
REM  - Incremental build into warm tgt_build4.
REM  - Restarts via start_turso.cmd, which reads server\.env
REM    (TURSO_URL / STATIC_DIR) and brings up turso_local first
REM    if :8081 is not listening.
REM  - Removes the stale 0-byte .cargo-build-lock left by an
REM    interrupted build (otherwise cargo fails with os error 5).
REM
REM  This file is pure ASCII with CRLF line endings on purpose:
REM  cmd.exe mangles UTF-8 / LF-only batch files.
REM  Run from YOUR OWN terminal (double-click is OK).
REM ============================================================

set MSVC=C:/Program Files\Microsoft Visual Studio\2022\Community\VC\Tools\MSVC\14.43.34808
set SDK=C:/Program Files (x86)\Windows Kits\10
set SDKVER=10.0.26100.0

set "INCLUDE=%MSVC%\include;%SDK%\Include\%SDKVER%\ucrt;%SDK%\Include\%SDKVER%\um;%SDK%\Include\%SDKVER%\shared;%SDK%\Include\%SDKVER%\winrt;%SDK%\Include\%SDKVER%\cppwinrt"
set "LIB=%MSVC%\lib\x64;%SDK%\Lib\%SDKVER%\ucrt\x64;%SDK%\Lib\%SDKVER%\um\x64"
set "VCToolsInstallDir=%MSVC%"
set "WindowsSdkDir=%SDK%"
set "UCRTVersion=%SDKVER%"
REM Portable: build into <server>\tgt_build4 so run_cms_turso.cmd finds the exe
REM after a copy. (Originally hardcoded to F:/project/admin/server/tgt_build4.)
set CARGO_TARGET_DIR=%~dp0tgt_build4

cd /d "%~dp0"

if exist "tgt_build4\debug\.cargo-build-lock" (
  echo [0/3] Removing stale build lock ...
  del /q "tgt_build4\debug\.cargo-build-lock"
)

echo [1/3] Stopping cms-server on :8088 ...
taskkill /F /IM cms-server.exe 2>nul
timeout /t 2 /nobreak >nul

echo [2/3] Building (incremental, a few minutes) ...
cargo build
if errorlevel 1 (
  echo.
  echo BUILD FAILED - nothing was restarted. Check errors above.
  pause
  exit /b 1
)

echo [3/3] Restarting via start_turso.cmd (config from .env) ...
call "%~dp0start_turso.cmd"

echo.
echo DONE. health: http://127.0.0.1:8088/healthz
pause
