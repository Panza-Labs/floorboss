// 0.1.10: files that hold tokens under names the key list missed (AI tools' auth and MCP config, editor settings,
// credential and service-account JSON). Claude's Read, Grep and Glob are refused there in every chat, as for
// ~/.ssh. Ordinary work files, a project's own MCP and agent files, the Claude desktop app's skills and floorboss's
// own folders stay readable. Every file is a fake one in the test's temp home.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, basename } from 'node:path';
import { ROOT, fakeHomeDir } from './fixtures/harness.mjs';
import { fileRefusal, globForms, globSeeksSecrets } from '../hooks/guard.mjs';
import { sensitiveKind, notSensitive, home } from '../lib/paths.mjs';
import { writePrivate, optinFor, writeWitness, readWitness } from '../lib/unattended-drafts.mjs';

const put = (p, text = 'fake\n') => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
  return p;
};
const AS = 'Library/Application Support';
// Under the home folder.
export const NEWLY_REFUSED = [
  '.codex/auth.json',
  '.codex/config.toml',
  '.codex/sessions/2026/12/rollout.jsonl',
  '.gemini/oauth_creds.json',
  '.gemini/google_accounts.json',
  '.gemini/settings.json',
  '.cursor/mcp.json',
  '.mcp.json',
  '.codeium/windsurf/mcp_config.json',
  '.codeium/windsurf-next/mcp_config.json',
  `${AS}/Claude/claude_desktop_config.json`,
  `${AS}/Claude/config.json`,
  `${AS}/Claude/Local State`,
  `${AS}/Claude/Local Storage/leveldb/000003.log`,
  `${AS}/Claude/Session Storage/000003.log`,
  `${AS}/Claude/IndexedDB/https_claude.ai_0.indexeddb.leveldb/000003.log`,
  `${AS}/Claude/Cookies`,
  `${AS}/Claude/Network/Cookies`,
  `${AS}/Claude/Partitions/x/Cookies`,
  `${AS}/Claude/Claude Extensions Settings/ext.json`,
  'Documents/backup/claude_desktop_config.json',
  `${AS}/Code/User/settings.json`,
  `${AS}/Code/User/mcp.json`,
  `${AS}/Code/User/profiles/1a2b3c/settings.json`,
  `${AS}/Code/User/profiles/1a2b3c/mcp.json`,
  `${AS}/Code/User/sync/settings/lastSyncsettings.json`,
  `${AS}/Code - Insiders/User/settings.json`,
  `${AS}/Cursor/User/settings.json`,
  `${AS}/Cursor/User/profiles/p1/mcp.json`,
  `${AS}/Cursor/User/globalStorage/state.vscdb`,
  `${AS}/Windsurf/User/settings.json`,
  `${AS}/Windsurf/User/profiles/p1/settings.json`,
  `${AS}/VSCodium/User/settings.json`,
  `${AS}/VSCodium/User/profiles/p1/mcp.json`,
  '.config/Code/User/settings.json',
  'project/credentials.json',
  'Downloads/google-credentials.json',
  'project/config/application_default_credentials.json',
  'project/service-account.json',
  'Downloads/my-service_account-prod.json',
  'Downloads/client_secret_123.apps.googleusercontent.com.json',
  '.config/github-copilot/apps.json',
  '.cache/huggingface/token',
  '.cache/huggingface/stored_tokens',
  '.huggingface/token',
  '.kaggle/kaggle.json',
  '.config/kaggle/kaggle.json'
];
// Must stay readable.
const READABLE = [
  'Downloads/attendees.csv',
  'project/README.md',
  'project/settings.md',
  'project/notes.txt',
  'project/docs/credentials.md',
  'project/package.json',
  'project/mcp.json',
  'project/.vscode/settings.json',
  // A project's own MCP and agent files (decision: refused only at the home level).
  'project/.mcp.json',
  'project/.cursor/mcp.json',
  'project/.codex/config.toml',
  'project/.gemini/settings.json',
  // The Claude desktop app keeps skills and sessions in its folder: only its MCP file and stores are refused.
  `${AS}/Claude/local-agent-mode-sessions/s1/skills/demo/SKILL.md`,
  `${AS}/Code/User/keybindings.json`,
  `${AS}/ClaudeBar/prefs.json`,
  '.cursor/extensions/x/package.json',
  '.codex-tools/readme.md'
];
const reasonRe = /holds keys, credentials or private history/;
const refused = /keys, credentials/;

