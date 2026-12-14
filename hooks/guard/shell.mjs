// Copyright 2026 Potrero Ventures LLC
// SPDX-License-Identifier: Apache-2.0
// The shell (Bash): recognising a call to one of floorboss's own scripts, holding such a call to plain
// characters and plain quoting, and saving or forgetting a connection mid-run.
import { statSync, lstatSync, realpathSync, readdirSync, openSync, readSync, closeSync } from 'node:fs';
import { join, sep, dirname, resolve as resolvePath } from 'node:path';
import { homedir, userInfo } from 'node:os';
import { home, allowedPath, readChecked, realPath } from '../../lib/paths.mjs';
import { sameServer } from '../../lib/security.mjs';
import { bareToolName } from '../../skills/connectors/scripts/tasks.mjs';
import { writeText } from '../../lib/jsonio.mjs';
import { PLUGIN_ROOT, PLUGIN_SCRIPT } from '../plugin-root.mjs';
import { promptLine } from './prompts.mjs';
import { LABEL_PREFIX } from '../../lib/unattended.mjs';
import { foundServer } from './connectors.mjs';
import { ROUTINE_COMMANDS, CLAUDE_COMMANDS } from '../../lib/autosend/common.mjs';
import { locate, wordPath } from './script-identity.mjs';
import { RECORDS_NAME } from '../../lib/autosend/guard-record.mjs';
import { RECORD_NEXT } from './shared.mjs';

