@echo off
setlocal
cd /d "%~dp0.."
if not exist "dist\index.js" (
  echo [mcp-qlik] dist\index.js ausente — rode npm run build em mcp-qlik\ 1>&2
  exit /b 1
)
node "dist\index.js"
