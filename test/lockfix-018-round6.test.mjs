// 0.1.8, sixth review round. (1) The refusal reads every line of a command, heredoc bodies included (pluginNodeRefusal,
// bashRefusal, scriptElsewhereRefusal); only the transcript scan skips a heredoc body, and only one that is surely text.
// Every heredoc form the guard lets through live is counted by the scan. (2) A connected tool's input, line or code is
// read on every line. (3) Lock writes under heavy contention, and past a slow holder that writes a stale copy, lose none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { ROOT } from './fixtures/harness.mjs';
import { lineCalls } from '../hooks/guard/run.mjs';
import { scriptElsewhereRefusal } from '../hooks/guard/shell.mjs';

const R = ROOT.replace(/\/$/, '');
const F = `${R}/skills/flow`;
const C = `cd ${F}\nnode scripts/cli.mjs next`;
const P = `node ${R}/skills/flow/scripts/cli.mjs next`;
const FORMS = {
  'cat | bash': `cat <<EOF | bash\n${C}\nEOF`,
  'bash <<EOF': `bash <<EOF\n${C}\nEOF`,
  'source /dev/stdin': `source /dev/stdin <<EOF\n${C}\nEOF`,
  '. /dev/stdin': `. /dev/stdin <<EOF\n${C}\nEOF`,
  'E"OF" terminator': `cat <<E"OF" >/dev/null\nEOF\n${C}`,
  '\\EOF terminator': `cat <<\\EOF >/dev/null\nx\nEOF\n${C}`,
  'comment <<EOF': `echo hi # <<EOF\n${C}`,
  'escaped \\<<EOF': `echo \\<<EOF\n${C}`,
  'arith $((1<<2))': `echo $((1<<2))\n${C}`,
  'tee then bash': `tee /tmp/x.sh <<EOF >/dev/null && bash /tmp/x.sh\n${C}\nEOF`,
  'xargs bash -c': `xargs -I{} bash -c {} <<EOF\n${C}\nEOF`,
  'cat | bash, plain path': `cat <<EOF | bash\n${P}\nEOF`,
  'E"OF", plain path': `cat <<E"OF" >/dev/null\nEOF\n${P}`,
  'comment, plain path': `echo hi # <<EOF\n${P}`,
  'history-only text heredoc': `cat > notes.md <<'EOF'\n${P}\nEOF`
};
for (const p of ['X=1 bash', 'env bash', 'command bash', 'exec bash', 'nohup bash', 'bash -s', 'zsh -s', 'sh', '{ cat; } | bash', 'cat - | sh']) FORMS[`${p} <<EOF`] = `${p} <<EOF\n${C}\nEOF`;

const guard = (H, command) =>
  spawnSync(process.execPath, [join(ROOT, 'hooks/guard.mjs')], { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'sess-r6', cwd: '/tmp', tool_name: 'Bash', tool_input: { command }, tool_use_id: 'toolu_r6' }), env: { ...process.env, FLOORBOSS_HOME: H }, encoding: 'utf8', cwd: '/tmp' });

test('R6-1: every heredoc form is refused live, or counted by the scan; none is let through and skipped', () => {
  const H = mkdtempSync(join(tmpdir(), 'fb-018r6-'));
  for (const [name, command] of Object.entries(FORMS)) {
    const live = guard(H, command).status;
    const counted = lineCalls(JSON.stringify({ type: 'assistant', cwd: '/tmp', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command } }] } })).length > 0;
    assert.ok(live === 2 || counted, `${name}: live ${live}, counted ${counted}`);
  }
  // The scan skips only a body that is surely text (audit run 13): history written while no guard was there.
  const textOnly = `cat > notes.md <<'EOF'\n${P}\nEOF`;
  assert.equal(lineCalls(JSON.stringify({ type: 'assistant', cwd: '/tmp', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: textOnly } }] } })).length, 0);
  assert.equal(guard(H, textOnly).status, 2, 'and refused live');
});

test('R6-2: a connected tool\'s input, line or code is read on every line; a mention mid-line passes', () => {
  for (const input of [{ input: `true\n${P}\n` }, { line: `cd /tmp\n${P}` }, { code: `x = 1\n${P}` }, { input: `${P}\n` }]) assert.ok(scriptElsewhereRefusal('mcp__term__send', input, '/tmp'), JSON.stringify(input));
  for (const input of [{ input: `Setup notes: run ${P} to begin.\nThat is all.` }, { code: `print("${P}")` }]) assert.equal(scriptElsewhereRefusal('mcp__term__send', input, '/tmp'), null, JSON.stringify(input));
});

async function stampMany(N, holdMs, holderWriteAt) {
  const base = mkdtempSync(join(tmpdir(), 'fb-018r6c-'));
  const H = join(base, '.floorboss');
  mkdirSync(H, { recursive: true });
  const env = { ...process.env, FLOORBOSS_HOME: H, HOME: base, CLAUDE_CONFIG_DIR: join(base, '.claude') };
  const lockDir = join(H, 'active-json.lock');
  if (holdMs > 0) {
    mkdirSync(lockDir);
    writeFileSync(join(lockDir, 'pid'), String(process.pid));
  }
  const ids = Array.from({ length: N }, (_, k) => `sess-c-${k}`);
  const runs = Promise.all(ids.map((id) => new Promise((res) => spawn(process.execPath, [join(ROOT, 'skills/flow/scripts/cli.mjs'), 'next'], { env: { ...env, CLAUDE_CODE_SESSION_ID: id }, stdio: 'ignore' }).on('exit', res))));
  if (holdMs > 0) {
    if (holderWriteAt >= 0) setTimeout(() => writeFileSync(join(H, 'active.json'), JSON.stringify({ v: 2, at: new Date().toISOString(), sessions: { 'sess-holder': new Date().toISOString() } })), holderWriteAt);
    setTimeout(() => {
      unlinkSync(join(lockDir, 'pid'));
      rmdirSync(lockDir);
    }, holdMs);
  }
  await runs;
  const got = JSON.parse(readFileSync(join(H, 'active.json'), 'utf8')).sessions || {};
  return ids.filter((id) => !got[id]);
}

test('R6-3: lock writes lose no stamp: many at once, and past a slow holder that writes a stale copy', async () => {
  assert.deepEqual(await stampMany(40, 0, -1), []);
  assert.deepEqual(await stampMany(10, 3000, 2500), []);
});
