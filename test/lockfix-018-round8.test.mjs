// 0.1.8, eighth review round. (1) A backslash is a path separator only in PowerShell: a Bash call of
// `skills\flow\…` ran nothing, and the scan never counts it. (2) A raw-text backstop: a command that names one of this
// plugin's script folders and isn't one plain floorboss call is refused, whatever its quotes do. (3) pushd is read like
// cd. (4) eval's arguments are read as a command. (5) PowerShell calls are stamped once they ran, as Bash ones are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './fixtures/harness.mjs';
import { lineCalls } from '../hooks/guard/run.mjs';

const R = ROOT.replace(/\/$/, '');
const tu = (name, command) => JSON.stringify({ type: 'assistant', cwd: '/tmp', message: { content: [{ type: 'tool_use', id: 'toolu_1', name, input: { command } }] } });
const guard = (H, input, cwd = '/tmp', args = []) =>
  spawnSync(process.execPath, [join(ROOT, 'hooks/guard.mjs'), ...args], { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'sess-r8', cwd, tool_use_id: 'toolu_r8', ...input }), env: { ...process.env, FLOORBOSS_HOME: H }, encoding: 'utf8', cwd });

test('R8-1: a Bash call with backslashes in the script path is no plain call; a PowerShell one is', () => {
  assert.equal(lineCalls(tu('Bash', 'node skills\\flow\\scripts\\cli.mjs next')).length, 0, 'dev layout, relative');
  assert.equal(lineCalls(tu('Bash', `node ${R.replace(/\//g, '\\')}\\skills\\flow\\scripts\\cli.mjs next`)).length, 0, 'dev layout, absolute');
  // (Round 9: a PowerShell call is counted by the script's own stamp only, never by the scan.)
  assert.equal(lineCalls(tu('PowerShell', `node ${R}\\skills\\flow\\scripts\\cli.mjs next`)).length, 0, 'PowerShell');
  // The plugin cache layout, with another version's folder named (a transcript from before an update).
  const base = mkdtempSync(join(tmpdir(), 'fb-018r8-c-'));
  const cache = join(base, '.claude', 'plugins', 'cache', 'm', 'floorboss');
  const probe = `import { lineCalls } from ${JSON.stringify(join(ROOT, 'hooks/guard/run.mjs'))}; for (const c of process.argv.slice(1)) console.log(lineCalls(c).length);`;
  const old = `${cache}/0.1.7`;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', probe, tu('Bash', `node ${old}\\skills\\flow\\scripts\\cli.mjs next`), tu('Bash', `node ${old}/skills/flow/scripts/cli.mjs next`)], { env: { ...process.env, CLAUDE_PLUGIN_ROOT: `${cache}/0.1.8` }, encoding: 'utf8' }).stdout.trim().split('\n');
  assert.deepEqual(out, ['0', '1'], 'cache layout: backslashes no; the plain call of the older version yes');
  // A B session whose transcript holds the backslash call, failed with "Exit code 1": its next call is free.
  const H = mkdtempSync(join(tmpdir(), 'fb-018r8-h-'));
  const t = join(H, 'b.jsonl');
  writeFileSync(t, `${tu('Bash', 'node skills\\flow\\scripts\\cli.mjs next')}\n${JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: 'Exit code 1\nError: Cannot find module' }] } })}\n`);
  assert.equal(guard(H, { transcript_path: t, tool_name: 'Bash', tool_input: { command: 'ls' } }, R).status, 0);
  guard(H, { hook_event_name: 'PostToolUseFailure', transcript_path: t, tool_name: 'Bash', tool_input: { command: 'node skills\\flow\\scripts\\cli.mjs next' }, error: 'Exit code 1' }, R, ['post']);
  assert.equal(guard(H, { transcript_path: t, tool_name: 'Bash', tool_input: { command: 'ls' } }, R).status, 0, 'no stamp from the failure either');
});

