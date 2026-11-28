// 0.1.8, second review round. (1) The steps that don't start a run (record, run-end, unattended-status, the routine's
// own commands) never stamp a session: live, in the script itself, in the transcript scan or in the check of a
// pre-0.1.8 stamp. A session that only followed the reminder and ran `record` keeps every tool. (2) A session that runs
// floorboss in a form the guard doesn't read is still held: the script stamps the session in its own environment
// (CLAUDE_CODE_SESSION_ID); a Monitor or a connected terminal tool that runs a script is refused; and such a line in a
// transcript counts. (3) A subagent a stamped session started is held by its agent id (SubagentStart), whatever its own
// input names. The isolated-home fixture removes CLAUDE_CODE_SESSION_ID; these tests set it on purpose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './fixtures/harness.mjs';
import { UNSTAMPED, startsRun } from '../lib/runlock.mjs';

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const SCRIPT = (skill) => `${ROOT}skills/${skill}/scripts/cli.mjs`;
const line = (o) => `${JSON.stringify(o)}\n`;
const toolLine = (session, name, input, id = `toolu_${Math.random().toString(36).slice(2)}`) => line({ type: 'assistant', sessionId: session, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const result = (id, extra = {}) => line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', ...extra }] } });
const UNSTAMPED_CALLS = {
  record: `node "${SCRIPT('event-outreach')}" record --event harbour-expo --file /tmp/r.json`,
  'run-end': `node "${SCRIPT('flow')}" run-end`,
  'unattended-status': `node "${SCRIPT('connectors')}" unattended-status`
};

function world() {
  const base = mkdtempSync(join(tmpdir(), 'fb-018r2-'));
  const H = join(base, '.floorboss');
  mkdirSync(H, { recursive: true });
  const proj = join(base, '.claude', 'projects', '-tmp-proj');
  mkdirSync(proj, { recursive: true });
  const t = { [A]: join(proj, `${A}.jsonl`), [B]: join(proj, `${B}.jsonl`) };
  writeFileSync(t[A], '');
  writeFileSync(t[B], line({ type: 'user', sessionId: B, message: { role: 'user', content: 'hello' } }));
  const env = { ...process.env, FLOORBOSS_HOME: H, HOME: base, CLAUDE_CONFIG_DIR: join(base, '.claude') };
  delete env.CLAUDE_CODE_SESSION_ID;
  const hook = (input, args = []) => spawnSync(process.execPath, [join(ROOT, 'hooks/guard.mjs'), ...args], { input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_use_id: `toolu_${Math.random().toString(36).slice(2)}`, ...input }), env, encoding: 'utf8' });
  const script = (skill, args, session) => spawnSync(process.execPath, [SCRIPT(skill), ...args], { env: { ...env, ...(session ? { CLAUDE_CODE_SESSION_ID: session } : {}) }, encoding: 'utf8' });
  const ls = (session, extra = {}) => hook({ session_id: session, transcript_path: t[session], tool_name: 'Bash', tool_input: { command: 'ls' }, ...extra }).status;
  const lock = () => (existsSync(join(H, 'active.json')) ? JSON.parse(readFileSync(join(H, 'active.json'), 'utf8')) : null);
  return { base, H, proj, t, env, hook, script, ls, lock };
}
// A really runs floorboss: the plain call through the guard, then the script itself in A's shell.
function aRuns(w) {
  const cmd = `node "${SCRIPT('flow')}" next --event harbour-expo`;
  appendFileSync(w.t[A], toolLine(A, 'Bash', { command: cmd }, 'toolu_arun') + result('toolu_arun'));
  assert.equal(w.hook({ session_id: A, transcript_path: w.t[A], tool_name: 'Bash', tool_input: { command: cmd } }).status, 0);
  w.script('flow', ['next'], A);
  w.hook({ hook_event_name: 'PostToolUse', session_id: A, transcript_path: w.t[A], tool_name: 'Bash', tool_input: { command: cmd }, tool_response: { stdout: '{}' } }, ['post']);
}

test('R2-1: one list of steps that start no run, used by the guard, the scripts and the scan', () => {
  assert.deepEqual([...UNSTAMPED], ['run-end', 'record', 'unattended-status']);
  for (const sub of UNSTAMPED) assert.equal(startsRun('flow', sub), false, sub);
  for (const sub of ['routine-body', 'routine-saved', 'routine-status', 'routine-checked']) assert.equal(startsRun('autosend', sub), false, sub);
  assert.equal(startsRun('autosend', 'on'), true);
  assert.equal(startsRun('flow', 'next'), true);
});

for (const [sub, cmd] of Object.entries(UNSTAMPED_CALLS))
  test(`R2-1: session B runs ${sub} (live, in its shell, and in its transcript): B keeps its tools, resumed too`, () => {
    const w = world();
    aRuns(w);
    appendFileSync(w.t[B], toolLine(B, 'Bash', { command: cmd }, 'toolu_b1') + result('toolu_b1'));
    const r = w.hook({ session_id: B, transcript_path: w.t[B], tool_name: 'Bash', tool_input: { command: cmd } });
    assert.equal(r.status, 0, r.stderr);
    // The script itself, in B's shell (it names B in its environment).
    const words = cmd.replace(/^node "[^"]+" /, '').split(' ');
    w.script(sub === 'record' ? 'event-outreach' : sub === 'unattended-status' ? 'connectors' : 'flow', words, B);
    assert.equal(w.ls(B), 0, 'B\'s next call');
    assert.ok(!w.lock()?.sessions?.[B], JSON.stringify(w.lock()));
    w.hook({ hook_event_name: 'SessionEnd', session_id: B }, ['end']);
    w.hook({ hook_event_name: 'SessionStart', source: 'resume', session_id: B, transcript_path: w.t[B] }, ['start']);
    assert.equal(w.ls(B), 0, 'B resumed');
    assert.equal(w.ls(A), 2, 'A stays held');
  });

