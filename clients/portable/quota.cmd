@echo off
setlocal
cd /d "%~dp0"
where codex >nul 2>nul || goto missing
node -e "process.exit(+process.versions.node.split('.')[0] < 20 ? 1 : 0)" || goto missing
set "target=%LOCALAPPDATA%\Dual\ModelClient"
if exist "Mio.device" goto setup
if exist "%target%\device.dpapi" goto install
:setup
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File ".\Mio.ps1" --setup || goto failed
:install
xcopy /e /i /q /h /y catalog "%target%\catalog" || goto failed
call codex plugin marketplace add "%target%\catalog" || goto failed
call codex plugin add mio-quota@mio || goto failed
echo Open a new Codex chat and ask for Mio quota.
pause
exit /b 0
:missing
echo Install Codex CLI and Node.js 20+ first.
:failed
pause
exit /b 1
