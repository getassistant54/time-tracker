@echo off
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*time-tracker*server.js*' -or ($_.Name -eq 'node.exe' -and $_.CommandLine -like '*src/server.js*') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"
echo Time Tracker stopped.
pause
