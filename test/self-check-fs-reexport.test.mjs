// `npm run self-check` holds every file call to the synchronous ones (a checked read stands in other folders while it
// runs). A file that passes node:fs on (export … from 'node:fs') hands another file the callback and promise calls
// without either importing them from node:fs: the check must fail on each such pass-on (0.1.8 A5, R3), and still
// hold on one that passes on only Sync calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep, dirname } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
function withCopy(text, fn) {
  const top = mkdtempSync(join(tmpdir(), 'fb-selfcheck-fs-'));
  try {
    const dir = join(top, 'floorboss');
    cpSync(ROOT, dir, { recursive: true, filter: (src) => !['.git', 'test', 'node_modules', 'docs'].includes(relative(ROOT, src).split(sep)[0]) });
    mkdirSync(join(dir, 'test'));
    writeFileSync(join(dir, 'lib', 'extra.mjs'), text);
    const r = spawnSync(process.execPath, [join(dir, 'scripts/self-check.mjs'), '--static'], { encoding: 'utf8', cwd: dir });
    fn({ code: r.status, failed: r.stdout.split('\n').filter((l) => l.startsWith('FAIL')), out: r.stdout + r.stderr });
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
}
const SYNC_LINE = /every file call is synchronous/;
const PASS_ONS = {
  'a callback call passed on by name': "export { readFile } from 'node:fs';\n",
  'a callback call passed on under another name': "export { readFile as readIt, statSync } from 'node:fs';\n",
  'the whole module passed on': "export * from 'node:fs';\n",
  'the whole module passed on as a namespace': "export * as fs from 'node:fs';\n",
  'the module itself passed on (its default)': "export { default as fs } from 'node:fs';\n",
  'the promise calls passed on': "export * from 'node:fs/promises';\n",
  'a pass-on written without the node: prefix': "export {readFile} from 'fs';\n"
};
for (const [name, text] of Object.entries(PASS_ONS))
  test(`self-check fails on: ${name}`, () => {
    withCopy(text, (r) => {
      assert.equal(r.code, 1, `the check still held:\n${r.out}`);
      assert.ok(r.failed.some((l) => SYNC_LINE.test(l)), r.out);
    });
  });

test('self-check still holds on a pass-on of Sync calls and constants only', () => {
  withCopy("export { readFileSync, statSync as st, constants } from 'node:fs';\n", (r) => {
    assert.ok(!r.failed.some((l) => SYNC_LINE.test(l)), r.out);
  });
});
