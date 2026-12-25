#!/bin/bash
# Install just the Node runtime. The release already contains its JavaScript dependencies.
set -euo pipefail
case "$(uname -m)" in
  aarch64) arch=arm64; checksum=1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31 ;;
  x86_64) arch=x64; checksum=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17 ;;
  *) echo 'Expected an Oracle Linux VM with ARM64 or x86-64 CPU.'; exit 1 ;;
esac
version=v24.24.0
archive="node-$version-linux-$arch"
if [[ -e /usr/local/bin/node ]]; then
  /usr/local/bin/node --version
  echo 'Existing runtime preserved. Use a maintained Node 24 or newer.'
  exit 0
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
curl -fsS --proto '=https' "https://nodejs.org/dist/$version/$archive.tar.xz" -o node.tar.xz
printf '%s  node.tar.xz\n' "$checksum" | sha256sum --check -
tar -xf node.tar.xz "$archive/bin/node"
sudo install -m 0755 "$archive/bin/node" /usr/local/bin/node
/usr/local/bin/node --version
