@echo off
title Telaco - Compartilhamento via Cloudflare Tunnel
cd /d "%~dp0"
if not exist "node_modules" (
  echo Instalando dependencias do projeto...
  call npm install
)
echo Iniciando servidor e tunel Cloudflare...
node server.js
pause
