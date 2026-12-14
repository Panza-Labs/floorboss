// Copyright 2026 Potrero Ventures LLC
// SPDX-License-Identifier: Apache-2.0
// The browser: where it may go during a run, and the two windows the user can open (sending notes in an event
// app or LinkedIn, logging to the CRM): which pages, which actions, which keys, and what may be typed.
import { join } from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import { home } from '../../lib/paths.mjs';
import {
  siteKind,
  isBrowserReadTool,
  isNavigateTool,
  bareBrowserTool,
  readUrl,
  pageKey,
  looksLikeUrl,
  hostAllowed,
  crmPageAllowed,
  carriesData,
  tenantCrmHost,
  URL_CAP,
  EVENT_APP_HOSTS,
  CRM_WEB_HOSTS
} from '../../lib/security.mjs';
import { verifySend, eventRecord, approvalHash } from '../../lib/sendcheck.mjs';
import { loadEvent } from '../../lib/event.mjs';
import { leaves, readJsonStrict, recent, squash } from './shared.mjs';
import { notRealEvent } from './sends.mjs';

// A browser call that opens LinkedIn messaging, or an app's inbox or messages page, without the user's yes.
// Addresses are read as the browser reads them (lib/security.mjs readUrl): percent-encoded, doubled-slash or
// upper-case spellings of the same page are the same page.
export function inboxRefusal(args, config) {
  const urls = leaves(args)
    .map(([, v]) => readUrl(v))
    .filter((u) => u && u.host);
  const ok = config?.inbox_read || {};
  for (const u of urls) {
    const li = /(^|\.)linkedin\.(com|test)$/.test(u.host);
    if (li && /^\/(messaging|inbox)(\/|$)/.test(u.path) && ok.linkedin !== true)
      return "floorboss doesn't open your LinkedIn messages: you didn't allow it (inbox_read.linkedin). Ask the user whether they replied instead.";
    if (
      !li &&
      /\/(inbox|messages|messaging|chat)(\/|$)/.test(u.path) &&
      !/(^|\.)(app\.hubspot\.com|mail\.google\.com)$|(^|\.)outlook\./.test(u.host) &&
      ok.app !== true
    )
      return "floorboss doesn't open the event app's inbox: you didn't allow it (inbox_read.app). Ask the user whether they replied instead.";
  }
  return null;
}

// The fixed hosts (event apps floorboss knows, LinkedIn, CRM web apps) open with no prompt, so an address there
// is held to the shapes floorboss's own reading uses: anything more could carry what this session read.
//
// Queries floorboss needs, and nothing else (a fragment never; an empty "#" carries nothing):
// - page=<1 to 4 digits> on an event app: the list reading goes "one page at a time"
//   (skills/attendee-research/scripts/collect-prompt.mjs; the flow's list_source "app" answer).
// - q, query, search or keyword=<a listed person's name> on an event app, in the send window only: the app's
//   people search opened by its link with their name (skills/flow/scripts/steps/channels.mjs app_send_window;
//   test/sims/lib/generated.mjs app_send_one).
// - q, query, search or term=<a listed contact's name, part of it, company or email> on a CRM web app, in the
//   CRM log window only: "find each contact" (skills/event-outreach/scripts/commands/crm-log.mjs; sims crm_log).
//   An email in an address is still refused (carriesData), so that search is typed into the page instead.
// Paths: LinkedIn opens /in/<slug> (letters, digits, hyphens, at most 100) and /messaging (its own yes guards
// it, inboxRefusal); floorboss reads no company page, no old /pub page and no profile sub-page in the browser.
// On an event app or CRM web app a path is at most PATH_CAP characters of letters, digits and . _ ~ = -
// between slashes (people lists, profiles and CRM records all fit); the saved list page opens as saved.
// What a page does after it opens (a redirect, its own script) no hook can see: SECURITY.md says so.
const PATH_CAP = 120;
const SEGMENT = /^[\p{L}\p{N}._~=-]*$/u;
const LI_PATH = /^\/in\/[\p{L}\p{N}-]{1,100}\/?$|^\/messaging(\/|\/thread\/[a-z0-9_=-]{1,100}\/?)?$/u;
const APP_SEARCH = new Set(['q', 'query', 'search', 'keyword']);
const CRM_SEARCH = new Set(['q', 'query', 'search', 'term']);
const under = (host, root) => host === root || host.endsWith(`.${root}`);
const fixedKind = (u) => siteKind(u) || (CRM_WEB_HOSTS.some((r) => under(u.host, r)) ? 'crm' : null);
// An event app's own hosts, which only the vendor runs: the bare name, www. and app.
const appRoot = (host) => EVENT_APP_HOSTS.find((r) => under(host, r));
const ownAppHost = (host) => {
  const r = appRoot(host);
  return !!r && [r, `www.${r}`, `app.${r}`].includes(host);
};

