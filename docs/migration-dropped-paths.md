# Migrating dropped file paths (4.0.0)

Earlier versions assumed POSIX quoting for unrecognized programs. On Unix a
drop now requires a recognized foreground shell. Missing or unsupported
foreground programs prevent insertion. Control characters prevent insertion on
every platform.

On Windows, ConPTY cannot reliably identify the foreground shell. Changing the
configured shell does not change the quoting rules. Ordinary paths with spaces
or apostrophes use double quotes. Paths with consecutive backslashes (including
UNC paths), a trailing backslash or expansion syntax such as `$`, a backtick,
`%` or `!` are refused. Type those paths yourself using the quoting rules of
the current prompt.

See
[Dropping a file into a session](users-guide.md#dropping-a-file-into-a-session)
for supported shells and examples.

## Web links

Previously, dropped HTTP and HTTPS links entered the terminal as raw text. Now
a drop requests the same shell quoting as a file path. Use a fresh, unquoted
argument position. The cmd.exe formatter refuses expansion characters such as
`%` and `!`. Windows ConPTY uses a narrower set, so links with query
delimiters, dollar signs or backticks can also be refused. See
[Dropping a web link into a session](users-guide.md#dropping-a-web-link-into-a-session).

## Clipboard files

[Pasting copied files](users-guide.md#pasting-copied-files-into-a-session) uses
the same quoting rules as drops. Windows applies the restricted ConPTY rules
before inserting double-quoted paths. A refused list inserts nothing, even when
the clipboard also contains text.

## Opening directories and files

Opening a directory now starts the session in that directory. Velocetty no
longer types a `cd` command. Opening a file uses the quoting and refusal rules
for dropped paths. Automatic submission requires a supported Unix foreground
shell, so Windows refuses that step for all regular files. See
[Opening directories and files](users-guide.md#opening-directories-and-files).
