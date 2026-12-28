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
