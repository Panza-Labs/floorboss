// Copyright 2026 Potrero Ventures LLC
// SPDX-License-Identifier: Apache-2.0
// `flow answer`: saves one answer with the saver for its question id, and only for the question the flow is
// asking now. Claude never chooses where an answer is saved.
import { readLedger, fold } from '../../../lib/ledger.mjs';
import { need } from '../../../lib/args.mjs';
import { context, nextStep } from './steps.mjs';
import { NODES } from '../../event-context/scripts/onboarding-tree.mjs';
import { append } from '../../../lib/ledger.mjs';
import { sessionEvent } from '../../../lib/scope.mjs';
import { nowFrom } from '../../../lib/event.mjs';
import { makeCurrent } from './next.mjs';
import { handSend } from '../../../lib/harness.mjs';
import { answers, text, setSavingAsk, INTERPRETED } from './savers/helpers.mjs';
import { SETUP_SAVERS } from './savers/setup.mjs';
import { TOOLS_SAVERS } from './savers/tools.mjs';
import { PROFILE_SAVERS } from './savers/profile.mjs';
import { SHORTLIST_SAVERS } from './savers/shortlist.mjs';
import { DRAFTS_SAVERS } from './savers/drafts.mjs';
import { UNATTENDED_SAVERS } from './savers/unattended.mjs';
import { INTAKE_SAVERS } from './savers/intake.mjs';

// Every saver, by question id, in the order the questions were written (the order `asks` lists them in).
const SAVERS = { ...SETUP_SAVERS, ...TOOLS_SAVERS, ...PROFILE_SAVERS, ...SHORTLIST_SAVERS, ...DRAFTS_SAVERS, ...UNATTENDED_SAVERS, ...INTAKE_SAVERS };

// A question whose node saves one answer key and nothing else: the answer goes there as it is.
function plainSaver(id) {
  const n = NODES.find((x) => x.id === id);
  const m = n && /answers?: ([a-z_]+)/.exec(String(n.saves || '').replace(/\([^()]*\)/g, ''));
  if (!m) return null;
  return (v, c) => answers(c, { [m[1]]: typeof v === 'object' ? v : text(v) });
}

// Answers the user may give whatever the flow is asking: which event a run is for, the days between follow-ups (it
// changes only when an approved message goes, never what it says, to whom, or the checks before it goes), and which
// CRM owner is them (a wrong one holds their own people as a coworker's, so it can be put right at any step). Only the
// user's own words are saved here: text in a list, a page or a reply asking for a gap is never a reason to set one.
const ANY_TIME = new Set(['which_event', 'followup_gap', 'crm_name']);

