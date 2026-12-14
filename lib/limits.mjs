// Copyright 2026 Potrero Ventures LLC
// SPDX-License-Identifier: Apache-2.0
// How the chat that runs floorboss is limited (design 0.1.10, "the chat limits become a choice").
//
// The user answers one fixed question (lib/offered.mjs CHAT_LIMITS) with AskUserQuestion, in Claude Code. floorboss's
// guard records the answer itself, at PostToolUse of that call (hooks/guard.mjs), in limits.json in the data folder: "Only
// floorboss's tasks" for every chat, "Other tasks too" for the one chat that answered it (readLimits). Nothing else writes it. Claude's file tools can't (lib/paths.mjs recordFile: a file at the top of the
// data folder is a record), a chat held to the limits runs only floorboss's scripts in its shell, no script or saver
// writes it, `flow answer` refuses the question, a subagent's call records nothing, and an AskUserQuestion with other
// words or options records nothing.
//
// The choices, strongest first:
//   chat  "Only floorboss's tasks": after its first floorboss step the chat is limited until it ends (0.1.9's behaviour).
//   none  "Other tasks too", in the chat that answered it only: the wide limits never apply (the shell, agents, SendMessage and other tools, the web). A free
//         shell runs as the user: a hidden instruction could then change any floorboss file, approvals included, the
//         plugin's own settings, and read key files. Nothing here defends against that (SECURITY.md).
// No record, a damaged record, a record that can't be read, or an unknown choice: chat (fail closed). "work" (a dev build
// of 0.1.10 had it, "only while floorboss works") is unknown now: it reads as chat, and the question is asked again.
//
// The weaker-only-in-a-fresh-chat rule. A chat "has read outside text" (chat-reads.json, written by the guard only) once,
// after its first floorboss step was let through, the guard let through any call in it, or in a subagent of it, other than:
//   - a floorboss script call whose output, read by the guard after it ran, is one of NO_READ_STEPS (the disclaimer and
//     this question) or the disclaimer's own answer (noReadOutput); until that output is read the call is pending, and a
//     pending call counts as reading;
//   - AskUserQuestion, the quiet tools that only plan or keep a list (hooks/guard/run.mjs QUIET_TOOLS), Write, a floorboss
//     skill (Skill floorboss:*), and Read, Grep or Glob inside the plugin's own folder.
// Every other call the guard lets through (allowed, or asked of the user) counts as reading, whatever it was (a list, a
// CRM, a mailbox, a web page, a file). A call the guard refused is not noted.
// A weaker choice is recorded only from a chat that has not read. A stronger one is recorded from any chat, and applies at
// once, to every chat. A chat that has read keeps the choice that held when it first read (held), raised by any stronger one recorded
// since: a weaker choice recorded later in another chat never loosens it.
// What is not counted: text a chat read before its first floorboss step (SECURITY.md, "Limits we know about").
// A chat the run lock knows ran floorboss (lib/runlock.mjs sessionHeld, ranBefore) but that chat-reads.json doesn't name
// counts as one that read, held to chat: a deleted or damaged chat-reads.json frees no chat that ran floorboss.
// chat-reads.json is never replaced when it can't be read (damaged, a link, too big): every chat then counts as one that
// read, until the user removes it in their own terminal. Its size stays bounded by pruning (14 days) and by settling
// pending calls (an old or excess pending call becomes a read).
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zoneOk } from './autosend/dailytask.mjs';
import { existsSync, readFileSync, lstatSync, openSync, writeSync, closeSync, mkdirSync, readdirSync, unlinkSync, constants } from 'node:fs';
import { CHAT_LIMITS } from './offered.mjs';
import { writeText } from './jsonio.mjs';
import { withLock } from './lock.mjs';
import { sessionHeld, ranBefore } from './runlock.mjs';

