// Which agy sessions wait for the user in a terminal. The log of a session does not say it: a command that asks for his
// permission and one that runs leave the same line there. agy's own list of its conversations does, up to a second later
// (1.6.4: has_waiting_steps, also of a subagent in its own row). That is an inner format of agy: where the file, the table or
// the column is missing, nothing is known. The list holds every conversation of the account with its title, so it is asked
// only for this one column, only for the sessions named, and only when agy wrote to it since.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import type { Account } from '../../shared/protocol.js';
import { geminiCliDir } from './gemini-common.js';

// What each list said last, by session, and how its files stood then.
const said = new Map<string, { sign: string; waits: Map<string, boolean> }>();

export function geminiWaitForUser(account: Pick<Account, 'configDir'>, realHome: string, sessionIds: readonly string[]): ReadonlySet<string> {
  const file = path.join(geminiCliDir(account, realHome), 'conversation_summaries.db');
  const [db, wal] = [file, `${file}-wal`].map(signOf);
  if (!db || !sessionIds.length) return new Set();
  const sign = `${db} ${wal}`;
  const last = said.get(file);
  const now = last?.sign === sign ? last : { sign, waits: new Map<string, boolean>() };
  const ask = sessionIds.filter((id) => !now.waits.has(id));
  if (ask.length) {
    let waiting = new Set<string>();
    try {
      waiting = read(file, !!wal, ask);
    } catch {
      // not known until agy writes there again
    }
    for (const id of ask) now.waits.set(id, waiting.has(id));
    said.set(file, now);
  }
  return new Set(sessionIds.filter((id) => now.waits.get(id)));
}

function signOf(file: string): string | null {
  try {
    const { ino, size, mtimeMs } = fs.statSync(file);
    return `${ino}:${size}:${mtimeMs}`;
  } catch {
    return null; // none there
  }
}

// Read only, and without a trace beside it: while no agy has the list open there is no -wal, and SQLite would make one.
function read(file: string, open: boolean, ids: readonly string[]): Set<string> {
  const url = pathToFileURL(file);
  if (!open) url.searchParams.set('immutable', '1');
  const db = new DatabaseSync(url, { readOnly: true });
  try {
    const rows = db.prepare(`SELECT conversation_id AS id FROM conversation_summaries WHERE conversation_id IN (${ids.map(() => '?').join()}) AND has_waiting_steps = 1`).all(...ids);
    return new Set(rows.map((r) => String(r.id)));
  } finally {
    db.close();
  }
}
