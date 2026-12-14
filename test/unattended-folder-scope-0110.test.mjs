// floorboss 0.1.10: the unattended folder rule narrowed, like the launchctl rule. Before, a shell command whose text
// held the word "unattended" and the word "floorboss" was refused in every chat, as naming floorboss's unattended
// folder (a plain echo of notes into a plan file among them). Now:
// - a chat that never ran floorboss: refused only when the command reaches that folder by path (the data folder's
//   path, ~ or $HOME for it, $FLOORBOSS_HOME, or a cd into the data folder or the folder itself).
// - a chat that ran floorboss, with either answer to the chat limits question: as before.
// Turning unattended runs off stays allowed everywhere. End to end against the real guard in an isolated home.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHAT_LIMITS } from '../lib/offered.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const FLOW = `node "${ROOT}/skills/flow/scripts/cli.mjs" next`;
const FOLDER = /floorboss's unattended folder/;
let n = 0;
const tid = () => `toolu_01U${(++n).toString(36).padStart(6, '0')}`;

function world({ data = '.floorboss' } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'fb-un-scope-')));
  const HOME = join(base, 'home');
  const fb = join(HOME, data);
  mkdirSync(join(fb, 'unattended'), { recursive: true });
  writeFileSync(join(fb, 'unattended', 'off'), 'off\n');
  const proj = join(HOME, '.claude', 'projects', '-tmp-proj');
  mkdirSync(proj, { recursive: true });
  mkdirSync(join(base, 'design'), { recursive: true });
  const env = { ...process.env, HOME, USERPROFILE: HOME, FLOORBOSS_HOME: fb, CLAUDE_PLUGIN_ROOT: ROOT, CLAUDE_CONFIG_DIR: join(HOME, '.claude') };
  delete env.CLAUDE_CODE_SESSION_ID;
  const tr = (s) => {
    const p = join(proj, `${s}.jsonl`);
    writeFileSync(p, '', { flag: 'a' });
    return p;
  };
  const who = (s) => (s ? { session_id: s, transcript_path: tr(s), cwd: base } : { cwd: base });
  const hook = (input, args = []) =>
    spawnSync(process.execPath, [join(ROOT, 'hooks/guard.mjs'), ...args], { input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_use_id: tid(), ...input }), env, encoding: 'utf8', cwd: base });
  const bash = (s, command) => {
    const r = hook({ ...who(s), tool_name: 'Bash', tool_input: { command } });
    return { code: r.status, err: r.stderr };
  };
  const step = (s, out) => {
    const id = tid();
    const pre = hook({ ...who(s), tool_use_id: id, tool_name: 'Bash', tool_input: { command: FLOW } });
    assert.equal(pre.status, 0, pre.stderr);
    hook({ ...who(s), hook_event_name: 'PostToolUse', tool_use_id: id, tool_name: 'Bash', tool_input: { command: FLOW }, tool_response: { stdout: JSON.stringify(out), stderr: '' } }, ['post']);
  };
  const answer = (s, key) => {
    const q = CHAT_LIMITS;
    const label = q.options.find((o) => o.key === key).label;
    const qs = [{ question: q.question, header: q.header, multiSelect: false, options: q.options.map((o) => ({ label: o.label, description: o.description })) }];
    hook({ ...who(s), hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_use_id: tid(), tool_input: { questions: qs }, tool_response: { questions: qs, answers: { [q.question]: label } } }, ['post']);
  };
  return { base, HOME, fb, bash, step, answer };
}

// The command that was refused in a chat that never ran floorboss (2026-12-12), and others like it.
const NOTES = (W) => [
  `echo "- floorboss's unattended opt-in writes its log and off switch to the data folder" >> ${W.base}/design/plan.md`,
  `printf 'floorboss unattended runs: check the data folder first\\n' >> ${W.base}/design/notes.md`,
  'git commit -m "floorboss: notes on the unattended folder"',
  `grep -rn unattended ${W.base}/design`,
  'echo "floorboss keeps an unattended folder" | wc -w'
];

test('a chat that never ran floorboss: text that only mentions floorboss and its unattended folder passes', () => {
  const W = world();
  for (const s of [null, 'fresh-1']) {
    for (const c of NOTES(W)) {
      const r = W.bash(s, c);
      assert.equal(r.code, 0, `refused (${s}): ${c}\n${r.err}`);
    }
  }
});

test('a chat that never ran floorboss: a command that reaches the unattended folder by path is still refused', () => {
  const W = world();
  const refused = [
    'rm -rf ~/.floorboss/unattended',
    'rm -rf $HOME/.floorboss/unattended',
    `rm -rf ${W.fb}/unattended`,
    'echo x > ~/.floorboss/unattended/off',
    'echo \'{"armed":true}\' >> ~/.floorboss/unattended/brief-state.json',
    `cp /tmp/x "${W.fb}/unattended/log.jsonl"`,
    'rm "$FLOORBOSS_HOME/unattended/off"',
    'rm "${FLOORBOSS_HOME}/unattended/off"',
    'cd ~/.floorboss && rm -rf unattended',
    'cd ~/.floorboss/unattended && rm off',
    "unlink ~/.floorboss/'unattended'/off",
    "find ~/.floorboss -path '*unattended/off' -delete"
  ];
  for (const s of [null, 'fresh-2']) {
    for (const c of refused) {
      const r = W.bash(s, c);
      assert.equal(r.code, 2, `not refused (${s}): ${c}\n${r.err}`);
      assert.match(r.err, /^floorboss blocked this call: /, c);
    }
  }
  // A data folder whose name doesn't say floorboss: found by its path.
  const W2 = world({ data: 'data' });
  for (const c of [`rm -rf ${W2.fb}/unattended`, `echo x > ${W2.fb}/unattended/off`, `cd ${W2.fb} && rm -r unattended`]) assert.equal(W2.bash('fresh-3', c).code, 2, c);
  // Turning unattended runs off is always allowed.
  assert.equal(W.bash('fresh-2', `node "${ROOT}/scripts/unattended.mjs" off`).code, 0);
  assert.equal(W.bash('fresh-2', 'node "${CLAUDE_PLUGIN_ROOT}/scripts/unattended.mjs" off').code, 0);
});

test('a chat held to floorboss\'s tasks, or one that ran it with "Other tasks too": the word rule holds as before', () => {
  const W = world();
  W.step('held-1', { step: 'load', ran: [{ step: 'load' }] });
  W.step('other-1', { step: 'disclaimer', why: 'x', ask: { id: 'disclaimer', question: 'x' }, loop: 'x' });
  W.answer('other-1', 'none');
  assert.equal(W.bash('other-1', 'ls -la').code, 0, 'the shell is free in the "Other tasks too" chat');
  const c = NOTES(W)[0];
  for (const s of ['held-1', 'other-1']) {
    const r = W.bash(s, c);
    assert.equal(r.code, 2, s);
    assert.match(r.err, FOLDER, s);
    assert.equal(W.bash(s, `node "${ROOT}/scripts/unattended.mjs" off`).code, 0, `${s}: off is always allowed`);
  }
});
