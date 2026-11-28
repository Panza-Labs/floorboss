// 0.1.8, third review round. (1) A session is stamped only by evidence that a run-starting script really ran: the
// script's own stamp, the guard's stamp once the call ran (PostToolUse), or a transcript call whose result shows it ran.
// A call the guard refused or the user denied stamps nothing. (2) The Monitor/terminal-tool refusal reads only a script
// in command position. (3) A lock that can't be read is decided per session. (4) cd into the scripts folder and
// quote-split words are read. Nits: a noted agent id never binds an input that names a session; only this plugin's
// scripts count; lock writes merge under a lock; a legacy stamp with no transcript is freed; scans are capped per call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { ROOT } from './fixtures/harness.mjs';
import { scriptElsewhereRefusal } from '../hooks/guard/shell.mjs';
import { transcriptRanFloorboss } from '../hooks/guard.mjs';

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const SCRIPT = (skill) => `${ROOT}skills/${skill}/scripts/cli.mjs`;
const DIR = `${ROOT}skills/flow/scripts`;
const RUN = `node "${SCRIPT('flow')}" next --event harbour-expo`;
const line = (o) => `${JSON.stringify(o)}\n`;
const call = (session, name, input, id) => line({ type: 'assistant', sessionId: session, cwd: '/tmp', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const result = (id, extra = {}) => line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', ...extra }] } });
const HOOK_REFUSED = { is_error: true, content: 'PreToolUse:Bash hook error: [node x || exit 2]: floorboss blocked this call: no' };
const DENIED = { is_error: true, content: "The user doesn't want to proceed with this tool use. The tool use was rejected." };

function world() {
  const base = mkdtempSync(join(tmpdir(), 'fb-018r3-'));
  const H = join(base, '.floorboss');
  mkdirSync(H, { recursive: true });
  const proj = join(base, '.claude', 'projects', '-tmp-proj');
  mkdirSync(join(proj, A, 'subagents'), { recursive: true });
  const t = { [A]: join(proj, `${A}.jsonl`), [B]: join(proj, `${B}.jsonl`) };
  writeFileSync(t[A], call(A, 'Bash', { command: RUN }, 'toolu_a1') + result('toolu_a1'));
  writeFileSync(t[B], line({ type: 'user', sessionId: B, message: { role: 'user', content: 'hello' } }));
  const env = { ...process.env, FLOORBOSS_HOME: H, HOME: base, CLAUDE_CONFIG_DIR: join(base, '.claude') };
  delete env.CLAUDE_CODE_SESSION_ID;
  const hook = (input, args = []) => spawnSync(process.execPath, [join(ROOT, 'hooks/guard.mjs'), ...args], { input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_use_id: `toolu_${Math.random().toString(36).slice(2)}`, ...input }), env, encoding: 'utf8' });
  const as = (session, tool_name, tool_input, args = []) => hook({ session_id: session, transcript_path: t[session], tool_name, tool_input }, args).status;
  const lock = () => {
    try {
      return JSON.parse(readFileSync(join(H, 'active.json'), 'utf8'));
    } catch {
      return null;
    }
  };
  return { base, H, proj, t, env, hook, as, lock };
}

test('R3-1: a floorboss call the guard refused, or the user denied, stamps nothing; one that ran stamps at PostToolUse', () => {
  // N1: the pipe form, refused.
  const w = world();
  const pipe = `${RUN} | head -50`;
  appendFileSync(w.t[B], call(B, 'Bash', { command: pipe }, 'toolu_p') + result('toolu_p', HOOK_REFUSED));
  assert.equal(w.as(B, 'Bash', { command: pipe }), 2);
  assert.equal(w.as(B, 'Bash', { command: 'ls' }), 0, 'N1: B after its refused call');
  // N2: a Monitor call with the script, refused.
  appendFileSync(w.t[B], call(B, 'Monitor', { command: RUN }, 'toolu_m') + result('toolu_m', HOOK_REFUSED));
  assert.equal(w.as(B, 'Monitor', { command: RUN }), 2);
  assert.equal(w.as(B, 'Bash', { command: 'ls' }), 0, 'N2: B after its refused Monitor call');
  // N3: a plain call let through, then denied at the prompt: no PostToolUse; the transcript shows the denial.
  assert.equal(w.as(B, 'Bash', { command: RUN }), 0);
  appendFileSync(w.t[B], call(B, 'Bash', { command: RUN }, 'toolu_d') + result('toolu_d', DENIED));
  assert.ok(!w.lock()?.sessions?.[B], JSON.stringify(w.lock()));
  assert.equal(w.as(B, 'Bash', { command: 'ls' }), 0, 'N3: B after a call the user denied');
  // A PostToolUseFailure that is only a denial or a hook's refusal stamps nothing either.
  w.hook({ hook_event_name: 'PostToolUseFailure', session_id: B, tool_name: 'Bash', tool_input: { command: RUN }, error: DENIED.content }, ['post']);
  assert.equal(w.as(B, 'Bash', { command: 'ls' }), 0);
  // The call that ran: PostToolUse stamps, and the next call is held.
  w.hook({ hook_event_name: 'PostToolUse', session_id: B, tool_name: 'Bash', tool_input: { command: RUN }, tool_response: { stdout: '{}' } }, ['post']);
  assert.ok(w.lock().sessions[B]);
  assert.equal(w.as(B, 'Bash', { command: 'ls' }), 2);
  // The script failed with its own exit code: it ran, so it stamps (PostToolUseFailure).
  const w2 = world();
  w2.hook({ hook_event_name: 'PostToolUseFailure', session_id: A, tool_name: 'Bash', tool_input: { command: RUN }, error: 'Exit code 1\nfloorboss: no such event' }, ['post']);
  assert.ok(w2.lock().sessions[A]);
});

