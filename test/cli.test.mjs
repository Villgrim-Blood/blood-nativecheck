import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const simple = 'Package { name: "demo", entry: "demo.main" }';
const packageWith = (ffi) => `Package {
  name: "demo"
  entry: "demo.main"
  ffi: ${ffi}
}`;
const wrap = (link) => packageWith(` .Some { value: Ffi { common: Link { ${link} } } }`);
const direct = (link) => packageWith(` Ffi { common: Link { ${link} } }`);

function fixture(t, text, files = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nativecheck-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'package.blood'), text);
  for (const f of files) {
    const p = path.join(dir, f);
    if (f.endsWith('/')) fs.mkdirSync(p, { recursive: true });
    else { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, ''); }
  }
  return dir;
}
function run(dir, args = []) {
  const r = spawnSync(process.execPath, [cli, '--json', ...args], { cwd: dir, encoding: 'utf8', timeout: 15_000 });
  assert.ifError(r.error);
  assert.equal(r.signal, null);
  assert.equal(r.stderr, '');
  const data = JSON.parse(r.stdout);
  assert.equal(data.exit, r.status);
  return data;
}
const rows = r => r.manifests.flatMap(m => m.rows);

test('no ffi is a scoped clean pass', t => {
  const d = fixture(t, simple);
  const r = run(d); assert.equal(r.exit, 0); assert.equal(r.summary.declared, 0);
});
test('issue #14397: identifies the missing source and file coordinates', t => {
  const d = fixture(t, wrap('c_sources: ["vendor/absent.c"]'));
  const r = run(d);
  assert.equal(r.exit, 1);
  const [row] = rows(r);
  assert.equal(row.status, 'missing'); assert.equal(row.path, 'vendor/absent.c');
  assert.equal(row.field, 'c_sources'); assert.equal(row.section, 'common'); assert.match(row.at, /^4:\d+$/);
  assert.equal(r.manifests[0].package, 'demo');
});
test('known file is accepted including empty C stub', t => {
  const d = fixture(t, wrap('c_sources: ["native/main.c"]'), ['native/main.c']);
  assert.equal(run(d).exit, 0);
});
test('direct Ffi record accepted', t => {
  const d = fixture(t, direct('c_sources: ["native/p.c"]'), ['native/p.c']);
  assert.equal(run(d).summary.ok, 1);
});
test('literal .None ffi is recognized', t => {
  const d = fixture(t, packageWith('.None'));
  assert.equal(run(d).exit, 0);
});
test('target filtering common plus linux, avoids falsely requiring macOS/Windows', t => {
  const d = fixture(t, packageWith(`Ffi {
  common: Link { c_sources: ["common.c"] }
  linux: Link { c_sources: ["linux.c"] }
  macos: Link { c_sources: ["mac.m"] }
  windows: Link { c_sources: ["win.c"] }
}`), ['common.c', 'linux.c']);
  const r = run(d, ['--target', 'linux']); assert.equal(r.exit, 0);
  assert.equal(r.summary.ok, 2); assert.equal(r.summary.inactive, 2);
  const all = run(d, ['--target', 'all']); assert.equal(all.exit, 1);
  assert.equal(all.summary.problems, 2);
});
test('nonmatching platform is explicitly inactive even for unsafe path', t => {
  const d = fixture(t, packageWith('Ffi { windows: Link { c_sources: ["../secret.c"] } }'));
  const r = run(d, ['--target', 'linux']);
  assert.equal(r.exit, 0); assert.equal(rows(r)[0].status, 'inactive-target');
});
test('explicit target selection works on Linux host', t => {
  const d = fixture(t, packageWith('Ffi { macos: Link { c_sources: ["mac.m"] }, linux: Link { c_sources: ["linux.c"] } }'), ['mac.m']);
  const r = run(d, ['--target', 'macos']); assert.equal(r.exit, 0); assert.equal(r.summary.inactive, 1);
});
test('include and library directories must be directories', t => {
  const d = fixture(t, direct('include_dirs: ["include"], lib_dirs: ["lib"]'), ['include/', 'lib']);
  const r = run(d); assert.equal(r.exit, 1); assert.deepEqual(rows(r).map(r => r.status), ['ok','wrong-kind']);
});
test('directory named like source is not accepted', t => {
  const d = fixture(t, direct('c_sources: ["native/thing.c"]'), ['native/thing.c/']);
  assert.equal(rows(run(d))[0].status, 'wrong-kind');
});
test('wrong parent kind is reported', t => {
  const d = fixture(t, direct('c_sources: ["native/thing.c"]'), ['native']);
  assert.equal(rows(run(d))[0].status, 'wrong-kind');
});
test('issue #4313 rejects resource files conservatively', t => {
  const d = fixture(t, direct('c_sources: ["native/app.rc"]'), ['native/app.rc']);
  const r = run(d); assert.equal(r.exit, 1); assert.equal(rows(r)[0].status, 'unsupported-extension');
});
test('never traverses package parent, absolute source or Windows drive', t => {
  const d = fixture(t, direct('c_sources: ["../private.c", "/etc/passwd.c", "C:/users/test.c"]'));
  const r = run(d);
  assert.equal(r.exit, 1); assert.deepEqual(rows(r).map(x => x.status), ['unsafe-path','unsafe-path','unsafe-path']);
});
test('absolute system include is clearly incomplete, not a bogus missing error', t => {
  const d = fixture(t, direct('include_dirs: ["/usr/include"]'));
  const r = run(d); assert.equal(r.exit, 2); assert.equal(rows(r)[0].status, 'unchecked-absolute-directory');
});
test('symlink file and directory are not followed', t => {
  const d = fixture(t, direct('c_sources: ["alias.c", "aliasdir/x.c"]'), ['real.c', 'real/x.c']);
  fs.symlinkSync('real.c', path.join(d, 'alias.c'));
  fs.symlinkSync('real', path.join(d, 'aliasdir'));
  const r = run(d); assert.equal(r.exit, 2);
  assert.deepEqual(rows(r).map(x => x.status), ['unchecked-symlink','unchecked-symlink']);
});
test('symbolic manifest is rejected', t => {
  const d = fixture(t, simple);
  fs.renameSync(path.join(d,'package.blood'),path.join(d,'real.blood'));
  fs.symlinkSync('real.blood',path.join(d,'package.blood'));
  assert.equal(run(d).exit, 2);
});
test('comments and strings resembling Ffi are not declarations', t => {
  const d = fixture(t, 'Package { name: "demo", entry: "c_sources: [text]" // ffi: Ffi { common: Link { c_sources: ["fake.c"] } }\n}');
  assert.equal(run(d).summary.declared, 0);
});
test('unicode in declared paths preserved; ASCII space reported as unsafe', t => {
  const d = fixture(t, direct('c_sources: ["native/é.c", "native/é space.c"]'), ['native/é.c','native/é space.c']);
  const r = run(d); assert.equal(r.exit, 1); assert.equal(rows(r)[0].path, 'native/é.c');
  assert.deepEqual(rows(r).map(x => x.status), ['ok','unsafe-path']);
});
test('escaped or interpolated path is definitely not probed', t => {
  const d = fixture(t, direct('c_sources: ["a\\\\b.c", "$root/x.c"]'));
  assert.deepEqual(rows(run(d)).map(x => x.status), ['unsafe-path','unsafe-path']);
});
test('duplicate native fields fail closed', t => {
  const d = fixture(t, direct('c_sources: [], c_sources: ["lost.c"]'));
  const r = run(d); assert.equal(r.exit, 2); assert.match(r.manifests[0].error, /unsupported or malformed/);
});
test('unknown Ffi shape fails closed rather than claiming all paths checked', t => {
  const d = fixture(t, packageWith('Ffi { new_platform: Link { c_sources: ["missing.c"] } }'));
  assert.equal(run(d).exit, 2);
});
test('manifest expression and raw string unsupported', t => {
  const d = fixture(t, direct('c_sources: ["x.c"] + other'));
  assert.equal(run(d).exit, 2);
});
test('bad nesting and unterminated string refused', t => {
  const d = fixture(t, 'Package { name: "demo", ffi: Ffi { common: Link { c_sources: ["a.c" } } }');
  assert.equal(run(d).exit, 2);
  fs.writeFileSync(path.join(d, 'package.blood'), 'Package { name: "broken }');
  assert.equal(run(d).exit, 2);
});
test('newline separates record fields and path items', t => {
  const d = fixture(t, direct('c_sources: [\n "one.c"\n "two.c"\n ]'), ['one.c', 'two.c']);
  assert.equal(run(d).summary.ok, 2);
});
test('strict literal syntax refuses fields without separators', t => {
  const d = fixture(t, 'Package { name: "demo" entry: "demo.main" }');
  assert.equal(run(d).exit, 2);
});
test('bounded manifest size and invalid UTF-8 fail closed', t => {
  const d = fixture(t, ' '.repeat(250001));
  assert.equal(run(d).exit, 2);
  fs.writeFileSync(path.join(d, 'package.blood'), Buffer.from([0xff, 0xfe]));
  assert.equal(run(d).exit, 2);
});
test('multiple packages resolve paths relative to their own manifest', t => {
  const d = fixture(t, simple, ['p1/x.c']);
  for (const p of ['p1','p2']) { fs.mkdirSync(path.join(d,p),{recursive:true}); fs.writeFileSync(path.join(d,p,'package.blood'), direct('c_sources: ["x.c"]')); }
  const r = run(d, ['p1/package.blood','p2/package.blood']);
  assert.equal(r.exit, 1); assert.deepEqual(rows(r).map(x => x.status), ['ok','missing']);
});
test('scan-dir finds local nested package and skips symlinks/hidden dirs', t => {
  const d = fixture(t, simple, ['sub/x.c','.hidden/marker']);
  fs.writeFileSync(path.join(d,'sub','package.blood'), direct('c_sources: ["x.c"]'));
  fs.writeFileSync(path.join(d,'.hidden','package.blood'), 'bad');
  fs.symlinkSync('.hidden', path.join(d,'alias'));
  const r = run(d, ['--scan-dir','.']);
  assert.equal(r.exit,0); assert.equal(r.summary.manifests,2);
});
test('scan-dir empty result is incomplete', t => {
  const d = fixture(t, simple); fs.unlinkSync(path.join(d,'package.blood'));
  assert.equal(run(d,['--scan-dir','.']).exit,2);
});
test('external path in JSON report is not absolute', t => {
  const d = fixture(t, direct('c_sources: ["missing.c"]'));
  const r = run(os.tmpdir(), [path.join(d,'package.blood')]);
  assert.equal(r.exit,1); assert.ok(!path.isAbsolute(r.manifests[0].manifest));
  assert.ok(!JSON.stringify(r).includes(d));
});
test('incomplete beats definite missing in aggregate exit code', t => {
  const d = fixture(t, direct('c_sources: ["missing.c"], include_dirs: ["/usr/include"]'));
  const r = run(d); assert.equal(r.exit, 2); assert.equal(r.summary.problems,1); assert.equal(r.summary.incomplete,1);
});

