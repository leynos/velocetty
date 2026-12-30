#!/usr/bin/env bash
# Build and inspect standard and canary Linux archives. Run from the repository root.
set -euo pipefail

case "$(bun -p 'process.arch')" in
  x64) label=x64; stage=dist/linux-unpacked ;;
  arm64) label=arm64; stage=dist/linux-arm64-unpacked ;;
  *) echo "Unsupported architecture" >&2; exit 1 ;;
esac

version=$(bun -p 'require("./app/package.json").version')
base=$PWD/dist/Hyper-$version-$label
out=$(mktemp -d "$PWD/dist/package-test.XXXXXXXX")
original_icon=$out/original-icon.icns
standard_icon=$out/standard-icon.icns
canary_icon=$out/canary-icon.icns
cp build/icon.icns "$original_icon"

restore() {
  cp "$original_icon" build/icon.icns
  rm -rf "$out"
}
trap restore EXIT

git show "${GITHUB_SHA:-HEAD}:build/icon.icns" > "$standard_icon"
cp build/canary.icns "$canary_icon"

if cmp -s "$original_icon" "$canary_icon"; then
  variants=(standard canary)
else
  variants=(canary standard)
fi

for variant in "${variants[@]}"; do
  if [ "$variant" = standard ]; then icon_source=$standard_icon; else icon_source=$canary_icon; fi
  cp "$icon_source" build/icon.icns
  make package-linux

  variant_root=$out/$variant
  mkdir -p "$variant_root/deb" "$variant_root/rpm"
  cp "$base.deb" "$variant_root/Hyper.deb"
  cp "$base.rpm" "$variant_root/Hyper.rpm"
  env -u DISPLAY -u WAYLAND_DISPLAY \
    node_modules/electron/dist/electron --no-sandbox --disable-gpu --ozone-platform=headless \
    bin/package-linux/render-icons.mjs "$icon_source" "$variant_root/expected-icons"

  dpkg-deb -c "$variant_root/Hyper.deb" > "$variant_root/deb.list"
  rpm -qlp "$variant_root/Hyper.rpm" > "$variant_root/rpm.list"
  rpm -qp --qf '[%{FILEMODES:octal} %{FILEUSERNAME}:%{FILEGROUPNAME} %{FILENAMES}\n]' \
    "$variant_root/Hyper.rpm" > "$variant_root/rpm-metadata"
  dpkg-deb -x "$variant_root/Hyper.deb" "$variant_root/deb"
  (cd "$variant_root/rpm" && rpm2cpio "$variant_root/Hyper.rpm" | cpio -idm --quiet)

  awk '
    substr($1, 4, 1) ~ /[sS]/ || substr($1, 7, 1) ~ /[sS]/ {
      count++
      if ($2 != "root/root" || $NF != "./opt/Hyper/chrome-sandbox") exit 1
    }
    END { if (count != 1) exit 1 }
  ' "$variant_root/deb.list"
  grep -Fx '104755 root:root /opt/Hyper/chrome-sandbox' "$variant_root/rpm-metadata"
  awk '
    $1 ~ /^10[2-7]/ {
      count++
      if ($1 != "104755" || $2 != "root:root" || $3 != "/opt/Hyper/chrome-sandbox") exit 1
    }
    END { if (count != 1) exit 1 }
  ' "$variant_root/rpm-metadata"

  for format in deb rpm; do
    root=$variant_root/$format
    test "$(stat -c %a "$root/opt/Hyper")" = 755
    grep -F '/opt/Hyper/hyper' "$variant_root/$format.list"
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
      packaged_icon=$root/usr/share/icons/hicolor/${size}x${size}/apps/hyper.png
      test -s "$packaged_icon"
      cmp "$variant_root/expected-icons/icon_$size.png" "$packaged_icon"
    done
  done
  # Each variant has a full pair of extracted application trees. Release them before staging the next.
  rm -rf "$variant_root"
done