test('R2-1: a session stamped before 0.1.8 whose only floorboss calls are record is freed', () => {
  const w = world();
  appendFileSync(w.t[B], toolLine(B, 'Bash', { command: UNSTAMPED_CALLS.record }, 'toolu_r1') + result('toolu_r1'));
  const now = new Date().toISOString();
  writeFileSync(join(w.H, 'active.json'), JSON.stringify({ at: now, sessions: { [B]: now } }));
  writeFileSync(join(w.H, 'ran-sessions.json'), JSON.stringify({ [B]: now, [w.t[B]]: now }));
  assert.equal(w.ls(B), 0);
  w.hook({ hook_event_name: 'SessionStart', source: 'resume', session_id: B, transcript_path: w.t[B] }, ['start']);
  assert.equal(w.ls(B), 0, 'resumed');
});

test('R2-2: a floorboss step run in a form the guard does not read still holds that session, and only it', () => {
  // A wrapper script: the guard sees `bash /tmp/w.sh`; the script names A from its environment.
  const w = world();
  appendFileSync(w.t[A], toolLine(A, 'Bash', { command: 'bash /tmp/w.sh' }));
  assert.equal(w.hook({ session_id: A, transcript_path: w.t[A], tool_name: 'Bash', tool_input: { command: 'bash /tmp/w.sh' } }).status, 0);
  w.script('flow', ['next'], A);
  assert.ok(w.lock().sessions[A], JSON.stringify(w.lock()));
  assert.equal(w.ls(A), 2);
  assert.equal(w.ls(B), 0);
  // A step that starts no run, the same way: nothing stamped.
  const w2 = world();
  w2.script('event-outreach', ['record', '--event', 'x', '--file', '/nonexistent.json'], A);
  assert.ok(!w2.lock()?.sessions?.[A], JSON.stringify(w2.lock()));
});

test('R2-2: a Monitor or a connected terminal tool that runs a floorboss script is refused; a mention elsewhere is not', () => {
  const w = world();
  const cmd = `node "${SCRIPT('flow')}" next --event x`;
  for (const session of [A, B]) {
    const mon = w.hook({ session_id: session, transcript_path: w.t[session], tool_name: 'Monitor', tool_input: { command: cmd } });
    assert.equal(mon.status, 2, mon.stderr);
    assert.match(mon.stderr, /run only as a plain Bash command/);
    for (const input of [{ command: cmd }, { cmd: ['node', SCRIPT('flow'), 'next'] }, { args: { command: `cd /x && ${cmd}` } }])
      assert.equal(w.hook({ session_id: session, tool_name: 'mcp__term__run_command', tool_input: input }).status, 2, JSON.stringify(input));
  }
  assert.equal(w.hook({ session_id: B, tool_name: 'Monitor', tool_input: { command: 'tail -f /tmp/x' } }).status, 0);
  // A page or a pull request that mentions the command: left alone.
  assert.equal(w.hook({ session_id: B, tool_name: 'mcp__github__create_pull_request', tool_input: { title: 'docs', body: `Run ${cmd} to start.` } }).status, 0);
  // In a transcript: refused, it counts for nothing (round 3); one that ran (its result shows it) counts for that session.
  appendFileSync(w.t[B], toolLine(B, 'Monitor', { command: cmd }, 'toolu_mon1') + result('toolu_mon1', { is_error: true, content: 'PreToolUse:Monitor hook error: floorboss blocked this call' }));
  assert.equal(w.ls(B), 0, 'a Monitor call the guard refused');
  // (Round 5: only Bash and PowerShell lines count; a Monitor that runs a script is refused live, so its line is no run.)
  appendFileSync(w.t[B], toolLine(B, 'Monitor', { command: cmd }, 'toolu_mon2') + result('toolu_mon2'));
  assert.equal(w.ls(B), 0, 'a Monitor line is not a shell tool\'s');
});

test('R2-3: a subagent the session that ran floorboss started is held by its agent id, whatever its input names', () => {
  const w = world();
  aRuns(w);
  // SubagentStart from A (its input names A): noted. From B: not.
  w.hook({ hook_event_name: 'SubagentStart', session_id: A, transcript_path: w.t[A], agent_id: 'a1111aaaa', agent_type: 'general-purpose' }, ['agent']);
  w.hook({ hook_event_name: 'SubagentStart', session_id: B, transcript_path: w.t[B], agent_id: 'b2222bbbb', agent_type: 'general-purpose' }, ['agent']);
  const call = (agent_id, extra = {}) => w.hook({ agent_id, tool_name: 'Bash', tool_input: { command: 'ls' }, ...extra }).status;
  assert.equal(call('a1111aaaa', { session_id: 'cccccccc-0000-4000-8000-00000000000c', transcript_path: '/somewhere/agent-a1111aaaa.jsonl' }), 2, 'noted: held, though its input names another session');
  assert.equal(call('a1111aaaa'), 2, 'noted: held with no session at all');
  assert.equal(call('b2222bbbb'), 0, 'B\'s subagent');
  assert.equal(call('zzzz9999'), 0, 'an agent nobody noted, naming no session');
  // The note goes with A.
  w.hook({ hook_event_name: 'SessionEnd', session_id: A }, ['end']);
  assert.equal(call('a1111aaaa'), 0);
  const hooks = JSON.parse(readFileSync(join(ROOT, 'hooks/hooks.json'), 'utf8')).hooks;
  assert.ok(hooks.SubagentStart?.some((h) => h.hooks.some((x) => /guard\.mjs" agent$/.test(x.command))));
});
