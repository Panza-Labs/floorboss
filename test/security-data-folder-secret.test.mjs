// A data folder that holds key folders (audit run 12, low): every key-place check skipped files inside the data folder
// (sensitiveKind, notSensitive, readChecked tested only the data folder's own place). With FLOORBOSS_HOME set to the home
// folder, or to a link to ~/.config or ~/.claude, a --body-file or a readChecked(allowedPath(...)) read ~/.ssh/id_rsa,
// ~/.config/gh/hosts.yml or ~/.claude/.credentials.json. A file in the data folder is now tested by its full real path
// for keys (SECRET); config (CONFIG) still doesn't count there, and every file floorboss keeps there still reads.
// Every file here is a dummy under the test's own temp home (test/fixtures/isolated-home.mjs), never the real one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, symlinkSync, mkdtempSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { ROOT } from './fixtures/harness.mjs';

const ISO = process.env.FLOORBOSS_ISOLATED_HOME;
assert.ok(ISO && ISO.includes('fb-test-home-'), 'runs only under the isolated test home');
const LIB = (f) => JSON.stringify(join(ROOT, 'lib', f));

// A fresh fake user home under the isolated test home.
const fakeHome = () => realpathSync(mkdtempSync(join(ISO, 'u-')));
const put = (p, text = 'DUMMY-NOT-A-SECRET\n') => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
};