test('R3-1: a real run in A holds A\'s very next call, from the script\'s own stamp alone and from PostToolUse alone', () => {
  const w = world();
  spawnSync(process.execPath, [SCRIPT('flow'), 'next'], { env: { ...w.env, CLAUDE_CODE_SESSION_ID: A }, encoding: 'utf8' });
  writeFileSync(w.t[A], '');
  assert.equal(w.as(A, 'Bash', { command: 'ls' }), 2, 'the script stamped A');
  const w2 = world();
  writeFileSync(w2.t[A], '');
  w2.hook({ hook_event_name: 'PostToolUse', session_id: A, tool_name: 'Bash', tool_input: { command: RUN }, tool_response: { stdout: '{}' } }, ['post']);
  assert.equal(w2.as(A, 'Bash', { command: 'ls' }), 2, 'PostToolUse stamped A');
  // A script run with --help, or a mistyped command, starts no run.
  const w3 = world();
  spawnSync(process.execPath, [SCRIPT('flow'), '--help'], { env: { ...w3.env, CLAUDE_CODE_SESSION_ID: B }, encoding: 'utf8' });
  w3.hook({ hook_event_name: 'PostToolUse', session_id: B, tool_name: 'Bash', tool_input: { command: `node "${SCRIPT('flow')}" --help` }, tool_response: { stdout: '' } }, ['post']);
  assert.ok(!w3.lock()?.sessions?.[B], JSON.stringify(w3.lock()));
});

test('R3-2: the refusal reads a script in command position only; a mention never refuses', () => {
  const p = 'node skills/flow/scripts/cli.mjs next';
  const pass = [
    ['mcp__ide__executeCode', { code: `print("docs say: node ${SCRIPT('flow')} next")` }],
    ['mcp__claude_ai_Notion__notion-create-pages', { input: `notes: node ${SCRIPT('flow')} next` }],
    ['mcp__slack__post', { args: ['--text', `see node ${SCRIPT('flow')} next`] }],
    ['mcp__github__create_issue', { title: 't', body: `Repro: ${p}` }]
  ];
  for (const [tool, input] of pass) assert.equal(scriptElsewhereRefusal(tool, input, ROOT), null, `${tool} ${JSON.stringify(input)}`);
  const refuse = [
    ['Monitor', { command: RUN }],
    ['Monitor', { command: `cd "${DIR}" && node cli.mjs next --event x` }],
    ['mcp__term__run_command', { command: `cd "${DIR}" && node cli.mjs next --event x` }],
    ['mcp__term__exec', { cmd: `n''ode "${DIR}/cli.mjs" next --event x` }],
    ['mcp__term__exec', { command: `bash -c 'node "${DIR}/cli.mjs" next'` }],
    ['mcp__term__exec', { argv: ['node', `${DIR}/cli.mjs`, 'next'] }],
    ['mcp__term__exec', { command: `ls; node ${SCRIPT('crm-triage')} triage --event x` }],
    // (Round 4: code, input and line are read again, in command position.)
    ['mcp__x__annotate', { line: `node ${SCRIPT('flow')} next` }],
    // (Round 8: a Monitor command that names a script folder and isn't one plain call is refused, as the same command
    // in Bash is, by the raw-text backstop. A refusal, never a lock.)
    ['Monitor', { command: `grep -n "node ${SCRIPT('flow')}" README.md` }],
    ['Monitor', { command: `git log -p -- ${SCRIPT('flow')} | grep node` }]
  ];
  for (const [tool, input] of refuse) assert.ok(scriptElsewhereRefusal(tool, input, '/tmp'), `${tool} ${JSON.stringify(input)}`);
  // Through the guard, in a session with no run: the mentions pass.
  const w = world();
  for (const [tool, input] of pass) assert.equal(w.as(B, tool, input), 0, tool);
});

