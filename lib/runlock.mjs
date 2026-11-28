// Copyright 2026 Potrero Ventures LLC
// SPDX-License-Identifier: Apache-2.0
// The run lock: while a floorboss run is under way, the guard hook limits what the connectors floorboss was
// given may do (read-only tools and floorboss's own recipes only), so an instruction hidden in an attendee
// note can't send or delete through them. Every floorboss script run refreshes the lock.
//
// Text a run read (an attendee note, a web page) stays in the Claude session that read it, so the lock is
// tied to that session: the guard hook names the session (Claude Code's session_id) when it sees a floorboss
// script start, and from then on the lock holds for that session until the session ends (the SessionEnd
// hook, or /clear), with SESSION_LOCK_HOURS after its last floorboss step (or file tool call) as a backstop. `run-end` doesn't lift
// it for that session: a session can run run-end on an injected instruction.
// The lock never limits another session (0.1.8): a session the guard knows (its session_id) is limited only when it
// is stamped itself. The guard stamps it when it sees a floorboss script called in the plain form; the script stamps
// it too, from Claude Code's CLAUDE_CODE_SESSION_ID (the session whose own shell ran it), so a form the guard doesn't
// read (a wrapper script, a terminal tool) is stamped as well. Only a call that names no session at all gets the
// run's RUN_LOCK_MINUTES after the last refresh, or until run-end, whoever ran it.
// The steps that don't start a run (startsRun: run-end, record, unattended-status, the daily routine's own commands)
// stamp no session, in the guard, in the scripts and in the transcript scan alike.
//
// The format is versioned (v: LOCK_V). A lock written before 0.1.8 could hold sessions stamped only because a
// reminder's text in their transcript looked like a floorboss call: its sessions are kept but marked as not yet
// checked (legacy), and the guard checks each against its own transcript the first time it sees it (settleLegacy).
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { writeText } from './jsonio.mjs';
import { join } from 'node:path';
import { home, ensureDir } from './paths.mjs';
import { ROUTINE_COMMANDS } from './autosend/common.mjs';
import { withLock } from './lock.mjs';

export const RUN_LOCK_MINUTES = 30;
export const SESSION_LOCK_HOURS = 12;
export const LOCK_V = 2;
const TTL_MS = RUN_LOCK_MINUTES * 60 * 1000;
const SESSION_MS = SESSION_LOCK_HOURS * 3600 * 1000;

export const lockPath = () => join(home(), 'active.json');

export const SESSION_RE = /^[A-Za-z0-9_-]{1,128}$/;
const validSession = (s) => typeof s === 'string' && SESSION_RE.test(s);
// The session a floorboss script runs in, as Claude Code names it in the shell's environment (seen in Claude Code
// 2.1.332: the Bash tool's environment holds CLAUDE_CODE_SESSION_ID, the main session's id, in a subagent too).
const envSession = () => (validSession(process.env.CLAUDE_CODE_SESSION_ID) ? process.env.CLAUDE_CODE_SESSION_ID : null);

