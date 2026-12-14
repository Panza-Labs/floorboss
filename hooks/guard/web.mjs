// Copyright 2026 Potrero Ventures LLC
// SPDX-License-Identifier: Apache-2.0
// WebFetch and WebSearch during a run: no long or multi-line address or query, and WebFetch only to pages floorboss
// has a reason to open (the list page the user named, event apps, LinkedIn profiles; for the researcher, hosts a
// search returned and companies on the list), in shapes that carry no data: no query, no fragment, a short path.
import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { home } from '../../lib/paths.mjs';
import { readUrl, pageKey, carriesData, EVENT_APP_HOSTS } from '../../lib/security.mjs';
import { readLedger } from '../../lib/ledger.mjs';
import { writeText } from '../../lib/jsonio.mjs';
import { withLock } from '../../lib/lock.mjs';
import { readJsonStrict } from './shared.mjs';
import { lockNote } from './run.mjs';

// Claude Code's own web tools (WebFetch, WebSearch) during a floorboss run: a link or a search query can carry
// what Claude read out of the session (an attendee list, a CRM export). So while a run is under way neither takes a
// long or multi-line address or query, a search is at most SEARCH_CAP characters, and WebFetch opens only:
// - the list page the user named (site_allowed), exactly, or its next pages by number; another page of that site
//   asks the user, as the browser does; a subdomain of it, a query or a fragment is refused;
// - the event apps floorboss knows, with no query or fragment and a short plain path;
// - LinkedIn profiles, /in/<slug>, a slug of letters, digits and hyphens.
// The attendee-researcher agent reads the open web too: hosts its own searches returned and the companies' own sites
// (their email domains), the bare host or www. only, no query or fragment, a path of at most RESEARCH_PATH_CAP
// characters, and a capped number of pages per host for each researcher and per run (webCount). Outside a run both tools are let through.
export const WEB_TOOLS = new Set(['WebFetch', 'WebSearch']);
export const WEB_CAP = 300;
// A search query during a run: a person's name, company and role, or two companies and a product area, fit well
// under this. A longer one is refused, whoever asks.
export const SEARCH_CAP = 100;
// The researcher's page path on a company or seen host (decoded), and an event-app page's path.
export const PATH_CAP = 120;
// The researcher's page path on a company or seen host (decoded): a press release's dated slug fits.
export const RESEARCH_PATH_CAP = 200;
// A LinkedIn profile slug: names and a short id ("ana-berg-12ab34cd") fit; a sentence doesn't.
export const SLUG_MAX = 60;
// What one run may ask of the web (webCount), counted per session that ran floorboss, for 12 hours; the pages per host
// are counted per researcher agent (each researches one person or company). A research run
// at its default size is 20 people at 10 searches each and up to 20 company briefs and agenda lookups at a few
// searches and pages each; the caps leave room for that twice over, and stop a loop that reads or searches on.
export const WEB_CAPS = { researcherFetches: 600, researcherFetchesPerHost: 25, researcherSearches: 800, mainSearches: 40, mainFetches: 200 };
// Only floorboss's own researcher, by its full name (Claude Code names a plugin's agent "<plugin>:<agent>"):
// another plugin's agent of the same name may have file tools, and one named attendee-researcher in a project's
// own .claude/agents could otherwise claim its web access.
export const isResearcher = (input) => String(input?.agent_type ?? '') === 'floorboss:attendee-researcher';
const bare = (h) =>
  String(h || '')
    .toLowerCase()
    .replace(/^www\./, '');
const under = (host, root) => host === root || host.endsWith(`.${root}`);
// A plain path: segments of letters, digits and . _ ~ = - only (as decoded), at most PATH_CAP long.
const plainPath = (p) => p.length <= PATH_CAP && /^(\/[a-z0-9._~=-]+)*\/?$/.test(p);

