// The words for what the app saw go wrong in a chat (Chat.watched): one short fact each.
import type { IsoTime, Watched } from './protocol.js';

export function watchedWords({ kind, how, what, times, since }: Watched, clock: (at: IsoTime) => string): string {
  switch (kind) {
    case 'again':
      return `“${what}” failed ${times} times in a row`;
    case 'long':
      return `A command runs since ${clock(since)}: ${what}`;
    case 'red':
      return `Ended while “${what}” was red`;
    case 'lost':
      return what ? `Agent “${what}” ended without a report` : 'An agent ended without a report';
    default:
      return `${{ skip: 'A test was switched off', deleted: 'A test file was deleted', unchecked: '--no-verify was used', forced: 'A push with force' }[how!]}: ${what}`;
  }
}
