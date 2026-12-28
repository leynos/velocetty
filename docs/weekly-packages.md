# Weekly package qualification

For download and installation, see the
[users’ guide](users-guide.md#installing-weekly-builds). The
[developers’ guide](developers-guide.md#weekly-package-tooling) explains how to
verify the workflow offline.

The Weekly packages workflow is scheduled for 04:30 UTC each Monday. A manual
dispatch from the default branch uses the Monday of the run's UTC creation
week. Re-running a job retains the original run date and commit. Six native
jobs produce ten packages. Each runner verifies the architecture of Electron,
bundled Bun and every built native Node module, including the PTY. It checks
both V8 snapshot blobs before starting the extracted application. It then runs
a shell command through its PTY and exits. The check ignores inactive vendor
prebuilds for other platforms.

Linux and Windows on Arm retain the unmodified Electron snapshots. Compare
these with the matching files under `node_modules/electron/dist`. All other
targets must match the job's architecture-specific `cache` directory, including
the architecture suffix on the macOS V8 context snapshot. Missing, empty or
mismatched snapshots fail qualification.

Linux builds use the [nFPM packaging path](developers-guide.md) from #300. The
RPM and portable archive share electron-builder's native staging tree. Keep
x86-64 builds in `dist/linux-unpacked` and Arm64 builds in
`dist/linux-arm64-unpacked`. The workflow passes `x64` or `arm64` to the
packager and checks both extracted packages against the runner architecture.
The weekly job stages the directory directly with electron-builder before
running `bun bin/package-linux.ts "$ARCH" "$WEEK"`. That Monday tag supplies
the RPM package version `4.0.0~weekly.YYYYMMDD`, derived from the current
`4.0.0` prerelease base. RPM orders each later week above the previous one and
orders the eventual stable `4.0.0` above every weekly build. The weekly Git tag
and the Debian package version remain unchanged. Locally, `make package-linux`
consumes the existing `make build-fast` stage and keeps the application
version. The nFPM path uses the checked-in icon export in `build/linux/icons`.

Windows on Arm requires #367 for #35's native toolchain and renderer without
custom snapshots. Keep publication disabled until both changes have landed.
Windows MSI uses administrative extraction and macOS uses expanded package
contents. These probes do not establish installation, removal or successive
upgrades. The macOS and Windows packages are unsigned during qualification.
Validate the installers, signatures, snapshot policy and upgrade path on
disposable hosts before enabling publication.

## Download and verify

Once enabled, look in
[GitHub Releases](https://github.com/leynos/velocetty/releases) for a
pre-release named `Velocetty weekly-YYYY-MM-DD`. Download `SHA256SUMS` and the
package for your operating system and CPU. For example, run the following in a
directory containing only the chosen download and the manifest.

```bash
sha256sum --check --ignore-missing SHA256SUMS
```

On Windows, compare the hexadecimal digest from `Get-FileHash` with the
matching manifest line. Extract portable ZIP and tar archives into a new
directory. Use your system installer for the RPM, MSI or PKG.

## Publication and recovery

The repository variable `WEEKLY_PUBLISH` must equal `true` to grant the
publication job access to the release API. Otherwise the workflow stops at
Actions artefacts. All builds share the triggering SHA. The publication job
checks the full matrix, records SHA-256 hashes, stages a draft and compares
uploaded digests before making the pre-release visible. It leaves the stable
Latest pointer alone. Re-run the same workflow after a partial upload. A
different commit cannot overwrite the week's release.

Leave `WEEKLY_PRUNE` unset during qualification. Test the policy locally with
`python3 -m unittest discover -s scripts/weekly`. The tests use fixtures for
every release operation. When enabled, retention keeps the newest six complete
managed weeklies. It requires the automation author, a dedicated marker, a
Monday tag, a complete asset set and an unchanged tag target. Manual releases,
stable releases and drafts are excluded. A retry of an older week cannot prune
newer releases. Use manual dispatch with `cleanup` checked to retry retention
without building packages. Set `cleanup_tag` to the published Monday tag when
retrying a previous week. Only cleanup accepts this override.

Before deletion the summary records the release ID, tag and verified commit. If
release deletion succeeds but the tag remains, the job fails. A retry cannot
establish ownership from a tag alone. Check the failed run's summary and
repository history. Confirm the original release has gone, no draft or new
release uses the tag, and nobody has recreated or moved the ref. If any check
is uncertain, keep the tag. Otherwise a maintainer can delete just that ref
from a checkout of this repository with the recorded commit as a lease. Set
`tag` and `sha` from that verified summary.

```sh
ref="refs/tags/${tag:?}"
git push --force-with-lease="$ref:${sha:?}" origin ":$ref"
```

The lease rejects a change of target between inspection and deletion. Confirm
the ref is absent before retrying cleanup for the original published week.

Each cleanup decision appears on standard error in the retention job log and in
the GitHub Actions step summary. Check the tag and reason on each kept, skipped
or removed line. An incomplete historical release cannot displace one of the
six complete weeklies. If the current tag has moved or a candidate changes
between reads, cleanup fails. Inspect the named release and its target before
retrying. See the [weekly decision](adrs/adr-0014-weekly-publication.md).
