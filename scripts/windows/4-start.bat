@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
for %%I in ("%~dp0..\..") do set "APP_DIR=%%~fI"
if not exist "%APP_DIR%\src\hub.mjs" (
  echo 找不到当前项目入口，请按 README-L1.md 检查项目目录。
  exit /b 1
)
if not defined MAITIAN_CONFIG set "MAITIAN_CONFIG=%APP_DIR%\config.json"
if not exist "%MAITIAN_CONFIG%" (
  echo 找不到只读配置，请按 README-L1.md 第一步初始化或检查 MAITIAN_CONFIG。
  exit /b 1
)
for %%I in ("%MAITIAN_CONFIG%") do set "MAITIAN_CONFIG=%%~fI"
cd /d "%APP_DIR%" || exit /b 1
node -e "try { const c = JSON.parse(require('node:fs').readFileSync(process.env.MAITIAN_CONFIG, 'utf8')); const key = typeof c.web?.key === 'string' ? c.web.key.trim().toLowerCase() : ''; if (c.readOnly !== true || c.plugin !== 'builtin-readonly' || !key || ['换成一串随机字符，网页访问口令', 'your_local_key', 'changeme', 'your-password'].includes(key)) process.exit(1); } catch { process.exit(1); }"
if errorlevel 1 (
  echo 请检查 Node.js 和只读配置，按 README-L1.md 第一步启用只读模式并设置非空口令，请勿使用示例口令。
  exit /b 1
)
echo 访问口令以本机配置中的 web.key 为准，默认使用 config.json。此脚本不显示口令。
echo 首次使用请按 README-L1.md 从 config.maitian-l1.example.json 初始化，保存权限为 0600。
echo 关闭此窗口将停止后台服务。
node src\hub.mjs daemon
set "RC=%ERRORLEVEL%"
pause
exit /b %RC%
