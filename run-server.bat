@echo off
rem Starts the photo server (server\src\index.js) and keeps it, the web app and the phone app (pwa) up to date while you work.
rem Double-click it, or run it from a terminal. Everything runs in this one window, each line marked [server], [web] or [pwa].
rem   a change in server\src          restarts the server by itself
rem   a change in web\src (and index.html, styles)   rebuilds web\build; reload the browser tab to see it
rem   a change in pwa\src, or in web\src (the phone app uses it too)   rebuilds pwa\build, the app at /app/
rem "run-server.bat nowatch" turns all of that off: the server runs once and web and pwa stay as they were built.
rem Settings (PORT, DB_PATH, ...) are read from server\.env when that file exists; see server\.env.example.
rem Changes to server\.env, vite.config.ts or package.json are read only at start: press Ctrl+C and run this file again.
rem A rebuild does not type-check. Before you commit, run  npm run build  in web and in pwa (it runs tsc first).
setlocal
title Photo server

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22.13 or newer is needed, but "node" was not found. Install it from https://nodejs.org
  goto :failed
)

rem first run: install the server's dependencies
if not exist "%~dp0server\node_modules" (
  echo Installing the server's dependencies...
  pushd "%~dp0server"
  call npm install --omit=dev
  if errorlevel 1 goto :failed
  popd
)

rem the server shows the built web app (web\build) and phone app (pwa\build): install and build each once when it is missing
rem (the watchers below rebuild them as the code changes, but they need their dependencies installed to do it)
if not exist "%~dp0web\node_modules" (
  echo Installing the web app's dependencies, this is done only once...
  pushd "%~dp0web"
  call npm install
  if errorlevel 1 goto :failed
  popd
)
if not exist "%~dp0web\build\index.html" (
  echo Building the web app, this is done only once...
  pushd "%~dp0web"
  call npm run build
  if errorlevel 1 goto :failed
  popd
)
if not exist "%~dp0pwa\node_modules" (
  echo Installing the phone app's dependencies, this is done only once...
  pushd "%~dp0pwa"
  call npm install
  if errorlevel 1 goto :failed
  popd
)
if not exist "%~dp0pwa\build\index.html" (
  echo Building the phone app, this is done only once...
  pushd "%~dp0pwa"
  call npm run build
  if errorlevel 1 goto :failed
  popd
)

rem run-server-watch.mjs starts the server and the two watchers and marks every output line with its name; it ends them all on Ctrl+C
node "%~dp0run-server-watch.mjs" %~1
set EXITCODE=%errorlevel%

echo.
echo The server stopped (exit code %EXITCODE%).
pause
exit /b %EXITCODE%

:failed
echo.
echo The server was not started.
pause
exit /b 1
