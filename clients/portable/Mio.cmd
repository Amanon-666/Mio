@echo off
setlocal
title Mio
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -STA -ExecutionPolicy RemoteSigned -File "%~dp0Mio.ps1" --open
if errorlevel 1 pause
endlocal