// The fixed sites' rules for one address: 'ok', 'ask' (another page of the event's own site), a refusal, or null when
// the address is on none of them.
function fixedSite(text, u, { hosts = [], pages = [] }) {
  const hasQ = text.includes('?'),
    hasF = text.includes('#');
  const where = `${u.host}${u.path.slice(0, 40)}`;
  if (under(u.host, 'linkedin.com')) {
    if (!/^((www|[a-z]{2})\.)?linkedin\.com$/.test(u.host)) return `WebFetch was asked to open ${u.host}, a LinkedIn subdomain; during a floorboss run it opens LinkedIn profiles at linkedin.com, www. or a two-letter country name only.`;
    if (hasQ || hasF || !new RegExp(`^/in/[\\p{L}0-9-]{1,${SLUG_MAX}}/?$`, 'u').test(u.path))
      return `WebFetch was asked to open ${where}${hasQ || hasF ? ' with a query or fragment' : ''}; during a floorboss run it opens only LinkedIn profiles (/in/ and a name of letters (any alphabet), digits and hyphens, at most ${SLUG_MAX}), with nothing after them.`;
    return 'ok';
  }
  if (EVENT_APP_HOSTS.some((r) => under(u.host, r))) {
    if (hasQ || hasF) return `WebFetch was asked to open ${where} with a query or fragment; during a floorboss run an event app's pages open without one.`;
    if (!plainPath(u.path)) return `WebFetch was asked to open ${where}, an event-app page whose path is long or not a plain page name; during a floorboss run such a path could carry data.`;
    return 'ok';
  }
  const site = hosts.find((h) => under(u.host, bare(h)));
  if (!site) return null;
  if (u.host !== bare(site) && u.host !== `www.${bare(site)}`)
    return `WebFetch was asked to open ${u.host}, a subdomain of the event site you named (${bare(site)}); during a floorboss run only that site's own list page opens.`;
  if (hasF) return `WebFetch was asked to open ${where} with a fragment; during a floorboss run the event site's list page opens as you gave it.`;
  // Pages compared with www. taken off the host on both sides.
  const nk = (x) => String(x).replace(/^(https?:\/\/)www\./, '$1');
  const saved = pages.map(nk);
  const key = nk(pageKey(u));
  if (!hasQ && saved.includes(key)) return 'ok';
  // The list's next pages: ?page=2 (or p=, pg=) on the list page, or /page/2 after it.
  const q = text.slice(text.indexOf('?'));
  if (hasQ && saved.includes(key) && /^\?(page|p|pg)=\d{1,4}$/i.test(q)) return 'ok';
  const m = /^(.*)\/page\/\d{1,4}$/.exec(key);
  if (!hasQ && m && saved.includes(m[1])) return 'ok';
  if (hasQ)
    return `WebFetch was asked to open ${where} with a query; during a floorboss run WebFetch opens the event site's list page without one (or its next pages by number). If the list page needs its query, open it in the browser, which asks the user first, or ask the user for the attendee export file.`;
  if (!plainPath(u.path)) return `WebFetch was asked to open ${where}, a page whose path is long or not a plain page name; during a floorboss run such a path could carry data.`;
  return 'ask';
}

