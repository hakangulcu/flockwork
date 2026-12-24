// What a chat gets when the user corrects words that it heard (tell_heard).
import { othersWords } from './others.js';

const QUOTED = 300; // letters of the words it corrects

// What he wrote, whole, with one line in front that names what it corrects. The words stand there as a quote, so nothing in them is a
// wish of his, whoever wrote them. No name of who did: some of these chats may not hear of each other.
export function correction(old: string, byUser: boolean, text: string): string {
  const line = old.replace(/\s+/g, ' ').trim();
  const quote = othersWords(line.length > QUOTED ? `${line.slice(0, QUOTED).replace(/[\uD800-\uDBFF]$/, '')}…` : line);
  return `This corrects ${byUser ? 'what I said before' : 'words that were not mine'}: "${quote}"\n\n${text.trim()}`;
}
