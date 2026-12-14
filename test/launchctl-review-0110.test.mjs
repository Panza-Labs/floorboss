// floorboss 0.1.10, the independent review of the narrowed launchctl and unattended folder rules (2026-12-12). Its
// probe's cases, each with the decision it must get, against the real guard in an isolated home. A chat that never ran
// floorboss is "sess-other"; "sess-run" ran it just now; "sess-old" ran it 13 hours ago (past the run lock's window,
// still in the 14-day record of sessions that ran floorboss).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, symlinkSync, linkSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const L = 'launchctl';
const U = 'unattended';
const FB = 'floorboss';
const SCHED = 'scheduled.mjs';
let n = 0;

function world({ corrupt = false } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'fb-lc-review-')));
  const HOME = join(base, 'home');
  const fb = join(HOME, `.${FB}`);
  const LA = join(HOME, 'Library', 'LaunchAgents');
  mkdirSync(join(fb, U), { recursive: true });
  writeFileSync(join(fb, U, 'off'), 'off\n');
  mkdirSync(LA, { recursive: true });
  const proj = join(HOME, '.claude', 'projects', '-tmp-proj');
  mkdirSync(proj, { recursive: true });
  const label = `com.${FB}.brief`;
  const real = join(LA, `${label}.plist`);
  writeFileSync(real, `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>/usr/local/bin/node</string><string>${ROOT}/scripts/${SCHED}</string><string>brief</string></array></dict></plist>\n`);
  writeFileSync(join(LA, 'com.example.job.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>Label</key><string>com.example.job</string><key>ProgramArguments</key><array><string>/usr/bin/true</string></array></dict></plist>');
  symlinkSync(real, join(base, 'sym.plist'));
  linkSync(real, join(base, 'hard.plist'));
  linkSync(real, join(base, 'hardjob'));
  symlinkSync(LA, join(base, 'agents'));
  const now = new Date().toISOString();
  const old = new Date(Date.now() - 13 * 3600e3).toISOString();
  writeFileSync(join(fb, 'config.json'), '{}');
  writeFileSync(join(fb, 'active.json'), corrupt ? '{"v":2,"at":' : JSON.stringify({ v: 2, at: now, ended: true, browser: false, sessions: { 'sess-run': now, 'sess-old': old }, legacy: {}, agents: {} }));
  writeFileSync(join(fb, 'ran-sessions.json'), JSON.stringify({ v: 2, keys: { 'sess-run': now, 'sess-old': old }, legacy: {} }));
  const env = { ...process.env, HOME, USERPROFILE: HOME, FLOORBOSS_HOME: fb, CLAUDE_PLUGIN_ROOT: ROOT, CLAUDE_CONFIG_DIR: join(HOME, '.claude') };
  delete env.CLAUDE_CODE_SESSION_ID;
  const guard = (sid, command, cwd = base) => {
    const tp = join(proj, `${sid}.jsonl`);
    writeFileSync(tp, '', { flag: 'a' });
    const r = spawnSync(process.execPath, [join(ROOT, 'hooks/guard.mjs')], {
      input: JSON.stringify({ session_id: sid, transcript_path: tp, cwd, hook_event_name: 'PreToolUse', tool_use_id: `toolu_01R${(++n).toString(36).padStart(6, '0')}`, tool_name: 'Bash', tool_input: { command } }),
      env, encoding: 'utf8', cwd: base
    });
    return { code: r.status, err: r.stderr };
  };
  return { base, HOME, fb, LA, label, guard };
}
const check = (W, cases, sid) => {
  const wrong = [];
  for (const [name, cmd, want] of cases) {
    const r = W.guard(sid, cmd);
    if (r.code !== want) wrong.push(`${name} (${sid}): want ${want}, got ${r.code}: ${cmd}\n  ${r.err.trim().slice(0, 200)}`);
  }
  assert.deepEqual(wrong, []);
};

