@echo off
REM Internal helper - launched by start_turso.cmd (not for direct use).
REM Runs cms-server in the foreground so its output can be redirected.
REM TURSO_URL / TURSO_AUTH_TOKEN / STATIC_DIR are read from server\.env
REM by load_dotenv(), so no env vars are set here on purpose: this is what
REM proves the ".env only" startup path works.
setlocal
cd /d "%~dp0"
if not exist "logs" mkdir "logs"
REM This machine ships a custom cargo that ignores CARGO_TARGET_DIR and
REM always builds into ./target. Standard cargo honours tgt_build4.
REM Try both so the same scripts work on either toolchain.
REM USE_RELEASE=1 时优先跑 target\release（cargo build --release 的产物）。
REM 只有 release 产物存在时也会自动回退到它，避免「编了 release 却启动 debug」。
set "EXE=target\debug\cms-server.exe"
if /i "%USE_RELEASE%"=="1" set "EXE=target\release\cms-server.exe"
if not exist "%EXE%" set "EXE=target\release\cms-server.exe"
if not exist "%EXE%" set "EXE=tgt_build4\debug\cms-server.exe"
if not exist "%EXE%" set "EXE=tgt_build4\release\cms-server.exe"
if not exist "%EXE%" (
  echo [ERROR] cms-server.exe not found in target\debug, target\release,
  echo         tgt_build4\debug or tgt_build4\release
  echo         run build_sections.cmd first
  exit /b 1
)
"%EXE%" > "logs\cms-server.log" 2>&1
endlocal