// The event-app hosts the events name in event.json (app_url in its settings), which only floorboss's own
// commands write. With the site_allowed hosts these open with no prompt; another app subdomain asks.
// Each event is read on its own: a damaged event.json, or a mock event's, names no host and stops nothing else.
export function eventAppHosts() {
  const dir = join(home(), 'events');
  if (!existsSync(dir)) return [];
  const out = new Set();
  for (const slug of readdirSync(dir)) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug) || notRealEvent(slug)) continue;
    let ev;
    try {
      ev = readJsonStrict(join(dir, slug, 'event.json'), null);
    } catch {
      continue;
    }
    for (const v of [ev?.settings?.app_url, ev?.app_url]) {
      const u = typeof v === 'string' ? readUrl(v) : null;
      if (u?.host && !u.odd && siteKind(u) === 'app') out.add(u.host.replace(/^www\./, ''));
    }
  }
  return [...out];
}

// The values a window's search may carry: a listed person's whole name, its parts, and (for the CRM) company and email.
const nameForms = (name) => {
  const n = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return n.length ? [n.join(' '), n[0], n.slice(1).join(' '), n[n.length - 1]] : [];
};
export function windowQueries(browserSend, crmLog) {
  const appQueries = browserSend
    ? browserItems(browserSend.event)
        .filter((x) => (browserSend.ids || []).includes(`${x.id}:${x.touch}`))
        .flatMap((x) => nameForms(x.name))
    : [];
  const crmQueries = crmLog ? logItems(crmLog.event).flatMap((x) => [...nameForms(x.name), x.company, x.email, `${x.name || ''} ${x.company || ''}`]) : [];
  return { appQueries, crmQueries };
}

