@echo off
rem Gets the newest version of room from GitHub. Your config.json and sign-ins are kept.
echo Downloading the newest room...
powershell -NoProfile -Command "$ErrorActionPreference=\"Stop\"; try { $z=\"$env:TEMP\room.zip\"; Invoke-WebRequest https://github.com/coder-league/room/archive/refs/heads/main.zip -OutFile $z -UseBasicParsing; Remove-Item \"$env:TEMP\room-update\" -Recurse -Force -ErrorAction SilentlyContinue; Expand-Archive $z \"$env:TEMP\room-update\" -Force; exit 0 } catch { Write-Host $_.Exception.Message; exit 1 }"
if errorlevel 1 goto failed
if not exist "%TEMP%\room-update\room-main\hub\server.js" goto failed
echo Stopping the hub...
taskkill /im node.exe /f >nul 2>&1
robocopy "%TEMP%\room-update\room-main" "%~dp0." /E /XD node_modules data /XF config.json /NFL /NDL /NJH /NJS
echo Done. The hub is running in the background now.
wscript "%~dp0start-hub-hidden.vbs"
timeout /t 4 >nul
exit /b
:failed
echo.
echo Could not download the update. Is the GitHub repo set to public?
echo Nothing was changed.
pause
