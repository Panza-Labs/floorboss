// Every file a checked read opens is closed once, and only once (0.1.8 A5). A close that fails still lets go of the
// number on most systems, and the number can be handed straight to another file: a second close would then close that
// other file. Here the walk's stat fails, its close fails after letting go, and the working folder is moved away while
// the walk stands elsewhere, so both places that close the walk's file are reached.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT } from './fixtures/harness.mjs';

const PATHS = JSON.stringify(join(ROOT, 'lib', 'paths.mjs'));

test('a walk whose stat and close both fail, with the working folder moved meanwhile, closes its file once', () => {
  const code = `
    import fs, { mkdirSync, writeFileSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { join } from 'node:path';
    import { tmpdir } from 'node:os';
    const base = mkdtempSync(join(tmpdir(), 'fb-close-once-'));
    const H = join(base, 'home'); process.env.FLOORBOSS_HOME = H;
    const D = join(H, 'events', 'e', 'derived'); mkdirSync(D, { recursive: true });
    const f = join(D, 'x.json'); writeFileSync(f, '{"ok":1}');
    const C = join(base, 'cwd'); mkdirSync(C); process.chdir(C);
    const { readChecked } = await import(${PATHS});
    const o = { openSync: fs.openSync, fstatSync: fs.fstatSync, closeSync: fs.closeSync };
    let walkFd = null; const closes = new Map();
    fs.openSync = function (p, ...r) { const fd = o.openSync.call(this, p, ...r); if (p === 'x.json') walkFd = fd; return fd; };
    fs.fstatSync = function (fd, ...r) {
      if (fd === walkFd) { renameSync(C, C + '.moved'); throw Object.assign(new Error('probe EIO'), { code: 'EIO' }); }
      return o.fstatSync.call(this, fd, ...r);
    };
    fs.closeSync = function (fd) {
      closes.set(fd, (closes.get(fd) || 0) + 1);
      if (fd === walkFd && closes.get(fd) === 1) { o.closeSync.call(this, fd); throw Object.assign(new Error('probe close EIO'), { code: 'EIO' }); }
      return o.closeSync.call(this, fd);
    };
    syncBuiltinESMExports();
    let why = null; try { readChecked(f); why = 'read'; } catch (e) { why = e.message; }
    const walkCloses = closes.get(walkFd) || 0;
    Object.assign(fs, o); syncBuiltinESMExports();
    try { rmSync(base, { recursive: true, force: true }); } catch {}
    process.stdout.write(JSON.stringify({ why, walkFd, walkCloses }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout);
  assert.notEqual(o.walkFd, null, 'the walk opened the file');
  assert.notEqual(o.why, 'read', 'the read is refused');
  assert.equal(o.walkCloses, 1, "the walk's file is closed once");
});