// Why an address on a fixed host can't open: { deny } for a shape floorboss never uses, { ask } for an event-app
// subdomain no event names, or null.
export function fixedShape(tool, u, { named = [], pages = [], appQueries = [], crmQueries = [] } = {}) {
  const kind = fixedKind(u);
  if (!kind) return null;
  let url;
  try {
    url = new URL(u.href);
  } catch {
    return { deny: `${tool}: that address can't be read, and a floorboss run is under way.` };
  }
  const where = kind === 'linkedin' ? 'LinkedIn' : kind === 'app' ? 'an event app' : 'a CRM web app';
  if (url.hash.length > 1)
    return { deny: `${tool} was asked to open ${u.host} with a fragment (#…) in the address, and a floorboss run is under way: on ${where} the browser opens plain pages only. Open it without the part after #.` };
  const saved = pages.includes(pageKey(u)) && !url.search;
  const params = [...url.searchParams];
  if (url.search.length > 1) {
    const listed = (vals) => {
      const set = new Set(vals.filter((v) => v != null && String(v).trim()).map(squash));
      return (v) => set.has(squash(v));
    };
    const okApp = listed(appQueries),
      okCrm = listed(crmQueries);
    const fits =
      params.length === 1 &&
      (kind === 'app'
        ? (params[0][0] === 'page' && /^\d{1,4}$/.test(params[0][1])) || (APP_SEARCH.has(params[0][0]) && okApp(params[0][1]))
        : kind === 'crm' && CRM_SEARCH.has(params[0][0]) && okCrm(params[0][1]));
    if (!fits)
      return {
        deny: `${tool} was asked to open ${u.host}${u.path.slice(0, 40)} with a query (?…), and a floorboss run is under way. On ${where} the browser allows only two queries. These are a list's page number and a search for a listed person. Try the page without the query.${kind === 'app' ? ' If the list needs it, ask the user for the attendee export file.' : ''}`
      };
  }
  if (kind === 'linkedin') {
    if (!LI_PATH.test(u.path))
      return { deny: `${tool} was asked to open LinkedIn's ${u.path.slice(0, 40)}, and a floorboss run is under way: on LinkedIn the browser opens only a person's profile (/in/<name>) and your messages (/messaging).` };
    return null;
  }
  if (!saved && (u.path.length > PATH_CAP || !u.path.split('/').every((s) => SEGMENT.test(s))))
    return {
      deny: `${tool} was asked to open ${u.host}${u.path.slice(0, 40)}…, and a floorboss run is under way: on ${where} the browser opens only short plain paths. They hold at most ${PATH_CAP} characters. Each part may use letters and digits. It may also use the marks . _ ~ = -`
    };
  const bare = u.host.replace(/^www\./, '');
  if (kind === 'app' && !ownAppHost(u.host) && !named.some((h) => String(h).toLowerCase().replace(/^www\./, '') === bare))
    return {
      ask: `floorboss: the browser is about to open ${u.host}, an event app address that no event of yours names:\n\n${u.href.slice(0, 300)}\n\nAllow only if this is your event's own page in that app.`
    };
  return null;
}

// The values of a browser call that are read as addresses: its address fields (url, href, link, uri), and on a
// navigate tool any other text that looks like an address, so an address can't hide in a field this skips.
// A navigate tool's other fields (Claude in Chrome's tabId, chrome-devtools' type "url", a timeout or waitUntil)
// are no address and are left alone.
const ADDRESS_FIELD = /(^|\.)(url|href|link|uri)$/i;
export function navValues(tool, args) {
  const nav = isNavigateTool(tool);
  return leaves(args).filter(([p, v]) => {
    const s = String(v ?? '').trim();
    if (!s) return false;
    if (ADDRESS_FIELD.test(p)) return true;
    return nav && typeof v === 'string' && (looksLikeUrl(s) || !!readUrl(s));
  });
}

