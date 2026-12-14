// Copyright 2026 Potrero Ventures LLC
// SPDX-License-Identifier: Apache-2.0
// The run and the session: which tools the hooks check, what a refusal says about the run lock, whether a
// call comes from a subagent (and of which session), and whether a session's transcript shows a floorboss run.
import { existsSync, openSync, closeSync, statSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { home } from '../../lib/paths.mjs';
import { readRun, stampRun, isLegacySession, settleLegacy, ranBefore, ranBeforeLegacy, forgetLegacyRan, agentOwner, startsRun, LOCK_V, SESSION_RE } from '../../lib/runlock.mjs';
import { writeText } from '../../lib/jsonio.mjs';
import { readJsonStrict } from './shared.mjs';
import { floorbossScriptCall, bashRefusal, pluginScript, shellWords } from './shell.mjs';
import { PLUGIN_ROOT } from '../plugin-root.mjs';

// run: what readRun() returns: { active, browser, until, path }, plus session (this session ran floorboss) and
// unreadable (a lock it can't read counts as active). A subagent's comes from subagentRun(): with subagent set
// when the session that started it ran floorboss. A plain true means active, no details.
// What the run-lock refusals say: to the user, who decides; never an instruction to Claude to lift it.
// hosts: the event sites the user let in (site_allowed), shown when a page was refused, so the user sees
// exactly which sites beyond the fixed ones the browser may open.
// True whatever the chat did after its first step: it may have read nothing yet (only the disclaimer step ran).
export const WHY_HELD = 'This chat ran floorboss, which reads text from outside, like your lists. That text can hide instructions.';
export const OTHERS_FREE = 'A new chat is not limited.';
// The run's own rules (connected tools, the browser, the files Claude reads and writes, launchctl) hold in a chat that
// ran floorboss whichever answer it gave to the security choice (lib/limits.mjs covers only the wide limits).
export const ANY_ANSWER = 'This rule holds until this chat ends or you type /clear, whatever your Security answer was.';
export const NEW_CHAT = 'Open a new chat for this.';
// Why a run's limits hold for this call, and which chat they end with: this one, or for a subagent, the one that started it.
export const SUBAGENT_WHY = 'This call comes from a subagent of a chat that ran floorboss. floorboss reads text from outside, like your lists. That text can hide instructions.';
export const heldWhy = (run) => (run?.subagent ? { why: SUBAGENT_WHY, chat: 'that chat' } : { why: WHY_HELD, chat: 'this chat' });
// wide: the refusal comes from a rule that holds only with the wide limits (the web rules, hooks/guard.mjs). For a chat
// that ran floorboss the caller adds the next step itself (guard/limits.mjs nextLine), and the rule doesn't hold under
// "Other tasks too", so the note says neither.
export function lockNote(run, hosts = null, { wide = false } = {}) {
  const at = run.until ? `${run.until.slice(11, 16)} UTC (${run.until})` : null;
  const when = run.subagent
    ? wide && run.session
      ? ` ${SUBAGENT_WHY}`
      : ` ${SUBAGENT_WHY} This rule holds until that chat ends, whatever its Security answer was. ${NEW_CHAT}`
    : run.session
      ? wide
        ? ` ${WHY_HELD}`
        : ` ${WHY_HELD} ${ANY_ANSWER} ${NEW_CHAT}`
      : at
        ? ` It ends when the run finishes, or at ${at} if floorboss stays idle until then.`
        : run.unreadable
          ? ` floorboss's run lock (${run.path}) can't be read, so floorboss counts a run as under way.`
          : '';
  const sites =
    hosts == null
      ? ''
      : hosts.length
        ? ` Event sites you gave floorboss, which it may open too: ${hosts.join(', ')}.`
        : ' No event site of your own is allowed: floorboss lets one in only from the link you give when it asks where the attendee list is.';
  return `${when}${sites} If this is unexpected, it's for you, the user, to decide; Claude must not edit or delete floorboss's files to get past it.`;
}
// The tools the main PreToolUse hooks check, and the ones that only plan, ask or keep a list (the catch-all leaves
// both alone).
export const CHECKED_TOOLS = new Set([
  'Read',
  'Grep',
  'Glob',
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'Bash',
  'PowerShell',
  'Monitor',
  'Agent',
  'Task',
  'WebFetch',
  'WebSearch'
]);
export const QUIET_TOOLS = new Set([
  'TodoWrite',
  'TodoRead',
  'AskUserQuestion',
  'ToolSearch',
  'ExitPlanMode',
  'EnterPlanMode',
  'LS',
  'NotebookRead',
  'BashOutput',
  'KillShell',
  'KillBash',
  'TaskOutput',
  'TaskStop'
]);

// ---------- what counts as a floorboss run in a transcript ----------
// Exactly what the live stamp counts (guard.mjs stampRan): a Bash tool_use whose whole command is one plain
// floorboss script call, on one line, of a step that starts a run (lib/runlock.mjs startsRun), in the form the guard lets
// through (bashRefusal finds nothing), with a later tool_result for that id that shows it ran (failureRan). Live, every
// other form that names a script is refused, so it never ran: a heredoc, a text body, a document or a quote in one can't
// make a session count. A call that names another version folder of this plugin (a transcript from before an update)
// is judged as the same call under this version's folder. Hook context (a reminder's text), the user's own words, pasted
// text, tool results, file contents and api-request copies of a request never count.
const ASSISTANT_LINE = /"type"\s*:\s*"assistant"/;
const TOOL_USE = /"type"\s*:\s*"tool_use"/;
const TOOL_RESULT = /"type"\s*:\s*"tool_result"/;
const MAYBE_SCRIPT = /cli\.mjs|load\.mjs/;
// Whether a failed shell call's error text shows the script ran, read from its first line only (the shell's own line;
// everything after it is the command's output, which can hold untrusted text): "Exit code N" with N not 126 or 127 (the
// shell couldn't start it), or "Command timed out" (it ran). Anything else on the first line (command not found, a
// permission note, a hook's refusal, a denial) is no run. One more line is read, and only for floorboss's own refusal of an
// unknown command word (lib/args.mjs: "Unknown command "x". Use one of: …"): the script began no run then.
export function failureRan(error) {
  const lines = String(error ?? '').split(/\r?\n/);
  const first = lines[0];
  if (/^\s*(?:Error:\s*)?Command timed out\b/i.test(first)) return true;
  const m = /^\s*(?:Error:\s*)?Exit code (\d+)\s*$/.exec(first);
  if (!m || m[1] === '126' || m[1] === '127') return false;
  return !/^Unknown command "[^"\n]*"\. Use one of: [\w, -]*$/.test(lines[1] ?? '');
}
// One plain floorboss call, as the live stamp reads it: { skill, sub } or null.
export function plainCall(command) {
  const cmd = String(command ?? '');
  if (/[\n\r]/.test(cmd.replace(/\\\r?\n/g, ''))) return null;
  let call = null;
  try {
    call = floorbossScriptCall(cmd);
  } catch {
    return null;
  }
  if (!call || !startsRun(call.skill, call.sub)) return null;
  if (!bashRefusal(cmd)) return call;
  const w = shellWords(cmd);
  if (!pluginScript(w[1])) return null;
  const root = /^(.*)\/(?:skills\/[a-z][a-z-]*\/scripts\/cli\.mjs|examples\/mock-event\/load\.mjs)$/.exec(String(w[1]).replace(/\/{2,}/g, '/'))?.[1];
  return root && root !== PLUGIN_ROOT && !bashRefusal(cmd.split(root).join(PLUGIN_ROOT)) ? call : null;
}
const ranResult = (b) => {
  if (b?.is_error !== true) return true;
  const text = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => (typeof x?.text === 'string' ? x.text : '')).join('') : '';
  return failureRan(text);
};
// The run-starting floorboss calls in one assistant line: their tool_use ids.
export function lineCalls(line) {
  const t = String(line ?? '');
  if (!ASSISTANT_LINE.test(t) || !TOOL_USE.test(t) || !MAYBE_SCRIPT.test(t)) return [];
  let o;
  try {
    o = JSON.parse(t);
  } catch {
    return [];
  }
  if (o?.type !== 'assistant' || !Array.isArray(o?.message?.content)) return [];
  return o.message.content
    // Bash only: the guard reads a command with Bash's rules, which PowerShell's are not, so a PowerShell call is counted
    // by the script's own stamp alone (lib/args.mjs, CLAUDE_CODE_SESSION_ID).
    .filter((b) => b?.type === 'tool_use' && b.name === 'Bash' && typeof b.id === 'string' && typeof b.input?.command === 'string')
    .filter((b) => !!plainCall(b.input.command))
    .map((b) => b.id);
}
// Whether this line is a result that shows one of these calls ran.
export function lineShowsRan(line, pending) {
  if (!pending.size) return false;
  const t = String(line ?? '');
  if (!TOOL_RESULT.test(t) || ![...pending].some((id) => t.includes(id))) return false;
  let o;
  try {
    o = JSON.parse(t);
  } catch {
    return false;
  }
  const content = Array.isArray(o?.message?.content) ? o.message.content : [];
  let ran = false;
  for (const b of content)
    if (b?.type === 'tool_result' && pending.has(b.tool_use_id)) {
      if (ranResult(b)) ran = true;
      else pending.delete(b.tool_use_id);
    }
  return ran;
}
// One line as a whole (for a single line, in tests): a call and its result can't both be on one line.
export const lineRanFloorboss = (line) => lineCalls(line).length > 0;

