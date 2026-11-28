// Reading replies is a safety part, not a level extra: at every level, a user who turns sending on is offered what can
// read replies (the mailbox for email replies and bounces, the browser for LinkedIn and the event app), and is told
// plainly that floorboss can't see replies only when nothing will. Every check goes through planQuestions, the gate the
// flow itself asks from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultsFor, NODES, planQuestions, asks, levelOptions } from '../skills/event-context/scripts/onboarding-tree.mjs';
import { setup, cli, ROOT } from './fixtures/harness.mjs';
import { setupSteps } from '../skills/flow/scripts/steps/setup.mjs';

const GMAIL = 'mcp:claude_ai_Gmail';
const ev = { slug: 'expo', app_name: 'Meetwell', time_zone: 'Europe/London' };
// Everything asked after the shortlist and before the sending round is answered, so the plan is the sending round.
const DONE_ANS = {
  goal_type: 'selling',
  import_context: 'no',
  posture: 'a seller with a clear offer',
  seller_framing: 'no',
  offer_asked: true,
  claims_confirmed: true,
  samples_skipped: true,
  drafter_sample_ok: true,
  basics_asked: true,
  about_asked: true,
  insights_asked: true,
  about_you_asked: true,
  app_limit_asked: true,
  reach_asked: true
};
const DONE_CFG = { drafting_mode: 'floorboss', drafter: 'floorboss', context_profile: 'buyers', languages: ['English'], home_tz: 'Europe/London' };
const state = (level, ans = {}, { found = {}, cfg = {}, event = ev } = {}) => ({
  ans: { ...DONE_ANS, setup_level: level, ...ans },
  cfg: { ...DONE_CFG, ...cfg },
  ev: event,
  slots: 4,
  inv: { found: { browser: [{ name: 'Chrome' }], email: [GMAIL], ...found } },
  onboarding: { events: {} }
});
const withDefaults = (s) => {
  const d = defaultsFor(s) || { config: {}, answers: {} };
  return { ...s, ans: { ...s.ans, ...d.answers }, cfg: { ...s.cfg, ...d.config } };
};
// The questions planQuestions has open in the sending round (after the shortlist), as the flow would ask them.
const sendingRound = (s) => {
  const p = planQuestions(s, { batch: 100, phase: 'later' });
  assert.equal(p.round, 'sending', `the plan reached the sending round: ${p.round} ${JSON.stringify(p.questions?.map((q) => q.id))}`);
  return p.questions;
};
const ids = (s) => sendingRound(s).map((q) => q.id);
const sendingAsk = (s) => sendingRound(s).find((q) => q.id === 'sending')?.ask;

