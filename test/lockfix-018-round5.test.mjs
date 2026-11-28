// 0.1.8, fifth review round. (1) A failed run's error is read from its first line only: the script's output (untrusted
// text) can't make a run that ran look like one that never ran. (2) A heredoc's body is text, not commands (unless it
// feeds a shell); only Bash and PowerShell lines count in the scan; a connected tool's input/code/line is read from its
// first line. (3) A legacy stamp is re-checked against the parent's transcript in the older agent-*.jsonl layout too.
// (4) A live holder of the lock costs a hook a short wait, not 10 seconds. (5) Lookups use own properties only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './fixtures/harness.mjs';
import { failureRan } from '../hooks/guard/run.mjs';
import { scriptElsewhereRefusal } from '../hooks/guard/shell.mjs';

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const DIR = `${ROOT}skills/flow/scripts`;
const RUN = `node "${DIR}/cli.mjs" next --event x`;
const line = (o) => `${JSON.stringify(o)}\n`;
const call = (session, name, input, id, cwd = '/tmp') => line({ type: 'assistant', sessionId: session, cwd, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const result = (id, extra = {}) => line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', ...extra }] } });

function world() {
  const base = mkdtempSync(join(tmpdir(), 'fb-018r5-'));
  const H = join(base, '.floorboss');
  mkdirSync(H, { recursive: true });
  const proj = join(base, '.claude', 'projects', '-tmp-proj');
  mkdirSync(proj, { recursive: true });
  const t = { [A]: join(proj, `${A}.jsonl`), [B]: join(proj, `${B}.jsonl`) };
  writeFileSync(t[A], '');
  writeFileSync(t[B], '');
  const env = { ...process.env, FLOORBOSS_HOME: H, HOME: base, CLAUDE_CONFIG_DIR: join(base, '.claude') };
  delete env.CLAUDE_CODE_SESSION_ID;
  const hook = (input, args = []) => spawnSync(process.execPath, [join(ROOT, 'hooks/guard.mjs'), ...args], { input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_use_id: `toolu_${Math.random().toString(36).slice(2)}`, ...input }), env, encoding: 'utf8' });
  const ls = (session, extra = {}) => hook({ session_id: session, transcript_path: t[session], tool_name: 'Bash', tool_input: { command: 'ls' }, ...extra }).status;
  const lock = () => {
    try {
      return JSON.parse(readFileSync(join(H, 'active.json'), 'utf8'));
    } catch {
      return null;
    }
  };
  return { base, H, proj, t, env, hook, ls, lock };
}

test('R5-1: a failed run is read from its first line; the script\'s output never makes it a call that never ran', () => {
  for (const e of ['Exit code 1\nfloorboss: reading inbox\nSubject: Re: hi -- body: bash: foo: command not found', "Exit code 1\nError: ENOENT: no such file or directory, open '/x/notes.json'", 'Exit code 1\nfloorboss: CRM said: Unknown command', 'Exit code 1\nmailbox: permission denied for label', 'Command timed out after 2m\n... No such file or directory', 'Exit code 1\nok'])
    assert.equal(failureRan(e), true, e);
  for (const e of ['Exit code 127\nzsh: command not found: node', 'Exit code 126', 'zsh: command not found: node', 'zsh: permission denied: ./x', 'Exit code 2\nUnknown command "bogus". Use one of: next, answer', "The user doesn't want to proceed with this tool use.", 'PreToolUse:Bash hook error: floorboss blocked this call'])
    assert.equal(failureRan(e), false, e);
  // A fork whose history shows a run that failed with such output: held.
  const w = world();
  writeFileSync(w.t[A], call(A, 'Bash', { command: RUN }, 'toolu_1') + result('toolu_1', { is_error: true, content: 'Exit code 1\nfloorboss: read 3 replies\nfrom: x  body: bash: zz: command not found' }));
  assert.equal(w.ls(A), 2, 'fork');
  // PostToolUseFailure with no transcript and such output: stamps.
  const w2 = world();
  w2.hook({ hook_event_name: 'PostToolUseFailure', session_id: B, transcript_path: '', tool_name: 'Bash', tool_input: { command: RUN }, error: 'Exit code 1\nreply body: zsh: command not found: foo' }, ['post']);
  assert.ok(w2.lock()?.sessions?.[B], JSON.stringify(w2.lock()));
});

