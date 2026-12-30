@echo off
setlocal
title Echo frame labeller
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js is needed to run the Echo frame labeller, and it was not found on this computer.
  echo   Install the "LTS" version from https://nodejs.org , then double-click start.bat again.
  echo.
  pause
  exit /b 1
)

if not exist "app\vendor\ffmpeg-core\ffmpeg-core.wasm" goto :install
if not exist "app\vendor\mp4box\mp4box.all.min.js" goto :install
goto :run

:install
echo.
echo   First run: fetching the libraries the app needs. This takes a minute and needs internet once.
echo.
call npm.cmd install --no-fund --no-audit
if errorlevel 1 (
  echo.
  echo   The libraries could not be fetched. Check the internet connection and run start.bat again.
  echo.
  pause
  exit /b 1
)

:run
if not exist "app\samples\sample-echo.avi" node scripts\make-sample.mjs
node server.mjs %*
if errorlevel 1 pause
endlocal
