# Remote clipboard access

OSC 52 lets a program running in a terminal change or request clipboard text.
Both operations are off by default. Set `config.osc52` in `config.json5` to
`"write"` to let remote applications replace local clipboard text. Check pasted
commands before running them. Use `"ask"` only when queries are also needed.
Each query requires a separate **Send once** decision in the requesting pane.
Only the active pane can write or ask. Background writes are discarded.
Velocetty checks the pane again before reading, writing or sending a reply.
Closing a pane dismisses its prompt and suppresses any reply. A clipboard
operation already sent to the main process can still complete, so a pending
write may change the clipboard after the pane closes. The prompt cannot
identify which remote process sent it. Deny unexpected queries. Clipboard text
can contain passwords and other private data.

SSH transports these sequences as terminal output. In a multiplexer, enable OSC
52 forwarding only for trusted sessions. A multiplexer may handle a query
itself or suppress it. Only the clipboard selector (`c` or empty) and UTF-8
text up to 64 KiB are supported. An empty write clears the clipboard when
writes are allowed. Prompts expire after ten seconds. The window declines
further queries while a prompt is open and for ten seconds after it closes.

Set the option to `"off"` in the session profile to revoke access. The next
request uses the current setting after configuration reload. An unavailable
profile disables remote clipboard access. Ordinary keyboard copy and paste work
independently.

## Diagnostics

The renderer logs the first unexpected failure and every hundredth occurrence
of each outcome. Look for `OSC 52 totals` in the renderer console for counts
since the window opened. The main process logs the first and every hundredth
mode lookup failure per category. Its `Clipboard IPC` debug entries sample the
first and every hundredth mode lookup, text read and text write. Each entry
shows the operation, count and elapsed milliseconds. These diagnostics omit
clipboard contents, URLs, pane identities, sessions and profile names.

## Renderer diagnostics and history

A renderer owns one consent limiter across its panes. Closing a pane cancels
its pending prompt and preserves the window's cooldown. A pane mounted without
a clipboard provider consumes OSC 52 requests without reading or writing. The
protocol reports one outcome after encoding the reply. A diagnostic failure
cannot change that outcome.

The development store gives the live reducer the original terminal action.
Before sending an action to Redux DevTools, the history adapter removes output
and effect callbacks. Its temporary association with the original action ends
when synchronous dispatch returns. Replaying history exposes only metadata.

The main process and renderer share the `Osc52Mode` type and validate incoming
values independently. The packaged main process cannot resolve renderer runtime
aliases, so both IPC boundaries reject unknown values locally.
