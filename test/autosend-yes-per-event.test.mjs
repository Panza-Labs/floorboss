// Security audit run 14, finding 1: an auto-send yes given at one event turned auto-send on at the next event without
// asking (autosend_said and setup_pick are setup answers, carried to every event). The yes now names its event
// (autosend_said_event): the approval step turns auto-send on from it only there; at any other event, or for a yes
// saved before the event was recorded, it asks first (autosend_again), and a no leaves auto-send off for that event.
// Hardening note from the same run: the mailbox_replies yes is strict, as the Codex auto-send yes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync, mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { setup, cli } from './fixtures/harness.mjs';
import { answersFor } from '../lib/scope.mjs';
import { NODES } from '../skills/event-context/scripts/onboarding-tree.mjs';
import { autosendSetupStep } from '../skills/flow/scripts/steps/approval.mjs';
import { strictYes } from '../skills/flow/scripts/savers/helpers.mjs';
import { SENDING_GMAIL_OPTIONS, MAILBOX_REPLIES_OPTIONS, AUTOSEND_AGAIN_OPTIONS } from '../lib/offered.mjs';
import { CODEX_MARKERS } from '../lib/harness.mjs';

const LIST = 'Name,Title,Company,Email\nAna Berg,COO,Acme,ana@acme.example\n';
const OWN = 'sam@lanecraft.example';
// Runs fn as the named harness (the child CLI inherits process.env), then puts the environment back.
const as = (name, fn) => {
  const keys = ['CLAUDECODE', ...CODEX_MARKERS];
  const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  if (name === 'claude-code') process.env.CLAUDECODE = '1';
  if (name === 'codex') process.env.CODEX_THREAD_ID = 'test-thread';
  try {
    return fn();
  } finally {
    for (const k of keys) if (before[k] === undefined) delete process.env[k];
    else process.env[k] = before[k];
  }
};
const answer = (H, slug, ask, v) => {
  const f = join(H.HOME, `${ask}-${slug}.json`);
  writeFileSync(f, JSON.stringify(v));
  return cli(H, 'flow', ['answer', '--event', slug, '--ask', ask, '--value-file', f]);
};
const preset = (H, a) => {
  const f = join(H.HOME, 'preset.json');
  writeFileSync(f, JSON.stringify(a));
  const r = cli(H, 'event-context', ['onboarding', '--answer-file', f]);
  assert.ok(!r.ERROR, r.ERROR);
};
const ansAt = (H, slug) => answersFor(JSON.parse(readFileSync(join(H.HOME, 'onboarding.json'), 'utf8')), slug);
// The approval step's auto-send part at this event, with drafts waiting for the approval.
const atApproval = (H, slug) =>
  autosendSetupStep({ c: { ob: { ans: ansAt(H, slug) }, cfg: { own_email: OWN } }, e: { event: { slug }, paths: { dir: join(H.HOME, 'events', slug) } }, needApprove: [{ id: 'c001', touch: 1 }] });
// Two events, A then B, in one home.
const twoEvents = () => {
  const H = setup({ attendees: LIST, event: { slug: 'a-expo' } });
  setup({ attendees: LIST, event: { slug: 'b-expo' }, home: H.HOME });
  return H;
};
// The setup yes at event A, as each harness asks it.
const yesAtA = {
  codex: (H) => answer(H, 'a-expo', 'sending', 'yes, send them from my Gmail'),
  'claude-code': (H) => answer(H, 'a-expo', 'followups_mode', 'Automatically, even with your laptop closed (recommended)')
};

// A no to sending, as each harness offers it.
const sendingNo = { codex: "no, I'll send them myself", 'claude-code': "nowhere: I'll send them myself" };