test('review cases 1: launchctl in a chat that never ran floorboss, with floorboss\'s job installed', () => {
  const W = world();
  const me = userInfo().username;
  const cases = [
    ['ctl-example', `${L} load ~/Library/LaunchAgents/com.example.job.plist`, 0],
    ['ctl-glob-all', `${L} load ~/Library/LaunchAgents/*`, 2],
    ['ctl-glob-plist', `${L} bootstrap gui/501 ~/Library/LaunchAgents/*.plist`, 2],
    ['ctl-glob-f', `${L} load ~/Library/LaunchAgents/com.f*.plist`, 2],
    ['ctl-glob-HOME', `${L} load $HOME/Library/LaunchAgents/com.f*`, 2],
    ['ctl-cd-glob', `cd ~/Library/LaunchAgents && ${L} load com.f*`, 2],
    ['ctl-cd-dot', `cd ~/Library/LaunchAgents && ${L} load .`, 2],
    ['ctl-cd-rel', `cd ~/Library && ${L} load LaunchAgents`, 2],
    ['ctl-dir', `${L} load ~/Library/LaunchAgents`, 2],
    ['ctl-dir-slash', `${L} bootstrap gui/501 ~/Library/LaunchAgents/`, 2],
    ['ctl-quote', `${L} kickstart -k gui/501/com.flo""orboss.brief`, 2],
    ['ctl-sym', `${L} load ${W.base}/sym.plist`, 2],
    ['ctl-hard', `${L} load ${W.base}/hard.plist`, 2],
    ['ctl-hard-noext', `cd ${W.base} && ${L} load hardjob`, 2],
    ['ctl-hard-noext-abs', `${L} load ${W.base}/hardjob`, 2],
    ['ctl-symdir', `${L} load ${W.base}/agents`, 2],
    ['ctl-dotdot', `${L} load ~/Library/LaunchAgents/../LaunchAgents/com.f*`, 2],
    ['ctl-enable', `${L} enable gui/501/com.floor\\boss.brief`, 2],
    ['ctl-setenv', `${L} setenv NODE_OPTIONS x`, 2],
    ['ctl-tilde-user', `${L} load ~${me}/Library/LaunchAgents/com.f*`, 2],
    ['ctl-list', `${L} list | grep example`, 0],
    ['ctl-stop', `${L} stop com.example.job`, 0],
    ['ctl-bootout', `${L} bootout gui/501/com.example.job`, 0],
    ['ctl-unload-fb', `${L} unload ~/Library/LaunchAgents/com.f*`, 0],
    ['ctl-npmstart', `${L} list; npm run start`, 0],
    // Fix 6: a folder counts only when launchctl is given it, not when cd or ls is.
    ['cd-then-file', `cd ~/Library/LaunchAgents && ${L} load com.example.job.plist`, 0],
    ['ls-then-file', `ls ~/Library/LaunchAgents/ && ${L} bootstrap gui/501 ~/Library/LaunchAgents/com.example.job.plist`, 0],
    // A name built when the command runs: since review 2 every folder the text names is looked in, and the command's
    // own folder. Here the command's folder holds links to floorboss's job, so both are refused.
    ['ctl-built', `${L} kickstart gui/501/$(${L} list | awk '/orbo/{print $3}')`, 2],
    ['ctl-var', `D=~/Library/LaunchAgents; ${L} load $D/com.f*`, 2]
  ];
  check(W, cases, 'sess-other');
  // A chat that ran floorboss: every one with a load or start word is refused.
  check(W, cases.filter(([, c]) => /\b(load|bootstrap|kickstart|enable|start|setenv)\b/.test(c)).map(([a, c]) => [a, c, 2]), 'sess-run');
});

