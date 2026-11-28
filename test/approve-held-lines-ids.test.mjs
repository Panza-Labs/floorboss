// a grouped hold of four people or fewer names each with their ID.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heldLines } from '../skills/flow/scripts/steps/approval.mjs';

test('A7: a grouped hold of two to four people names each with their ID', () => {
  const why = "can't be contacted now: line 12 of the ledger is damaged and doesn't say whose it is (it may hold a stop): look at it, fix or delete the line, then run again";
  const names = { c001: 'Ana Berg', c002: 'Bo Li', c003: 'Cy Ng', c004: 'Dee Ho' };
  for (const n of [2, 3, 4]) {
    const ids = Object.keys(names).slice(0, n);
    const refused = ids.map((id) => ({ id, touch: 1, kind: 'message', reason: why, cause: 'blocked', blocking: `${id}:1`, blocking_kind: 'message', why }));
    const { lines } = heldLines({ refused, offered: [], candidates: ids.map((id) => `${id}:1`), nameOf: (id) => names[id], whole: true });
    assert.equal(lines.length, 1, JSON.stringify(lines));
    for (const id of ids) assert.ok(lines[0].includes(`${names[id]} (${id})`), `${n}: ${lines[0]}`);
  }
});
