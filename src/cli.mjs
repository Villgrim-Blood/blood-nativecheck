import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const VERSION = '0.1.0-rc.1';
const MAX_BYTES = 250_000;
const MAX_TOKENS = 30_000;
const core = fileURLToPath(new URL('../build/nativecheck-core', import.meta.url));
const osTargets = ['linux','macos','windows','wasm','ios','maccatalyst','tvos','visionos','watchos','android'];
const appleTargets = ['macos','ios','maccatalyst','tvos','visionos','watchos'];
const host = ({ linux: 'linux', darwin: 'macos', win32: 'windows' })[process.platform];

function usage() {
  console.log(`Blood NativeCheck ${VERSION}
Offline native input preflight for explicit local package.blood manifests.

  node src/cli.mjs [--target linux|macos|windows|wasm|ios|maccatalyst|tvos|visionos|watchos|android|all] [--json] [package.blood ...]
  node src/cli.mjs --scan-dir DIR [--target all] [--json]

No source execution, package fetching, compiler invocation or project edits.
Exit 0: all selected declared local paths exist and match expected kind.
Exit 1: one or more definite path or file-kind problems.
Exit 2: incomplete/unsupported manifest or scanning error.`);
}

function options(args) {
  const out = { target: host, json: false, files: [], scan: null };
  for (let i = 0; i < args.length; ++i) {
    const a = args[i];
    if (a === '--help' || a === '-h') return { help: true };
    if (a === '--version') return { version: true };
    if (a === '--json') out.json = true;
    else if (a === '--target') {
      out.target = args[++i];
      if (![...osTargets, 'all'].includes(out.target)) throw Error('invalid --target');
    } else if (a === '--scan-dir') {
      if (out.scan !== null || !args[i + 1] || args[i + 1].startsWith('-')) throw Error('provide exactly one --scan-dir');
      out.scan = args[++i];
    } else if (a === '--') {
      out.files.push(...args.slice(i + 1));
      break;
    } else if (a.startsWith('-')) throw Error('unknown option: ' + a);
    else out.files.push(a);
  }
  if (out.scan !== null && out.files.length) throw Error('choose explicit manifests OR --scan-dir');
  if (!out.target) throw Error('use --target on this host');
  return out;
}

// A lexer only. All declaration/record/path interpretation lives in the Blood core.
// Quoted strings retain escapes rather than guessing how a compiler decodes them;
// if present in a native path, the core rejects them, never probing the filesystem.
function tokens(text) {
  let pos = 0, line = 1, col = 1;
  const out = [];
  function advance() {
    const ch = text[pos++];
    if (ch === '\n') { line++; col = 1; }
    else col++;
    return ch;
  }
  function add(kind, loc, value) {
    if (out.length >= MAX_TOKENS || /[\x00-\x1f\x7f]/u.test(value)) throw Error(loc + ': token limit or control character');
    out.push([kind, loc, value].join('\t'));
  }
  while (pos < text.length) {
    const ch = text[pos];
    if (/\s/u.test(ch)) { advance(); continue; }
    if (text.startsWith('//', pos)) {
      while (pos < text.length && text[pos] !== '\n') advance();
      continue;
    }
    const loc = `${line}:${col}`;
    if ('{}[]:,.'.includes(ch)) { add('P', loc, advance()); continue; }
    if (ch === '"') {
      advance();
      const start = pos;
      while (pos < text.length && text[pos] !== '"') {
        const c = advance();
        if (c === '\\') {
          if (pos >= text.length) throw Error(loc + ': dangling string escape');
          advance();
        } else if (c === '\n' || c === '\r') throw Error(loc + ': multiline strings unsupported');
      }
      if (pos >= text.length) throw Error(loc + ': unterminated string');
      const value = text.slice(start, pos);
      advance();
      add('S', loc, value);
      continue;
    }
    if (/[A-Za-z0-9_+\-]/u.test(ch)) {
      const start = pos;
      while (pos < text.length && /[A-Za-z0-9_+\-]/u.test(text[pos])) advance();
      add('W', loc, text.slice(start, pos));
      continue;
    }
    throw Error(loc + ': unsupported manifest token');
  }
  return out.join('\n') + (out.length ? '\n' : '') + 'END\n';
}

