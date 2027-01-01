# Contributing

Please open an issue with the smallest **synthetic** manifest that demonstrates a diagnostic problem, your NativeCheck and Blood versions, operating system, selected target, and output. Do not paste credentials, proprietary source, or private project paths. Include what the real Blood compiler says when applicable.

Run `bash scripts/build.sh`, `"$BLOOD_BIN" test --offline --engine native`, `node --test test/cli.test.mjs`, and `bash scripts/compiler-fixture.sh` for both supported compilers before requesting review. Add a regression test and update the documented grammar/scope when behavior changes. Keep the core native Blood, the transport dependency-free, and CI actions/release artifacts pinned. Do not add automatic network activity, project execution, dependency resolution or file mutation to preflight.

Contributions are accepted under the repository's MIT license.
