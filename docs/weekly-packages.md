# Weekly package qualification

For download and installation, see the
[users’ guide](users-guide.md#installing-weekly-builds). The
[developers’ guide](developers-guide.md#weekly-package-tooling) explains how to
verify the workflow offline.

Publication and pruning remain disabled. Merging the packaging infrastructure
does not authorize a release.
[Issue #472](https://github.com/leynos/velocetty/issues/472) tracks installed
Fedora and standalone tarball launches, upgrades from older commits,
stable-channel transitions and public release evidence. The Arm64 MSI remains
separate in [#470](https://github.com/leynos/velocetty/issues/470).

The Weekly packages workflow is scheduled for 04:30 UTC each Monday. A manual
dispatch from the default branch uses the Monday of the run's UTC creation
week. Re-running a job retains the original run date and commit. Six native
jobs produce nine packages. Each runner verifies the architecture of Electron,
bundled Bun and every built native Node module, including the PTY. It checks
both V8 snapshot blobs before launching the application and running a shell
command through its PTY. The check ignores inactive vendor prebuilds for other
platforms. The required Linux runtime, launcher, helper files and native Node
modules must be regular files. Symbolic links cannot supply those entries.

Each job generates only the host snapshot. Intel Macs cannot run the Arm64
snapshot generator. Linux and Windows on Arm instead install the host Electron
distribution explicitly and retain the unmodified Electron snapshots. Compare
these with the matching files under `node_modules/electron/dist`. All other
targets must match the job's architecture-specific `cache` directory, including
the architecture suffix on the macOS V8 context snapshot. Missing, empty or
mismatched snapshots fail qualification. When `SKIP_V8_SNAPSHOT_COPY=1`, the
renderer bundles dependencies normally supplied by the custom snapshot. Shared
imports such as React stay external.

Linux builds use the [nFPM packaging path](developers-guide.md) from #300. The
RPM and portable archive share electron-builder's native staging tree. Keep
x86-64 builds in `dist/linux-unpacked` and Arm64 builds in
`dist/linux-arm64-unpacked`. The workflow passes `x64` or `arm64` to the
packager and checks both extracted packages against the runner architecture.
The weekly job sets staged directories and executables to 0755 and data files
to 0644 before running `bun bin/package-linux.ts "$ARCH" "$WEEK"`. That Monday
tag supplies the RPM package version `4.0.0~weekly.YYYYMMDD`, derived from
either `4.0.0` or a prerelease such as `4.0.0-canary.5`. RPM orders each later
week above the previous one and orders the eventual stable `4.0.0` above every
weekly build. The weekly Git tag and the Debian package version remain
unchanged. Locally, `make package-linux` consumes the existing
`make build-fast` stage and keeps the application version. The nFPM path uses
the checked-in icon export in `build/linux/icons`.

The Linux trial launches the Debian installation, the upgraded RPM tree
exported from Fedora and the extracted tarball on the disposable Ubuntu VM. The
latter two extractions belong to the runner. After comparing the trees, the
trial temporarily links each extracted Chromium helper to the verified,
byte-identical root-owned Debian helper. It restores the extracted file even on
failure. This verifies the application with the installed sandbox. It does not
demonstrate standalone portable launch on hosts that restrict unprivileged user
namespaces.

Windows on Arm requires #367 for #35's native toolchain and renderer without
custom snapshots. Keep publication disabled until both changes have landed. The
Windows job sets aside the other architecture’s ConPTY helpers from the staging
tree before packaging. Each format must pass native binary checks. Windows MSI
uses administrative extraction and macOS uses expanded package contents. Those
checks do not establish installation, removal or successive upgrades. Keep
publication disabled until five installer trials and the Windows Arm64 portable
trial pass on disposable hosts.

Each installer job builds two versions from the same commit. Only the Monday
version changes. This checks version ordering and replacement. It cannot
establish migration from arbitrary older application data. Windows and macOS
use the two-digit year, month and day as three numeric installer version
fields. For example, 28 December 2026 becomes `26.12.28`. Only weekly jobs
override the desktop build version.

On Linux, Fedora installs the earlier RPM, upgrades it, verifies the files and
removes the package in a disposable container. The hosted VM checks the
upgraded payload and extracted tarball against the installed Debian package. An
ordinary user runs a separate PTY probe on each of the three trees. The
upgraded RPM runs on the matching Linux VM after export from Fedora. The
container only covers installation, upgrade and removal. Windows and macOS use
fresh hosted VMs for the native installer transactions. No workstation should
run these transactions. The pinned Windows builder still wraps Arm64 binaries
in an x64 MSI. The maintainer deferred that installer to
[#470](https://github.com/leynos/velocetty/issues/470). Only the portable ZIP
is eligible on Windows Arm64. Keep the MSI platform check strict.

The Windows x64 trial allows 15 seconds per PowerShell inspection, 110 seconds
per MSI transaction and 210 seconds for the terminal check. These limits leave
time for removal and diagnostics within the 15-minute workflow step. A timeout
fails qualification.

Pull requests that change weekly automation have read-only permissions. The
verification job checks all six records against the package files and existing
`Package` receipts before a default-branch publication can start. To repeat
that check offline, replace the example Monday tag and 40-character build
commit below with the values in the downloaded receipts.

```bash
WEEK=weekly-2026-12-21
GITHUB_SHA=0123456789abcdef0123456789abcdef01234567
python3 scripts/weekly/qualification_cli.py \
  "$WEEK" "$GITHUB_SHA" artifacts qualification-evidence
```

The package artefact root contains the nine packages and their per-target
receipts. The separate evidence directory must contain exactly
`{platform}-{arch}.json` for Linux, Windows and macOS on `x86_64` and
`aarch64`. Each record includes the preceding Monday as `previous_tag` and
identifies the weekly `tag`, build `commit`, `platform` and `arch`. It includes
`pty_smoke` and a `signature` object with explicit `state` and nonempty
`disclosure`.

- Installer records use `delivery: "installer"` and include the prior
  version in `upgraded_from` and the `installed`, `upgrade_succeeded` and
  `removed` results. The `installer` object names the Linux RPM, Windows x86-64
  MSI or macOS PKG.
- The Windows Arm64 record uses `delivery: "portable"` with `extracted`,
  `launch_succeeded` and `cleaned_up` results. Its `package` object names the
  ZIP. This trial makes no installer or upgrade claim.

The validator checks the recorded name and lowercase SHA-256 digest against the
package bytes and receipt. Every recorded check must be true.

Use `state: "unsigned"` with a disclosure that says the package is unsigned. For
`state: "signed"`, include the signature verification details in the
disclosure. The validator checks that the signature state and disclosure are
present; it does not verify a signature or run installers.

## Download and verify

Once enabled, look in
[GitHub Releases](https://github.com/leynos/velocetty/releases) for a
pre-release named `Velocetty weekly-YYYY-MM-DD`. Download `SHA256SUMS` and the
package for the target operating system and CPU. For example, run the following
in a directory containing only the chosen download and the manifest.

```bash
sha256sum --check --ignore-missing SHA256SUMS
```

On Windows, compare the hexadecimal digest from `Get-FileHash` with the
matching manifest line. Extract portable ZIP and tar archives into a new
directory. Use the system installer for the RPM, MSI or PKG.

## Publication and recovery

The repository variable `WEEKLY_PUBLISH` must equal `true` to grant the
publication job access to the release API. Otherwise the workflow stops at
Actions artefacts. All builds share the triggering SHA. The publication job
checks the full matrix, records SHA-256 hashes, stages a draft and compares
uploaded digests before making the pre-release visible. It leaves the stable
Latest pointer alone. Re-run the same workflow after a partial upload. A
different commit cannot overwrite the week's release.

The publish job writes each status transition to standard error and the Actions
step summary. Lines identify the weekly tag, release ID and commit for the
created draft, verified upload and published release. The final check compares
the exact Git ref with the build commit. A longer tag sharing the same prefix
does not count. A successful listing without the exact ref confirms a missing
tag. A different target means the tag moved. An API failure, timeout or
malformed response leaves the target unknown. A failed status notification
cannot bypass the final tag check or the recovery attempt.

All three outcomes fail publication and block automatic pruning. For a release
published by this attempt, the job reads the release again. If the release ID,
ownership, commit and uploaded assets still match, it attempts one return to
draft by ID and checks the result. An unavailable release listing or a changed
release stops recovery before the write. A retry that finds a published release
is read-only.

A digest mismatch in the first public snapshot also fails publication. For a
new publication only, the job checks the release ID, ownership and commit
before attempting recovery. A second read must match the first public snapshot,
including the unexpected assets. A further change stops recovery.

If the summary lacks a confirmed `draft restored` line, the release may still
be public. Keep publication and pruning paused while investigating.

1. Wait for API access to recover. Compare the release ID, automation author,
   weekly marker, commit and asset digests with the failed run. Check the exact
   `refs/tags/weekly-YYYY-MM-DD` target and the current draft state.
2. If ownership or identity is uncertain, leave the release and tag untouched
   and escalate to a maintainer. Never repeat an unconfirmed write blindly.
3. If the original release is still public with a missing or incorrect tag,
   have a maintainer return that verified release to draft by ID and confirm
   its visibility. Investigate any tag movement before retrying. Do not move or
   delete a ref to force the check to pass.
4. Once the conflict is resolved, re-run the original workflow for the same
   commit. Confirm its release and checksums before considering cleanup.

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
six complete weeklies. If any counted weekly tag has moved or a candidate
changes between reads, cleanup fails. Inspect the named release and its target
before retrying. See the [weekly decision](adrs/adr-0014-weekly-publication.md).
