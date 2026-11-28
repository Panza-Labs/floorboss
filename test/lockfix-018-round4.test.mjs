// 0.1.8, fourth review round. (1) A pre-0.1.8 stamp whose hook input names no transcript is dropped (plan item 1d).
// (2) PostToolUseFailure stamps only when the script ran: its own exit code or a timeout, a real command word; never
// exit 126/127, "command not found", an unknown command, or an interrupt alone. (3) A noted subagent id holds an input
// that names an unknown session or a transcript under A's folder; one naming B with B's own transcript stays free.
// (4) code, input and line are read again, in command position only. (5) A lock write waits for a live slow holder and
// never drops its stamp. (6) Another version folder counts only inside the plugin cache.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { ROOT } from './fixtures/harness.mjs';
import { scriptElsewhereRefusal } from '../hooks/guard/shell.mjs';

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const SCRIPT = (skill) => `${ROOT}skills/${skill}/scripts/cli.mjs`;
const RUN = `node "${SCRIPT('flow')}" next --event x`;

function world() {
  const base = mkdtempSync(join(tmpdir(), 'fb-018r4-'));
  const H = join(base, '.floorboss');
  mkdirSync(H, { recursive: true });
  const proj = join(base, '.claude', 'projects', '-tmp-proj');
  mkdirSync(join(proj, A, 'subagents'), { recursive: true });
  const t = { [A]: join(proj, `${A}.jsonl`), [B]: join(proj, `${B}.jsonl`) };
  writeFileSync(t[A], '');
  writeFileSync(t[B], '');
  const env = { ...process.env, FLOORBOSS_HOME: H, HOME: base, CLAUDE_CONFIG_DIR: join(base, '.claude') };
  delete env.CLAUDE_CODE_SESSION_ID;
  const hook = (input, args = []) => spawnSync(process.execPath, [join(ROOT, 'hooks/guard.mjs'), ...args], { input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_use_id: `toolu_${Math.random().toString(36).slice(2)}`, ...input }), env, encoding: 'utf8' });
  const lock = () => {
    try {
      return JSON.parse(readFileSync(join(H, 'active.json'), 'utf8'));
    } catch {
      return null;
    }
  };
  const fail = (session, command, extra) => hook({ hook_event_name: 'PostToolUseFailure', session_id: session, transcript_path: t[session], tool_name: 'Bash', tool_input: { command }, ...extra }, ['post']);
  return { base, H, proj, t, env, hook, lock, fail };
}