// The one list of floorboss steps that don't tie the run lock to a session: bookkeeping (recording what the user says
// happened, asking what runs on its own), ending a run, and the daily routine's own commands (they read Gmail's
// answers and the ledger, and come first in a session). Everything else does.
export const UNSTAMPED = Object.freeze(['run-end', 'record', 'unattended-status']);
// skill null is the mock event's loader (examples/mock-event/load.mjs), which loads a run. Any other script starts a run
// only with a command word (not --help, not nothing).
export const startsRun = (skill, sub) =>
  skill == null ? true : typeof sub === 'string' && /^[a-z][\w-]*$/.test(sub) && !UNSTAMPED.includes(sub) && !(skill === 'autosend' && ROUTINE_COMMANDS.includes(sub));

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
// A lock as this version reads it: an older one's sessions are marked legacy (not yet checked).
function normalize(stamp) {
  if (!stamp || typeof stamp !== 'object') return stamp;
  if (stamp.v === LOCK_V) return { ...stamp, sessions: obj(stamp.sessions), legacy: obj(stamp.legacy), agents: obj(stamp.agents) };
  const sessions = obj(stamp.sessions);
  return { ...stamp, v: LOCK_V, sessions, legacy: Object.fromEntries(Object.keys(sessions).map((id) => [id, true])), agents: {} };
}
function readLock() {
  try {
    return existsSync(lockPath()) ? normalize(JSON.parse(readFileSync(lockPath(), 'utf8'))) : null;
  } catch {
    return null;
  }
}
// Sessions still inside their backstop.
function liveSessions(stamp, nowMs) {
  const s = obj(stamp?.sessions);
  return Object.fromEntries(Object.entries(s).filter(([id, at]) => SESSION_RE.test(id) && nowMs - Date.parse(at) < SESSION_MS));
}
// Subagents a stamped session started (SubagentStart): agent id to that session, kept while the session is.
const keepAgents = (stamp, sessions) => Object.fromEntries(Object.entries(obj(stamp?.agents)).filter(([id, s]) => SESSION_RE.test(id) && typeof s === 'string' && Object.hasOwn(sessions, s)));
const keepLegacy = (stamp, sessions) => Object.fromEntries(Object.keys(obj(stamp?.legacy)).filter((id) => Object.hasOwn(sessions, id)).map((id) => [id, true]));

// browser: true when this run reads a list in the user's browser, so the browser server is limited too.
// session: the Claude Code session running floorboss (from the guard hook), when known.
// Sessions that ran floorboss, kept 14 days after their last run: a session resumed later (claude --resume) holds
// the same lists, CRM text and pages in its transcript, so it gets the run's limits again when it starts
// (SessionStart, guard.mjs). Keyed by session id and by transcript file, whichever the resumed session keeps.
// The file is versioned like the lock: entries written before 0.1.8 are legacy, and count only once the session's
// transcript, read again, shows a floorboss run (or can't be read at all).
const RAN_MS = 14 * 864e5;
const ranPath = () => join(home(), 'ran-sessions.json');
function readRan(nowMs) {
  let v = {};
  try {
    v = JSON.parse(readFileSync(ranPath(), 'utf8'));
  } catch {
    v = {};
  }
  const fresh = (m) => Object.fromEntries(Object.entries(obj(m)).filter(([, at]) => nowMs - Date.parse(at) < RAN_MS));
  if (v && v.v === LOCK_V) return { keys: fresh(v.keys), legacy: fresh(v.legacy) };
  // Before 0.1.8: one map of key to time, all of it legacy.
  return { keys: {}, legacy: fresh(Object.fromEntries(Object.entries(obj(v)).filter(([k]) => k !== 'v'))) };
}
const writeRan = (r) => writeText(ranPath(), JSON.stringify({ v: LOCK_V, keys: r.keys, legacy: r.legacy }));
const ranKey = (k) => String(k).slice(0, 400);
function remember(keys, nowMs) {
  const r = readRan(nowMs);
  for (const k of keys)
    if (k) {
      r.keys[ranKey(k)] = new Date(nowMs).toISOString();
      delete r.legacy[ranKey(k)];
    }
  writeRan(r);
}
export function ranBefore(keys, nowMs = Date.now()) {
  const r = readRan(nowMs);
  return keys.some((k) => k && Object.hasOwn(r.keys, ranKey(k)));
}
// Whether one of these keys is only in the pre-0.1.8 record (stamped by the old transcript scan, maybe wrongly).
export function ranBeforeLegacy(keys, nowMs = Date.now()) {
  const r = readRan(nowMs);
  return keys.some((k) => k && Object.hasOwn(r.legacy, ranKey(k)) && !Object.hasOwn(r.keys, ranKey(k)));
}
// A legacy entry checked and found to be no floorboss run: gone.
export function forgetLegacyRan(keys, nowMs = Date.now()) {
  const r = readRan(nowMs);
  let changed = false;
  for (const k of keys)
    if (k && Object.hasOwn(r.legacy, ranKey(k))) {
      delete r.legacy[ranKey(k)];
      changed = true;
    }
  if (changed) writeRan(r);
}

