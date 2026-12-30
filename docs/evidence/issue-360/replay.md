# Paired telemetry replay provenance

The [recorded reports](replay.json.gz) cover two application source trees. The
driver ran in a separate checkout. These are historical observations, before
later changes to session delivery. They do not qualify newer builds.

| Role      | Git object | Object ID                                  |
| --------- | ---------- | ------------------------------------------ |
| Baseline  | Commit     | `12ea1cdd735fb5c279833ef9a647b6d20526f7ca` |
| Baseline  | Tree       | `9ce173339779fe54978b97ca1689b05a97ba2daa` |
| Candidate | Tree       | `7bc66ade561757eebf67bf03b9b183477a1ee675` |
| Driver    | Commit     | `f0dedce1c47e8a50d8ff5c1f727951f8a370b841` |

Each application's pinned run and four rapid runs recorded the same
`git write-tree` result. The baseline recovery repeat also matched. Rebuilding
the archive from those reports reproduced its exact SHA-256 digest,
`bd4f3497333ce42ba83991c380145a164bff62a2385c0d13032993cda4a6d214`.

The candidate was built before the guide and evidence were added to
`0a6c026a13df23796f8ca0bc91c0802441c232a6`. To verify the candidate tree from
published commits, use a fresh scratch directory in `$scratch`. Only the
temporary index changes.

```bash
(
  set -eu
  export GIT_INDEX_FILE="$scratch/candidate.index"
  git read-tree 0a6c026a
  git restore --source=4831269f --staged -- docs/developers-guide.md docs/evidence/issue-360/replay.json.gz
  test "$(git write-tree)" = 7bc66ade561757eebf67bf03b9b183477a1ee675
)
sha256sum docs/evidence/issue-360/replay.json.gz
```

## Repeat the two workloads

Use Linux with Xvfb, IceWM, the replay fonts and the locked dependencies
installed in each checkout. Set `h` to the absolute driver checkout path. Run
the following from each application checkout, with a distinct absolute scratch
directory for each build. Use the baseline commit and `0a6c026a` for the
candidate. The latter differs from the measured tree only in the two
documentation paths above.

The original launchers imported the driver's replay entry points and used its
`test/replay/fonts.conf` for both builds. The equivalent commands below resolve
those same paths through a temporary working directory. The visible pinned pass
omits the mode argument. The baseline recovery repeat omitted `nice`. Keep the
pinned and rapid reports in separate directories.

```bash
set -eu
unset WAYLAND_DISPLAY
bun run build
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
  python3 "$h/test/replay/bounded_xvfb.py" 150 sh -ec "$wrapper" driver \
    "$h/test/runtime-smoke/rapid-cli.ts" "$scratch/rapid/$mode" "$mode"
done
```

Compare visible checkpoint state and image digests across builds. For every
recovery report, check the differences and telemetry mismatch flag. For each
rapid report, check parser text, cursor, grid, buffer, cells and image. Host
contention prevents a timing conclusion from these single pairs.