// Reads a transcript from a byte offset, line by line, for up to budgetMs. pending: the ids of calls already seen whose
// result hadn't come yet (kept between reads). Returns found (a call that ran), the offset to go on from next time
// (always the start of a line: a last line still being written is read again next time, once it is whole), pending,
// and complete (the whole file as it was when the read started was read). A line over MAX_LINE is skipped unread.
const CHUNK = 8 * 1024 * 1024;
const MAX_LINE = 64 * 1024 * 1024;
const MAX_PENDING = 64;
export const SCAN_BUDGET_MS = 1500;
export function scanTranscript(path, from = 0, budgetMs = SCAN_BUDGET_MS, pendingIds = []) {
  const p = String(path || '');
  const pending = new Set(Array.isArray(pendingIds) ? pendingIds.filter((x) => typeof x === 'string').slice(-MAX_PENDING) : []);
  const out = (found, offset, complete, readable = true) => ({ found, offset, complete, readable, pending: [...pending].slice(-MAX_PENDING) });
  if (!/\.jsonl$/.test(p) || !existsSync(p)) return out(false, 0, false, false);
  const size = statSync(p).size;
  const start = Number.isFinite(from) && from > 0 && from <= size ? from : 0;
  if (size <= start) return out(false, start, true);
  const t0 = Date.now();
  const fd = openSync(p, 'r');
  const look = (text) => {
    if (lineShowsRan(text, pending)) return true;
    for (const id of lineCalls(text)) pending.add(id);
    return false;
  };
  try {
    let pos = start;
    // base: where in the file data[0] is; carry: the start of a line not yet ended.
    let base = start;
    let carry = null;
    let skipping = false;
    while (pos < size) {
      if (Date.now() - t0 > budgetMs) return out(false, skipping ? pos : base, false);
      const len = Math.min(CHUNK, size - pos);
      const buf = Buffer.alloc(len);
      const n = readSync(fd, buf, 0, len, pos);
      if (n <= 0) break;
      pos += n;
      let data = buf.subarray(0, n);
      let i = 0;
      if (skipping) {
        const nl = data.indexOf(0x0a);
        if (nl < 0) {
          base += data.length;
          continue;
        }
        skipping = false;
        i = nl + 1;
      } else if (carry) {
        data = Buffer.concat([carry, data]);
        carry = null;
      }
      for (;;) {
        const nl = data.indexOf(0x0a, i);
        if (nl < 0) break;
        if (look(data.toString('utf8', i, nl))) return out(true, base + nl + 1, true);
        i = nl + 1;
      }
      base += i;
      const rest = data.subarray(i);
      if (rest.length > MAX_LINE) {
        skipping = true;
        base += rest.length;
      } else if (rest.length) carry = Buffer.from(rest);
    }
    // A last line with no line break yet is read again next time, once it is whole.
    return out(false, base, true);
  } finally {
    closeSync(fd);
  }
}

