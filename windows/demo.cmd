@echo off
title Demo hospital. Close this window to stop it.
echo Starting the demo hospital. The first time takes about a minute.
"%~dp0node.exe" --disable-warning=ExperimentalWarning "%~dp0app\windows\demo.ts"
pause
