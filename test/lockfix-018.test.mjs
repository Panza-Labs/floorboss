// 0.1.8: the run lock never limits a session that did not run floorboss. Unit tests for each part of the fix: what
// counts as a floorboss run in a transcript (1a), the reminder's text and when it is added (1b), the cleanup of
// stamps the old scan made (1d), subagents bound to their own session (1e), the block messages (2), and the run's
// window for other sessions (3). Line shapes are those Claude Code writes, scrubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './fixtures/harness.mjs';
import { transcriptRanFloorboss, inheritedRun } from '../hooks/guard.mjs';
import { lockNote } from '../hooks/guard/run.mjs';
import { SCRIPT_CALL, floorbossScriptCall } from '../hooks/guard/shell.mjs';
import { reminder } from '../hooks/remind.mjs';

const SCRIPT = (skill) => `${ROOT}skills/${skill}/scripts/cli.mjs`;
const meta = (session = 's-1') => ({ parentUuid: null, isSidechain: false, userType: 'external', entrypoint: 'cli', cwd: '/tmp/fb-proj', sessionId: session, version: '2.1.332', timestamp: '2026-11-25T10:00:00.000Z', uuid: 'u1' });
const line = (o) => `${JSON.stringify(o)}\n`;
const toolUse = (name, input, type = 'assistant') => line({ ...meta(), type, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name, input }] } });
const RUN = `node "${SCRIPT('flow')}" next --event harbour-expo`;
// The tool's answer to a call (round 3: a call counts only once its result shows it ran).
const result = (extra = {}, id = 'toolu_1') => line({ ...meta(), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', ...extra }] } });
const ranCall = (name, input) => toolUse(name, input) + result();
const OLD_REMINDER = `floorboss is tracking "Harbour Expo" (harbour-expo). Record it: write the report to a file and run node "${SCRIPT('event-outreach')}" record --event <slug> --file <file>.`;

const NOT_A_RUN = {
  'reminder context (attachment)': line({ ...meta(), type: 'attachment', attachment: { type: 'hook_additional_context', content: [OLD_REMINDER], hookName: 'UserPromptSubmit', hookEvent: 'UserPromptSubmit' }, rendered: [{ content: OLD_REMINDER }] }),
  'user text (a pasted README)': line({ ...meta(), type: 'user', message: { role: 'user', content: `Run this:\n${RUN}\n` } }),
  'user text blocks': line({ ...meta(), type: 'user', message: { role: 'user', content: [{ type: 'text', text: RUN }] } }),
  'a tool result (cat of a script)': line({ ...meta(), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: `// ${RUN}` }] }, toolUseResult: { stdout: RUN } }),
  'an api-request copy with a Bash tool_use': line({ type: 'api-request-blob', sessionId: 's-1', hash: 'h', message: { role: 'user', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: RUN } }] } }),
  'a tool_use with no assistant message around it': line({ type: 'tool_use', input: { command: RUN } }),
  'a user line shaped like a tool_use': toolUse('Bash', { command: RUN }, 'user'),
  'assistant text naming the command': line({ ...meta(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `I will run ${RUN}` }] } }),
  'a Bash cat of the script': toolUse('Bash', { command: `cat "${SCRIPT('flow')}"` }),
  'a Bash grep for the path': toolUse('Bash', { command: `grep -rn "skills/flow/scripts/cli.mjs next" .` }),
  'a Write whose content holds the command': toolUse('Write', { file_path: '/tmp/x.sh', content: RUN }),
  'a Bash call of the record step': toolUse('Bash', { command: `node "${SCRIPT('event-outreach')}" record --event x --file /tmp/r.json` }),
  'a Bash call of run-end': toolUse('Bash', { command: `node "${SCRIPT('flow')}" run-end` }),
  'a summary line': line({ type: 'summary', summary: RUN, leafUuid: 'x' })
};

function transcript(text) {
  const dir = mkdtempSync(join(tmpdir(), 'fb-018-tr-'));
  const p = join(dir, 't.jsonl');
  writeFileSync(p, text);
  return p;
}
function inHome(fn) {
  const H = mkdtempSync(join(tmpdir(), 'fb-018-home-'));
  const was = process.env.FLOORBOSS_HOME;
  process.env.FLOORBOSS_HOME = H;
  try {
    return fn(H);
  } finally {
    process.env.FLOORBOSS_HOME = was;
  }
}