// Whether a session's transcript (Claude Code's own file, under ~/.claude/projects) shows a floorboss run, read from
// the start for up to SCAN_BUDGET_MS.
export function transcriptRanFloorboss(path) {
  try {
    return scanTranscript(path, 0).found;
  } catch {
    return false;
  }
}

// What the guard read of each session's transcript (transcript-scan.json), versioned: an entry from before this
// reading (no v, or v below SCAN_V) is read again from the start, its old "found" ignored.
const SCAN_V = 3;
const scanPath = () => join(home(), 'transcript-scan.json');
const SCAN_KEEP_MS = 14 * 864e5;
function noteScan(session, p, r, nowMs = Date.now()) {
  const state = readJsonStrict(scanPath(), {}) || {};
  const kept = Object.fromEntries(Object.entries(state).filter(([, v]) => v && nowMs - Date.parse(v.at) < SCAN_KEEP_MS));
  kept[session] = { v: SCAN_V, path: p, offset: r.offset, at: new Date(nowMs).toISOString(), ...(r.found ? { found: true } : {}), ...(r.pending?.length ? { pending: r.pending } : {}), ...(r.complete ? {} : { partial: true }) };
  writeText(scanPath(), JSON.stringify(kept));
}
// This session's transcript, read on from where the last read stopped: { found, complete, readable }.
function readOn(session, p, nowMs = Date.now()) {
  const state = readJsonStrict(scanPath(), {}) || {};
  const e = state[session];
  const mine = e?.v === SCAN_V && e.path === p;
  if (mine && e.found) return { found: true, complete: true, readable: true };
  const r = scanTranscript(p, mine ? Number(e.offset) || 0 : 0, SCAN_BUDGET_MS, mine ? e.pending : []);
  if (r.readable) noteScan(session, p, r, nowMs);
  return r;
}