function readManifest(file) {
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink()) throw Error('manifest is not a regular file');
  // Check again after opening, cap reads, and do not follow the final symlink.
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > MAX_BYTES) throw Error('manifest is not a regular file or exceeds 250 KB');
    const b = Buffer.alloc(MAX_BYTES + 1);
    let offset = 0;
    while (offset < b.length) {
      const n = fs.readSync(fd, b, offset, b.length - offset, null);
      if (n === 0) break;
      offset += n;
    }
    if (offset > MAX_BYTES) throw Error('manifest exceeds 250 KB');
    return new TextDecoder('utf-8', { fatal: true }).decode(b.subarray(0, offset));
  } finally { fs.closeSync(fd); }
}

function classify(root, rel, kind) {
  // Independent boundary check as defense in depth; never resolve paths outside root.
  if (!rel || rel.startsWith('/') || /[\\:\x00-\x1f\x7f]/u.test(rel) || rel.split('/').some(x => !x || x === '..')) return 'unsafe-path';
  const segments = rel.split('/');
  let p = root;
  for (let i = 0; i < segments.length; i++) {
    p = path.join(p, segments[i]);
    let st;
    try { st = fs.lstatSync(p); }
    catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? 'missing' : 'unchecked-stat-error'; }
    if (st.isSymbolicLink()) return 'unchecked-symlink';
    if (i !== segments.length - 1 && !st.isDirectory()) return 'wrong-kind';
    if (i === segments.length - 1) return (kind === 'c_sources' ? st.isFile() : st.isDirectory()) ? 'ok' : 'wrong-kind';
  }
  return 'unchecked-stat-error';
}

function parseResult(output) {
  const lines = output.trimEnd().split('\n');
  const header = lines.shift()?.split('\t');
  if (!header || header.length !== 2 || header[0] !== 'PACKAGE' || !header[1]) throw Error('unexpected native core response');
  const rows = lines.map(l => {
    const [section, kind, coord, rel, status, ...extra] = l.split('\t');
    if (extra.length || !['common', 'apple', ...osTargets].includes(section) ||
        !['c_sources', 'include_dirs', 'lib_dirs'].includes(kind) || !/^\d+:\d+$/.test(coord ?? '') ||
        typeof rel !== 'string' || !['candidate', 'unsafe-path', 'unchecked-absolute-directory', 'unsupported-extension'].includes(status)) {
      throw Error('unexpected native core row');
    }
    return { section, field: kind, at: coord, path: rel, status };
  });
  return { package: header[1], rows };
}
function inspect(file, label, target) {
  try {
    if (path.basename(file) !== 'package.blood') throw Error('expected a package.blood file');
    const input = tokens(readManifest(file));
    const result = spawnSync(core, [], { input, encoding: 'utf8', timeout: 12_000, maxBuffer: 4_000_000, windowsHide: true });
    if (result.error || result.signal) throw Error('native core unavailable, interrupted or timed out; run scripts/build.sh');
    if (result.status !== 0) throw Error(result.status === 2 ? 'unsupported or malformed literal manifest (preflight incomplete)' : 'native core failed');
    const parsed = parseResult(result.stdout);
    const root = fs.realpathSync(path.dirname(file));
    for (const row of parsed.rows) {
      if (target !== 'all' && row.section !== 'common' && row.section !== target && !(row.section === 'apple' && appleTargets.includes(target))) row.status = 'inactive-target';
      else if (row.status === 'candidate') row.status = classify(root, row.path, row.field);
    }
    return { manifest: label, ...parsed };
  } catch (e) {
    // Node I/O errors may contain absolute paths; keep reports safe to share by
    // reporting code only. Lexer diagnostics and the bounded tool's own errors
    // are useful and intentionally retained.
    return { manifest: label, error: e.code ? 'manifest I/O error: ' + e.code : String(e.message).slice(0, 500), rows: [] };
  }
}

