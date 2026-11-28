// Copyright 2026 Potrero Ventures LLC
// SPDX-License-Identifier: Apache-2.0
// The event step takes the next edition: dates on or after today, never the model's guess of the year, and a
// past event's dates only when the user says it is one on purpose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setup, cli } from './fixtures/harness.mjs';
import { NODES } from '../skills/event-context/scripts/onboarding-tree.mjs';
import { SETUP_SAVERS } from '../skills/flow/scripts/savers/setup.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TODAY = '2026-11-25T15:00:00Z';
const create = (H, start, end, extra = []) =>
  cli(H, 'slot-finder', ['create', '--name', 'Revenue Operations Summit', '--city', 'New York', '--start', start, '--end', end, '--zone', 'America/New_York', ...extra], TODAY);

test('slot-finder create: dates already over are refused, asking for the next edition', () => {
  const H = setup({ attendees: 'Name,Title,Company,Email\nAna Berg,COO,Acme,ana@acme.test\n' });
  const r = create(H, '2026-03-18', '2026-03-19');
  assert.match(r.ERROR || '', /already over/, JSON.stringify(r).slice(0, 200));
  assert.match(r.ERROR || '', /next edition/);
  assert.match(r.ERROR || '', /2026-11-25/, 'it names today');
});

test('slot-finder create: the next edition, an event under way today, and a past event on purpose are saved', () => {
  const H = setup({ attendees: 'Name,Title,Company,Email\nAna Berg,COO,Acme,ana@acme.test\n' });
  assert.ok(!create(H, '2027-03-18', '2027-03-19').ERROR);
  assert.ok(!create(H, '2026-11-24', '2026-11-25').ERROR, 'ends today: under way, not over');
  const past = create(H, '2026-03-18', '2026-03-19', ['--past']);
  assert.ok(!past.ERROR, JSON.stringify(past).slice(0, 200));
});

test('flow event answer: past dates are refused with the plain message; past: true lets them through', () => {
  const c = { now: new Date(TODAY), home: process.env.FLOORBOSS_HOME };
  const v = { name: 'Revenue Operations Summit', city: 'New York', start: '2026-03-18', end: '2026-03-19', zone: 'America/New_York' };
  assert.throws(() => SETUP_SAVERS.event(v, c), /already over[\s\S]*next edition/);
  let err = null;
  try {
    SETUP_SAVERS.event({ ...v, past: true }, c);
  } catch (e) {
    err = e;
  }
  assert.doesNotMatch(String(err?.message || ''), /already over/, 'past: true is passed on');
});

test('the event step: next edition from today, no guessed year, never "already happened" without the site saying so', () => {
  const ask = (st) => NODES.find((n) => n.id === 'event').ask({ inv: { found: {} }, ev: null, cfg: {}, ans: {}, slots: 0, list: null, today: '2026-11-25', ...st });
  for (const a of [ask({}), ask({ ans: { event_hint: 'Revenue Operations Summit' } })]) {
    assert.match(a, /Today is 2026-11-25/);
    assert.match(a, /next edition/);
    assert.match(a, /on or after today/);
    assert.match(a, /no year, or 2026 and 2027/);
    assert.match(a, /already happened/);
    assert.match(a, /no later edition/);
    // 0.1.9 review: the event's own site doesn't open at this step in Claude Code (the guard opens it once the list
    // is named), so search results are the source and the user is asked when they don't show the dates.
    assert.match(a, /Search results are the source at this step, not the event's own site/);
    assert.match(a, /unless the results show no later edition/);
    assert.match(a, /If they don't show the dates, ask them for its dates and city, or to paste the page's text/);
    assert.doesNotMatch(a, /own site shows|WebFetch|if its site has one/);
  }
  // The text before the change still holds.
  assert.match(ask({}), /^Which event is this for\?/);
  assert.match(ask({ ans: { event_hint: 'X' } }), /They named it already \("X"\): don't ask for the name again/);
  const md = readFileSync(join(ROOT, 'skills/flow/references/asking.md'), 'utf8');
  const ref = md.slice(md.indexOf('## Reference: the event'), md.indexOf('## Reference: you and your tools'));
  assert.match(ref, /next edition/);
  assert.match(ref, /on or after today/);
  assert.match(ref, /already happened/);
  assert.match(ref, /this year and next/);
  assert.match(ref, /Search results are the source at this step,\s+not the event's own site/);
  assert.match(ref, /If the results don't show the dates, ask the user for the dates and\s+city, or to paste the page's text/);
  assert.doesNotMatch(ref, /own site shows no later edition|With no WebFetch tool/);
});

test('the event state carries today\'s date for the ask', async () => {
  const { onboardingState } = await import('../skills/event-context/scripts/onboarding-state.mjs');
  assert.match(String(onboardingState(null).today || ''), /^\d{4}-\d{2}-\d{2}$/);
});

test('the event state works on a machine whose clock is UTC (no named zone)', () => {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const { onboardingState } = await import(${JSON.stringify(join(ROOT, 'skills/event-context/scripts/onboarding-state.mjs'))}); process.stdout.write(String(onboardingState(null).today));`], { env: { ...process.env, TZ: 'UTC' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^\d{4}-\d{2}-\d{2}$/);
});
