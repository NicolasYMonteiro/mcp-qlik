@echo off
setlocal
cd /d "%~dp0.."
node "bin\run-mcp-docker.mjs"
