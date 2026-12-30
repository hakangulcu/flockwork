// Are these the same words? For a quote of what a chat wrote, which goes from place to place: the signs of Markdown, white space, a `\`
// before a sign (others.ts sets one before an `@`) and the `> ` before the lines of a quote do not count.
import { chatsWords } from './others.js';

// at: where each letter that is left stood.
export function flat(text: string): { text: string; at: number[] } {
  let out = '';
  const at: number[] = [];
  let gap = true; // a space ends it, or nothing is there yet
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const space = /\s/.test(c);
    if (c === '*' || c === '`' || c === '\\' || (space && gap)) continue;
    gap = space;
    out += space ? ' ' : c;
    at.push(i);
  }
  return { text: out, at };
}
export const words = (text: string): string => flat(text.replace(/^[^\S\n]*>[^\S\n]?/gm, '')).text.trim();

export const holdsQuote = (text: string, quote: string): boolean => words(text).includes(words(quote));
// The same for a message of the user in which the window put the quote: there it stands as chatsWords writes it, so a colour code is spelled
// out.
export const sentQuote = (text: string, quote: string): boolean => holdsQuote(text, quote) || holdsQuote(text, chatsWords(quote));
export const sameQuote = (a: string, b: string): boolean => holdsQuote(a, b) || holdsQuote(b, a);