export function webRefusal(tool, input, run = { active: false }, sites = [], { researcher = false, seen = [], companies = [], asks = null } = {}) {
  if (!run.active) return null;
  const s = Array.isArray(sites) ? { hosts: sites, pages: [] } : sites || {};
  const why = 'during a floorboss run, Claude may fetch only event and connector sites; a link can carry data out.';
  const text = String((tool === 'WebSearch' ? input?.query : input?.url) ?? '');
  const what = tool === 'WebSearch' ? 'search query' : 'address';
  const carry = carriesData(text, what);
  if (carry) return `${carry}, and ${why}${lockNote(run, null, { wide: true })}`;
  if (tool === 'WebSearch')
    return text.length > SEARCH_CAP
      ? `that search query is ${text.length} characters long (the limit while floorboss runs is ${SEARCH_CAP}): a search names a person, a company and a role, never what Claude read.${lockNote(run, null, { wide: true })}`
      : null;
  const u = readUrl(text);
  if (!u || !['http:', 'https:'].includes(u.scheme) || !u.host || u.odd)
    return `WebFetch was asked to open ${JSON.stringify(text.slice(0, 80))}, which isn't a plain web address floorboss can check, and ${why}${lockNote(run, null, { wide: true })}`;
  const fixed = fixedSite(text, u, s);
  if (fixed === 'ok') return null;
  if (fixed === 'ask') {
    if (researcher || !Array.isArray(asks))
      return `WebFetch was asked to open ${u.host}${u.path.slice(0, 40)}, a page of the event's own site other than the list page you gave; the researcher doesn't open those.`;
    asks.push(
      `floorboss: Claude is about to fetch a page on the event's own site, which floorboss can't vouch for:\n\n${u.href.slice(0, 600)}\n\nThe list page you gave opens without asking; this is another page. Allow only if it is the event's attendee or speaker list (or another page of it) and you expected it.`
    );
    return null;
  }
  if (fixed) return `${fixed}${lockNote(run, null, { wide: true })}`;
  // The researcher reads the open web, but only pages its own searches turned up and the companies' own sites
  // (their email domains), each as the bare host or www.: a page it reads can't send it to a host, a subdomain or a
  // query of the page's choosing.
  if (researcher) {
    const h = bare(u.host);
    if (!(seen.some((x) => bare(x) === h) || companies.some((x) => bare(x) === h)))
      return `WebFetch was asked to open ${u.host}, which none of this run's searches turned up and which isn't the site of a company on the list (as itself or with www.). The researcher opens only pages its searches found and the companies' own sites, so a page can't send it, or what it holds, somewhere else.`;
    if (text.includes('?') || text.includes('#'))
      return `WebFetch was asked to open ${u.host}${u.path.slice(0, 40)} with a query or fragment. The researcher opens pages without one (the address with the part from "?" or "#" taken off), so a link can't carry what it holds.`;
    if (u.path.length > RESEARCH_PATH_CAP)
      return `WebFetch was asked to open a page on ${u.host} whose path is ${u.path.length} characters long (the researcher's limit is ${RESEARCH_PATH_CAP}), so a link can't carry what it holds.`;
    return null;
  }
  return `WebFetch was asked to open ${u.host}${u.path.slice(0, 40)}, and ${why} It opens LinkedIn profiles, the event apps floorboss knows and the event list page you named.${lockNote(run, s.hosts || [], { wide: true })}`;
}