// script: { skill, sub } when a floorboss script stamps for itself (lib/args.mjs): it then names the session from its
// own environment, for a step that starts a run.
function stampRunNow({ browser, session, transcript, script } = {}) {
  ensureDir(home());
  const nowMs = Date.now();
  const named = validSession(session) ? session : script && startsRun(script.skill, script.sub) ? envSession() : null;
  if (named) remember([named, transcript], nowMs);
  const prev = readLock();
  const live = prev && nowMs - Date.parse(prev.at) < TTL_MS;
  const sessions = liveSessions(prev, nowMs);
  const legacy = keepLegacy(prev, sessions);
  if (named) {
    sessions[named] = new Date(nowMs).toISOString();
    // Stamped now, by this version: no longer a stamp waiting to be checked.
    delete legacy[named];
  }
  const agents = keepAgents(prev, sessions);
  writeText(
    lockPath(),
    JSON.stringify({
      v: LOCK_V,
      at: new Date(nowMs).toISOString(),
      browser: !!(browser || (live && prev.browser) || (Object.keys(sessions).length && prev?.browser)),
      sessions,
      ...(Object.keys(legacy).length ? { legacy } : {}),
      ...(Object.keys(agents).length ? { agents } : {})
    })
  );
  return named;
}

const writeLock = (stamp) => writeText(lockPath(), JSON.stringify({ ...stamp, v: LOCK_V }));

// A session that ran floorboss and is still at work (a file tool the guard let through): its backstop starts
// again from now. Only that session's stamp moves; the run's own time (and so other sessions' limit) doesn't.
function touchSessionNow(session, nowMs = Date.now()) {
  const prev = readLock();
  if (!prev || !validSession(session)) return false;
  const sessions = liveSessions(prev, nowMs);
  if (!Object.hasOwn(sessions, session)) return false;
  sessions[session] = new Date(nowMs).toISOString();
  writeLock({ ...prev, sessions, legacy: keepLegacy(prev, sessions), agents: keepAgents(prev, sessions) });
  return true;
}

// SubagentStart in a session that ran floorboss: the subagent's id is noted, so a call from it is held to that session's
// limits even when its own hook input doesn't name the session.
function noteAgentNow(agentId, session, nowMs = Date.now()) {
  const prev = readLock();
  if (!prev || !validSession(session) || typeof agentId !== 'string' || !SESSION_RE.test(agentId)) return false;
  const sessions = liveSessions(prev, nowMs);
  if (!Object.hasOwn(sessions, session)) return false;
  writeLock({ ...prev, agents: { ...keepAgents(prev, sessions), [agentId]: session } });
  return true;
}
// The stamped session that started this subagent, if one did.
export function agentOwner(agentId, nowMs = Date.now()) {
  if (typeof agentId !== 'string' || !SESSION_RE.test(agentId)) return null;
  const prev = readLock();
  const agents = obj(prev?.agents);
  const owner = Object.hasOwn(agents, agentId) ? agents[agentId] : null;
  return typeof owner === 'string' && Object.hasOwn(liveSessions(prev, nowMs), owner) ? owner : null;
}

// The sessions of a pre-0.1.8 lock that are still to be checked against their transcripts.
export const isLegacySession = (session, nowMs = Date.now()) => {
  const prev = readLock();
  return !!(prev && validSession(session) && Object.hasOwn(obj(prev.legacy), session) && Object.hasOwn(liveSessions(prev, nowMs), session));
};
// A legacy session checked: kept (its transcript shows a floorboss run, so it is now this version's stamp) or dropped,
// in the lock and in the record of sessions that ran floorboss (by its id and its transcript).
function settleLegacyNow(session, keep, nowMs = Date.now(), transcript = null) {
  const prev = readLock();
  if (!prev || !validSession(session) || !Object.hasOwn(obj(prev.legacy), session)) return false;
  if (keep) remember([session, transcript], nowMs);
  else forgetLegacyRan([session, transcript], nowMs);
  const sessions = liveSessions(prev, nowMs);
  if (!keep) delete sessions[session];
  const legacy = keepLegacy(prev, sessions);
  delete legacy[session];
  if (!Object.keys(sessions).length && !(Date.parse(prev.at) + TTL_MS > nowMs && !prev.ended)) {
    try {
      unlinkSync(lockPath());
    } catch {
      /* gone already */
    }
    return true;
  }
  const { legacy: _l, ...rest } = prev;
  writeLock({ ...rest, sessions, ...(Object.keys(legacy).length ? { legacy } : {}) });
  return true;
}

