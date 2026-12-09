@echo off
REM ============================================================
REM  cms-server in LOCAL TURSO mode  (entry script)
REM
REM  1) turso_local.py : libSQL /v2/pipeline on 127.0.0.1:8081
REM     (reads/writes the SAME server\cms.db, no Docker needed)
REM  2) cms-server      : :8088, queries go through the Turso path
REM     TURSO_URL / STATIC_DIR come from server\.env (load_dotenv)
REM
REM  Requires: tgt_build4\debug\cms-server.exe  (build_sections.cmd)
REM  Fallback: start_sqlite.cmd  (plain local SQLite, ignores .env)
REM ============================================================
setlocal
cd /d "%~dp0"

netstat -ano | findstr ":8081" | findstr LISTENING >nul
if errorlevel 1 (
  echo [1/2] starting libsql protocol server on 127.0.0.1:8081 ...
  start "turso-local" /min cmd /c run_turso_local.cmd
) else (
  echo [1/2] :8081 already listening, skip
)

REM wait for 8081 (up to ~20s)
for /l %%i in (1,1,20) do (
  netstat -ano | findstr ":8081" | findstr LISTENING >nul && goto :turso_ready
  ping -n 2 -w 1000 127.0.0.1 >nul
)
:turso_ready
netstat -ano | findstr ":8081" | findstr LISTENING >nul
if errorlevel 1 (
  echo [ERROR] 8081 is not listening - see "%~dp0logs\turso-local.log"
  exit /b 1
)
echo [1/2] :8081 ready

netstat -ano | findstr ":8088" | findstr LISTENING >nul
if not errorlevel 1 (
  echo [2/2] :8088 already listening, skip - nothing to do
  goto :done
)

echo [2/2] starting cms-server on :8088 (TURSO mode, config from .env) ...
start "cms-server" /min cmd /c run_cms_turso.cmd

:done
echo.
echo DONE   health : http://127.0.0.1:8088/healthz
echo        admin  : http://127.0.0.1:8088/
echo        data   : %~dp0cms.db   (same file as SQLite mode)
echo        logs   : %~dp0logs
endlocal
