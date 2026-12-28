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
contents. Those checks do not establish installation, removal or successive
upgrades. Keep publication disabled until the six native targets have recorded
installer qualification evidence on disposable hosts.

The workflow builds both installers from the same commit. Only the Monday
version changes. This checks version ordering and replacement. It cannot
establish migration from arbitrary older application data. Windows and macOS
use the two-digit year, month and day as three numeric installer version
fields. For example, 28 December 2026 becomes `26.12.28`. Only weekly jobs
override the desktop build version.

On Linux, Fedora installs the earlier RPM, upgrades it, verifies the files and
removes the package in a disposable container. The hosted VM runs the PTY probe
against a copy of the upgraded tree. Windows and macOS use fresh hosted VMs for
the native installer transactions. No workstation should run these
transactions. The pinned Windows builder still wraps Arm64 binaries in an x64
MSI. This fails the installer architecture check and blocks publication.

Pull requests that change weekly automation have read-only permissions. The
verification job checks all six records against the package files and existing
`Package` receipts before a default-branch publication can start. To repeat
that check offline, run the following command.

```bash
python3 scripts/weekly/qualification.py \
  "$WEEK" "$GITHUB_SHA" artifacts qualification-evidence
```

The package artefact root contains the ten packages and their per-target
receipts. The separate evidence directory must contain exactly
`{platform}-{arch}.json` for Linux, Windows and macOS on `x86_64` and
`aarch64`. Each file records the weekly `tag`, build `commit`, `platform` and
`arch`; the immediately previous Monday `previous_tag`; `installed` and
`removed` results; the nonempty prior package version in `upgraded_from`;
`upgrade_succeeded` and `pty_smoke`; a `signature` object with explicit `state`
and nonempty `disclosure`; and an `installer` object with its package `name`
and raw lowercase SHA-256. Linux evidence names the RPM, Windows names the MSI
and macOS names the PKG. The validator matches that digest against the actual
package bytes and `Package` receipt. Every recorded check must be true.

Use `state: "unsigned"` with a disclosure that says the package is unsigned. For
`state: "signed"`, include the signature verification details in the
disclosure. The validator checks that the signature state and disclosure are
present; it does not verify a signature or run installers.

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
