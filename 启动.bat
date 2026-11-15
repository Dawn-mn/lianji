@echo off
chcp 65001 >nul
title 一起看 · 启动器（调试用）
cd /d "%~dp0"
echo 正在启动「一起看」……浏览器会自动打开，这个窗口跑完就自己关。
echo 日常用请双击桌面图标（或 启动.vbs），那个不会弹黑窗口。
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\launch.ps1" -NoTray
if errorlevel 1 (
  echo.
  echo 启动失败：把上面的信息发我，或者看 server.err.log
  pause >nul
)