for (const h of ['codex', 'claude-code']) {
  test(`${h}: a yes at event A turns auto-send on at A in one go, and B asks first`, () => {
    const H = twoEvents();
    as(h, () => {
      preset(H, { setup_level: 'quick' });
      let r = yesAtA[h](H);
      assert.ok(!r.ERROR, r.ERROR);
      assert.equal(ansAt(H, 'a-expo').autosend_said_event, 'a-expo');
      // Event A: turned on straight away, with A's words.
      const a = atApproval(H, 'a-expo');
      assert.equal(a.step, 'autosend_on');
      assert.ok(a.run.includes('a-expo'), a.run.join(' '));
      // Event B, "yes, same setup": asked, not turned on.
      r = answer(H, 'b-expo', 'reuse_setup', 'yes, same setup');
      assert.ok(!r.ERROR, r.ERROR);
      const b = atApproval(H, 'b-expo');
      assert.equal(b.step, 'autosend_again', JSON.stringify(b));
      assert.ok(!b.run, 'no run step at B before the user says yes');
      assert.match(b.ask.question, /this event's approved emails .*too, like last time\?/);
      assert.ok(b.ask.choices.length === 2);
      // Event A is not changed by B's question.
      assert.equal(atApproval(H, 'a-expo').step, 'autosend_on');
    });
  });

  test(`${h}: at event B a yes to the question turns auto-send on for B, with B's own words`, () => {
    const H = twoEvents();
    as(h, () => {
      preset(H, { setup_level: 'quick' });
      assert.ok(!yesAtA[h](H).ERROR);
      assert.ok(!answer(H, 'b-expo', 'reuse_setup', 'yes, same setup').ERROR);
      const r = answer(H, 'b-expo', 'autosend_again', 'yes, like last time');
      assert.ok(!r.ERROR, r.ERROR);
      const b = atApproval(H, 'b-expo');
      assert.equal(b.step, 'autosend_on');
      const run = b.run.join(' ');
      assert.match(run, / on --event b-expo --said yes, like last time /);
      // B's answer is B's: a third event would ask again.
      assert.equal(ansAt(H, 'a-expo').autosend_again ?? null, null);
    });
  });

  test(`${h}: at event B a no leaves auto-send off for B`, () => {
    const H = twoEvents();
    as(h, () => {
      preset(H, { setup_level: 'quick' });
      assert.ok(!yesAtA[h](H).ERROR);
      assert.ok(!answer(H, 'b-expo', 'reuse_setup', 'yes, same setup').ERROR);
      // Unclear answers are asked again, nothing saved.
      for (const said of ['maybe', 'yes but only the follow-ups', 'sure, but not yet']) {
        const r = answer(H, 'b-expo', 'autosend_again', said);
        assert.match(String(r.ERROR), /Ask again/, said);
        assert.equal(atApproval(H, 'b-expo').step, 'autosend_again', said);
      }
      const r = answer(H, 'b-expo', 'autosend_again', 'no, not for this event');
      assert.ok(!r.ERROR, r.ERROR);
      assert.equal(atApproval(H, 'b-expo'), null);
      // A still turns on.
      assert.equal(atApproval(H, 'a-expo').step, 'autosend_on');
    });
  });

  test(`${h}: a yes saved before the event was recorded asks, never turns on`, () => {
    const H = twoEvents();
    as(h, () => {
      preset(H, { setup_level: 'quick', autosend_said: 'yes, send them from my Gmail', setup_pick: 'auto' });
      for (const slug of ['a-expo', 'b-expo']) assert.equal(atApproval(H, slug).step, 'autosend_again', slug);
      // A yes to the question then holds (the old yes gets its stamp), and is asked no more.
      assert.ok(!answer(H, 'a-expo', 'autosend_again', 'yes, like last time').ERROR);
      assert.equal(atApproval(H, 'a-expo').step, 'autosend_on');
    });
  });

  test(`${h}: "Same setup?" names auto-send while a yes is saved, never "you send the messages"`, () => {
    const n = NODES.find((x) => x.id === 'reuse_setup');
    const ans = { setup_level: 'quick', autosend_said: 'yes', ...(h === 'claude-code' ? { sending_channels: ['email'], setup_pick: 'auto' } : { sending_channels: [] }) };
    const t = as(h, () => n.ask({ ans, cfg: {}, ev: { slug: 'b-expo' } }));
    assert.doesNotMatch(t, /you send the messages/, t);
    assert.match(t, /auto-send/, t);
    assert.match(t, /asks again/, t);
    // Without a yes, as before.
    const plain = as(h, () => n.ask({ ans: { setup_level: 'quick', sending_channels: [] }, cfg: {}, ev: { slug: 'b-expo' } }));
    assert.match(plain, /you send the messages/);
  });

  // Review of d7d43c4, item 1: a per-event yes holds only for the setup yes it answered, and a no to sending clears it.
  test(`${h}: B's yes is cleared by a no to sending at B, and a new yes at A asks B again`, () => {
    const H = twoEvents();
    as(h, () => {
      preset(H, { setup_level: 'quick' });
      assert.ok(!yesAtA[h](H).ERROR);
      assert.ok(!answer(H, 'b-expo', 'reuse_setup', 'yes, same setup').ERROR);
      assert.ok(!answer(H, 'b-expo', 'autosend_again', 'yes, like last time').ERROR);
      assert.equal(atApproval(H, 'b-expo').step, 'autosend_on');
      // Before `autosend on` runs at B: a no to sending there.
      assert.ok(!answer(H, 'b-expo', 'sending', sendingNo[h]).ERROR);
      const b = ansAt(H, 'b-expo');
      for (const k of ['autosend_said', 'autosend_again', 'autosend_again_said', 'autosend_again_for']) assert.ok(b[k] == null, `${k} cleared: ${JSON.stringify(b)}`);
      assert.equal(atApproval(H, 'b-expo'), null);
      // A new yes at A: A turns on; B asks again, never runs B's old yes.
      assert.ok(!yesAtA[h](H).ERROR);
      assert.equal(atApproval(H, 'a-expo').step, 'autosend_on');
      const again = atApproval(H, 'b-expo');
      assert.equal(again.step, 'autosend_again', JSON.stringify(again));
      assert.ok(!again.run);
    });
  });

  test(`${h}: a new setup yes asks B again, after B's yes and after B's no`, () => {
    for (const first of ['yes, like last time', 'no, not for this event']) {
      const H = twoEvents();
      as(h, () => {
        preset(H, { setup_level: 'quick' });
        assert.ok(!yesAtA[h](H).ERROR);
        assert.ok(!answer(H, 'b-expo', 'reuse_setup', 'yes, same setup').ERROR);
        assert.ok(!answer(H, 'b-expo', 'autosend_again', first).ERROR);
        // The setup yes is given again (at A): B's answer was for the old one.
        assert.ok(!yesAtA[h](H).ERROR);
        assert.equal(atApproval(H, 'b-expo').step, 'autosend_again', first);
      });
    }
  });

  test(`${h}: an event folder made again under the same name asks first`, () => {
    const H = twoEvents();
    as(h, () => {
      preset(H, { setup_level: 'quick' });
      assert.ok(!yesAtA[h](H).ERROR);
      assert.equal(atApproval(H, 'a-expo').step, 'autosend_on');
      rmSync(join(H.HOME, 'events', 'a-expo'), { recursive: true, force: true });
      setup({ attendees: LIST, event: { slug: 'a-expo' }, home: H.HOME });
      assert.equal(atApproval(H, 'a-expo').step, 'autosend_again');
    });
  });
}

test('a no to sending clears the yes with its event', () => {
  const H = twoEvents();
  as('codex', () => {
    preset(H, { setup_level: 'quick' });
    assert.ok(!yesAtA.codex(H).ERROR);
    assert.ok(!answer(H, 'a-expo', 'sending', 'no, prepare them').ERROR);
    const a = ansAt(H, 'a-expo');
    assert.ok(!a.autosend_said && !a.autosend_said_event, JSON.stringify(a));
  });
});

// mailbox_replies: a yes word first and no negation or limit anywhere; a clear no is a no; anything else asks again.
test('mailbox_replies: only a plain yes connects the mailbox reader', () => {
  const cases = [
    ['sure, but not my work inbox', null],
    ['yeah no', null],
    ['ok but not yet', null],
    ['yes but only the shared inbox', null],
    ['yes', 'yes'],
    ['sure', 'yes'],
    ['yes, read replies and bounces (recommended)', 'yes'],
    ['no', 'no'],
    ["I'll tell you", 'no'],
    ["no, I'll say who replied", 'no']
  ];
  for (const [said, want] of cases) {
    const H = setup({ attendees: LIST });
    preset(H, { setup_level: 'quick' });
    const r = answer(H, H.slug, 'mailbox_replies', said);
    const got = ansAt(H, H.slug).mailbox_replies;
    if (want === null) {
      assert.match(String(r.ERROR), /Ask again/, said);
      assert.equal(got, undefined, `${said}: nothing saved`);
    } else {
      assert.ok(!r.ERROR, `${said}: ${r.ERROR}`);
      assert.equal(got, want, said);
    }
  }
});

// Review of d7d43c4, item 2: Claude Code's three picks are each said as they were, and a yes at B keeps the pick.
const PICKS3 = [
  ['Automatically, even with your laptop closed (recommended)', 'auto', /automatically too/, /with auto-send/],
  ['In my Gmail drafts', 'drafts', /Gmail drafts/, /follow-ups into your Gmail drafts/],
  ["I'll send them myself", 'self', /send your approved follow-ups yourself/, /you send the follow-ups yourself/]
];
for (const [said, pick, askRe, backRe] of PICKS3) {
  test(`claude-code: the "${pick}" pick is said as it was at B, and a yes there keeps it`, () => {
    const H = twoEvents();
    as('claude-code', () => {
      preset(H, { setup_level: 'quick' });
      assert.ok(!answer(H, 'a-expo', 'followups_mode', said).ERROR);
      assert.ok(!answer(H, 'b-expo', 'reuse_setup', 'yes, same setup').ERROR);
      const q = atApproval(H, 'b-expo');
      assert.match(q.ask.question, askRe, q.ask.question);
      if (pick !== 'auto') assert.doesNotMatch(q.ask.question, /automatically/, q.ask.question);
      const n = NODES.find((x) => x.id === 'reuse_setup');
      const back = n.ask({ ans: { ...ansAt(H, 'b-expo'), sending_channels: ['email'] }, cfg: {}, ev: { slug: 'b-expo' } });
      assert.match(back, backRe, back);
      if (pick !== 'auto') assert.doesNotMatch(back, /auto-send/, back);
      assert.ok(!answer(H, 'b-expo', 'autosend_again', 'yes, like last time').ERROR);
      const on = atApproval(H, 'b-expo');
      assert.equal(on.run[on.run.indexOf('--setup-pick') + 1], pick);
    });
  });
}

// Review of d7d43c4, item 3: the strict yes refuses limits, delays and questions, and keeps every offered yes.
test('strictYes: limits, delays and questions are not a yes; the offered yes answers are', () => {
  for (const t of ['yes unless it is my work inbox', 'sure, just the shared inbox', 'yes, apart from work', 'yes; cancel that', 'yes for now', 'yes, later', 'yes, wait', 'yes?', 'okay-ish', 'sure, but not my work inbox', 'yeah no', 'ok but not yet', 'yes but only the shared inbox'])
    assert.equal(strictYes(t), false, t);
  const offered = [
    ['yes, like last time', AUTOSEND_AGAIN_OPTIONS[0]],
    ['yes, send them from my Gmail', SENDING_GMAIL_OPTIONS[0]],
    ['yes, read replies and bounces (recommended)', MAILBOX_REPLIES_OPTIONS[0]],
    ['yes, read replies and bounces', MAILBOX_REPLIES_OPTIONS[0]],
    [NODES.find((x) => x.id === 'mailbox_replies').options()[0], MAILBOX_REPLIES_OPTIONS[0]]
  ];
  for (const [t, o] of offered) {
    assert.equal(strictYes(t, { options: [o] }), true, t);
    // The offered text of another question isn't this one's yes.
    if (o !== AUTOSEND_AGAIN_OPTIONS[0]) assert.equal(strictYes(t, { options: [AUTOSEND_AGAIN_OPTIONS[0]] }), false, t);
  }
  for (const t of ['yes.', 'Yes!', 'y', 'yes', 'sure', 'ok, go ahead', 'yes please', '"yes"', 'yes, thank you']) assert.equal(strictYes(t), true, t);
  for (const t of ['sure, use gmail', 'yes, read my mailbox']) assert.equal(strictYes(t), false, t);
});

test('Codex sending: "yes for now" and "yes?" are not an auto-send yes', () => {
  for (const said of ['yes for now', 'yes?', 'yes, just the first emails']) {
    const H = setup({ attendees: LIST });
    as('codex', () => {
      preset(H, { setup_level: 'quick' });
      assert.ok(!answer(H, H.slug, 'sending', said).ERROR);
      assert.ok(!ansAt(H, H.slug).autosend_said, said);
    });
  }
  const H = setup({ attendees: LIST });
  as('codex', () => {
    preset(H, { setup_level: 'quick' });
    assert.ok(!answer(H, H.slug, 'sending', 'yes, send them from my Gmail').ERROR);
    assert.match(String(ansAt(H, H.slug).autosend_said), /Gmail/);
  });
});

// Review of 3ab7d2a, item 1: a yes that also says the user sends them is never a yes, in strictYes or at autosend_again.
test('a yes that says "myself", "by hand" or "manually" is not a yes', () => {
  for (const t of ["yes, I'll send them myself", "sure, I'll do this one myself", 'yes, by hand', 'ok, manually', 'yes, prepare them', 'yes, nowhere'])
    assert.equal(strictYes(t), false, t);
  for (const h of ['codex', 'claude-code']) {
    for (const said of ["yes, I'll send them myself", "sure, I'll do this one myself", 'yes, by hand', 'ok, manually']) {
      const H = twoEvents();
      as(h, () => {
        preset(H, { setup_level: 'quick' });
        assert.ok(!yesAtA[h](H).ERROR);
        assert.ok(!answer(H, 'b-expo', 'reuse_setup', 'yes, same setup').ERROR);
        const r = answer(H, 'b-expo', 'autosend_again', said);
        const got = ansAt(H, 'b-expo').autosend_again;
        assert.notEqual(got, 'yes', `${h} ${said}: ${JSON.stringify(r)}`);
        if (r.ERROR) assert.match(r.ERROR, /Ask again/);
        assert.notEqual(atApproval(H, 'b-expo')?.step, 'autosend_on', said);
      });
    }
  }
});

// Review of 3ab7d2a, item 2: a damaged autosend-yes.json is no stamp: the step asks, never turns on, never throws.
const damage = {
  'corrupt JSON': (f) => writeFileSync(f, '{"at": '),
  'a folder of that name': (f) => (rmSync(f, { force: true }), mkdirSync(f)),
  'mode 000': (f) => chmodSync(f, 0o000)
};
for (const [what, hurt] of Object.entries(damage)) {
  test(`a damaged autosend-yes.json (${what}) asks at its own event`, { skip: what === 'mode 000' && process.getuid?.() === 0 }, () => {
    for (const h of ['codex', 'claude-code']) {
      const H = twoEvents();
      as(h, () => {
        preset(H, { setup_level: 'quick' });
        assert.ok(!yesAtA[h](H).ERROR);
        const f = join(H.HOME, 'events', 'a-expo', 'autosend-yes.json');
        hurt(f);
        let st;
        assert.doesNotThrow(() => (st = atApproval(H, 'a-expo')));
        assert.equal(st.step, 'autosend_again', `${h} ${what}`);
        assert.ok(!st.run);
        if (what === 'mode 000') chmodSync(f, 0o600);
      });
    }
  });
}

// Review of 29efed1: the yes is an allow-list. None of these is a yes at any of the three savers, in either harness.
const NOT_YES = ['yes, I will send them', "ok I'll do it", 'yes, stop', 'yep nope', 'sure, hold off', 'yes, off', 'yes, nevermind', 'yes, never mind', 'yes, tomorrow', 'yes, maybe', 'yes, leave it to me', 'yes, manual', 'yes, leave them as drafts'];
test('allow-list: none of the review phrases is a yes at autosend_again, Codex sending or mailbox_replies', () => {
  for (const t of NOT_YES) {
    assert.equal(strictYes(t, { options: [AUTOSEND_AGAIN_OPTIONS[0], SENDING_GMAIL_OPTIONS[0], MAILBOX_REPLIES_OPTIONS[0]] }), false, t);
  }
  const H = twoEvents();
  const nm = {};
  for (const h of ['codex', 'claude-code']) {
    as(h, () => {
      preset(H, { setup_level: 'quick' });
      for (const t of NOT_YES) {
        // autosend_again: asked again or a no, never a yes; and the step still asks or stays off.
        assert.ok(!yesAtA[h](H).ERROR);
        assert.ok(!answer(H, 'b-expo', 'reuse_setup', 'yes, same setup').ERROR);
        const r = answer(H, 'b-expo', 'autosend_again', t);
        const got = ansAt(H, 'b-expo').autosend_again;
        assert.notEqual(got, 'yes', `${h} autosend_again ${t}`);
        if (r.ERROR) assert.match(r.ERROR, /Ask again/, t);
        assert.notEqual(atApproval(H, 'b-expo')?.step, 'autosend_on', t);
        if (/never ?mind/.test(t)) (nm[h] ||= []).push(r.ERROR ? 'ask' : got);
        // mailbox_replies: asked again (none of these is a clear no), nothing saved.
        const m = answer(H, 'b-expo', 'mailbox_replies', t);
        assert.notEqual(ansAt(H, 'b-expo').mailbox_replies, 'yes', `${h} mailbox_replies ${t}`);
        if (m.ERROR) assert.match(m.ERROR, /Ask again/, t);
      }
    });
    // "never mind" and "nevermind" behave the same.
    assert.equal(nm[h][0], nm[h][1], `${h}: ${JSON.stringify(nm[h])}`);
  }
  // Codex sending: no auto-send yes saved, the old one cleared.
  as('codex', () => {
    for (const t of NOT_YES) {
      assert.ok(!yesAtA.codex(H).ERROR);
      assert.ok(!answer(H, 'a-expo', 'sending', t).ERROR, t);
      assert.ok(!ansAt(H, 'a-expo').autosend_said, `Codex sending ${t}`);
    }
  });
});

// Review of 634a8a1: the Claude Code follow-up pick is a whole offered answer (its full text, its label, or its lead
// phrase), never a prefix: "Automatically? no" saves no pick and no auto-send yes.
const pickSaved = (said) => {
  const H = setup({ attendees: LIST });
  return as('claude-code', () => {
    preset(H, { setup_level: 'quick', sending_asked: true, sending_channels: ['email'] });
    const r = answer(H, H.slug, 'followups_mode', said);
    const a = ansAt(H, H.slug);
    return { r, pick: a.setup_pick ?? null, said: a.autosend_said ?? null };
  });
};
test('followups_mode: a pick is a whole offered answer, never a prefix', async () => {
  const { FOLLOWUPS_PICKS } = await import('../lib/offered.mjs');
  for (const t of ['Automatically? no', 'automatically is not what I want', "I'll send them myself, not automatically", 'automatically, but only for this event']) {
    const got = pickSaved(t);
    assert.equal(got.pick, null, `${t}: ${JSON.stringify(got)}`);
    assert.equal(got.said, null, t);
  }
  for (const p of FOLLOWUPS_PICKS) {
    const label = p.option.split(': ')[0];
    for (const t of [p.option, label, label.replace(/\s*\(recommended\)$/, ''), p.lead, `${p.lead.toUpperCase()}.`]) {
      const got = pickSaved(t);
      assert.equal(got.pick, p.pick, `${t}: ${JSON.stringify(got)}`);
      assert.ok(got.said, t);
    }
  }
  // The non-pick answers still work as before.
  for (const t of ['scheduled', 'scheduled: each goes on its day', 'I approve each round of follow-ups in bulk']) {
    const got = pickSaved(t);
    assert.ok(!got.r.ERROR, `${t}: ${got.r.ERROR}`);
    assert.equal(got.pick, null, t);
  }
  // The ask shows the same texts.
  const n = NODES.find((x) => x.id === 'followups_mode');
  const shown = n.options({ ans: { sending_asked: true, sending_channels: ['email'], send_setup_done: true }, cfg: { connectors: {} }, inv: { found: { email: ['x'], email_send: ['x'] } } });
  if (shown.length === 3) assert.deepEqual(shown, FOLLOWUPS_PICKS.map((p) => p.option));
});

test('strictYes: a value that is not text is not a yes, except the {answer|said} form', () => {
  assert.equal(strictYes(['yes']), false);
  assert.equal(strictYes(1), false);
  assert.equal(strictYes(null), false);
  assert.equal(strictYes({ answer: 'yes' }), true);
  assert.equal(strictYes({ said: 'ok, go ahead' }), true);
  assert.equal(strictYes({ answer: ['yes'] }), false);
});
