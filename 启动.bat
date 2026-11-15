@echo off
chcp 65001 >nul
title 一起看 · 线上放映厅
cd /d "%~dp0"
if not exist node_modules (
  echo 首次运行，正在安装依赖...
  call npm install
)
node server.js
echo.
echo 服务已停止。按任意键关闭窗口。
pause >nul
