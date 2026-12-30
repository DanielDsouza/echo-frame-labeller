@echo off
setlocal
title Echo frame labeller setup
cd /d "%~dp0"

if not exist "%~dp0node.exe" goto :notextracted
if not exist "%~dp0payload.pak" goto :notextracted
if not exist "%~dp0setup.mjs" goto :notextracted

"%~dp0node.exe" "%~dp0setup.mjs" %*
exit /b %errorlevel%

:notextracted
echo.
echo   The files that belong with Install are missing.
echo.
echo   Extract the whole zip first: right-click the zip and choose "Extract All".
echo   Then double-click Install in the folder that opens.
echo.
pause
exit /b 1