export const CHOICES = Object.freeze(['chat', 'none']);
const RANK = Object.freeze({ chat: 1, none: 0 });
export const isChoice = (c) => typeof c === 'string' && Object.hasOwn(RANK, c);
// The stronger of two choices (an unknown one counts as chat).
export const stronger = (a, b) => {
  const x = isChoice(a) ? a : 'chat';
  const y = isChoice(b) ? b : 'chat';
  return RANK[x] >= RANK[y] ? x : y;
};
export const weaker = (a, than) => isChoice(a) && RANK[a] < RANK[isChoice(than) ? than : 'chat'];
export const LIMITS_V = 1;
export const limitsFile = (home) => join(home, 'limits.json');
export const readsFile = (home) => join(home, 'chat-reads.json');
export const askedFile = (home) => join(home, 'limits-asked.json');
// The flow steps whose output reads nothing from outside: the disclaimer and the limits question itself.
export const NO_READ_STEPS = Object.freeze(['disclaimer', 'limits']);
const SESSION = /^[A-Za-z0-9_-]{1,128}$/;
const validSession = (s) => typeof s === 'string' && SESSION.test(s);
const KEEP_MS = 14 * 864e5;
// Far over what pruning lets the file reach (a few hundred bytes a chat, 14 days of chats); a bigger file is refused as
// damaged, never cut down.
const MAX_BYTES = 8 * 1024 * 1024;
// A floorboss call whose output the guard hasn't read after this long, or past this many in one chat, is a read.
const PENDING_MS = 60 * 60 * 1000;
const MAX_PENDING = 32;

// A run nobody is there for: floorboss's scheduler (its ticket in the environment), or a Claude Code session in the cloud,
// where the daily routine runs (CLAUDE_CODE_REMOTE). Always the whole-chat limits there, and the question isn't asked.
export const cloudSession = (env = process.env) => env.CLAUDE_CODE_REMOTE != null && String(env.CLAUDE_CODE_REMOTE) !== '' && String(env.CLAUDE_CODE_REMOTE) !== 'false';
export const nobodyThere = (env = process.env) => String(env.FLOORBOSS_UNATTENDED || '') !== '' || cloudSession(env);

// A small JSON file floorboss wrote: null when it isn't there; throws when it is there but isn't a plain readable file
// of JSON (a link, a folder, too big, torn).
function readStrict(p) {
  let st;
  try {
    st = lstatSync(p);
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_BYTES) throw new Error(`${p} is not a plain file`);
  return JSON.parse(readFileSync(p, 'utf8'));
}

