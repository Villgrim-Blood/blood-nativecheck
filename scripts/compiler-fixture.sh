#!/usr/bin/env bash
# Synthetic reproduction of the missing-native-input failure class, not a copy of the reporter's project.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
compiler="${BLOOD_BIN:-blood}"
# Make a temporary directory inside the local project, not alongside user files.
tmp=$(mktemp -d "$root/build/compiler-fixture.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/package.blood" <<'MANIFEST'
Package {
  name: "nativefixture"
  entry: "nativefixture.main"
  ffi: .Some { value: Ffi { common: Link { c_sources: ["native/missing.c"] } } }
}
MANIFEST
cat > "$tmp/main.blood" <<'SOURCE'
namespace nativefixture
pub fn main() -> u8 { 0 }
SOURCE
(
  cd "$tmp"
  "$compiler" check --offline
  set +e
  "$compiler" build --offline -o fixture > build.log 2>&1
  build_status=$?
  node "$root/src/cli.mjs" --json > preflight.json
  preflight_status=$?
  set -e
  [[ "$build_status" != 0 && "$preflight_status" == 1 ]]
  node -e 'const a=require("./preflight.json");const r=a.manifests[0].rows[0];if(r?.status!=="missing"||r.path!=="native/missing.c"||r.at!==("4:"+ (require("fs").readFileSync("package.blood","utf8").split("\n")[3].indexOf("\"native/missing.c\"")+1)))process.exit(1)' || {
    cat preflight.json; exit 1;
  }
  printf '%s\n' 'Missing-source compiler output:'
  cat build.log
  mkdir native
  printf 'int nativecheck_fixture(void) { return 0; }\n' > native/missing.c
  node "$root/src/cli.mjs" --json
  "$compiler" build --offline -o fixture
  ./fixture
  # The current links-array declaration is accepted by both pinned compilers.
  cat > package.blood <<'MANIFEST'
Package {
  name: "nativefixture"
  entry: "nativefixture.main"
  ffi: Ffi { links: [Link { target: "linux", c_sources: ["native/missing.c"] }] }
}
MANIFEST
  "$compiler" check --offline
  node "$root/src/cli.mjs" --target linux --json > preflight-links.json
  node -e 'const a=require("./preflight-links.json");const r=a.manifests[0].rows[0];if(r?.status!=="ok"||r.section!=="linux")process.exit(1)'
  "$compiler" build --offline -o fixture
  ./fixture
)
echo 'Real-compiler missing/source-restored fixture: PASS'
