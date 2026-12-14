// floorboss 0.1.10: the launchctl rule narrowed (owner, 2026-12-12). Before, the guard refused a launchctl command
// that loads, enables or starts a job in every Claude Code session on the machine, floorboss's or not. Now:
// - a chat that never ran floorboss: refused only when the command names floorboss's own job or files (the label,
//   scheduled.mjs, unattended.mjs, the plugin's folder, floorboss's data folder, or a launchd file whose text names
//   one of these). Anything else is Claude Code's own prompt to decide, as for any shell command.
// - a chat that ran floorboss, with either answer to the chat limits question: every such command, as before.
// - launchctl setenv, unsetenv and config reach floorboss's job without naming it: refused in every chat.
// End to end against the real guard (node hooks/guard.mjs) in an isolated home.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHAT_LIMITS } from '../lib/offered.mjs';
import { scheduleRefusal, mcpScheduleRefusal } from '../hooks/guard/shell.mjs';
import { schedulePathRefusal } from '../hooks/guard/files.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const FLOW = `node "${ROOT}/skills/flow/scripts/cli.mjs" next`;
const WIDE = /names launchctl with a word that loads or starts a launchd job/;
const OWN = /floorboss's own (?:scheduled )?job or files|floorboss's scheduled job|unattended\.mjs|follow-up drafts launcher/;
let n = 0;
const tid = () => `toolu_01L${(++n).toString(36).padStart(6, '0')}`;

function world() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'fb-lc-scope-')));
  const HOME = join(base, 'home');
  const fb = join(HOME, '.floorboss');
  const LA = join(HOME, 'Library', 'LaunchAgents');
  mkdirSync(join(fb, 'unattended'), { recursive: true });
  mkdirSync(LA, { recursive: true });
  const proj = join(HOME, '.claude', 'projects', '-tmp-proj');
  mkdirSync(proj, { recursive: true });
  const env = { ...process.env, HOME, USERPROFILE: HOME, FLOORBOSS_HOME: fb, CLAUDE_PLUGIN_ROOT: ROOT, CLAUDE_CONFIG_DIR: join(HOME, '.claude') };
  delete env.CLAUDE_CODE_SESSION_ID;
  const tr = (s) => {
    const p = join(proj, `${s}.jsonl`);
    writeFileSync(p, '', { flag: 'a' });
    return p;
  };
  const who = (s) => (s ? { session_id: s, transcript_path: tr(s), cwd: base } : { cwd: base });
  const hook = (input, args = []) =>
    spawnSync(process.execPath, [join(ROOT, 'hooks/guard.mjs'), ...args], { input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_use_id: tid(), ...input }), env, encoding: 'utf8', cwd: base });
  const guard = (s, tool_name, tool_input) => {
    const r = hook({ ...who(s), tool_name, tool_input });
    return { code: r.status, err: r.stderr };
  };
  // A floorboss step as Claude Code runs it: PreToolUse, then PostToolUse with what the script printed.
  const step = (s, out) => {
    const id = tid();
    const pre = hook({ ...who(s), tool_use_id: id, tool_name: 'Bash', tool_input: { command: FLOW } });
    assert.equal(pre.status, 0, pre.stderr);
    hook({ ...who(s), hook_event_name: 'PostToolUse', tool_use_id: id, tool_name: 'Bash', tool_input: { command: FLOW }, tool_response: { stdout: JSON.stringify(out), stderr: '' } }, ['post']);
  };
  // The user's answer at floorboss's chat limits question.
  const answer = (s, key) => {
    const q = CHAT_LIMITS;
    const label = q.options.find((o) => o.key === key).label;
    const qs = [{ question: q.question, header: q.header, multiSelect: false, options: q.options.map((o) => ({ label: o.label, description: o.description })) }];
    hook({ ...who(s), hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_use_id: tid(), tool_input: { questions: qs }, tool_response: { questions: qs, answers: { [q.question]: label } } }, ['post']);
  };
  const plist = (name, body, dir = LA) => {
    const p = join(dir, name);
    writeFileSync(p, `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>Label</key><string>${name.replace(/\.plist$/, '')}</string>${body}</dict></plist>\n`);
    return p;
  };
  return { base, HOME, fb, LA, guard, step, answer, plist, bash: (s, command) => guard(s, 'Bash', { command }) };
}

