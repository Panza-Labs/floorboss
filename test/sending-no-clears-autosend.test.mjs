// 0.1.9 review: a no to sending clears an earlier auto-send yes. The approval step (steps/approval.mjs) turns auto-send
// on from autosend_said, so a stale yes or pick would send after the user said no.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setup, cli } from './fixtures/harness.mjs';
import { asks } from '../skills/event-context/scripts/onboarding-tree.mjs';
import { CODEX_MARKERS } from '../lib/harness.mjs';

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

test('Claude Code: "no, I\'ll send them myself" clears an earlier auto-send pick', () => {
  const H = setup({ attendees: 'Name,Title,Company,Email\n' });
  preset(H, { setup_level: 'quick', autosend_said: 'Automatically', setup_pick: 'auto' });
  const r = as('claude-code', () => answer(H, 'sending', "no, I'll send them myself"));
  assert.ok(!r.ERROR, r.ERROR);
  const a = saved(H);
  assert.equal(a.sending_asked, true);
  assert.ok(!a.autosend_said, `autosend_said cleared: ${JSON.stringify(a)}`);
  assert.ok(!a.setup_pick, 'setup_pick cleared');
  // Nothing sends now, so quick no longer asks about reading replies.
  assert.equal(as('claude-code', () => asks('inbox_read', { ans: a })), false);
});

test('Codex: a yes from Gmail, then "no, prepare them", clears the yes', () => {
  const H = setup({ attendees: 'Name,Title,Company,Email\n' });
  preset(H, { setup_level: 'quick' });
  let r = as('codex', () => answer(H, 'sending', 'yes, send them from my Gmail'));
  assert.ok(!r.ERROR, r.ERROR);
  assert.match(String(saved(H).autosend_said), /gmail/i, 'the yes is saved');
  r = as('codex', () => answer(H, 'sending', 'no, prepare them'));
  assert.ok(!r.ERROR, r.ERROR);
  const a = saved(H);
  assert.ok(!a.autosend_said, `autosend_said cleared: ${JSON.stringify(a)}`);
  assert.ok(!a.setup_pick, 'setup_pick cleared');
  assert.equal(as('codex', () => asks('inbox_read', { ans: a })), false);
});

test('Codex: a yes still saves the yes (the auto-send path is unchanged)', () => {
  const H = setup({ attendees: 'Name,Title,Company,Email\n' });
  preset(H, { setup_level: 'quick' });
  const r = as('codex', () => answer(H, 'sending', 'yes'));
  assert.ok(!r.ERROR, r.ERROR);
  const a = saved(H);
  assert.equal(a.autosend_said, 'yes');
  assert.equal(as('codex', () => asks('inbox_read', { ans: a })), true);
});

// Second review: the Codex yes is strict. It is a plain yes ("yes", "ok, go ahead") or the offered option, nothing
// else; a refused yes clears an earlier one and its pick.
for (const [said, yes] of [
  ["don't auto-send", false],
  ['not with gmail', false],
  ['never auto', false],
  ['I would rather not use auto-send', false],
  ['yes but not auto', false],
  ['yes', true],
  ['yes, send them from my Gmail', true],
  // Not the offered text and not a plain yes (the yes is an allow-list since the 29efed1 review).
  ['sure, use gmail', false],
  ['ok, go ahead', true]
])
  test(`Codex: "${said}" is ${yes ? 'a yes' : 'not a yes'} to auto-send`, () => {
    const H = setup({ attendees: 'Name,Title,Company,Email\n' });
    preset(H, { setup_level: 'quick', autosend_said: 'yes', setup_pick: 'auto' });
    const r = as('codex', () => answer(H, 'sending', said));
    assert.ok(!r.ERROR, r.ERROR);
    const a = saved(H);
    if (yes) assert.equal(a.autosend_said, said);
    else {
      assert.ok(!a.autosend_said, `autosend_said cleared: ${JSON.stringify(a)}`);
      assert.ok(!a.setup_pick, 'setup_pick cleared');
    }
  });