test('Ffi.links supports omitted selector, OS family and Apple selector', t => {
  const d = fixture(t, packageWith(`Ffi { links: [
    Link { c_sources: ["common.c"] }
    Link { target: "linux", c_sources: ["linux.c"] }
    Link { target: "apple", c_sources: ["apple.m"] }
    Link { target: "wasm", c_sources: ["wasm.c"] }
  ] }`), ['common.c','apple.m']);
  const r = run(d,['--target','ios']);
  assert.equal(r.exit,0); assert.equal(r.summary.ok,2); assert.equal(r.summary.inactive,2);
  assert.equal(run(d,['--target','all']).summary.problems,2);
});
test('architecture-specific links are incomplete rather than guessed', t => {
  const d = fixture(t, packageWith('Ffi { links: [Link { target: "linux-x64", c_sources: ["x.c"] }] }'));
  assert.equal(run(d).exit,2);
});
test('target field is invalid inside legacy per-OS section', t => {
  const d = fixture(t, packageWith('Ffi { linux: Link { target: "windows", c_sources: ["x.c"] } }'));
  assert.equal(run(d).exit,2);
});
test('compiler-driver flag-like paths are refused before metadata lookup', t => {
  const d = fixture(t, direct('c_sources: ["-x.c", "@list.c", "a,b.c"]'), ['-x.c','@list.c','a,b.c']);
  assert.deepEqual(rows(run(d)).map(x => x.status), ['unsafe-path','unsafe-path','unsafe-path']);
});
