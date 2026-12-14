// Copyright 2026 Potrero Ventures LLC
// SPDX-License-Identifier: Apache-2.0
// The guard's side of the chat limits choice (lib/limits.mjs, design 0.1.10): which answer holds for a call, whether
// the wide limits (the shell, agents, SendMessage and other tools, the web) hold for it, what a refusal says to do
// next, and what the guard notes as a chat having read outside text.
// The always-on rules don't read any of this: recipes, the final approval, records and key files, the unattended job.
import { resolve, sep } from 'node:path';
import { home } from '../../lib/paths.mjs';
import { readRun } from '../../lib/runlock.mjs';
import { effectiveChoice, markRead, notePending, settle, noReadOutput, nobodyThere, writeMarker } from '../../lib/limits.mjs';
import { PLUGIN_ROOT } from '../plugin-root.mjs';
import { CHECKED_TOOLS, QUIET_TOOLS, subagentRun } from './run.mjs';
import { floorbossScriptCall, shellWords } from './shell.mjs';

// A run floorboss's own scheduler started, or a Claude Code session in the cloud (the daily routine runs there):
// always the whole-chat limits, whatever the record says (lib/limits.mjs nobodyThere). Nobody is there to choose.
export { nobodyThere };

// Whether the wide limits hold for this call, given the run lock as it applies to it (guard.mjs lockFor()).
// { held, choice } : held false when the chat isn't one that ran floorboss, or its answer is "Other tasks too".
export function wideFor(run, input, subagent) {
  if (!(run?.active && run.session)) return { held: false, choice: null };
  if (nobodyThere() || run.unreadable) return { held: true, choice: 'chat' };
  const sid = subagent ? run.owner : input?.session_id;
  if (typeof sid !== 'string' || !sid) return { held: true, choice: 'chat' };
  let choice = 'chat';
  try {
    choice = effectiveChoice(home(), sid);
  } catch {
    choice = 'chat';
  }
  return choice === 'none' ? { held: false, choice } : { held: true, choice: 'chat' };
}

// What a refusal adds: one next step. Kept to short plain sentences (they reach the user).
export const NEXT_STEP = "To do this, open a new chat. floorboss's own steps still work here.";
// Until when the limits hold, as a refusal says it.
export const untilWhen = (wide, chat) => `${chat} ends`;
export const nextLine = () => ` ${NEXT_STEP}`;

// Read, Grep or Glob that only names files inside the plugin's own folder (its skills and references).
function pluginOnly(toolName, ti) {
  const ps = [ti?.file_path, ti?.notebook_path, ti?.path].filter((x) => typeof x === 'string' && x.trim());
  if (toolName === 'Glob' && typeof ti?.pattern === 'string' && ti.pattern.startsWith('/')) ps.push(ti.pattern.replace(/\*.*$/, '') || '/');
  if (!ps.length) return false;
  const root = resolve(PLUGIN_ROOT);
  return ps.every((p) => {
    if (/(^|[\\/])\.\.([\\/]|$)/.test(p)) return false;
    const r = resolve(p);
    return r === root || r.startsWith(root + sep);
  });
}

