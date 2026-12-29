@echo off
rem Share the roaming settings file. Keep only Electron state in the preview profile.
setlocal
start "" "%~dp0Hyper.exe" --user-data-dir="%LOCALAPPDATA%\VelocettyRollingPreview\user-data"