test('R8-2: a command naming a script folder that isn\'t one plain call is refused, whatever its quotes do', () => {
  const H = mkdtempSync(join(tmpdir(), 'fb-018r8-'));
  for (const command of [`echo $'\\'';cd ${R}/skills/flow/scripts && node cli.mjs next #'`, `echo "$(echo '"')";cd ${R}/skills/flow/scripts && node cli.mjs next #"`])
    for (const tool of ['Bash', 'Monitor']) assert.equal(guard(H, { tool_name: tool, tool_input: { command } }).status, 2, `${tool}: ${command.slice(0, 40)}`);
  // The plain call still passes; reading a file beside the scripts still passes; ordinary commands pass, in /tmp and in the plugin.
  assert.equal(guard(H, { tool_name: 'Bash', tool_input: { command: `node ${R}/skills/flow/scripts/cli.mjs next` } }).status, 0);
  assert.equal(guard(H, { tool_name: 'Bash', tool_input: { command: `cat ${R}/skills/flow/SKILL.md` } }).status, 0);
  const ordinary = ['curl -s https://example.com/#anchor', 'curl "https://x.test/a?b=1#frag" | jq .', 'git commit -m "it\'s done"', "git commit -F - <<'EOF'\nFix lock\n\n# not a comment, a line\nDon't break\nEOF", "grep -n '#' README.md", 'echo a#b; echo \\#x', "python3 - <<'EOF'\nx = 1  # comment with node cli.mjs\nprint(\"it's\")\nEOF", "sed -i '' 's/#.*//' file.txt", 'npm test -- --grep "#123"', 'gh pr view 12 --json body -q .body # check', "cat > notes.md <<'EOF'\n# Title\nRun `node x.mjs`\nEOF", 'ls -la ~/Downloads && du -sh .', 'awk \'{print $1}\' <<< "a b"', 'node -e "console.log(1)" \\\n  && echo ok', "docker run --rm -e 'A=#1' alpine sh -c 'echo $A'", 'cd lib && node --test', 'node test/args.test.mjs'];
  for (const cwd of ['/tmp', R]) for (const command of ordinary) assert.equal(guard(H, { tool_name: 'Bash', tool_input: { command } }, cwd).status, 0, `${cwd}: ${command.slice(0, 40)}`);
});

test('R8-3/4: pushd into a script folder and eval of a script call are read', () => {
  const H = mkdtempSync(join(tmpdir(), 'fb-018r8-p-'));
  const lnk = join(mkdtempSync(join(tmpdir(), 'fb-018r8-l-')), 'root');
  symlinkSync(R, lnk);
  assert.equal(guard(H, { tool_name: 'Bash', tool_input: { command: `pushd ${lnk}/skills/flow/scripts >/dev/null && node cli.mjs next` } }).status, 2, 'pushd');
  assert.equal(guard(H, { tool_name: 'Bash', tool_input: { command: `eval "node ${R}/skills/fl""ow/scripts/cli.mjs next"` } }).status, 2, 'eval');
});

// (Round 9 reverses R8-5: PowerShell is read with Bash's rules nowhere now; a PowerShell run is held by the script's
// own stamp only, so its PostToolUse stamps nothing and the hooks match Bash alone.)
test('R8-5: a PowerShell call is stamped by the script\'s own stamp only, never at PostToolUse', () => {
  const H = mkdtempSync(join(tmpdir(), 'fb-018r8-s-'));
  guard(H, { hook_event_name: 'PostToolUse', tool_name: 'PowerShell', tool_input: { command: `node ${R}\\skills\\flow\\scripts\\cli.mjs next` }, tool_response: { stdout: '{}' } }, '/tmp', ['post']);
  assert.throws(() => readFileSync(join(H, 'active.json'), 'utf8'));
  const hooks = JSON.parse(readFileSync(join(ROOT, 'hooks/hooks.json'), 'utf8')).hooks;
  for (const ev of ['PostToolUse', 'PostToolUseFailure']) assert.ok(hooks[ev].some((h) => h.matcher === 'Bash') && !hooks[ev].some((h) => /PowerShell/.test(h.matcher || '')), ev);
});
