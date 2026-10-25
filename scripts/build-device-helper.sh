#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p output/native
/usr/bin/xcrun --toolchain XcodeDefault swiftc -O -framework Security native/macos/device-key.swift -o output/native/tokenx-device-key
printf '%s\n' 'Built native device-key helper only; no app bundle was built.'
