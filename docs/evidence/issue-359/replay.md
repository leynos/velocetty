# PTY decoder workload evidence

The [synthetic reports](replay.json.gz) cover the #359 decoder and restore
ordering changes on Ibara, Linux under WSL2 with Xvfb, IceWM and software
rendering. The application used Electron 45.2.1, xterm.js 5.3.0 and node-pty
1.1.0. These runs exercise #318 and #340 for #356. They cannot establish
physical GPU latency or qualify the future #337 adapter.

## Results

The visible #318 run matched all four checkpoints in the
[#357 recording](../issue-357/replay.json.gz) for dimensions, lines, cursor,
active buffer and scrollback. The alternate-screen image had the cursor visible
where #357 had it hidden. Both hashes are in the
[calibration](https://github.com/leynos/velocetty/blob/321fbf4a97e2b2aa824b019b043e7a5175d30646/test/replay/baseline.json).
All other image digests matched exactly. Hidden-tab, minimized-window and
over-pool recovery matched both state and images with no telemetry mismatch.
The separate ten-minute run completed 308 cycles with 0 delayed checkpoints.
Each cycle checked the replay state and final sentinel.

For #340 the visible, hidden, minimized and over-pool runs matched parser text,
cursor, grid, active buffer, cells and image. These short trials check
correctness under load. Host contention precludes timing conclusions.

## Provenance

The archive records the application tree, driver revision, pinned and rapid
reports by mode and all soak cycles. The driver recorded dependency versions
from its own checkout. The application and driver versions matched. The SHA-256
digest of the archive is
`baf6dbdc0ce437b54b397c461bca5a16b55aa8ec5e2d3c6364ee8d5cf9c041d6`.

From the commit adding this report, set `scratch` to a fresh absolute evidence
directory and verify the tested tree with a temporary index. Only the report
and archive were added after measurement.

```bash
(
  set -eu
  export GIT_INDEX_FILE="$scratch/replay.index"
  git read-tree HEAD
  git update-index --force-remove -- docs/evidence/issue-359/replay.{md,json.gz}
  test "$(git write-tree)" = 2924ca079c20536f1c52b9298df5084aa8eba2c7
)
sha256sum docs/evidence/issue-359/replay.json.gz
gzip -dc docs/evidence/issue-359/replay.json.gz | jq 'keys, .driver, .sourceTree'
```

## Repeat the workloads

Use the locked dependencies in both checkouts and install the replay fonts. Set
`h` to the absolute path of the driver checkout at
`321fbf4a97e2b2aa824b019b043e7a5175d30646`. Run from the application checkout.
The original launchers used absolute imports and the driver's font
configuration. The links below resolve those paths without changing either
checkout. Use a separate display per run.

```bash
set -eu
unset WAYLAND_DISPLAY
bun run v8-snapshot
make build-fast
run="$scratch/launch"
mkdir "$run"
ln -s "$PWD/node_modules" "$PWD/dist" "$PWD/app" "$h/test" "$run/"
cd "$run"
wrapper='icewm >/dev/null 2>&1 & exec bun --no-install "$@"'
for mode in visible hidden minimized over-pool; do
  arg=$mode
  if [ "$mode" = visible ]; then arg=; fi
  nice -n 15 python3 "$h/test/replay/bounded_xvfb.py" 130 sh -ec "$wrapper" driver \
    "$h/test/replay/run.ts" "$scratch/pinned/$mode" ${arg:+"$arg"}
done
for mode in visible hidden minimized over-pool; do
  python3 "$h/test/replay/bounded_xvfb.py" 150 sh -ec "$wrapper" driver \
    "$h/test/runtime-smoke/rapid-cli.ts" "$scratch/rapid/$mode" "$mode"
done
python3 "$h/test/replay/bounded_xvfb.py" 780 sh -ec "$wrapper" driver \
  "$h/test/replay/run.ts" "$scratch/soak" --soak
```
