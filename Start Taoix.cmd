@echo off
setlocal
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
if exist "release\Taoix Desktop-win32-x64\Taoix Desktop.exe" (
  start "" "release\Taoix Desktop-win32-x64\Taoix Desktop.exe" --no-sandbox
) else (
  start "" "%~dp0node_modules\electron\dist\electron.exe" --no-sandbox "%~dp0"
)
endlocal