function discover(root) {
  const files = [];
  const skip = new Set(['node_modules', 'build', 'target', 'dist', 'vendor-cache']);
  let count = 0;
  function visit(dir, depth) {
    if (depth > 16) throw Error('scan depth exceeds 16; pass explicit manifests');
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (++count > 30_000 || files.length >= 500) throw Error('scan limit exceeded; pass explicit manifests');
      if (entry.isSymbolicLink() || entry.name.startsWith('.') || skip.has(entry.name)) continue;
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(p, depth + 1);
      else if (entry.isFile() && entry.name === 'package.blood') files.push(p);
    }
  }
  if (fs.lstatSync(root).isSymbolicLink()) throw Error('scan root must not be a symlink');
  visit(root, 0);
  if (!files.length) throw Error('no package.blood files found');
  return files;
}

function main() {
  let opts;
  try { opts = options(process.argv.slice(2)); }
  catch (e) { console.error(e.message); return 2; }
  if (opts.help) { usage(); return 0; }
  if (opts.version) { console.log(VERSION); return 0; }
  const scanRoot = opts.scan !== null ? path.resolve(opts.scan) : null;
  let files;
  try { files = scanRoot ? discover(scanRoot) : (opts.files.length ? opts.files.map(x => path.resolve(x)) : [path.resolve('package.blood')]); }
  catch (e) {
    const error = e.code ? 'scan I/O error: ' + e.code : e.message;
    if (opts.json) console.log(JSON.stringify({ schema: 1, target: opts.target, error, exit: 2 }, null, 2));
    else console.error(error);
    return 2;
  }
  if (files.length > 500) { console.error('manifest limit exceeded'); return 2; }
  files = [...new Set(files)];
  const manifests = files.map((file, i) => {
    const rel = path.relative(scanRoot ?? process.cwd(), file);
    const label = rel.startsWith('..' + path.sep) || path.isAbsolute(rel) ? `external-manifest-${i + 1}/package.blood` : rel.split(path.sep).join('/');
    return inspect(file, label, opts.target);
  });
  const rows = manifests.flatMap(m => m.rows);
  const summary = { manifests: manifests.length, declared: rows.length, ok: 0, inactive: 0, problems: 0, incomplete: manifests.filter(m => m.error).length };
  for (const r of rows) {
    if (r.status === 'ok') summary.ok++;
    else if (r.status === 'inactive-target') summary.inactive++;
    else if (r.status.startsWith('unchecked-')) summary.incomplete++;
    else summary.problems++;
  }
  const exit = summary.incomplete ? 2 : summary.problems ? 1 : 0;
  if (opts.json) console.log(JSON.stringify({ schema: 1, version: VERSION, target: opts.target, scope: 'literal local native paths only', manifests, summary, exit }, null, 2));
  else {
    for (const m of manifests) {
      if (m.error) console.log(`${JSON.stringify(m.manifest)}: INCOMPLETE — ${m.error}`);
      for (const r of m.rows) {
        if (r.status === 'inactive-target') continue;
        console.log(`${JSON.stringify(m.manifest)}:${r.at} [${JSON.stringify(m.package)} / ${r.section}.${r.field}] ${r.status}: ${JSON.stringify(r.path)}`);
      }
    }
    console.log(`NativeCheck: ${summary.ok} valid, ${summary.problems} problems, ${summary.incomplete} incomplete, ${summary.inactive} inactive; ${summary.manifests} manifest(s); target=${opts.target}.`);
    console.log('Local literal input paths only; compiler/linker/archives/system libraries are not verified.');
  }
  return exit;
}
process.exitCode = main();