// For each path, what readChecked(allowedPath(p)), parseArgs --body-file and sensitiveKind gave, in a child process
// with the env given (HOME is the fake home; FLOORBOSS_HOME as given, or unset with null).
function probe(paths, { HOME, FLOORBOSS_HOME, cwd = HOME, codex = false }) {
  const code = `
    const { readChecked, allowedPath, sensitiveKind, home } = await import(${LIB('paths.mjs')});
    const { parseArgs } = await import(${LIB('args.mjs')});
    const paths = ${JSON.stringify(paths)};
    const res = (f) => { try { return f(); } catch (e) { return 'refused: ' + e.message; } };
    const out = { home: home(), files: {} };
    for (const p of paths)
      out.files[p] = {
        read: res(() => readChecked(allowedPath(p))),
        body: res(() => parseArgs(['x', '--body-file', p]).opts.body),
        kind: sensitiveKind(p)
      };
    process.stdout.write(JSON.stringify(out));`;
  const env = { ...process.env, HOME, USERPROFILE: HOME, CLAUDE_CONFIG_DIR: join(HOME, '.claude') };
  if (FLOORBOSS_HOME === null) delete env.FLOORBOSS_HOME;
  else env.FLOORBOSS_HOME = FLOORBOSS_HOME;
  if (codex) {
    env.CODEX_SESSION_ID = 'test-session';
    delete env.CLAUDECODE;
  }
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', cwd, env });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

const refused = (out, p) => {
  const f = out.files[p];
  assert.match(f.read, /^refused: .*keys/, `readChecked ${p}: ${f.read}`);
  assert.match(f.body, /^refused: .*keys/, `--body-file ${p}: ${f.body}`);
  assert.equal(f.kind, 'secret', `sensitiveKind ${p}`);
};

test('data folder = the home folder: ~/.ssh/id_rsa and ~/.aws/credentials are refused', () => {
  const H = fakeHome();
  const keys = [join(H, '.ssh', 'id_rsa'), join(H, '.aws', 'credentials'), join(H, '.config', 'gh', 'hosts.yml'), join(H, '.claude', '.credentials.json')];
  for (const k of keys) put(k);
  const out = probe(keys, { HOME: H, FLOORBOSS_HOME: H });
  for (const k of keys) refused(out, k);
});

test('data folder = a link to ~/.config: gh/hosts.yml is refused', () => {
  const H = fakeHome();
  put(join(H, '.config', 'gh', 'hosts.yml'));
  const L = join(H, 'fb-link');
  symlinkSync(join(H, '.config'), L);
  const p = join(L, 'gh', 'hosts.yml');
  refused(probe([p], { HOME: H, FLOORBOSS_HOME: L }), p);
});

test('data folder = a link to ~/.claude: .credentials.json is refused', () => {
  const H = fakeHome();
  put(join(H, '.claude', '.credentials.json'));
  const L = join(H, 'fb-link');
  symlinkSync(join(H, '.claude'), L);
  const p = join(L, '.credentials.json');
  refused(probe([p], { HOME: H, FLOORBOSS_HOME: L }), p);
});

// The files floorboss itself keeps in its data folder (lib/ and skills/ writers), each with a dummy body.
const DATA_FILES = [
  'config.json',
  'active.json',
  'onboarding.json',
  'todo.json',
  'contacts.json',
  'contact-list.json',
  'crm-log-window.json',
  'crm-owner-reading.json',
  'crm-owner-question.json',
  'followups-installed.json',
  'recipe-seen.json',
  'reach-seen.json',
  'ran-sessions.json',
  'session-event.json',
  'test-pending.json',
  'browser-send.json',
  'lock.json',
  'daily-task-setup.txt',
  'today.html',
  '.private/x.json',
  'work/x.json',
  'work/drafts/c1-t1.json',
  'context/me/0-profile.json',
  'context/me/voice/notes.md',
  'autosend/config.json',
  'routines/r.json',
  'routine-runs/r.json',
  'unattended/u.json',
  'released/r.json',
  'events/acme-summit/event.json',
  'events/acme-summit/ledger.jsonl',
  'events/acme-summit/picks.jsonl',
  'events/acme-summit/inventory.json',
  'events/acme-summit/resolved.json',
  'events/acme-summit/format.json',
  'events/acme-summit/readdress.txt',
  'events/acme-summit/drafts/0123456789abcdef01234567.json',
  'events/acme-summit/drafts-runs/r.json',
  'events/acme-summit/derived/mapping-crm.json',
  'events/acme-summit/derived/mapping-crm.md',
  'events/acme-summit/derived/pending-reading.json',
  'events/acme-summit/derived/who-to-meet.json',
  'events/acme-summit/inputs/attendees.csv',
  'events/acme-summit/inputs/crm.csv',
  'events/acme-summit/inputs/crm-records.json',
  'events/acme-summit/inputs/dnc.txt',
  'events/acme-summit/inputs/accounts.csv',
  'events/acme-summit/inputs/mail-history.json',
  'events/acme-summit/companies/acme.md',
  'events/acme-summit/companies/acme.json',
  'events/acme-summit/companies/acme-news-2026-11-25.json',
  'events/acme-summit/profiles/c1.md',
  'events/acme-summit/profiles/c1.json',
  'events/acme-summit/sources/abc.json',
  'events/acme-summit/work/tool-error.txt',
  'events/acme-summit/work/step.json'
];
function readsAll(dataDir, env) {
  const paths = DATA_FILES.map((f) => join(dataDir, f));
  for (const p of paths) put(p, `{"dummy":${JSON.stringify(p)}}`);
  const out = probe(paths, env);
  assert.equal(realpathSync(out.home), realpathSync(dataDir), 'the data folder is the one expected');
  for (const p of paths) {
    const f = out.files[p];
    assert.equal(f.read, `{"dummy":${JSON.stringify(p)}}`, `readChecked ${p}`);
    assert.equal(f.body, f.read, `--body-file ${p}`);
    assert.equal(f.kind, null, `sensitiveKind ${p}`);
  }
}

test('every file floorboss keeps reads in the default data folder (~/.floorboss)', () => {
  const H = fakeHome();
  readsAll(join(H, '.floorboss'), { HOME: H, FLOORBOSS_HOME: null });
});

test('every file floorboss keeps reads in the Codex project data folder (<project>/floorboss)', () => {
  const H = fakeHome();
  const proj = join(H, 'code', 'proj');
  mkdirSync(join(proj, '.git'), { recursive: true });
  mkdirSync(join(proj, 'floorboss'), { recursive: true });
  readsAll(join(proj, 'floorboss'), { HOME: H, FLOORBOSS_HOME: null, cwd: proj, codex: true });
});

test('every file floorboss keeps reads in a data folder under a config folder (~/.config/floorboss)', () => {
  const H = fakeHome();
  readsAll(join(H, '.config', 'floorboss'), { HOME: H, FLOORBOSS_HOME: join(H, '.config', 'floorboss') });
});

test('every file floorboss keeps reads in a data folder that is the home folder, and in a link to ~/.claude', () => {
  const H = fakeHome();
  readsAll(H, { HOME: H, FLOORBOSS_HOME: H });
  const H2 = fakeHome();
  mkdirSync(join(H2, '.claude'), { recursive: true });
  symlinkSync(join(H2, '.claude'), join(H2, 'fb-link'));
  readsAll(join(H2, '.claude'), { HOME: H2, FLOORBOSS_HOME: join(H2, 'fb-link') });
});
