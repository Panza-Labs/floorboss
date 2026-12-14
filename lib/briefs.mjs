// Copyright 2026 Potrero Ventures LLC
// SPDX-License-Identifier: Apache-2.0
// The researcher's briefs. The attendee-researcher is the one agent with the open web, so its brief is never free
// text: floorboss's own step writes each brief to events/<slug>/briefs/ (a folder Claude's file tools may not write,
// lib/paths.mjs recordFile), and the guard starts the researcher only when its prompt is one of those files as written.
import { readdirSync, readFileSync, lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { home } from './paths.mjs';
import { writeText } from './jsonio.mjs';
import { looksLikeUrl } from './security.mjs';

export const BRIEF_MAX = 8000;
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const NAME = /^(company|person|briefing)-[a-z0-9][a-z0-9-]{0,80}$/;

// What a brief may hold, field by field, and where each comes from. A brief is read by the one agent with the open
// web, so every field either comes from a file Claude's tools can't write during a run, or is bounded (boundText: one
// short line, no run of more than six digits, no email address written or spelled out, no sum of money, no web
// address) or a flag. Anything else is dropped.
// - company, people[].name, people[].title, name, title, company (person): the event's contacts (derived/contacts.json,
//   written by floorboss's scripts from the attendee list). The attendee list itself can be written by Claude (an
//   event's attendees.csv, a list read from a page), so these are bounded: 80 characters.
// - id: floorboss's own contact id (c001), checked as one.
// - domain: an attendee's work address domain (derived/contacts.json); a host name, checked as one.
// - sender_company, sender_goal: config.json (own_company, goal), written by floorboss's scripts from the user's
//   setup answers; bounded (80 and 160 characters).
// - segment: the segment's name from the who-to-meet context skill, which Claude can write: bounded to 60 characters.
// - since: a date floorboss recorded in the event's log (the first message sent): YYYY-MM-DD or nothing.
// - known: flags only (customer or not, partner, whether there is a CRM), from floorboss's own CRM reading.
// - search_budget: a number from floorboss's settings, 1 to 20.
// Dropped (0.1.10 review): proof lines (the what-you-bring context, which Claude can write) and source hints (the
// who-to-meet context's "Research sources"). Nothing from CRM notes, owners, statuses or mail is ever put in.
// A run of 7 digits or more, with or without spaces, dashes or dots between them (a phone number, an account number).
const DIGITS = /\d(?:[\s.\-]*\d){6,}/;
// An email address spelled out ("ana at acme dot example", any case).
const SPELLED = /\bat\b[^,;]{1,40}\bdot\b/i;
// A sum of money: a currency sign or code next to digits, or two digits or a decimal with k or m ("400k", "EUR 400",
// "€1.2m"; "3M" the company name stays).
const MONEY = /[€$£¥]\s?\d|\d\s?[€$£¥]|\b(EUR|USD|GBP|CHF|JPY)\s?\d|\d\s?(EUR|USD|GBP|CHF|JPY)\b|(\d{2,}|\d\.\d+)\s?[km]\b/i;
export function boundText(v, max) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  // Checked as folded (NFKC): a full-width or small @, digits or letters read as the plain ones.
  const f = t.normalize('NFKC');
  if (!t || t.length > max || /[\r\n\t\u2028\u2029]/.test(f) || DIGITS.test(f) || /@|%40/i.test(f) || SPELLED.test(f) || MONEY.test(f) || looksLikeUrl(f))
    return null;
  return t;
}
const host = (v) => (typeof v === 'string' && v.length <= 100 && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(v) ? v : null);
const cid = (v) => (typeof v === 'string' && /^[a-z]{0,3}\d{1,6}$/i.test(v) ? v : null);
const budget = (v) => (Number.isInteger(v) && v >= 1 && v <= 20 ? v : null);
const strip = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));
// The company brief's search budget (agents/attendee-researcher.md, company mode).
export const COMPANY_SEARCHES = 8;
export function briefOf(kind, b = {}) {
  const person = (p) => strip({ id: cid(p?.id), name: boundText(p?.name, 80), title: boundText(p?.title, 80) });
  if (kind === 'company') {
    const k = b.known;
    return strip({
      mode: 'company',
      company: boundText(b.company, 80),
      sender_company: boundText(b.sender_company, 80),
      sender_goal: boundText(b.sender_goal, 160),
      people: (Array.isArray(b.people) ? b.people : []).slice(0, 30).map(person).filter((p) => p.name),
      domain: host(b.domain),
      known: k ? strip({ customer: !!k.customer, relation: ['partner', 'customer'].includes(k.relation) ? k.relation : null, has_crm: !!k.has_crm }) : null,
      search_budget: COMPANY_SEARCHES
    });
  }
  if (kind === 'person')
    return strip({ id: cid(b.id), name: boundText(b.name, 80), title: boundText(b.title, 80), company: boundText(b.company, 80), segment: boundText(b.segment, 60), search_budget: budget(b.search_budget) });
  if (kind === 'briefing')
    return strip({
      mode: 'briefing',
      company: boundText(b.company, 80),
      people: (Array.isArray(b.people) ? b.people : []).slice(0, 30).map((p) => strip({ name: boundText(p?.name, 80), title: boundText(p?.title, 80) })).filter((p) => p.name),
      since: typeof b.since === 'string' && /^\d{4}-\d{2}-\d{2}/.test(b.since) ? b.since.slice(0, 10) : null
    });
  throw new Error(`"${String(kind).slice(0, 20)}" isn't a kind of brief floorboss writes.`);
}