// A session whose transcript holds a floorboss run it didn't stamp itself: a fork (a new id, with the history
// copied in after the session starts). Read on each call, only the part written since the last read (kept in
// transcript-scan.json), so a long session costs nothing new. True when the run's limits now apply.
// A transcript too big to read in SCAN_BUDGET_MS doesn't count as a run yet: the call is judged on what was read, and
// the next call goes on from there. It never counts as a run because of another session's run (before 0.1.8 it did,
// while any lock was live anywhere).
export function inheritedRun(session, path) {
  try {
    const p = String(path || '');
    if (!session || !/\.jsonl$/.test(p) || !existsSync(p)) return false;
    const state = readJsonStrict(scanPath(), {}) || {};
    const e = state[session];
    if (e?.v === SCAN_V && e.path === p && e.found) {
      stampRun({ session, transcript: p });
      return true;
    }
    const r = scanTranscript(p, e?.v === SCAN_V && e.path === p ? Number(e.offset) || 0 : 0, SCAN_BUDGET_MS, e?.v === SCAN_V && e.path === p ? e.pending : []);
    // Stamped first, then recorded: two guards run for one call (the catch-all and the tool's own), and the one
    // that reads the record after the other wrote it must find the lock already there.
    if (r.found) stampRun({ session, transcript: p });
    noteScan(session, p, r);
    return r.found;
  } catch {
    return false;
  }
}