// A chat's own answer counts for 14 days. One dated more than 10 minutes ahead of now (a clock set back, or a date
// written by hand) counts for nothing, so it can't last for ever.
const AHEAD_MS = 10 * 60 * 1000;
const freshAt = (at, nowMs) => {
  const t = Date.parse(at);
  return Number.isFinite(t) && nowMs - t < KEEP_MS && t <= nowMs + AHEAD_MS;
};
// The record. Its top-level choice holds for every chat: "chat" when the user picked it (recorded), or the whole-chat
// default (not recorded: the question is due). "Other tasks too" holds only in the chat that answered it (the question
// says "in this chat"): it is kept per chat, in chats { <session>: { choice, at } }, 14 days like chat-reads.json. Any
// other chat, a chat after /clear (a new session) included, gets the whole-chat limits and is asked there.
// { choice, recorded, at, session, chats, declined? } ; with no usable record, { choice: 'chat', recorded: false, chats: {} }
// (damaged: true when a file is there but can't be used). A record from a dev build that kept "Other tasks too" for
// every chat ({ choice: 'none', session }) reads as that one chat's answer.
export function readLimits(home, nowMs = Date.now()) {
  let v;
  try {
    v = readStrict(limitsFile(home));
  } catch {
    return { choice: 'chat', recorded: false, damaged: true, chats: {} };
  }
  if (v == null) return { choice: 'chat', recorded: false, chats: {} };
  if (!v || typeof v !== 'object' || Array.isArray(v) || v.v !== LIMITS_V || !isChoice(v.choice) || !Number.isFinite(Date.parse(v.at)))
    return { choice: 'chat', recorded: false, damaged: true, chats: {} };
  const chats = {};
  if (v.chats && typeof v.chats === 'object' && !Array.isArray(v.chats))
    for (const [id, c] of Object.entries(v.chats))
      if (validSession(id) && c && typeof c === 'object' && weaker(c.choice, 'chat') && freshAt(c.at, nowMs)) chats[id] = { choice: c.choice, at: String(c.at) };
  const session = typeof v.session === 'string' ? v.session : null;
  let choice = v.choice;
  // The whole-chat default written beside a declined weaker answer is no answer: the question is still due.
  let recorded = v.default !== true;
  if (weaker(choice, 'chat')) {
    // The older shape: a weaker answer at the top holds only for the chat that gave it.
    if (validSession(session) && !chats[session] && freshAt(v.at, nowMs)) chats[session] = { choice, at: String(v.at) };
    choice = 'chat';
    recorded = false;
  }
  return {
    choice,
    recorded,
    at: v.at,
    session,
    chats,
    ...(v.declined && isChoice(v.declined.choice) ? { declined: { choice: v.declined.choice, at: String(v.declined.at || ''), session: typeof v.declined.session === 'string' ? v.declined.session : null, why: typeof v.declined.why === 'string' ? v.declined.why.slice(0, 120) : null } } : {})
  };
}
// The answer that holds for one chat in a record: its own "Other tasks too", else the choice for every chat.
export const choiceFor = (rec, session) => (validSession(session) && rec?.chats?.[session] ? rec.chats[session].choice : isChoice(rec?.choice) ? rec.choice : 'chat');
// Whether one chat has an answer: "Only floorboss's tasks" recorded (for every chat), or this chat's own.
export const answeredFor = (rec, session) => !!rec?.recorded || !!(validSession(session) && rec?.chats?.[session]);
// When the answer that holds for one chat was given.
export const answeredAt = (rec, session) => (validSession(session) && rec?.chats?.[session] ? rec.chats[session].at : rec?.at || null);

// ---- The guard's matcher: floorboss's question, shown exactly as floorboss wrote it ----
const answersOf = (resp) => {
  let v = resp;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  const a = v?.answers ?? v?.data?.answers ?? null;
  return a && typeof a === 'object' && !Array.isArray(a) ? a : null;
};
// Whether an AskUserQuestion answer came from Claude Code's idle timeout rather than the user (afkTimeoutMs anywhere in
// its response, as text or as an object). Shared with the final approval's pick (lib/autosend/pick.mjs).
export function autoAnswered(resp) {
  if (resp == null) return false;
  let text;
  try {
    text = typeof resp === 'string' ? resp : JSON.stringify(resp);
  } catch {
    // A response that can't be written out can't be shown to be the user's own pick.
    return true;
  }
  return /afkTimeoutMs/.test(String(text));
}
const sameKeys = (o, keys) => !!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).every((k) => keys.includes(k));
// What one AskUserQuestion call answered, when it is floorboss's limits question and nothing else: exactly one question,
// its text, header and options byte for byte (in order, label and description only), one pick, and an answer that is one
// option's label exactly. { choice, label } or null. An answer in the user's own words ("Other") is no choice.
export function limitsFromTool(input) {
  const ti = input?.tool_input;
  if (!sameKeys(ti, ['questions', 'answers', 'annotations', 'metadata', 'title'])) return null;
  // Claude Code's own shapes: an absent or empty title (any other title is not floorboss's question).
  if (ti.title !== undefined && ti.title !== '') return null;
  const qs = ti.questions;
  if (!Array.isArray(qs) || qs.length !== 1) return null;
  const q = qs[0];
  if (!sameKeys(q, ['question', 'header', 'options', 'multiSelect', 'kind'])) return null;
  // Claude Code marks a question with options as kind "choice"; nothing else is this question.
  if (q.kind !== undefined && q.kind !== 'choice') return null;
  if (q.question !== CHAT_LIMITS.question || q.header !== CHAT_LIMITS.header || (q.multiSelect !== undefined && q.multiSelect !== false)) return null;
  if (!Array.isArray(q.options) || q.options.length !== CHAT_LIMITS.options.length) return null;
  for (let i = 0; i < q.options.length; i++) {
    const o = q.options[i];
    const want = CHAT_LIMITS.options[i];
    if (!sameKeys(o, ['label', 'description']) || o.label !== want.label || o.description !== want.description) return null;
  }
  // An answer Claude Code gave itself after the user was away (afkTimeoutMs) is not the user's pick.
  if (autoAnswered(input?.tool_response)) return null;
  const answers = answersOf(input?.tool_response);
  if (!answers || Object.keys(answers).length !== 1 || !Object.hasOwn(answers, CHAT_LIMITS.question)) return null;
  const a = answers[CHAT_LIMITS.question];
  if (typeof a !== 'string') return null;
  // Answers carried in the call's own input, when Claude Code puts them there, must be the same answer.
  if (ti.answers !== undefined) {
    if (!sameKeys(ti.answers, [CHAT_LIMITS.question]) || ti.answers[CHAT_LIMITS.question] !== a) return null;
  }
  const hit = CHAT_LIMITS.options.find((o) => o.label === a);
  return hit ? { choice: hit.key, label: hit.label } : null;
}

