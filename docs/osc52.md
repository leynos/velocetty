# Remote clipboard access

OSC 52 lets a program running in a terminal change or request clipboard text.
Both operations are off by default. Set `config.osc52` in `config.json5` to
`"write"` to let remote applications replace local clipboard text. Check pasted
commands before running them. Use `"ask"` only when you also need queries. Each
query requires a separate **Send once** decision naming the pane. The prompt
cannot identify which remote process sent it. Deny unexpected queries.
Clipboard text can contain passwords and other private data.

SSH transports these sequences as terminal output. In a multiplexer, enable OSC
52 forwarding only for trusted sessions. A multiplexer may handle a query
itself or suppress it. Only the clipboard selector (`c` or empty) and UTF-8
text up to 64 KiB are supported. Prompts expire after 15 seconds and are
limited to one per ten seconds per window. While a prompt is open, the window
declines further queries. Closing the pane cancels consent.

Set the option to `"off"` and restart to revoke access. Ordinary keyboard copy
and paste work independently.
