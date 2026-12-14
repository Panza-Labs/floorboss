// Copyright 2026 Potrero Ventures LLC
// SPDX-License-Identifier: Apache-2.0
// The chat limits question (design 0.1.10; lib/limits.mjs) as a flow step, the one-line notice at each chat's first
// step, and the line run-end adds. Claude Code only: in Codex no guard runs, so nothing is asked (the disclaimer says the
// chat isn't limited there, wording.mjs CODEX_LIMITS).
// The step has no `ask`: its answer is never saved by `flow answer`. floorboss's guard records the user's pick itself,
// from the AskUserQuestion call, when the call shows the question exactly as written in lib/offered.mjs.
import { home } from '../../../../lib/paths.mjs';
import { harness } from '../../../../lib/harness.mjs';
import { CHAT_LIMITS } from '../../../../lib/offered.mjs';
import { readFileSync, existsSync } from 'node:fs';
import { readLimits, effectiveChoice, choiceFor, answeredFor, answeredAt, askedIn, noteAsked, askedFile, nobodyThere } from '../../../../lib/limits.mjs';
import { step } from './shared.mjs';

const SESSION = /^[A-Za-z0-9_-]{1,128}$/;
// The chat this script runs in, as Claude Code names it in its shell (CLAUDE_CODE_SESSION_ID). Without it the question
// isn't asked (nothing could say it was asked in this chat): the whole-chat limits hold, as in 0.1.9.
export const chatSession = (env = process.env) => (SESSION.test(String(env.CLAUDE_CODE_SESSION_ID || '')) ? env.CLAUDE_CODE_SESSION_ID : null);
const claudeCode = (env = process.env) => harness(env) === 'claude-code';

// The AskUserQuestion input, exactly as the guard's matcher wants it.
export const limitsQuestion = () => ({
  questions: [{ question: CHAT_LIMITS.question, header: CHAT_LIMITS.header, multiSelect: false, options: CHAT_LIMITS.options.map(({ label, description }) => ({ label, description })) }]
});

const HOW =
  "Call AskUserQuestion with ask_user_question exactly as given: the same question, header and options, word for word and in this order, and nothing else in the call. floorboss's guard records the user's pick itself. Never save it with flow answer and never write it to a file. If you can't ask with AskUserQuestion, or the user answers in their own words, don't ask again: the whole-chat limits hold. Then run flow next again.";

export function limitsStepOut({ force = false } = {}) {
  const rec = readLimits(home());
  const session = chatSession();
  return step('limits', 'How this chat is limited, asked once in each chat before floorboss reads a list, a CRM, a mailbox or the web.', {
    ask_user_question: limitsQuestion(),
    how: HOW,
    now: answeredFor(rec, session) ? choiceFor(rec, session) : 'chat (no answer recorded for this chat yet)',
    ...(session ? { this_chat: effectiveChoice(home(), session) } : {}),
    ...(force ? { rule: "\"Only floorboss's tasks\" applies at once, in every chat. \"Other tasks too\" counts only in this chat. It counts only if this chat hasn't read your lists or the web yet." } : {}),
    loop: 'Ask this, then run flow next again.'
  });
}

// The question, when it is due: Claude Code, a chat Claude Code names, no answer that holds for this chat ("Only
// floorboss's tasks" recorded holds for every chat; "Other tasks too" only for the chat that gave it), and not yet asked
// in this chat (asked once per chat: a user who doesn't answer goes on with the whole-chat limits). A new chat, or this
// one after /clear (a new session), is asked again.
export function limitsDue() {
  if (!claudeCode()) return false;
  // A cloud session (the daily routine) or a scheduled run: nobody is there to answer; the whole-chat limits hold.
  if (nobodyThere()) return false;
  const session = chatSession();
  if (!session) return false;
  if (answeredFor(readLimits(home()), session)) return false;
  return !askedIn(home(), session);
}
// The step, noted as asked in this chat as it is shown.
export function limitsStep() {
  const out = limitsStepOut();
  const session = chatSession();
  if (session) noteAsked(home(), session, 'asked');
  return out;
}