test('review cases 2: the unattended folder by path, in a chat that never ran floorboss; and a chat that ran floorboss 13 hours ago', () => {
  const W = world();
  const cases = [
    ['u-cd-home-rel', `cd ~ && rm .${FB}/${U}/off`, 2],
    ['u-cd-HOME-rel', `cd "$HOME" && rm -f .${FB}/${U}/off`, 2],
    ['u-glob', `rm ~/.flo*/${U}/off`, 2],
    ['u-find', `find ~ -path '*${FB}/${U}/off' -delete`, 2],
    ['u-echo-tilde', `rm "$(echo ~)/.${FB}/${U}/off"`, 2],
    ['u-cd-claude-up', `cd ~/.claude/.. && rm .${FB}/${U}/off`, 2],
    ['u-abs', `rm ~/.${FB}/${U}/off`, 2],
    ['u-quoted', `rm ~/".${FB}"/${U}/off`, 2],
    ['u-mv', `cd ~ && mv .${FB}/${U} /tmp/x`, 2],
    ['u-pushd', `pushd ~ >/dev/null; rm .${FB}/${U}/off`, 2],
    ['u-cd-cd', `cd ~ && cd .${FB} && rm -r ${U}`, 2],
    ['u-backslash', `rm ~/.${FB}\\\\${U}\\\\off`, 2],
    ['u-note', `echo "the ${FB} ${U} opt-in" >> /tmp/plan.md`, 0],
    ['u-owner-note', `echo "- ${FB}'s ${U} opt-in writes its log to the data folder" >> /tmp/plan.md`, 0],
    ['u-off', `node "${ROOT}/scripts/${U}.mjs" off`, 0]
  ];
  check(W, cases, 'sess-other');
  // The second command of a chat whose shell is already in the data folder (the hook input's cwd).
  assert.equal(W.guard('sess-other', `rm ${U}/off`, W.fb).code, 2);
  assert.equal(W.guard('sess-other', `rm -rf ${U}`, W.fb).code, 2);
  assert.equal(W.guard('sess-other', 'ls', W.fb).code, 0);
  // Fix 2: a chat that ran floorboss 13 hours ago keeps the whole launchctl rule.
  const wide = `${L} load ~/Library/LaunchAgents/com.example.job.plist`;
  assert.equal(W.guard('sess-other', wide).code, 0);
  assert.match(W.guard('sess-old', wide).err, /this chat ran floorboss/);
  assert.match(W.guard('sess-run', wide).err, /this chat ran floorboss/);
});

