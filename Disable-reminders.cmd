@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\Set-Reminders.ps1" -Disable
pause
