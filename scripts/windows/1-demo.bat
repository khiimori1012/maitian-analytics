@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
for %%I in ("%~dp0..\..") do set "APP_DIR=%%~fI"
if not exist "%APP_DIR%\src\demo.mjs" (
  echo 找不到当前项目入口，请按 README-L1.md 检查项目目录。
  exit /b 1
)
cd /d "%APP_DIR%" || exit /b 1
echo 仅使用本机演示数据，不访问真实账号。
echo http://localhost:8788/?key=demo
node src\demo.mjs
set "RC=%ERRORLEVEL%"
pause
exit /b %RC%