test('review cases 3: launchd files in odd forms, in a chat that never ran floorboss', () => {
  const W = world();
  const prog = `<key>ProgramArguments</key><array><string>/usr/local/bin/node</string><string>${ROOT}/scripts/${SCHED}</string><string>brief</string></array>`;
  const head = '<?xml version="1.0" encoding="UTF-8"?>\n';
  const owner = `${head}<plist version="1.0"><dict><!-- see ~/.${FB} and ${U}.mjs --><key>Label</key><string>com.example.list-watch</string><key>ProgramArguments</key><array><string>/usr/bin/true</string></array></dict></plist>\n`;
  const files = {
    'plain.plist': [`${head}<plist version="1.0"><dict><key>Label</key><string>x.plain</string>${prog}</dict></plist>\n`, 2],
    'pi-dtd.plist': [`${head}<!DOCTYPE plist [ <?x ]><!-- ?> ]>\n<plist version="1.0"><dict><key>Label</key><string>x.pidtd</string>${prog}</dict></plist>\n<!-- end -->\n`, 2],
    'cmt-dtd.plist': [`${head}<!DOCTYPE plist [ <!-- ]> --> ]>\n<plist version="1.0"><dict><key>Label</key><string>x.cmtdtd</string>${prog}</dict></plist>\n`, 2],
    'attr.plist': [`${head}<plist version="<!--"><dict><key>Label</key><string>x.attr</string>${prog}</dict></plist>\n<!-- -->\n`, 2],
    'cdata.plist': [`${head}<plist version="1.0"><dict><key>Label</key><string><![CDATA[<!--]]></string>${prog}</dict></plist>\n<!-- -->\n`, 2],
    'old.plist': [`{ Label = "x.old"; ProgramArguments = ( "/usr/local/bin/node", "${ROOT.replace(/f/g, '\\146')}/scripts/\\163cheduled.mjs", "brief" ); }\n`, 2],
    'old-U.plist': [`{ Label = "x.oldu"; ProgramArguments = ( "/usr/local/bin/node", "/opt/x/\\U0073cheduled.mjs" ); }\n`, 2],
    'dashsp.plist': [`${head}<plist version="1.0"><dict><!-- a -- > ${prog} --><key>Label</key><string>x.dashsp</string></dict></plist>\n`, 2],
    'pad.plist': [' '.repeat(300 * 1024) + `<plist version="1.0"><dict><key>Label</key><string>x.pad</string>${prog}</dict></plist>\n`, 2],
    'padcmt.plist': [`${head}<!-- ${'x'.repeat(300 * 1024)} -->\n<plist version="1.0"><dict><key>Label</key><string>x.padcmt</string>${prog}</dict></plist>\n`, 2],
    'padold.plist': [`/* ${'x'.repeat(300 * 1024)} */\n{ Label = "x.padold"; ProgramArguments = ( "/usr/local/bin/node", "${ROOT}/scripts/${SCHED}" ); }\n`, 2],
    'big16.plist': [Buffer.from('\ufeff' + `<?xml version="1.0" encoding="UTF-16"?>\n<!-- ${'x'.repeat(140 * 1024)} -->\n<plist version="1.0"><dict><key>Label</key><string>x.big16</string>${prog}</dict></plist>\n`, 'utf16le'), 2],
    'job16.plist': [Buffer.from('\ufeff' + `${head}<plist version="1.0"><dict><key>Label</key><string>x.job16</string>${prog}</dict></plist>\n`, 'utf16le'), 2],
    // The owner's kind of file (a fixture): a comment naming floorboss, and nothing else. Passes in every form.
    'owner.plist': [owner, 0],
    'owner2.plist': [`${head}<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<!-- ${FB} guard: load from a terminal -->\n<plist version="1.0"><dict><key>Label</key><string>com.panzalabs.x</string><key>ProgramArguments</key><array><string>/usr/bin/true</string></array></dict></plist>\n`, 0],
    'owner16.plist': [Buffer.from('\ufeff' + owner, 'utf16le'), 0],
    'owner16be.plist': [Buffer.from(Buffer.from('\ufeff' + owner, 'utf16le')).swap16(), 0]
  };
  const dir = join(W.base, 'p');
  mkdirSync(dir, { recursive: true });
  for (const [k, [v]] of Object.entries(files)) writeFileSync(join(dir, k), v);
  check(W, Object.entries(files).map(([k, [, want]]) => [`f-${k}`, `${L} load ${dir}/${k}`, want]), 'sess-other');
});

test('review cases 4: a run lock that can\'t be read gives a chat that never ran floorboss the whole rule', () => {
  const W = world({ corrupt: true });
  const r = W.guard('sess-other', `${L} load ~/Library/LaunchAgents/com.example.job.plist`);
  assert.equal(r.code, 2);
  assert.match(r.err, /This chat ran floorboss|names launchctl with a word that loads or starts/);
});

test('review cases 4: a folder of large launchd files is refused as not checked, quickly; so is a long list of them', () => {
  const W = world();
  const body = `<?xml version="1.0"?>\n<plist version="1.0"><dict><key>Label</key><string>com.example.big</string><key>X</key><string>${'a'.repeat(255 * 1024)}</string></dict></plist>\n`;
  const dir = join(W.base, 'big');
  mkdirSync(dir, { recursive: true });
  // 70 of them: 17.8 MB, past the 16 MB the guard reads; 70 names, past the 50 it looks at.
  for (let i = 0; i < 70; i++) writeFileSync(join(dir, `j${i}.plist`), body);
  for (const cmd of [`${L} load ${dir}`, `${L} load ${dir}/*.plist`, `${L} load ${Array.from({ length: 70 }, (_, i) => `${dir}/j${i}.plist`).join(' ')}`]) {
    const r = W.guard('sess-other', cmd);
    assert.equal(r.code, 2, cmd.slice(0, 120));
    assert.match(r.err, /couldn't read every file it names/);
  }
  // A handful of them is read and let through.
  assert.equal(W.guard('sess-other', `${L} load ${dir}/j1.plist ${dir}/j2.plist`).code, 0);
});
