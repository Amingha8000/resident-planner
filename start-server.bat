@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
set "PYTHONIOENCODING=utf-8"

set "PY=python"
where py >nul 2>nul && set "PY=py -3"

%PY% "%~dp0start-server.py" %*
if errorlevel 1 (
  echo.
  echo The server stopped with an error.
  echo Make sure Python 3 is installed and available in PATH.
  pause
)
