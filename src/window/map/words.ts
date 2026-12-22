// How wide a text is, and how many lines it takes in a box, as the browser breaks it: the map is laid out before it is drawn.
// The names of the fonts are those of look.css. Without a window (the tests) every sign is about as wide as another.
import type { Chat } from '../../shared/protocol';
import type { Model } from '../model';

const SANS = '-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif';
const FONTS = {
  title: { px: 17, css: `600 17px ${SANS}` }, // of an area
  name: { px: 14, css: `600 14px ${SANS}` },
  text: { px: 14, css: `400 14px ${SANS}` }, // the largest that a line under a name gets: see --small in map.css
  far: { px: 13, css: `400 13px ${SANS}` }, // from far: the lines, the name of an area and an account
  farTitle: { px: 15, css: `600 15px ${SANS}` },
  chip: { px: 12, css: `600 12px ${SANS}` },
  code: { px: 14, css: '400 14px "SF Mono",Menlo,Consolas,monospace' },
} as const;
export type Font = keyof typeof FONTS;

const MOST = 20_000; // texts to remember
const known = new Map<string, number>();
let pen: CanvasRenderingContext2D | null | undefined;

export function widthOf(text: string, font: Font): number {
  const key = `${font} ${text}`;
  const had = known.get(key);
  if (had !== undefined) return had;
  pen ??= typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  let w = text.length * FONTS[font].px * (font === 'code' ? 0.6 : 0.54);
  if (pen) {
    pen.font = FONTS[font].css;
    w = pen.measureText(text).width;
  }
  if (known.size > MOST) known.clear();
  known.set(key, w);
  return w;
}

// A line ends after a space or a hyphen; a word longer than a line is broken anywhere. Rather one too many, which stays empty,
// than one too few, which cuts the text.
export function linesIn(text: string, font: Font, width: number): number {
  let lines = 0;
  for (const part of text.split('\n')) {
    lines++;
    let used = 0;
    for (const word of part.match(/[^\s-]*-*\s*/g) ?? []) {
      const w = widthOf(word.trimEnd(), font) * 1.01;
      if (used && used + w > width) {
        lines++;
        used = 0;
      }
      const more = w > width ? Math.ceil(w / width) - 1 : 0;
      lines += more;
      used += w - more * width + widthOf(' ', font) * (word.length - word.trimEnd().length);
    }
  }
  return lines;
}

// Whose card it is, for who does not see the card around its buttons. Many chats are called Coder: with its task.
export const chatAt = (model: Model, c: Chat): string => [c.name, model.task(c.taskId)?.name].filter(Boolean).join(', ');