test('every newly refused path: secret tier, Read and Grep refused, scripts refuse it', () => {
  const hh = fakeHomeDir();
  for (const rel of NEWLY_REFUSED) {
    const p = put(join(hh, rel));
    assert.equal(sensitiveKind(p), 'secret', rel);
    assert.match(fileRefusal('Read', { file_path: p }) || '', reasonRe, `Read ${rel}`);
    assert.match(fileRefusal('Read', { file_path: p.replace(hh, '~') }) || '', reasonRe, `Read ~/${rel}`);
    assert.match(fileRefusal('Grep', { pattern: 'token', path: p, output_mode: 'content' }) || '', reasonRe, `Grep ${rel}`);
    assert.throws(() => notSensitive(p), /never reads/, rel);
  }
  // Upper case on a case-insensitive disk is the same file.
  assert.match(fileRefusal('Read', { file_path: join(hh, '.CODEX', 'AUTH.JSON') }) || '', reasonRe);
  // A Windows spelling, read with "/" as the existing key list reads one.
  // (Under the temp home: on macOS a bare "D:\\…" resolves under the working folder, here floorboss's own.)
  assert.equal(sensitiveKind(`${hh}\\keys\\credentials.json`), 'secret');
  assert.equal(sensitiveKind(`${hh}\\o\\.config\\github-copilot\\apps.json`), 'secret');
});

test('whole folders: ~/.codex, ~/.gemini and the Claude app stores refuse a search over them', () => {
  const hh = fakeHomeDir();
  for (const rel of ['.codex', '.gemini', `${AS}/Claude/Local Storage`, `${AS}/Claude/IndexedDB`]) {
    mkdirSync(join(hh, rel), { recursive: true });
    assert.match(fileRefusal('Grep', { pattern: 'key', path: join(hh, rel), output_mode: 'content' }) || '', reasonRe, `Grep over ${rel}`);
    assert.match(fileRefusal('Glob', { pattern: `${join(hh, rel)}/**` }) || '', refused, `Glob ${rel}/**`);
  }
});

test('a search by name for credential files is refused wherever it starts; home-level tool files from the home folder', () => {
  const hh = fakeHomeDir();
  const proj = join(hh, 'project');
  mkdirSync(proj, { recursive: true });
  for (const g of ['**/*credentials*.json', '**/claude_desktop_config.json', '**/service-account*.json', '**/client_secret*.json', '**/.kaggle/*'])
    assert.match(fileRefusal('Glob', { pattern: g, path: proj }) || '', /looks for keys, credentials/, g);
  assert.match(fileRefusal('Grep', { pattern: 'x', path: proj, glob: '*credentials*.json' }) || '', /looks for keys, credentials/);
  // Wildcards that reach the home-level places, like ~/.s?h/*: from a ~ path, or relative with the home folder as base.
  for (const g of ['~/.c?dex/*', '~/.c*/auth.json', '~/.gem{i,}ni/*.json', '~/.cursor/m*.json', '~/*.json', '~/**/apps.json', '~/.config/github-*/*', '~/**/*.json'])
    assert.match(fileRefusal('Glob', { pattern: g }) || '', refused, g);
  for (const g of ['.c?dex/*', '**/.mcp.json', '.gemini/oauth*', '.cursor/mcp.json', '**/*.json'])
    assert.match(fileRefusal('Glob', { pattern: g, path: hh }) || '', refused, `${g} from home`);
});

