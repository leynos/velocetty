# Migrating to the settings tab (4.0.0)

## Module header

- Purpose: tell an existing user what changed when **Preferences…** started
  opening the in-app settings tab instead of the external editor.
- Invariants: the behaviour described here matches `app/commands.ts`,
  `lib/settings/`, and the [users' guide](users-guide.md).
- Cross-links:
  - [Users' guide](users-guide.md)
  - [Settings tab architecture](settings-tab-architecture.md)
  - [ADR 010](adrs/adr-0010-settings-tab-hosting-and-persistence.md)

## What changed

**Preferences…**, `Ctrl+,`, and `Cmd+,` now open a **Settings** tab in the
window. They no longer open `config.json5` in your external editor. The
terminal keeps running, and opening the tab does not resize or restart it. With
more than one window, Preferences opens Settings in the window that invoked the
command. Reopening Preferences focuses the existing Settings tab.

## Move a pane to a terminal tab

The new **Send to** submenu lists numbered terminal tabs. Settings has no shell
and cannot receive a pane. Existing shortcuts and configuration need no
changes. See
[Move a terminal pane to another tab](users-guide.md#move-a-terminal-pane-to-another-tab).

## Returning to a terminal

After closing Settings, switching tabs or restoring a hidden window, the pane
can stay blank for up to two seconds while the terminal catches up. Keyboard
input remains available during this wait. No settings change is required.

Output plugins must forward each `SESSION_PTY_DATA` source write in order.
Suppressing or reordering writes can stop the pane updating. Review the
[middleware contract](developers-guide.md#terminal-output-during-hide-and-restore).
For troubleshooting, see
[Returning to a busy terminal](users-guide.md#returning-to-a-busy-terminal).

## What did not change

- The settings tab edits the same `config.json5` file as before. There is no
  second store and no export step.
- Keybindings still require manual editing: the tab does not edit
  `keybindings.json5`, and the keybinding editor is deferred to roadmap item
  4.2.2.
- Every write is a targeted edit: your comments, ordering, quoting, and line
  endings elsewhere in the file are preserved.
- An external editor still works. A save from another program is reloaded and
  the tab refreshes.
- A legacy `hyper.json` remains read-only in the settings tab. Rename it to
  `config.json5` and restart Velocetty: the active file is chosen at start-up,
  so the tab keeps reading `hyper.json` until the application restarts.

## Opening the file directly

Use the **Open config file** button in the settings tab, or open the file
yourself. Settings the tab does not cover — the colour palette, environment
variables, custom CSS, profiles, and plugin namespaces — are edited in the file
as before. See
[Other settings, and the config file](users-guide.md#other-settings-and-the-config-file).

## Rolling back

There is nothing to roll back: the tab only edits the existing file. A build
without the tab opens the same file from **Preferences…** and ignores no
settings the tab wrote.

## Window appearance

Version 4.0.0 prefers native Wayland on WSLg for sharper text. To restore the
earlier X11 path for one launch, run `hyper --ozone-platform=x11`. Run
`VELOCETTY_DISPLAY_DIAGNOSTICS=1 hyper` to check the selected backend and
scale. See the
[display guide](users-guide.md#sharper-linux-text-on-windows-subsystem-for-linux).

The search box and notification badge follow `uiFontFamily`. On Windows, the
Maximize button displays an outlined square when the window is at its normal
size. Switching back from Settings keeps the first terminal row clear of the
tabs.

## Related changes in 4.0.0

See [SSH and notification links](migration-ssh-links.md) for changes to desktop
activations and supported notification destinations.
