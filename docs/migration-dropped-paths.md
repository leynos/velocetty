# Migrating dropped file paths (4.0.0)

A file drop now requires a recognized shell. Earlier versions assumed POSIX
quoting for unrecognized programs. A drop into an unsupported shell now inserts
nothing. Switch to a supported shell or type the path yourself with the quoting
required by your shell.

Control characters and ambiguous cmd.exe names are also refused. On Windows,
start a new session with the intended shell configured before dropping a path.
See
[Dropping a file into a session](users-guide.md#dropping-a-file-into-a-session)
for supported shells and examples of their quoting rules.