// run-end: the run is over for every other session. A session that ran floorboss keeps the lock until it ends.
function clearRunNow() {
  const prev = readLock();
  const sessions = liveSessions(prev, Date.now());
  if (Object.keys(sessions).length) {
    writeLock({ ...prev, sessions, legacy: keepLegacy(prev, sessions), ended: true });
    return {
      run_lock: 'ended',
      path: lockPath(),
      note: "The run is over. This Claude session read the run's text, so floorboss keeps its limits on it until the session ends: tell the user that /clear or a new session lifts them."
    };
  }
  if (existsSync(lockPath())) unlinkSync(lockPath());
  return { run_lock: 'cleared', path: lockPath() };
}

// SessionEnd: a session that ran floorboss is over; the lock goes when no such session is left.
function endSessionNow(session) {
  const prev = readLock();
  if (!prev || !session) return { ended: false };
  const sessions = liveSessions(prev, Date.now());
  if (!Object.hasOwn(sessions, session)) return { ended: false };
  delete sessions[session];
  if (!Object.keys(sessions).length) {
    try {
      unlinkSync(lockPath());
    } catch {
      /* gone already */
    }
    return { ended: true, cleared: true };
  }
  writeLock({ ...prev, sessions, legacy: keepLegacy(prev, sessions), agents: keepAgents(prev, sessions) });
  return { ended: true, cleared: false };
}

// Is any Claude session held to a run? For floorboss's scripts, which can't see which session called them.
export const anySessionHeld = (nowMs = Date.now()) => Object.keys(liveSessions(readLock(), nowMs)).length > 0;

// Whether this session is stamped (held to the run's limits until it ends). For the reminder hook.
export const sessionHeld = (session, nowMs = Date.now()) => validSession(session) && Object.hasOwn(liveSessions(readLock(), nowMs), session);

// The stamped sessions, for binding a subagent's call to the session that started it (hooks/guard/run.mjs).
export const heldSessions = (nowMs = Date.now()) => Object.keys(liveSessions(readLock(), nowMs));

// Before 0.1.8, a call from inside a subagent got the limits whenever any session's lock was live. Kept for what
// reads it as "is any floorboss run live anywhere"; the guard no longer limits a subagent by it (run.mjs subagentRun).
export function readRunAnySession(nowMs = Date.now()) {
  if (!existsSync(lockPath())) return { active: false };
  let stamp = null;
  try {
    stamp = normalize(JSON.parse(readFileSync(lockPath(), 'utf8')));
  } catch {
    stamp = null;
  }
  const at = Date.parse(stamp?.at);
  if (!Number.isFinite(at)) return { active: true, browser: true, until: null, path: lockPath(), unreadable: true, session: true, subagent: true };
  const live = Object.values(liveSessions(stamp, nowMs)).map((x) => Date.parse(x) + SESSION_MS);
  if (!stamp.ended && nowMs < at + TTL_MS) live.push(at + TTL_MS);
  if (!live.length) return { active: false };
  return { active: true, browser: !!stamp.browser, until: new Date(Math.max(...live)).toISOString(), path: lockPath(), session: true, subagent: true };
}

// For the unattended follow-ups launcher (scripts/scheduled.mjs): did floorboss run something in the last
// RUN_LOCK_MINUTES (and that run wasn't ended with run-end)? The run lock's own window only, never the
// SESSION_LOCK_HOURS backstop a session that ran floorboss keeps until it ends: a session left open doesn't keep the
// follow-ups waiting all day. A lock that can't be read counts as a run under way. Nothing is written or removed.
export function ranRecently(nowMs = Date.now()) {
  if (!existsSync(lockPath())) return { active: false };
  let stamp = null;
  try {
    stamp = JSON.parse(readFileSync(lockPath(), 'utf8'));
  } catch {
    stamp = null;
  }
  const at = Date.parse(stamp?.at);
  if (!Number.isFinite(at)) return { active: true, unreadable: true, path: lockPath() };
  if (!stamp.ended && nowMs < at + TTL_MS) return { active: true, until: new Date(at + TTL_MS).toISOString(), path: lockPath() };
  return { active: false };
}

