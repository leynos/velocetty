# Abandoned synchronized updates

Use the [filmstrip environment](synchronized-filmstrip.md) with xterm 6.0.0.
Give each backend a fresh output path. For example, run

```bash
xvfb-run -a bun test/replay/recovery.ts "$OUT" "$ENTRY" "$ELECTRON" dom 6.0
```

Repeat with webgl. Append --stress to repeat the visible and hidden scenarios
ten times. Each leaves a Bash session alive and withholds the terminator for at
least 1.8 seconds. The recovered image must differ from BEFORE and match a
complete RECOVER repaint. A late explicit terminator must be harmless.

The separate controlled clock records the first buffered refresh using the
pinned render service. DEC mode 2026 must remain set at 999 ms and clear at
1,001 ms. A new update must buffer and close normally. The clock test checks
mode transitions. Real screenshots above check progress. No assertion depends
on other private modes being reset.

In a second process the active shell exits after emitting an unclosed update.
The sibling tab must accept a synchronized SURVIVOR frame. The output directory
with the -exit suffix records the surviving pane and screenshot. The test makes
no claim about whether the exiting pane paints before it closes.

On Linux Xvfb, DOM and SwiftShader WebGL passed the short cases, including
restoration and process exit. The earlier versions in the filmstrip comparison
show partial output and lack this specific one-second contract.
