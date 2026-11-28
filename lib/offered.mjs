// Copyright 2026 Potrero Ventures LLC
// SPDX-License-Identifier: Apache-2.0
// The offered answers of the questions whose yes is strict (flow savers/helpers.mjs strictYes): the ask shows these
// and the saver takes the first as the one offered yes, from the same constant, so the two can't drift apart.
// Codex "Should floorboss send your approved emails from your Gmail…?" (onboarding-tree sending, hand-send).
export const SENDING_GMAIL_OPTIONS = Object.freeze(['yes, send them from my Gmail', "no, I'll send them myself"]);
// "Should floorboss read <mailbox> for replies and bounces…?" (onboarding-tree mailbox_replies).
export const MAILBOX_REPLIES_OPTIONS = Object.freeze(['yes, read replies and bounces (recommended)', "no, I'll say who replied"]);
// "Send this event's approved emails … too, like last time?" (flow steps/approval.mjs autosend_again).
export const AUTOSEND_AGAIN_OPTIONS = Object.freeze(['yes, like last time', 'no, not for this event']);
// Claude Code "How should your follow-ups go?" with auto-send offered (onboarding-tree followups_mode): the three picks,
// each with its lead phrase. A pick is the whole option, its label (the text before ": "), or the lead phrase alone
// (flow savers/helpers.mjs pickOf); nothing else is one.
export const FOLLOWUPS_PICKS = Object.freeze([
  Object.freeze({
    pick: 'auto',
    lead: 'Automatically',
    option: 'Automatically, even with your laptop closed (recommended): floorboss sends each first email from here, and Claude Code asks you before each one. Each follow-up waits in your Gmail drafts, and a daily routine in your Claude account sends it on its day, unless they reply or it bounces. If someone books or says stop, floorboss has you delete their drafts the next time you open it.'
  }),
  Object.freeze({
    pick: 'drafts',
    lead: 'In my Gmail drafts',
    option: "In my Gmail drafts: floorboss sends nothing. Each first email goes into your Gmail drafts, each follow-up goes in after you've sent the first email, the next time you open floorboss, and you press Send."
  }),
  Object.freeze({
    pick: 'self',
    lead: "I'll send them myself",
    option: "I'll send them myself: floorboss sends nothing and shows each one on its day when you open it."
  })
]);
