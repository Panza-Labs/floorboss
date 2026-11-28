// A record (ledger.jsonl) that its permissions made unreadable no longer leaves the outbox page counted as current
// (0.1.8 A6). A change of permissions moves neither the file's size nor its time, which is all the page's check looked
// at, so a page built when the record could be read went on offering its messages to copy. Readable again, as it was,
// the page is current again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setup, triage, draftApprove, cli, NOW } from './fixtures/harness.mjs';
import { outboxStale } from '../skills/event-outreach/scripts/commands/cards.mjs';

const LIST = 'Name,Title,Company,Email\nAna Berg,COO,Acme,ana@acme.test\nBo Li,VP Ops,Globex,bo@globex.test\nCy Ruiz,Head of Ops,Initech,cy@initech.test\n';
const paths = (H) => ({ outbox: join(H.dir, 'outbox.html'), ledger: join(H.dir, 'ledger.jsonl') });
const stale = (H, o = {}) => outboxStale(paths(H), { now: new Date(NOW), ...o });
const root = typeof process.getuid === 'function' && process.getuid() === 0;

test('this event\'s record made unreadable: the page is out of date', { skip: root && 'permissions do not hold for root' }, () => {
  const H = setup({ attendees: LIST });
  triage(H);
  draftApprove(H);
  assert.equal(stale(H), false, 'current to begin with');
  assert.match(readFileSync(paths(H).outbox, 'utf8'), /class="copy"/);
  chmodSync(paths(H).ledger, 0o000);
  try {
    assert.equal(stale(H), true, 'an unreadable record leaves the page out of date');
  } finally {
    chmodSync(paths(H).ledger, 0o600);
  }
  assert.equal(stale(H), false, 'readable again, as it was: current');
});

test('another event\'s record made unreadable: this page is out of date', { skip: root && 'permissions do not hold for root' }, () => {
  const A = setup({ attendees: LIST });
  triage(A);
  draftApprove(A);
  const B = setup({ attendees: LIST, home: A.HOME, event: { slug: 'evb', name: 'Expo B' } });
  triage(B);
  cli(A, 'flow', ['next', '--event', A.slug]);
  assert.equal(stale(A), false, 'current to begin with');
  const other = join(B.dir, 'ledger.jsonl');
  chmodSync(other, 0o000);
  try {
    assert.equal(stale(A), true);
  } finally {
    chmodSync(other, 0o600);
  }
});
