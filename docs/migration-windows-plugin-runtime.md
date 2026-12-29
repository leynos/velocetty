# Migrating the Windows plugin runtime

## Target release

This change targets Velocetty 4.0.0, the first stable release after the
inherited `4.0.0-canary.5` version.

## Set the Bun executable path

Windows plugin installation no longer searches `PATH` for a bare `bun`.
Velocetty checks `BUN_PATH` first and then its bundled `bun.exe`. If neither
executable is available, plugin installation is disabled.

If plugin installation relied on `PATH`, set the Windows user environment
variable `BUN_PATH` to the full path of the trusted executable, for example
`C:\Tools\bun.exe`, and restart Velocetty.
