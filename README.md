# Blood NativeCheck

[![CI](https://github.com/Villgrim-Blood/blood-nativecheck/actions/workflows/ci.yml/badge.svg)](https://github.com/Villgrim-Blood/blood-nativecheck/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Find the missing native file before the linker does.**

An offline, read-only preflight for literal native inputs in the [Blood programming language](https://github.com/anomalyco/blood). NativeCheck reports the package, manifest location, target section, field, and exact declared path that needs attention, without compiling or executing the project under review.

Blood's [issue #14397](https://github.com/anomalyco/blood/issues/14397) describes a particularly costly diagnostic gap: a missing C source can pass `blood check`, then fail `blood build` with a generic native-input error. [Issue #4313](https://github.com/anomalyco/blood/issues/4313) also illustrates the problems caused by non-C inputs. NativeCheck is an independent, narrow workaround, not a patch to the Blood compiler. It complements `blood check` and `blood build`; it does not replace either.

**Status:** experimental v0.1.0-rc.1; tested Blood 0.0.29 and 0.0.30 on Linux x86_64. No claims of runtime safety, complete manifest validation, or native compilation success.

## Get started

Requirements: Linux x86_64, Node.js 24, Bash and Clang 19. A compatible native Blood compiler must contain its matching standard store. No npm dependencies are installed.

```bash
git clone https://github.com/Villgrim-Blood/blood-nativecheck.git
cd blood-nativecheck
bash scripts/bootstrap-linux.sh 0.0.30
export BLOOD_BIN="$PWD/.toolchains/0.0.30/blood"
export BLOOD_CC=/usr/bin/clang-19
bash scripts/build.sh
node src/cli.mjs --help
```

The bootstrap script downloads one official, pinned release archive over HTTPS and verifies its SHA-256 before extraction. It writes only inside `.toolchains/`; it neither installs into your home directory nor changes your PATH. If you already have either tested compiler, set `BLOOD_BIN` to its absolute executable path and run the build script directly.

Keep the tool's source checkout and built core together. You can invoke its CLI from another project directory using an absolute path, or pass the path of the target manifest directly:

```bash
node /path/to/blood-nativecheck/src/cli.mjs --target linux package.blood
node /path/to/blood-nativecheck/src/cli.mjs --target all --json /path/to/workspace/pkg/package.blood
```

## Example

Given this illustrative package's `package.blood`:

```blood
Package {
  name: "render"
  entry: "render.main"
  ffi: .Some {
    value: Ffi {
      common: Link { c_sources: ["native/render.c"] }
      linux: Link { include_dirs: ["native/include"] }
      macos: Link { c_sources: ["native/macos.m"] }
    }
  }
}
```

On Linux, if `native/render.c` is missing:

```text
"package.blood":6:34 ["render" / common.c_sources] missing: "native/render.c"
```

Create/recover the missing source or correct the manifest; then rerun the same command and your normal compiler checks. NativeCheck never creates placeholder source files or automatically changes a manifest.

## Checking a local workspace

Explicitly pass multiple manifest paths, or scan a bounded local directory tree:

```bash
node src/cli.mjs --target all pkg/a/package.blood pkg/b/package.blood
node src/cli.mjs --scan-dir /path/to/workspace --target all --json
```

All declared paths resolve relative to **the declaring package**, not the workspace root. `--target` defaults to the host OS; `common` applies to every target; `all` inspects every supported target section. The Linux host can inspect macOS/Windows declarations, but this is not a cross-compilation or platform compatibility check.

The scan does not fetch dependency packages or read package-manager caches. It examines local visible directories, skipping symlinks, hidden directories/files and `node_modules`, `build`, `target`, `dist`, `vendor-cache`. Scans are limited to 16 directory levels, 30,000 entries and 500 manifests; pass explicit manifests if you need a different scope. A scan reports its actual selected manifest count.

## Results and CI

| Exit | Meaning |
|---:|---|
| 0 | All selected literal local declarations checked successfully (including zero declarations). |
| 1 | At least one definite missing, wrong-kind, unsafe-path, or unsupported source-extension problem. |
| 2 | Incomplete check: unsupported/malformed literal form, symlink, unchecked absolute system directory, I/O/limit/core failure. Incomplete takes precedence over exit 1. |

Use `--json` for deterministic, schema-versioned reports. Each row identifies its target, field, quoted value coordinates (1-based line:column; columns count UTF-16 code units), declared path, and status. Inactive target rows are explicitly marked. Reports do not contain absolute paths to the scanned manifest unless they are present in the declaration itself; paths outside the selected working directory are labeled `external-manifest-N/package.blood`. Review any report before sharing it: the declared paths and package names are still your project's data.

Example CI check for an existing checkout with the prebuilt NativeCheck core:

```bash
node /tools/blood-nativecheck/src/cli.mjs --scan-dir . --target linux --json > native-inputs.json
```

## Scope and limitations

- Understands ordinary literal `Package { ... }`, including `ffi: Ffi { ... }`, `ffi: .Some { value: Ffi { ... } }`, and `ffi: .None`. Within `Ffi`, understands legacy `common`, `linux`, `macos` and `windows` literal `Link` records, and `links: [Link { target: "linux", ... }]` (omitted target, OS family selectors or `apple`). Exact architecture-specific target selectors are unsupported and cause an incomplete check.
- Checks local relative `c_sources` as regular files and `include_dirs`/`lib_dirs` as directories. Conservative source extensions: .c, .m, .cc, .cp, .cpp, .cxx, .c++, .mm, .C, .S. Unknown extensions are called out, not treated as valid.
- Refuses traversal, absolute source paths and nonliteral paths; never follows a declared native-input symlink. Absolute include/library directories are explicitly **unchecked** because they may belong to a different target's system.
- Lexical subset is intentionally bounded. Standard quoted strings and line comments are recognized; native paths containing escaped characters, interpolation, wildcard syntax, driver flag/response-file characters, ASCII spaces, or Windows drive syntax are not interpreted. Complex expressions, raw/multiline strings and unknown FFI fields may make the check incomplete. This is not the compiler's full manifest grammar.
- Does not inspect headers for transitive includes, resolve link flags, libraries, frameworks, external symbols, archives or remote dependencies; does not validate ABI, compilation, security, target architectures, runtime behavior, or actual toolchain compatibility. A pass means only the selected declared local native paths satisfy the checks.
- The Node process reads manifests and performs bounded metadata lookups. The native Blood core handles literal manifest structure, FFI/Link extraction and path rules. It does not have a filesystem, network, process or FFI capability in its manifest. No project code or native input file contents are executed or read. Symlink checks are not a hostile concurrent-filesystem sandbox.

## Tests

```bash
bash scripts/build.sh
"$BLOOD_BIN" test --offline --engine native
node --test test/cli.test.mjs
bash scripts/compiler-fixture.sh
```

The last script creates an independent temporary synthetic package, verifies that the pinned compiler accepts its syntax but rejects the missing native source, checks that NativeCheck identifies the actual declared path and location, restores a test C file, then builds and runs the fixture. It does not access the original issue reporter's project or the user's other projects.

See [CONTRIBUTING](CONTRIBUTING.md), [SECURITY](SECURITY.md), [CHANGELOG](CHANGELOG.md), and [MIT license](LICENSE). Contributions are welcome, especially actual reproducible cases and independently verified compiler versions.