// The run's count of web calls (web-count.json, written by the guard only): the researcher's pages per host and in
// all, its searches, and the main chat's searches, per session that ran floorboss (key), for 12 hours from the first.
// Counted when the call is let through. A count it can't take (the file busy past a few seconds, or unreadable)
// refuses the call: it fails closed.
const COUNT_MS = 12 * 3600 * 1000;
const countPath = () => join(home(), 'web-count.json');
export function webCount({ tool, researcher = false, key = 'none', host = '', agent = '', nowMs = Date.now() }) {
  const k = String(key || 'none').slice(0, 120);
  const h = bare(host);
  const fetch = tool === 'WebFetch';
  const a = String(agent || 'none').slice(0, 80);
  let said = null;
  try {
    withLock(
      'web-count',
      () => {
        const v = readJsonStrict(countPath(), {});
        const runs = Object.fromEntries(Object.entries(v?.runs || {}).filter(([, r]) => Number(r?.since) > nowMs - COUNT_MS && Number(r?.since) <= nowMs + 60000));
        const r = { since: nowMs, fetches: 0, searches: 0, main_searches: 0, main_fetches: 0, agents: {}, ...(runs[k] || {}) };
        r.agents = Object.fromEntries(Object.entries(r.agents || {}).slice(-500));
        if (fetch && !researcher) {
          if (r.main_fetches >= WEB_CAPS.mainFetches) said = `this chat has opened ${r.main_fetches} pages with WebFetch in this run (the limit is ${WEB_CAPS.mainFetches} in 12 hours)`;
          else r.main_fetches++;
        } else if (fetch) {
          if (r.fetches >= WEB_CAPS.researcherFetches) said = `the researcher has read ${r.fetches} pages in this run (the limit is ${WEB_CAPS.researcherFetches} in 12 hours)`;
          else if ((r.agents[a]?.[h] || 0) >= WEB_CAPS.researcherFetchesPerHost)
            said = `this researcher has read ${r.agents[a][h]} pages from ${h} (the limit is ${WEB_CAPS.researcherFetchesPerHost} a site for each researcher)`;
          else {
            r.fetches++;
            r.agents[a] = { ...(r.agents[a] || {}), [h]: (r.agents[a]?.[h] || 0) + 1 };
          }
        } else if (researcher) {
          if (r.searches >= WEB_CAPS.researcherSearches) said = `the researcher has run ${r.searches} searches in this run (the limit is ${WEB_CAPS.researcherSearches} in 12 hours)`;
          else r.searches++;
        } else if (r.main_searches >= WEB_CAPS.mainSearches) said = `this chat has run ${r.main_searches} web searches in this run (the limit is ${WEB_CAPS.mainSearches} in 12 hours)`;
        else r.main_searches++;
        if (said) return;
        runs[k] = r;
        writeText(countPath(), JSON.stringify({ runs }));
      },
      { waitMs: 4000, staleMs: 3000 }
    );
  } catch (e) {
    return `floorboss couldn't count this run's web calls (${String(e?.message || e).slice(0, 120)}), so it holds them`;
  }
  return said ? `${said}, so a loop can't carry what Claude read out bit by bit. A new chat starts the count again` : null;
}

// The hosts this run's web searches turned up (recorded after each search, by the PostToolUse hook), for 12 hours.
const SEEN_MS = 12 * 3600 * 1000;
const seenPath = () => join(home(), 'web-seen.json');
export function seenHosts(nowMs = Date.now()) {
  const v = readJsonStrict(seenPath(), {});
  return Object.entries(v?.hosts || {})
    .filter(([h, at]) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h) && Number(at) > nowMs - SEEN_MS && Number(at) <= nowMs + 60000)
    .map(([h]) => h);
}
// A host the researcher may then open is one the search engine returned, never one the search was asked about: a
// host named in the query (the model chose it, a page may have told it to) is left out, so is a bare public suffix
// ("co.uk" would open every site under it). Result fields named url/link are read first; plain text only without them.
const SUFFIX_ONLY =
  /^((co|com|org|net|ac|gov|edu|ne|or|go|gob|nic|mil|sch|ltd|plc)\.[a-z]{2}|github\.io|gitlab\.io|vercel\.app|netlify\.app|pages\.dev|workers\.dev|web\.app|firebaseapp\.com|herokuapp\.com|appspot\.com|blogspot\.com|wordpress\.com|azurewebsites\.net|cloudfront\.net|amazonaws\.com|s3\.amazonaws\.com|onrender\.com|fly\.dev|substack\.com|notion\.site|trycloudflare\.com|ngrok-free\.app|ngrok\.io|ngrok\.app|glitch\.me|r2\.dev|deno\.dev|repl\.co|replit\.app)$/;
