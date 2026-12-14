// The reminder hook reads the view floorboss rebuilds (derived/), so naming a shortlisted person reminds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveEvents, reminder } from '../hooks/remind.mjs';

test('remind: names come from derived/shortlist.json and derived/contacts.json', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fb-remind-'));
  const ev = join(dir, 'ev');
  mkdirSync(join(ev, 'derived'), { recursive: true });
  writeFileSync(join(ev, 'event.json'), JSON.stringify({ name: 'Test Expo', start_date: '2026-11-10', end_date: '2026-11-12' }));
  writeFileSync(join(ev, 'derived', 'shortlist.json'), JSON.stringify({ ranked: ['c001'], coordinate: [] }));
  writeFileSync(join(ev, 'derived', 'contacts.json'), JSON.stringify([{ id: 'c001', name: 'Tomas Rivera' }, { id: 'c002', name: 'Omar Bell' }]));
  const events = liveEvents(dir, Date.parse('2026-11-01T00:00:00Z'));
  assert.deepEqual(events[0].names, ['tomas rivera']);
  assert.ok(reminder('Tomas moved it to Monday', events));
  assert.ok(!reminder('Omar says hi', events));
});

test('remind: with items on two event dates, the line names the summary of each', async () => {
  const { readdirSync } = await import('node:fs');
  const home = mkdtempSync(join(tmpdir(), 'fb-remind-home-'));
  const was = process.env.FLOORBOSS_HOME;
  process.env.FLOORBOSS_HOME = home;
  try {
    for (const [slug, zone] of [['ams', 'Europe/Amsterdam'], ['kir', 'Pacific/Kiritimati']]) {
      mkdirSync(join(home, 'events', slug), { recursive: true });
      writeFileSync(join(home, 'events', slug, 'event.json'), JSON.stringify({ name: slug, time_zone: zone }));
    }
    const U = await import('../lib/unattended.mjs');
    const UD = await import('../lib/unattended-drafts.mjs');
    const { unattendedLine } = await import('../hooks/remind.mjs');
    const s = 'a1b2c3d4-0000-4000-8000-000000000001';
    // A Kiritimati draft on its 14 Oct, then an Amsterdam hold on its 13 Oct (10:00 UTC is 00:00 in Kiritimati).
    const log = [
      { at: '2026-10-13T10:00:00.000Z', type: 'run_started', session: s },
      { at: '2026-10-13T10:01:00.000Z', type: 'draft_result', ok: true, session: s, event: 'kir', id: 'c001', touch: 2 },
      { at: '2026-10-13T10:03:00.000Z', type: 'run_stopped', session: s, why: 'x' },
      { at: '2026-10-13T10:05:00.000Z', type: 'held', event: 'ams', id: 'c002', touch: 2, why: 'w' }
    ];
    mkdirSync(U.unattendedDir(), { recursive: true, mode: 0o700 });
    writeFileSync(join(U.unattendedDir(), 'log.jsonl'), log.map((x) => JSON.stringify(x)).join('\n') + '\n', { mode: 0o600 });
    for (const d of UD.summaryDays(Date.parse('2026-10-13T10:06:00Z'), UD.logEntries())) UD.writeSummary(d);
    assert.deepEqual(readdirSync(U.unattendedDir()).filter((f) => f.startsWith('summary-2')).sort(), ['summary-2026-10-13.md', 'summary-2026-10-14.md']);
    const line = unattendedLine();
    assert.match(line, /1 follow-up draft put into your drafts folder, 1 held for you, 1 other thing to look at/);
    assert.ok(line.includes(`the summaries are ${UD.summaryFile('2026-10-13')} and ${UD.summaryFile('2026-10-14')}.`), line);
  } finally {
    if (was === undefined) delete process.env.FLOORBOSS_HOME;
    else process.env.FLOORBOSS_HOME = was;
  }
});

// A home with an Amsterdam event, this log, and the summary of each given day written.
async function remindHome(log, days) {
  const home = mkdtempSync(join(tmpdir(), 'fb-remind-home-'));
  process.env.FLOORBOSS_HOME = home;
  mkdirSync(join(home, 'events', 'ams'), { recursive: true });
  writeFileSync(join(home, 'events', 'ams', 'event.json'), JSON.stringify({ name: 'ams', time_zone: 'Europe/Amsterdam' }));
  const U = await import('../lib/unattended.mjs');
  const UD = await import('../lib/unattended-drafts.mjs');
  mkdirSync(U.unattendedDir(), { recursive: true, mode: 0o700 });
  writeFileSync(join(U.unattendedDir(), 'log.jsonl'), log.map((x) => JSON.stringify(x)).join('\n') + '\n', { mode: 0o600 });
  for (const d of days) UD.writeSummary(d);
  const { unattendedLine } = await import('../hooks/remind.mjs');
  return { U, UD, line: unattendedLine() };
}

test('remind: items on one date name that one summary; on more than three dates, the folder', async () => {
  const was = process.env.FLOORBOSS_HOME;
  try {
    const held = (at) => ({ at, type: 'held', event: 'ams', id: 'c002', touch: 2, why: 'w' });
    const one = await remindHome([held('2026-10-13T08:00:00.000Z'), held('2026-10-13T09:00:00.000Z')], ['2026-10-13']);
    assert.ok(one.line.includes(`; the day's summary is ${one.UD.summaryFile('2026-10-13')}.`), one.line);
    const dates = ['2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16'];
    const four = await remindHome(dates.map((d) => held(`${d}T08:00:00.000Z`)), dates);
    assert.ok(four.line.includes(`; the summaries of those days are in ${four.U.unattendedDir()}.`), four.line);
    assert.match(four.line, /4 held for you/);
  } finally {
    if (was === undefined) delete process.env.FLOORBOSS_HOME;
    else process.env.FLOORBOSS_HOME = was;
  }
});