// A lock that's missing or expired is no lock; an expired one is removed. One that can't be read counts as
// a run under way (floorboss's own connectors stay held to reads) until it's deleted; it never limits
// anything else. session: the session asking (the hook input's session_id), when known. known: the asker is a
// session even with no id (a subagent whose session isn't one that ran floorboss): it never gets the run's window.
export function readRun(nowMs = Date.now(), session = null, { known = session != null } = {}) {
  if (!existsSync(lockPath())) return { active: false };
  let stamp = null;
  try {
    stamp = normalize(JSON.parse(readFileSync(lockPath(), 'utf8')));
  } catch {
    stamp = null;
  }
  const at = Date.parse(stamp?.at);
  if (!Number.isFinite(at)) return { active: true, browser: true, until: null, path: lockPath(), unreadable: true };
  const sessions = liveSessions(stamp, nowMs);
  const mine = validSession(session) && Object.hasOwn(sessions, session) ? sessions[session] : null;
  if (mine) return { active: true, browser: !!stamp.browser, until: new Date(Date.parse(mine) + SESSION_MS).toISOString(), path: lockPath(), session: true };
  const until = new Date(at + TTL_MS);
  const open = !stamp.ended && nowMs < until.getTime();
  if (open && !known) return { active: true, browser: !!stamp.browser, until: until.toISOString(), path: lockPath() };
  if (!open && !Object.keys(sessions).length) {
    try {
      unlinkSync(lockPath());
    } catch {
      /* gone already */
    }
  }
  return { active: false };
}

// Every write of the lock (and of the record of sessions that ran floorboss) is a read, a merge and a write: one process
// at a time (lib/lock.mjs), so a script's refresh and the guard's stamp at the same moment can't drop each other's
// sessions or noted subagents. A dead holder's lock is broken at once (its process id is checked); a live one is never
// broken by age (LIVE_MS). The writer waits WAIT_MS, then keeps trying for FALLBACK_MS more with a little random jitter,
// so many writers don't keep colliding; a write without the lock could drop another writer's entry, so none is made in
// that time. Only a holder that keeps the lock past both (a stuck process) gets a write made without it, checked and made
// again until its own entry is there (held(): the session stamped, the agent noted).
const LIVE_MS = 60 * 1000;
const WAIT_MS = 800;
const FALLBACK_MS = 2500;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function underLock(fn, waitMs) {
  let ran = false;
  try {
    return { ok: true, out: withLock('active-json', () => {
      ran = true;
      return fn();
    }, { waitMs, staleMs: 3000, liveMs: LIVE_MS }) };
  } catch (e) {
    if (ran) throw e;
    return { ok: false };
  }
}
function locked(fn, held = null) {
  const first = underLock(fn, WAIT_MS);
  if (first.ok) return first.out;
  const t0 = Date.now();
  while (Date.now() - t0 < FALLBACK_MS) {
    const r = underLock(fn, 40 + Math.floor(Math.random() * 80));
    if (r.ok) return r.out;
    sleep(5 + Math.floor(Math.random() * 25));
  }
  let out = fn();
  for (let n = 0; held && n < 5 && !held(out); n++) {
    sleep(20 + Math.floor(Math.random() * 40));
    out = fn();
  }
  return out;
}
const stampHeld = (named) => !named || Object.hasOwn(liveSessions(readLock(), Date.now()), named);
export const stampRun = (...a) => locked(() => stampRunNow(...a), stampHeld);
export const touchSession = (...a) => locked(() => touchSessionNow(...a));
export const noteAgent = (agentId, session, nowMs) => locked(() => noteAgentNow(agentId, session, nowMs), (ok) => !ok || agentOwner(agentId) === session);
export const settleLegacy = (...a) => locked(() => settleLegacyNow(...a));
export const clearRun = (...a) => locked(() => clearRunNow(...a));
export const endSession = (...a) => locked(() => endSessionNow(...a));
