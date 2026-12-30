# Migrating dropped file paths (4.0.0)

Earlier versions assumed POSIX quoting for unrecognized programs. On Unix a
drop now requires a recognized foreground shell. Missing or unsupported
foreground programs prevent insertion. Control characters prevent insertion on
every platform.

Drop at the start of a fresh argument. After quoting, tab completion or cursor
edits, cancel the line at the shell prompt with Ctrl+C before retrying. Do not
drop inside existing quotes or at a continuation prompt.

On macOS, the foreground group leader may differ from the process reading
input. An unrecognized leader still prevents insertion. A recognized leader
uses the same restricted quoting rules as Windows, where ConPTY cannot reliably
identify the reader. Broader shell support is tracked in
[issue #511](https://github.com/leynos/velocetty/issues/511).

Changing the configured shell on either platform does not change the quoting
rules. Ordinary paths with spaces or apostrophes use double quotes. Paths with
consecutive backslashes (including UNC paths), a trailing backslash or
expansion syntax such as `$`, a backtick, `%` or `!` are refused. Type those
paths using the quoting rules of the current prompt.

See
[Dropping a file into a session](users-guide.md#dropping-a-file-into-a-session)
for supported shells and examples.

## Web links

Previously, dropped HTTP and HTTPS links entered the terminal as raw text. Now
a drop requests the same shell quoting as a file path. Use a fresh, unquoted
argument position. The cmd.exe formatter refuses expansion characters such as
`%` and `!`. Windows and macOS use a narrower set, so links with query
delimiters, dollar signs or backticks can also be refused. See
[Dropping a web link into a session](users-guide.md#dropping-a-web-link-into-a-session).

## Clipboard files

[Pasting copied files](users-guide.md#pasting-copied-files-into-a-session) uses
the same quoting rules as drops. Windows applies the restricted ConPTY rules
before inserting double-quoted paths. A refused list inserts nothing, even when
the clipboard also contains text.
