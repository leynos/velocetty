# ADR 014. Qualify weekly packages before publication

## Status

Proposed on 2026-12-28 for
[issue 339](https://github.com/leynos/velocetty/issues/339).

## Context

[ADR 013](adr-0013-linux-nfpm.md) covers local Linux package creation.
Publishing a weekly build also requires native validation, a complete set of
assets and a way to recover from a failed upload. Retention can remove previous
releases and needs its own control.

## Decision

The proposed workflow for
[issue 339](https://github.com/leynos/velocetty/issues/339) separates package
qualification from release writes. Disable publication and pruning by default.
A pull request that changes weekly automation exercises the six native jobs
with read-only permissions. Each job builds two consecutive Monday versions
from the same commit to test installer ordering independently of source
changes. Windows Arm64 qualifies a portable ZIP only until
[#470](https://github.com/leynos/velocetty/issues/470) supplies a native MSI.
Verify five installer records and one portable record against the nine package
hashes before any release job can run. Restrict writes to the default branch.
After native qualification, allow `WEEKLY_PUBLISH` to publish only a complete,
verified pre-release under a dedicated Monday `weekly-YYYY-MM-DD` tag. Preserve
the stable Latest pointer. A same-commit retry can resume an owned draft.

Independently gate cleanup with `WEEKLY_PRUNE`. Keep the newest six complete
managed weeklies. Require the automation author, the first-line ownership
marker, a valid weekly tag, a complete upload and an unchanged tag target.
Recheck the candidate immediately before removal. Serialize publication and
cleanup so an older retry cannot displace newer releases. Manual cleanup
rechecks the current week without rebuilding. See the
[recovery procedure](../weekly-packages.md#publication-and-recovery).

## Consequences

A successful build can produce packages for inspection while both switches are
off. Operators must keep the native installation, upgrade and removal evidence
for each target and inspect the first complete weekly before enabling retention.
