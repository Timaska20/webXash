@echo off
chcp 65001 >nul
cd /d "%~dp0"
py -3 lan-host.py
if errorlevel 1 echo Server stopped or failed. See messages above.
pause