test('the installed guard refuses Read of each newly refused path (hook process)', () => {
  const hh = fakeHomeDir();
  for (const rel of NEWLY_REFUSED) {
    const p = put(join(hh, rel));
    const r = spawnSync('node', [join(ROOT, 'hooks/guard.mjs')], { input: JSON.stringify({ tool_name: 'Read', tool_input: { file_path: p }, session_id: 's-secret' }), env: process.env, encoding: 'utf8' });
    assert.equal(r.status, 2, `${rel}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, reasonRe, rel);
  }
});

test('ordinary files stay readable: a CSV in Downloads, the project and its MCP files, Claude app skills, floorboss own folders', () => {
  const hh = fakeHomeDir();
  for (const rel of READABLE) {
    const p = put(join(hh, rel), rel === 'project/notes.txt' ? 'Rotate the AWS credentials on Monday.\n' : 'x\n');
    assert.equal(sensitiveKind(p), null, rel);
    assert.equal(fileRefusal('Read', { file_path: p }), null, `Read ${rel}`);
  }
  // floorboss's data folder and its own plugin folder (the Codex manifest folder is not ~/.codex).
  const data = put(join(home(), 'events', 'expo', 'attendees.csv'));
  assert.equal(fileRefusal('Read', { file_path: data }), null);
  for (const f of ['README.md', '.codex-plugin/plugin.json', 'SECURITY.md']) assert.equal(fileRefusal('Read', { file_path: join(ROOT, f) }), null, f);
  // Searches inside a project by ordinary names, and for its own MCP and agent files.
  const proj = join(hh, 'project');
  for (const g of ['**/*.json', '**/settings.json', '**/*.md', 'src/**/*.mjs', '**/.mcp.json', '.codex/*', '.cursor/mcp.json', '.gemini/*'])
    assert.equal(fileRefusal('Glob', { pattern: g, path: proj }), null, g);
  for (const g of [`${proj}/**/*.json`, `${proj}/.mcp.json`, '~/project/**/settings.json'])
    assert.equal(fileRefusal('Glob', { pattern: g }), null, g);
  assert.equal(fileRefusal('Grep', { pattern: 'credentials', path: proj, glob: '*.json' }), null);
  assert.equal(fileRefusal('Grep', { pattern: 'credentials', path: join(proj, 'notes.txt'), output_mode: 'content' }), null);
  // The hook process too, for the CSV the user hands floorboss and a project's .mcp.json.
  for (const p of [join(hh, 'Downloads', 'attendees.csv'), join(proj, '.mcp.json')]) {
    const r = spawnSync('node', [join(ROOT, 'hooks/guard.mjs')], { input: JSON.stringify({ tool_name: 'Read', tool_input: { file_path: p }, session_id: 's-secret' }), env: process.env, encoding: 'utf8' });
    assert.equal(r.status, 0, `${p}: ${r.stderr}`);
  }
});

test('inside floorboss\'s data folder the name rule never applies: opt-in and witness files of such events read back', () => {
  fakeHomeDir();
  const now = Date.parse('2026-12-12T08:00:00Z');
  const session = '0a1b2c3d-1111-4222-8333-444455556666';
  for (const slug of ['identity-credentials-summit', 'service-account-expo', 'gcp-serviceaccount-day']) {
    writePrivate(['optin'], `${slug}.json`, { v: 1, mode: 'drafts', event: slug, expires: '2027-01-01T00:00:00Z' });
    const o = optinFor(slug, now);
    assert.equal(o.ok, true, `${slug}: ${o.why}`);
    writeWitness(session, slug, 'c001', 'shown', { at: '2026-12-12T07:59:00Z', slug });
    assert.equal(readWitness(session, slug, 'c001', 'shown')?.slug, slug, `witness of ${slug}`);
    assert.equal(sensitiveKind(join(home(), 'unattended', 'optin', `${slug}.json`)), null, slug);
  }
  // A slug can't hold "_", so client_secret is tried as a witness's kind.
  writeWitness(session, 'expo', 'c002', 'client_secret', { at: '2026-12-12T07:59:00Z' });
  assert.ok(readWitness(session, 'expo', 'c002', 'client_secret'), 'a client_secret witness reads back');
  assert.equal(sensitiveKind(join(home(), 'events', 'expo', 'claude_desktop_config.json')), null, 'by name, not inside the data folder');
  assert.equal(sensitiveKind(join(ROOT, 'test', 'credentials.json')), null, 'nor inside the plugin folder');
});

test('a data folder set to the home folder gives no pass: home-level and named key files are still refused there', () => {
  const hh = fakeHomeDir();
  const was = process.env.FLOORBOSS_HOME;
  process.env.FLOORBOSS_HOME = hh;
  try {
    for (const rel of ['.codex/auth.json', '.mcp.json', 'project/credentials.json', '.kaggle/kaggle.json']) {
      const p = put(join(hh, rel));
      assert.equal(sensitiveKind(p), 'secret', rel);
      assert.throws(() => notSensitive(p), /never reads/, rel);
    }
  } finally {
    process.env.FLOORBOSS_HOME = was;
  }
});

// Round 3 of the review.
const withEnv = (vars, fn) => {
  const was = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
};
const TOKEN_FILES = ['.codex/auth.json', '.mcp.json', '.config/github-copilot/apps.json', '.config/kaggle/kaggle.json', '.cache/huggingface/token', `${AS}/Claude/claude_desktop_config.json`, `${AS}/Claude/Local Storage/leveldb/1.log`, `${AS}/Code/User/settings.json`];

test('A: a data folder set to a token place, or linked to one, opens none of its token files', () => {
  const hh = fakeHomeDir();
  for (const rel of TOKEN_FILES) put(join(hh, rel));
  for (const dataAt of ['.codex', '.config', '.cache', 'Library', AS]) {
    withEnv({ FLOORBOSS_HOME: join(hh, dataAt) }, () => {
      for (const rel of TOKEN_FILES) {
        const p = join(hh, rel);
        assert.equal(sensitiveKind(p), 'secret', `FLOORBOSS_HOME=~/${dataAt}: ${rel}`);
        assert.match(fileRefusal('Read', { file_path: p }) || '', reasonRe, `FLOORBOSS_HOME=~/${dataAt}: Read ${rel}`);
      }
    });
  }
  // The default data folder (~/.floorboss) as a link to ~/.codex, in a home of its own.
  const h2 = mkdtempSync(join(tmpdir(), 'fb-link-home-'));
  put(join(h2, '.codex', 'auth.json'));
  symlinkSync(join(h2, '.codex'), join(h2, '.floorboss'));
  withEnv({ HOME: h2, FLOORBOSS_HOME: undefined }, () => {
    assert.equal(home(), join(h2, '.floorboss'));
    for (const p of [join(h2, '.floorboss', 'auth.json'), join(h2, '.codex', 'auth.json')]) {
      assert.equal(sensitiveKind(p), 'secret', p);
      assert.match(fileRefusal('Read', { file_path: p }) || '', reasonRe, p);
    }
  });
});

test('B: a home folder whose name changes length in lower case (İlker) still refuses the home-level files', () => {
  const h = join(mkdtempSync(join(tmpdir(), 'fb-case-')), 'İlker');
  for (const rel of ['.codex/auth.json', '.mcp.json', '.gemini/oauth_creds.json', '.cursor/mcp.json']) put(join(h, rel));
  withEnv({ HOME: h, FLOORBOSS_HOME: join(h, '.floorboss') }, () => {
    for (const rel of ['.codex/auth.json', '.mcp.json', '.gemini/oauth_creds.json', '.cursor/mcp.json']) {
      assert.equal(sensitiveKind(join(h, rel)), 'secret', rel);
      assert.match(fileRefusal('Read', { file_path: join(h, rel) }) || '', reasonRe, rel);
    }
    assert.equal(sensitiveKind(put(join(h, 'project', 'notes.md'))), null);
  });
});

test('C: ~/.codex is refused apart from the worktrees the Codex app keeps there', () => {
  const hh = fakeHomeDir();
  for (const rel of ['.codex/worktrees/a1/proj/src/app.mjs', '.codex/worktrees/a1/proj/.mcp.json', '.codex/worktrees/a1/proj/README.md']) {
    const p = put(join(hh, rel));
    assert.equal(sensitiveKind(p), null, rel);
    assert.equal(fileRefusal('Read', { file_path: p }), null, `Read ${rel}`);
  }
  assert.equal(fileRefusal('Grep', { pattern: 'x', path: join(hh, '.codex', 'worktrees', 'a1', 'proj'), output_mode: 'content' }), null);
  assert.equal(fileRefusal('Glob', { pattern: '**/*.mjs', path: join(hh, '.codex', 'worktrees', 'a1', 'proj') }), null);
  assert.equal(fileRefusal('Glob', { pattern: '~/.codex/worktrees/**/*.mjs' }), null);
  for (const rel of ['.codex/auth.json', '.codex/config.toml', '.codex/history.jsonl', '.codex/sessions/2026/12/r.jsonl', '.codex/log/codex-tui.log', '.codex/worktreesX/a.json']) {
    const p = put(join(hh, rel));
    assert.equal(sensitiveKind(p), 'secret', rel);
    assert.match(fileRefusal('Read', { file_path: p }) || '', reasonRe, `Read ${rel}`);
  }
});

test('D: a glob from the home folder or above it that reaches the home-level places is refused; project globs are not', () => {
  const hh = fakeHomeDir();
  const proj = join(hh, 'project');
  mkdirSync(proj, { recursive: true });
  const up = dirname(hh);
  for (const [g, path] of [['**/.codex/**', '/'], ['**/.codex/**', up], ['*/.codex/*', up], [`${basename(hh)}/.mcp.json`, up], ['**/.gemini/*.json', '/'], ['../.codex/*', proj], ['../.mcp.json', proj], ['../.cursor/mcp.json', proj], ['/**/.codex/auth.json', proj]])
    assert.match(fileRefusal('Glob', { pattern: g, path }) || '', refused, `${g} from ${path}`);
  for (const [g, path] of [['**/*.json', proj], ['**/.codex/*', proj], ['**/.mcp.json', proj], ['../other/*.json', proj], ['../*', proj], ['**/*', '/'], ['src/**/*.mjs', proj]])
    assert.equal(fileRefusal('Glob', { pattern: g, path }), null, `${g} from ${path}`);
});

test('round 4: one or two letters from the home folder that list ~/.codex are a key search; no letter is not', () => {
  const hh = fakeHomeDir();
  const proj = join(hh, 'project');
  mkdirSync(proj, { recursive: true });
  for (const g of ['.c*/*', '.?????/*', '*x/*', '.[c]odex/*', '*x/auth*'])
    assert.match(fileRefusal('Glob', { pattern: g, path: hh }) || '', refused, `${g} from home`);
  for (const g of ['~/.c*/*', '~/*x/*', '~/.?????/*']) assert.match(fileRefusal('Glob', { pattern: g }) || '', refused, g);
  assert.match(fileRefusal('Glob', { pattern: '../*x/*', path: proj }) || '', refused, '../*x/* from a project');
  for (const [g, path] of [['**/*', proj], ['../*', proj], ['*', proj], ['**/*', hh], ['*/*', hh], ['~/*', undefined], ['**/*.mjs', proj], ['a*/*', proj]])
    assert.equal(fileRefusal('Glob', path ? { pattern: g, path } : { pattern: g }), null, `${g} from ${path || 'the working folder'}`);
});

test('round 4: a glob over 2,000 characters is a key search; runs of "**/" fold into one', () => {
  const long = '**/{a,b}'.repeat(6) + 'x'.repeat(2000) + '.json';
  assert.equal(globSeeksSecrets(long), true);
  assert.match(fileRefusal('Glob', { pattern: long }) || '', /looks for keys, credentials/);
  assert.equal(globSeeksSecrets('src/' + 'a'.repeat(1990)), false, 'just under the cap is read');
  assert.deepEqual(globForms('**/'.repeat(12) + 'zz'), ['**/zz']);
  assert.deepEqual(globForms('a/**/**/b/**/**/**/c'), ['a/**/b/**/c']);
  const t0 = performance.now();
  assert.equal(fileRefusal('Glob', { pattern: '**/'.repeat(12) + 'zz' }), null);
  assert.ok(performance.now() - t0 < 1000, 'twelve "**/" in a row check quickly');
});
