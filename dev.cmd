@echo off
REM ============================================================
REM  coucouya CMS -- DEV MODE  (Local Turso)
REM
REM  Brings up the local stack.  Since 2026-11-07 the built frontend is
REM  served by the RUST process itself -- no node/vite dev server is needed:
REM    :8081  libSQL emulator     (server\turso_local.py)
REM    :8088  cms-server          (API + web/dist SPA, primary listener)
REM    :5188  SAME cms-server     (second listener via EXTRA_PORTS=5188)
REM
REM  Both ports serve identical web/dist + /api.  HMR is gone on 5188.
REM  If you really need HMR, run `npm run dev` inside web\ manually
REM  (vite.config.ts now uses port 5199 so it cannot steal 5188).
REM
REM  Usage:
REM    dev.cmd           install deps + build web/dist if missing, then run
REM    dev.cmd /nobuild  run only; do not install or build
REM
REM  Open:  http://127.0.0.1:5188/   (Rust-served frontend + same-origin /api)
REM ============================================================
setlocal
set "ROOT=%~dp0"
set "SERVER=%ROOT%server"
set "WEB=%ROOT%web"
set "LOGS=%SERVER%\logs"

set NOBUILD=0
if /i "%~1"=="/nobuild" set NOBUILD=1
if not exist "%LOGS%" mkdir "%LOGS%"

echo ============================================================
echo  coucouya CMS  -  DEV mode  -  Local Turso
echo ============================================================

REM ---- 1. ensure web deps ----
if %NOBUILD%==0 (
  if not exist "%WEB%\node_modules" (
    echo [web] node_modules missing - installing
    pushd "%WEB%"
    call npm install --legacy-peer-deps --no-audit --no-fund
    if errorlevel 1 ( popd && echo [web] npm install FAILED - check network and npm. && goto :done )
    popd
  ) else (
    echo [web] node_modules present, skip install
  )
) else (
  echo [web] /nobuild: using existing node_modules if present
)

REM ---- 2. :8081 libSQL emulator ----
netstat -ano | findstr ":8081" | findstr LISTENING >nul
if errorlevel 1 (
  echo [1/4] starting libSQL server on :8081
  start "turso-local" /min cmd /c "%SERVER%\run_turso_local.cmd"
) else (
  echo [1/4] :8081 already listening, skip
)

for /l %%i in (1,1,20) do (
  netstat -ano | findstr ":8081" | findstr LISTENING >nul && goto :t1
  ping -n 2 -w 500 127.0.0.1 >nul
)
:t1
netstat -ano | findstr ":8081" | findstr LISTENING >nul
if errorlevel 1 (
  echo [ERROR] :8081 did not start - see "%LOGS%\turso-local.log"
  goto :done
)
echo [1/4] :8081 ready

REM ---- 3. :8088 cms-server ----
netstat -ano | findstr ":8088" | findstr LISTENING >nul
if errorlevel 1 (
  set "EXE=%SERVER%\target\debug\cms-server.exe"
  if not exist "%EXE%" set "EXE=%SERVER%\target\release\cms-server.exe"
  if not exist "%EXE%" set "EXE=%SERVER%\tgt_build4\debug\cms-server.exe"
  if not exist "%EXE%" set "EXE=%SERVER%\tgt_build4\release\cms-server.exe"
  if not exist "%EXE%" (
    if %NOBUILD%==0 (
      echo [2/4] no prebuilt backend - building with cargo
      call "%SERVER%\build_sections.cmd"
    ) else (
      echo [ERROR] no prebuilt cms-server.exe and /nobuild was set; run build_sections.cmd first
      goto :done
    )
  )
  echo [2/4] starting cms-server on :8088
  start "cms-server" /min cmd /c "%SERVER%\run_cms_turso.cmd"
) else (
  echo [2/4] :8088 already listening, skip
)

REM ---- 4. frontend artifact -------------------------------------------
REM 5188 is now a second listener of the SAME cms-server process (see
REM server/.env EXTRA_PORTS).  It serves web/dist directly, so we only need
REM to guarantee that the build output exists -- no vite dev process.
if %NOBUILD%==0 (
  if not exist "%WEB%\dist\index.html" (
    echo [4/4] web/dist missing - building with vite build
    pushd "%WEB%"
    call npm run build
    if errorlevel 1 ( popd && echo [web] vite build FAILED && goto :done )
    popd
  ) else (
    echo [4/4] web/dist present; Rust serves it on :8088 and :5188
  )
) else (
  echo [4/4] /nobuild: using existing web/dist if present
)

:done
echo.
echo ------------------------------------------------------------
echo  Local URLs  (all Rust-served)
echo    Frontend    : http://127.0.0.1:5188/   (web/dist, same-origin /api)
echo    Admin + API : http://127.0.0.1:8088/   (same process, primary port)
echo    H5 mobile   : http://127.0.0.1:8088/h5/
echo    libSQL 8081 : http://127.0.0.1:8081/health
echo  Stop: close the turso-local / cms-server windows, or run stop.cmd
echo ------------------------------------------------------------
endlocal
