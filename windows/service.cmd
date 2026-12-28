@echo off
rem Started by Windows with the computer. See app\windows\run.ts
set "LOGS=%ProgramData%\Hospital System\logs"
if not exist "%LOGS%" mkdir "%LOGS%"
if exist "%LOGS%\hospital.log" move /y "%LOGS%\hospital.log" "%LOGS%\hospital-previous.log" >nul
:again
"%~dp0node.exe" --disable-warning=ExperimentalWarning "%~dp0app\windows\run.ts" >> "%LOGS%\hospital.log" 2>&1
if %errorlevel%==0 exit /b 0
rem It stopped by accident: wait 20 seconds, then try again.
ping -n 21 127.0.0.1 >nul
goto again