// An AskUserQuestion call that carries one of floorboss's fixed questions (this one, or the final approval's) with
// answers already filled in: refused before it runs (hooks/guard.mjs), so the user answers it in the dialog. The
// PostToolUse matcher above still checks the answers it reports. isApproval: lib/autosend/pick.mjs isApprovalQuestion.
export function prefilledFixedQuestion(toolInput, isApproval = () => false) {
  const ti = toolInput;
  if (!ti || typeof ti !== 'object') return false;
  const a = ti.answers;
  const filled = a != null && !(typeof a === 'object' && !Array.isArray(a) && Object.keys(a).length === 0) && a !== '';
  if (!filled) return false;
  const qs = Array.isArray(ti.questions) ? ti.questions : [];
  return qs.some((q) => typeof q?.question === 'string' && (q.question === CHAT_LIMITS.question || isApproval(q.question)));
}

// ---- What each chat has read (chat-reads.json, the guard's only) ----
// { v, chats: { <session>: { at, read, held, pending: { <tool_use_id>: at } } } }
function readReads(home) {
  const v = readStrict(readsFile(home));
  if (v == null) return { v: LIMITS_V, chats: {} };
  if (!v || typeof v !== 'object' || v.v !== LIMITS_V || !v.chats || typeof v.chats !== 'object' || Array.isArray(v.chats)) throw new Error('chat-reads.json is damaged');
  return v;
}
// Pending calls whose output never came back (a denied prompt, a crash) become a read, so the file can't grow without end.
function settleOld(c, nowMs) {
  const ids = Object.keys(c.pending || {});
  const old = ids.filter((id) => !(nowMs - Date.parse(c.pending[id]) < PENDING_MS));
  const extra = ids.length - old.length > MAX_PENDING ? ids.filter((id) => !old.includes(id)).slice(0, ids.length - old.length - MAX_PENDING) : [];
  if (!old.length && !extra.length) return;
  for (const id of [...old, ...extra]) delete c.pending[id];
  if (!c.read) {
    c.read = new Date(nowMs).toISOString();
    c.held = 'chat';
  }
}
const prune = (r, nowMs) => {
  const chats = {};
  for (const [id, c] of Object.entries(r.chats || {})) if (SESSION.test(id) && c && typeof c === 'object' && nowMs - Date.parse(c.at) < KEEP_MS) chats[id] = c;
  return { v: LIMITS_V, chats };
};
const underReads = (fn) => withLock('chat-reads', fn, { waitMs: 3000, staleMs: 5000 });
// What one chat has read: { read, held }. A file that can't be read counts every chat as one that read, held to chat.
export function chatState(home, session) {
  if (!validSession(session)) return { read: true, held: 'chat', why: 'a call that names no chat' };
  // The lock-free mark the guard leaves when it couldn't update chat-reads.json in time (markerFile).
  if (hasMarker(home, session)) return { read: true, held: 'chat', why: markerWhy(home, session) };
  let r;
  try {
    r = readReads(home);
  } catch {
    return { read: true, held: 'chat', damaged: true, why: "floorboss's record of what chats read, which it can't read" };
  }
  const c = r.chats[session];
  // A chat that ran floorboss but isn't named here (the file was deleted or rewritten): read, held to chat.
  if (!c) return ranFloorboss(session) ? { read: true, held: 'chat', unnamed: true, why: 'an earlier floorboss step' } : { read: false, held: null };
  const pending = c.pending && typeof c.pending === 'object' ? Object.keys(c.pending).length : 0;
  const read = !!c.read || pending > 0;
  return { read, held: c.read ? (isChoice(c.held) ? c.held : 'chat') : null, pending, why: c.read ? String(c.why || 'an earlier call') : pending ? 'a floorboss step whose answer floorboss has not read yet' : null };
}
// When the chat-reads lock can't be had in time, the guard still marks the chat as read: a file of its own, made with
// O_EXCL (never written through a link), at the top of the data folder, where Claude's file tools can't write
// (lib/paths.mjs recordFile). chatState counts it as a read, held to the whole chat.
export const markerFile = (home, session) => join(home, `chat-read-${session}.json`);
const hasMarker = (home, session) => {
  try {
    lstatSync(markerFile(home, session));
    return true;
  } catch {
    return false;
  }
};
function markerWhy(home, session) {
  try {
    const st = lstatSync(markerFile(home, session));
    if (!st.isFile() || st.isSymbolicLink() || st.size > 4096) return 'an earlier call';
    return String(JSON.parse(readFileSync(markerFile(home, session), 'utf8'))?.why || 'an earlier call').slice(0, 120);
  } catch {
    return 'an earlier call';
  }
}
// Markers older than the same 14 days as chat-reads.json's entries go, where that file is pruned. Only plain files of
// the marker's name, directly in the data folder; one that can't be removed is left.
const MARKER_NAME = /^chat-read-[A-Za-z0-9_-]{1,128}\.json$/;
export function pruneMarkers(home, nowMs = Date.now()) {
  let names = [];
  try {
    names = readdirSync(home);
  } catch {
    return;
  }
  for (const n of names) {
    if (!MARKER_NAME.test(n)) continue;
    const p = join(home, n);
    try {
      const st = lstatSync(p);
      if (st.isFile() && !st.isSymbolicLink() && nowMs - st.mtimeMs >= KEEP_MS) unlinkSync(p);
    } catch {
      /* left as it is */
    }
  }
}
export function writeMarker(home, session, why = 'an earlier call', nowMs = Date.now()) {
  if (!validSession(session)) return false;
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const fd = openSync(markerFile(home, session), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o600);
    try {
      writeSync(fd, JSON.stringify({ v: LIMITS_V, at: new Date(nowMs).toISOString(), why: String(why).slice(0, 120) }));
    } finally {
      closeSync(fd);
    }
    return true;
  } catch (e) {
    // There already (or something is at its name): the chat counts as read either way.
    return e?.code === 'EEXIST';
  }
}
function ranFloorboss(session) {
  try {
    return sessionHeld(session) || ranBefore([session]);
  } catch {
    return true;
  }
}
// The choice that applies to one chat now (the guard's wide limits).
export function effectiveChoice(home, session) {
  const rec = readLimits(home);
  if (rec.damaged) return 'chat';
  const st = chatState(home, session);
  if (st.damaged) return 'chat';
  const now = choiceFor(rec, session);
  // A chat that read keeps the choice it read under, raised by any stronger one since.
  if (st.read && st.held) return stronger(st.held, now);
  return now;
}
function update(home, session, nowMs, fn) {
  if (!validSession(session)) return;
  underReads(() => {
    // A file that can't be read is never replaced: it counts every chat as read until the user removes it (readReads throws).
    let r = prune(readReads(home), nowMs);
    pruneMarkers(home, nowMs);
    // A chat that ran floorboss before it was named here: it starts as one that read.
    const fresh = !r.chats[session];
    const c = r.chats[session] || { pending: {} };
    if (fresh && ranFloorboss(session)) {
      c.read = new Date(nowMs).toISOString();
      c.held = 'chat';
    }
    c.pending = c.pending && typeof c.pending === 'object' && !Array.isArray(c.pending) ? c.pending : {};
    fn(c, r);
    settleOld(c, nowMs);
    c.at = new Date(nowMs).toISOString();
    r.chats[session] = c;
    writeText(readsFile(home), JSON.stringify(r));
  });
}
// The chat read outside text (or may have): marked once, with the choice that holds for it at that moment.
// why: what made it a chat that read, as the declined notice says it ("a call to WebFetch", "the step "load"").
export function markRead(home, session, nowMs = Date.now(), why = 'an earlier call') {
  if (!validSession(session)) return;
  // Already marked: nothing to write (the guard calls this on every call of a chat that ran floorboss).
  try {
    const c = readReads(home).chats[session];
    if (c?.read && isChoice(c.held)) return;
  } catch {
    /* updated below, or it throws: the caller leaves a marker */
  }
  const held = choiceFor(readLimits(home, nowMs), session);
  update(home, session, nowMs, (c) => {
    if (!c.read) {
      c.read = new Date(nowMs).toISOString();
      c.held = held;
      c.why = String(why).slice(0, 120);
    }
  });
}
// A floorboss script call let through: it counts as reading until its output is read (settle).
export function notePending(home, session, callId, nowMs = Date.now()) {
  if (!validSession(session)) return;
  const id = typeof callId === 'string' && callId.trim() ? callId.trim().slice(0, 200) : null;
  if (!id) return markRead(home, session, nowMs);
  update(home, session, nowMs, (c) => {
    c.pending[id] = new Date(nowMs).toISOString();
  });
}
// After the call ran: its pending mark goes, and unless its output read nothing from outside, the chat has read.
export function settle(home, session, callId, noRead, nowMs = Date.now(), why = 'a floorboss step') {
  if (!validSession(session)) return;
  const id = typeof callId === 'string' ? callId.trim().slice(0, 200) : '';
  const held = choiceFor(readLimits(home, nowMs), session);
  update(home, session, nowMs, (c) => {
    if (id) delete c.pending[id];
    if (!noRead && !c.read) {
      c.read = new Date(nowMs).toISOString();
      c.held = held;
      c.why = String(why).slice(0, 120);
    }
  });
}
// Whether a floorboss call's output shows it read nothing from outside: the output is one JSON object floorboss's flow
// printed, for one of NO_READ_STEPS with nothing run before it, or the disclaimer's own answer (flow answer --ask
// disclaimer). Anything else, an output that isn't that JSON included, counts as reading.
export function noReadOutput(call, words, response, home = null) {
  if (!call || !['flow', 'autosend'].includes(call.skill)) return false;
  const stdout = typeof response === 'string' ? response : typeof response?.stdout === 'string' ? response.stdout : null;
  if (stdout == null) return false;
  let o;
  try {
    o = JSON.parse(stdout);
  } catch {
    return false;
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
  // The daily routine's first command, when it asks for no Gmail read (no check) and names no draft to delete (its words
  // can name people from a list): only floorboss's own state of its events (slugs, routine ids, an update due). With a
  // check, the Gmail reads follow, and it counts as reading.
  if (call.skill === 'autosend') return call.sub === 'routine-status' && routineStatusOwn(o, home);
  if ((call.sub === 'next' || call.sub === 'limits') && NO_READ_STEPS.includes(o.step) && !(Array.isArray(o.ran) && o.ran.length)) return true;
  if (call.skill === 'flow' && call.sub === 'limits' && o.step === 'limits_status') return true;
  if (call.sub === 'answer') {
    const w = Array.isArray(words) ? words : [];
    const asks = w.filter((x) => x === '--ask' || String(x).startsWith('--ask='));
    return asks.length === 1 && w[w.indexOf('--ask') + 1] === 'disclaimer' && o.saved === 'disclaimer';
  }
  return false;
}

// routine-status's output, checked value by value against the shapes floorboss's own code makes (skills/autosend/scripts/
// routine.mjs status and stateOf, lib/autosend/routine.mjs routineState): an event slug, a RemoteTrigger id or null, one
// of the fixed reasons an update is due, the routine-body command for that slug, and show_update exactly as status
// builds it from those. Anything else (another key, other words, a draft to delete, a check) is a read.
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TRIG_RE = /^trig_[A-Za-z0-9]{8,64}$/;
const ZONE_RE = /^(?:UTC|[A-Za-z]+(?:\/[A-Za-z0-9_+-]+){1,3})$/;
const CRON_RE = /^\d{1,2} \d{1,2} \* \* \*$/;
const DUE_FIXED = ['there is no daily routine yet', 'the list of emails to send changed (a new approval, a stop or a reply recorded here, a draft held, or a send recorded)'];
function dueOk(d) {
  if (d === null || d === undefined) return true;
  if (typeof d !== 'string') return false;
  if (DUE_FIXED.includes(d)) return true;
  const m = /^the clocks changed in (\S+), so the daily time moves to (.+) in UTC$/.exec(d);
  // The zone as status itself checks it (lib/autosend/dailytask.mjs zoneOk), and the cron's shape.
  return !!m && ZONE_RE.test(m[1]) && zoneOk(m[1]) && CRON_RE.test(m[2]);
}
// The auto-send script as routine-status names it (skills/autosend/scripts/routine.mjs CLI), resolved from this file.
const AUTOSEND_CLI = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'autosend', 'scripts', 'cli.mjs');
// home: the data folder. A slug can carry words from an event's name, so each must be an event that is there.
export function routineStatusOwn(o, home = null) {
  if (!o || typeof o !== 'object' || !Array.isArray(o.events)) return false;
  if (!Object.keys(o).every((k) => ['events', 'show_update'].includes(k))) return false;
  for (const e of o.events) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return false;
    if (!Object.keys(e).every((k) => ['event', 'trigger_id', 'update_due', 'routine_body'].includes(k))) return false;
    if (typeof e.event !== 'string' || !SLUG_RE.test(e.event)) return false;
    if (!home || !existsSync(join(home, 'events', e.event, 'event.json'))) return false;
    if (!(e.trigger_id === null || e.trigger_id === undefined || (typeof e.trigger_id === 'string' && TRIG_RE.test(e.trigger_id)))) return false;
    if (!dueOk(e.update_due)) return false;
    if (e.routine_body !== undefined) {
      const b = e.routine_body;
      if (!Array.isArray(b) || b.length !== 5 || b[0] !== 'node' || b[1] !== AUTOSEND_CLI || b[2] !== 'routine-body' || b[3] !== '--event' || b[4] !== e.event) return false;
    }
  }
  if (o.show_update !== undefined) {
    const due = o.events.filter((e) => e.update_due);
    const want = `The daily routine for ${due.map((e) => e.event).join(', ')} needs an update (${due.map((e) => e.update_due).join('; ')}). Run each routine_body command, then do what it says.`;
    if (!due.length || o.show_update !== want) return false;
  }
  return true;
}

