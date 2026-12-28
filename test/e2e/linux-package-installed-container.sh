#!/usr/bin/env bash
# Run only inside the disposable container created by linux-package-installed.sh.
set -euo pipefail

format=$1
version=$2
case "$format" in
  deb)
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -yqq --no-install-recommends \
      libgtk-3-0 libnotify4 libnss3 libxss1 libxtst6 xdg-utils \
      libatspi2.0-0 libuuid1 libasound2t64 libgbm1 xvfb xauth desktop-file-utils
    dpkg -i /package.deb
    dpkg-query -W hyper
    ;;
  rpm)
    dnf -y -q install \
      gtk3 libnotify nss libXScrnSaver libXtst xdg-utils at-spi2-core \
      libuuid alsa-lib mesa-libgbm xorg-x11-server-Xvfb xorg-x11-xauth desktop-file-utils
    rpm -i /package.rpm
    rpm -q hyper
    ;;
  *) echo "Unsupported package format: $format" >&2; exit 1 ;;
esac

test "$(readlink /usr/bin/hyper)" = /opt/Hyper/resources/bin/hyper
test "$(readlink -f /usr/bin/hyper)" = /opt/Hyper/resources/bin/hyper
test "$(stat -c '%a %U:%G' /opt/Hyper/chrome-sandbox)" = '4755 root:root'
useradd -m packagecheck
mkdir -p /usr/local/bin
chown packagecheck /usr/local/bin
runuser -u packagecheck -- test -w /usr/local/bin
test ! -e /usr/local/bin/hyper && test ! -L /usr/local/bin/hyper

# The installed CLI script must dispatch through its package-owned link.
test "$(runuser -u packagecheck -- /usr/bin/hyper version)" = "$version"

# Chromium needs namespaces unavailable in the package containers.
# The dedicated hosted VM tests the installed GUI with its sandbox enabled.
test ! -e /usr/local/bin/hyper && test ! -L /usr/local/bin/hyper

case "$format" in
  deb) dpkg --purge hyper ;;
  rpm) rpm -e hyper ;;
esac
test ! -e /opt/Hyper/resources/bin/hyper
test ! -e /usr/bin/hyper && test ! -L /usr/bin/hyper
test ! -e /usr/local/bin/hyper && test ! -L /usr/local/bin/hyper
echo "Installed $format package passed CLI and removal smoke"
