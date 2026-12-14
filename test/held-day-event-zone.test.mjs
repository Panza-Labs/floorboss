// A hold earlier in the event's day keeps that person off the tickets for the rest of the event's day, wherever the
// Mac's own midnight falls. The Mac here is on Sydney time and the event is in Amsterdam: Sydney's midnight (13:00 UTC
// in October) is 15:00 in Amsterdam, inside the event's hours.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { world, clone, ROOT, D13 } from './fixtures/unattended-world.mjs';

const BASE = world({ two: true });

// followupsDue at each time, in a child whose clock is in zone, against H's home: the ids on the ticket at each time.
function ticketsIn(zone, H, log, times) {
  const src = `
    const { followupsDue } = await import(${JSON.stringify(pathToFileURL(join(ROOT, 'scripts/scheduled.mjs')).href)});
    const log = ${JSON.stringify(log)};
    const out = {};
    for (const t of ${JSON.stringify(times)}) out[t] = followupsDue(Date.parse(t), log).items.map((x) => x.id);
    console.log(JSON.stringify(out));
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { env: { ...process.env, TZ: zone, FLOORBOSS_HOME: H.HOME }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

test('a hold for what came in keeps them off the tickets all of the event\'s day, with the Mac in Sydney and the event in Amsterdam', () => {
  const H = clone(BASE);
  const s = '11111111-2222-3333-4444-555555555555';
  // Held at 10:00 Amsterdam on Tue 13 Oct (19:00 in Sydney).
  const log = [{ at: D13, type: 'held', session: s, event: H.slug, id: H.ana, touch: 2, why: 'something came in from them' }];
  // 12:00, 14:00 and 16:00 Amsterdam; only 16:00 is Wed 14 in Sydney (01:00). Then 10:00 Amsterdam on Wed 14.
  const got = ticketsIn('Australia/Sydney', H, log, ['2026-10-13T10:00:00Z', '2026-10-13T12:00:00Z', '2026-10-13T14:00:00Z', '2026-10-14T08:00:00Z']);
  assert.deepEqual(got['2026-10-13T10:00:00Z'], [H.bo], 'before Sydney midnight');
  assert.deepEqual(got['2026-10-13T12:00:00Z'], [H.bo], 'before Sydney midnight, later');
  assert.deepEqual(got['2026-10-13T14:00:00Z'], [H.bo], 'still the Amsterdam day, after Sydney midnight');
  assert.deepEqual(got['2026-10-14T08:00:00Z'].sort(), [H.ana, H.bo].sort(), 'the next Amsterdam day she is tried once more');
});

test('timing holds earlier in the event\'s day still order the ticket after the Mac\'s midnight, with the Mac in Sydney', () => {
  const H = clone(BASE);
  const s = 'a1b2c3d4-0000-4000-8000-000000000001';
  const hold = (id, at) => ({ at, type: 'held', session: s, event: H.slug, id, touch: 2, why: "the mailbox wasn't read for them by this run in the last 90 seconds", retry: true });
  // Ana tried at 10:00 and Bo at 11:00 Amsterdam (both Tue 13 in Sydney); asked at 16:00 Amsterdam (Wed 14 in Sydney).
  const log = [hold(H.ana, '2026-10-13T08:00:00.000Z'), hold(H.bo, '2026-10-13T09:00:00.000Z')];
  const got = ticketsIn('Australia/Sydney', H, log, ['2026-10-13T14:00:00Z']);
  assert.deepEqual(got['2026-10-13T14:00:00Z'], [H.ana, H.bo], 'least recently tried first');
  // Bo tried at 10:00 and Ana at 11:00: Bo first.
  const got2 = ticketsIn('Australia/Sydney', H, [hold(H.bo, '2026-10-13T08:00:00.000Z'), hold(H.ana, '2026-10-13T09:00:00.000Z')], ['2026-10-13T14:00:00Z']);
  assert.deepEqual(got2['2026-10-13T14:00:00Z'], [H.bo, H.ana], 'least recently tried first');
});

test('the launcher declares nothing under the name of a function it imports, so each call reaches the import', () => {
  // A local eventDay once hid lib/sendcheck.mjs's: contactable() then got the Mac's day for an event folder.
  const src = readFileSync(join(ROOT, 'scripts/scheduled.mjs'), 'utf8');
  const imported = new Set();
  for (const m of src.matchAll(/^import\s*\{([^}]*)\}\s*from/gm)) for (const n of m[1].split(',')) {
    const name = n.trim().split(/\s+as\s+/).pop();
    if (name) imported.add(name);
  }
  assert.ok(imported.has('eventDay') && imported.has('todayKeyIn'), 'the imports are read');
  const shadowed = [...src.matchAll(/\b(?:const|let|var|function)\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1]).filter((n) => imported.has(n));
  assert.deepEqual([...new Set(shadowed)], []);
});