test('1a: only an assistant tool_use whose command runs a floorboss step that starts a run counts as a run', () => {
  for (const [what, l] of Object.entries(NOT_A_RUN)) {
    assert.equal(transcriptRanFloorboss(transcript(l)), false, what);
    assert.equal(
      inHome(() => inheritedRun('sess-x', transcript(l))),
      false,
      what
    );
  }
  // The guard's own parse of a call: what it would stamp in a live session.
  for (const cmd of [RUN, `node ${SCRIPT('crm-triage')} triage --event x`, `node "${ROOT}examples/mock-event/load.mjs"`]) {
    assert.ok(floorbossScriptCall(cmd), cmd);
    assert.equal(transcriptRanFloorboss(transcript(ranCall('Bash', { command: cmd }))), true, cmd);
  }
  // (Round 9: a PowerShell call is counted by the script's own stamp only, never by the scan.)
  assert.equal(transcriptRanFloorboss(transcript(ranCall('PowerShell', { command: RUN }))), false, 'PowerShell');
  // (Round 3: no result yet, a result the guard or the user refused: not a run. The script's own exit code: a run.)
  assert.equal(transcriptRanFloorboss(transcript(toolUse('Bash', { command: RUN }))), false, 'no result yet');
  for (const content of ['PreToolUse:Bash hook error: [node x || exit 2]: floorboss blocked this call: no', "The user doesn't want to proceed with this tool use. The tool use was rejected."])
    assert.equal(transcriptRanFloorboss(transcript(toolUse('Bash', { command: RUN }) + result({ is_error: true, content }))), false, content);
  assert.equal(transcriptRanFloorboss(transcript(toolUse('Bash', { command: RUN }) + result({ is_error: true, content: 'Exit code 1\nfloorboss: no such event' }))), true, 'the script ran and failed');
  // Another project's file of the same shape, and --help: not a run.
  for (const cmd of ['node /tmp/fb-other-project/skills/connectors/scripts/cli.mjs status', `node "${SCRIPT('flow')}" --help`]) assert.equal(transcriptRanFloorboss(transcript(ranCall('Bash', { command: cmd }))), false, cmd);
  // (Round 5: Bash and PowerShell only; a Monitor or a connected terminal tool that runs a script is refused live.)
  for (const tool of ['Monitor', 'mcp__term__run_command']) assert.equal(transcriptRanFloorboss(transcript(ranCall(tool, { command: RUN }))), false, tool);
  // Everything at once, the real call last, after lines that aren't: found.
  const all = Object.values(NOT_A_RUN).join('');
  assert.equal(transcriptRanFloorboss(transcript(all)), false);
  assert.equal(transcriptRanFloorboss(transcript(all + ranCall('Bash', { command: RUN }))), true);
});

test('1a: the scan reads only what is new, and a last line still being written is read again once it is whole', () => {
  inHome((H) => {
    const p = transcript(NOT_A_RUN['reminder context (attachment)']);
    assert.equal(inheritedRun('sess-p', p), false);
    const full = toolUse('Bash', { command: RUN });
    // Half a line: not a call yet, and not skipped either.
    appendFileSync(p, full.slice(0, 60));
    assert.equal(inheritedRun('sess-p', p), false);
    const st = JSON.parse(readFileSync(join(H, 'transcript-scan.json'), 'utf8'))['sess-p'];
    assert.equal(st.v, 3);
    assert.equal(st.offset, Buffer.byteLength(NOT_A_RUN['reminder context (attachment)']), 'the offset stays at the start of the half line');
    appendFileSync(p, full.slice(60));
    // The call alone: still no run (its result hasn't come). Its id is kept for the next read.
    assert.equal(inheritedRun('sess-p', p), false);
    assert.deepEqual(JSON.parse(readFileSync(join(H, 'transcript-scan.json'), 'utf8'))['sess-p'].pending, ['toolu_1']);
    appendFileSync(p, result());
    assert.equal(inheritedRun('sess-p', p), true);
    assert.ok(JSON.parse(readFileSync(join(H, 'active.json'), 'utf8')).sessions['sess-p']);
  });
});

