@echo off
setlocal
set "OSSUTIL=%~dp0data\oss-tools\ossutil.exe"
if not exist "%OSSUTIL%" set "OSSUTIL=ossutil.exe"
echo Enter the dedicated RAM user's AccessKey in this window only.
echo Region ID: cn-hongkong. Endpoint: press Enter for the default.
echo Keep the default profile and the suggested config file.
"%OSSUTIL%" config --config-file "%USERPROFILE%\.ynu-calendar-oss"
if errorlevel 1 echo OSS configuration did not complete.
pause
