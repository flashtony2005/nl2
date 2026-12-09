@echo off
REM ============================================================
REM  cms-server on plain local SQLite  (fallback / rollback)
REM  Ignores server\.env entirely via DOTENV_PATH -> nonexistent
REM  file, so no TURSO_URL is injected and db::connect() takes
REM  the local SQLite branch. Runs in the foreground (Ctrl+C).
REM ============================================================
setlocal
cd /d "%~dp0"

REM Safety: turso_local.py also writes cms.db. Two writers on one SQLite file
REM (WAL) can interfere, so refuse to start while 8081 is still listening.
netstat -ano | findstr ":8081" | findstr LISTENING >nul
if not errorlevel 1 (
  echo [WARN] 8081 is still listening - stop the Turso local server first:
  echo        Stop-ScheduledTask -TaskName admin-turso-local
  echo        (or close the "turso-local" window)
  pause
)

set "DOTENV_PATH=__no_dotenv__"
set "STATIC_DIR=../admin/dist"

echo [sqlite] starting cms-server on :8088  (local SQLite, .env ignored)
echo [sqlite] db file : %~dp0cms.db
echo.
tgt_build4\debug\cms-server.exe
endlocal