// Writes the brief (one line of JSON, its fields as briefOf keeps them) and returns its path: briefs/<kind>-<key>.json,
// the key as given when it is a plain name (c001, acme-1a2b3c), else a short hash of it. A brief already there with the
// same text is left alone.
export function writeBrief(eventDir, kind, key, brief) {
  const k = String(key ?? '');
  const name = `${kind}-${/^[a-z0-9][a-z0-9-]{0,80}$/.test(k) ? k : createHash('sha256').update(k).digest('hex').slice(0, 12)}`;
  if (!NAME.test(name)) throw new Error(`"${String(kind).slice(0, 20)}" isn't a kind of brief floorboss writes.`);
  const text = JSON.stringify(briefOf(kind, brief));
  if (text.length > BRIEF_MAX) throw new Error(`The researcher's brief for ${name} is over ${BRIEF_MAX} characters.`);
  const path = join(eventDir, 'briefs', `${name}.json`);
  let had = null;
  try {
    had = readFileSync(path, 'utf8');
  } catch {
    had = null;
  }
  if (had !== text) writeText(path, text);
  return path;
}

// The briefs folders the guard reads: events/<slug>/briefs of a real event (an event.json that isn't the mock's), with
// no link anywhere from the data folder down (events, the event's folder, briefs), so a folder Claude can write can't
// stand in for one.
function briefDirs() {
  const root = home();
  let realRoot;
  try {
    realRoot = realpathSync(root);
  } catch {
    return [];
  }
  const dir = join(root, 'events');
  const isDir = (p) => {
    try {
      const st = lstatSync(p);
      return st.isDirectory() && !st.isSymbolicLink();
    } catch {
      return false;
    }
  };
  if (!isDir(dir)) return [];
  const out = [];
  for (const slug of readdirSync(dir)) {
    if (!SLUG.test(slug)) continue;
    const ed = join(dir, slug),
      bd = join(ed, 'briefs');
    if (!isDir(ed) || !isDir(bd)) continue;
    try {
      if (realpathSync(bd) !== join(realRoot, 'events', slug, 'briefs')) continue;
      const evf = join(ed, 'event.json');
      const st = lstatSync(evf);
      if (!st.isFile()) continue;
      if (JSON.parse(readFileSync(evf, 'utf8'))?.mock) continue;
    } catch {
      continue;
    }
    out.push({ slug, dir: bd });
  }
  return out;
}
// The brief file's text, read as the guard reads it (a plain file, not a link, of a brief's name), or null.
function briefText(dir, f) {
  if (!f.endsWith('.json') || !NAME.test(f.slice(0, -5))) return null;
  try {
    const fp = join(dir, f);
    const st = lstatSync(fp);
    if (!st.isFile() || st.size > BRIEF_MAX) return null;
    return readFileSync(fp, 'utf8');
  } catch {
    return null;
  }
}

// Is this prompt one of the briefs floorboss wrote, as written? A line break or two at the end aside (Claude may add
// one), nothing else differs: no word added, no field, no reformatting.
export function isBrief(prompt) {
  const p = String(prompt ?? '');
  const body = p.replace(/[\r\n]+$/, '');
  if (!body || p.length - body.length > 2 || body.length > BRIEF_MAX) return false;
  for (const { dir } of briefDirs()) {
    let names = [];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const f of names) if (briefText(dir, f) === body) return true;
  }
  return false;
}

// The short form a step tells Claude to use: one line naming the brief file,
// "floorboss brief: events/<slug>/briefs/<file>.json". Returns that brief's text (the guard hands it to the researcher
// in place of the line), or null when the line names no brief floorboss wrote.
export const BRIEF_LINE = 'floorboss brief: ';
export function briefFromLine(prompt) {
  const m = /^floorboss brief: events\/([a-z0-9][a-z0-9-]{0,63})\/briefs\/([a-z0-9-]+\.json)\n?$/.exec(String(prompt ?? ''));
  if (!m) return null;
  const d = briefDirs().find((x) => x.slug === m[1]);
  return d ? briefText(d.dir, m[2]) : null;
}
// The line for a brief file floorboss wrote (its path under the data folder).
export const briefLine = (path) => {
  const m = /[\\/]events[\\/]([a-z0-9][a-z0-9-]{0,63})[\\/]briefs[\\/]([a-z0-9-]+\.json)$/.exec(String(path));
  return m ? `${BRIEF_LINE}events/${m[1]}/briefs/${m[2]}` : null;
};
// What a step gives for one researcher: the brief file (its text, for Codex, which runs the researcher itself) and
// the one line Claude sends as the Agent call's whole prompt.
export const briefAgent = (path) => ({ input_file: path, prompt: briefLine(path) });