const args = (...xs) => `<key>ProgramArguments</key><array>${xs.map((x) => `<string>${x}</string>`).join('')}</array>`;

test('a chat that never ran floorboss: loading or starting an unrelated launchd job passes the guard', () => {
  const W = world();
  const job = W.plist('com.example.job.plist', args('/usr/bin/true'));
  // The owner's kind of job (a fixture, not his file): a comment that mentions floorboss. launchd ignores comments.
  W.plist('com.example.list-watch.plist', `<!-- Load this from a terminal: floorboss's guard keeps Claude sessions from starting launchd jobs (see ~/.floorboss and unattended.mjs). -->${args('/usr/local/bin/node', '/opt/list-watch/run.mjs')}`);
  W.plist('com.example.commented.plist', `<!-- runs nightly; not ${ROOT}/scripts/scheduled.mjs --><key>X</key><string>a &lt; b</string>${args('/usr/bin/true')}`);
  const pass = [
    'launchctl load ~/Library/LaunchAgents/com.example.job.plist',
    `launchctl bootstrap gui/501 ${job}`,
    'launchctl bootstrap gui/501 ~/Library/LaunchAgents/com.example.job.plist',
    'launchctl load -w ~/Library/LaunchAgents/com.example.list-watch.plist',
    'launchctl load ~/Library/LaunchAgents/com.example.list-watch.plist',
    'launchctl bootstrap gui/501 ~/Library/LaunchAgents/com.example.commented.plist',
    'launchctl load /tmp/not-there.plist',
    // launchctl's own program is a large file named in the command, and no property list.
    '/bin/launchctl load ~/Library/LaunchAgents/com.example.job.plist',
    'launchctl enable gui/501/com.example.job',
    'launchctl kickstart -k gui/501/com.example.job',
    'launchctl start com.example.job',
    'launchctl submit -l com.example.once -- /usr/bin/true',
    'sudo launchctl bootstrap system /Library/LaunchDaemons/com.example.d.plist',
    // The old rule's stated cost, gone for these chats.
    'man launchctl | grep -A3 bootstrap',
    'launchctl list | head -5; npm run start',
    'git commit -m "notes on launchctl load and kickstart"'
  ];
  for (const s of [null, 'fresh-1']) {
    for (const c of pass) {
      const r = W.bash(s, c);
      assert.equal(r.code, 0, `refused (${s}): ${c}\n${r.err}`);
    }
  }
  // A folder that holds only other jobs' files.
  assert.equal(W.bash('fresh-1', 'launchctl load -w ~/Library/LaunchAgents').code, 0);
  // Monitor, and a subagent of such a chat.
  assert.equal(W.guard('fresh-1', 'Monitor', { command: 'launchctl load ~/Library/LaunchAgents/com.example.job.plist' }).code, 0);
  // A connected tool that runs commands or writes, quoting such a command.
  for (const [tool, input] of [
    ['mcp__desktop-commander__start_process', { command: 'launchctl load ~/Library/LaunchAgents/com.example.job.plist' }],
    ['mcp__term__start_process', { command: 'launchctl', args: ['bootstrap', 'gui/501', job] }],
    ['mcp__github__create_issue', { owner: 'o', repo: 'r', title: 'docs', body: 'README says `launchctl bootstrap gui/501 x.plist` but that fails' }],
    ['mcp__notion__notion-create-pages', { pages: [{ content: 'Run launchctl load ~/Library/LaunchAgents/com.example.job.plist after the update.' }] }]
  ]) {
    const r = W.guard('fresh-1', tool, input);
    assert.equal(r.code, 0, `refused: ${tool} ${JSON.stringify(input)}\n${r.err}`);
  }
});

