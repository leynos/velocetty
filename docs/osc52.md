# Remote clipboard access

OSC 52 lets a program running in a terminal change or request clipboard text.
Both operations are off by default. Set `config.osc52` in `config.json5` to
`"write"` to let remote applications replace local clipboard text. Check pasted
commands before running them. Use `"ask"` only when you also need queries. Each
query requires a separate **Send once** decision in the requesting pane. Only
the active pane can write or ask. Background writes are discarded. Velocetty
checks the pane again before reading, writing or sending a reply. Closing the
pane cancels pending requests. The prompt cannot identify which remote process
sent it. Deny unexpected queries. Clipboard text can contain passwords and
other private data.

SSH transports these sequences as terminal output. In a multiplexer, enable OSC
52 forwarding only for trusted sessions. A multiplexer may handle a query
itself or suppress it. Only the clipboard selector (`c` or empty) and UTF-8
text up to 64 KiB are supported. Prompts expire after ten seconds. The window
declines further queries while a prompt is open and for ten seconds after it
closes. Closing the pane cancels consent.

Set the option to `"off"` in the session profile to revoke access. The next
request uses the current setting after configuration reload. An unavailable
profile disables remote clipboard access. Ordinary keyboard copy and paste work
independently.
