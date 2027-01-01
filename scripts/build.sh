#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
compiler="${BLOOD_BIN:-blood}"
version=$("$compiler" --version)
case "$version" in "blood 0.0.29 "*|"blood 0.0.30 "*) ;; *) echo "Untested Blood compiler: $version" >&2; exit 2;; esac
mkdir -p build
"$compiler" build --offline -o build/nativecheck-core
