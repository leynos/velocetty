# Migrating WSLg launches to Wayland (4.0.0)

On the Ibara reference host, Velocetty previously selected XWayland by default
under Windows Subsystem for Linux with graphical support (WSLg). Version 4.0.0
prefers native Wayland when its socket is available. This can change how text
scales as a window moves between displays. Native Windows launches are
unaffected.

No configuration changes are required. To retain XWayland for a launch, run
`hyper --ozone-platform=x11`. To keep this choice for a shortcut, append
`--ozone-platform=x11` to its launch command. Remove the switch to restore
automatic selection.

The
[users' guide](users-guide.md#sharper-linux-text-on-windows-subsystem-for-linux)
describes socket selection, explicit overrides and recovery if the compositor
disconnects.
