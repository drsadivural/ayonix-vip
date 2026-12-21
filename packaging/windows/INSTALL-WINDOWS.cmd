@echo off
rem Ayonix FRS: installs (or updates) the face recognition server on this
rem Windows PC. Right-click this file, then "Run as administrator".
net session >nul 2>&1
if errorlevel 1 (
  echo Right-click INSTALL-WINDOWS.cmd and choose "Run as administrator".
  pause
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\Install-AyonixFRS.ps1" %*
echo.
pause