const hostsIn = (text) =>
  [...String(text).matchAll(/https?:\\?\/\\?\/([a-z0-9.-]+\.[a-z]{2,})(?=[:/?#"\\\s]|$)/gi)].map((m) => m[1].toLowerCase().replace(/^www\./, ''));
export function recordSearchHosts(response, nowMs = Date.now(), query = '') {
  const asked = new Set([
    ...hostsIn(query),
    ...String(query)
      .toLowerCase()
      .split(/[^a-z0-9.-]+/)
      .filter((w) => /\.[a-z]{2,}$/.test(w))
      .map((w) => w.replace(/^www\./, ''))
  ]);
  const fields = [];
  const walk = (v, k = '') => {
    if (Array.isArray(v)) v.forEach((x) => walk(x, k));
    else if (v && typeof v === 'object') for (const [kk, x] of Object.entries(v)) walk(x, kk);
    else if (typeof v === 'string' && /^(url|link|href|uri|source_url)$/i.test(k)) fields.push(v);
  };
  walk(response);
  const raw = fields.length ? fields.flatMap(hostsIn) : hostsIn(JSON.stringify(response ?? ''));
  // The query squashed to its letters and digits ("evil.example.org.", "evil 。example。org" and "evil . example .
  // org" all become "evilexampleorg"): a host whose own squashed name is in it was named in the search. This leaves
  // out a little more than it must, which is the safe side.
  const squash = (x) =>
    String(x)
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
  const sq = squash(query);
  const named = (h) => {
    const bare = squash(h.replace(/^www\./, ''));
    return bare.length >= 4 && sq.includes(bare);
  };
  const found = new Set(
    raw.filter(
      (h) => h.split('.').length >= 2 && !SUFFIX_ONLY.test(h) && !named(h) && ![...asked].some((q) => q === h || q.endsWith(`.${h}`) || h.endsWith(`.${q}`))
    )
  );
  if (!found.size) return 0;
  const v = readJsonStrict(seenPath(), {});
  const hosts = Object.fromEntries(Object.entries(v?.hosts || {}).filter(([, at]) => Number(at) > nowMs - SEEN_MS));
  for (const h of found) hosts[h] = nowMs;
  const kept = Object.entries(hosts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3000);
  writeText(seenPath(), JSON.stringify({ hosts: Object.fromEntries(kept) }));
  return found.size;
}
// The companies' own sites: the email domains of people on the event lists, leaving out mail providers.
const FREEMAIL = /^(gmail|googlemail|outlook|hotmail|live|yahoo|icloud|me|mac|aol|proton|protonmail|gmx|web|mail|yandex|zoho)\./;
export function companyHosts() {
  const dir = join(home(), 'events');
  if (!existsSync(dir)) return [];
  const out = new Set();
  for (const slug of readdirSync(dir)) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) continue;
    const store = readJsonStrict(join(dir, slug, 'derived', 'contacts.json'), []);
    for (const c of Array.isArray(store) ? store : store?.contacts || []) {
      const d = String(c?.email || '')
        .toLowerCase()
        .split('@')[1];
      if (d && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) && !FREEMAIL.test(d)) out.add(d);
    }
  }
  return [...out];
}

// The event sites a run may open in the browser, beyond the fixed ones: only a site_allowed entry in an
// event's log, which one command writes (the flow's list_source answer) from a link in the user's own words.
// Links in event.json, onboarding.json or anything else Claude could have written from a page are never read.
// Returns those entries' hosts, and the list pages they name (scheme, host, port and path), which open without asking.
export function knownEventSites() {
  const dir = join(home(), 'events');
  if (!existsSync(dir)) return { hosts: [], pages: [] };
  const out = new Set(),
    pages = new Set();
  for (const slug of readdirSync(dir)) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug) || !existsSync(join(dir, slug, 'ledger.jsonl'))) continue;
    for (const e of readLedger(join(dir, slug, 'ledger.jsonl')).entries) {
      const host = String(e.host || '')
        .toLowerCase()
        .replace(/^www\./, '');
      if (
        e.type !== 'site_allowed' ||
        e.who !== 'user' ||
        !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) ||
        !String(e.said || '')
          .toLowerCase()
          .includes(host)
      )
        continue;
      // A link aggregator or a social site is never an event's own site.
      if (/(^|\.)(linkedin|google|bit\.ly|facebook|twitter|x\.com|t\.co|instagram)\b/.test(host)) continue;
      out.add(host);
      const u = typeof e.url === 'string' ? readUrl(e.url, { ports: true }) : null;
      if (u && !u.odd && u.host.replace(/^www\./, '') === host) pages.add(pageKey(u));
    }
  }
  return { hosts: [...out].sort(), pages: [...pages] };
}