test('R3-3: a lock that can\'t be read is decided per session: B is free, A (its transcript shows a run) is held', () => {
  for (const [shape, body] of [['garbage', '{not json'], ['empty', ''], ['null', 'null'], ['list', '[]'], ['no time', JSON.stringify({ v: 2, sessions: {} })], ['bad time', JSON.stringify({ v: 2, at: 'x', sessions: {} })], ['folder', null]]) {
    const w = world();
    if (body === null) mkdirSync(join(w.H, 'active.json'));
    else writeFileSync(join(w.H, 'active.json'), body);
    for (const [tool, input] of [['WebFetch', { url: 'https://example.com/docs', prompt: 'x' }], ['WebSearch', { query: 'venues\nrotterdam' }], ['mcp__claude_ai_Notion__notion-create-pages', { pages: [] }], ['Bash', { command: 'curl -s https://example.com' }]])
      assert.equal(w.as(B, tool, input), 0, `${shape}: B ${tool}`);
    for (const [tool, input] of [['WebFetch', { url: 'https://example.com/docs', prompt: 'x' }], ['mcp__claude_ai_Notion__notion-create-pages', { pages: [] }], ['Bash', { command: 'curl -s https://example.com' }]])
      assert.equal(w.as(A, tool, input), 2, `${shape}: A ${tool}`);
  }
});

test('R3-4: a cd into the scripts folder and quote-split words are refused live, so the scan never needs to count them', () => {
  // (Round 7: the scan counts only the plain call the live stamp reads; these forms are refused live, so they never ran.)
  for (const input of [{ command: `cd "${DIR}" && node cli.mjs next --event x` }, { command: `n''ode "${DIR}/cli.mjs" next --event x` }]) {
    assert.ok(scriptElsewhereRefusal('Monitor', input, '/tmp'), JSON.stringify(input));
    const dir = mkdtempSync(join(tmpdir(), 'fb-018r3-t-'));
    const p = join(dir, 't.jsonl');
    writeFileSync(p, call(A, 'Bash', input, 'toolu_x') + result('toolu_x'));
    assert.equal(transcriptRanFloorboss(p), false, JSON.stringify(input));
  }
});

test('R3-5/7: a noted agent id never binds an input naming a session; only this plugin\'s scripts count', () => {
  const w = world();
  w.hook({ hook_event_name: 'PostToolUse', session_id: A, tool_name: 'Bash', tool_input: { command: RUN }, tool_response: { stdout: '{}' } }, ['post']);
  w.hook({ hook_event_name: 'SubagentStart', session_id: A, transcript_path: w.t[A], agent_id: 'a1234' }, ['agent']);
  assert.equal(w.hook({ session_id: B, agent_id: 'a1234', transcript_path: w.t[B], tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 0, 'names B');
  assert.equal(w.hook({ agent_id: 'a1234', tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 2, 'names no session');
  // Another project's script of the same shape, run in B (it ran: its result is there): B is free.
  const other = 'node /tmp/fb-other-project/skills/connectors/scripts/cli.mjs status';
  appendFileSync(w.t[B], call(B, 'Bash', { command: other }, 'toolu_o') + result('toolu_o'));
  appendFileSync(w.t[B], call(B, 'Bash', { command: `node "${SCRIPT('flow')}" --help` }, 'toolu_h') + result('toolu_h'));
  assert.equal(w.as(B, 'Bash', { command: 'ls' }), 0);
});

test('R3-8: lock writes merge: 20 scripts stamping their own sessions at once lose none', async () => {
  const w = world();
  const ids = Array.from({ length: 20 }, (_, k) => `sess-race-${k}`);
  await Promise.all(
    ids.map(
      (id) =>
        new Promise((res) => {
          const p = spawn(process.execPath, [SCRIPT('flow'), 'next'], { env: { ...w.env, CLAUDE_CODE_SESSION_ID: id }, stdio: 'ignore' });
          p.on('exit', res);
        })
    )
  );
  const got = Object.keys(w.lock().sessions);
  assert.deepEqual(ids.filter((id) => !got.includes(id)), [], 'every session stamped');
});

test('R3-6: a pre-0.1.8 stamp whose transcript is moved, or not named, is freed; a big transcript is read on, capped per call', () => {
  const w = world();
  const now = new Date().toISOString();
  writeFileSync(join(w.H, 'active.json'), JSON.stringify({ at: now, sessions: { [B]: now } }));
  // No transcript named at all (Claude Code sends "" for a session it doesn't keep on disk): dropped too (round 4, plan 1d).
  assert.equal(w.hook({ session_id: B, tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 0, 'no transcript path');
  writeFileSync(join(w.H, 'active.json'), JSON.stringify({ at: now, sessions: { [B]: now } }));
  assert.equal(w.hook({ session_id: B, transcript_path: join(w.proj, 'gone.jsonl'), tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 0, 'moved');
  // A large transcript: one call reads for at most the scan budget, and the next goes on from the offset it kept.
  const big = join(w.proj, 'big.jsonl');
  const filler = line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(2000) }, { type: 'tool_use', id: 't', name: 'Bash', input: { command: `ls -la cli.mjs ${'y'.repeat(1500)}` } }] } });
  writeFileSync(big, filler.repeat(20000));
  const t0 = Date.now();
  assert.equal(w.hook({ session_id: B, transcript_path: big, tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 0);
  assert.ok(Date.now() - t0 < 6000, `${Date.now() - t0} ms`);
  const st = JSON.parse(readFileSync(join(w.H, 'transcript-scan.json'), 'utf8'))[B];
  assert.ok(st.offset > 0, 'an offset is kept');
});