// `flow limits` (/floorboss:limits): the question again, in any chat. In Codex, the one line instead.
export function limitsCommand(opts = {}) {
  // --status: the line that says which choice holds for this chat now (after the question was answered).
  if (opts.status && claudeCode()) {
    const session = chatSession();
    const rec = readLimits(home());
    const line = !session ? NOTICE.chat : rec.declined?.session === session && String(rec.declined.at) >= String(answeredAt(rec, session) || '') ? declinedLine(rec) : noticeFor(session);
    if (session) noteAsked(home(), session, 'told');
    return { step: 'limits_status', limits_notice: line, loop: 'Tell the user limits_notice word for word, in one line. Nothing else to do.' };
  }
  // In a cloud session or a scheduled run nothing is asked: the whole-chat limits always hold there.
  if (claudeCode() && nobodyThere()) return { step: 'limits_status', limits_notice: NOTICE.chat, loop: 'Tell the user limits_notice word for word, in one line. Nothing else to do.' };
  if (!claudeCode())
    return { step: 'limits', codex: true, tell_user: CODEX_LIMITS_SAY, loop: 'Tell the user this in one line. Nothing else to do.' };
  const out = limitsStepOut({ force: true });
  const session = chatSession();
  if (session) noteAsked(home(), session, 'asked');
  return out;
}
export const CODEX_LIMITS_SAY = "In Codex, floorboss doesn't limit the chat it runs in. Its send check is what guards your sends.";

// The line each chat's first floorboss step shows (after the question, if it was asked): the choice that holds for this
// chat and how to change it. User-facing: short sentences.
export const NOTICE = Object.freeze({
  chat: "This chat now does only floorboss's predefined tasks, until it ends or you type /clear. To change that, run /floorboss:limits in a new chat.",
  none: 'This chat can also do other tasks, as you chose. Run /floorboss:limits to change that.',
  declined: '"Other tasks too" counts only in a chat that hasn\'t read outside text. So this chat keeps to floorboss\'s tasks. Run /floorboss:limits in a new chat.'
});
// The day an answer was recorded, as a person says it ("Sat 28 Nov"), in this computer's time zone.
export const dayOf = (iso) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).replace(/,/g, '') : null;
};
// "Other tasks too" says when it was chosen, so a user sees a record they didn't make. A declined weaker answer says why the
// chat counts as one that read (what the guard noted first).
export function noticeFor(session) {
  if (nobodyThere()) return NOTICE.chat;
  const c = effectiveChoice(home(), session);
  if (c !== 'none') return NOTICE.chat;
  const day = dayOf(answeredAt(readLimits(home()), session));
  return day ? `This chat can also do other tasks. You chose this on ${day}. Run /floorboss:limits to change that.` : NOTICE.none;
}
export function declinedLine(rec) {
  const why = typeof rec?.declined?.why === 'string' && rec.declined.why.trim() ? rec.declined.why.trim().slice(0, 120) : null;
  return why ? `This chat already read outside text, through ${why}. ${NOTICE.declined}` : NOTICE.declined;
}
// Added to a flow next output: once per chat, never on the disclaimer or the question itself; again once after a
// weaker answer this chat gave was declined.
export function withNotice(out) {
  try {
    if (!out || typeof out !== 'object' || !claudeCode()) return out;
    if (['disclaimer', 'limits'].includes(out.step)) return out;
    const session = chatSession();
    if (!session) return out;
    const rec = readLimits(home());
    const told = toldAt(session);
    const declinedSince = rec.declined?.session === session && String(rec.declined.at) > String(told || '');
    if (told && !declinedSince) return out;
    const line = declinedSince ? declinedLine(rec) : noticeFor(session);
    noteAsked(home(), session, 'told');
    return { ...out, limits_notice: line, say_first: 'Tell the user limits_notice word for word, in one line, before anything else.' };
  } catch {
    return out;
  }
}
// When this chat was last told (limits-asked.json).
function toldAt(session) {
  try {
    const f = askedFile(home());
    if (!existsSync(f)) return null;
    return JSON.parse(readFileSync(f, 'utf8'))?.sessions?.[session]?.told || null;
  } catch {
    return null;
  }
}

// What run-end says about this chat's limits (lib/args.mjs): with "Other tasks too", that the chat isn't limited.
export function runEndLimits() {
  try {
    if (!claudeCode() || nobodyThere()) return null;
    const session = chatSession();
    if (!session) return null;
    if (effectiveChoice(home(), session) === 'none') return { limits: 'none', note: 'The run is over. With "Other tasks too", this chat\'s shell and agents aren\'t limited. Connected tools and the browser stay limited until this chat ends. So does loading launchd jobs.' };
    return null;
  } catch {
    return null;
  }
}
