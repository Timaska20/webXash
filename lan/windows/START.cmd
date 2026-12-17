@echo off
chcp 65001 >nul
cd /d "%~dp0"
where py >nul 2>nul
if %errorlevel%==0 (
  py -3 lan-host.py
) else (
  python lan-host.py
)
if errorlevel 1 echo Server stopped or failed. See messages above.
pause
