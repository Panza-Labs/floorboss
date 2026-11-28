// isSharedDomain keeps its answers per list of extra shared domains (lib/normalize.mjs). The list's key joined the
// domains with one character, so two lists that join to the same text (one entry holding that character) shared
// answers; the key is now the list itself, written out whole, and the kept answers have a bound.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSharedDomain } from '../lib/normalize.mjs';

test('two extra lists that join to the same text keep their own answers', () => {
  assert.equal(isSharedDomain('mail.b.test', ['a.test', 'b.test']), true);
  assert.equal(isSharedDomain('mail.b.test', ['a.test\u0001b.test']), false);
});

test('answers stay right after many different lists', () => {
  for (let i = 0; i < 300; i++) assert.equal(isSharedDomain(`x${i}.test`, [`d${i}.test`]), false);
  assert.equal(isSharedDomain('mail.b.test', ['a.test', 'b.test']), true);
  assert.equal(isSharedDomain('mail.b.test', ['c.test']), false);
});
