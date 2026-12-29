// The app's words where a turn was cut, in one place: the engine writes them, and what reads a transcript knows them. The
// end of a turn of the app says it too (turn_end.cut); lines of session files and of older versions have only these.
import type { Chat, TranscriptEvent, TranscriptItem } from './protocol.js';

export type TurnCut = NonNullable<Extract<TranscriptItem, { type: 'turn_end' }>['cut']>;

export const INTERRUPTED_THERE = 'Interrupted in its terminal.'; // from the CLI's session file
export const INTERRUPTED_HERE = 'You interrupted it on its screen.';
export const ENDED_HERE = 'You ended it on its screen.';
export const OTHER_SESSION = 'You went to another session on its screen: what is above is not in its context any more.';
export const APP_QUIT = 'Stopped when the app quit; your last message may not have been handled.';
export const interruptedBy = (name: string, reason: string): string => `"${name}" interrupted this turn: ${reason}`;

// What Claude Code writes where the user pressed Esc, also as the result of a call that waited.
export const cutByUser = (text: string): boolean => text.startsWith('[Request interrupted by user');

// The result of a call that the user cancelled in the terminal: Claude Code's words, or agy's (1.6.4). Whether it had begun, neither says.
export const canceledCall = (item: { ok: boolean; text: string }): boolean => !item.ok && (cutByUser(item.text) || /^\s*Step was canceled\s*$/.test(item.text));

export function cutOf(note: string): TurnCut | null {
  if (note === APP_QUIT) return 'quit';
  if (note === ENDED_HERE) return 'stopped';
  return note === INTERRUPTED_THERE || note === INTERRUPTED_HERE || /^".*" interrupted this turn: /.test(note) ? 'interrupted' : null;
}

// Did he end the turn himself, with Esc or a No, or by closing its screen? Then it went as he wanted.
export const cutByHim = (note: string): boolean => [INTERRUPTED_THERE, INTERRUPTED_HERE, ENDED_HERE].includes(note);

// Did the quit of the app cut the last turn in these lines? Behind the note of that may stand the end of a command of the
// user, which is no part of the turn, and that nobody answered what the chat had asked: the engine closes it at its start.
const NO_PART = new Set<TranscriptItem['type']>(['shell', 'shell_end', 'permission_closed']);
export function cutByQuit(lines: readonly Pick<TranscriptEvent, 'item'>[]): boolean {
  const last = lines.findLast((e) => !NO_PART.has(e.item.type))?.item;
  return last?.type === 'note' && cutOf(last.text) === 'quit';
}

// He has opened a chat that the quit cut off, and it got no order and ended no turn since: it waits for him no more, and still never
// finished.
export const staysCutOff = (c: Pick<Chat, 'state'> & { words?: { cutAt?: string } }): boolean => c.state === 'idle' && !!c.words?.cutAt;
