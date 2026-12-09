@echo off
REM ============================================================
REM  coucouya CMS -- STOP  (Local Turso stack)
REM  Stops the background windows started by start.cmd / dev.cmd.
REM  Safe: only targets the named windows / cms-server.exe.
REM ============================================================
setlocal
echo Stopping coucouya CMS stack ...

REM The /min helper windows are titled turso-local and cms-server.
taskkill /F /FI "WINDOWTITLE eq turso-local" >nul 2>&1
taskkill /F /FI "WINDOWTITLE eq cms-server"  >nul 2>&1

REM Belt-and-suspenders for the Rust binary.
taskkill /F /IM cms-server.exe >nul 2>&1

REM The vite dev window (dev.cmd) is titled web-dev; stop it too.
taskkill /F /FI "WINDOWTITLE eq web-dev" >nul 2>&1

echo Done. If anything lingers on :8081/:8088/:5188, close its window or:
echo   taskkill /F /IM cms-server.exe
echo   taskkill /F /FI "WINDOWTITLE eq turso-local"
echo   taskkill /F /FI "WINDOWTITLE eq web-dev"
endlocal