// ---- Recording the answer (the guard's PostToolUse hook only) ----
// The answer in a call that is floorboss's question, from the main conversation (the caller checks it is no subagent).
// Stronger or the same: recorded, and every chat that read is raised to it. Weaker: recorded only from a chat that has
// not read; from one that has, nothing changes but a note of what was declined (the next step says so).
// { recorded, choice } or { declined, choice } or null (not floorboss's question).
export function recordLimits(home, input, nowMs = Date.now()) {
  const got = limitsFromTool(input);
  if (!got) return null;
  const session = typeof input?.session_id === 'string' && SESSION.test(input.session_id) ? input.session_id : null;
  if (!session) return null;
  const call = typeof input?.tool_use_id === 'string' && input.tool_use_id.trim() ? input.tool_use_id.trim().slice(0, 200) : null;
  if (!call) return null;
  return withLock('limits', () => {
    const cur = readLimits(home, nowMs);
    const st = chatState(home, session);
    const at = new Date(nowMs).toISOString();
    // The record for every chat, as it was (the whole-chat default when there was no usable one), and the answers of
    // other chats kept.
    const base = cur.recorded ? { v: LIMITS_V, choice: cur.choice, at: cur.at, session: cur.session } : { v: LIMITS_V, choice: 'chat', at: cur.damaged || !cur.at ? at : cur.at, session: cur.session ?? session, default: true };
    const kept = (chats) => (Object.keys(chats).length ? { chats } : {});
    if (weaker(got.choice, choiceFor(cur, session)) && st.read) {
      writeText(limitsFile(home), JSON.stringify({ ...base, ...kept(cur.chats), declined: { choice: got.choice, at, session, why: st.why || null } }));
      return { declined: true, choice: got.choice };
    }
    if (weaker(got.choice, 'chat')) {
      // "Other tasks too": this chat only. A note of a decline in another chat stays.
      const declined = cur.declined && cur.declined.session !== session ? { declined: cur.declined } : {};
      writeText(limitsFile(home), JSON.stringify({ ...base, ...kept({ ...cur.chats, [session]: { choice: got.choice, at, call } }), ...declined }));
      return { recorded: true, choice: got.choice };
    }
    // The strongest choice: for every chat, and every chat's own weaker answer goes.
    writeText(limitsFile(home), JSON.stringify({ v: LIMITS_V, choice: got.choice, at, session, call }));
    // A stronger choice applies at once to every chat that read (a weaker one never loosens them).
    underReads(() => {
      let r;
      try {
        r = prune(readReads(home), nowMs);
      } catch {
        return;
      }
      let changed = false;
      for (const c of Object.values(r.chats))
        if (c.read) {
          const h = stronger(c.held, got.choice);
          if (h !== c.held) {
            c.held = h;
            changed = true;
          }
        }
      if (changed) writeText(readsFile(home), JSON.stringify(r));
    });
    return { recorded: true, choice: got.choice };
  }, { waitMs: 3000, staleMs: 5000 });
}

