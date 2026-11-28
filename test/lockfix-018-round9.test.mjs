// 0.1.8, ninth review round. (1) PowerShell is read with Bash's rules nowhere: a PowerShell call is counted only by the
// script's own stamp, never at PostToolUse or PostToolUseFailure and never by the transcript scan, so a PowerShell
// command that failed to parse (and ran nothing) can't stamp a session. A Bash plain call still stamps. (2) The
// raw-text backstop matches only this plugin's own skill folder names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './fixtures/harness.mjs';
import { namesScriptsFolder } from '../hooks/guard/shell.mjs';

const R = ROOT.replace(/\/$/, '');
const S = `${R}/skills/flow/scripts/cli.mjs`;
const PS = {
  'quote mismatch': `node ${S} next "\\" ) "`,
  'quote mismatch then rm': `node ${S} next "\\" ; rm x ; "`,
  'trailing comma': `node ${S} next ,`,
  'bare @': `node ${S} next @`,
  'backslash path': `node ${R}/skills/flow\\scripts\\cli.mjs next`,
  'plain-looking': `node ${S} next`
};
const run = (H, input, args = []) =>
  spawnSync(process.execPath, [join(ROOT, 'hooks/guard.mjs'), ...args], { input: JSON.stringify({ session_id: 'sess-r9', cwd: '/tmp', tool_use_id: 'toolu_r9', ...input }), env: { ...process.env, FLOORBOSS_HOME: H }, encoding: 'utf8', cwd: '/tmp' });
const stamped = (H) => existsSync(join(H, 'active.json')) && readFileSync(join(H, 'active.json'), 'utf8').includes('sess-r9');

test('R9-1: a PowerShell call never stamps a session through the guard: not at PostToolUse, not at its failure, not from the transcript', () => {
  for (const [name, command] of Object.entries(PS)) {
    const H = mkdtempSync(join(tmpdir(), 'fb-018r9-'));
    run(H, { hook_event_name: 'PostToolUse', tool_name: 'PowerShell', tool_input: { command }, tool_response: { stdout: '' } }, ['post']);
    run(H, { hook_event_name: 'PostToolUseFailure', tool_name: 'PowerShell', tool_input: { command }, error: 'Exit code 1\nParserError: x' }, ['post']);
    const t = join(H, 'b.jsonl');
    writeFileSync(t, `${JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'PowerShell', input: { command } }] } })}\n${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: 'Exit code 1\nParserError: x' }] } })}\n`);
    assert.equal(run(H, { hook_event_name: 'PreToolUse', transcript_path: t, tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 0, name);
    assert.equal(stamped(H), false, name);
  }
  // A Bash plain call still stamps once it ran.
  const H = mkdtempSync(join(tmpdir(), 'fb-018r9-b-'));
  run(H, { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: `node ${S} next` }, tool_response: { stdout: '' } }, ['post']);
  assert.equal(stamped(H), true);
});

test('R9-2: the backstop names only floorboss\'s own skill folders', () => {
  assert.equal(namesScriptsFolder("grep -rn '${CLAUDE_PLUGIN_ROOT}/skills/x/scripts' .", '/tmp'), false);
  assert.equal(namesScriptsFolder('echo "${CLAUDE_PLUGIN_ROOT}/skills/deploy/scripts/run.mjs" >> hooks.json', '/tmp'), false);
  assert.equal(namesScriptsFolder(`ls ${R}/skills/notours/scripts`, '/tmp'), false);
  assert.equal(namesScriptsFolder('ls ${CLAUDE_PLUGIN_ROOT}/skills/flow/scripts', '/tmp'), true);
  assert.equal(namesScriptsFolder(`cd ${R}/skills/event-outreach/scripts && node cli.mjs todo`, '/tmp'), true);
  const H = mkdtempSync(join(tmpdir(), 'fb-018r9-g-'));
  assert.equal(run(H, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: "grep -rn '${CLAUDE_PLUGIN_ROOT}/skills/x/scripts' ." } }).status, 0);
});
