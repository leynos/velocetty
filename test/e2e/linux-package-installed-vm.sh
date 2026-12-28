#!/usr/bin/env bash
# Install and launch one Debian package on a disposable GitHub-hosted VM.
set -euo pipefail

package=$(realpath "$1")
test -s "$package"
test "$(id -u)" -ne 0

package_version=$(dpkg-deb -f "$package" Version)
# nFPM uses Debian's tilde ordering for the application's prerelease hyphen.
version=${package_version//\~/-}
sudo apt-get update
sudo apt-get install --yes --no-install-recommends xvfb xauth "$package"

dpkg-query -W hyper
test "$(readlink /usr/bin/hyper)" = /opt/Hyper/resources/bin/hyper
test "$(readlink -f /usr/bin/hyper)" = /opt/Hyper/resources/bin/hyper
test "$(stat -c '%a %U:%G' /opt/Hyper/chrome-sandbox)" = '4755 root:root'
test ! -e /usr/local/bin/hyper && test ! -L /usr/local/bin/hyper
test "$(/usr/bin/hyper version)" = "$version"

application_log=$(mktemp)
trap 'rm -f "$application_log"' EXIT
status=0
env -u ELECTRON_IS_DEV -u APPIMAGE RUN_E2E=1 \
  timeout --kill-after=5s 25s xvfb-run -a /opt/Hyper/hyper --disable-gpu \
  >"$application_log" 2>&1 || status=$?
if [ "$status" -ne 124 ]; then
  cat "$application_log"
  echo "Expected the packaged application to remain alive until timeout; got $status" >&2
  exit 1
fi
grep -F '[e2e] renderer-ready' "$application_log"
grep -F 'The system package provides /usr/bin/hyper.' "$application_log"
if grep -F '[e2e][renderer-error]' "$application_log"; then
  cat "$application_log"
  exit 1
fi
test ! -e /usr/local/bin/hyper && test ! -L /usr/local/bin/hyper

sudo apt-get purge --yes hyper
test ! -e /opt/Hyper/resources/bin/hyper
test ! -e /usr/bin/hyper && test ! -L /usr/bin/hyper
test ! -e /usr/local/bin/hyper && test ! -L /usr/local/bin/hyper
echo 'Installed Debian package passed sandboxed launch and removal smoke'