// ---- The flow's side: asked once per chat, and the one-line notice ----
// { sessions: { <session>: { asked, told } } }, written by floorboss's flow script (a record: Claude's file tools can't).
function readAsked(home) {
  try {
    const v = existsSync(askedFile(home)) ? readStrict(askedFile(home)) : null;
    return v && typeof v === 'object' && v.sessions && typeof v.sessions === 'object' ? v : { sessions: {} };
  } catch {
    return { sessions: {} };
  }
}
export const askedIn = (home, session) => validSession(session) && !!readAsked(home).sessions[session]?.asked;
export const toldIn = (home, session) => validSession(session) && !!readAsked(home).sessions[session]?.told;
export function noteAsked(home, session, what, nowMs = Date.now()) {
  if (!validSession(session)) return;
  withLock('limits-asked', () => {
    const v = readAsked(home);
    const sessions = Object.fromEntries(Object.entries(v.sessions).filter(([id, x]) => SESSION.test(id) && x && nowMs - Date.parse(x.at) < KEEP_MS));
    sessions[session] = { ...(sessions[session] || {}), [what]: new Date(nowMs).toISOString(), at: new Date(nowMs).toISOString() };
    writeText(askedFile(home), JSON.stringify({ v: LIMITS_V, sessions }));
  }, { waitMs: 3000, staleMs: 5000 });
}