// The fields a navigate call may carry beside its address, with the values each may take. Anything else (a
// browser's launch options, a proxy, a page script, a nested object, a flag starting "--") is refused: a field
// floorboss doesn't know could change where every later request goes or what the page runs.
const DIGITS = (v) => (typeof v === 'number' && Number.isInteger(v) && v >= 0) || (typeof v === 'string' && /^\d{1,12}$/.test(v));
const ONE_OF = (...xs) => (v) => typeof v === 'string' && xs.includes(v);
const BOOL = (v) => typeof v === 'boolean';
const WAIT_UNTIL = ONE_OF('load', 'domcontentloaded', 'networkidle', 'networkidle0', 'networkidle2', 'commit');
const NAV_FIELDS = {
  tabId: DIGITS,
  timeout: DIGITS,
  type: ONE_OF('url', 'back', 'forward', 'reload'),
  waitUntil: WAIT_UNTIL,
  'waitUntil[]': WAIT_UNTIL,
  ignoreCache: BOOL,
  background: BOOL,
  handleBeforeUnload: ONE_OF('accept', 'decline')
};
const NAV_ADDRESS = new Set(['url', 'href', 'link', 'uri']);
export function navFieldRefusal(tool, args) {
  if (!isNavigateTool(tool)) return null;
  for (const [p, v] of leaves(args)) {
    if (NAV_ADDRESS.has(p) && (v == null || typeof v === 'string')) continue;
    const ok = NAV_FIELDS[p];
    if (ok && ok(v) && !String(v).startsWith('--')) continue;
    const field = String(p).split(/[.[]/)[0] || p;
    return `${tool} was given a field floorboss doesn't let a page-opening call carry ("${field.slice(0, 40)}"), and a floorboss run is under way. Open the page with its address only.`;
  }
  return null;
}

// Any browser call, read or not, in a run or a window: no field that changes the browser itself (its launch
// options, a proxy, a page script, the "dangerous" switch), at any depth, and no value written as a flag ("--…").
const BROWSER_KEY = /^(launchoptions|allowdangerous|initscript|browseroptions)$|proxy/i;
export function browserKeyRefusal(tool, args) {
  for (const [p, v] of leaves(args)) {
    const key = String(p)
      .split(/\.|\[\]/)
      .find((k) => BROWSER_KEY.test(k));
    const flag = typeof v === 'string' && v.trimStart().startsWith('--');
    if (!key && !flag) continue;
    const field = key || String(p).split(/\.|\[\]/).filter(Boolean).pop() || 'a value';
    return `${tool} was given "${field.slice(0, 40)}", which ${key ? 'changes the browser itself' : 'is written as a browser flag (--…)'}, and floorboss has the browser limited now. Call it without that field.`;
  }
  return null;
}

// Where a browser call would go during a run or a window: only to pages floorboss has a reason to open.
// The event's own site (a site_allowed host) is a site floorboss knows nothing else about: only the list page
// the user gave opens without a word; any other page there is put to the user first (pushed to asks, with the
// whole address). A port is part of the page (lib/security.mjs pageKey): "expo.example:8443" is another site
// unless the saved list page has that port, and any other address with a port of its own is never opened.
export function navRefusal(tool, args, hosts, pages = [], asks = [], { apps = [], appQueries = [], crmQueries = [] } = {}) {
  const own = browserKeyRefusal(tool, args);
  if (own) return own;
  const field = navFieldRefusal(tool, args);
  if (field) return field;
  const ports = pages
    .map((p) => readUrl(p, { ports: true }))
    .filter((u) => u?.port)
    .map((u) => `${u.host}:${u.port}`);
  const vals = navValues(tool, args)
    .map(([, v]) => [String(v), readUrl(v, { ports })]);
  for (const [raw, u] of vals) {
    if (!u) {
      if (/^(back|forward|reload)$/i.test(raw.trim()) || !isNavigateTool(tool)) continue;
      return `${tool}: "${raw.slice(0, 80)}" isn't a web address floorboss can check, and a floorboss run is under way.`;
    }
    if (!['http:', 'https:'].includes(u.scheme))
      return `${tool} was asked to open a ${u.scheme} address, and a floorboss run is under way: the browser opens only web pages floorboss has a reason to (LinkedIn profiles, the event's app or site, your CRM).`;
    const carry = carriesData(raw);
    if (carry) return `${tool}: ${carry}, and a floorboss run is under way: a link can carry what this session read out of it.`;
    if (!hostAllowed(u, hosts))
      return `${tool} was asked to open ${u.host}${u.port ? `:${u.port}` : ''}${u.path.slice(0, 40)}, and a floorboss run is under way: the browser opens only LinkedIn profiles, the event apps floorboss knows, your CRM's web app and the event's own site then.`;
    // The fixed hosts: only the shapes floorboss's own reading uses (fixedShape), and an app subdomain no event names asks.
    const shape = fixedShape(tool, u, { named: [...hosts, ...apps], pages, appQueries, crmQueries });
    if (shape?.deny) return shape.deny;
    if (shape?.ask) {
      asks.push(shape.ask);
      continue;
    }
    // A customer's own subdomain of a CRM (anyone can have one): the user says it's theirs.
    if (tenantCrmHost(u.host)) {
      asks.push(
        `floorboss: the browser is about to open ${u.host}, a CRM site where every customer has their own address:\n\n${u.href.slice(0, 300)}\n\nAllow only if this is your own CRM.`
      );
      continue;
    }
    // The list page as saved: same scheme, host, port and path, and no query or fragment of its own.
    if (hostAllowed(u, []) || (pages.includes(pageKey(u)) && !/[?#]/.test(u.href))) continue;
    asks.push(
      `floorboss: the browser is about to open a page on the event's own site, which floorboss can't vouch for:\n\n${u.href.slice(0, 600)}\n\nThe list page you gave opens without asking; this is another page. Allow only if it is the event's attendee or speaker list (or another page of it) and you expected it.`
    );
  }
  return null;
}

// Inside the CRM log window the browser opens only the CRM's contact, record, search and task pages.
export function logNavRefusal(tool, args) {
  const vals = navValues(tool, args)
    .map(([, v]) => [String(v), readUrl(v)]);
  for (const [raw, u] of vals) {
    if (!u && /^(back|forward|reload)$/i.test(raw.trim())) continue;
    if (!u && !isNavigateTool(tool)) continue;
    if (/[\r\n\u2028\u2029]/.test(raw) || raw.length > URL_CAP)
      return `${tool} was asked to open an address that is long or spans lines, and the CRM log window is open: the browser opens only your CRM's own pages then.`;
    if (!crmPageAllowed(u))
      return `${tool} was asked to open ${u?.host ? `${u.host}${u.path.slice(0, 40)}` : JSON.stringify(raw.slice(0, 80))}, and the CRM log window is open: the browser opens only your CRM's contact, record, search and task pages then.`;
  }
  return null;
}

// Inside a send or CRM-log window the browser may read, open listed pages, click and type; nothing else.
const WINDOW_TOOLS = new Set([
  'click',
  'double_click',
  'hover',
  'type',
  'fill',
  'fill_form',
  'form_input',
  'press_key',
  'key',
  'select_option',
  'keyboard_type',
  'keyboard_press',
  'insert_text'
]);
const COMPUTER_ACTIONS = new Set([
  'left_click',
  'click',
  'double_click',
  'type',
  'key',
  'screenshot',
  'scroll',
  'scroll_to',
  'wait',
  'hover',
  'zoom',
  'mouse_move'
]);
export function windowRefusal(tool, args) {
  const t = bareBrowserTool(tool);
  if (isBrowserReadTool(tool) || WINDOW_TOOLS.has(t)) return null;
  if (t === 'computer' && COMPUTER_ACTIONS.has(String(args?.action || ''))) return null;
  return `${tool}${args?.action ? ` (${args.action})` : ''} isn't something the browser window allows: it opens the listed people's pages, clicks, and types the listed messages, nothing else.`;
}

// The send window opens only the platform of a note listed in it: LinkedIn only for a LinkedIn note with LinkedIn
// sending and its warning accepted, a known event app only for an app note. The typing check can't see the page, so
// this is where a note is kept on its platform, inbox pages included: the window already carries the reply check
// that let its notes in, and reply reads happen outside it.
export function windowSiteRefusal(tool, args, w) {
  const items = browserItems(w.event).filter((x) => (w.ids || []).includes(`${x.id}:${x.touch}`));
  let sending = {};
  try {
    sending = loadEvent(w.event).settings.sending || {};
  } catch {
    /* no event settings: only what's listed below can pass, and LinkedIn can't */
  }
  const linkedinOk = items.some((x) => x.where === 'LinkedIn') && (sending.channels || []).includes('linkedin') && !!sending.linkedin_ack;
  const appOk = items.some((x) => x.where !== 'LinkedIn');
  const urls = navValues(tool, args);
  for (const [, v] of urls) {
    const u = readUrl(v);
    const site = siteKind(u);
    if (!site || (site === 'linkedin' ? linkedinOk : appOk)) continue;
    return `${tool} was asked to open ${u.host}${u.path.slice(0, 40)}, and the send window is open for notes in ${site === 'linkedin' ? 'the event app' : 'LinkedIn'} only: it opens only the places its listed notes go.`;
  }
  return null;
}

// The approved app and LinkedIn notes listed for an event. Each is checked against the record when typed (noteWhy).
export function browserItems(slug) {
  const dir = join(home(), 'events', slug);
  if (notRealEvent(slug)) return [];
  const v = readJsonStrict(join(dir, 'derived', 'browser-send-list.json'), []);
  if (!Array.isArray(v) || !v.length) return [];
  // The list only names the person for the prompt; the user sees the text and the page and decides.
  return v.filter((x) => x && typeof x === 'object' && /^c\d+$/.test(String(x.id)) && x.via === 'browser');
}

// Why a listed note can't be typed in this send window now, or null: not a note the window was opened for, or what the
// record says of it now (sent, let through, stopped, booked or replied, and the rest of verifySend). The reply-check
// freshness is left out: it passed when the window opened, it lasts 90 seconds and a window 20 minutes, so it would
// refuse every legitimate note after the first.
export function noteWhy(w, nowMs) {
  const evDir = join(home(), 'events', w.event);
  const rec = eventRecord(evDir);
  const settings = loadEvent(w.event).settings;
  return (x) => {
    if (!(w.ids || []).includes(`${x.id}:${x.touch}`)) return { why: "this browser window wasn't opened for that note" };
    const r = verifySend(x, { evDir, settings, ...rec, nowMs, replyCheck: false });
    return r.ok ? { hash: r.hash } : { why: r.why };
  };
}

// The browser send window, if one is open: browser-send.json must match a window opened in that event's log
// (by its own command, with the user's words), at most 20 minutes ago.
export const windowKey = (kind, w) => `${kind}:${w.event}:${w.until}`;
// The call a prompt was about: a note written by the pre hook counts only for the post hook of that same call
// (Claude Code gives both the call's tool_use_id; without one, the session and tool name stand in).
export const callId = (input) => ({ call: String(input?.tool_use_id || ''), session: String(input?.session_id || ''), tool: String(input?.tool_name || '') });
export const sameCall = (note, input) =>
  note.call ? note.call === String(input?.tool_use_id || '') : note.session === String(input?.session_id || '') && note.tool === String(input?.tool_name || '');
export function openWindow(nowMs) {
  const bs = readJsonStrict(join(home(), 'browser-send.json'), null);
  if (!bs || bs.closed || !bs.event || !/^[a-z0-9-]+$/.test(bs.event) || notRealEvent(bs.event)) return null;
  const { entries } = eventRecord(join(home(), 'events', bs.event));
  const opened = entries.filter((e) => e.type === 'browser_send_opened' && e.until === bs.until && e.said).pop();
  if (!opened) return null;
  // Opened in the last 20 minutes, never dated ahead of the clock (a window "opened" tomorrow stays shut), and
  // closing within the next 21 minutes.
  return recent(opened.at, nowMs, 20 * 60000) && Date.parse(bs.until) > nowMs && Date.parse(bs.until) - nowMs <= 21 * 60000 ? bs : null;
}

// The CRM log window: the user's yes to log listed LinkedIn and app messages in their CRM's web app. Matches a
// crm_log_opened entry in that event's log (with the user's words), at most 20 minutes ago.
export function openLogWindow(nowMs) {
  const w = readJsonStrict(join(home(), 'crm-log-window.json'), null);
  if (!w || w.closed || !w.event || !/^[a-z0-9-]+$/.test(w.event) || notRealEvent(w.event)) return null;
  const { entries } = eventRecord(join(home(), 'events', w.event));
  const opened = entries.filter((e) => e.type === 'crm_log_opened' && e.until === w.until && e.said).pop();
  if (!opened) return null;
  return recent(opened.at, nowMs, 20 * 60000) && Date.parse(w.until) > nowMs && Date.parse(w.until) - nowMs <= 21 * 60000 ? w : null;
}
export function logItems(slug) {
  if (notRealEvent(slug)) return [];
  const evDir = join(home(), 'events', slug);
  const v = readJsonStrict(join(evDir, 'crm-log-list.json'), []);
  // A sent message (c001:1), or a reply read in LinkedIn or the app (c001:r:<its id>), the user asked to log.
  const items = Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && /^c\d+:(\d+|r:.+)$/.test(String(x.key)) && /^c\d+$/.test(String(x.id))) : [];
  if (!items.length) return [];
  // Is the body the text the user approved (the content-addressed draft their approval points at)? The list
  // is a file a session could write; the prompt says which bodies floorboss can vouch for and which it can't.
  const { state } = eventRecord(evDir);
  return items.map((x) => ({ ...x, _approved: !x.received && approvedBody(evDir, state, x.id, Number(x.touch)) === squash(x.body) }));
}
// The approved draft's body for a person's touch (squashed), or null.
function approvedBody(evDir, state, id, touch) {
  const appr = state[id]?.touches?.[touch]?.approved;
  if (!appr?.hash || !/^[0-9a-f]{24}$/.test(String(appr.hash))) return null;
  const d = readJsonStrict(join(evDir, 'drafts', `${appr.hash}.json`), null);
  if (!d || approvalHash(d, appr.to) !== appr.hash) return null;
  return squash(d.body);
}

// What may be typed inside the CRM log window: a listed item's own values, nothing else. Its body (the
// message logged), its name (whole, or first name and the rest, for a new contact's two fields), company,
// email, profile link, title, sent date (as written, or as a date field takes it) and the values in its fill,
// plus the activity type and a ticked or cleared box. Returns { why } or { bodies: [[item, text]] }.
const ACTIVITY_TYPES = new Set(['linkedin message', 'linkedin', 'note', 'notes', 'message', 'event app message', 'other']);
function dateForms(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d || '').trim());
  if (!m) return [];
  const [, y, mo, da] = m;
  return [
    `${y}-${mo}-${da}`,
    `${mo}/${da}/${y}`,
    `${da}/${mo}/${y}`,
    `${da}.${mo}.${y}`,
    `${Number(mo)}/${Number(da)}/${y}`,
    `${Number(da)}/${Number(mo)}/${y}`
  ];
}
export function logTyping(texts, items, hosts = []) {
  const bodies = [];
  for (const t of texts) {
    const s = squash(t);
    if (!s) continue;
    const hit = items.find((it) => it.body && s === squash(it.body));
    if (hit) {
      bodies.push([hit, t]);
      continue;
    }
    if (ACTIVITY_TYPES.has(s) || s === 'true' || s === 'false') continue;
    const own = items.some((it) => {
      const name = String(it.name || '')
        .trim()
        .split(/\s+/);
      const vals = [
        it.name,
        name[0],
        name.slice(1).join(' '),
        name[name.length - 1],
        it.company,
        it.email,
        it.profile_url,
        it.title,
        it.sent_on,
        ...dateForms(it.sent_on),
        it.channel,
        ...Object.values(it.fill && typeof it.fill === 'object' ? it.fill : {})
      ];
      return vals.some((x) => x != null && String(x).trim() && squash(x) === s);
    });
    // A listed link is typed only when the browser could open it anyway (a profile on LinkedIn or the event app).
    const url = looksLikeUrl(t) || (/[a-z]/i.test(t) && !!readUrl(t)?.host && !/\s/.test(t.trim()));
    if (own && (!url || hostAllowed(t.trim(), hosts))) continue;
    return {
      why: `the CRM log window types only the listed messages and their people's own details (name, company, email, profile link, title, date), and ${JSON.stringify(t.slice(0, 80))} isn't one of them.`
    };
  }
  return { bodies };
}
// Keys pressed in a browser window: plain keys, and Enter with a modifier (a send shortcut). No paste or other
// shortcut: a paste would put the clipboard in the page, whatever it holds.
export const KEY_OK =
  /^((cmd|ctrl|control|meta|command)\+)?(enter|return)$|^(enter|return|tab|escape|esc|backspace|delete|up|down|left|right|arrowup|arrowdown|arrowleft|arrowright|home|end|pageup|pagedown|space)$/i;
