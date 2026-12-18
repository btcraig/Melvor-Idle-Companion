@echo off
cd /d "%~dp0"
if not exist web\dist\index.html (
  call npm --prefix web install
  call npm run build
)
node server\index.js --open
