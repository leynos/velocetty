#!/bin/sh
# Install only the checked upstream archive for this Linux build host.
# Run from the repository root with sh bin/install-nfpm.sh.
set -eu
version=2.49.0
case "$(uname -sm)" in
  Linux\ x86_64)
    arch=x86_64
    digest=2afaa5ffb5e3493402e31e7c67a5a1fb42133e3f66fc315ca0051934125561c7 ;;
  Linux\ aarch64)
    arch=arm64
    digest=d4eee71839e92c68cbd3b101640bad32d2856fc551acae0635be9118e48c9d9c ;;
  *) echo 'nFPM requires Linux x86_64 or aarch64' >&2; exit 1 ;;
esac
mkdir -p target/bin
stage=$(mktemp -d target/bin/nfpm.XXXXXXXX)
trap 'rm -rf "$stage"' EXIT
archive="nfpm_${version}_Linux_${arch}.tar.gz"
curl --fail --location --silent --show-error --proto '=https' \
  "https://github.com/goreleaser/nfpm/releases/download/v$version/$archive" \
  --output "$stage/archive"
printf '%s  %s\n' "$digest" "$stage/archive" | sha256sum --check -
tar -xzf "$stage/archive" -C "$stage" nfpm
install -m 755 "$stage/nfpm" "$stage/verified"
mv -f "$stage/verified" target/bin/nfpm
