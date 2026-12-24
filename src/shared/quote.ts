// Are these the same words? For a quote of what a chat wrote, which goes from place to place: the signs of Markdown, white space, a `\`
// before a sign (others.ts sets one before an `@`) and the `> ` before the lines of a quote do not count.

// at: where each letter that is left stood.
export function flat(text: string): { text: string; at: number[] } {
  let out = '';
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const space = /\s/.test(c);
    if (c === '*' || c === '`' || c === '\\' || (space && (!out || out.endsWith(' ')))) continue;
    out += space ? ' ' : c;
    at.push(i);
  }
  return { text: out, at };
}
const words = (text: string): string => flat(text.replace(/^[^\S\n]*>[^\S\n]?/gm, '')).text.trim();

export const holdsQuote = (text: string, quote: string): boolean => words(text).includes(words(quote));
export const sameQuote = (a: string, b: string): boolean => holdsQuote(a, b) || holdsQuote(b, a);
