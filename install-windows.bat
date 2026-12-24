@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  if not exist "C:\Program Files\nodejs\node.exe" (
    echo ==========================================
    echo   Node.js ne nayden na etom PK.
    echo   Skachayte i ustanovite Node.js 24 LTS:
    echo   https://nodejs.org
    echo ==========================================
    start "" "https://nodejs.org"
    pause
    exit /b 1
  )
)

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$dir = '%~dp0'.TrimEnd('\'); " ^
  "$ws = New-Object -ComObject WScript.Shell; " ^
  "$wscript = Join-Path $env:WINDIR 'System32\wscript.exe'; " ^
  "$vbs = Join-Path $dir 'launch-app.vbs'; " ^
  "$ico = Join-Path $dir 'assets\tracker.ico'; " ^
  "$targets = @((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Трекер времени.lnk'), (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Трекер времени.lnk')); " ^
  "foreach ($t in $targets) { $s = $ws.CreateShortcut($t); $s.TargetPath = $wscript; $s.Arguments = '\"' + $vbs + '\"'; $s.WorkingDirectory = $dir; $s.IconLocation = $ico + ',0'; $s.Save() }; " ^
  "$startupLnk = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\LocalTimeTracker.lnk'; " ^
  "$sh = $ws.CreateShortcut($startupLnk); $sh.TargetPath = $wscript; $sh.Arguments = '\"' + (Join-Path $dir 'start-hidden.vbs') + '\"'; $sh.WorkingDirectory = $dir; $sh.IconLocation = $ico + ',0'; $sh.Save()"

echo.
echo Gotovo! Yarlyk "Трекер времени" sozdan na Rabochem stole, v menyu Pusk i dobavlen v avtozagruzku Windows.
echo Mozhete peretashchit ego na nizhnyuyu panel zadach.
echo.
start "" wscript.exe "%~dp0launch-app.vbs"
pause
