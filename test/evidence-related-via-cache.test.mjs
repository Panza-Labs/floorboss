// A company related to another through a third on the list (relatedVia, skills/crm-triage/scripts/evidence.mjs) is
// worked out once per pair and list: the answer kept for a pair goes by what is on the list, not by how many keys it
// has (0.1.8 A7b). Two events with lists of the same length in one process shared their answers, so a match found
// through a company on one event's list was made at the other, where nothing joins the two.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relatedVia, accountMatches } from '../skills/crm-triage/scripts/evidence.mjs';
import { companyKey } from '../lib/normalize.mjs';

const [nws, northwind, bridge, globex] = ['NWS', 'Northwind', 'Northwind Web Services', 'Globex'].map(companyKey);

test('two lists of the same length with different companies: each pair is answered from its own list', () => {
  assert.equal(relatedVia(nws, northwind, [nws, northwind, bridge]), true, 'joined through the third on the list');
  assert.equal(relatedVia(nws, northwind, [nws, northwind, globex]), false, 'nothing joins them on this list');
  // And the other way round, in a fresh order of asking.
  assert.equal(relatedVia(northwind, nws, [northwind, nws, globex]), false);
  assert.equal(relatedVia(northwind, nws, [northwind, nws, bridge]), true);
});

test('the same list asked again, as a new array with the same keys, gives the same answer', () => {
  assert.equal(relatedVia(nws, northwind, [nws, northwind, bridge]), true);
  assert.equal(relatedVia(nws, northwind, [nws, northwind, bridge].slice()), true);
});

test('an account matched through the list at one event is not matched at another event whose list is as long', () => {
  const accounts = [{ key: northwind, label: 'Northwind', from: 'CRM' }];
  const contact = { name: 'A Person', email: 'a@nws.test', company: 'NWS', company_key: nws };
  assert.equal(accountMatches(contact, accounts, { listKeys: [nws, northwind, bridge] }).length, 1);
  assert.equal(accountMatches(contact, accounts, { listKeys: [nws, northwind, globex] }).length, 0);
});
