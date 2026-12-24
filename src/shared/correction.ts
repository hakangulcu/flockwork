// What a chat gets when the user corrects words that it heard (tell_heard).
// The window shows it before he presses, made by the same functions: byUser is `said.from === 'user'` of the answer (WhoHeard).
import { othersWords } from './others.js';

const QUOTED = 300; // letters of the words it corrects

// The line in front, which names what he corrects. old: the whole sentence (HeardOf.text). The words stand there as a quote, so nothing in them is a
// wish of his, whoever wrote them. No name of who did: some of these chats may not hear of each other.
export function correctionLine(old: string, byUser: boolean): string {
  const line = old.replace(/\s+/g, ' ').trim();
  const quote = othersWords(line.length > QUOTED ? `${line.slice(0, QUOTED).replace(/[\uD800-\uDBFF]$/, '')}…` : line);
  return `This corrects ${byUser ? 'what I said before' : 'words that were not mine'}: "${quote}"`;
}

// All of the message: that line, an empty one, and what he wrote, whole.
export const correction = (old: string, byUser: boolean, text: string): string => `${correctionLine(old, byUser)}\n\n${text.trim()}`;

// What he wrote, out of such a message.
export const correctedTo = (message: string): string => message.slice(message.indexOf('\n\n') + 2);
