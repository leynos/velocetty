# ADR 013. Build Linux deb and rpm packages with nFPM

## Status

Proposed on 2026-12-28 for
[issue 300](https://github.com/leynos/velocetty/issues/300).

## Context

The Ruby runtime bundled with electron-builder's fpm requires `libcrypt.so.1`.
Current Linux images can lack that library. The deep test lane only needs the
unpacked directory. The default package jobs can select system fpm, but
maintaining Ruby and its dependencies solely to create Debian and RPM archives
adds work to every build image.

## Decision

Offer `make package-linux` alongside the default electron-builder workflow. Use
the existing directory build and native Bun binary. Select the native staging
tree and verify both executable headers before packaging. Generate Linux icons
from the selected `build/icon.icns` with Electron's native image API. Preserve
the SSH desktop association and include a package-owned CLI link. Keep staging
separate so creating the archives requires neither electron-builder nor an
external image converter.

When a Wayland launcher is present, verify the architecture of `hyper-electron`
and the bundled Bun runtime. Require the public `hyper` entry to match the
staged launcher and check both launch helpers. Build the native modules on the
oldest supported distribution. Architecture checks alone cannot establish C
library compatibility.

Pin nFPM 2.49.0 by SHA-256 for each supported Linux host. Generate a manifest
from `build/linux/nfpm.yaml` with the selected staging directory and a
temporary icon directory. The Electron runtime installed for this checkout is
required to render icons with `nativeImage`; electron-builder and external
image tools are not required for packaging. Supply the architecture and
application version to both archive formats. See the
[build instructions](../developers-guide.md#build-linux-packages-with-nfpm).

Preserve Chromium's sandbox on hosts where unprivileged user namespaces are
unavailable. The driver copies the staged tree without changing the source,
then packages its official `chrome-sandbox` as the only file with an explicit
setuid mode. Both package formats record `root:root` ownership and mode
`04755`. Archive checks reject any additional setuid or setgid entry.

## Alternatives

- Waiting for an upstream nFPM backend leaves the current Ruby dependency in
  place. The existing deb and rpm options forward arguments to fpm.
- Pinning an older base image preserves the obsolete runtime requirement.
- Dropping native packages would remove the RPM needed for
  [weekly packaging](https://github.com/leynos/velocetty/issues/339).

## Consequences and open questions

The default multi-format build keeps electron-builder and system fpm. Changes
to dependencies, icons and desktop integration must be checked against both
paths. nFPM writes archives directly and needs no rpmbuild macros. Its
compression defaults may differ from fpm's. Package managers track the link
under `/usr/bin` and leave local overrides alone.

The setuid helper is a deliberate package capability. Keep the exception
limited to Electron’s staged `chrome-sandbox`. Verify installation, CLI
behaviour and removal in disposable Debian and RPM containers. The containers
restrict Chromium namespace creation. Test the installed Debian package as an
ordinary user on a separate disposable GitHub-hosted VM with the Chromium
sandbox enabled. Archive checks compare standard and canary packages against
icons rendered from each selected ICNS source, while keeping both container
checks and the separate VM launch.

The Linux package retains the nine hicolor sizes 16, 32, 48, 64, 96, 128, 256,
512 and 1,024 pixels. The 32, 64, 128, 256, 512 and 1,024-pixel PNG files come
from the matching ICNS chunks. Electron `nativeImage` creates 16, 48 and
96-pixel variants at package time. The standard and canary archives must both
use the artwork selected in `build/icon.icns` before packaging.

Before switching a release job, confirm the supported glibc baseline for native
modules, exercise installation, PTY startup and removal on each native
architecture, and compare prerelease ordering and metadata. Keep the weekly
publication decision separate from this opt-in build target.
