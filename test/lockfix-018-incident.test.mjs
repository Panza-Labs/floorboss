// The 0.1.8 incident, end to end against the real guard (node hooks/guard.mjs) in an isolated home. Before 0.1.8, once
// one event was live, the reminder hook added its text (with a floorboss command in it) to every prompt in every
// session, the guard's transcript scan counted that text as a floorboss run, and every session on the machine lost its
// shell, file writes, agents and SendMessage. Session A here really runs floorboss; session B never does: its transcript
// holds only the reminder's context, a pasted README with script paths, a `cat` of a script as a tool result, and a
// copy of a request. The line shapes are those Claude Code writes (scrubbed: no real names, paths or content).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './fixtures/harness.mjs';

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const SCRIPT = (skill) => `${ROOT}skills/${skill}/scripts/cli.mjs`;
const OUTSIDE = '/opt/floorboss-test/notes.md';
const QUERY = 'conference venues\nrotterdam';

const meta = (session, extra = {}) => ({ parentUuid: null, isSidechain: false, userType: 'external', entrypoint: 'cli', cwd: '/tmp/fb-proj', sessionId: session, version: '2.1.332', gitBranch: 'main', timestamp: '2026-11-25T10:00:00.000Z', uuid: 'u-' + Math.random().toString(36).slice(2), ...extra });
const line = (o) => `${JSON.stringify(o)}\n`;
const assistantBash = (session, command, id = 'toolu_01AAAA') =>
  line({ ...meta(session), type: 'assistant', message: { model: 'claude-x', id: 'msg_01', type: 'message', role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command, description: 'x' }, caller: { type: 'direct' } }], stop_reason: 'tool_use' }, wireToolInputs: { [id]: { command, description: 'x' } } });