// The folder of the one-use records (lib/autosend/guard-record.mjs), named in a shell command in any way the guard
// reads: refused, in any session. Text only: a name built when the command runs is not seen (SECURITY.md).
const RECORDS_RE = new RegExp(RECORDS_NAME.replace(/-/g, '[-_]?'), 'i');
export function recordsRefusal(command) {
  const t = String(command ?? '');
  if (!RECORDS_RE.test(t) && !RECORDS_RE.test(normPath(t)) && !RECORDS_RE.test(shellWords(t).join(' '))) return null;
  return `this names the folder where floorboss's safety check keeps its notes of the commands it checked. Only the safety check writes there. ${RECORD_NEXT}`;
}
// The chat limits records (lib/limits.mjs: limits.json, chat-reads.json, limits-asked.json), named in a shell command
// beside floorboss's name or its data folder: refused, in any session. Text only, as above: a name built when the
// command runs is not seen, and a chat whose shell is free can still reach them (SECURITY.md, "Limits we know about").
// The three names exactly, as whole path parts (a disk may ignore case): rate-limits.json or chat_limits.json is not one.
const LIMITS_RE = /(?:^|[\s\/'"=:<>|;&(){}`,])(?:limits|chat-reads|limits-asked)\.json(?=$|[\s'"<>|;&(){}`,])/i;
export function limitsRecordRefusal(command, dataDir = home()) {
  const t = String(command ?? '');
  const forms = [t, normPath(t), shellWords(t).join(' ')];
  if (!forms.some((x) => LIMITS_RE.test(x))) return null;
  const base = String(dataDir).split(/[\\/]/).filter(Boolean).pop() || '.floorboss';
  if (!forms.some((x) => /floorboss/i.test(x) || x.includes(base) || x.includes(String(dataDir)))) return null;
  return `this names floorboss's record of how your chats are limited. ${RECORD_NEXT}`;
}

// A Bash call that runs one of floorboss's own scripts: the run lock is tied to this session from now on. (autosend's
// script runs in Claude Code only for an event sending through a daily Claude routine, and only the commands in
// AUTOSEND_CLAUDE: the guard refuses its others there.)
export const SCRIPT_CALL =
  /(skills\/(flow|event-context|slot-finder|crm-triage|event-outreach|connectors|attendee-research|autosend)\/scripts\/cli\.mjs|examples\/mock-event\/load\.mjs)(?:["']?\s+([a-z][\w-]*))?/;
export const AUTOSEND_CLAUDE = Object.freeze([...ROUTINE_COMMANDS, ...CLAUDE_COMMANDS]);
// floorboss's scripts run only as a plain Bash command, where the guard reads them and ties the run lock to the session.
// A Monitor command, or a connected tool's command field (a terminal tool), that runs one is refused: the guard would
// not see the run. "Runs one" means a skills script of this plugin in command position (scriptInCommand): node, then
// the script, in any segment of the command (after ;, &&, ||, | or &), after a `cd` into the scripts folder, inside
// `bash -c '…'`, with the words read as the shell reads them (n''ode is node). A mention of a script's path as an
// argument, or inside text (docs, a pull request, a grep pattern, code that prints it), never refuses.
export const SCRIPT_ELSEWHERE = "floorboss's scripts run only as a plain Bash command (node, then the script), where its guard checks them. Run it that way instead.";
// The fields of a tool's input that hold a command line (a string) or its words (an array).
const COMMAND_KEY = /^(command|commands|cmd|script|shell|args|argv|code|input|line)$/i;
// (cmdReadings()/segments(): the command's simple commands, the same reading pluginTargets uses, below.)
// Another version folder of this plugin counts only inside Claude Code's plugin cache (…/plugins/cache/<market>/<plugin>/
// <version>), never a folder beside a dev install (another checkout or project there is not this plugin).
const IN_CACHE = /[\\/]plugins[\\/]cache[\\/][^\\/]+[\\/][^\\/]+[\\/][^\\/]+$/;
const SIBLING_VERSION = (dir) => IN_CACHE.test(PLUGIN_ROOT) && IN_CACHE.test(String(dir)) && dirname(dir) === dirname(PLUGIN_ROOT);
// A script word, resolved against the folder the command runs in: this plugin's skills script ({ skill }), the mock
// event's loader ({ skill: null }), or null. "This plugin" is its own folder (by text, by its real path or by the
// script's identity on disk), or another version of it beside it (the plugin cache keeps one folder per version, and
// a transcript from before an update names the old one). Another project's file of the same shape is not.
export function pluginScript(word, dir = null) {
  let w = String(word ?? '').replace(/\\/g, '/');
  w = w.replace(/^\$\{?CLAUDE_PLUGIN_ROOT\}?(?=\/|$)/, PLUGIN_ROOT).replace(/^~(?=\/|$)/, homedir());
  if (!w.startsWith('/')) {
    if (!dir || !String(dir).startsWith('/')) return null;
    w = `${dir}/${w}`;
  }
  const abs = resolvePath(w.replace(/\/{2,}/g, '/'));
  const m = /^(.*)\/(?:skills\/([a-z][a-z-]*)\/scripts\/cli\.mjs|examples\/mock-event\/load\.mjs)$/.exec(abs);
  if (!m) return null;
  const root = m[1];
  const own = root === PLUGIN_ROOT || root === realPath(PLUGIN_ROOT) || SIBLING_VERSION(root) || SIBLING_VERSION(realPath(root));
  let byId = null;
  try {
    byId = locate(abs).script;
  } catch {
    byId = null;
  }
  if (!own && !(byId && SCRIPT_CALL.test(byId))) return null;
  return { skill: m[2] || null };
}
const ENV_WORD = /^[A-Za-z_][A-Za-z0-9_]*=/;
const WRAPPERS = new Set(['env', 'exec', 'command', 'nohup', 'time', 'nice', 'sudo']);
const base = (w) => String(w).split('/').pop();
// The words of one command (shellWords of a segment, or a tool's argv array): a floorboss script call { skill, sub } of
// this plugin in command position, or null. cwd: the folder the command runs in, when known.
function wordsRunScript(words, dir) {
  const w = words.map(String);
  while (w.length && (ENV_WORD.test(w[0]) || WRAPPERS.has(base(w[0])))) {
    w.shift();
    while (w.length && /^-/.test(w[0])) w.shift();
  }
  if (!/^node(\.exe)?$/.test(base(w[0] ?? ''))) return null;
  const k = w.findIndex((x, n) => n > 0 && !x.startsWith('-'));
  if (k < 0) return null;
  const s = pluginScript(w[k], dir);
  return s ? { skill: s.skill, sub: w[k + 1] ?? null } : null;
}
// The refusal's reading (cmdReadings(): every line, heredoc bodies and here-strings included).
export function scriptInCommand(command, { cwd = null, depth = 0 } = {}) {
  for (const segs of cmdReadings(command)) {
  let dir = cwd;
  for (const seg of segs) {
    const w = shellWords(seg);
    if (!w.length) continue;
    if (w[0] === 'cd' || w[0] === 'pushd') {
      const t = w.find((x, n) => n > 0 && !x.startsWith('-'));
      if (t) {
        const x = t.replace(/^\$\{?CLAUDE_PLUGIN_ROOT\}?(?=\/|$)/, PLUGIN_ROOT).replace(/^~(?=\/|$)/, homedir());
        dir = x.startsWith('/') ? resolvePath(x) : dir ? resolvePath(dir, x) : null;
      }
      continue;
    }
    if (w[0] === 'eval' && depth < 3 && w.length > 1) {
      const r = scriptInCommand(w.slice(1).join(' '), { cwd: dir, depth: depth + 1 });
      if (r) return r;
      continue;
    }
    if (['bash', 'sh', 'zsh', 'dash'].includes(base(w[0])) && depth < 3) {
      const c = w.indexOf('-c');
      if (c > 0 && w[c + 1] != null) {
        const r = scriptInCommand(w[c + 1], { cwd: dir, depth: depth + 1 });
        if (r) return r;
        continue;
      }
    }
    const r = wordsRunScript(w, dir);
    if (r) return r;
  }
  }
  return null;
}
// A tool's input: a floorboss script call in any of its command fields, or null.
export function scriptInInput(input, cwd = null) {
  const walk = (v, key, depth) => {
    if (depth > 64 || v == null) return null;
    // Every line, in command position, as a terminal would type it: a line that starts with a floorboss script call is a
    // call (SECURITY.md: a document whose line starts with one is refused too). A mention mid-line is not.
    if (typeof v === 'string') return COMMAND_KEY.test(key) ? scriptInCommand(v, { cwd }) : null;
    if (Array.isArray(v)) {
      if (COMMAND_KEY.test(key) && v.every((x) => typeof x === 'string')) return wordsRunScript(v, cwd) || (v.length === 1 ? scriptInCommand(v[0], { cwd }) : null);
      for (const x of v) {
        const r = walk(x, '', depth + 1);
        if (r) return r;
      }
      return null;
    }
    if (typeof v === 'object')
      for (const [k, x] of Object.entries(v)) {
        const r = walk(x, k, depth + 1);
        if (r) return r;
      }
    return null;
  };
  try {
    return walk(input, '', 0);
  } catch {
    return null;
  }
}
export function scriptElsewhereRefusal(tool, input, cwd = null) {
  const at = cwd || (typeof input?.cwd === 'string' ? input.cwd : null) || process.cwd();
  if (tool === 'Monitor') return scriptInCommand(input?.command, { cwd: at }) || namesScriptsFolder(input?.command, at) ? SCRIPT_ELSEWHERE : null;
  // The raw-text backstop for a connected tool's command-line fields (command, cmd, script, shell, as strings), never
  // for its text fields (input, code, line) or its argument lists (args, argv), where a message may mention a script
  // folder (an argv that runs one is read word by word above).
  const raw = [];
  const collect = (v, key, depth) => {
    if (depth > 64 || v == null) return;
    if (typeof v === 'string') {
      if (/^(command|commands|cmd|script|shell)$/i.test(key)) raw.push(v);
    } else if (Array.isArray(v)) v.forEach((x) => collect(x, Array.isArray(x) ? '' : key, depth + 1));
    else if (typeof v === 'object') for (const [k, x] of Object.entries(v)) collect(x, k, depth + 1);
  };
  collect(input, '', 0);
  if (raw.some((t) => namesScriptsFolder(t, at))) return SCRIPT_ELSEWHERE;
  return scriptInInput(input, at) ? SCRIPT_ELSEWHERE : null;
}
export function floorbossScriptCall(command) {
  // The script is the word after node, read as the shell reads it (bashRefusal holds a script call to that form),
  // so quotes in its path, or a script's name further along the command, can't make it look like another one.
  const words = shellWords(command);
  // The plain text must name a script too: that is what holds the command to bashRefusal's rules, so a name split
  // by quotes ("con""nectors") is no script call, and in a held session is refused as any other command.
  // A run of slashes is one slash, as the system reads the path (review of audit run 11): "autosend//scripts" is the
  // auto-send script, under its rules.
  const one = (t) => String(t ?? '').replace(/\/{2,}/g, '/');
  let m = words[0] === 'node' && SCRIPT_CALL.test(one(command)) ? SCRIPT_CALL.exec(one(words[1])) : null;
  // Or the script by what it is on disk, through any other name for its folder (third review of audit run 11). The
  // guard holds such a command to bashRefusal's rules too (pluginNodeRefusal runs it whatever the text says).
  if (!m && words[0] === 'node' && words[1]) {
    const rel = locate(wordPath(words[1])).script;
    m = rel ? SCRIPT_CALL.exec(rel) : null;
  }
  return m ? { sub: words[2] ?? null, skill: m[2] || null } : null;
}
// A command's words exactly as the shell reads them: "save-recipe" and sa''ve-recipe are both save-recipe, and a
// backslash in double quotes stands only before $ ` " \ or a line break (which it removes).
export function shellWords(command) {
  const words = [];
  let word = null,
    q = null;
  const cmd = String(command || '');
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (q === "'") {
      if (ch === "'") q = null;
      else word += ch;
    } else if (q === '"') {
      if (ch === '"') q = null;
      else if (ch === '\\' && cmd[i + 1] === '\n') i++;
      else if (ch === '\\' && '$`"\\'.includes(cmd[i + 1] ?? ' ')) word += cmd[++i];
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      q = ch;
      word ??= '';
    } else if (/\s/.test(ch)) {
      if (word !== null) words.push(word);
      word = null;
    } else if (ch === '\\') {
      if (cmd[i + 1] === '\n') i++;
      else word = (word ?? '') + (cmd[++i] ?? '');
    } else word = (word ?? '') + ch;
  }
  if (word !== null) words.push(word);
  return words;
}

// Saving or forgetting a connection in the session that ran floorboss. Setup does this mid-run, so it can't simply
// be refused; but a saved read recipe makes its server "given" and lifts the run's limits on what its calls carry,
// and the files behind it are ones the session writes. A subagent never does it. A connection on a server setup
// didn't find, or one that moves a saved connection to another server, is the user's to allow. The guard notes
// the whole command and the recipe it looked at, for any session, once it has decided, and the script runs only that.
export function connectorChange(command, sub, { held, subagent, config }) {
  const words = shellWords(command);
  const flag = (k) => {
    const i = words.lastIndexOf(k);
    return i >= 0 ? words[i + 1] : undefined;
  };
  const task = String(flag('--task') ?? '');
  const note = (server, tool) => writeText(join(home(), 'recipe-seen.json'), JSON.stringify({ argv: words.slice(2), server, tool, at: new Date().toISOString() }));
  if (held && subagent) return { refuse: "a subagent doesn't change floorboss's connections." };
  if (held && !task) return { refuse: 'this names no connection: pass --task with the task itself.' };
  const saved = config?.connectors?.[task];
  if (sub === 'forget') {
    note();
    return held ? { ask: `floorboss: forget your ${promptLine(task)} connection${saved?.server ? ` (${promptLine(saved.server)}/${promptLine(saved.tool)})` : ''}?\n\nAllow only if you asked for this.` } : {};
  }
  let recipe;
  try {
    recipe = JSON.parse(readChecked(allowedPath(flag('--recipe-file'))));
  } catch {
    return held ? { refuse: "its guard couldn't read that recipe file, so it can't check which connection this saves." } : {};
  }
  if (typeof recipe?.server !== 'string' || typeof recipe?.tool !== 'string') {
    if (held) return { refuse: "that recipe's server and tool aren't plain names." };
    note();
    return {};
  }
  const { server, tool } = recipe;
  if (!held) {
    note(server, tool);
    return {};
  }
  const moved = saved?.server && !sameServer(saved.server, server);
  const named = /^mcp__(.+?)__/.exec(tool);
  const silent = foundServer(server) && !moved && !bareToolName(tool).includes('__') && (!named || sameServer(named[1], server));
  note(server, tool);
  if (silent) return {};
  return {
    ask: `floorboss: connect ${promptLine(task)} to ${promptLine(server)}/${promptLine(tool)}?${moved ? ` This replaces ${promptLine(saved.server)}/${promptLine(saved.tool)}.` : " Setup didn't find this as a connector of that name."} Once saved, floorboss's run can call it with what the session has read.\n\nAllow only if you're setting this connection up.`
  };
}
const PLAIN_CHAR = /[A-Za-z0-9_./:=@%+,-]/;
const ROOT_VAR = /^\$(?:\{CLAUDE_PLUGIN_ROOT\}|CLAUDE_PLUGIN_ROOT(?![\w]))/;
export function bashRefusal(command, { force = false } = {}) {
  const cmd = String(command || '');
  // A node command that names the plugin folder at all is held to the same rules, so a path spelled another way
  // ("scripts/./cli.mjs") is not let past as a command that isn't floorboss's.
  const namesPlugin = /^node\s/.test(cmd.trimStart()) && (cmd.includes('CLAUDE_PLUGIN_ROOT') || cmd.includes(PLUGIN_ROOT));
  if (!force && !PLUGIN_SCRIPT.test(cmd) && !SCRIPT_CALL.test(cmd) && !namesPlugin) return null;
  const subst = (what) =>
    `this runs a floorboss script with ${what} in the command. floorboss's commands take values from files instead: write the value to a file and pass it with --value-file (or the command's own --file flag).`;
  const joined = (op) =>
    `this runs a floorboss script with ${op} after it, which starts another command. Run floorboss's script as a command of its own, with nothing before or after it.`;
  const plain = (what) =>
    `this runs a floorboss script with ${what}, which the shell could read as more than a plain value. Pass floorboss's scripts plain words, or put a value in single quotes; anything longer goes in a file, passed with --value-file (or the command's own --file flag).`;
  // The command starts with node itself: a setting before it (NODE_OPTIONS=…, PATH=…) or a wrapper
  // (env, exec, nice) could load other code into the script or run a different node.
  if (!/^node\s/.test(cmd.trimStart()))
    return `this runs a floorboss script with something before "node" (a setting like NODE_OPTIONS=, or another command). Run floorboss's script as "node" followed by the script, with nothing before it.`;
  // zsh expands =name to a command's path, and an empty pair of quotes before it doesn't stop that.
  if (/(^|\s)(''|"")+=/.test(cmd)) return plain('an equals sign after empty quotes');
  let q = null,
    wordStart = true;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i],
      next = cmd[i + 1];
    if (q === "'") {
      if (ch === "'") q = null;
      continue;
    }
    if (ch === '$') {
      // Only as the start of the script's own path: anywhere else the guard would read a different command from
      // the one the shell runs.
      const m = /^\s*node\s+["']?$/.test(cmd.slice(0, i)) ? ROOT_VAR.exec(cmd.slice(i)) : null;
      if (m) {
        i += m[0].length - 1;
        wordStart = false;
        continue;
      }
      if (next === '(') return subst('"$(…)" (command substitution)');
      return subst(next === "'" ? `"$'…'" (quoting the shell decodes)` : `"$" (a variable the shell fills in)`);
    }
    if (ch === '`') return subst('a backtick (command substitution)');
    if (q === '"') {
      if (ch === '"') q = null;
      // An escaped character inside double quotes is that character ("\$" is a dollar sign, not a variable).
      else if (ch === '\\') i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      q = ch;
      wordStart = false;
      continue;
    }
    if (ch === ' ') {
      wordStart = true;
      continue;
    }
    if ((ch === '<' || ch === '>') && next === '(') return subst(`"${ch}(…)" (process substitution)`);
    if (ch === '>') return subst(`an output redirect ("${cmd[i - 1] === '2' ? '2' : ''}>${next === '>' ? '>' : ''}")`);
    // A second command after the script (";", "&&", "||", "|", "&" or a new line, outside quotes): the
    // guard doesn't rely on Claude Code's own handling of operators after an approved prefix.
    if (ch === ';' || ch === '|' || ch === '&' || ch === '\n' || ch === '\r')
      return joined(ch === '\n' || ch === '\r' ? 'a new line' : `"${ch}${next === ch && ch !== ';' ? ch : ''}"`);
    if (ch === '<') return plain('an input redirect ("<") outside quotes');
    // zsh reads a word that starts with "=" as a command's path ("=(…)" runs a command into a temp file).
    if (ch === '=' && wordStart) return plain('a word starting with "=" outside quotes');
    if (PLAIN_CHAR.test(ch)) {
      wordStart = false;
      continue;
    }
    return plain(ch === '\\' ? 'a backslash outside quotes' : ch === '\t' ? 'a tab outside quotes' : `"${ch}" outside quotes`);
  }
  if (q) return plain(`a ${q === '"' ? 'double' : 'single'} quote that is never closed`);
  return scriptWordRefusal(cmd);
}

// The first word after "node" is floorboss's own script, and nothing else: no node option before it (--import,
// -r, -e, --env-file, --inspect load or run other code), no other script with floorboss's path as its argument,
// and no "." or ".." segment in it ("cli.mjs/../../x.mjs" is resolved by its text and ran another file). It names a
// script under the plugin root, by its text and by its real path.
const SCRIPT_REL = /^(?:skills\/[a-z][a-z-]*\/scripts\/[\w-]+\.mjs|examples\/mock-event\/load\.mjs|scripts\/unattended\.mjs)$/;
function scriptWordRefusal(cmd) {
  const rest = cmd.trimStart().slice(4).replace(/^ +/, '');
  // The word, as the shell reads it (the loop above allowed only plain characters and plain quotes).
  const word = shellWords(rest)[0] ?? '';
  const bad = `this runs node with something other than floorboss's own script as its first word ("${word.slice(0, 80)}"). Run "node" followed directly by the script under the plugin folder, with no node option before it and no "." or ".." in its path.`;
  if (!word || word.startsWith('-')) return bad;
  // A $ the shell won't expand (single quotes, \$) is a folder of that name, not the plugin.
  const m = /^"?\$/.test(rest) ? ROOT_VAR.exec(word) : null;
  const given = m ? PLUGIN_ROOT + word.slice(m[0].length) : word;
  if (given.includes('$') || given.split('/').some((x) => x === '..' || x === '.')) return bad;
  // A relative path names the script in the folder the command runs in: it counts only if that is the plugin's.
  const path = (given.startsWith('/') ? given : `${process.cwd()}/${given}`).replace(/\/{2,}/g, '/');
  // The script itself through another name for the plugin folder (a firmlink, a symlinked parent): by identity.
  if (SCRIPT_REL.test(String(locate(path).script || ''))) return null;
  if (!path.startsWith(PLUGIN_ROOT + '/') || !SCRIPT_REL.test(path.slice(PLUGIN_ROOT.length + 1))) return bad;
  const rp = realPath(path),
    rr = realPath(PLUGIN_ROOT);
  if (!rp.startsWith(rr + sep)) return bad;
  return null;
}

// ---------- what runs on its own (lib/unattended.mjs) ----------
// The scheduled job is installed, loaded, changed and switched back on by the user, from their own terminal, never
// from a session: text a session read could otherwise set up something that runs with nobody there. Refused by
// name, in every session, whether or not floorboss ran in it.
// Turning it off only reduces what can happen, so `unattended.mjs off` and `status` pass: exactly "node", the
// script under the plugin folder and that one word (bashRefusal has already held the command to plain words).
export function unattendedCall(command) {
  const cmd = String(command || '');
  if (!PLUGIN_SCRIPT.test(cmd) || bashRefusal(cmd)) return null;
  const words = shellWords(cmd);
  if (words.length !== 3 || words[0] !== 'node' || !['off', 'status'].includes(words[2])) return null;
  const path = words[1].replace(ROOT_VAR, PLUGIN_ROOT);
  return path === `${PLUGIN_ROOT}/scripts/unattended.mjs` ? words[2] : null;
}

// Looking at floorboss's own job, and nothing else: these exact commands, each a plain read. Anything that isn't one
// of them, letter for letter, falls to the rules below.
function readOnlyLook(command) {
  const cmd = String(command || '').trim();
  if (!/^[A-Za-z0-9 _.\/~|-]+$/.test(cmd)) return false;
  const lit = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const homes = ['~', homedir()].map(lit).join('|');
  const data = [...(home() === join(homedir(), '.floorboss') ? ['~/.floorboss'] : []), home()].map(lit).join('|');
  const label = `${lit(LABEL_PREFIX)}[a-z][a-z-]{0,30}`;
  const plist = `(?:${homes})/Library/LaunchAgents/${label}\\.plist`;
  const folder = `(?:${data})/unattended`;
  return [
    `launchctl print (?:gui|user)/\\d{1,10}/${label}`,
    `launchctl list \\| grep (?:-i )?${lit(LABEL_PREFIX)}?(?:[a-z-]{0,30})`,
    `(?:cat|ls|ls -l|ls -la|ls -al|plutil -lint|plutil -p) ${plist}`,
    `(?:ls|ls -l|ls -la|ls -al) ${folder}/?`,
    `(?:cat|head|tail|tail -f|(?:head|tail) -n \\d{1,4}|wc -l) ${folder}/(?:log\\.jsonl|brief-state\\.json|brief-installed\\.json|followups-installed\\.json|brief-told|off|summary-\\d{4}-\\d{2}-\\d{2}\\.md)`
  ].some((re) => new RegExp(`^${re}$`).test(cmd));
}

// The names, read from a text with no model of the shell at all. Each test is one pass over the text.
// launchctl: the word, and anywhere after it one of the words that load, enable or start a job, that run a command
// through it (asuser, bsexec), or that set what every job started later is given (setenv, unsetenv, config: a job's
// FLOORBOSS_HOME, FLOORBOSS_TEST or NODE_OPTIONS set this way would reach the follow-up job). It does not ask whether
// that word is launchctl's own subcommand, so "man launchctl | grep bootstrap" and a sentence that holds both words
// are refused too: the cost of not guessing.
// Since 0.1.10 the words that load, enable or start a job (or run a command through launchctl) are refused this way
// only in a chat that ran floorboss, with either answer to the chat limits question (`wide`). In any other chat they
// are refused only beside a name of floorboss's own job or files (ownJobRefusal, below). setenv, unsetenv and config
// reach floorboss's job without naming it, so they stay refused in every chat.
const LAUNCHCTL = /\blaunchctl\b/i;
const JOB_WORDS = /\b(bootstrap|load|enable|kickstart|start|submit|asuser|bsexec)\b/i;
const ENV_WORDS = /\b(setenv|unsetenv|config)\b/i;
const afterLaunchctl = (re) => (t) => {
  const at = t.search(LAUNCHCTL);
  return at >= 0 && re.test(t.slice(at));
};
const loadsJob = afterLaunchctl(JOB_WORDS);
const setsEnv = afterLaunchctl(ENV_WORDS);
const setsEnvWhy = () => "this names launchctl with a word that changes what every job is given (setenv, unsetenv or config). floorboss's scheduled job is among those jobs. Run it yourself in your own terminal.";
// The wide rule holds in a chat that ran floorboss whichever answer it gave to the security choice.
const LOADS_WIDE = () =>
  "this names launchctl with a word that loads or starts a launchd job, and this chat ran floorboss. This rule holds until this chat ends or you type /clear, whatever your Security answer was. Open a new chat for this. floorboss's own job is loaded only from your own terminal.";
const INSTALLER = /unattended(\.mjs|\s*[*?[{])/i;
// The unattended run's token, which only the launcher hands to the Claude Code run it starts, and the launcher's
// follow-up drafts mode, which only macOS's scheduler starts: no session names either.
const TOKEN_NAME = /FLOORBOSS_UNATTENDED/i;
const LAUNCH_FOLLOWUPS = /(?<![\w.-])scheduled(?:\.mjs)?\W+followups(?![\w-])/i;
const NOT_THE_TOKEN = "this names FLOORBOSS_UNATTENDED, the token floorboss's scheduler gives the one run it starts: no session sets, reads or passes it.";
const NOT_THE_LAUNCHER = "this starts floorboss's follow-up drafts launcher (scheduled.mjs followups), which only macOS's scheduler starts, from the job you install yourself in your own terminal.";
const LABEL = LABEL_PREFIX.toLowerCase();
const FOLDER = /(?<![\w.-])unattended(?![\w.-])/i;
// The plugin's own folder, as a whole, is never floorboss's data folder: a copy of the plugin kept in a folder that
// happens to be called "unattended" doesn't make every call to its scripts name that folder. Only the folder's own
// path is set aside; anything written after it ("/../.floorboss/unattended") is read as it is.
const ROOT_FORMS = () => [...new Set([PLUGIN_ROOT, realPath(PLUGIN_ROOT)].flatMap((r) => [r, normPath(r)]))].filter((r) => r.length > 1).sort((a, b) => b.length - a.length);
// A text with its paths as the shell would reach them, for the name rules: ~ (a word's start) and $HOME or ${HOME} as
// your home folder, // and /./ as one /, and /private/tmp as /tmp (one folder on macOS). Still a reading of the text,
// not of the shell: a path built another way stays unseen.
export function normPath(text) {
  const h = homedir();
  let s = String(text)
    .replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, h)
    .replace(/(^|[\s=:'"(<>|;&])~(?=[\\/]|$|[\s'")<>|;&])/g, (m, pre) => `${pre}${h}`);
  for (let i = 0; i < 10; i++) {
    const next = s.replace(/\/{2,}/g, '/').replace(/\/\.(?=\/|$|[\s'")<>|;&])/g, '');
    if (next === s) break;
    s = next;
  }
  return s.replace(/(^|[^\w.-])\/private\/tmp(?=\/|$|[^\w.-])/g, '$1/tmp');
}
const namesFolder = (texts) => {
  const roots = ROOT_FORMS();
  return texts.some((t) => FOLDER.test(roots.reduce((x, r) => x.split(r).join('<plugin>'), t)));
};
// The text as written, and a few more ways the shell could join it: quotes, $'…' and $"…", backticks and
// backslashes taken out; the braces and commas of {a,b} taken out, or read as spaces; and a written-out line
// break or tab (the two characters "\n" in a printf) read as a space.
function readings(text) {
  const raw = String(text);
  const strip = (t) => t.replace(/\$(?=['"])/g, '').replace(/['"\\`]/g, '');
  const plain = strip(raw.replace(/\\\r?\n/g, ''));
  return [raw, plain, plain.replace(/[{},]/g, ''), plain.replace(/[{},]/g, ' '), strip(raw.replace(/\\[nrt]/g, ' '))];
}
// The off switch with the plugin's real folder (the user's terminal has no CLAUDE_PLUGIN_ROOT).
const OFF_CMD = `node "${PLUGIN_ROOT}/scripts/unattended.mjs" off`;
const YOURS = `is done by you, the user, from your own terminal, never from a Claude session. Turning it off is always allowed: ${OFF_CMD} (or status, to see what is installed).`;
// A name rule reads only the words: a read or a note that names these is refused too.
const INSTALLER_WHY = `this names floorboss's unattended.mjs with something other than "off" or "status". The guard reads only the words, so even a read like git diff can be refused. Installing or switching on what floorboss runs on its own is done in your own terminal. To turn it off, use ${OFF_CMD}.`;
const FOLDER_WHY = `this names floorboss's unattended folder. It holds the off switch and the log. Only floorboss's own scripts write there. The guard reads only the words. So even a read or a note can be refused. To read a file there, use the Read tool. In a note, leave out the folder's name. To turn unattended runs off, use ${OFF_CMD}.`;

// ---------- launchctl in a chat that never ran floorboss: floorboss's own job and files only ----------
// A text names floorboss's own job or files when it holds: the word floorboss (the job's label, the data folder's
// usual name, the plugin's), a scheduled.mjs or an unattended.mjs (or either with a wildcard on its end), the plugin's
// folder (its path, its real path or ${CLAUDE_PLUGIN_ROOT}), or floorboss's data folder by its path. Lower case: the
// disk doesn't tell the cases apart. A path counts only whole: a folder whose name only starts the same is another.
const OWN_SCRIPT = /(?<![\w.-])(?:scheduled|unattended)(?:\.mjs|\s*[*?[{])/i;
const PLUGIN_VAR = /\$\{?CLAUDE_PLUGIN_ROOT(?![A-Za-z0-9_])/i;
const hasPath = (text, p) => {
  for (let at = text.indexOf(p); at >= 0; at = text.indexOf(p, at + 1)) {
    const before = at > 0 ? text[at - 1] : '';
    const after = text[at + p.length] ?? '';
    if (!/[\w.~-]/.test(before) && !/[\w.-]/.test(after)) return true;
  }
  return false;
};
const ownPaths = () =>
  [...new Set([...ROOT_FORMS(), ...[home(), realPath(home())].flatMap((h) => [h, normPath(h)])])]
    .map((p) => String(p).replace(/[\\/]+$/, '').toLowerCase())
    .filter((p) => p.length > 1);
function namesOwn(text, paths = ownPaths()) {
  const t = String(text);
  if (/floorboss/i.test(t) || OWN_SCRIPT.test(t) || PLUGIN_VAR.test(t)) return true;
  const low = t.toLowerCase();
  return paths.some((p) => hasPath(low, p));
}
// A launchd file's text, decoded as Apple's reader decodes a string (the same reading as hooks/guard/files.mjs, kept
// here so the two rules don't load each other): character references with any number of leading zeros, the five named
// entities and CDATA markers. A binary property list keeps a string as plain bytes, or as two bytes a character: read as
// it is and with the zero bytes taken out.
// An XML file is read with its real comments taken out first: launchd ignores them, so a comment that mentions
// floorboss can't make a job run any of it (the owner's own job, 2026-12-12). "Real" as an XML reader sees it, in one
// walk: a "<!--" inside CDATA, a processing instruction, the DOCTYPE or a tag (an attribute's value) is not one, and is
// kept with the text around it. Entities are decoded only after, so "&lt;!--" in a string is text. A comment left
// open takes nothing out (such a file doesn't load). The old text format is read whole, comments included.
// (hooks/guard/files.mjs, which guards writes, still reads comments left in as well.)
const xmlRef = (n) => (Number.isFinite(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '');
const decodedPlist = (s) =>
  s
    .replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/&#x0*([0-9a-f]{1,6});/gi, (_, h) => xmlRef(parseInt(h, 16)))
    .replace(/&#0*([0-9]{1,7});/g, (_, d) => xmlRef(Number(d)))
    .replace(/&(quot|apos|lt|gt);/g, (_, n) => ({ quot: '"', apos: "'", lt: '<', gt: '>' })[n])
    .replace(/&amp;/g, '&')
    .replace(/\\/g, '/');
function withoutComments(s) {
  let out = '';
  let i = 0;
  const upTo = (end, from) => {
    const j = s.indexOf(end, from);
    return j < 0 ? s.length : j + end.length;
  };
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt < 0) {
      out += s.slice(i);
      break;
    }
    out += s.slice(i, lt);
    let j;
    if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4);
      if (end < 0) return s;
      // A "--" inside is not well-formed XML: such a comment is kept, text and all, rather than guessed at.
      if (s.slice(lt + 4, end).includes('--')) {
        out += s.slice(lt, end + 3);
        i = end + 3;
        continue;
      }
      i = end + 3;
      continue;
    } else if (s.startsWith('<![CDATA[', lt)) j = upTo(']]>', lt + 9);
    else if (s.startsWith('<?', lt)) j = upTo('?>', lt + 2);
    else if (/^<!DOCTYPE/i.test(s.slice(lt, lt + 9))) {
      // Kept whole. Its internal subset ends at a "]" outside a processing instruction, a comment or a quoted value.
      let k = lt + 9;
      for (let q = null; k < s.length; k++) {
        const c = s[k];
        if (q) {
          if (c === q) q = null;
        } else if (c === '"' || c === "'") q = c;
        else if (c === '[' || c === '>') break;
      }
      if (s[k] === '[') {
        k++;
        while (k < s.length) {
          if (s.startsWith('<?', k)) k = upTo('?>', k + 2);
          else if (s.startsWith('<!--', k)) k = upTo('-->', k + 4);
          else if (s[k] === '"' || s[k] === "'") {
            const e = s.indexOf(s[k], k + 1);
            k = e < 0 ? s.length : e + 1;
          } else if (s[k] === ']') {
            k++;
            break;
          } else k++;
        }
        j = upTo('>', k);
      } else j = Math.min(k + 1, s.length);
    } else {
      // A tag, through its quoted values.
      let q = null;
      for (j = lt + 1; j < s.length; j++) {
        const c = s[j];
        if (q) {
          if (c === q) q = null;
        } else if (c === '"' || c === "'") q = c;
        else if (c === '>') break;
      }
      j = Math.min(j + 1, s.length);
    }
    out += s.slice(lt, j);
    i = j;
  }
  return out;
}
// The old (OpenStep) text format's escapes: \ooo, \Uxxxx and a backslash before any other character.
const oldDecoded = (s) =>
  s
    .replace(/\\U([0-9a-fA-F]{4})/g, (_, h) => xmlRef(parseInt(h, 16)))
    .replace(/\\([0-7]{1,3})/g, (_, o) => xmlRef(parseInt(o, 8)))
    .replace(/\\(.)/g, '$1');
// The file's text in each form a reader could take it: a binary property list raw (with and without its zero bytes),
// UTF-16 by its byte-order mark, else UTF-8 and single bytes with zero bytes taken out.
function fileTexts(buf) {
  if (buf.subarray(0, 6).toString('latin1') === 'bplist') {
    const raw = buf.toString('latin1');
    return { bin: true, forms: [raw, raw.replace(/\0/g, '')] };
  }
  if (buf[0] === 0xff && buf[1] === 0xfe) return { forms: [buf.subarray(2).toString('utf16le')] };
  if (buf[0] === 0xfe && buf[1] === 0xff) {
    let sw = Buffer.from(buf.subarray(2));
    if (sw.length % 2) sw = sw.subarray(0, sw.length - 1);
    return { forms: [sw.swap16().toString('utf16le')] };
  }
  return { forms: [buf.toString('utf8').replace(/^\uFEFF/, ''), buf.toString('latin1').replace(/\0/g, '')] };
}
const XML_START = /^\s*</;
const plistNamesOwn = (buf, paths) => {
  const { bin, forms } = fileTexts(buf);
  return forms.some((f) => {
    if (bin) return namesOwn(f, paths) || namesOwn(normPath(decodedPlist(f)), paths);
    if (XML_START.test(f)) {
      const t = withoutComments(f);
      return namesOwn(t, paths) || namesOwn(normPath(decodedPlist(t)), paths);
    }
    return namesOwn(f, paths) || namesOwn(normPath(oldDecoded(f)), paths);
  });
};
// A file over 256 KB that could be a property list in any form: binary, UTF-16 by its mark, or text that starts (after
// whitespace) like XML or the old format, or is all whitespace that far. launchctl's own program, a log or an archive
// is none of these.
const plistLike = (buf) => {
  if (buf.subarray(0, 6).toString('latin1') === 'bplist') return true;
  if ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)) return true;
  const head = buf.toString('latin1').replace(/^\xEF\xBB\xBF/, '').replace(/^\s+/, '');
  return head === '' || /^(<|\{|\(|"|\/\*|\/\/)/.test(head);
};
const FILE_CAP = 256 * 1024;
const TOTAL_CAP = 16 * 1024 * 1024;
const MAX_LOOKS = 50;
const MAX_ENTRIES = 5000;
const MAX_PLISTS = 200;
const LOOK_BUDGET_MS = 300;
const CANT_CHECK = "this loads or starts a launchd job, and floorboss's guard couldn't read every file it names. Run it from your own terminal.";
// A word as the shell would reach it: ~ and ~you (your own name only), $HOME and ${HOME}; a relative word from dir.
const ME = (() => {
  try {
    return userInfo().username;
  } catch {
    return null;
  }
})();
function wordPathFrom(word, dir) {
  let w = String(word).replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, homedir());
  if (ME && (w === `~${ME}` || w.startsWith(`~${ME}/`))) w = homedir() + w.slice(ME.length + 1);
  else if (w === '~' || w.startsWith('~/')) w = homedir() + w.slice(1);
  if (w.startsWith('~')) return null;
  if (!w.startsWith('/')) {
    if (!dir) return null;
    w = `${dir}/${w}`;
  }
  return w;
}
const GLOB = /[*?[]/;
const WRAPS = new Set(['sudo', 'env', 'exec', 'command', 'nohup', 'time', 'nice', 'xargs']);
// Each simple command of a text with the folder it runs in: a cd or pushd earlier in the same text moves it (cd alone
// goes home). A reading of the text, not the shell: a folder built when the command runs is not followed.
function commandsIn(t, cwd, visited = null) {
  const out = [];
  let dir = cwd;
  let prev = null;
  const stack = [];
  const move = (to) => {
    prev = dir;
    dir = to;
    if (to && visited) visited.add(to);
  };
  for (const seg of String(t).split(/\|\||&&|[;&|\n`()]/)) {
    let words = seg.trim().split(/\s+/).filter(Boolean).map((w) => w.replace(/['"]/g, ''));
    while (words.length && (ENV_WORD.test(words[0]) || WRAPS.has(base(words[0])))) {
      words.shift();
      while (words.length && /^-/.test(words[0])) words.shift();
    }
    // sh -c 'cd … && rm …': the shell's own words are read as the commands they are.
    if (words.length > 1 && /^(?:sh|bash|zsh|dash|ksh)$/.test(base(words[0])) && /^-[A-Za-z]*c[A-Za-z]*$/.test(words[1])) words = words.slice(2);
    if (!words.length) continue;
    if (words[0] === 'cd' || words[0] === 'pushd' || words[0] === 'popd') {
      const target = words.slice(1).find((w) => (w === '-' || !/^-/.test(w)) && !/^\d*[<>]/.test(w));
      if (words[0] === 'popd') move(stack.length ? stack.pop() : null);
      else if (target === '-') move(prev);
      else {
        if (words[0] === 'pushd') stack.push(dir);
        const p = target === undefined ? homedir() : wordPathFrom(target, dir);
        move(p ? resolvePath(p) : null);
      }
      continue;
    }
    out.push({ words, dir });
  }
  return out;
}
// launchctl handed its words by another program (find -exec or -execdir, xargs), or a text whose folders the reading
// above can't follow (a variable, cd -, popd): then every folder written in the text is looked in as well.
const FED = /(?<![\w.-])xargs(?![\w.-])|\s-(?:exec|execdir|ok|okdir)(?![\w-])/i;
const UNFOLLOWED = /\$(?!HOME(?![A-Za-z0-9_])|\{HOME\})[A-Za-z_{(]|(?<![\w.-])cd\s+-(?![\w-])|(?<![\w.-])popd(?![\w.-])/;
// What launchctl is given in a text: { files, folders }. Each word after the word launchctl in a simple command, from
// the folder that command runs in; a word with a wildcard stands for the folder it is in. Plus, as files only, each
// path written anywhere in the text (a word that starts with / or ~/, or ends in .plist). At most 50 of each.
function launchctlTargets(texts, cwd) {
  const files = new Set();
  const folders = new Set();
  let cut = false;
  const add = (p) => {
    if (GLOB.test(p)) {
      const head = p.slice(0, p.search(GLOB));
      folders.add(resolvePath(head.slice(0, head.lastIndexOf('/') + 1) || '/'));
    } else files.add(resolvePath(p));
  };
  const isDir = (p) => {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  for (const t of texts) {
    const visited = new Set();
    const cmds = commandsIn(t, cwd, visited);
    for (const { words, dir } of cmds) {
      const at = words.findIndex((w) => /(?:^|\/)launchctl$/i.test(w));
      if (at < 0) continue;
      for (const w of words.slice(at + 1)) {
        if (/^-/.test(w) || /^\d*[<>]/.test(w)) continue;
        const p = wordPathFrom(w, dir);
        if (!p) continue;
        if (files.size >= MAX_LOOKS || folders.size >= MAX_LOOKS) {
          cut = true;
          break;
        }
        add(p);
      }
    }
    // Fed by another program, or folders not followed: each folder the text names or moves to, and each wildcard's.
    if (FED.test(t) || UNFOLLOWED.test(t)) {
      const room = () => (folders.size < MAX_LOOKS ? true : ((cut = true), false));
      for (const d of visited) if (room()) folders.add(d);
      if (cwd && room()) folders.add(resolvePath(cwd));
      for (const raw of t.split(/[\s;&|()`]+/)) {
        if (!raw) continue;
        if (!room()) break;
        const w = raw.replace(/['"]/g, '').replace(/^[A-Za-z_][A-Za-z0-9_]*=/, '').replace(/^\d*[<>]+/, '');
        if (!w || /^-/.test(w) || w.includes('$')) continue;
        const p = wordPathFrom(w, cwd);
        if (!p) continue;
        if (GLOB.test(p)) add(p);
        else if (isDir(p)) folders.add(resolvePath(p));
      }
    }
    for (const m of normPath(t).matchAll(/(?:^|[\s=:'"(<>|;&{},`])((?:\/|~\/)[^\s'"<>|;&(){},`]*|[^\s'"<>|;&(){},`\/][^\s'"<>|;&(){},`]*\.plist)(?=$|[\s'"<>|;&(){},`])/gi)) {
      if (files.size >= MAX_LOOKS) break;
      const p = wordPathFrom(m[1], cwd);
      if (p && !GLOB.test(p)) files.add(`file:${resolvePath(p)}`);
    }
  }
  return { args: [...files], folders: [...folders], cut };
}
function readCapped(p) {
  const fd = openSync(p, 'r');
  try {
    const buf = Buffer.alloc(FILE_CAP + 1);
    let got = 0;
    for (let r; got < buf.length && (r = readSync(fd, buf, got, buf.length - got, null)) > 0; ) got += r;
    return got > FILE_CAP ? { over: buf.subarray(0, FILE_CAP) } : buf.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}
// Why a launchctl text that loads or starts a job is refused in a chat that never ran floorboss, or null: it names
// floorboss's own job or files, or something launchctl is given is a launchd file whose text names them, or a folder
// that holds such a file or floorboss's job by its name. A path written elsewhere in the text counts as a file only.
// Refused as not checked: a file over 256 KB that could be a property list, a folder of more than 5,000 names or 200
// launchd files, or a scan cut short by 16 MB read in all or 300 ms on the disk (one that read every file isn't). A
// file that isn't there or can't be read is nothing. When launchctl is fed by find -exec or xargs, or the text holds a
// variable, cd - or popd, every folder the text names is looked in too (launchctlTargets).
function ownJobRefusal(given, cwd = process.cwd()) {
  const paths = ownPaths();
  const texts = [...new Set(given.flatMap((t) => [t, normPath(t)]))];
  const OWN = `this loads or starts a launchd job and names floorboss's own job or files. Installing, loading or changing it ${YOURS}`;
  if (texts.some((t) => namesOwn(t, paths))) return OWN;
  const started = Date.now();
  let total = 0;
  const late = () => Date.now() - started > LOOK_BUDGET_MS || total > TOTAL_CAP;
  const look = (p) => {
    let buf = null;
    try {
      buf = readCapped(p);
    } catch {
      return null;
    }
    const b = buf?.over || buf;
    total += b.length;
    if (plistNamesOwn(b, paths)) return OWN;
    return buf?.over && plistLike(buf.over) ? CANT_CHECK : null;
  };
  const scanFolder = (p) => {
    let names = [];
    try {
      names = readdirSync(p);
    } catch {
      return null;
    }
    if (names.length > MAX_ENTRIES) return CANT_CHECK;
    if (names.some((x) => x.toLowerCase().startsWith(LABEL))) return OWN;
    const plists = names.filter((x) => /\.plist$/i.test(x));
    if (plists.length > MAX_PLISTS) return CANT_CHECK;
    for (const x of plists) {
      if (late()) return CANT_CHECK;
      let fst = null;
      try {
        fst = statSync(join(p, x));
      } catch {
        continue;
      }
      if (!fst.isFile()) continue;
      const why = look(join(p, x));
      if (why) return why;
    }
    return null;
  };
  const { args, folders, cut } = launchctlTargets(texts, cwd);
  // More than 50 files or folders handed to launchctl: not every one would be read.
  if (cut) return CANT_CHECK;
  for (const p of folders) {
    if (late()) return CANT_CHECK;
    if (namesOwn(p, paths) || namesOwn(realPath(p), paths)) return OWN;
    const why = scanFolder(p);
    if (why) return why;
  }
  for (const a of args) {
    if (late()) return CANT_CHECK;
    const fileOnly = a.startsWith('file:');
    const p = fileOnly ? a.slice(5) : a;
    // Only a path that is there counts by its name: launchctl's other words ("load", "gui/501", a label) are read as
    // paths from the command's folder too, and inside floorboss's own folder each would look like one of its files.
    // A name written in the text was checked above.
    let st = null;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (namesOwn(p, paths) || namesOwn(realPath(p), paths)) return OWN;
    const why = st.isFile() ? look(p) : st.isDirectory() && !fileOnly ? scanFolder(p) : null;
    if (why) return why;
  }
  // Every file was read: nothing was cut short.
  return null;
}
// The launchctl part of the rule, for a shell command's or a connected tool's text readings. wide: the chat ran
// floorboss (either answer), or nobody is there; then any word that loads or starts a job is refused.
// One pass over each text in the usual case (launchctl and none of the words after it), as before 0.1.10.
const ANY_WORD = /\b(bootstrap|load|enable|kickstart|start|submit|asuser|bsexec|setenv|unsetenv|config)\b/i;
function launchctlRefusal(texts, wide, cwd) {
  const hits = [];
  for (const t of texts) {
    const at = t.search(LAUNCHCTL);
    if (at >= 0 && ANY_WORD.test(t.slice(at))) hits.push(t);
  }
  if (!hits.length) return null;
  if (hits.some(setsEnv)) return setsEnvWhy();
  if (!hits.some(loadsJob)) return null;
  return wide ? LOADS_WIDE() : ownJobRefusal(texts, cwd);
}
// floorboss's unattended folder reached by path, in any chat: the data folder's last part joined to "unattended" by a
// slash (".floorboss/unattended", "floorboss\unattended", any case), or a word that lands in the folder from the
// folder its command runs in (after a cd or pushd in the same text; a wildcard counts when it could match the folder).
// The data folder's last path part as a pattern: as it is, the dot required when it has one, or a wildcard standing
// just before it in place of the dot ("*floorboss", "?floorboss").
function namePattern(name) {
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!name.startsWith('.')) return `(?:(?<![\\w.-])|(?<=[*?\\]]))${esc(name)}`;
  return `(?:(?<![\\w.-])\\.|(?<=[*?\\]])\\.?)${esc(name.slice(1))}`;
}
function reachesUnattended(texts, cwd) {
  const homes = [...new Set([home(), realPath(home())].map((h) => resolvePath(h)))];
  for (const h of homes) {
    const name = h.split('/').filter(Boolean).pop() || '';
    if (!name) continue;
    const re = new RegExp(`${namePattern(name)}[\\\\/]+unattended(?![\\w.-])`, 'i');
    if (texts.some((t) => re.test(t))) return true;
  }
  const targets = homes.map((h) => `${h}/unattended`.toLowerCase());
  const lands = (p) => {
    const r = resolvePath(p).toLowerCase();
    return targets.some((u) => r === u || r.startsWith(`${u}/`));
  };
  const globHits = (p) => {
    const parts = p.replace(/\/{2,}/g, '/').split('/');
    // * and ? as the shell reads them, and a bracket class ([u], [!x], [a-z]); a [ left open is the character itself.
    const re = (s) => {
      let out = '';
      for (let i = 0; i < s.length; i++) {
        const c = s[i];
        const close = c === '[' ? s.indexOf(']', i + 2) : -1;
        if (c === '*') out += '[^/]*';
        else if (c === '?') out += '[^/]';
        else if (close > 0) {
          const body = s.slice(i + 1, close).replace(/^!/, '^').replace(/[\\\]]/g, '\\$&');
          out += `[${body}]`;
          i = close;
        } else out += c.replace(/[.+^${}()|[\]\\*?]/g, '\\$&');
      }
      try {
        return new RegExp(`^${out}$`, 'i');
      } catch {
        return /^\0$/;
      }
    };
    for (let k = 2; k <= parts.length; k++) {
      const prefix = parts.slice(0, k).join('/');
      if (targets.some((u) => re(prefix).test(u))) return true;
    }
    return false;
  };
  for (const t of texts) {
    for (const { words, dir } of commandsIn(t, cwd)) {
      for (const w of words) {
        if (/^-/.test(w)) continue;
        const p = wordPathFrom(w.replace(/^\d*[<>]+/, ''), dir);
        if (!p) continue;
        if (GLOB.test(p) ? globHits(p) : lands(p)) return true;
      }
    }
  }
  return false;
}
// The off switch without modelling the shell (0.1.10). NAME is the data folder's last path part exactly as it is
// (".floorboss" by default, the dot required when it has one; a custom FLOORBOSS_HOME's own last part), in any case.
// - NAME beside "unattended" or the word off: refused, whatever runs it, unless the whole command is plainly a note
//   (plainNote). No list of writing words: an interpreter, an archiver or a pipe into a shell all count.
// - NAME beside a wildcard: refused with a writing word (WRITES) or a redirect into the data folder.
// - From inside the data folder: a writing word beside "unattended", off or a wildcard.
// A folder that only shares the name without its dot (a repository called floorboss, the plugin cache) is not NAME.
const WRITES = new RegExp(
  [
    '(?<![\\w.-])(?:rm|rmdir|mv|cp|ln|rsync|tar|xargs|truncate|unlink|touch|chmod|chown|tee|dd|install|mkfifo)(?![\\w.-])',
    // git when it changes files on disk (a commit or a log, whose message may name the folder, doesn't).
    '(?<![\\w.-])git(?![\\w.-])[^;&|\\n]*?\\s(?:-C|--work-tree|clean|rm|mv|checkout|restore|reset|stash|apply|am|pull|merge|switch|rebase|cherry-pick|revert|clone|init|worktree)(?![\\w-])',
    '(?<![\\w.-])find(?![\\w.-])[^;&|\\n]*?\\s-(?:delete|exec|execdir|ok|okdir)(?![\\w-])',
    '(?<![\\w.-])(?:sh|bash|zsh|dash|ksh|fish)(?:\\s+-[A-Za-z]+)*\\s+-[A-Za-z]*c',
    '(?<![\\w.-])env(?![\\w.-])[^;&|\\n]*?\\s(?:-[A-Za-z]*C|--chdir)',
    '(?<![\\w.-])(?:perl|python[0-9.]*|node|nodejs|ruby|bun|deno|osascript)(?:\\s+-[A-Za-z]+)*\\s+-[A-Za-z]*e',
  ].join('|'),
  'i'
);
const dataHomes = () => [...new Set([home(), realPath(home())].map((h) => resolvePath(h)))];
const NAME_RES = () =>
  dataHomes()
    .map((h) => h.split('/').filter(Boolean).pop() || '')
    .filter(Boolean)
    .map((name) => ({ name, re: new RegExp(`${namePattern(name)}(?![\\w-])`, 'i') }));
const insideData = (p) => dataHomes().some((h) => p === h || p.startsWith(h + sep));
// A write's target outside the data folder: not NAME as a path part, and not a path that resolves into it.
function outsideData(target, cwd) {
  const w = String(target).replace(/['"]/g, '');
  if (!w) return false;
  if (NAME_RES().some(({ re }) => re.test(w))) return false;
  const p = wordPathFrom(w, cwd);
  return !(p && insideData(resolvePath(p)));
}
// Two allowlists that read characters, not shell features (0.1.10, review 5): bash and zsh each have expansions that
// run code without a $( or a backtick (zsh's ${(e)…}, =(…), glob qualifiers). So a note or a plain read holds only
// these characters outside quotes; a single-quoted string holds anything but a line break; a double-quoted one holds
// no $, backtick, backslash or !. safeWords gives the text with each quoted string emptied, or null.
const SAFE_BARE = /^[A-Za-z0-9 _./~:,@%+=-]*$/;
function safeWords(text, extra = '') {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'" || ch === '"') {
      const close = text.indexOf(ch, i + 1);
      if (close < 0) return null;
      const body = text.slice(i + 1, close);
      if (/[\r\n]/.test(body) || (ch === '"' && /[$`\\!]/.test(body))) return null;
      out += '""';
      i = close;
      continue;
    }
    if (!SAFE_BARE.test(ch) && !extra.includes(ch)) return null;
    out += ch;
  }
  return out;
}
// Where a note may write: a .md, .txt or .log file (or /dev/null) outside the data folder, not under a .git folder,
// ~/.ssh, ~/Library/LaunchAgents or ~/.config, and not a dotfile or dot folder at the top of your home. Not a file a
// build tool runs later (CMakeLists.txt, requirements*.txt). Not a link made earlier: a target that is a symbolic
// link, or a file with more than one name, is no note; and the same checks run on the folder it is really in.
function badNotePlace(p) {
  if (insideData(p)) return true;
  if (/(?:^|\/)\.git(?:\/|$)/.test(p)) return true;
  const leaf = p.split('/').pop();
  if (/^cmakelists\.txt$|^requirements.*\.txt$/i.test(leaf)) return true;
  const homes = new Set([resolvePath(homedir())]);
  try {
    homes.add(realpathSync(homedir()));
  } catch {}
  for (const h of homes) {
    if (!p.startsWith(h + '/')) continue;
    const rest = p.slice(h.length + 1);
    if (rest.startsWith('.') || /^Library\/LaunchAgents(?:\/|$)/i.test(rest)) return true;
  }
  return false;
}
function noteTarget(target, cwd) {
  const w = String(target);
  if (!/^[\w./~+-]+$/.test(w)) return false;
  const p0 = wordPathFrom(w, cwd);
  if (!p0) return false;
  const p = resolvePath(p0);
  if (p === '/dev/null') return true;
  if (!/\.(?:md|txt|log)$/i.test(p)) return false;
  if (!outsideData(w, cwd) || badNotePlace(p)) return false;
  try {
    const st = lstatSync(p);
    if (st.isSymbolicLink() || st.nlink > 1 || !st.isFile()) return false;
  } catch {}
  let folder = null;
  try {
    folder = realpathSync(dirname(p));
  } catch {}
  if (folder && badNotePlace(join(folder, p.split('/').pop()))) return false;
  return true;
}
// The whole command is plainly a note: echo, printf or cat on their own, printed or written to a note file
// (noteTarget); a cat here-document whose delimiter is quoted (<<'EOF'), ended by its first closing line, which must
// be the command's last; git commit with -m or -F (-F - with such a here-document); or unattended.mjs off or status.
// A script written by a note and run by a second command is a stated limit (SECURITY.md).
export function plainNote(command, cwd = process.cwd()) {
  const c = String(command || '').trim();
  if (!c) return false;
  if (unattendedCall(c)) return true;
  const lines = c.split('\n');
  if (lines.length > 1) {
    const head = lines[0].match(/^(cat|git\s+commit\s+-F\s*-)((?:\s+[^<]*)?)\s*<<(-?)\s*(['"])(\w+)\4(.*)$/);
    if (!head) return false;
    const around = `${head[2]} ${head[6]}`;
    const bare = safeWords(around, '>');
    if (bare === null) return false;
    const strip = head[3] === '-';
    const close = lines.findIndex((l, i) => i > 0 && (strip ? l.replace(/^\t+/, '') : l) === head[5]);
    if (close !== lines.length - 1) return false;
    const redirect = bare.match(/^\s*(?:(>>?)\s*(\S+))?\s*$/);
    if (!redirect) return false;
    if (/^git/.test(head[1])) return !redirect[1];
    return !redirect[1] || noteTarget(redirect[2], cwd);
  }
  const bare = safeWords(c, '>');
  if (bare === null) return false;
  if (/^git\s+commit\b[^>]*$/.test(bare)) return /\s(?:-[A-Za-z]*[mF]|--message|--file)(?:[\s=]|$|"")/.test(bare);
  const m = bare.match(/^(?:echo|printf|cat)(?![\w.-])([^>]*)(?:(>>?)\s*(\S+))?\s*$/);
  if (!m) return false;
  if (!m[2]) return true;
  return noteTarget(m[3], cwd);
}
// The whole command only reads: grep, egrep, fgrep, rg, cat, head, tail, ls, jq, wc, du, stat or cut, joined only by
// single pipes, in the same characters as a note (safeWords), with no redirect; rg without --pre, --pre-glob,
// --hostname-bin or -z.
const READERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'cat', 'head', 'tail', 'ls', 'jq', 'wc', 'du', 'stat', 'cut']);
export function plainReader(command) {
  const c = String(command || '').trim();
  if (!c) return false;
  const bare = safeWords(c, '|');
  if (bare === null || /\|\|/.test(bare)) return false;
  return bare.split('|').every((seg) => {
    const words = seg.trim().split(/\s+/);
    if (!READERS.has(words[0] || '')) return false;
    if (words[0] === 'rg' && words.some((w) => /^--(?:pre|pre-glob|search-zip|hostname-bin)(?:=|$)/.test(w) || /^-[A-Za-z]*z/.test(w))) return false;
    return true;
  });
}
function writesNearData(texts, cwd, cmd = texts[0]) {
  const names = NAME_RES();
  const fromInside = !!cwd && insideData(resolvePath(cwd));
  const UNATT = /(?<![\w-])unattended(?![\w-])/i;
  const OFF = /(?<![\w.-])off(?![\w-])/i;
  const into = (t) => {
    for (const m of t.matchAll(/(?<![<>&])>{1,2}\|?\s*([^\s;&|()<>]+)/g)) if (!outsideData(m[1], cwd)) return true;
    return false;
  };
  const named = (t) => names.some(({ re }) => re.test(t));
  if (texts.some((t) => named(t) && (UNATT.test(t) || OFF.test(t))) && !plainNote(cmd, cwd)) return true;
  for (const t of texts) {
    const writes = WRITES.test(t) || into(t);
    if (!writes) continue;
    if (named(t) && GLOB.test(t)) return true;
    if (fromInside && (UNATT.test(t.replace(/unattended\.mjs/gi, '')) || GLOB.test(t) || OFF.test(t))) return true;
  }
  return false;
}

// A name rule, not a sandbox, for Bash, PowerShell and Monitor commands. It can't see a name the shell builds some
// other way (a variable, a wildcard that isn't on the name's end, an interpreter handed the name in pieces, a copy
// or a link of the script under another name). In the session that ran floorboss no other shell command runs at
// all. Nothing that sends relies on this rule.
// wide: the chat ran floorboss (either answer to the chat limits question), so every launchctl command that loads or
// starts a job is refused; false in any other chat, where only one naming floorboss's own job or files is. The guard
// says which (hooks/guard.mjs); a caller that doesn't say gets the wide rule.
// cwd: the folder the command runs in (the hook input's cwd), for relative paths and the data folder test.
export function scheduleRefusal(command, { wide = true, cwd = process.cwd() } = {}) {
  const cmd = String(command || '');
  if (!cmd) return null;
  if (readOnlyLook(cmd)) return null;
  // Each reading as written and with its paths as the shell reaches them (normPath).
  const texts = [...new Set(readings(cmd).flatMap((t) => [t, normPath(t)]))];
  const has = (re) => texts.some((t) => re.test(t));
  if (has(INSTALLER) && !unattendedCall(cmd))
    return INSTALLER_WHY;
  if (has(TOKEN_NAME)) return NOT_THE_TOKEN;
  if (has(LAUNCH_FOLLOWUPS)) return NOT_THE_LAUNCHER;
  if (texts.some((t) => t.toLowerCase().includes(LABEL))) return `this names floorboss's scheduled job (${LABEL_PREFIX}…) or its launchd file. Installing, loading or changing it ${YOURS}`;
  const lc = launchctlRefusal(texts, wide, cwd);
  if (lc) return lc;
  const inData = [...new Set([home(), realPath(home())].flatMap((h) => [h, normPath(h)]))].some((h) => texts.some((t) => t.includes(h)) || cwd === h || cwd.startsWith(h + sep));
  const mine = has(/floorboss/i) || inData;
  // The unattended folder (0.1.10): in a chat that ran floorboss (wide), named beside the word floorboss, as before.
  // In any chat by path: the data folder's own path (~ and $HOME read as the shell reads them), the $FLOORBOSS_HOME
  // variable, a command run from inside the data folder, the data folder's name joined to it by a slash, or a word that
  // lands in it after a cd (reachesUnattended); or a writing word beside the data folder's name and the folder's name
  // or a wildcard (writesNearData). A note that only mentions both words passes in a chat that never ran it.
  const toFolder = inData || has(/\$\{?FLOORBOSS_HOME(?![A-Za-z0-9_])/) || (wide && has(/floorboss/i));
  // In a chat that never ran floorboss, a command that only reads (plainReader) may look in the folder.
  const reader = !wide && plainReader(cmd);
  if (!reader && ((namesFolder(texts) && toFolder) || (!plainNote(cmd, cwd) && reachesUnattended(texts, cwd)) || writesNearData(texts, cwd, cmd)))
    return FOLDER_WHY;
  // today.html is read freely (open, cat); written, moved or removed only by floorboss's own scripts.
  if (mine && has(/today\.html/i) && has(/>|(?<![\w.-])(rm|mv|cp|ln|tee|dd|sed|truncate|unlink|mkfifo|touch|chmod|install|rsync)(?![\w.-])/i))
    return `this writes, moves or removes floorboss's today.html, which only its own scripts write. ${YOURS.replace(/^is done/, 'What runs on its own is set up')}`;
  // floorboss's guard hooks, run from a shell: Claude Code runs them itself, and one run by hand (a PostToolUse input
  // made up for a call that never ran, or that the user declined) could record what only a call they allowed records
  // (a follow-up let go in again, a send's ids, an opt-in, an authorisation). The plugin's hooks folder named by its
  // path (or ${CLAUDE_PLUGIN_ROOT}); node with a file named guard.mjs and a hook's word (pre, post, start, failure,
  // end, or an event's name), wherever that file is; or, from inside the plugin folder, node with the guard named.
  if (runsHook(texts)) return "this runs floorboss's own guard hook from a shell. Claude Code runs floorboss's hooks itself, after each call; run by hand, a hook could record what only a call you allowed may record.";
  // A link to the plugin's folder (or into it): the guard run through it would be the plugin's under another path.
  if (linksRoot(texts)) return "this makes a link to floorboss's plugin folder. Claude Code runs floorboss's hooks itself, from the plugin folder; a hook run by hand through a link could record what only a call you allowed may record.";
  // floorboss's ledger and its release marks: written only by its own scripts and its guard. (Also by a wildcard on the
  // name's end: ledger.json?, ledger*, release*.)
  if (mine && has(/ledger(?:\.jsonl|\.?(?:j(?:s(?:o(?:n)?)?)?)?\s*[*?[{])|(?<![\w.-])released[\\/]|(?<![\w.-])released?\s*[*?[{]/i) && has(/>|(?<![\w.-])(rm|mv|cp|ln|tee|dd|sed|awk|perl|python3?|ruby|node|truncate|unlink|mkfifo|touch|chmod|install|rsync)(?![\w.-])/i))
    return "this writes, moves or removes floorboss's ledger or its release marks, which only floorboss's own scripts and its guard write. Ask floorboss to record what happened instead (outreach record).";
  // The record of your picks at the final approval (lib/autosend/pick.mjs), written only by the guard from the dialog:
  // the same rule as the ledger's, in any session. (Also by a wildcard on the name's end: picks.json?, picks*.)
  if (mine && has(/(?<![\w.-])picks(?:\.jsonl|\.?(?:j(?:s(?:o(?:n(?:l)?)?)?)?)?\s*[*?[{])/i) && has(/>|(?<![\w.-])(rm|mv|cp|ln|tee|dd|sed|awk|perl|python3?|ruby|node|truncate|unlink|mkfifo|touch|chmod|install|rsync)(?![\w.-])/i))
    return `this changes floorboss's record of your picks at the final approval, which only its guard writes. ${RECORD_NEXT}`;
  // floorboss's holds index (holds-index.json, its .stamp and .tmp, in the cache folder beside the data folder): the same.
  if (has(/holds-index/i) && has(/>|(?<![\w.-])(rm|mv|cp|ln|tee|dd|sed|awk|perl|python3?|ruby|node|truncate|unlink|mkfifo|touch|chmod|install|rsync)(?![\w.-])/i))
    return "this writes, moves or removes floorboss's holds index, which only floorboss's own scripts write.";
  return null;
}
const litRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const RUNTIME = /(?<![\w.-])(node|nodejs|bun|deno)(?![\w.-])/i;
// A file named guard.mjs (or that name with a wildcard on its end: guard*, guard.m?), and a word a hook is run with
// (hooks/hooks.json's pre, post, start; failure, end) or a hook event's name, in the same command.
const GUARD_FILE = /(?<![\w-])guard(?:\.mjs(?![\w.-])|\.?(?:m(?:j(?:s)?)?)?\s*[*?[])/i;
const HOOK_WORD = /(?<![\w-])(pre|post|start|failure|end)(?![\w-])|(?:pre|post)tooluse(?:failure)?|session(?:start|end)/i;
function runsHook(texts) {
  const roots = [...ROOT_FORMS().map(litRe), '\\$\\{?CLAUDE_PLUGIN_ROOT\\}?'];
  const named = new RegExp(`(?:${roots.join('|')})[\\\\/]+(?:\\.[\\\\/]+)*hooks(?![\\w-])`, 'i');
  if (texts.some((t) => named.test(t))) return true;
  // In any folder: node on a guard.mjs with a hook's word (a copy or a link of the plugin, a path built from a variable).
  if (texts.some((t) => RUNTIME.test(t) && GUARD_FILE.test(t) && HOOK_WORD.test(t))) return true;
  const inRoot = ROOT_FORMS().some((r) => process.cwd() === r || process.cwd().startsWith(r + sep));
  return inRoot && texts.some((t) => RUNTIME.test(t) && /(?<![\w-])guard(?:\.mjs(?![\w.-])|[\\/])/i.test(t));
}
// ln -s (or --symbolic) with the plugin's folder, or a path inside it, named (its path or ${CLAUDE_PLUGIN_ROOT}).
function linksRoot(texts) {
  const roots = [...ROOT_FORMS().map(litRe), '\\$\\{?CLAUDE_PLUGIN_ROOT\\}?'];
  const named = new RegExp(`(?:${roots.join('|')})(?![\\w.-])`, 'i');
  const link = /(?<![\w.-])ln(?![\w.-])[^|;&\n]*?\s(?:-[A-Za-z]*s[A-Za-z]*|--symbolic)(?![\w-])/;
  return texts.some((t) => link.test(t) && named.test(t));
}

// ---------- the same names in a connected tool's input (MCP) ----------
// Whether a connected tool only reads, by its name and nothing else: floorboss can't see what a tool does. Every
// word of the name is looked at. One read word must be there, and no word that writes, runs, sends or joins two
// actions ("check_and_fix", "fetch_to_path", "list_append"). A tool named like a read that writes can't be seen.
const READ_WORDS = new Set(
  'get list search find query lookup read fetch describe show retrieve view count check guide help docs whoami status ping navigate snapshot screenshot info'.split(' ')
);
const WRITE_WORDS = new Set(
  (
    'write create update delete remove move set put save run exec execute start send post fix edit overwrite truncate append upsert store rename touch add insert patch modify change replace clear reset drop kill stop spawn launch open ' +
    'type click press key fill upload import export copy sync apply commit push merge deploy install uninstall enable disable load unload trigger invoke call eval evaluate script shell command process terminal make mkdir rm mv cp chmod chown ' +
    'schedule publish share reply forward archive trash label mark assign close resolve approve cancel book pay transfer and then to or into onto'
  ).split(' ')
);
export function plainlyReads(tool) {
  const words = String(tool || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return words.length > 0 && words.length <= 12 && words.some((w) => READ_WORDS.has(w)) && !words.some((w) => WRITE_WORDS.has(w));
}

export const TOO_LARGE = 'this call is too large for floorboss to check; send it in smaller parts.';
const MAX_TEXT = 2 * 1024 * 1024;
const MAX_DEPTH = 512;
const PATH_BUDGET_MS = 1000;
const MAX_PATHS = 50;
const PATH_WORDS = /launchagents|launchdaemons|unattended|today\.html/i;
// Every value in the input, once: its strings joined with single spaces (so a command given in pieces, "launchctl"
// in one field and "load" in the next, reads as adjacent words), and the strings that may be paths. Stops, and
// says so, at 2 MB of values (each string, number or true/false by its own length), at 512 levels of nesting, or
// at more than 50 paths that name one of floorboss's places. A string counts as such a path only with a slash in
// it: sixty rows of a sheet that say "unattended-upgrades" are not sixty paths.
function gather(input) {
  const parts = [];
  const named = [];
  const pathLike = [];
  let size = 0;
  const stack = [[input, 0]];
  while (stack.length) {
    const [v, depth] = stack.pop();
    if (typeof v === 'string') {
      size += v.length + 1;
      if (size > MAX_TEXT) return { over: true };
      parts.push(v);
      const slashed = v.includes('/') || v.includes('\\');
      if (v.length <= 1024) {
        if (slashed && PATH_WORDS.test(v)) named.push(v);
        else if (pathLike.length < MAX_PATHS && /^(~|\/|\.{1,2}\/)/.test(v)) pathLike.push(v);
      } else if (slashed && PATH_WORDS.test(v) && !/\s/.test(v)) return { over: true }; // too long to resolve, and it may be a path to one of them
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      const text = String(v);
      size += text.length + 1;
      if (size > MAX_TEXT) return { over: true };
      parts.push(text);
    } else if (v && typeof v === 'object') {
      if (depth >= MAX_DEPTH) return { over: true };
      const kids = Array.isArray(v) ? v : Object.values(v);
      // (One for the list or object itself, so a million empty ones are not free.)
      size += 1;
      // Every value in it counts at least one, so a list that can't fit is refused before it is walked.
      if (size + kids.length > MAX_TEXT) return { over: true };
      // Pushed last first, so the values come off in the order they were written.
      for (let i = kids.length - 1; i >= 0; i--) stack.push([kids[i], depth + 1]);
    } else {
      // null, and anything else: one each, so ten million of them are over the cap, not a long walk.
      size += 1;
      if (size > MAX_TEXT) return { over: true };
    }
  }
  if (named.length > MAX_PATHS) return { over: true };
  return { text: parts.join(' '), paths: [...named, ...pathLike].slice(0, MAX_PATHS) };
}
// Why a connected tool's call is refused under these rules, or null. One pass, no disk for the names, and at most
// 50 short paths resolved (pathRefusal: hooks/guard/files.mjs). A tool that plainly reads is not looked at: a
// search for "launchctl load" or a read of the brief's page is none of this rule's business. For any other tool,
// what can't be checked is refused: too large, too deep, or anything going wrong on the way.
// wide: as for scheduleRefusal.
export function mcpScheduleRefusal(tool, input, pathRefusal, { wide = true, cwd = process.cwd() } = {}) {
  if (plainlyReads(tool)) return null;
  try {
    const g = gather(input);
    if (g.over) return TOO_LARGE;
    const texts = readings(g.text);
    const has = (re) => texts.some((t) => re.test(t));
    // unattended.mjs: each mention followed by "off" or "status" is turning it off, or looking. Read with the
    // quotes taken out, since the script's path is often quoted.
    for (const t of texts.slice(1)) {
      for (let at = t.search(INSTALLER); at >= 0; ) {
        const rest = t.slice(at + 'unattended'.length, at + 'unattended'.length + 40);
        if (!/^\.mjs\s+(off|status)(?![\w.-])/i.test(rest))
          return INSTALLER_WHY;
        const next = t.slice(at + 1).search(INSTALLER);
        at = next < 0 ? -1 : at + 1 + next;
      }
    }
    if (texts.some((t) => t.toLowerCase().includes(LABEL))) return `this names floorboss's scheduled job (${LABEL_PREFIX}…) or its launchd file. Installing, loading or changing it ${YOURS}`;
    const lc = launchctlRefusal(texts, wide, cwd);
    if (lc) return lc;
    if (has(TOKEN_NAME)) return NOT_THE_TOKEN;
    if (has(LAUNCH_FOLLOWUPS)) return NOT_THE_LAUNCHER;
    // floorboss's unattended folder and today.html: named as a path into its data folder, or beside a word that
    // writes, moves or removes in a text that names floorboss.
    const homes = [home(), realPath(home())].map((h) => h.toLowerCase());
    const inData = texts.some((t) => homes.some((h) => t.toLowerCase().includes(h))) || has(/\.floorboss(?![\w-])/i);
    const acts = has(/>|(?<![\w.-])(rm|mv|cp|ln|tee|dd|sed|truncate|unlink|rmdir|mkfifo|touch|chmod|chown|install|rsync|write|delete|remove|move|rename|overwrite)(?![\w.-])/i);
    if ((namesFolder(texts) || has(/today\.html/i)) && (inData || (acts && has(/floorboss/i))))
      return `this names floorboss's unattended folder or its today.html page. Only floorboss's own scripts write there. Switching unattended runs back on ${YOURS}`;
    // At most a second on the paths: a tree planted 480 folders deep, or a chain of links, can make each one slow.
    const started = Date.now();
    for (const p of g.paths) {
      if (Date.now() - started > PATH_BUDGET_MS) return TOO_LARGE;
      const why = pathRefusal(p, g.text);
      if (why) return why;
    }
    return null;
  } catch {
    return TOO_LARGE.replace('is too large for floorboss to check; send it in smaller parts', "couldn't be checked by floorboss's guard, so it isn't let through; send it in smaller parts");
  }
}

// A command whose program is a JavaScript runtime (node, nodejs, bun, deno, also through env, npx, xargs, nice, exec,
// command, time, or sh/bash/zsh -c) and whose script, --import/--require file, or leading cd is in floorboss's script
// folders (skills/*/scripts, lib, examples) by what it is on disk, and that isn't one of floorboss's own script calls
// past bashRefusal's rules, is refused (reviews of audit run 11). node --check, -e, -p run no file of floorboss's.
// scripts/, test/ and the unattended rule are left to the rules that already cover them. A plain reason, or null.
const JS_RUNTIME = /^(?:.*\/)?(?:node|nodejs|bun|deno)$/;
const WRAP = new Set(['env', 'npx', 'xargs', 'nice', 'exec', 'command', 'time', 'nohup']);
const SHELLS = /^(?:.*\/)?(?:sh|bash|zsh|dash)$/;
// The command's simple commands, split at ; & | && || and new lines outside quotes.
// The command's simple commands, split at ; & | && || and new lines outside quotes. This is the refusal's reading
// (pluginNodeRefusal, scriptElsewhereRefusal): every line is read, heredoc bodies included, and refusing too much only
// refuses a call (it never ties a session to a run). A backslash outside quotes escapes the next character (\' opens no
// quote). A # at the start of a word, outside quotes, starts a comment to the end of its line: it ends the line's command
// for quote tracking, and its text is still read as a line of its own. A here-string's text (<<< WORD) is read as
// commands too.
function segments(cmd) {
  const out = [];
  let cur = '',
    q = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (q) {
      if (ch === q) q = null;
      else if (ch === '\\' && q === '"') {
        cur += ch + (cmd[++i] ?? '');
        continue;
      }
      cur += ch;
      continue;
    }
    if (ch === '\\') {
      cur += ch + (cmd[i + 1] ?? '');
      i++;
      continue;
    }
    if (ch === '#' && (i === 0 || /[\s;&|()]/.test(cmd[i - 1]))) {
      const nl = cmd.slice(i).search(/[\n\r]/);
      const end = nl < 0 ? cmd.length : i + nl;
      out.push(cur);
      out.push(cmd.slice(i + 1, end));
      cur = '';
      i = end - 1;
      continue;
    }
    if (ch === '<' && cmd[i + 1] === '<' && cmd[i + 2] === '<') {
      const word = shellWords(cmd.slice(i + 3).split(/[\n\r]/)[0])[0];
      if (word) out.push(...segments(word));
    }
    if (ch === '"' || ch === "'") q = ch;
    if (';&|\n\r()'.includes(ch)) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}
// The readings the refusal takes of a command: the whole of it with its quote state carried from line to line, and, for
// a command of several lines (a heredoc body, a script typed in), each line read alone too: a quote in a body (a Python
// triple quote, an apostrophe in text) can hide the lines after it from the first reading. Refused if either finds one.
function cmdReadings(cmd) {
  const c = String(cmd ?? '');
  const all = [segments(c)];
  if (/[\n\r]/.test(c)) all.push(c.split(/\r?\n|\r/).flatMap((l) => segments(l)));
  return all;
}
// The files a runtime command runs: its script and --import/--require values. [] for --check, -e, -p.
function runtimeTargets(words) {
  const t = [];
  for (let i = 1; i < words.length; i++) {
    const w = words[i];
    if (['--check', '-c', '-e', '--eval', '-p', '--print', '--version', '-v', '--help', '-h'].includes(w)) return t;
    if (['--import', '--require', '-r', '--loader', '--experimental-loader'].includes(w)) {
      if (words[i + 1]) t.push(words[++i]);
      continue;
    }
    if (/^--(?:import|require|loader|experimental-loader)=/.test(w)) {
      t.push(w.slice(w.indexOf('=') + 1));
      continue;
    }
    if (w.startsWith('-')) continue;
    t.push(w);
    return t;
  }
  return t;
}
function pluginTargets(cmd, cwd, depth = 0) {
  let hit = false;
  for (const segs of cmdReadings(cmd)) {
    let base = cwd;
    for (const seg of segs) {
    let w = shellWords(seg);
    while (w.length && /^[A-Za-z_]\w*=/.test(w[0])) w = w.slice(1);
    if (w[0] === 'cd' || w[0] === 'pushd') {
      const to = w.slice(1).find((x) => !x.startsWith('-'));
      base = to ? wordPath(to, base) : base;
      if (locate(base).area) hit = true;
      continue;
    }
    if (w[0] === 'popd') continue;
    // eval runs its arguments, joined, as a command: read them as one.
    if (w[0] === 'eval') {
      if (depth < 3 && w.length > 1 && pluginTargets(w.slice(1).join(' '), base, depth + 1)) hit = true;
      continue;
    }
    while (w.length && WRAP.has(w[0].replace(/^.*\//, ''))) {
      w = w.slice(1);
      while (w.length && (w[0].startsWith('-') || /^[A-Za-z_]\w*=/.test(w[0]))) w = w.slice(1);
    }
    if (w.length >= 3 && SHELLS.test(w[0]) && w[1] === '-c') {
      if (depth < 3 && pluginTargets(w[2], base, depth + 1)) hit = true;
      continue;
    }
    if (!w.length || !JS_RUNTIME.test(w[0])) continue;
    for (const x of runtimeTargets(w)) if (locate(wordPath(x, base)).area) hit = true;
    }
  }
  return hit;
}
// The raw-text backstop (no quote parsing, so no parser of the guard's can drift from the shell's): the command names
// one of this plugin's skills script folders (its full path, the plugin variable, or skills/<name>/scripts from a
// folder inside the plugin) and is not exactly one plain floorboss script call. Reading such a folder's files (a cat of
// a SKILL.md beside it) doesn't name it.
const lit = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// This plugin's own skill folders (the ones SCRIPT_CALL knows): another plugin's skills/<name>/scripts is not floorboss's.
const SKILL_NAMES = 'flow|event-context|slot-finder|crm-triage|event-outreach|connectors|attendee-research|autosend';
export function namesScriptsFolder(command, cwd = process.cwd()) {
  const t = String(command ?? '').replace(/\/{2,}/g, '/');
  const roots = [...new Set([PLUGIN_ROOT, realPath(PLUGIN_ROOT)])].map(lit).join('|');
  if (new RegExp(`(?:${roots}|\\$\\{?CLAUDE_PLUGIN_ROOT\\}?)/skills/(?:${SKILL_NAMES})/scripts(?=[/\\s'"]|$)`).test(t)) return true;
  const inPlugin = (d) => !!d && (d === PLUGIN_ROOT || String(d).startsWith(`${PLUGIN_ROOT}/`) || d === realPath(PLUGIN_ROOT) || String(d).startsWith(`${realPath(PLUGIN_ROOT)}/`));
  return inPlugin(String(cwd || '')) && new RegExp(`(?:^|[\\s'"=:;&|(/.])skills/(?:${SKILL_NAMES})/scripts(?=[/\\s'"]|$)`).test(t);
}
// (A backslash before a line break is a line continuation, which the shell removes: that is still one line.)
const plainScriptCall = (cmd) => !/[\n\r]/.test(cmd.replace(/\\\r?\n/g, '')) && !!floorbossScriptCall(cmd) && !bashRefusal(cmd);
export function pluginNodeRefusal(command, cwd = process.cwd()) {
  const cmd = String(command || '');
  if (namesScriptsFolder(cmd, cwd) && !plainScriptCall(cmd))
    return "this names one of floorboss's script folders in a command that isn't one plain floorboss script call. Run \"node\", then the script's full path under the plugin folder, then the command, with nothing before or after it.";
  if (!pluginTargets(cmd, cwd)) return null;
  const why = bashRefusal(cmd, { force: true });
  if (why) return why;
  if (floorbossScriptCall(cmd)) return null;
  return 'this runs node on one of floorboss\'s scripts in a way its guard doesn\'t read as floorboss\'s own script call. Run "node", then the script\'s full path under the plugin folder as floorboss writes it, then the command, with nothing before it.';
}
// Taking a person off a do-not-contact or opt-out hold (crm-triage lift-hold … --answer 1): the user's own yes at the
// prompt, never the model's alone (spec 0.1.7 N1). The prompt shows floorboss's read-back, the person and the words
// given as theirs. A subagent never does it; any other spelling of the answer that could lift is refused. Asking
// (no --answer) and "--answer 2" (they stay held) go on as before.
export function liftHoldCall(command, { subagent }) {
  const w = shellWords(command);
  // Each flag once (P1): the prompt and the command read the same person, event, answer and words.
  for (const f of ['--event', '--id', '--answer', '--said'])
    if (w.filter((x) => x === f || x.startsWith(`${f}=`)).length > 1) return { refuse: `lift-hold takes ${f} once.` };
  const answers = w.filter((x) => /^--answer/.test(x));
  if (!answers.length) return {};
  if (answers.length > 1 || answers[0] !== '--answer') return { refuse: 'lift-hold takes its answer as --answer 1 or --answer 2, once.' };
  const val = w[w.indexOf('--answer') + 1];
  if (val === '2') return {};
  if (val !== '1') return { refuse: 'lift-hold takes its answer as --answer 1 or --answer 2.' };
  if (subagent) return { refuse: 'only the user, at the prompt, takes someone off a do-not-contact or opt-out hold: never a subagent.' };
  const ev = w[w.indexOf('--event') + 1];
  const said = w.includes('--said') ? w[w.indexOf('--said') + 1] : '';
  if (w.indexOf('--event') < 0 || !/^[a-z0-9][a-z0-9-]*$/i.test(String(ev || ''))) return { refuse: 'lift-hold needs --event with the event\'s name.' };
  let pending = null;
  try {
    pending = JSON.parse(readChecked(join(home(), 'events', ev, 'derived', 'lift-pending.json'), 64 * 1024));
  } catch {
    pending = null;
  }
  const id = w.includes('--id') ? w[w.indexOf('--id') + 1] : null;
  if (!pending?.ask) return { refuse: 'nothing was read back to the user for this: run lift-hold with no answer first, and show the user what it says.' };
  if (!id || (id !== pending.id && String(id).toLowerCase() !== String(pending.name || '').toLowerCase()))
    return { refuse: 'this lift names someone other than the person the user was asked about: run lift-hold with no answer first for them.' };
  return {
    ask: `floorboss: take ${promptLine(pending.name || 'this person')} off the hold at ${promptLine(pending.event_name || ev)}?\n\nfloorboss asked: ${promptLine(pending.ask)}\nTheir words, as given: ${said ? promptLine(said) : '(none)'}\n\nAllow: they come off the hold in floorboss, and messages to them can be drafted and sent again. Deny: they stay held, and nothing changes.\n\nAllow only if the user said this themselves.`
  };
}
