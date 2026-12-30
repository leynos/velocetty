# Migrating dropped file paths (4.0.0)

Earlier versions assumed POSIX quoting for unrecognized programs. On Unix a
drop now requires a recognized foreground shell. Missing or unsupported
foreground programs prevent insertion. Control characters prevent insertion on
every platform.

Drop at the start of a fresh argument. After quoting, tab completion or cursor
edits, cancel the line at the shell prompt with Ctrl+C before retrying. Do not
drop inside existing quotes or at a continuation prompt.

On Windows, ConPTY cannot reliably identify the foreground shell. Changing the
configured shell does not change the quoting rules. Ordinary paths with spaces
or apostrophes use double quotes. Paths with consecutive backslashes (including
UNC paths), a trailing backslash or expansion syntax such as `$`, a backtick,
`%` or `!` are refused. Type those paths yourself using the quoting rules of
the current prompt.

See
[Dropping a file into a session](users-guide.md#dropping-a-file-into-a-session)
for supported shells and examples.
