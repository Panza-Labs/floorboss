// Copyright 2026 Potrero Ventures LLC
// SPDX-License-Identifier: Apache-2.0
// Small file helpers: atomic JSON writes (tmp + rename) with private permissions.
import {
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
  openSync,
  fsyncSync,
  closeSync,
  statSync,
  lstatSync,
  readSync,
  writeSync,
  unlinkSync,
  constants
} from 'node:fs';
import { dirname } from 'node:path';
import { ensureDir, hardLinkRefusal, linkRefusal, readChecked } from './paths.mjs';

export function readJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  return parseJson(readChecked(path, 64 * 1024 * 1024), path);
}

// JSON.parse, with an error that says where the text went wrong and never quotes it (the engine's own message
// quotes the start of the file: a key read by mistake would be printed).
export function parseJson(text, name) {
  try {
    return JSON.parse(text);
  } catch (err) {
    const at = /position (\d+)/.exec(String(err?.message || ''));
    throw new Error(`${name} is not valid JSON${at ? ` (at character ${at[1]})` : ''}. Fix or remove it; floorboss won't guess.`);
  }
}

export function writeJson(path, value) {
  writeText(path, JSON.stringify(value, null, 2) + '\n');
}

// Never through a link: one in the data folder anywhere on the way (the leaf or a folder), or one elsewhere
// that leads to keys or shell config (a script's own append followed a symlinked ledger out of the data folder).
export function refuseLinks(path) {
  const why = linkRefusal(path);
  if (why) throw new Error(why);
}

// The files this process wrote (settings, an event's file, its inputs): when a command ends, the outbox page of an
// event they may change is rebuilt (lib/args.mjs run).
const filesWritten = new Set();
export const writtenFiles = () => [...filesWritten];
// How many writes and appends this process has made: a reading taken before a write is never used after it.
let writes = 0;
export const writeCount = () => writes;

// text: a string or a Buffer (a copied list may be a spreadsheet).
export function writeText(path, text) {
  ensureDir(dirname(path));
  refuseLinks(path);
  const tmp = `${path}.tmp-${process.pid}`;
  // Created new (O_EXCL), so a link planted under the temporary name is never written through.
  try {
    unlinkSync(tmp);
  } catch {
    /* none left from a crash */
  }
  writes++;
  writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
  renameSync(tmp, path);
  filesWritten.add(path);
}

// Append one line and fsync, so a crash right after can't lose it.
export function appendLine(path, line) {
  writes++;
  ensureDir(dirname(path));
  // An append goes into the file's contents, whatever its other names: never into one with a second name.
  {
    const why = hardLinkRefusal(path);
    if (why) throw new Error(why);
  }
  refuseLinks(path);
  // Only ever a plain file: a pipe or a device under the name would hold the open, or the write, for ever.
  {
    let st = null;
    try {
      st = lstatSync(path);
    } catch {
      st = null;
    }
    if (st && !st.isFile()) throw new Error(`${path} isn't a plain file, so floorboss doesn't write to it.`);
  }
  // A crash mid-write can leave the last line without its newline: start on a fresh line, so this entry
  // isn't glued onto the broken one and lost with it.
  let lead = '';
  if (existsSync(path) && statSync(path).size > 0) {
    const fd0 = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK || 0) | (constants.O_NOFOLLOW || 0));
    try {
      const b = Buffer.alloc(1);
      readSync(fd0, b, 0, 1, statSync(path).size - 1);
      if (b[0] !== 0x0a) lead = '\n';
    } finally {
      closeSync(fd0);
    }
  }
  // O_NOFOLLOW: a link at the leaf (planted after the check) is refused by the open itself.
  const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0), 0o600);
  try {
    writeSync(fd, lead + (line.endsWith('\n') ? line : line + '\n'));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