test('R5-2: a heredoc body is text; only Bash and PowerShell lines count; a tool\'s input is read from its first line', () => {
  const w = world();
  // An absolute path in a heredoc body, and a cwd-relative one with the call's cwd in the plugin's scripts folder.
  writeFileSync(w.t[B], call(B, 'Bash', { command: `cat > notes.md <<'EOF'\n${RUN}\nEOF` }, 'toolu_h1') + result('toolu_h1') + call(B, 'Bash', { command: 'cat > n.md <<EOF\nnode cli.mjs next --event x\nEOF' }, 'toolu_h2', DIR) + result('toolu_h2') + call(B, 'Bash', { command: `git commit -F - <<-EOF\n\t${RUN}\n\tEOF` }, 'toolu_h3') + result('toolu_h3'));
  assert.equal(w.ls(B), 0, 'heredoc bodies');
  // A Monitor or connected tool line that ran (an older version let it through): not counted.
  writeFileSync(w.t[B], call(B, 'Monitor', { command: RUN }, 'toolu_m') + result('toolu_m') + call(B, 'mcp__term__run', { command: RUN }, 'toolu_t') + result('toolu_t'));
  assert.equal(w.ls(B), 0, 'not a shell tool');
  // A heredoc that feeds a shell: refused live (so it never ran), and not counted (round 7: the scan counts the plain call only).
  const w2 = world();
  const fed = `bash <<'EOF'\n${RUN}\nEOF`;
  assert.equal(w2.hook({ session_id: A, transcript_path: w2.t[A], tool_name: 'Bash', tool_input: { command: fed } }).status, 2, 'refused live');
  writeFileSync(w2.t[A], call(A, 'Bash', { command: fed }, 'toolu_b') + result('toolu_b'));
  assert.equal(w2.ls(A), 0, 'not counted');
  // The refusal: documentation text with a call on its third line passes; a call on the first line is refused.
  // (Round 6: every line is read, as a terminal would type it: a line that starts with the call is refused. A refusal, never a lock.)
  assert.ok(scriptElsewhereRefusal('mcp__claude_ai_Notion__notion-create-pages', { input: `Setup notes\n\n${RUN}\n` }, '/tmp'));
  assert.equal(scriptElsewhereRefusal('mcp__claude_ai_Notion__notion-create-pages', { input: `Setup notes: run ${RUN} first.` }, '/tmp'), null, 'a mention mid-line');
  assert.ok(scriptElsewhereRefusal('mcp__term__run', { input: RUN }, '/tmp'));
  assert.ok(scriptElsewhereRefusal('Monitor', { command: `cat <<EOF > x\nhi\nEOF\n${RUN}` }, '/tmp'), 'a call after the heredoc');
});

test('R5-3: a legacy stamp is re-checked against the parent\'s transcript in the older agent-*.jsonl layout', () => {
  const now = new Date().toISOString();
  const w = world();
  writeFileSync(w.t[A], call(A, 'Bash', { command: RUN }, 'toolu_1') + result('toolu_1'));
  writeFileSync(join(w.H, 'active.json'), JSON.stringify({ at: now, sessions: { [A]: now } }));
  const old = join(w.proj, 'agent-q1.jsonl');
  writeFileSync(old, '');
  assert.equal(w.hook({ session_id: A, agent_id: 'q1', transcript_path: old, tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 2, 'its parent ran floorboss');
  // No parent transcript anywhere: dropped.
  const w2 = world();
  writeFileSync(join(w2.H, 'active.json'), JSON.stringify({ at: now, sessions: { 'gone-session': now } }));
  writeFileSync(join(w2.proj, 'agent-q2.jsonl'), '');
  assert.equal(w2.hook({ session_id: 'gone-session', agent_id: 'q2', transcript_path: join(w2.proj, 'agent-q2.jsonl'), tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 0);
});

test('R5-4: a live holder of the lock costs a hook a short wait, not ten seconds', () => {
  const w = world();
  const lockDir = join(w.H, 'active-json.lock');
  mkdirSync(lockDir);
  writeFileSync(join(lockDir, 'pid'), String(process.pid));
  try {
    const t0 = Date.now();
    w.hook({ hook_event_name: 'PostToolUse', session_id: A, tool_name: 'Bash', tool_input: { command: RUN }, tool_response: { stdout: '{}' } }, ['post']);
    const ms = Date.now() - t0;
    assert.ok(ms < 4000, `${ms} ms`);
    assert.ok(w.lock()?.sessions?.[A], 'and the stamp is made');
  } finally {
    unlinkSync(join(lockDir, 'pid'));
    rmdirSync(lockDir);
  }
});

test('R5-5: a session id that names an object property is never taken for a stamped session', () => {
  const w = world();
  const now = new Date().toISOString();
  writeFileSync(join(w.H, 'active.json'), JSON.stringify({ v: 2, at: now, sessions: { [A]: now } }));
  for (const id of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) assert.equal(w.hook({ session_id: id, tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 0, id);
});
