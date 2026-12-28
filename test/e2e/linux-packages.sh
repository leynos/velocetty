#!/usr/bin/env bash
# Build and inspect both native Linux archives. Run from the repository root.
set -euo pipefail

case "$(bun -p 'process.arch')" in
  x64) label=x64; stage=dist/linux-unpacked ;;
  arm64) label=arm64; stage=dist/linux-arm64-unpacked ;;
  *) echo "Unsupported architecture" >&2; exit 1 ;;
esac

make package-linux
version=$(bun -p 'require("./app/package.json").version')
base=$PWD/dist/Hyper-$version-$label
out=$(mktemp -d "$PWD/dist/package-test.XXXXXXXX")
trap 'rm -rf "$out"' EXIT
mkdir "$out/deb" "$out/rpm"

dpkg-deb -c "$base.deb" > "$out/deb.list"
rpm -qlp "$base.rpm" > "$out/rpm.list"
rpm -qp --qf '[%{FILEMODES:octal} %{FILEUSERNAME}:%{FILEGROUPNAME} %{FILENAMES}\n]' "$base.rpm" > "$out/rpm-metadata"
dpkg-deb -x "$base.deb" "$out/deb"
(cd "$out/rpm" && rpm2cpio "$base.rpm" | cpio -idm --quiet)

awk '
  substr($1, 4, 1) ~ /[sS]/ || substr($1, 7, 1) ~ /[sS]/ {
    count++
    if ($2 != "root/root" || $NF != "./opt/Hyper/chrome-sandbox") exit 1
  }
  END { if (count != 1) exit 1 }
' "$out/deb.list"
grep -Fx '104755 root:root /opt/Hyper/chrome-sandbox' "$out/rpm-metadata"
awk '
  $1 ~ /^10[2-7]/ {
    count++
    if ($1 != "104755" || $2 != "root:root" || $3 != "/opt/Hyper/chrome-sandbox") exit 1
  }
  END { if (count != 1) exit 1 }
' "$out/rpm-metadata"

for format in deb rpm; do
  root=$out/$format
  test "$(stat -c %a "$root/opt/Hyper")" = 755
  grep -F '/opt/Hyper/hyper' "$root.list"
  diff -qr --no-dereference "$stage" "$root/opt/Hyper"
  test -x "$root/opt/Hyper/hyper"
  test -x "$root/opt/Hyper/chrome-sandbox"
  test -x "$root/opt/Hyper/resources/bin/bun"
  test -x "$root/opt/Hyper/resources/bin/hyper"
  test "$(readlink "$root/usr/bin/hyper")" = /opt/Hyper/resources/bin/hyper
  desktop=$root/usr/share/applications/hyper.desktop
  cmp build/linux/velocetty.desktop "$desktop"
  desktop-file-validate "$desktop"
  grep -Fx 'MimeType=x-scheme-handler/ssh;' "$desktop"
  for size in 16 32 48 64 96 128 256 512 1024; do
    test -s "$root/usr/share/icons/hicolor/${size}x${size}/apps/hyper.png"
  done
done