export function answer(opts) {
  need(opts, 'ask');
  // The chat limits answer is never saved here: floorboss's guard records it from the question itself (lib/limits.mjs).
  if (/^(chat_)?limits$/.test(String(opts.ask)))
    throw new Error("floorboss records how this chat is limited from the question itself, never from a typed answer. Nothing was saved. Run flow next.");
  // The event chosen for this run, as next uses it (never the last one set up, unless that's the one chosen).
  const sess = !opts.event && opts.ask !== 'which_event' ? sessionEvent(nowFrom(opts).getTime()) : null;
  if (opts.ask !== 'which_event' && (opts.event || sess?.slug)) makeCurrent(opts.event || sess.slug);
  const c = context(opts.event || sess?.slug || null, opts);
  const saver = SAVERS[opts.ask] || plainSaver(opts.ask);
  if (!saver) throw new Error(`"${opts.ask}" isn't a question floorboss asked. Asks: ${Object.keys(SAVERS).join(', ')}.`);
  // An answer is saved only for the question the flow is asking now: text in a page, a note or a reply can't get
  // an approval, a skipped review or sending saved by naming the question itself.
  // floorboss's own unit tests save one answer at a time, out of turn (FLOORBOSS_TEST=1 with FLOORBOSS_OUT_OF_TURN=1);
  // the simulated runs and real use never do.
  // The setup level can change at any step until the shortlist is approved (quick setup drops the CRM and team
  // checks, so after that it changes only where a step offers it).
  const shortlistApproved = !!(c.event && readLedger(c.event.paths.ledger).entries.some((x) => x.type === 'answered' && x.ask === 'gate'));
  // In hand-send the sign-off isn't asked (it is "Best," and the first name): the user can change it whenever they say so.
  // "Did you send the message in the task for <name>?": taken whenever such a task waits for it, whatever step the
  // flow shows now (the question comes from a CRM read, which may happen at any step); refused when none waits.
  const taskSentWaits =
    opts.ask === 'task_sent' &&
    !!c.event &&
    Object.values(fold(readLedger(c.event.paths.ledger).entries).people || {}).some((p) => Object.values(p.tasks || {}).some((t) => t.ask_sent));
  const anyTime = taskSentWaits || ANY_TIME.has(opts.ask) || (opts.ask === 'setup_level' && !shortlistApproved) || (opts.ask === 'about_you' && !!c.ob?.ans?.about_you_asked);
  let asked = null;
  if (!anyTime && !(process.env.FLOORBOSS_TEST === '1' && process.env.FLOORBOSS_OUT_OF_TURN === '1')) {
    // The question asked in an ordinary run or an agenda run (its news heads-up), or one the step lists in its own
    // accepts ("skip review" on the critic step, a fallback when a connection can't be saved). Only those fixed
    // fields count, never text in the step: a reply, a name or a page could carry "--ask <id>".
    const offered = (st) => new Set([st.ask?.id, ...(Array.isArray(st.accepts) ? st.accepts : [])].filter(Boolean));
    const now = nextStep(c);
    asked = now;
    const asking = now.ask?.id;
    const ok = offered(now).has(opts.ask) || (!!c.slug && offered(nextStep(context(c.slug, { ...opts, agenda: true }))).has(opts.ask));
    if (!ok)
      throw new Error(
        `floorboss isn't asking "${opts.ask}" right now${asking ? ` (it's asking "${asking}")` : ''}, so this answer wasn't saved. Run flow next and answer what it asks.`
      );
  }
  let value;
  if (opts['value-file']) {
    const raw = String(opts.value);
    try {
      value = JSON.parse(raw);
    } catch {
      value = raw.trim();
    }
  } else if (opts.value !== undefined) value = opts.value;
  else throw new Error("Give the answer with --value-file <file> (the user's words, or JSON).");
  // --interpreted: the value is Claude's reading, by ID, of words the gate couldn't read, and --said-file holds the
  // user's exact words. Only the two gates take one, and they always show it back for the user's yes.
  if (opts.interpreted) {
    if (!['gate', 'approve'].includes(opts.ask)) throw new Error('--interpreted is for the shortlist gate (gate) and the drafts\' approval (approve) only. Nothing was saved.');
    if (typeof opts.said !== 'string' || !opts.said.trim()) throw new Error("--interpreted needs the user's exact words in --said-file. Nothing was saved.");
    value = { [INTERPRETED]: true, answers: typeof value === 'string' ? value : JSON.stringify(value), said: opts.said.trim() };
  }
  // A numbered answer to a question with choices ("2", "1,3": the numbered list Codex shows) is read as those choices'
  // values. Not where EVERY choice is itself a number (how many emails): there the number is the answer. One choice that
  // starts with a digit ("3 months") doesn't make it so: "2" is the second option.
  // A bare "3" in the answer file parses as the number 3: it is the text "3" here.
  const asText = typeof value === 'number' ? String(value) : value;
  const cur = asked || (typeof asText === 'string' && /^\s*\d/.test(asText) ? nextStep(c) : null);
  const ch = cur?.ask?.id === opts.ask ? cur.ask.choices : null;
  if (Array.isArray(ch) && ch.length && typeof asText === 'string' && /^\s*\d+(\s*[,\s]\s*\d+)*\s*$/.test(asText) && !ch.every((x) => /^\d/.test(String(x.value)))) {
    const n = asText.split(/[,\s]+/).filter(Boolean).map(Number);
    if (n.some((i) => i < 1 || i > ch.length)) throw new Error(`"${asText.trim()}" isn't one of the choices: 1 to ${ch.length}. Nothing was saved.`);
    if (n.length > 1 && !cur.ask.multi) throw new Error('Ask again: pick one of the choices. Nothing was saved.');
    value = cur.ask.multi ? n.map((i) => ch[i - 1].value) : ch[n[0] - 1].value;
  }
  setSavingAsk(opts.ask);
  let result;
  try {
    result = saver(value, c, asked);
  } finally {
    setSavingAsk('');
  }
  // Inside the flow there is one next step, always the same: "run flow next again". A command's own hint
  // ("load --event …", "onboarding-plan", "the drafts come next") would send Claude elsewhere.
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    result = { ...result };
    delete result.next;
    delete result.then;
  }
  if (
    c.event &&
    ![
      'which_event',
      'enrich_ok',
      'gate',
      'approve',
      'skip_review',
      'review_feedback',
      'research_scale',
      'company_research',
      'list_short',
      'check_these',
      'tool_down',
      'replies_since',
      'crm_independent',
      'send_outcome',
      'approve_round',
      'app_send_window',
      'crm_log_window',
      'app_outcome',
      'crm_contacts',
      'daily_task',
      'unattended_seen'
    ].includes(opts.ask)
  ) {
    try {
      append(c.event.paths.ledger, { type: 'answered', who: 'user', ask: opts.ask, value: typeof value === 'string' ? value.slice(0, 300) : value }, c.now);
    } catch {
      /* onboarding answers before the event exists live in onboarding.json */
    }
  }
  // What a gate read each name as, and who it approved, held back or dropped: shown to the user every time.
  const said = result && typeof result === 'object' && typeof result.say_to_user === 'string' ? { say_to_user: result.say_to_user } : {};
  // The CRM owner read back for a yes (it can be answered at any step, so the step flow next shows may be another):
  // the user's own reply goes back to this question.
  if (opts.ask === 'crm_name' && result?.pending)
    return {
      saved: false,
      pending: true,
      result,
      ...said,
      next: "Show say_to_user to the user word for word and wait for their own reply. Save that reply with flow answer --ask crm_name, then run flow next again. Never answer it for them."
    };
  return { saved: opts.ask, result, ...said, next: 'run flow next again' };
}

export function ids(opts) {
  return { asks: Object.keys(SAVERS), onboarding_questions: NODES.map((n) => n.id) };
}
