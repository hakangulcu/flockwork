// The database as it was before a newer version of the app changed its form: the way back to the older one. It lies beside
// the database, one file for each form, and is deleted two weeks later.
import { execFileSync } from 'node:child_process';
import { readdirSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

const KEPT_MS = 14 * 24 * 60 * 60_000;
const NAME = /^orchestrator-before-update-\d+\.db(\.part)?$/;

// Its path. Throws when it cannot be made: the disk is full, for example.
export function copyBefore(db: DatabaseSync, file: string, form: number): string {
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); // all of it into the one file
  const copy = path.join(path.dirname(file), `orchestrator-before-update-${form}.db`);
  const part = `${copy}.part`;
  try {
    // -c: shares its blocks with the database, so that it takes no time and no room. Node's copyFile does not do that here.
    execFileSync('/bin/cp', ['-c', file, part], { stdio: ['ignore', 'ignore', 'pipe'] });
    const now = new Date();
    utimesSync(part, now, now); // it has the time of the database
    renameSync(part, copy);
  } catch (err) {
    rmSync(part, { force: true });
    throw err;
  }
  return copy;
}

export function dropOldCopies(dataDir: string, now = Date.now()): void {
  for (const name of readdirSync(dataDir)) {
    const copy = path.join(dataDir, name);
    if (NAME.test(name) && now - statSync(copy).mtimeMs > KEPT_MS) rmSync(copy, { force: true });
  }
}
