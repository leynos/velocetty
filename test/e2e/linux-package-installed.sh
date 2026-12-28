#!/usr/bin/env bash
# Install each staged package in a disposable container; never alter the CI host.
set -euo pipefail

version=$(bun -p 'require("./app/package.json").version')
case "$(bun -p 'process.arch')" in
  x64) label=x64; stage=dist/linux-unpacked ;;
  arm64) label=arm64; stage=dist/linux-arm64-unpacked ;;
  *) echo 'Unsupported package smoke architecture' >&2; exit 1 ;;
esac

# The deep lane builds dist/app immediately before electron-builder stages it.
# Check that the archive contains that build, including the current CLI policy.
STAGED_ASAR="$stage/resources/app.asar" bun - <<'BUN'
const assert = require('node:assert/strict');
const fs = require('node:fs');
const asar = require('@electron/asar');
const source = fs.readFileSync('app/utils/cli-install.ts', 'utf8');
const built = fs.readFileSync('dist/app/utils/cli-install.js');
const staged = asar.extractFile(process.env.STAGED_ASAR, 'utils/cli-install.js');
assert.match(source, /The system package provides/);
assert.match(built.toString(), /The system package provides/);
assert.deepEqual(staged, built, 'Packaged app does not match the current CLI build');
BUN

for format in deb rpm; do
  package="dist/Hyper-$version-$label.$format"
  test -s "$package"
  case "$format" in
    deb) image=ubuntu:24.04 ;;
    rpm) image=quay.io/fedora/fedora:43 ;;
  esac
  container=$(docker create --entrypoint /bin/bash "$image" /smoke.sh "$format" "$version")
  cleanup() { docker rm --force "$container" >/dev/null; }
  trap cleanup EXIT
  docker cp "$package" "$container:/package.$format"
  docker cp test/e2e/linux-package-installed-container.sh "$container:/smoke.sh"
  docker start "$container" >/dev/null
  status=$(docker wait "$container")
  docker logs "$container"
  test "$status" = 0
  cleanup
  trap - EXIT
done
