// Loaded before every test file (package.json: node --test --import). Each test process runs with HOME, the
// Claude config folder and floorboss's folders pointed at a fresh temp folder, so no test can read or write the
// real home (keys, ~/.claude, shell files), whatever a test forgets to set. A test that needs its own home still
// sets one.
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const h = mkdtempSync(join(tmpdir(), 'fb-test-iso-'));
mkdirSync(join(h, 'scan-home'), { recursive: true });
// Every os.tmpdir() call in this process and its children lands under h/tmp, and h is removed when the process ends
// (kept when the run failed, so a path printed in a failure message still exists).
mkdirSync(join(h, 'tmp'), { recursive: true });
process.env.TMPDIR = process.env.TMP = process.env.TEMP = join(h, 'tmp');
process.on('exit', (code) => {
  if (code || process.exitCode) return;
  try { rmSync(h, { recursive: true, force: true }); } catch {}
});
Object.assign(process.env, {
  FLOORBOSS_ISOLATED_HOME: h, HOME: h, USERPROFILE: h, CLAUDE_CONFIG_DIR: join(h, '.claude'), FLOORBOSS_TEST: '1', FLOORBOSS_OUT_OF_TURN: '1',
  FLOORBOSS_HOME: join(h, '.floorboss'), FLOORBOSS_SCAN_HOME: join(h, 'scan-home'), FLOORBOSS_SCAN_CWD: join(h, 'scan-home'),
});
// The suite runs floorboss as Claude Code runs it (lib/harness.mjs): CLAUDECODE=1, and no Codex marker, wherever the
// tests themselves run (CI, a Codex shell). The harness tests set their own.
process.env.CLAUDECODE = '1';
// Nor the session id Claude Code puts in its shell's environment (a test run from inside a Claude Code session would
// otherwise name that session in every lock a script writes, lib/runlock.mjs): a test that needs it sets its own.
delete process.env.CLAUDE_CODE_SESSION_ID;
for (const k of ['CODEX_SESSION_ID', 'CODEX_THREAD_ID', 'CODEX_TOOL_CALL_ID', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED']) delete process.env[k];
