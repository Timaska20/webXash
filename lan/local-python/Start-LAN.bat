@echo off
chcp 65001 >nul
set PYTHONUTF8=1
cd /d "%~dp0"
where py >nul 2>&1
if %errorlevel%==0 (
  py -3 rooms.py
) else (
  python rooms.py
)
echo.
echo Server stopped.
pause
