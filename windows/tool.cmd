@echo off
title Look after the hospital system
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -Verb RunAs -FilePath '%~f0'"
  exit /b
)
"%~dp0node.exe" --disable-warning=ExperimentalWarning "%~dp0app\windows\tool.ts" %*
if "%~1"=="" pause
