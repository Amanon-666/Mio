@echo off
setlocal DisableDelayedExpansion
title Mio Studio
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0studio.ps1" "%~1"
if errorlevel 1 pause
endlocal
