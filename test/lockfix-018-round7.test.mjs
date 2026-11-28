// 0.1.8, seventh review round. The scan counts exactly what the live stamp counts: one plain floorboss call on one line,
// in a Bash or PowerShell tool_use, with a result that shows it ran. So a heredoc, a document or a quote in a body can't
// make a session count, and a run happens only in the plain form, since live every other form that names a script is
// refused. The refusal reads more: # comments and backslash escapes outside quotes, here-strings, and each line of a
// many-line command alone as well as with its quote state carried.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './fixtures/harness.mjs';
import { lineCalls } from '../hooks/guard/run.mjs';
import { scriptElsewhereRefusal } from '../hooks/guard/shell.mjs';

const R = ROOT.replace(/\/$/, '');
const P = `node ${R}/skills/flow/scripts/cli.mjs next`;
const C = `cd ${R}/skills/flow\nnode scripts/cli.mjs next`;
const lnkDir = mkdtempSync(join(tmpdir(), 'fb-018r7-l-'));
symlinkSync(`${R}/skills/flow/scripts`, join(lnkDir, 'lnk'));
const L = `node ${lnkDir}/lnk/cli.mjs next`;
const forms = (X) => ({
  'cat|bash': `cat <<EOF|bash\n${X}\nEOF`,
  'cat && bash /dev/stdin': `cat <<EOF&&bash /dev/stdin\n${X}\nEOF`,
  'bash <<EOF': `bash <<EOF\n${X}\nEOF`,
  'awk system': `awk '{system($0)}' <<'EOF'\n${X}\nEOF`,
  "# don't + bash <<EOF": `bash <<'EOF'\n# don't\n${X}\nEOF`,
  "# don't + cat <<EOF|bash": `cat <<'EOF'|bash\n# don't\n${X}\nEOF`,
  "# don't + awk": `awk '{system($0)}' <<'EOF'\n# don't\n${X}\nEOF`,
  "# don't top-level": `# don't\n${X}`,
  'backslash quote': `echo \\'\n${X}\necho \\'`,
  "git alias !bash, blinded": `git -c alias.x='!bash' x <<'EOF'\n# don't\n${X}\nEOF`,
  'sed e': `sed e <<'EOF'\n${X}\nEOF`,
  'cat|tee|bash': `cat <<EOF | tee /dev/null | bash\n${X}\nEOF`,
  'tee >(bash)': `tee >(bash) <<EOF\n${X}\nEOF`,
  'grep -f /dev/stdin': `grep -f /dev/stdin x <<EOF\n${X}\nEOF`,
  'tee then bash next line': `tee /tmp/x.sh <<EOF >/dev/null\n${X}\nEOF\nbash /tmp/x.sh`,
  'two heredocs': `cat <<A; bash <<B\nx\nA\n${X}\nB`,
  'nested $(cat <<EOF)': `x=$(cat <<EOF\n${X}\nEOF\n); echo "$x" | bash`,
  'bash -c "$(cat <<EOF)"': `bash -c "$(cat <<'EOF'\n${X}\nEOF\n)"`,
  'E"OF" terminator': `cat <<E"OF" >/dev/null\nEOF\n${X}`,
  '\\EOF terminator': `cat <<\\EOF >/dev/null\nx\nEOF\n${X}`,
  'arith $((1<<2))': `echo $((1<<2))\n${X}`,
  'source /dev/stdin': `source /dev/stdin <<EOF\n${X}\nEOF`
});
const BTEXT = {
  'python triple quote': `python3 - <<'EOF'\ns = """\nTo start:\n${C}\n"""\nopen('/tmp/x.md','w').write(s)\nEOF`,
  'pandoc apostrophe': `pandoc -o /tmp/x.html <<'EOF'\nDon't skip setup.\n${C}\nEOF`,
  'cat doc apostrophe': `cat > /tmp/x.md <<'EOF'\nDon't skip setup.\n${C}\nEOF`,
  'audit-13 text heredoc': `cat > notes.md <<'EOF'\n${P}\nEOF`,
  'git commit message': `git commit -F - <<'EOF'\nDon't\n${P}\nEOF`,
  'node - text': `node - <<'EOF'\nconst s = \`\n${P}\n\`;\nEOF`
};
const counted = (command) => lineCalls(JSON.stringify({ type: 'assistant', cwd: '/tmp', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command } }] } })).length > 0;
const live = (H, command) =>
  spawnSync(process.execPath, [join(ROOT, 'hooks/guard.mjs')], { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'sess-r7', cwd: '/tmp', tool_name: 'Bash', tool_input: { command }, tool_use_id: 'toolu_r7' }), env: { ...process.env, FLOORBOSS_HOME: H }, encoding: 'utf8', cwd: '/tmp' }).status;

test('R7-1: every heredoc, here-string, comment and escape form that could run a script is refused live', () => {
  const H = mkdtempSync(join(tmpdir(), 'fb-018r7-'));
  for (const [n, X] of [['P', P], ['C', C], ['L', L]])
    for (const [name, command] of Object.entries({ ...forms(X), 'here-string bash <<<': `bash <<< "${X}"`, 'here-string cat <<<|bash': `cat <<< "${X}" | bash` })) assert.equal(live(H, command), 2, `${n}: ${name}`);
});

test('R7-1: the scan counts the plain call only; text bodies never count, whatever their quotes', () => {
  assert.equal(counted(P), true, 'the plain call');
  assert.equal(counted(L), true, 'the plain call through a link to the scripts folder');
  for (const [n, X] of [['P', P], ['C', C], ['L', L]]) for (const [name, command] of Object.entries(forms(X))) assert.equal(counted(command), false, `${n}: ${name}`);
  for (const [name, command] of Object.entries(BTEXT)) assert.equal(counted(command), false, name);
  // A B session whose transcript holds those text bodies (each with a result that shows it ran) is never stamped.
  const base = mkdtempSync(join(tmpdir(), 'fb-018r7b-'));
  const H = join(base, '.floorboss');
  mkdirSync(H, { recursive: true });
  const t = join(base, 'b.jsonl');
  writeFileSync(t, Object.values(BTEXT).map((c, k) => `${JSON.stringify({ type: 'assistant', cwd: '/tmp', message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${k}`, name: 'Bash', input: { command: c } }] } })}\n${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${k}`, content: 'ok' }] } })}\n`).join(''));
  const r = spawnSync(process.execPath, [join(ROOT, 'hooks/guard.mjs')], { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'sess-b7', transcript_path: t, tool_name: 'Bash', tool_input: { command: 'ls' } }), env: { ...process.env, FLOORBOSS_HOME: H }, encoding: 'utf8' });
  assert.equal(r.status, 0);
});

test('R7-2: Monitor and connected tools read comments, escapes and here-strings as the shell refusal does', () => {
  for (const command of [`# don't\n${C}`, `echo \\'\n${C}`, `bash <<< "${C}"`, `python3 - <<'EOF'\ns = """\n"""\n${C}\nEOF`])
    for (const tool of ['Monitor', 'mcp__term__run']) assert.ok(scriptElsewhereRefusal(tool, { command }, '/tmp'), `${tool}: ${JSON.stringify(command).slice(0, 60)}`);
});
