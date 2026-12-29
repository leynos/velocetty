@echo off
rem Run from an extracted Windows preview without modifying the usual profile.
setlocal
set "XDG_CONFIG_HOME=%LOCALAPPDATA%\VelocettyRollingPreview"
set "PROFILE_DIR=%XDG_CONFIG_HOME%\Velocetty"
if not exist "%PROFILE_DIR%" mkdir "%PROFILE_DIR%" || exit /b 1
if not exist "%PROFILE_DIR%\config.json5" (
  > "%PROFILE_DIR%\config.json5" echo {config:{verticalTabs:true,disableAutoUpdates:true},plugins:[],localPlugins:[]}
)
start "" "%~dp0Hyper.exe" --user-data-dir="%XDG_CONFIG_HOME%\user-data"
