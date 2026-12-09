@echo off
cd /d "%~dp0hub"
if not exist node_modules call npm install --omit=dev
node server.js