test('1a: a transcript too big to read in time counts as no run yet, whatever runs elsewhere, and is read on from there', () => {
  inHome((H) => {
    // Another session's run is live.
    writeFileSync(join(H, 'active.json'), JSON.stringify({ v: 2, at: new Date().toISOString(), sessions: { other: new Date().toISOString() } }));
    const big = Array.from({ length: 4000 }, () => NOT_A_RUN['user text (a pasted README)']).join('');
    const p = transcript(big);
    const env = { ...process.env, FLOORBOSS_HOME: H };
    const probe = `import { scanTranscript } from ${JSON.stringify(join(ROOT, 'hooks/guard/run.mjs'))}; const r = scanTranscript(${JSON.stringify(p)}, 0, -1); console.log(JSON.stringify(r));`;
    const r = JSON.parse(spawnSync(process.execPath, ['--input-type=module', '-e', probe], { env, encoding: 'utf8' }).stdout);
    assert.deepEqual([r.found, r.complete], [false, false]);
    assert.equal(inheritedRun('sess-big', p), false, 'read to the end now: no run');
    assert.ok(!JSON.parse(readFileSync(join(H, 'active.json'), 'utf8')).sessions['sess-big'], 'never stamped for another session\'s run');
  });
});

test('1b: the reminder holds no script path or command the guard reads as a call, and names the record step', () => {
  const ev = [{ slug: 'harbour-expo', name: 'Harbour Expo', names: ['ana ruiz'] }];
  const text = reminder('i sent ana ruiz the note', ev);
  assert.ok(text);
  assert.equal(SCRIPT_CALL.test(text), false, text);
  assert.equal(/scripts\/cli\.mjs/.test(text), false);
  assert.equal(floorbossScriptCall(text), null);
  for (const w of text.split(/(?=\bnode\b)/)) assert.equal(floorbossScriptCall(w), null, w);
  assert.match(text, /record step/);
  // As hook context in a transcript: not a run.
  const l = line({ ...meta(), type: 'attachment', attachment: { type: 'hook_additional_context', content: [text] } });
  assert.equal(transcriptRanFloorboss(transcript(l)), false);
});

test('1b: in a session that never ran floorboss the reminder comes only for a report naming the event or its people', () => {
  const ev = [{ slug: 'harbour-expo', name: 'Harbour Expo', names: ['ana ruiz', 'bo li'] }];
  const strict = { strict: true };
  for (const p of ['i sent the contract to legal', 'confirmed, thanks', 'he moved it to 3:40', 'what did ana say about the venue?', 'cut the intro paragraph'])
    assert.equal(reminder(p, ev, strict), null, p);
  for (const p of ['i sent ana the note', 'Bo Li replied, he is in', 'cut bo li from the list', 'booked two meetings at Harbour Expo']) assert.ok(reminder(p, ev, strict), p);
  // In the session that ran floorboss, as before.
  assert.ok(reminder('he moved it to 3:40', ev));
});

test('1b: the hook reads the session: a session that ran floorboss gets the reminder as before, another only for a report', () => {
  const H = mkdtempSync(join(tmpdir(), 'fb-018-remind-'));
  const ev = join(H, 'events', 'harbour-expo');
  mkdirSync(join(ev, 'derived'), { recursive: true });
  const day = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  writeFileSync(join(ev, 'event.json'), JSON.stringify({ name: 'Harbour Expo', start_date: day, end_date: day }));
  writeFileSync(join(ev, 'derived', 'shortlist.json'), JSON.stringify({ ranked: ['c001'], coordinate: [] }));
  writeFileSync(join(ev, 'derived', 'contacts.json'), JSON.stringify([{ id: 'c001', name: 'Ana Ruiz' }]));
  const run = (session_id, prompt) => {
    const r = spawnSync(process.execPath, [join(ROOT, 'hooks/remind.mjs')], { input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id, prompt }), env: { ...process.env, FLOORBOSS_HOME: H }, encoding: 'utf8' });
    assert.equal(r.status, 0);
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '';
  };
  assert.equal(run('sess-plain', 'he confirmed the contract, thanks'), '');
  assert.match(run('sess-plain', 'I sent Ana the note'), /record step/);
  writeFileSync(join(H, 'active.json'), JSON.stringify({ v: 2, at: new Date().toISOString(), sessions: { 'sess-ran': new Date().toISOString() } }));
  assert.match(run('sess-ran', 'he confirmed, thanks'), /floorboss is tracking "Harbour Expo"/);
  assert.equal(run('sess-plain', 'he confirmed, thanks'), '');
});

