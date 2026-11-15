@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在停止「一起看」……
powershell -NoProfile -ExecutionPolicy Bypass -Command "$p=(Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess; if ($p) { Stop-Process -Id $p -Force; Write-Host ('已停止，pid ' + $p) } else { Write-Host '本来就沒在运行' }"
echo 如果右下角托盘图标还在，右键点「退出」把它也关掉。
