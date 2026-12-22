// The data as it was before a newer version of the app changed the form of its database: the way back to the older one. It
// lies beside the database, one copy for each form, and is deleted two weeks later.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, renameSync, rmSync, statSync, statfsSync, utimesSync } from 'node:fs';
import path from 'node:path';

const KEPT_MS = 14 * 24 * 60 * 60_000;
const COPY_MS = 8_000; // the app waits 15 s for its engine
const NAME = /^orchestrator-before-update-\d+\.(db|db\.part|accounts\.json)$/;

const copyOf = (dataDir: string, form: number): string => path.join(dataDir, `orchestrator-before-update-${form}.db`);
export const copyThere = (dataDir: string, form: number): string | null => (existsSync(copyOf(dataDir, form)) ? path.basename(copyOf(dataDir, form)) : null);

// What the user reads when he starts an older version again; `copy`: what that one can open. No single quote: it stands in SQL.
export const newerData = (copy: string | null): string =>
  'A newer version of Orchestrator has changed your data, so this one leaves it alone. Start the newer one again, in the folder of its code: git checkout main && git pull && npm install && npm run app.' +
  (copy ? ` Or go back to your data from before the update, if ${copy} is still there: docs/setup-and-accounts.md of the newer version says how.` : '');

// Its path. Throws when there is none, and says why. Nobody may write to the database meanwhile.
export function copyBefore(file: string, form: number): string {
  const dataDir = path.dirname(file);
  const copy = copyOf(dataDir, form);
  const part = `${copy}.part`;
  // The newest writes are in another file until they are moved, which cannot be while another program reads.
  if ((statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0) > 0) throw new Error('another program has the database open');
  const { bavail, bsize } = statfsSync(dataDir);
  if (bavail * bsize < 2 * statSync(file).size) throw new Error('too little room on the disk');
  try {
    // An older version may not know the accounts that are added later.
    const accounts = path.join(dataDir, 'accounts.json');
    const now = new Date(); // the copies have the time of what they are copies of
    if (existsSync(accounts)) {
      copyFileSync(accounts, copy.replace(/db$/, 'accounts.json'));
      utimesSync(copy.replace(/db$/, 'accounts.json'), now, now);
    }
    // -c: shares its blocks with the database, and takes no time and no room. Node's copyFile does not do that here. On a
    // volume that cannot, cp copies as usual.
    execFileSync('/bin/cp', ['-c', file, part], { stdio: 'ignore', timeout: COPY_MS });
    utimesSync(part, now, now);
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
