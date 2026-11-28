#!/usr/bin/env node
// Copyright 2026 Potrero Ventures LLC
// SPDX-License-Identifier: Apache-2.0
// Research: who to research, saving profiles, and the collection prompt.
import { run, need } from '../../../lib/args.mjs';
import { readJson, writeText } from '../../../lib/jsonio.mjs';
import { companyFromSlug } from '../../../lib/normalize.mjs';
import { loadEvent, contextFor } from '../../../lib/event.mjs';
import { parseSegments } from '../../event-context/scripts/context-check.mjs';
import { writeProfile } from './profiles.mjs';
import { collectPrompt } from './collect-prompt.mjs';
import { writeCompanyBrief, recentBriefElsewhere, resultFromMeta } from './companies.mjs';
import { stampRun } from '../../../lib/runlock.mjs';
import { plan, companyPlan, knownAbout } from './plans.mjs';

function save(opts) {
  need(opts, 'event', 'id', 'json');
  const { paths } = loadEvent(opts.event);
  const store = readJson(paths.contacts);
  const c = store.contacts.find((x) => x.id === opts.id);
  if (!c) throw new Error(`${opts.id} isn't in this event.`);
  let result;
  const raw = String(opts.json)
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/, '');
  try {
    result = JSON.parse(raw);
  } catch {
    throw new Error('The researcher reply wasn\'t JSON like {"claims":[{"text":"…","url":"https://…"}]}.');
  }
  return { id: c.id, ...writeProfile(paths.dir, c, result) };
}

function prompt(opts) {
  need(opts, 'event');
  const { event, settings, paths } = loadEvent(opts.event);
  const segments = parseSegments(contextFor(settings, event).whoToMeet || '').map((s) => ({ name: s.name, who: s.who }));
  const mustMeet = String(opts['must-meet'] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const text = collectPrompt({ event, listUrl: opts.url || event.list_url || null, segments, mustMeet, savePath: paths.attendees });
  writeText(paths.collectPrompt, text);
  // --now: floorboss reads the list in the user's browser in this run, so the run lock limits the browser too.
  if (opts.now) stampRun({ browser: true });
  return {
    prompt_file: paths.collectPrompt,
    save_path: paths.attendees,
    reminder: "Check the event's and the platform's terms before collecting or using a list."
  };
}

function saveCompany(opts) {
  const { paths, settings, event } = loadEvent(opts.event);
  if (opts['company-slug'] && !opts.company)
    opts.company = companyFromSlug(
      (readJson(paths.contacts, { contacts: [] }).contacts || []).map((x) => x.company),
      opts['company-slug']
    );
  need(opts, 'event', 'company', 'json');
  let result;
  const raw = String(opts.json)
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/, '');
  try {
    result = JSON.parse(raw);
  } catch {
    throw new Error(
      'The company brief wasn\'t JSON like {"sells","relation_to_us","existing_vendors","what_they_would_want","do_not_tell_them","sources":[…]}.'
    );
  }
  return writeCompanyBrief(paths.dir, String(opts.company), result, knownAbout(paths, settings, event, opts.company));
}

// skip-companies: the user chose no company research: every shortlisted company without a brief (or only
// those in --companies '["Acme"]') gets one that says it wasn't researched, so drafts say nothing about it.
function skipCompanies(opts) {
  need(opts, 'event');
  const p = companyPlan(opts);
  const { paths, settings, event } = loadEvent(opts.event);
  const only = opts.companies ? new Set(JSON.parse(opts.companies).map((x) => String(x).toLowerCase())) : null;
  if (only) p.to_brief = p.to_brief.filter((co) => only.has(String(co).toLowerCase()));
  // Researched for another event in the last two weeks: "skip" uses that research (written again with this
  // event's CRM), rather than a brief that says nothing.
  const reused = [];
  for (const company of p.to_brief) {
    const earlier = event.mock ? null : recentBriefElsewhere(paths.dir, company);
    const r = earlier ? writeCompanyBrief(paths.dir, company, resultFromMeta(earlier.meta), knownAbout(paths, settings, event, company)) : null;
    if (r?.saved) {
      reused.push({ company, from: earlier.event, days_ago: earlier.days_ago });
      continue;
    }
    writeCompanyBrief(
      paths.dir,
      company,
      { nothing_found: true, skipped: true, searched: ['not searched: you chose to skip company research'] },
      knownAbout(paths, settings, event, company)
    );
  }
  return { skipped: p.to_brief.length, companies: p.to_brief, ...(reused.length ? { reused_research: reused } : {}) };
}

run({ plan, save, prompt, 'company-plan': companyPlan, 'save-company': saveCompany, 'skip-companies': skipCompanies });
