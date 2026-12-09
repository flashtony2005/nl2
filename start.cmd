@echo off
REM ============================================================
REM  coucouya CMS -- ONE-CLICK STARTUP  (Direct local SQLite, default)
REM
REM  Brings up the full stack from a single command:
REM    :8088  cms-server               (serves /api  +  web/dist SPA, primary)
REM    :5188  SAME cms-server process  (second listener, EXTRA_PORTS=5188)
REM            -> 5188 is Rust-served too; no node/vite dev process is started.
REM
REM  Database: server\.env does NOT set TURSO_URL, so cmsdb::connect() takes
REM  the Backend::Local branch and opens server\cms.db directly (WAL +
REM  busy_timeout=5000 + synchronous=NORMAL + foreign_keys=ON).
REM  Measured 2026-11-07: DB endpoint 52.1ms -> 7.9ms, plus ~36MB RSS saved
REM  versus the old libSQL HTTP emulator. Do NOT run turso_local.py in this
REM  mode - two writers on one SQLite file interfere with each other.
REM  To use the libSQL emulator or Turso cloud instead, use start_turso.cmd.
REM
REM  First run is self-healing:
REM    * installs web deps if web\node_modules is missing
REM    * builds web\dist if missing (vite build)
REM    * builds the Rust backend on first run if no prebuilt exe is found
REM      (requires cargo + MSVC on this machine)
REM  Re-running is safe: it skips anything already listening.
REM
REM  Usage:
REM    start.cmd           build-if-needed, then run
REM    start.cmd /nobuild  run only; do not install or build anything
REM
REM  Open:  http://127.0.0.1:8088/   (cms-server serves the SPA + API)
REM ============================================================
setlocal
set "ROOT=%~dp0"
set "SERVER=%ROOT%server"
set "ADMIN=%ROOT%admin"
set "LOGS=%SERVER%\logs"

set NOBUILD=0
if /i "%~1"=="/nobuild" set NOBUILD=1

if not exist "%LOGS%" mkdir "%LOGS%"

echo ============================================================
echo  coucouya CMS  -  one-click startup  -  direct SQLite mode
echo ============================================================

REM ---- 1. Frontend: node_modules + web/dist ----
if %NOBUILD%==0 (
  if not exist "%ADMIN%\node_modules" (
    echo [admin] node_modules missing - installing, first run takes a minute or two
    pushd "%ADMIN%"
    call npm install --legacy-peer-deps --no-audit --no-fund
    if errorlevel 1 ( popd && echo [admin] npm install FAILED - check network and npm. && goto :done )
    popd
  ) else (
    echo [admin] node_modules present, skip install
  )

  if not exist "%ADMIN%\dist" (
    echo [admin] admin/dist missing - building with vite build
    pushd "%ADMIN%"
    call npm run build
    if errorlevel 1 ( popd && echo [admin] vite build FAILED - see errors above. && goto :done )
    popd
  ) else (
    echo [admin] web/dist present, skip build
  )
) else (
  echo [admin] /nobuild: using existing web/dist if present
)

REM ---- 2. :8081 is intentionally NOT started ----
REM Default mode connects straight to server\cms.db. turso_local.py would be a
REM second writer on the same file, so it must stay down. Use start_turso.cmd
REM if you explicitly want the libSQL emulator.
netstat -ano | findstr ":8081" | findstr LISTENING >nul
if not errorlevel 1 (
  echo [WARN] :8081 is still listening - turso_local.py conflicts with direct mode.
  echo        Stop it first: taskkill /F /FI "WINDOWTITLE eq turso-local"
  goto :done
)

REM ---- 3. :8088 cms-server ----
netstat -ano | findstr ":8088" | findstr LISTENING >nul
if not errorlevel 1 (
  echo [1/1] :8088 already listening, skip
  goto :done
)

REM Custom cargo on this host ignores CARGO_TARGET_DIR and builds into ./target.
REM Standard cargo honours tgt_build4. Probe both.
set "EXE=%SERVER%\target\debug\cms-server.exe"
if not exist "%EXE%" set "EXE=%SERVER%\target\release\cms-server.exe"
if not exist "%EXE%" set "EXE=%SERVER%\tgt_build4\debug\cms-server.exe"
if not exist "%EXE%" set "EXE=%SERVER%\tgt_build4\release\cms-server.exe"
if not exist "%EXE%" (
  if %NOBUILD%==0 (
    echo [1/1] no prebuilt backend - building with cargo, first run takes a few minutes
    call "%SERVER%\build_sections.cmd"
  ) else (
    echo [ERROR] no prebuilt cms-server.exe and /nobuild was set.
    echo         Run start.cmd without /nobuild, or run build_sections.cmd first.
    goto :done
  )
)

echo [1/1] starting cms-server on :8088
start "cms-server" /min cmd /c "%SERVER%\run_cms_turso.cmd"

:done
echo.
echo ------------------------------------------------------------
echo  Stack URLs
echo    Admin UI + API : http://127.0.0.1:8088/      (served by cms-server)
echo    Frontend 5188  : http://127.0.0.1:5188/      (same Rust process, web/dist)
echo    H5 mobile      : http://127.0.0.1:8088/h5/   (Zuobu guide, Rust compat API)
echo    logs           : %LOGS%
echo  Stop: close the cms-server window, or run stop.cmd
echo ------------------------------------------------------------
endlocal
