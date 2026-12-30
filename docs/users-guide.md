# Users' guide

## Module header

- Purpose: explain the configuration files a user edits, where they live on
  each platform, what the application does when they change, and how commands
  and keybindings behave when they run.
- Invariants: every path and behaviour here matches `app/config` and the
  automated tests named in
  [Configuration architecture](configuration-architecture.md).
- Cross-links:
  - [Configuration architecture](configuration-architecture.md)
  - [Command dispatch architecture](command-dispatch-architecture.md)
  - [Developers' guide](developers-guide.md)
  - [ADR 007](adrs/adr-0007-keybindings-json5-storage.md)
  - [ADR 008](adrs/adr-0008-velocetty-configuration-directory.md)
  - [ADR 010](adrs/adr-0010-settings-tab-hosting-and-persistence.md)
  - [Settings tab architecture](settings-tab-architecture.md)

## Where configuration lives

Velocetty reads configuration from a Velocetty-named directory. A Hyper-named
directory is still read as a fallback, so an existing Hyper configuration keeps
working without being moved.

| Platform | Velocetty directory                                   | Hyper directory (legacy fallback)             |
| -------- | ----------------------------------------------------- | --------------------------------------------- |
| Linux    | `$XDG_CONFIG_HOME/Velocetty` or `~/.config/Velocetty` | `$XDG_CONFIG_HOME/Hyper` or `~/.config/Hyper` |
| macOS    | `$XDG_CONFIG_HOME/Velocetty` or `~/.config/Velocetty` | `$XDG_CONFIG_HOME/Hyper` or `~/.config/Hyper` |
| Windows  | `%APPDATA%\Velocetty`                                 | `%APPDATA%\Hyper`                             |

_Table 1: Configuration directories._

For the Velocetty directory, `XDG_CONFIG_HOME` wins when it is set to an
absolute path; an empty or relative value is ignored, as the XDG Base Directory
specification requires. The Hyper fallback keeps its historical rule, which is
laxer: any non-empty `XDG_CONFIG_HOME` counts, even a relative one. On Linux
the directory name is case-sensitive: `~/.config/velocetty` is not consulted.

`config.json5` is resolved in this order:

1. a development-mode file beside the build output, when running a development
   build;
2. `Velocetty/config.json5`;
3. the Hyper directory's `config.json5`, then its older `hyper.json`.

When no configuration file exists anywhere, Velocetty creates `config.json5` in
the Velocetty directory. An existing legacy `hyper.json` counts, so Velocetty
leaves that tree alone rather than adding a Velocetty-named file that would
shadow the configuration already in use. If both directories hold a
`config.json5`, the Velocetty copy wins and a notification names the ignored
copy.

`keybindings.json5` lives in the Velocetty directory. A development build that
uses a development-mode `config.json5` or `hyper.json` keeps it beside that
file instead. Velocetty never creates a new configuration file in the Hyper
directory.

### Informational command-line arguments

Velocetty starts the terminal whatever arguments it is given. Three arguments
are special: `--help`, `-v`, and `--version` print diagnostics and quit before
any window is created, so Electron is imported but no terminal starts. All
three print the same report:

- the Velocetty version;
- a reminder that settings live in the configuration file rather than on the
  command line;
- the path of the active configuration file, which is `config.json5` in the
  Velocetty directory or a legacy `hyper.json`;
- the active `keybindings.json5` path;
- which tree supplied the configuration (`velocetty`, `hyper`, or
  `development`).

The paths are the resolved ones, so the report is the quickest way to find out
which file an installation is actually reading.

The report comes from the application executable, so invoke that directly
rather than the installed `hyper` launcher. On Linux the packaged executable is
`/opt/Hyper/hyper`, on macOS it is
`/Applications/Hyper.app/Contents/MacOS/Hyper`, and on Windows it is
`Hyper.exe`. For example:

```sh
/opt/Hyper/hyper --help
/Applications/Hyper.app/Contents/MacOS/Hyper --help
```

The `hyper` launcher on `PATH` is the plugin command-line interface, not the
application: its `--help` lists CLI commands, and `-v` selects its verbose
mode, so none of the three arguments reaches the report.

### Moving an existing configuration

1. Quit Velocetty.
2. Check what each directory holds.
   - If both trees hold a configuration file, merge the Hyper-tree file into
     the Velocetty copy by hand. The Velocetty copy is the active file, so
     overwriting it would discard the settings Velocetty is already using.
     [Merging two configurations](#merging-two-configurations) lists what to
     preserve.
   - If only the Velocetty directory holds a configuration file, there is
     nothing to move.
   - If only the Hyper directory holds one, move the active configuration
     file into the Velocetty directory. If the Hyper directory holds
     `config.json5`, move it under that name; if it holds only the older
     `hyper.json`, move that file and rename it to `config.json5`. Also move
     `schema.json` and the `plugins/` directory, and create the Velocetty
     directory if it does not exist yet.
3. Start Velocetty again.

#### Merging two configurations

Merging keeps the settings from both copies. Work through these steps while
merging the Hyper-tree file into the Velocetty copy:

1. Combine the `plugins` list, which names installed plugins, and the
   `localPlugins` list, which names directories under `plugins/local/`,
   dropping duplicates if a plugin appears in both files.
2. Merge the `plugins/` directories as well: copy any plugin folder the
   Velocetty tree lacks, including the `plugins/local/` folders named by
   `localPlugins`, so no list entry points at a missing folder.
3. Copy `schema.json` from the Hyper directory if the Velocetty directory has
   none.
4. Merge the shortcuts too, as described in [Shortcuts when both trees have a
   configuration](#shortcuts-when-both-trees-have-a-configuration). Shortcuts
   copied only into the merged `config.json5` are ignored once the Velocetty
   directory has a `keybindings.json5`.
5. Copy the other settings from the Hyper-tree file, such as the shell, font,
   colours, and profiles, into the Velocetty file. Where both files set the
   same key, decide which value to keep. Velocetty reads only the copy in its
   own directory, so a setting left behind in the Hyper-tree file has no effect.

#### Shortcuts when both trees have a configuration

The two files bind shortcuts differently, so merge them rather than choosing
one. `keybindings.json5` is the file Velocetty applies; `keymaps` inside
`config.json5` seeds it only when it does not exist yet.

- If the Velocetty directory already has a `keybindings.json5`, open it and
  add the Hyper-tree shortcuts to it by hand. Keep every binding already there:
  the file wins over any `keymaps` in the merged configuration, so bindings
  left only in `config.json5` would silently stop applying. For a command both
  files bind, list the legacy shortcut alongside the existing ones:

   ```json5
   {
     // Already in Velocetty, plus the Hyper-tree binding.
     'window:new': ['ctrl+shift+n', 'cmd+n'],
   }
   ```

   Do not replace the existing value with the Hyper-tree one; a shortcut that
   is no longer listed stops working.
- If it does not exist yet, merging the `keymaps` sections of both
  `config.json5` files is enough. The first start-up copies the merged
  `keymaps` into a new `keybindings.json5`, and later edits go there.

Do not move the other files in the Hyper directory. They are Electron's
application state (window layout, caches, preferences), not configuration.

## Settings tab

Velocetty keeps your settings in `config.json5`. You can edit that file
directly, as [Where configuration lives](#where-configuration-lives) explains,
or use the settings tab for the settings it covers. The tab edits the same
`config.json5`, so an existing configuration, comments, and an external editor
all keep working. A file that names the old `hyper.json` stays read-only in the
tab until it is renamed. If you previously used **Preferences…** to open the
file in an editor, see
[Migrating to the settings tab](migration-settings-tab.md).

### Opening settings

Choose **Preferences…** from the menu, or press `Ctrl+,` (`Cmd+,` on macOS). A
**Settings** tab appears after your terminal tabs and the search box has focus.
Your terminals keep running; opening settings does not resize, write to, or
close them.

If no window is open — for example when the macOS application menu is used with
every window closed — Velocetty opens a window with the settings tab active.

### Moving between tabs

The settings tab takes part in the tab order like any other tab. Click it, or
use the tab shortcuts:

| Action         | Shortcut                                |
| -------------- | --------------------------------------- |
| Next tab       | `Ctrl+Tab` (`Cmd+Shift+]` on macOS)     |
| Previous tab   | `Ctrl+Shift+Tab` (`Cmd+Shift+[`)        |
| Tab by number  | `Ctrl+1` to `Ctrl+9`                    |
| Close settings | `Ctrl+Shift+W` while settings is active |

_Table 2: Settings tab navigation._

Clicking a terminal tab returns input to that terminal and restores its focus.
The settings tab stays open. A busy terminal can briefly stay blank
[while its output catches up](#returning-to-a-busy-terminal).

### Browsing by category

The navigation list offers **All settings** and one entry per category:
Appearance, Cursor, Colours, Terminal, Rendering, and Updates. Each entry shows
how many settings match the current search, and the selected category is marked
for assistive technology.

### Searching

Type in the search box to filter settings. The search matches the label, the
config key, the description, and the category, and every word you type must
match.

Type `@modified` on its own, or alongside other words, to show only the
settings your config file sets explicitly. For example `@modified font` shows
the font settings that are present in your config file.

If nothing matches, a **Clear search and category** button resets both filters.

### Changing a setting

- Toggles and dropdowns apply as soon as you change them.
- Text, number, and colour fields apply when you press `Enter` or leave the
  field. Press `Escape` to put the old value back.
- A setting that is explicitly present in `config.json5` shows a **Changed**
  marker, even when its value equals the default.

Some settings take effect immediately; others say that they take effect after a
restart.

The default profile can override a setting. When it does, the row says so,
because changing the base value then has no visible effect until the profile
changes too.

### When a value is not accepted

If a value is not valid, an error appears under the field and the field is
marked invalid for assistive technology. The config file is not changed. For
example, a font size below the minimum reports the minimum, and letters in a
number field report that a number is expected.

Velocetty validates every change again before it touches the file, so a value
the interface accepts but the file cannot hold is refused with the reason.

### Resetting to the default

A setting that is explicitly present in your config file has a **Reset** button
labelled with the setting's name, for example **Reset Font size to default**.
Resetting removes the explicit override from your config file, so the built-in
default applies and any future change to that default reaches you.

### Other settings, and the config file

Some settings are not covered by the tab because they are structured values or
free-form code: the colour palette, environment variables, shell arguments,
custom CSS, profiles, and plugin namespaces. Edit those in `config.json5`
directly. The **Open config file** button in the settings tab opens it in your
editor.

Every change the tab makes is a targeted edit: your comments, ordering,
quoting, and line endings elsewhere in the file are preserved.

The renderer blocks inline scripts, inline `on*` event handlers and
`javascript:` URLs. Custom CSS remains available. If a plug-in stops
responding, see the [plug-in migration guide](migration-renderer-csp.md).

### Inline sixel images

With `imageSupport` enabled (the default), programs can display sixel images in
the terminal. The sandboxed renderer needs permission to compile WebAssembly
for the image decoder. The policy grants this permission throughout the
renderer document while keeping JavaScript string evaluation blocked.

### Browser plug-ins and ligatures

Version 4.0.0 loads browser decorators only from `renderer.mjs`. If a plug-in
lacks this file, its tab decorations disappear. Its main-process hooks still
run. See [Migrating renderer decorators](renderer-bridge.md).

The sandboxed terminal uses default ligature patterns. The ligature add-on no
longer reads locally installed font files, so custom ligatures may look
different.

### When your config file has a problem

- **Syntax error.** The tab explains that settings cannot be saved until the
  file is fixed, and disables editing. Fix the file and save it; the tab
  updates.
- **Invalid values.** Velocetty lists the problems. Only the settings named in
  the list can be edited, so you can fix them one at a time; the others are
  disabled until the file is valid again.
- **Legacy `hyper.json`.** If Velocetty is reading the old `hyper.json` file,
  the tab is read-only and names the file. Rename it to `config.json5` to use
  the settings tab.
- **No config file.** If no config file exists yet, the tab still shows the
  defaults but disables editing and explains that there is no file to write.
  Open the file or restart Velocetty to create one.

## Opening directories and files

Opening a directory starts a session with that working directory. Velocetty
sends no command to the shell. Opening an ordinary file requests insertion of
its quoted path after the new session first produces output. The
[quoting rules for dropped files](#dropping-a-file-into-a-session) apply.

First output is only a readiness signal; it does not prove the shell has
reached a prompt. A startup script reading terminal input can consume an
automatically submitted executable before the interactive prompt appears.

On Unix, Velocetty submits an executable only if it can identify a supported
foreground shell and quote the path successfully. An unsupported shell receives
nothing. Windows treats regular files as paths to insert, not commands to
submit. ConPTY cannot verify the foreground shell, so it uses the restricted
quoting rules above and refuses paths those rules cannot represent safely.

File names containing control characters or line separators are refused.
Velocetty displays a notification and starts no session for that file. If a
session ends before producing output, a notification explains the cancellation.
Neither case sends terminal input. See the
[migration note](migration-dropped-paths.md#opening-directories-and-files).

## Dropping a file into a session

Drop a file at a shell prompt to insert its path as one quoted argument.
Velocetty does not press Enter. Check the command before submitting it.

On Unix, Velocetty quotes the path for the foreground shell.

- In sh, bash, zsh, dash, ksh and ash, the path uses single quotes.
  Embedded apostrophes use the shell's escaped apostrophe syntax.
- In PowerShell (powershell or pwsh), straight and typographic single quotes
  are doubled inside single quotes.
- In cmd.exe, the path uses double quotes. Double quotes, exclamation marks
  and percent signs prevent insertion.

On Windows, ConPTY cannot reliably identify a nested shell. All sessions use
the same restricted quoting rules, regardless of the configured shell. The
fallback accepts only non-empty paths made from Unicode letters, combining
marks, numbers, U+0020 spaces, underscores, full stops, colons, forward
slashes, single backslashes, straight or typographic apostrophes, parentheses
and hyphens. Ordinary paths such as `C:\Work files\O'Brien.txt` use double
quotes. A trailing backslash or two consecutive backslashes prevent insertion.
This includes UNC paths such as `\\server\share\report.txt`. Other punctuation,
including commas and plus signs, prevents insertion. Expansion characters such
as dollar signs, backticks, percent signs and exclamation marks also prevent
insertion, even in PowerShell.

If Velocetty refuses a drop, nothing appears and no notification opens. Control
characters always prevent insertion. On Unix, an unavailable or unsupported
foreground shell also prevents insertion. Type the path yourself using the
syntax of the current prompt. See the
[migration note](migration-dropped-paths.md).

## Dropping a web link into a session

At a fresh, unquoted argument position, drop an HTTP or HTTPS link to insert
its URL as one quoted argument. Velocetty does not press Enter. For example, in
Bash, type `curl` followed by a space and drop
`https://example.org/find?a=1&b=2`. Check the resulting command before
submitting it.

```sh
curl 'https://example.org/find?a=1&b=2'
```

The shell rules for [file drops](#dropping-a-file-into-a-session) also apply to
links. Velocetty cannot determine whether the cursor is inside existing quotes
or another shell expression. Do not drop a link there.

Control characters and URLs that cannot be parsed prevent insertion. The
browser may encode spaces and other characters as percent escapes. The cmd.exe
formatter refuses percent signs, exclamation marks and double quotes. On
Windows, the ConPTY rules also exclude dollar signs, backticks and query
delimiters such as `?` and `&`. If nothing appears, type the link manually
using the syntax of the current prompt. See the
[migration note](migration-dropped-paths.md#web-links).

## Pasting copied files into a session

On macOS and Windows, paste a copied file list at a shell prompt. Quick edit
also checks for files when you right-click without a selection. On Linux,
ordinary paste still uses the text supplied by the desktop.

A browser link copied as a URL-only URI list pastes its plain-text link. A list
mixing file and non-file URIs is refused, even when plain text is available.

Velocetty quotes each copied path for the receiving session using the
[drop rules](#dropping-a-file-into-a-session). POSIX shells use single quotes
and escape apostrophes. PowerShell doubles straight and typographic single
quotes inside single quotes. A verified cmd.exe uses double quotes and refuses
double quotes, exclamation marks and percent signs. Windows uses the restricted
ConPTY rules above even when the configured shell is PowerShell.

If Velocetty detects a clipboard change, refuses any path, cannot read the list
or loses the destination during the read, it inserts nothing. A refused list
never falls back to plain text. See the
[migration note](migration-dropped-paths.md).

## Opening SSH links

When Velocetty handles an SSH link such as `ssh://alice@server.example:2222`,
it starts the system OpenSSH client with a separate login, port and host. Use a
bare host or include a user and port. A final dot on an absolute DNS name is
valid. Passwords, remote commands, URL queries and fragments are unsupported.
Use a DNS name (`ssh://alice@server.example:2222`), a dotted IPv4 address
(`ssh://192.0.2.1`) or a bracketed IPv6 address (`ssh://[2001:db8::1]:2222`).
Keep both brackets around an IPv6 address, with or without a port.

Notification links open only HTTP and HTTPS pages.

A failed SSH connection does not start a replacement local shell. Check the
host and port, then open a new tab for a local prompt. If the client cannot
start at all, an empty window requests a local terminal. See the
[4.0.0 migration note](migration-ssh-links.md).

## Returning to a busy terminal

After a tab switch, a visit to Settings or a window restore, Velocetty shows
the pane as soon as the terminal has processed and drawn the output available
on return. The pane may stay blank while it catches up. Keyboard input remains
available during the wait.

If the terminal takes longer than two seconds, Velocetty shows the pane anyway.
Older output may appear briefly until the terminal redraws. Switching away or
closing the session cancels the wait.

If a program produces a large burst of output, Velocetty can pause reading from
that terminal until it catches up. The program may then take longer to respond
to input. Other panes continue processing output.

If a pane repeatedly stops updating with a terminal output plugin enabled, try
disabling that plugin in a new session. Plugins that suppress or reorder
terminal writes can prevent Velocetty from tracking progress. See the
[4.0.0 migration note](migration-settings-tab.md#returning-to-a-terminal) for
instructions for plugin authors.

## Keyboard shortcuts

Keyboard shortcuts are stored in `keybindings.json5`, separately from the rest
of the configuration. When the file does not exist at start-up, Velocetty
creates it with a short header comment. If the active legacy configuration file
(`config.json5`, or the legacy `hyper.json`) still holds valid `keymaps`, those
shortcuts are copied into the new file; otherwise it starts as an empty object.
Creation does not happen when that file cannot be read or parsed, or its
`keymaps` value is invalid, and a failed write leaves no file behind — see
[Recreation](#unbinding-and-resetting). Open the file in any text editor, for
example:

```bash
code ~/.config/Velocetty/keybindings.json5
```

No menu entry or command opens the file yet.

### Format

The file is a JSON5 object. Each key is a command identifier, and each value is
either one shortcut string or an array of shortcut strings:

```json5
{
  // Replace the default shortcut for a command.
  'window:new': 'ctrl+alt+shift+n',

  // Offer more than one shortcut for the same command.
  'window:close': ['ctrl+alt+shift+w', 'ctrl+alt+q'],

  // An empty array removes the default shortcut.
  'editor:paste': [],
}
```

Comments and trailing commas are allowed, because the file is JSON5 rather than
JSON.

The optional `$schema` key names a JSON Schema file for editor completion.
Velocetty checks that it is a string, then ignores it.

Command identifiers are the identifiers shown in the command palette and the
menus, such as `window:new` or `pane:splitRight`. They must not be empty and
must not start or end with whitespace.

### Shortcut syntax

Shortcuts use the Mousetrap syntax[^1], the same syntax Hyper used:

- Join the parts of one shortcut with `+`, for example `ctrl+shift+n`.
- Modifiers are `ctrl`, `alt`, `shift`, and `meta`. On macOS, `command` is the
  ⌘ key. `cmd` is accepted as a deprecated alias for `command`; Velocetty
  rewrites it and prints a warning in the developer console.
- A key is a letter, a digit, a function key such as `f11`, or a named key such
  as `enter`, `escape`, `tab`, `space`, `backspace`, `delete`, `insert`, `home`,
  `end`, `pageup`, `pagedown`, `up`, `down`, `left`, or `right`.

### Prefix shortcuts

A command identifier ending in `:prefix` expands into nine bindings. The base
identifier is extended with `:1` to `:8` and `:last`, and each digit is
appended to each shortcut:

```json5
{
  'tab:jump:prefix': 'ctrl',
}
```

The example binds `ctrl+1` through `ctrl+8` to `tab:jump:1` through
`tab:jump:8`, and `ctrl+9` to `tab:jump:last`.

### Unbinding and resetting

- An empty array unbinds a command without removing the default for other
  commands: `'window:new': []`.
- To return every command to its platform default, replace the contents of the
  file with an empty object: `{}`.

Deleting the file is not the same as resetting it. While Velocetty is running,
deleting the file removes all user overrides until the next start. On the next
start Velocetty normally recreates the file, and if the active legacy
configuration file (`config.json5`, or the legacy `hyper.json`) still holds
`keymaps` it seeds the new file from them again. Use `{}` when the intent is to
reset.

When the file is absent, recreation has two exceptions, and in each case no
file is written rather than one holding content that would hide the problem:

- If the active legacy configuration file cannot be read or parsed, or its
  `keymaps` value is invalid, seeding is postponed to a later start instead of
  writing an empty file.
- If the configuration directory or the file cannot be written — a permission
  or disk-space problem — Velocetty reports the failure. Valid legacy shortcuts
  still apply for the current session, so the workspace keeps working; nothing
  is persisted, and the next start tries the migration again. The platform
  defaults apply only when there are no legacy shortcuts to apply.

A file that exists but is invalid or unreadable is a different case: Velocetty
never rewrites it, starts with the platform defaults, and reports the first
problem, as described under [Hot reload](#hot-reload).

### Hot reload

Save the file and Velocetty applies the change within a fraction of a second,
without a restart. Unsaved edits do nothing.

An invalid file never removes working shortcuts:

- If `keybindings.json5` is invalid while Velocetty is running, the shortcuts
  already in effect stay in effect, and a notification names the first problem.
- If it is invalid at start-up, Velocetty starts with the platform defaults and
  shows the same kind of notification.
- If it cannot be read at all (for example because of file permissions),
  Velocetty treats it the same way.

Fix the reported problem and save again; the next valid save is applied.

### Migration from a legacy configuration file

Hyper kept shortcuts under the `keymaps` key of its configuration file. On the
first start after an upgrade, when `keybindings.json5` does not exist,
Velocetty copies valid `keymaps` from the active legacy configuration file
(`config.json5`, or the legacy `hyper.json`) into the new file. It never writes
to that file; its comments and formatting remain unchanged.

Once `keybindings.json5` exists, the legacy `keymaps` key is ignored and a
notification says so. If the legacy configuration file cannot be parsed at
start-up, or its `keymaps` value is invalid, migration is postponed to a later
start rather than seeding an empty file. If the new file cannot be written,
Velocetty reports the failure and applies the valid legacy shortcuts for the
current session without persisting them; the next start tries the migration
again.

For a standalone summary of the change, including the target release, see the
[migration note](migration-keybindings-json5.md).

### Sharing shortcuts

`keybindings.json5` is a plain text file. Share it by copying it to the same
location on another machine. Review platform-specific modifiers first: a
shortcut that uses `command` is meaningful on macOS and inert elsewhere.

### Current limits

- Duplicate shortcuts are not reported yet.
- Unknown command identifiers are not reported yet; a binding for a command
  that does not exist simply never fires.
- Legacy plugins with a `decorateKeymaps` hook run after user overrides and can
  change or remove them.
- Export and import utilities exist in the main process, but no menu entry or
  command calls them yet. The user-facing entry points are roadmap items
  `4.2.2` and `5.1.2`.

[^1]: Mousetrap documentation: <https://craig.is/killing/mice>.

## Commands and keybindings

Velocetty treats every action as a command. Keyboard shortcuts, the close
button on the search box, and plugins that ask to run a command are routed
through the command dispatcher: it resolves the command, checks it, and runs
it. Remaining menus and buttons still call their handlers directly and are
being migrated; they are listed under roadmap item 4.3.2.

### Refused shortcuts pass the key through

A shortcut takes its key only when its command is admitted. If the command
cannot run — its arguments do not validate, or its `when` condition disables it
— the key is passed through to the terminal instead of being swallowed.

Escape is the everyday example. It is bound to the command that closes the
search box, and when there is no search box to close the key still reaches the
terminal: run `cat -v`, press Escape, and `^[` appears. The same holds for any
other shortcut whose command is unavailable.

### Where refusals are reported

A refused shortcut is reported in the developer console. The default build
reports warnings; add `?debug=1` to the renderer URL for debug-level detail,
which includes a shortcut refused because its command is disabled.

A refusal is not always a fault. A command refused because it is disabled is
reported only at debug level; every other refusal is a warning. Either way the
key remains available to the terminal.