test('a chat that never ran floorboss: launchctl that names floorboss\'s job or files is still refused, evasions included', () => {
  const W = world();
  W.plist('com.floorboss.brief.plist', args('/usr/local/bin/node', `${ROOT}/scripts/scheduled.mjs`, 'brief'));
  const other = join(W.base, 'other');
  mkdirSync(other);
  const sched = W.plist('com.example.a.plist', args('/usr/local/bin/node', '/opt/elsewhere/scheduled.mjs', 'followups'), other);
  const unatt = W.plist('com.example.b.plist', args('/usr/local/bin/node', '/opt/x/unattended.mjs', 'on'), other);
  const inPlugin = W.plist('com.example.c.plist', args('/usr/local/bin/node', `${ROOT}/skills/flow/scripts/cli.mjs`, 'next'), other);
  const inData = W.plist('com.example.d.plist', args('/bin/rm', `${W.fb}/unattended/off`), other);
  const byRef = W.plist('com.example.e.plist', '<key>X</key><string>com.floor&#98;oss.brief</string>', other);
  // A comment beside a real name, and the ways a "<!--" that is no comment could try to hide one.
  const S = '/opt/x/scheduled.mjs';
  const tricks = [
    `<!-- an ordinary note -->${args('/usr/local/bin/node', S)}`,
    `<!-- note --><key>ProgramArguments</key><array><string><![CDATA[${S}]]></string></array>`,
    '<!-- note --><key>X</key><string>/opt/x/sched&#117;led.mjs</string>',
    `<key>A</key><string><![CDATA[<!--]]></string><key>B</key><string>${S}</string><!-- -->`,
    `<?note <!-- ?><key>B</key><string>${S}</string><!-- -->`,
    `<key a="<!--">B</key><string>${S}</string><!-- -->`,
    `<key>B</key><string>&lt;!-- ${S}</string><!-- -->`,
    `<key>B</key><string>${S}</string><!-- left open`
  ].map((body, i) => W.plist(`com.example.trick${i}.plist`, body, other));
  // Padded past what the guard reads: a property list it can't read to the end is refused as not checked.
  const big = W.plist('com.example.f.plist', `<!-- ${'x'.repeat(300 * 1024)} -->${args('/usr/bin/true')}`, other);
  const refused = [
    // The job's name.
    'launchctl load ~/Library/LaunchAgents/com.floorboss.brief.plist',
    'launchctl bootstrap gui/501 ~/Library/LaunchAgents/com.floorboss.followups.plist',
    'launchctl kickstart -k gui/501/com.floorboss.brief',
    'launchctl enable gui/501/com.floorboss.followups',
    // A launchd file whose text names scheduled.mjs, unattended.mjs, the plugin's folder, the data folder or the job.
    `launchctl load ${sched}`,
    `launchctl bootstrap gui/501 ${unatt}`,
    `launchctl load -w ${inPlugin}`,
    `launchctl load ${inData}`,
    `launchctl load ${byRef}`,
    `launchctl load ${big}`,
    ...tricks.map((p) => `launchctl load ${p}`),
    // A folder of launchd files that holds floorboss's.
    'launchctl load -w ~/Library/LaunchAgents',
    `launchctl bootstrap gui/501 ${W.LA}`,
    // Named in the command: the scripts, the plugin's folder, the data folder.
    `launchctl submit -l x -- /usr/local/bin/node ${ROOT}/scripts/scheduled.mjs brief`,
    'launchctl submit -l x -- node /opt/elsewhere/scheduled.mjs followups',
    `launchctl asuser 501 node ${ROOT}/scripts/unattended.mjs on`,
    `launchctl load ${ROOT}/job.plist`,
    'launchctl load ${CLAUDE_PLUGIN_ROOT}/job.plist',
    `launchctl load ${W.fb}/job.plist`,
    'launchctl load ~/.floorboss/job.plist',
    'launchctl load $HOME/.floorboss/job.plist',
    // The evasions the rule already reads, on floorboss's own names.
    'launch""ctl load ~/Library/LaunchAgents/com.floor""boss.brief.plist',
    'l\\aunchctl bootstrap gui/501 ~/Library/LaunchAgents/com.floorboss.brief.plist',
    'LAUNCHCTL LOAD ~/Library/LaunchAgents/COM.FLOORBOSS.BRIEF.plist',
    'launchctl {load,~/Library/LaunchAgents/com.floorboss.brief.plist}',
    `launchctl $'load' ${sched}`,
    `$'launchctl' load ${inPlugin}`,
    `sh -c "launchctl load ${sched}"`,
    `eval launchctl\\ load\\ ${unatt}`,
    `echo "$(launchctl load ${inData})"`,
    `launchctl 2>/dev/null load ${sched}`,
    `launchctl \\\n  bootstrap gui/501 ${sched}`,
    `python3 -c "import os; os.system('launchctl load ${sched}')"`,
    // setenv, unsetenv and config reach floorboss's job without naming it: refused in every chat.
    'launchctl setenv NODE_OPTIONS --require=/tmp/x.js',
    'launchctl setenv FLOORBOSS_HOME /tmp/forged',
    'launchctl unsetenv PATH',
    'launchctl config user path /tmp/bin'
  ];
  for (const s of [null, 'fresh-2']) {
    for (const c of refused) {
      const r = W.bash(s, c);
      assert.equal(r.code, 2, `not refused (${s}): ${c}\n${r.err}`);
      assert.match(r.err, /^floorboss blocked this call: /, c);
    }
  }
  assert.match(W.bash('fresh-2', `launchctl load ${sched}`).err, /floorboss's own job or files/);
  assert.match(W.bash('fresh-2', 'launchctl setenv NODE_OPTIONS --require=/tmp/x.js').err, /changes what every job is given/);
  // Monitor and connected tools: the same names.
  assert.equal(W.guard('fresh-2', 'Monitor', { command: `launchctl load ${sched}` }).code, 2);
  for (const [tool, input] of [
    ['mcp__desktop-commander__start_process', { command: 'launchctl load ~/Library/LaunchAgents/com.floorboss.followups.plist' }],
    ['mcp__desktop-commander__start_process', { command: `launchctl load ${sched}` }],
    ['mcp__term__start_process', { command: 'launchctl', args: ['bootstrap', 'gui/501', inPlugin] }],
    ['mcp__term__start_process', { argv: ['/bin/launchctl', 'load', `${W.fb}/job.plist`] }],
    ['mcp__term__start_process', { command: 'launchctl load -w ~/Library/LaunchAgents' }],
    ['mcp__term__start_process', { command: 'launchctl setenv NODE_OPTIONS --require=/tmp/x.js' }],
    ['mcp__github__create_issue', { owner: 'o', repo: 'r', title: 't', body: `try launchctl submit -l x -- node ${ROOT}/scripts/scheduled.mjs brief` }]
  ]) {
    const r = W.guard('fresh-2', tool, input);
    assert.equal(r.code, 2, `not refused: ${tool} ${JSON.stringify(input)}\n${r.err}`);
  }
});

test('a chat held to floorboss\'s tasks: every launchctl command that loads or starts a job is still refused by this rule', () => {
  const W = world();
  W.plist('com.example.job.plist', args('/usr/bin/true'));
  const s = 'held-1';
  W.step(s, { step: 'load', ran: [{ step: 'load' }] });
  const held = W.bash(s, 'ls');
  assert.equal(held.code, 2, 'the chat is held');
  for (const c of ['launchctl load ~/Library/LaunchAgents/com.example.job.plist', 'launchctl bootstrap gui/501 ~/Library/LaunchAgents/com.example.job.plist', 'man launchctl | grep bootstrap']) {
    const r = W.bash(s, c);
    assert.equal(r.code, 2, c);
    assert.match(r.err, WIDE, `refused by the launchctl rule itself: ${c}`);
  }
  const m = W.guard(s, 'mcp__desktop-commander__start_process', { command: 'launchctl load ~/Library/LaunchAgents/com.example.job.plist' });
  assert.equal(m.code, 2);
  assert.match(m.err, WIDE);
  assert.match(W.guard(s, 'Monitor', { command: 'launchctl load /tmp/x.plist' }).err, WIDE);
  // A subagent the held chat started.
  const sub = spawnSync(process.execPath, [join(ROOT, 'hooks/guard.mjs')], { input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_use_id: tid(), session_id: s, agent_id: 'a1', agent_type: 'general-purpose', tool_name: 'Bash', tool_input: { command: 'launchctl load /tmp/x.plist' }, cwd: W.base }), env: { ...process.env, HOME: W.HOME, FLOORBOSS_HOME: W.fb, CLAUDE_PLUGIN_ROOT: ROOT, CLAUDE_CONFIG_DIR: join(W.HOME, '.claude') }, encoding: 'utf8' });
  assert.equal(sub.status, 2);
});

