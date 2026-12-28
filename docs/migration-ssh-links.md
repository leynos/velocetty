# SSH and notification links in 4.0.0

Velocetty starts the system OpenSSH client directly. It no longer types a
command into your shell. Shell aliases and startup commands cannot customize
the client. Use your OpenSSH configuration for host aliases.

Use a bare host, an optional login and an optional numeric port. For example,
`ssh://alice@server.example:2222` opens a session as Alice. Passwords, paths
other than a single trailing slash, encoded fields, queries, fragments and
option-shaped logins or hosts are rejected. A refused link leaves the initial
local terminal available. If OpenSSH cannot start and the window has no
session, Velocetty requests a local terminal and shows a notification. Once
OpenSSH starts, a failed connection never triggers a local shell retry.

Use a DNS name (`ssh://alice@server.example:2222`), a dotted IPv4 address
(`ssh://192.0.2.1`) or a bracketed IPv6 address (`ssh://[2001:db8::1]:2222`).
Keep both brackets around an IPv6 address even when you omit the port.

Notification links accept HTTP and HTTPS only. Other destinations are removed
while the message remains visible. See the
[user guide](users-guide.md#opening-ssh-links).

[ADR 017](adrs/adr-0017-ssh-desktop-activation.md) explains how Velocetty
selects a terminal for these links and handles launch failures.
