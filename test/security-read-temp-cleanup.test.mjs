// The temp folders floorboss makes are gone when it is done (0.1.8 A5, R2): the empty folder a read steps into when it
// can't go back to the working folder (floorboss-nowhere-*, lib/paths.mjs toNowhere) is removed when the process ends,
// and the read-walk tests leave no folder of theirs (fb-restore-*) or floorboss's behind. Only that empty folder is
// removed: one that has something in it, or another folder put at its name, is left as it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './fixtures/harness.mjs';

const PATHS = JSON.stringify(join(ROOT, 'lib', 'paths.mjs'));
// A child whose working folder is renamed away during a read: it ends in floorboss's empty folder. then: code run in
// that folder before the process ends. Returns where it stood.
function lost(then = '') {
  const T = realpathSync(mkdtempSync(join(tmpdir(), 'fb-cleanup-')));
  const code = `
    import fs, { mkdirSync, writeFileSync, renameSync, rmSync, chmodSync } from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { join } from 'node:path';
    const base = ${JSON.stringify(T)};
    const H = join(base, 'home'); process.env.FLOORBOSS_HOME = H;
    const D = join(H, 'events', 'e', 'derived'); mkdirSync(D, { recursive: true });
    const f = join(D, 'x.json'); writeFileSync(f, '{"ok":1}');
    const C = join(base, 'cwd'); mkdirSync(C); process.chdir(C);
    const { readChecked } = await import(${PATHS});
    const orig = fs.lstatSync; let done = false;
    fs.lstatSync = function (p, ...r) { if (!done && p === 'derived') { done = true; renameSync(C, C + '.moved'); } return orig.call(this, p, ...r); };
    syncBuiltinESMExports();
    let why = null; try { readChecked(f); why = 'read'; } catch (e) { why = e.message; }
    fs.lstatSync = orig; syncBuiltinESMExports();
    const here = process.cwd();
    ${then}
    process.stdout.write(JSON.stringify({ why, here }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: { ...process.env, TMPDIR: T } });
  assert.equal(r.status, 0, r.stderr);
  return { T, ...JSON.parse(r.stdout) };
}
const nowhere = (T) => readdirSync(T).filter((n) => n.startsWith('floorboss-nowhere-'));

test("floorboss's empty folder is removed when the process ends", () => {
  const o = lost();
  try {
    assert.match(o.why, /was removed while it read a file/);
    assert.ok(o.here.includes('floorboss-nowhere-'), o.here);
    assert.equal(existsSync(o.here), false, 'the folder is gone');
    assert.deepEqual(nowhere(o.T), []);
  } finally {
    rmSync(o.T, { recursive: true, force: true });
  }
});

test('the empty folder is left as it is once something is in it, or another folder is at its name', () => {
  // Something put in it (made writable first: floorboss makes it so nobody can).
  const a = lost(`chmodSync(here, 0o700); writeFileSync(join(here, 'kept.txt'), 'x');`);
  // Another folder at its name.
  const b = lost(`chmodSync(here, 0o700); renameSync(here, here + '.was'); mkdirSync(here);`);
  try {
    assert.ok(existsSync(join(a.here, 'kept.txt')), 'a folder with something in it is not removed');
    assert.ok(existsSync(b.here), 'another folder at its name is not removed');
  } finally {
    for (const o of [a, b]) rmSync(o.T, { recursive: true, force: true });
  }
});

test('the read-walk tests leave no temp folder of theirs or of floorboss behind', () => {
  const T = realpathSync(mkdtempSync(join(tmpdir(), 'fb-cleanup-')));
  try {
    // The spec reporter named: Node 22 prints TAP by default when its output isn't a terminal, and Node 25 prints spec.
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=spec', join(ROOT, 'test', 'read-walk-cwd-restore.test.mjs')], {
      encoding: 'utf8',
      cwd: ROOT,
      // Its own run, not a part of this one (the test runner's marker for its children taken off).
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT')), TMPDIR: T }
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /ℹ pass 2\b/, 'both of its tests ran');
    assert.deepEqual(readdirSync(T).filter((n) => /^(fb-restore-|floorboss-nowhere-)/.test(n)), []);
  } finally {
    rmSync(T, { recursive: true, force: true });
  }
});
