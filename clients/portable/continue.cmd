@echo off
setlocal
node "%~dp0continue.cjs"
if errorlevel 1 pause
endlocal
