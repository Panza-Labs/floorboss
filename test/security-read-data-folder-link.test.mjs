// floorboss's data folder itself a link into a key place (0.1.8 A5, B2): every file read inside the data folder skips
// the key-place check (the data folder is floorboss's own), so with ~/.floorboss a link to ~/.ssh a read of a file
// floorboss builds the path of read a file in the keys folder. A data folder whose real place is a key place is
// refused for reads; one in an ordinary folder, reached through a link or not, reads as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, symlinkSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './fixtures/harness.mjs';

const PATHS = JSON.stringify(join(ROOT, 'lib', 'paths.mjs'));
// The data folder at <base>/fbhome, a link to <base>/<target>, which holds events/e/derived/x.json. Returns what the
// read gave, or why it was refused.
function readThrough(target) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'fb-datalink-')));
  try {
    const T = join(base, target);
    mkdirSync(join(T, 'events', 'e', 'derived'), { recursive: true });
    writeFileSync(join(T, 'events', 'e', 'derived', 'x.json'), '{"key":"PRIVATE"}');
    const H = join(base, 'fbhome');
    symlinkSync(T, H);
    const code = `
      const { readChecked } = await import(${PATHS});
      let out; try { out = readChecked(${JSON.stringify(join(H, 'events', 'e', 'derived', 'x.json'))}); } catch (e) { out = 'refused: ' + e.message; }
      process.stdout.write(JSON.stringify(out));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', cwd: base, env: { ...process.env, FLOORBOSS_HOME: H } });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

test('a data folder that is a link into a keys folder: reads inside it are refused', () => {
  for (const t of ['.ssh', '.aws', '.gnupg']) {
    const out = readThrough(t);
    assert.match(out, /^refused: .*keys/, `${t}: ${out}`);
  }
});

test('a data folder that is a link into an ordinary folder reads as before', () => {
  assert.equal(readThrough('floorboss-data'), '{"key":"PRIVATE"}');
});