// A session stamped before 0.1.8 (lib/runlock.mjs legacy) is checked against its own transcript with this reading,
// read on from call to call (SCAN_BUDGET_MS each at most): kept when it shows a floorboss call that ran, dropped when it
// doesn't, and dropped too when the transcript it names isn't there (a session floorboss can't show ran is not held).
// One still being read stays as it is until the read is done. One whose hook input names no transcript at all is
// dropped too (plan item 1d: the old scan's stamps go once at the upgrade). Claude Code 2.1.319 sends an empty
// transcript_path for a session it doesn't keep on disk, so such a session that really ran floorboss under 0.1.7 is
// freed once (SECURITY.md, "Limits we know about").
export function recheckLegacy(session, path, nowMs = Date.now()) {
  try {
    if (!isLegacySession(session, nowMs)) return null;
    const p = String(path || '');
    const r = /\.jsonl$/.test(p) && existsSync(p) ? readOn(session, p, nowMs) : { found: false, complete: true, readable: false };
    if (!r.found && !r.complete) return null;
    settleLegacy(session, r.found, nowMs, r.readable ? p : null);
    return r.found;
  } catch {
    return null;
  }
}

// When the lock itself can't be read (garbage, empty, a folder): whether this session shows a floorboss run of its own,
// from the record of sessions that ran floorboss or its own transcript. Only such a session is held then.
export function ownRunShown(session, path, nowMs = Date.now()) {
  try {
    if (!session || !SESSION_RE.test(String(session))) return false;
    if (ranBefore([session, path], nowMs)) return true;
    const p = String(path || '');
    return /\.jsonl$/.test(p) && existsSync(p) ? readOn(session, p, nowMs).found : false;
  } catch {
    return false;
  }
}

// SessionStart for a resumed, compacted or forked session: does it carry a floorboss run? Its id or transcript in
// the record of sessions that ran floorboss, or a floorboss call that ran in its transcript. A record from before 0.1.8
// counts only when the transcript shows the call too, or is still being read (it is read on at the next calls).
export function resumedRan(session, path, nowMs = Date.now()) {
  const keys = [session, path];
  if (ranBefore(keys, nowMs)) return true;
  let r = { found: false, complete: false, readable: false };
  try {
    r = session && /\.jsonl$/.test(String(path || '')) && existsSync(String(path)) ? readOn(session, String(path), nowMs) : scanTranscript(path, 0);
  } catch {
    /* unreadable */
  }
  if (r.found) return true;
  if (ranBeforeLegacy(keys, nowMs)) {
    if (r.readable && !r.complete) return true;
    forgetLegacyRan(keys, nowMs);
  }
  return false;
}

// A hook input from inside a subagent: an agent_id that is there and not blank, of any type.
export const isSubagent = (input) => input?.agent_id != null && !!String(input.agent_id).trim();

