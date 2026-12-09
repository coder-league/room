@echo off
rem Gets the newest version of room from GitHub. Your config.json and sign-ins are kept.
echo Updating room...
taskkill /im node.exe /f >nul 2>&1
powershell -NoProfile -Command "$z=\"$env:TEMP\room.zip\"; Invoke-WebRequest https://github.com/coder-league/room/archive/refs/heads/main.zip -OutFile $z; Remove-Item \"$env:TEMP\room-update\" -Recurse -Force -ErrorAction SilentlyContinue; Expand-Archive $z \"$env:TEMP\room-update\""
if errorlevel 1 (echo Could not download. Is the repo public? & pause & exit /b)
robocopy "%TEMP%\room-update\room-main" "%~dp0." /E /XD node_modules data /XF config.json /NFL /NDL /NJH /NJS
echo Done. The hub is running in the background now.
wscript "%~dp0start-hub-hidden.vbs"
