// What goes to the implementer when the user gives it something of a pull request, in the words that the user reads before.
import type { PullCheck, PullComment } from './protocol.js';

export const GIVE_MAX = 50_000; // letters that others wrote, in one message

export const giveWords = (checks: boolean, comments: boolean): string =>
  [checks && 'Read the log of each failed check and mend what is wrong.', comments && 'Look at each comment and change what is right in it.', 'Commit it, and tell me what you changed and what you left as it is.'].filter(Boolean).join(' ');

export const lettersOf = (checks: readonly PullCheck[], comments: readonly PullComment[]): number =>
  [...checks.map((c) => c.name), ...comments.flatMap((c) => c.said.map((s) => s.text))].reduce((n, text) => n + text.length, 0);

export const HOW: Record<PullCheck['how'], string> = { failed: 'failed', late: 'ran out of time', 'not started': 'did not start' };

// A comment by its words alone, wherever it stands by now: what the user gave stays given when a push moves its line.
export const wordsKey = (key: string): string => key.slice(0, key.lastIndexOf(':'));

// Where a comment stands.
export const placeOf = ({ file, line, outdated }: PullComment): string => (file === null ? 'on the whole pull request' : `${file}${line === null ? '' : `, line ${line}`}${outdated ? ' of an older version' : ''}`);