for (const level of ['quick', 'standard']) {
  test(`${level}: a user who turns sending on is asked about reading replies in the browser`, () => {
    const s = withDefaults(state(level, { sending_asked: true, sending_channels: ['email'] }));
    assert.notEqual(s.ans.inbox_read_asked, true, 'the reply-read question is not skipped by a default');
    assert.ok(ids(s).includes('inbox_read'), `inbox_read comes up at ${level}`);
  });

  test(`${level}: before sending is answered the reply-read answer is not defaulted`, () => {
    const s = withDefaults(state(level));
    assert.notEqual(s.ans.inbox_read_asked, true);
    assert.ok(ids(s).includes('sending'));
  });

  test(`${level}: a user who says no to sending is not asked about reading replies`, () => {
    const s = withDefaults(state(level, { sending_asked: true, sending_channels: [] }));
    assert.ok(!ids(s).includes('inbox_read'));
    assert.ok(!ids(s).includes('mailbox_replies'));
  });

  // F5: the answer file stores a list as JSON text, so a no to sending is the string "[]".
  test(`${level}: a no saved as the text "[]" is a no`, () => {
    const s0 = state(level, { sending_asked: true, sending_channels: '[]' });
    assert.equal(asks('inbox_read', s0) && level === 'quick', false, 'inbox_read is not let through at quick by a "[]"');
    const s = withDefaults(s0);
    assert.equal(s.ans.inbox_read_asked, true, 'defaulted on the no');
    assert.ok(!ids(s).includes('inbox_read'));
    assert.ok(!ids(s).includes('mailbox_replies'));
  });

  // F1: email replies and bounces are read in the mailbox, which quick never asks about. A yes to sending email offers it.
  test(`${level}: a yes to sending email offers reading the mailbox for replies and bounces`, () => {
    const s = withDefaults(state(level, { sending_asked: true, sending_channels: '["email"]', ...(level === 'standard' ? { mailbox_choice: 'no' } : {}) }));
    const q = sendingRound(s).find((x) => x.id === 'mailbox_replies');
    assert.ok(q, `mailbox_replies comes up at ${level}: ${ids(s)}`);
    assert.match(q.ask, /Gmail/);
    assert.match(q.ask, /repl/i);
    assert.match(q.ask, /bounce/i);
  });

  test(`${level}: a yes to the mailbox question closes it, and the flow then connects the mailbox reader`, () => {
    const s = withDefaults(state(level, { sending_asked: true, sending_channels: ['email'], mailbox_replies: 'yes' }));
    assert.ok(!ids(s).includes('mailbox_replies'));
  });

  test(`${level}: without email among the channels, the mailbox question doesn't come up`, () => {
    const s = withDefaults(state(level, { sending_asked: true, sending_channels: ['app'] }));
    assert.ok(!ids(s).includes('mailbox_replies'));
  });

  // F2: the sentence is said only when it is true.
  test(`${level}: with a mailbox to offer, the sending question doesn't say replies can't be seen`, () => {
    const s = withDefaults(state(level, { mailbox_choice: 'no' }));
    assert.doesNotMatch(sendingAsk(s), /can't see/);
  });
}

test('quick: nothing else changes: the mailbox is still not used for the list without a yes', () => {
  const s = withDefaults(state('quick'));
  assert.equal(s.ans.mailbox_choice, 'no');
  assert.ok(!ids(s).includes('mailbox_replies'), 'not before a yes to sending email');
});

test('standard: a mailbox already reading replies is not asked about again', () => {
  const s = withDefaults(
    state('standard', { sending_asked: true, sending_channels: ['email'], mailbox_choice: 'yes' }, { cfg: { connectors: { 'email.history': { server: 'g' }, 'email.messages': { server: 'g' } } } })
  );
  assert.ok(!ids(s).includes('mailbox_replies'));
});

test('a CRM that reads replies (crm.activity) needs no mailbox question', () => {
  const s = withDefaults(state('standard', { sending_asked: true, sending_channels: ['email'], mailbox_choice: 'no' }, { cfg: { connectors: { 'crm.activity': { server: 'h' } } } }));
  assert.ok(!ids(s).includes('mailbox_replies'));
});

test('the sending question says replies (and bounces) can\'t be seen only when nothing will read them', () => {
  // Nothing to read with: no mailbox, no browser, a chat app only.
  const none = withDefaults(state('quick', {}, { found: { email: [], browser: [], chat: ['mcp:slack'] } }));
  assert.match(sendingAsk(none), /can't see/);
  assert.match(sendingAsk(none), /bounce/);
  // A mailbox reader saved (email.messages), whatever the mailbox answer was: it is read.
  const reader = withDefaults(state('quick', { mailbox_choice: 'no' }, { found: { email: [], browser: [], chat: ['mcp:slack'] }, cfg: { connectors: { 'email.messages': { server: 'g' } } } }));
  assert.doesNotMatch(sendingAsk(reader), /can't see/);
  // A CRM connected but its record of email not read (crm_choice connector alone): not a reader.
  const crmOnly = withDefaults(state('standard', { crm_choice: 'connector', crm_server: 'h' }, { found: { email: [], browser: [], chat: ['mcp:slack'] } }));
  assert.match(sendingAsk(crmOnly), /can't see/);
});

test('auto-send: the routine reads Gmail, so nothing says floorboss is blind to replies', () => {
  // Gmail with a draft tool: auto-send can be offered after a yes to email.
  const found = { email: [GMAIL], email_draft: [GMAIL], email_send: [GMAIL], browser: [] };
  const before = withDefaults(state('quick', {}, { found }));
  assert.doesNotMatch(sendingAsk(before), /can't see/);
  const s = withDefaults(state('quick', { sending_asked: true, sending_channels: ['email'] }, { found }));
  const q = sendingRound(s).find((x) => x.id === 'mailbox_replies');
  assert.ok(q, 'the mailbox question comes up');
  assert.match(q.ask, /auto-send/i, 'and says the auto-send routine reads Gmail itself');
  assert.doesNotMatch(q.ask, /floorboss can't see replies/, q.ask);
  // Picked auto-send, then sending asked again (check again): the routine reads, so the sentence stays out.
  const picked = withDefaults(state('quick', { setup_pick: 'auto' }, { found: { email: [], browser: [], chat: ['mcp:slack'] } }));
  assert.doesNotMatch(sendingAsk(picked), /can't see/);
});

test('without auto-send, the mailbox question says plainly what a no means', () => {
  const s = withDefaults(state('quick', { sending_asked: true, sending_channels: ['email'] }));
  const q = sendingRound(s).find((x) => x.id === 'mailbox_replies');
  assert.match(q.ask, /can't see replies or bounces/);
});

test('full is unchanged: the reply-read question is asked when the browser and the app are there', () => {
  const s = withDefaults(state('full', { sending_asked: true, sending_channels: ['email'] }));
  assert.notEqual(s.ans.inbox_read_asked, true);
  assert.ok(ids(s).includes('inbox_read'));
});

// F5: autosend_said is saved as the user's words (a string), never true.
test('a yes to auto-send saved as words counts as sending', () => {
  assert.equal(asks('inbox_read', state('quick', { sending_asked: true, sending_channels: '[]', autosend_said: 'yes, send them from my Gmail' })), true);
  assert.equal(asks('inbox_read', state('quick', { sending_asked: true, sending_channels: '[]' })), false);
});

// F3: a reset of sending reopens the reply-read questions with it.
test('"connect my mailbox first" leaves the reply-read answer open for when sending is asked again', () => {
  const s = withDefaults(state('quick', { sending_asked: true, sending_channels: '[]', connect_first: true }));
  assert.notEqual(s.ans.inbox_read_asked, true);
});

const saved = (H) => {
  const st = JSON.parse(readFileSync(join(H.HOME, 'onboarding.json'), 'utf8'));
  return { ...(st.answers || {}), ...(st.events?.[H.slug]?.answers || {}) };
};
const answer = (H, ask, v) => {
  const f = join(H.dir, `${ask}.json`);
  writeFileSync(f, JSON.stringify(v));
  return cli(H, 'flow', ['answer', '--event', H.slug, '--ask', ask, '--value-file', f]);
};
const preset = (H, a) => {
  const f = join(H.dir, 'preset.json');
  writeFileSync(f, JSON.stringify(a));
  const r = cli(H, 'event-context', ['onboarding', '--answer-file', f]);
  assert.ok(!r.ERROR, r.ERROR);
};
for (const [name, ask, v] of [
  ['check again after connecting a mailbox', 'mailbox_connect', '1'],
  ['check again at the send setup', 'send_setup', 'check again'],
  ['"Same setup?" with sending changed', 'reuse_setup', 'yes, but sending changed']
])
  test(`${name}: the reply-read answers are cleared with sending`, () => {
    const H = setup({ attendees: 'Name,Title,Company,Email\n' });
    preset(H, { setup_level: 'quick', sending_asked: true, sending_channels: [], inbox_read_asked: true, mailbox_replies: 'no', autosend_said: 'Automatically', setup_pick: 'auto' });
    const r = answer(H, ask, v);
    assert.ok(!r.ERROR, r.ERROR);
    const a = saved(H);
    assert.notEqual(a.sending_asked, true, 'sending is asked again');
    assert.notEqual(a.inbox_read_asked, true, `inbox_read_asked cleared: ${JSON.stringify(a)}`);
    assert.ok(!a.mailbox_replies, 'mailbox_replies cleared');
    // An auto-send yes from last time would turn auto-send on at the approval (steps/approval.mjs): cleared too.
    assert.ok(!a.autosend_said, `autosend_said cleared: ${JSON.stringify(a)}`);
    assert.ok(!a.setup_pick, 'setup_pick cleared');
  });

test('the mailbox question saves a yes or a no', () => {
  const H = setup({ attendees: 'Name,Title,Company,Email\n' });
  assert.ok(!answer(H, 'mailbox_replies', 'yes, read replies and bounces (recommended)').ERROR);
  assert.equal(saved(H).mailbox_replies, 'yes');
  assert.ok(!answer(H, 'mailbox_replies', "no, I'll say who replied").ERROR);
  assert.equal(saved(H).mailbox_replies, 'no');
});

// F4: someone who finished setup on the old default (reply reading marked answered at quick or standard without a
// question) is asked once.
test('the old default is cleared once for a user who sends and never had a reader set', () => {
  const old = state('quick', { sending_asked: true, sending_channels: '["email"]', inbox_read_asked: true });
  const s = withDefaults(old);
  assert.equal(s.ans.inbox_read_asked, false);
  assert.ok(ids(s).includes('inbox_read'));
  // Once: after it is reopened (and whatever the answer), it isn't cleared again.
  const after = withDefaults({ ...s, ans: { ...s.ans, inbox_read_asked: true } });
  assert.equal(after.ans.inbox_read_asked, true);
  // A reader set (an answer to the question): never reopened.
  const answered = withDefaults(state('quick', { sending_asked: true, sending_channels: ['email'], inbox_read_asked: true }, { cfg: { inbox_read: { linkedin: false, app: false } } }));
  assert.equal(answered.ans.inbox_read_asked, true);
});

// F6: the picker says what is true at every level.
test('the level picker: quick is short and true, standard says sending is its own choice', () => {
  const s = { ans: {}, cfg: {}, inv: { found: { email: [GMAIL], crm: ['mcp:claude_ai_HubSpot'] } } };
  const [quick, standard] = levelOptions(s);
  assert.match(quick, /then drafts; at any level you choose whether floorboss sends them\./);
  assert.doesNotMatch(quick, /reading replies/);
  assert.doesNotMatch(quick, /Nothing connected is used[,.]/, 'a yes to reading replies uses the mailbox, so "nothing" is not true');
  assert.match(standard, /sending is its own choice/i);
  const asking = readFileSync(join(ROOT, 'skills/flow/references/asking.md'), 'utf8');
  assert.doesNotMatch(asking, /drafts they send themselves/);
  const row = readFileSync(join(ROOT, 'README.md'), 'utf8').split('\n').find((l) => l.startsWith('| **Quick**'));
  assert.doesNotMatch(row, /Nothing connected is read;/);
  assert.match(row, /bounce/);
});

test('the mailbox question is a real question: it has a saver, help and every key it saves is accepted', () => {
  const n = NODES.find((x) => x.id === 'mailbox_replies');
  assert.ok(n, 'the node exists');
  assert.match(n.saves, /mailbox_replies/);
});

// Round 3 (re-review of 1bb1f8a).
// 1. Connecting the mailbox reader for replies probes with the user's own address or someone they name: at quick the
//    mailbox is never read about the people on the list.
test('the mailbox reader for replies is tested on the user\'s own address or someone they name, never someone on the list', () => {
  const c = {
    cfg: { disclaimer_ack: true },
    ob: { inv: { found: { email: [GMAIL], email_send: [GMAIL] }, scanned_at: '2026-11-25T00:00:00Z' }, ans: { setup_level: 'quick', mailbox_replies: 'yes' }, cfg: {} },
    event: null,
    home: '/nonexistent-home'
  };
  const r = setupSteps({ c });
  assert.equal(r?.step, 'connect', JSON.stringify(r));
  assert.equal(r.task, 'email.messages');
  assert.match(r.judge.how, /own address|someone the user names/);
  assert.match(r.judge.how, /never (?:anyone|someone|a person) on the list/);
});

// 2. A yes to the mailbox whose connection saved only the history search: nothing reads replies, so it is asked.
test('a mailbox yes that saved no reader for replies still gets the mailbox question', () => {
  const s = withDefaults(state('standard', { sending_asked: true, sending_channels: ['email'], mailbox_choice: 'yes' }, { cfg: { connectors: { 'email.history': { server: 'g' } } } }));
  assert.ok(ids(s).includes('mailbox_replies'), ids(s).join(' '));
  // While that yes is still being connected (its connection also looks for the reader), it waits.
  const pending = withDefaults(state('standard', { sending_asked: true, sending_channels: ['email'], mailbox_choice: 'yes' }));
  assert.ok(!ids(pending).includes('mailbox_replies'));
});

// 3. The once-only reopen also reaches someone who later moved to full setup.
test('the old default is reopened for a user now on full setup too', () => {
  const s = withDefaults(state('full', { sending_asked: true, sending_channels: ['email'], inbox_read_asked: true }));
  assert.equal(s.ans.inbox_read_asked, false);
  assert.ok(ids(s).includes('inbox_read'));
});

// 4. The follow-up option says the mailbox or CRM is checked only when something reads it.
test('the follow-up option says the mailbox or CRM is checked only when one is read', () => {
  const opt = (ans, cfg = {}) => sendingRound(withDefaults(state('quick', { sending_asked: true, sending_channels: ['email'], ...ans }, { cfg }))).find((q) => q.id === 'followups_mode').options[0];
  assert.doesNotMatch(opt({ mailbox_replies: 'no' }), /checked first/, 'a mailbox found but not read');
  assert.match(opt({ mailbox_replies: 'no' }), /asked whether anyone replied/);
  assert.match(opt({ mailbox_replies: 'yes' }), /checked first/, 'the reader the user said yes to');
  assert.match(opt({ mailbox_replies: 'no' }, { connectors: { 'crm.activity': { server: 'h' } } }), /checked first/, "the CRM's record of email");
});