// The reminder's text as 0.1.5-0.1.7 wrote it, with its command line in it.
const OLD_REMINDER = `floorboss is tracking "Harbour Expo" (harbour-expo). If this message reports what happened with outreach for it, record it in floorboss before anything else: write the report as {"items":[{"who","what"}]} to a file and run node "${SCRIPT('event-outreach')}" record --event <slug> --file <file> (format in ${ROOT}skills/event-outreach/SKILL.md, "Recording what happened"). Read back what it recorded. If the message isn't about that, ignore this.`;
const bTranscript = (session) =>
  [
    line({ ...meta(session), type: 'attachment', attachment: { type: 'hook_additional_context', content: [OLD_REMINDER], hookName: 'UserPromptSubmit', toolUseID: 'hook-1', hookEvent: 'UserPromptSubmit', hookKinds: ['command'] }, rendered: [{ content: OLD_REMINDER }], renderedRole: 'system' }),
    line({ type: 'api-request-blob', sessionId: session, hash: 'h'.repeat(64), message: { role: 'user', content: [{ type: 'text', text: OLD_REMINDER }, { type: 'tool_use', id: 'toolu_x', name: 'Bash', input: { command: `node "${SCRIPT('flow')}" next --event x` } }] } }),
    line({ ...meta(session), type: 'user', message: { role: 'user', content: `Here is the README:\n\n    node "\${CLAUDE_PLUGIN_ROOT}/skills/flow/scripts/cli.mjs" next --event harbour-expo\n    node ${SCRIPT('crm-triage')} triage --event x\n` } }),
    assistantBash(session, `cat "${SCRIPT('flow')}"`, 'toolu_01CAT'),
    line({ ...meta(session), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_01CAT', content: `// usage: node ${SCRIPT('flow')} next --event <slug>\nimport { run } from '../../../lib/args.mjs';` }] }, toolUseResult: { stdout: 'x', stderr: '', interrupted: false } }),
    line({ ...meta(session), type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_01W', name: 'Write', input: { file_path: '/tmp/fb-proj/run.sh', content: `node "${SCRIPT('flow')}" next --event x\n` } }] } })
  ].join('');

function world() {
  const base = mkdtempSync(join(tmpdir(), 'fb-incident-'));
  const H = join(base, '.floorboss');
  mkdirSync(H, { recursive: true });
  const proj = join(base, '.claude', 'projects', '-tmp-fb-proj');
  mkdirSync(join(proj, B, 'subagents'), { recursive: true });
  mkdirSync(join(proj, A, 'subagents'), { recursive: true });
  const tA = join(proj, `${A}.jsonl`);
  const tB = join(proj, `${B}.jsonl`);
  // A's call, and its result: the script ran (round 3: a call counts only once its result shows it ran).
  writeFileSync(tA, assistantBash(A, `node "${SCRIPT('flow')}" next --event harbour-expo`) + line({ ...meta(A), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_01AAAA', content: '{"ok":true}' }] } }));
  writeFileSync(tB, bTranscript(B));
  const subB = join(proj, B, 'subagents', 'agent-b1.jsonl');
  const subA = join(proj, A, 'subagents', 'agent-a1.jsonl');
  writeFileSync(subB, '');
  writeFileSync(subA, '');
  const env = { ...process.env, FLOORBOSS_HOME: H, HOME: base, CLAUDE_CONFIG_DIR: join(base, '.claude') };
  delete env.CLAUDE_CODE_SESSION_ID;
  const hook = (input, args = []) => spawnSync(process.execPath, [join(ROOT, 'hooks/guard.mjs'), ...args], { input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_use_id: `toolu_${Math.random().toString(36).slice(2)}`, ...input }), env, encoding: 'utf8' });
  const calls = (who) => {
    const t = who.session === A ? tA : tB;
    const base = { session_id: who.session, transcript_path: who.transcript || t, ...(who.agent ? { agent_id: who.agent, agent_type: 'general-purpose' } : {}) };
    return {
      bash: hook({ ...base, tool_name: 'Bash', tool_input: { command: 'ls -la' } }),
      write: hook({ ...base, tool_name: 'Write', tool_input: { file_path: OUTSIDE, content: 'x' } }),
      agent: hook({ ...base, tool_name: 'Agent', tool_input: { subagent_type: 'general-purpose', prompt: 'look at the repo' } }),
      send: hook({ ...base, tool_name: 'SendMessage', tool_input: { to: 'someone', message: 'x' } }, ['other']),
      fetch: hook({ ...base, tool_name: 'WebFetch', tool_input: { url: 'https://example.com/docs', prompt: 'x' } }),
      search: hook({ ...base, tool_name: 'WebSearch', tool_input: { query: QUERY } })
    };
  };
  return { base, H, proj, tA, tB, subA, subB, env, hook, calls };
}
const codes = (c) => Object.fromEntries(Object.entries(c).map(([k, r]) => [k, r.status]));
const ALL = (n) => ({ bash: n, write: n, agent: n, send: n, fetch: n, search: n });

test('incident: session A runs floorboss; session B, which never did, keeps every tool; A stays held', () => {
  const w = world();
  // Session A runs a floorboss script: the guard lets the call through and ties the lock to A.
  const run = w.hook({ session_id: A, transcript_path: w.tA, tool_name: 'Bash', tool_input: { command: `node "${SCRIPT('flow')}" next --event harbour-expo` } });
  assert.equal(run.status, 0, run.stderr);
  // The call ran (PostToolUse): the lock is tied to A.
  w.hook({ hook_event_name: 'PostToolUse', session_id: A, transcript_path: w.tA, tool_name: 'Bash', tool_input: { command: `node "${SCRIPT('flow')}" next --event harbour-expo` }, tool_response: { stdout: '{}' } }, ['post']);
  assert.ok(JSON.parse(readFileSync(join(w.H, 'active.json'), 'utf8')).sessions[A], 'A is stamped');
  // The script itself runs too (it refreshes the lock, naming A from Claude Code's environment).
  spawnSync(process.execPath, [SCRIPT('flow'), 'next'], { env: { ...w.env, CLAUDE_CODE_SESSION_ID: A }, encoding: 'utf8' });
  // Session B: every call passes, and B is never stamped.
  const b = w.calls({ session: B });
  assert.deepEqual(codes(b), ALL(0), Object.values(b).map((r) => r.stderr).join('\n'));
  assert.equal(w.hook({ session_id: B, transcript_path: w.tB, tool_name: 'WebSearch', tool_input: { query: 'weather' } }).status, 0);
  const lock = JSON.parse(readFileSync(join(w.H, 'active.json'), 'utf8'));
  assert.ok(!(B in lock.sessions), 'B is not stamped');
  // Session A: the same calls are refused, and say why in one plain sentence, and that other chats are free.
  const a = w.calls({ session: A });
  assert.deepEqual(codes(a), ALL(2), Object.values(a).map((r) => r.stderr).join('\n'));
  for (const k of ['bash', 'agent', 'send', 'write', 'fetch']) {
    assert.match(a[k].stderr, /This chat ran floorboss and read text from your lists, CRM or the web, which can hide instructions\./, k);
    assert.match(a[k].stderr, /Any other chat, or a new one, is not limited\./, k);
  }
  // A subagent of B: not limited. A subagent of A: limited, bound by its session_id or by where its transcript sits.
  assert.deepEqual(codes(w.calls({ session: B, agent: 'agent-b1', transcript: w.subB })), ALL(0));
  assert.deepEqual(codes(w.calls({ session: A, agent: 'agent-a1', transcript: w.subA })), ALL(2));
  const byPath = w.hook({ transcript_path: w.subA, agent_id: 'agent-a1', tool_name: 'Bash', tool_input: { command: 'ls -la' } });
  assert.equal(byPath.status, 2, 'no session_id: bound by the transcript under A');
  assert.match(byPath.stderr, /comes from a subagent of a chat that ran floorboss/);
  assert.equal(w.hook({ transcript_path: w.subB, agent_id: 'agent-b1', tool_name: 'Bash', tool_input: { command: 'ls -la' } }).status, 0, 'a subagent under B');
  assert.equal(w.hook({ agent_id: 'agent-x', tool_name: 'Bash', tool_input: { command: 'ls -la' } }).status, 0, 'a subagent naming no session');
  // A subagent A started (SubagentStart from A) is held by its id even when its input names no session; one B
  // started is not.
  w.hook({ hook_event_name: 'SubagentStart', session_id: A, transcript_path: w.tA, agent_id: 'agent-a2', agent_type: 'general-purpose' }, ['agent']);
  w.hook({ hook_event_name: 'SubagentStart', session_id: B, transcript_path: w.tB, agent_id: 'agent-b2', agent_type: 'general-purpose' }, ['agent']);
  assert.equal(w.hook({ agent_id: 'agent-a2', tool_name: 'Bash', tool_input: { command: 'ls -la' } }).status, 2, 'noted at SubagentStart in A');
  assert.equal(w.hook({ agent_id: 'agent-b2', tool_name: 'Bash', tool_input: { command: 'ls -la' } }).status, 0, 'started in B');
  // B resumed: still free. A resumed after it ended: held again.
  w.hook({ hook_event_name: 'SessionStart', source: 'resume', session_id: B, transcript_path: w.tB }, ['start']);
  assert.equal(w.calls({ session: B }).bash.status, 0);
  w.hook({ hook_event_name: 'SessionEnd', session_id: A }, ['end']);
  assert.equal(existsSync(join(w.H, 'active.json')), false, 'A ended: the lock went with it');
  w.hook({ hook_event_name: 'SessionStart', source: 'resume', session_id: A, transcript_path: w.tA }, ['start']);
  assert.equal(w.calls({ session: A }).bash.status, 2, 'A resumed: held again');
});

test('incident: after the upgrade, a session the old scan stamped is freed and one that ran floorboss stays held', () => {
  const w = world();
  const now = new Date().toISOString();
  const old = new Date(Date.now() - 2 * 3600e3).toISOString();
  // The state 0.1.7 left: both sessions stamped (B only by the reminder's text), in the old formats.
  writeFileSync(join(w.H, 'active.json'), JSON.stringify({ at: old, browser: false, sessions: { [A]: now, [B]: now } }));
  writeFileSync(join(w.H, 'ran-sessions.json'), JSON.stringify({ [A]: now, [w.tA]: now, [B]: now, [w.tB]: now }));
  const size = readFileSync(w.tB).length;
  writeFileSync(join(w.H, 'transcript-scan.json'), JSON.stringify({ [B]: { path: w.tB, offset: size, at: now, found: true }, [A]: { path: w.tA, offset: 10, at: now, found: true } }));
  // A subagent of B, before B itself is seen: free (B's stamp is checked against B's transcript first).
  assert.equal(w.calls({ session: B, agent: 'agent-b1', transcript: w.subB }).bash.status, 0);
  const b = w.calls({ session: B });
  assert.deepEqual(codes(b), ALL(0), Object.values(b).map((r) => r.stderr).join('\n'));
  const a = w.calls({ session: A });
  assert.deepEqual(codes(a), ALL(2));
  const lock = JSON.parse(readFileSync(join(w.H, 'active.json'), 'utf8'));
  assert.ok(lock.sessions[A] && !lock.sessions[B], JSON.stringify(lock));
  // Resumed later: B is not stamped again from the old record; A is.
  w.hook({ hook_event_name: 'SessionEnd', session_id: A }, ['end']);
  w.hook({ hook_event_name: 'SessionStart', source: 'resume', session_id: B, transcript_path: w.tB }, ['start']);
  assert.equal(w.calls({ session: B }).bash.status, 0, 'B resumed: free');
  w.hook({ hook_event_name: 'SessionStart', source: 'resume', session_id: A, transcript_path: w.tA }, ['start']);
  assert.equal(w.calls({ session: A }).bash.status, 2, 'A resumed: held');
  assert.equal(existsSync(join(w.H, 'active.json')), true);
});
