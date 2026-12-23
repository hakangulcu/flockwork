// Letters as people type them, and texts cut to a length. Every search and filter folds its letters here, and every text that
// is cut before a CLI or a chat gets it is cut here.

const FOLDS = new Map([['ı', 'i'], ['İ', 'i'], ['\n', ' '], ['’', "'"]]);

// "İzmir", "IŞIK" and "Çalışma" as "izmir", "isik" and "calisma": small letters, without their dots, tails and accents, so that
// Turkish and English find each other. A letter that comes as two signs (file names of macOS) is one first; after that each
// character stays one, so a place in the folded text is the same place in a composed one.
export const fold = (text: string): string =>
  text
    .normalize('NFC')
    .replace(/[\n’\u0080-\u024f\u1e00-\u1eff]/g, (c) => {
      let f = FOLDS.get(c);
      if (!f) FOLDS.set(c, (f = c.normalize('NFD')[0]!));
      return f;
    })
    .toLowerCase();

// What a filter lets through: the texts that hold every word typed. Null when nothing is typed.
export function holds(typed: string): ((text: string) => boolean) | null {
  const words = fold(typed).split(/\s+/).filter(Boolean);
  return words.length
    ? (text) => {
        const low = fold(text);
        return words.every((w) => low.includes(w));
      }
    : null;
}

const signs = new Intl.Segmenter();

// The first `max` characters of a text, or a few less: never a half emoji (an API refuses a chat that holds one), nor a letter
// without its accent.
export function cutTo(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 0) return '';
  if (text.charCodeAt(max - 1) < 0x300 && text.charCodeAt(max) < 0x300) return text.slice(0, max);
  const from = Math.max(0, max - 64);
  const sign = signs.segment(text.slice(from, max + 64)).containing(max - from)!;
  if (sign.index) return text.slice(0, from + sign.index);
  return text.slice(0, max).replace(/[\ud800-\udbff]$/, ''); // one sign without an end
}

// A text for a CLI: half an emoji in it, wherever it was cut, becomes the sign for an unknown character.
export const whole = (text: string): string => (text as unknown as { toWellFormed(): string }).toWellFormed(); // the types of ES2023 lack it
export const wholeJson = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => (typeof v === 'string' ? whole(v) : v));

// "Coder, Reviewer and Price rounding"; of more than three the first three, "and 2 more".
export function named(names: readonly string[]): string {
  const shown = names.length > 3 ? [...names.slice(0, 3), `${names.length - 3} more`] : names;
  return shown.length < 2 ? (shown[0] ?? '') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}