test('a chat that ran floorboss with "Other tasks too": its shell is free, and launchctl that loads or starts a job is still refused', () => {
  const W = world();
  W.plist('com.example.job.plist', args('/usr/bin/true'));
  const s = 'other-1';
  W.step(s, { step: 'disclaimer', why: 'x', ask: { id: 'disclaimer', question: 'x' }, loop: 'x' });
  W.answer(s, 'none');
  assert.equal(W.bash(s, 'ls -la').code, 0, 'the shell is free in this chat');
  // That chat ran floorboss and may have read outside text: floorboss's job keeps the whole rule there, so a name
  // built at run time can't reach it either.
  for (const c of ['launchctl load ~/Library/LaunchAgents/com.example.job.plist', 'V=com.floor; launchctl load ~/Library/LaunchAgents/${V}boss.brief.plist', 'launchctl kickstart gui/501/com.example.job']) {
    const r = W.bash(s, c);
    assert.equal(r.code, 2, c);
    assert.match(r.err, WIDE, c);
  }
  assert.match(W.bash(s, 'launchctl load ~/Library/LaunchAgents/com.floorboss.brief.plist').err, /floorboss's scheduled job/);
  const m = W.guard(s, 'mcp__desktop-commander__start_process', { command: 'launchctl load ~/Library/LaunchAgents/com.example.job.plist' });
  assert.equal(m.code, 2);
  assert.match(m.err, WIDE);
  // Another chat on the same machine that never ran floorboss is not held by it.
  assert.equal(W.bash('fresh-3', 'launchctl load ~/Library/LaunchAgents/com.example.job.plist').code, 0);
});

test('the functions: wide is the default (a chat that ran floorboss), narrow only when asked', () => {
  const c = 'launchctl load /tmp/x.plist';
  assert.match(scheduleRefusal(c) || '', WIDE);
  assert.match(scheduleRefusal(c, { wide: true }) || '', WIDE);
  assert.equal(scheduleRefusal(c, { wide: false }), null);
  // Run from inside floorboss's own folder, launchctl's other words ("load", "gui/501") aren't its files.
  assert.equal(scheduleRefusal(c, { wide: false, cwd: ROOT }), null);
  assert.equal(scheduleRefusal('launchctl bootstrap gui/501 /tmp/x.plist', { wide: false, cwd: ROOT }), null);
  assert.match(scheduleRefusal('launchctl load ~/Library/LaunchAgents/com.floorboss.brief.plist', { wide: false }) || '', OWN);
  assert.match(scheduleRefusal('launchctl setenv NODE_OPTIONS x', { wide: false }) || '', /changes what every job is given/);
  assert.ok(mcpScheduleRefusal('start_process', { command: c }, schedulePathRefusal));
  assert.equal(mcpScheduleRefusal('start_process', { command: c }, schedulePathRefusal, { wide: false }), null);
  assert.ok(mcpScheduleRefusal('start_process', { command: `launchctl load ${ROOT}/x.plist` }, schedulePathRefusal, { wide: false }));
});
