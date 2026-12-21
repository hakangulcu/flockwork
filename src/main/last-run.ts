// How the last run of the app ended. A file in the data folder is there while the app runs, and goes when the app ends in
// order; its time is the last sign of life. One that is still there at a start: the last run ended without closing.
import { rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { appError } from '../shared/clean.js';
import { stamp } from './log.js';

const SIGN_MS = 60_000;

export interface Run {
  notice: string | null; // for the window: that the last run ended without closing, and when
  end(why: string): void; // writes the last line of this run
}

function noticeOf(at: Date): string {
  const day = at.toDateString() === new Date().toDateString() ? '' : ` on ${at.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}`;
  return `Orchestrator ended without closing${day} at about ${at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.`;
}

// Only for the one app of a data folder: a second start must not come here.
export function startRun(dataDir: string, log: (line: string) => void): Run {
  const file = path.join(dataDir, 'app-running');
  let timer: ReturnType<typeof setInterval> | undefined;
  const attempt = <T>(what: () => T): T | undefined => {
    try {
      return what();
    } catch (e) {
      clearInterval(timer);
      log(`the next start may not know how this run ended: ${appError(e)}`);
      return undefined;
    }
  };
  const sign = () => utimesSync(file, new Date(), new Date());

  const last = attempt(() => statSync(file, { throwIfNoEntry: false })?.mtime);
  if (last) log(`the last run ended without closing: it last gave a sign at ${stamp(last)}`);
  attempt(() => {
    writeFileSync(file, '');
    sign();
    timer = setInterval(() => attempt(sign), SIGN_MS);
  });
  return {
    notice: last ? noticeOf(last) : null,
    end: (why) => {
      clearInterval(timer);
      attempt(() => rmSync(file, { force: true }));
      log(`app ended: ${why}`);
    },
  };
}
