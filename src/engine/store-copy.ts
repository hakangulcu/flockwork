// The database as it was before a newer version of the app changed its form: the way back to the older one. It lies beside
// the database, one file for each form, and is deleted two weeks later.
import { execFileSync } from 'node:child_process';
import { readdirSync, renameSync, rmSync, statSync, statfsSync, utimesSync } from 'node:fs';
import path from 'node:path';

const KEPT_MS = 14 * 24 * 60 * 60_000;
const COPY_MS = 8_000; // the app waits 15 s for its engine
const NAME = /^orchestrator-before-update-\d+\.db(\.part)?$/;

export const copyName = (form: number): string => `orchestrator-before-update-${form}.db`;

// What the user reads when he starts an older version again; `copy` is what that one could open. Without a single quote: it
// also stands in SQL.
export const newerData = (copy: string | null): string =>
  'A newer version of Orchestrator has changed your data, so this one leaves it alone. Start the newer one again ("git pull && npm install && npm run app").' +
  (copy ? ` Or go back to the day of the update, without what came after it: quit the app, move all files that begin with orchestrator.db out of its data folder (~/Library/Application Support/Orchestrator), and rename ${copy} there to orchestrator.db. That copy is kept for 14 days.` : '');

// Its path. Throws when there is none, and says why.
export function copyBefore(file: string, form: number): string {
  const copy = path.join(path.dirname(file), copyName(form));
  const part = `${copy}.part`;
  const { bavail, bsize } = statfsSync(path.dirname(file));
  if (bavail * bsize < 2 * statSync(file).size) throw new Error('too little room on the disk');
  try {
    // -c: shares its blocks with the database, and takes no time and no room. Node's copyFile does not do that here. On a
    // volume that cannot, cp copies as usual.
    execFileSync('/bin/cp', ['-c', file, part], { stdio: 'ignore', timeout: COPY_MS });
    const now = new Date();
    utimesSync(part, now, now); // it has the time of the database
    renameSync(part, copy);
  } catch {
    rmSync(part, { force: true });
    throw new Error('it could not be written');
  }
  return copy;
}

export function dropOldCopies(dataDir: string, now = Date.now()): void {
  for (const name of readdirSync(dataDir)) {
    if (!NAME.test(name)) continue;
    try {
      const copy = path.join(dataDir, name);
      if (now - statSync(copy).mtimeMs > KEPT_MS) rmSync(copy);
    } catch {
      // it goes at another start
    }
  }
}