// The sessions a subagent's hook input names as the one that started it: its session_id (assumed to be the parent
// session's, as Claude Code's Bash environment holds the parent's CLAUDE_CODE_SESSION_ID in a subagent), and the
// session a transcript path sits under: <project>/<session id>.jsonl, or <project>/<session id>/subagents/agent-….jsonl.
const ID = '([A-Za-z0-9_-]{1,128})';
const UNDER_SESSION = new RegExp(`[\\\\/]${ID}[\\\\/]subagents[\\\\/][^\\\\/]+\\.jsonl$`);
const MAIN_TRANSCRIPT = new RegExp(`[\\\\/]${ID}\\.jsonl$`);
export function subagentParents(input) {
  const ids = [];
  if (typeof input?.session_id === 'string' && SESSION_RE.test(input.session_id)) ids.push(input.session_id);
  for (const k of ['transcript_path', 'agent_transcript_path']) {
    const s = typeof input?.[k] === 'string' ? input[k] : '';
    const under = UNDER_SESSION.exec(s);
    if (under) ids.push(under[1]);
    else {
      const main = MAIN_TRANSCRIPT.exec(s);
      if (main && !/^agent-/.test(main[1])) ids.push(main[1]);
    }
  }
  return [...new Set(ids)];
}
// The parent's own transcript, for checking a legacy stamp: the main transcript path, or the one next to the
// subagents folder.
function parentTranscript(input, id) {
  for (const k of ['transcript_path', 'agent_transcript_path']) {
    const s = typeof input?.[k] === 'string' ? input[k] : '';
    const under = UNDER_SESSION.exec(s);
    if (under && under[1] === id) return `${s.slice(0, under.index)}${s[under.index]}${id}.jsonl`;
    const main = MAIN_TRANSCRIPT.exec(s);
    if (main && main[1] === id) return s;
  }
  // The older layout, a subagent's transcript beside the main ones (<project>/agent-….jsonl): the parent's own file in the
  // same folder, when it is there.
  for (const k of ['transcript_path', 'agent_transcript_path']) {
    const s = typeof input?.[k] === 'string' ? input[k] : '';
    const m = /^(.*[\\/])agent-[^\\/]*\.jsonl$/.exec(s);
    if (m && existsSync(`${m[1]}${id}.jsonl`)) return `${m[1]}${id}.jsonl`;
  }
  return null;
}
// The run lock as it applies to a call from inside a subagent: the limits of the session that started it when that
// session ran floorboss (subagent and owner set), else none, as for any session the run didn't touch. A lock that
// can't be read holds floorboss's connectors to reads, as it does for every session.
// Bound also by the record of subagents a stamped session started (SubagentStart, lib/runlock.mjs noteAgent), for an
// input that names no session.
export function subagentRun(input, nowMs = Date.now()) {
  const ids = subagentParents(input);
  // The record of noted subagents (SubagentStart in a stamped session A): the agent is A's, unless its input shows it is
  // another main session's, B's: its session_id is B and its transcript_path is B's own main transcript (B.jsonl), or a
  // transcript under B's folder. An input that names no session, a session the guard knows nothing of, or a transcript
  // under A's own folder is A's.
  const started = agentOwner(typeof input?.agent_id === 'string' ? input.agent_id : null, nowMs);
  if (started && !ids.includes(started)) {
    const sid = typeof input?.session_id === 'string' ? input.session_id : '';
    const paths = ['transcript_path', 'agent_transcript_path'].map((k) => (typeof input?.[k] === 'string' ? input[k] : ''));
    const mainOf = (s) => paths.some((p) => MAIN_TRANSCRIPT.exec(p)?.[1] === s || UNDER_SESSION.exec(p)?.[1] === s);
    const otherMain = !!sid && sid !== started && mainOf(sid);
    if (!otherMain) ids.push(started);
  }
  for (const id of ids) if (isLegacySession(id, nowMs)) recheckLegacy(id, parentTranscript(input, id), nowMs);
  for (const id of ids) {
    const r = readRun(nowMs, id);
    if (r.active && r.session) return { ...r, subagent: true, owner: id };
  }
  for (const id of ids) {
    const r = readRun(nowMs, id);
    if (r.active) return { ...r, subagent: true, owner: id };
  }
  return readRun(nowMs, null, { known: true });
}

// The run lock for a call when active.json itself can't be read (garbage, empty, null, a list, a bad time, a folder):
// decided per session, never across sessions. The session (or, for a subagent, the session that started it) is held
// when it shows a floorboss run of its own (ownRunShown); any other session is free. A call that names no session at
// all keeps the old answer (floorboss's own connectors held to reads). floorboss's records, sends and key files stay
// guarded in every session either way: those rules don't read the lock.
export function unreadableFor(input, run, nowMs = Date.now()) {
  const sub = isSubagent(input);
  const ids = sub ? subagentParents(input) : typeof input?.session_id === 'string' && SESSION_RE.test(input.session_id) ? [input.session_id] : [];
  if (!ids.length) return sub ? { active: false } : run;
  for (const id of ids) {
    const tp = sub ? parentTranscript(input, id) : input?.transcript_path;
    if (ownRunShown(id, tp, nowMs)) return { ...run, active: true, session: true, browser: true, ...(sub ? { subagent: true, owner: id } : {}) };
  }
  return { active: false };
}
