@echo off
REM Internal helper - launched by start_turso.cmd (not for direct use).
REM Runs the libSQL protocol server in the foreground so its output can be
REM redirected to a log file. Writes to the SAME cms.db as cms-server.
setlocal
cd /d "%~dp0"
if not exist "logs" mkdir "logs"
set "TURSO_LOCAL_DB=%~dp0cms.db"
python -u turso_local.py > "logs\turso-local.log" 2>&1
endlocal