// Before a call is judged (PreToolUse): a chat that ran floorboss, and its subagents, are noted as having read outside
// text for any call but the few that read nothing from outside (lib/limits.mjs says which). A floorboss script call is
// noted as pending instead, and settled once its output is read (afterScript). mode: the guard's argv[2].
// The tools that bring nothing from outside into the chat (they only plan, keep a list, stop a task, ask the user, or
// write): exactly these. A tool that shows output (TaskOutput, BashOutput), lists files (LS), reads a notebook or
// lists tools (ToolSearch, except a select: of Claude Code's own tool names, below) is a read. This list is noteReading's
// own: QUIET_TOOLS keeps its other uses.
export const NO_READ_TOOLS = Object.freeze(NO_READ_TOOLS_LIST());
// ToolSearch counts as a read, except a `select:` of Claude Code's own tool names only (built-in names from NO_READ_TOOLS
// or QUIET_TOOLS): that brings back Claude Code's own tool schemas, nothing from outside. Keywords, a connected tool's
// name, a + query, a mix, or a query that isn't a string are reads.
const BUILTIN_SELECT = new Set([...NO_READ_TOOLS_LIST(), ...QUIET_TOOLS]);
function NO_READ_TOOLS_LIST() {
  return ['TodoWrite', 'TodoRead', 'EnterPlanMode', 'ExitPlanMode', 'TaskStop', 'KillShell', 'KillBash', 'AskUserQuestion', 'Write', 'SubagentHandback'];
}
export function builtinSelect(query) {
  // A query that isn't a string (an array, an object) is a read.
  if (typeof query !== 'string') return false;
  const m = /^select:([A-Za-z]+(?:,[A-Za-z]+)*)$/.exec(query.trim());
  return !!m && m[1].split(',').every((n) => BUILTIN_SELECT.has(n));
}
export function noteReading(input, toolName, { subagent, mode, nowMs = Date.now() } = {}) {
  let sid = null;
  const why = `a call to ${String(toolName).slice(0, 60)}`;
  try {
    if (mode === 'other' && (/^mcp__/.test(toolName) || CHECKED_TOOLS.has(toolName))) return;
    if (NO_READ_TOOLS.includes(toolName)) return;
    const ti = input?.tool_input || {};
    if (toolName === 'ToolSearch' && builtinSelect(ti.query)) return;
    if (toolName === 'Skill' && typeof (ti.skill ?? ti.name) === 'string' && /^floorboss:/.test(ti.skill ?? ti.name)) return;
    if (['Read', 'Grep', 'Glob'].includes(toolName) && pluginOnly(toolName, ti)) return;
    const session = typeof input?.session_id === 'string' ? input.session_id : null;
    if (toolName === 'Bash') {
      let call = null;
      try {
        call = floorbossScriptCall(ti.command);
      } catch {
        call = null;
      }
      if (call) {
        // Keyed by the session_id the hook names (a subagent's is its parent's), so the post hook settles the same one.
        sid = session;
        if (session) notePending(home(), session, input?.tool_use_id, nowMs);
        return;
      }
    }
    const run = subagent ? subagentRun(input, nowMs) : readRun(nowMs, session);
    if (!run.active) return;
    if (run.unreadable) {
      sid = session;
      if (session) markRead(home(), session, nowMs, why);
      return;
    }
    if (!run.session) return;
    sid = subagent ? run.owner : session;
    if (sid) markRead(home(), sid, nowMs, why);
  } catch {
    // chat-reads.json couldn't be updated (its lock wasn't free in time, or it is damaged): a marker of this chat's own,
    // so it still counts as a chat that read (lib/limits.mjs writeMarker). Never fails open.
    // The chat may not be known yet when the throw came first: then the session the hook names.
    const s = sid || (typeof input?.session_id === 'string' ? input.session_id : null);
    if (s) writeMarker(home(), s, why, nowMs);
  }
}

// After a floorboss script call ran (PostToolUse) or failed (PostToolUseFailure): its pending mark is settled. ran: false
// when the failure shows the script never started (nothing was read).
export function afterScript(input, { failed = false, ran = true, nowMs = Date.now() } = {}) {
  try {
    const session = typeof input?.session_id === 'string' ? input.session_id : null;
    if (!session) return;
    const cmd = String(input?.tool_input?.command ?? '');
    const call = floorbossScriptCall(cmd);
    if (!call) return;
    const noRead = failed ? !ran : noReadOutput(call, shellWords(cmd).slice(2), input?.tool_response, home());
    let step = null;
    try {
      step = JSON.parse(String(input?.tool_response?.stdout ?? input?.tool_response ?? '')).step;
    } catch {
      step = null;
    }
    const why = typeof step === 'string' && /^[\w:-]{1,40}$/.test(step) ? `floorboss's step "${step}"` : `floorboss's ${String(call.skill || 'script').slice(0, 20)} ${String(call.sub || '').slice(0, 30)} command`;
    settle(home(), session, input?.tool_use_id, noRead, nowMs, why);
  } catch {
    /* unsettled: the call stays pending, and the chat counts as one that read */
  }
}
