@echo off
title Telaco - Compartilhamento via Cloudflare Tunnel
cd /d "%~dp0"
echo Iniciando servidor e tunel Cloudflare...
node server.js
pause
