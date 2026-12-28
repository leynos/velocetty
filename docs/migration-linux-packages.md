# Migrating to Linux packages (4.0.0)

## Module header

- Purpose: explain how the optional Debian and RPM packages affect the CLI.
- Invariants: the package owns the system link and respects local overrides.
- Cross-links:
  - [Linux installation](users-guide.md#installing-a-linux-package)
  - [Local packaging](developers-guide.md#build-linux-packages-with-nfpm)
  - [ADR 013](adrs/adr-0013-linux-nfpm.md)

## What changed

For 4.0.0, maintainers can build Debian and RPM packages from a staged Linux
application with `make package-linux`. Installing one places Hyper under
`/opt/Hyper` and links `/usr/bin/hyper` to `/opt/Hyper/resources/bin/hyper`.

When that link points to the running installation, Hyper skips creating a
second link at `/usr/local/bin/hyper`. An existing local command can still take
precedence.

## Check an existing installation

Run `command -v hyper` and `readlink /usr/bin/hyper` after installation. If the
first command names an older local copy, invoke `/usr/bin/hyper` directly until
you have checked which application owns the older command. Keep any local
override you still use.

## Remove the package

On Debian and Ubuntu, run `sudo apt remove hyper`. On Fedora and Rocky Linux,
run `sudo dnf remove hyper`. The package manager removes the application and
its system link. Local overrides remain under your control.

## Switch between weekly and stable RPMs

Use the stable **Latest** release for normal updates. Weekly builds form a
separate pre-release channel. Look for `Velocetty-*` assets on the weekly
release. The `Hyper-<version>-*` filenames in the Linux installation guide
describe ordinary package builds. Both RPMs install the same `hyper` package.

The weekly RPM version `4.0.0~weekly.YYYYMMDD` sorts below stable `4.0.0`. DNF
therefore treats a move from stable 4.0.0 to that weekly build as a downgrade.
To opt in, verify the weekly RPM and use `dnf downgrade` with its local path.
Review the proposed transaction before accepting it. To return to stable, use
`dnf upgrade` with the verified stable RPM path. See
[installing weekly builds](users-guide.md#installing-weekly-builds) for
checksum instructions.