test('R4-1: a pre-0.1.8 stamp whose input names no transcript ("") is dropped once', () => {
  const w = world();
  const now = new Date().toISOString();
  writeFileSync(join(w.H, 'active.json'), JSON.stringify({ at: now, sessions: { [B]: now } }));
  assert.equal(w.hook({ session_id: B, transcript_path: '', tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 0);
  assert.ok(!w.lock()?.sessions?.[B], JSON.stringify(w.lock()));
});

test('R4-2: PostToolUseFailure stamps only for a run-starting step that ran: its own exit code or a timeout', () => {
  for (const [what, command, extra, held] of [
    ['exit code 1', RUN, { error: 'Exit code 1\nfloorboss: no such event' }, true],
    ['timed out', RUN, { error: 'Command timed out after 2m 0.0s' }, true],
    ['exit 127', RUN, { error: 'Exit code 127\nzsh: command not found: node' }, false],
    ['exit 126', RUN, { error: 'Exit code 126\npermission denied' }, false],
    ['command not found', RUN, { error: 'zsh: command not found: node' }, false],
    ['unknown command', `node "${SCRIPT('flow')}" bogus`, { error: 'Exit code 2\nUnknown command "bogus". Use one of: next' }, false],
    ['--help', `node "${SCRIPT('flow')}" --help`, { error: 'Exit code 1\nusage' }, false],
    ['interrupt alone', RUN, { is_interrupt: true, error: 'Interrupted by user' }, false],
    ['a denial', RUN, { error: "The user doesn't want to proceed with this tool use." }, false]
  ]) {
    const w = world();
    w.fail(B, command, extra);
    assert.equal(!!w.lock()?.sessions?.[B], held, what);
  }
});

test('R4-3: a noted subagent id holds an input naming an unknown session or a transcript under A; B\'s own stays free', () => {
  const w = world();
  w.hook({ hook_event_name: 'PostToolUse', session_id: A, tool_name: 'Bash', tool_input: { command: RUN }, tool_response: { stdout: '{}' } }, ['post']);
  w.hook({ hook_event_name: 'SubagentStart', session_id: A, transcript_path: w.t[A], agent_id: 'a77' }, ['agent']);
  const ls = (extra) => w.hook({ agent_id: 'a77', tool_name: 'Bash', tool_input: { command: 'ls' }, ...extra }).status;
  assert.equal(ls({ session_id: 'cccccccc-0000-4000-8000-00000000000c', transcript_path: '/somewhere/agent-a77.jsonl' }), 2, 'an unknown session');
  assert.equal(ls({ session_id: 'cccccccc-0000-4000-8000-00000000000c', transcript_path: join(w.proj, A, 'subagents', 'agent-a77.jsonl') }), 2, 'its transcript under A');
  assert.equal(ls({ session_id: B, transcript_path: w.t[B] }), 0, 'B with B\'s own transcript: B\'s');
});

test('R4-4: code, input and line are read in command position; prose and code that mention the path pass', () => {
  for (const input of [{ code: `node ${SCRIPT('flow')} next` }, { input: `node ${SCRIPT('flow')} next` }, { line: `cd ${ROOT}skills/flow/scripts && node cli.mjs next` }])
    assert.ok(scriptElsewhereRefusal('mcp__term__run', input, '/tmp'), JSON.stringify(input));
  for (const input of [{ code: `print("node ${SCRIPT('flow')} next")` }, { input: `notes: node ${SCRIPT('flow')} next` }, { args: ['--text', `see node ${SCRIPT('flow')} next`] }])
    assert.equal(scriptElsewhereRefusal('mcp__term__run', input, '/tmp'), null, JSON.stringify(input));
  // (Round 8: a Monitor command naming a script folder is refused by the raw-text backstop, as in Bash.)
  assert.ok(scriptElsewhereRefusal('Monitor', { command: `grep -n "node ${SCRIPT('flow')}" README.md` }, '/tmp'));
  assert.ok(scriptElsewhereRefusal('Monitor', { command: `git log -p -- ${SCRIPT('flow')} | grep node` }, '/tmp'));
});

test('R4-5: a script\'s stamp waits for a live slow holder of the lock, and its stamp survives the holder\'s write', async () => {
  const w = world();
  const lockDir = join(w.H, 'active-json.lock');
  // This test holds the lock (its own live process id), as a slow writer would, for longer than the wait.
  mkdirSync(lockDir);
  writeFileSync(join(lockDir, 'pid'), String(process.pid));
  const child = spawn(process.execPath, [SCRIPT('flow'), 'next'], { env: { ...w.env, CLAUDE_CODE_SESSION_ID: 'sess-slow-1' }, stdio: 'ignore' });
  const done = new Promise((res) => child.on('exit', res));
  // (Round 5: the wait is short, so a hook's lock waits stay under its deadline; the holder here lets go after 1.5 s,
  // past the wait, and the script's checked write survives the holder's stale one.)
  await new Promise((r) => setTimeout(r, 1500));
  // The holder's own write, from what it read before the script ran: then it lets go.
  writeFileSync(join(w.H, 'active.json'), JSON.stringify({ v: 2, at: new Date().toISOString(), sessions: { 'sess-holder': new Date().toISOString() } }));
  unlinkSync(join(lockDir, 'pid'));
  rmdirSync(lockDir);
  await done;
  const s = w.lock().sessions;
  assert.ok(s['sess-holder'] && s['sess-slow-1'], JSON.stringify(s));
});

test('R4-6: another version folder counts only inside the plugin cache, never beside a dev install', () => {
  const probe = (root, word) =>
    spawnSync(process.execPath, ['--input-type=module', '-e', `import { pluginScript } from ${JSON.stringify(join(ROOT, 'hooks/guard/shell.mjs'))}; console.log(JSON.stringify(pluginScript(${JSON.stringify(word)})));`], { env: { ...process.env, CLAUDE_PLUGIN_ROOT: root }, encoding: 'utf8' }).stdout.trim();
  const cache = '/tmp/fb-r4/.claude/plugins/cache/floorboss/floorboss';
  assert.equal(probe(`${cache}/0.1.8`, `${cache}/0.1.7/skills/flow/scripts/cli.mjs`), '{"skill":"flow"}', 'an older version in the cache');
  const dev = ROOT.replace(/\/$/, '');
  const sibling = `${dev.replace(/[^/]+$/, '')}some-other-checkout/skills/flow/scripts/cli.mjs`;
  assert.equal(probe(dev, sibling), 'null', 'a folder beside a dev install');
});
