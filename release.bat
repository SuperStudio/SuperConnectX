@echo off
cd /d "%~dp0"
call npm run release
exit /b %errorlevel%
