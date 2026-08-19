@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0configure-ziniao.ps1" %*