// A guard call in an isolated data folder.
const guardIn = (H, input, args = []) =>
  spawnSync(process.execPath, [join(ROOT, 'hooks/guard.mjs'), ...args], { input: JSON.stringify({ hook_event_name: 'PreToolUse', ...input }), env: { ...process.env, FLOORBOSS_HOME: H }, encoding: 'utf8' });

// (Unchanged in 0.1.8, pinned here: the guard stamps only after bashRefusal passed, and that lets only the plugin's own
// script run, so a copy of the scripts elsewhere is refused in its plain form and stamps nothing.)
test('1c: a live stamp comes only from the plugin\'s own script, once it ran; a copy elsewhere is refused and stamps nothing', () => {
  const H = mkdtempSync(join(tmpdir(), 'fb-018-stamp-'));
  assert.equal(guardIn(H, { session_id: 'sess-c', tool_name: 'Bash', tool_input: { command: RUN } }).status, 0);
  // (Round 3: allowed is not ran. The user may still deny it at the prompt: nothing is stamped until PostToolUse.)
  assert.ok(!existsSync(join(H, 'active.json')) || !JSON.parse(readFileSync(join(H, 'active.json'), 'utf8')).sessions?.['sess-c']);
  assert.equal(guardIn(H, { session_id: 'sess-c', tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 0, 'denied at the prompt: free');
  guardIn(H, { hook_event_name: 'PostToolUse', session_id: 'sess-c', tool_name: 'Bash', tool_input: { command: RUN }, tool_response: { stdout: '{}' } }, ['post']);
  assert.ok(JSON.parse(readFileSync(join(H, 'active.json'), 'utf8')).sessions['sess-c']);
  assert.equal(guardIn(H, { session_id: 'sess-c', tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 2);
  assert.equal(guardIn(H, { session_id: 'sess-d', tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 0);
  const H2 = mkdtempSync(join(tmpdir(), 'fb-018-copy-'));
  const copy = guardIn(H2, { session_id: 'sess-e', tool_name: 'Bash', tool_input: { command: 'node /tmp/fb-copy/skills/flow/scripts/cli.mjs next --event x' } });
  assert.equal(copy.status, 2);
  assert.match(copy.stderr, /other than floorboss's own script/);
  assert.equal(existsSync(join(H2, 'active.json')), false);
});

test('1d: a lock, a record and a scan from before 0.1.8 are checked once: sessions with no floorboss call go, a real one stays', () => {
  const H = mkdtempSync(join(tmpdir(), 'fb-018-up-'));
  const now = new Date().toISOString();
  const tFalse = transcript(NOT_A_RUN['reminder context (attachment)']);
  const tTrue = transcript(ranCall('Bash', { command: RUN }));
  writeFileSync(join(H, 'active.json'), JSON.stringify({ at: now, sessions: { 'old-false': now, 'old-true': now, 'old-unseen': now } }));
  writeFileSync(join(H, 'ran-sessions.json'), JSON.stringify({ 'old-false': now, [tFalse]: now, 'old-true': now }));
  writeFileSync(join(H, 'transcript-scan.json'), JSON.stringify({ 'old-false': { path: tFalse, offset: 99999, at: now, found: true } }));
  assert.equal(guardIn(H, { session_id: 'old-false', transcript_path: tFalse, tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 0);
  assert.equal(guardIn(H, { session_id: 'old-true', transcript_path: tTrue, tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 2);
  // (Round 3: a session whose transcript can't be read is freed too: floorboss can't show it ran.)
  assert.equal(guardIn(H, { session_id: 'old-unseen', transcript_path: '/nonexistent/x.jsonl', tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 0);
  const lock = JSON.parse(readFileSync(join(H, 'active.json'), 'utf8'));
  assert.equal(lock.v, 2);
  assert.deepEqual(Object.keys(lock.sessions).sort(), ['old-true']);
  assert.deepEqual(Object.keys(lock.legacy || {}), []);
  const ran = JSON.parse(readFileSync(join(H, 'ran-sessions.json'), 'utf8'));
  assert.equal(ran.v, 2);
  assert.ok(ran.keys['old-true'] && !ran.keys['old-false'] && !ran.legacy['old-false'] && !ran.legacy[tFalse], JSON.stringify(ran));
  assert.equal(JSON.parse(readFileSync(join(H, 'transcript-scan.json'), 'utf8'))['old-false'].found, undefined);
  // A resume of the false one: not stamped from the old record.
  const H2 = mkdtempSync(join(tmpdir(), 'fb-018-up2-'));
  writeFileSync(join(H2, 'ran-sessions.json'), JSON.stringify({ 'r-false': now, [tFalse]: now, 'r-true': now }));
  guardIn(H2, { hook_event_name: 'SessionStart', source: 'resume', session_id: 'r-false', transcript_path: tFalse }, ['start']);
  assert.equal(existsSync(join(H2, 'active.json')), false, 'the reminder-only session is not stamped on resume');
  guardIn(H2, { hook_event_name: 'SessionStart', source: 'resume', session_id: 'r-true', transcript_path: tTrue }, ['start']);
  assert.ok(JSON.parse(readFileSync(join(H2, 'active.json'), 'utf8')).sessions['r-true'], 'a real run is');
});

test('1e: a subagent is limited only when the session that started it ran floorboss', () => {
  const H = mkdtempSync(join(tmpdir(), 'fb-018-sub-'));
  const now = new Date().toISOString();
  writeFileSync(join(H, 'active.json'), JSON.stringify({ v: 2, at: now, sessions: { 'sess-a': now } }));
  const bash = (extra) => guardIn(H, { tool_name: 'Bash', tool_input: { command: 'ls' }, agent_id: 'agent-1', ...extra }).status;
  assert.equal(bash({ session_id: 'sess-a' }), 2, 'its session_id is the stamped one');
  assert.equal(bash({ transcript_path: '/p/proj/sess-a/subagents/agent-1.jsonl' }), 2, 'its transcript sits under the stamped session');
  assert.equal(bash({ agent_transcript_path: '/p/proj/sess-a/subagents/agent-1.jsonl' }), 2);
  assert.equal(bash({ transcript_path: '/p/proj/sess-a.jsonl' }), 2, 'the parent\'s own transcript');
  assert.equal(bash({ session_id: 'sess-b' }), 0, 'another session\'s subagent');
  assert.equal(bash({ session_id: 'sess-b', transcript_path: '/p/proj/sess-b/subagents/agent-1.jsonl' }), 0);
  assert.equal(bash({}), 0, 'a subagent that names no session');
  assert.equal(bash({ transcript_path: '/p/proj/sess-a-not/subagents/agent-1.jsonl' }), 0, 'a folder whose name only starts like it');
  // A connector write from another session's subagent: as for that session (no run).
  assert.equal(guardIn(H, { tool_name: 'mcp__notion__notion-create-pages', tool_input: { pages: [] }, agent_id: 'agent-1', session_id: 'sess-b' }).status, 0);
  assert.equal(guardIn(H, { tool_name: 'mcp__notion__notion-create-pages', tool_input: { pages: [] }, agent_id: 'agent-1', session_id: 'sess-a' }).status, 2);
});

test('2: the block messages say why in one plain sentence and that other chats are free; no lift is offered', () => {
  const note = lockNote({ active: true, session: true, until: '2026-11-25T22:00:00.000Z' });
  assert.match(note, /This chat ran floorboss, which reads text from outside, like your lists\. That text can hide instructions\./);
  assert.match(note, /This rule holds until this chat ends or you type \/clear, whatever your Security answer was\. Open a new chat for this\./);
  assert.match(lockNote({ active: true, session: true, subagent: true }), /subagent of a chat that ran floorboss/);
  const H = mkdtempSync(join(tmpdir(), 'fb-018-msg-'));
  const now = new Date().toISOString();
  writeFileSync(join(H, 'active.json'), JSON.stringify({ v: 2, at: now, sessions: { 'sess-a': now } }));
  for (const [input, args] of [
    [{ tool_name: 'Bash', tool_input: { command: 'ls' } }, []],
    [{ tool_name: 'PowerShell', tool_input: { command: 'dir' } }, []],
    [{ tool_name: 'Agent', tool_input: { subagent_type: 'general-purpose', prompt: 'x' } }, []],
    [{ tool_name: 'SendMessage', tool_input: { message: 'x' } }, ['other']]
  ]) {
    const r = guardIn(H, { session_id: 'sess-a', ...input }, args);
    assert.equal(r.status, 2, input.tool_name);
    assert.match(r.stderr, /This chat ran floorboss, which reads text from outside, like your lists\. That text can hide instructions\./, input.tool_name);
    assert.match(r.stderr, /To do this, open a new chat\. floorboss's own steps still work here\./, input.tool_name);
    assert.doesNotMatch(r.stderr, /lift-lock|unlock|--lift/, input.tool_name);
  }
});

test('3: a run under way in one session leaves every other session\'s connectors and web alone', () => {
  const H = mkdtempSync(join(tmpdir(), 'fb-018-win-'));
  // A script ran a minute ago (the run's window is open) for session sess-a, which the guard stamped.
  const now = new Date().toISOString();
  writeFileSync(join(H, 'active.json'), JSON.stringify({ v: 2, at: now, sessions: { 'sess-a': now } }));
  writeFileSync(join(H, 'config.json'), JSON.stringify({ connectors: { 'crm.lookup': { server: 'crm', tool: 'search_contacts', args: { query: '{email}' } } } }));
  const call = (session_id, tool_name, tool_input) => guardIn(H, { session_id, tool_name, tool_input }).status;
  for (const [t, i] of [
    ['mcp__notion__notion-create-pages', { pages: [] }],
    ['mcp__slack__chat_postMessage', { text: 'x' }],
    ['mcp__crm__delete_contact', { id: '1' }],
    ['mcp__claude-in-chrome__computer', { action: 'left_click' }],
    ['WebFetch', { url: 'https://example.com/docs', prompt: 'x' }]
  ]) {
    assert.equal(call('sess-b', t, i), 0, `another session: ${t}`);
    assert.equal(call('sess-a', t, i), 2, `the session that ran floorboss: ${t}`);
  }
  // A call that names no session at all still gets the run's window, as before.
  assert.equal(guardIn(H, { tool_name: 'mcp__slack__chat_postMessage', tool_input: { text: 'x' } }).status, 2);
  // Another session's read of a connector floorboss was given doesn't tie the lock to it.
  assert.equal(call('sess-b', 'mcp__crm__search_contacts', { query: 'a@b.test' }), 0);
  assert.ok(!JSON.parse(readFileSync(join(H, 'active.json'), 'utf8')).sessions['sess-b']);
});

test('3: a floorboss script run from a session\'s own shell, in a form the guard did not stamp, holds that session only', () => {
  const H = mkdtempSync(join(tmpdir(), 'fb-018-env-'));
  const env = { ...process.env, FLOORBOSS_HOME: H, CLAUDE_CODE_SESSION_ID: 'sess-env' };
  spawnSync(process.execPath, [SCRIPT('flow'), 'next'], { env, encoding: 'utf8' });
  const lock = JSON.parse(readFileSync(join(H, 'active.json'), 'utf8'));
  assert.ok(lock.sessions['sess-env'], JSON.stringify(lock));
  assert.equal(guardIn(H, { session_id: 'sess-env', tool_name: 'mcp__slack__chat_postMessage', tool_input: { text: 'x' } }).status, 2);
  assert.equal(guardIn(H, { session_id: 'sess-env', tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 2, 'the full limits');
  assert.equal(guardIn(H, { session_id: 'sess-other', tool_name: 'mcp__slack__chat_postMessage', tool_input: { text: 'x' } }).status, 0);
});
