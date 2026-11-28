// 0.1.9 independent review: the mailbox reader's self-probe id, the event step's sources, the in-process session
// stamp, and the fallback event step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupSteps } from '../skills/flow/scripts/steps/setup.mjs';
import { validateSync } from '../skills/connectors/scripts/tasks.mjs';
import { NODES as NODES_ } from '../skills/event-context/scripts/onboarding-tree.mjs';
import { readFileSync as readFileSync_ } from 'node:fs';

const GMAIL = 'mcp:claude_ai_Gmail';
const connectStep = (ans) =>
  setupSteps({
    c: {
      cfg: { disclaimer_ack: true },
      ob: { inv: { found: { email: [GMAIL], email_send: [GMAIL] }, scanned_at: '2026-11-25T00:00:00Z' }, ans: { setup_level: 'quick', ...ans }, cfg: {} },
      event: null,
      home: '/nonexistent-home'
    }
  });

for (const [name, ans, task] of [
  ['the reply reader (mailbox_replies)', { mailbox_replies: 'yes' }, 'email.messages'],
  ['the mailbox history step that also saves the reader', { setup_level: 'standard', mailbox_choice: 'yes' }, 'email.history']
])
  test(`${name}: the probe names the id to use, c000, and never someone on the list`, () => {
    const r = connectStep(ans);
    assert.equal(r?.step, 'connect', JSON.stringify(r));
    assert.equal(r.task, task);
    assert.match(r.judge.how, /own address or someone the user names/);
    assert.match(r.judge.how, /never anyone on the list/);
    assert.match(r.judge.how, /"c000"/);
    assert.match(r.judge.how, /never a list person's id/);
  });

test('save-recipe takes a self-probe filed under c000', () => {
  const r = validateSync({ people: [{ id: 'c000', messages: [] }] }, 'email.messages');
  assert.deepEqual(r.errors, []);
});

// 4a. An in-process command stamps the run as its child would: naming the Claude Code session whose shell ran it.
test('cliHere names the session in the run lock, as the child command did', async () => {
  const { mkdtempSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { cliHere } = await import('../skills/flow/scripts/steps/shared.mjs');
  const keys = ['FLOORBOSS_HOME', 'CLAUDE_CODE_SESSION_ID'];
  const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.FLOORBOSS_HOME = mkdtempSync(join(tmpdir(), 'fb-clihere-'));
  process.env.CLAUDE_CODE_SESSION_ID = 'test-session-0199';
  try {
    assert.equal(cliHere('event-outreach', ['gate', '--event', 'ev'], null, () => 42), 42);
    const lock = JSON.parse(readFileSync(join(process.env.FLOORBOSS_HOME, 'active.json'), 'utf8'));
    assert.ok(Object.hasOwn(lock.sessions || {}, 'test-session-0199'), JSON.stringify(lock));
  } finally {
    for (const k of keys) if (before[k] === undefined) delete process.env[k];
    else process.env[k] = before[k];
  }
});

// 4b. The fallback event step (onboarding done, no event set) carries the main ask's today and next-edition notes.
test('the fallback event step names today and the next edition, like the main event ask', async () => {
  const { defaultsFor, NODES } = await import('../skills/event-context/scripts/onboarding-tree.mjs');
  const ans = {
    setup_level: 'quick', inventory_confirmed: true, goal_type: 'selling', segments_confirmed: true, list_source: 'x', browser_choice: 'none',
    tools_confirmed: true, crm_choice: 'none', mailbox_choice: 'no', calendar_choice: 'no', crm_export_skipped: true, company_asked: true,
    works_alone: true, colleagues_asked: true, colleague_notes_asked: true, dnc_asked: true
  };
  let ob = { inv: { found: {}, scanned_at: '2026-11-25T00:00:00Z' }, ans, cfg: { disclaimer_ack: true, goal: 'meet buyers', context_profile: 'buyers' }, today: '2026-11-25', ev: { slug: 'gone', no_app: true }, onboarding: { events: {} } };
  for (let d = defaultsFor(ob), i = 0; d && i < 5; d = defaultsFor(ob), i++) ob = { ...ob, ans: { ...ob.ans, ...d.answers }, cfg: { ...ob.cfg, ...d.config } };
  const r = setupSteps({ c: { cfg: ob.cfg, ob, event: null, home: '/nonexistent-home' } });
  assert.equal(r?.step, 'event', JSON.stringify(r).slice(0, 300));
  assert.match(r.why, /no event is set/);
  const notes = r.ask.for_agent || '';
  assert.match(notes, /Today is 2026-11-25/);
  assert.match(notes, /next edition/);
  assert.match(notes, /Search results are the source at this step/);
  assert.equal(notes, NODES.find((n) => n.id === 'event').ask(ob), 'the same text as the main ask');
});

// Second review: the stamp names no session without CLAUDE_CODE_SESSION_ID, and none for an unstamped command.
for (const [name, session, sub] of [
  ['no CLAUDE_CODE_SESSION_ID', null, 'gate'],
  ['an unstamped command (record)', 'test-session-0200', 'record']
])
  test(`cliHere stamps no session with ${name}`, async () => {
    const { mkdtempSync, readFileSync, existsSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { cliHere } = await import('../skills/flow/scripts/steps/shared.mjs');
    const keys = ['FLOORBOSS_HOME', 'CLAUDE_CODE_SESSION_ID'];
    const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    process.env.FLOORBOSS_HOME = mkdtempSync(join(tmpdir(), 'fb-clihere-'));
    if (session) process.env.CLAUDE_CODE_SESSION_ID = session;
    else delete process.env.CLAUDE_CODE_SESSION_ID;
    try {
      cliHere('event-outreach', [sub, '--event', 'ev'], null, () => 0);
      const f = join(process.env.FLOORBOSS_HOME, 'active.json');
      const lock = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {};
      assert.deepEqual(Object.keys(lock.sessions || {}), [], JSON.stringify(lock));
    } finally {
      for (const k of keys) if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
  });

test('the event node saves the app the results name, and the past-dates refusal asks the user', () => {
  const n = NODES_.find((x) => x.id === 'event');
  assert.match(n.saves, /if the results name one/);
  assert.doesNotMatch(n.saves, /event's site/);
  const src = readFileSync_(new URL('../skills/slot-finder/scripts/cli.mjs', import.meta.url), 'utf8');
  assert.match(src, /Ask the user for the next edition's dates\./);
  assert.doesNotMatch(src, /own site shows them/);
});
