// Words on a canvas: how wide they are, and where a line of them ends. What was once worked out is kept.
import { one, type Model } from './model';

const FAMILY = '-apple-system,"SF Pro Text",system-ui,sans-serif';
export const font = (size: number, weight = 400): string => `${weight} ${size}px ${FAMILY}`;
// The size a word gets in the map so that one can read it when the map is drawn smaller.
export const grown = (m: Model, size: number): number => (m.KF < 0.93 ? Math.max(size, Math.round((2 * (one(m, 'type-least') + 0.3)) / m.KF) / 2) : size);

// Where the letters of the cards would be smaller than this, in px of the window, a card says less (steps.ts), and so do the lines.
const LETTERS = 11.5;
export const farAt = (m: Model): number => LETTERS / grown(m, one(m, 'type-words')); // the size at which that is

const widths = new Map<string, number>();
const lines = new Map<string, string[]>();
const cleaned = new Map<string, string>();
export function forget(): void {
  widths.clear();
  lines.clear();
}

// scale: how small the map draws it. Small letters stand wider than large ones, so a word is measured as it will be drawn.
export function widthAt(m: Model, s: string, size: number, weight = 400, scale = 1): number {
  const f = font(Math.round(size * scale * 10) / 10, weight);
  const key = f + s;
  let w = widths.get(key);
  if (w === undefined) {
    if (widths.size > 20_000) widths.clear();
    widths.set(key, (w = m.measure(s, f)));
  }
  return w / scale;
}
export const width = (m: Model, s: string, size: number, weight = 400): number => widthAt(m, s, grown(m, size), weight, m.KF);
export const wrap = (m: Model, s: string, size: number, weight: number, room: number, most: number): string[] => wrapAt(m, s, grown(m, size), weight, room, most, m.KF);

const JOIN = '\u200b'; // a word that was cut goes on without a space
const lastEnd = (s: string) => Math.max(s.lastIndexOf('. '), s.lastIndexOf('? '), s.lastIndexOf('! '));

// At most so many lines. What does not fit ends after a whole sentence if one is long enough, else with "…".
export function wrapAt(m: Model, s: string, size: number, weight: number, room: number, most: number, scale = 1): string[] {
  const key = `${scale}|${size}|${weight}|${room}|${most}|${s}`;
  const had = lines.get(key);
  if (had) return had;
  const w = (x: string) => widthAt(m, x, size, weight, scale);
  const words: string[] = [];
  for (const x of s.replace(/\s+/g, ' ').trim().split(' ')) {
    if (w(x) <= room) {
      words.push(x);
      continue;
    }
    let part = '';
    for (const ch of x) {
      if (part && w(part + ch) > room) {
        words.push(part + JOIN);
        part = '';
      }
      part += ch;
    }
    words.push(part);
  }
  let out: string[] = [];
  let cur = '';
  for (const x of words) {
    const next = !cur ? x : cur.endsWith(JOIN) ? cur + x : `${cur} ${x}`;
    if (!cur || w(next) <= room) cur = next;
    else {
      out.push(cur);
      cur = x;
    }
  }
  if (cur) out.push(cur);
  if (out.length > most) {
    const all = out.slice(0, most).join(' ');
    const end = lastEnd(all);
    if (end > all.length * 0.45) out = wrapAt(m, all.slice(0, end + 1), size, weight, room, most, scale);
    else {
      let l = out[most - 1] ?? '';
      if (w(l) < room * 0.6)
        for (const ch of ` ${out[most] ?? ''}`) {
          if (w(`${l}${ch} …`) > room) break;
          l += ch;
        }
      l = l.replaceAll(JOIN, '');
      while (w(`${l} …`) > room && l.length > 1) l = l.slice(0, l.includes(' ') ? l.lastIndexOf(' ') : -1); // one long word: letter by letter
      out = [...out.slice(0, most - 1), `${l.replace(/[,;:.]$/, '')} …`];
    }
  }
  if (lines.size > 6000) lines.clear();
  lines.set(key, out);
  return out;
}

// So much of it as has room in one line, with "…". A word is cut only where it stands alone.
export function cut(m: Model, s: string, size: number, weight: number, room: number): string {
  if (widthAt(m, s, size, weight) <= room) return s;
  let l = s;
  while (l.includes(' ')) {
    l = l.slice(0, l.lastIndexOf(' ')).trimEnd();
    if (widthAt(m, `${l} …`, size, weight) <= room) return `${l.replace(/[\s,;:.·–-]+$/, '')} …`;
  }
  while (l.length > 1 && widthAt(m, `${l}…`, size, weight) > room) l = l.slice(0, -1);
  return `${l}…`;
}
// In at most so many lines, that break only between words. It ends after a whole sentence if that is a good part of them, else with "…".
export function linesAt(m: Model, s: string, size: number, weight: number, room: number, most: number): string[] {
  const key = `by words|${size}|${weight}|${room}|${most}|${s}`;
  const had = lines.get(key);
  if (had) return had;
  const all: string[] = [];
  for (const x of s.trim().split(/\s+/)) {
    const next = all.length ? `${all.at(-1)} ${x}` : '';
    if (next && widthAt(m, next, size, weight) <= room) all[all.length - 1] = next;
    else all.push(cut(m, x, size, weight, room));
  }
  let out = all;
  if (all.length > most) {
    const said = all.slice(0, most).join(' ');
    const end = lastEnd(`${said} `);
    out = end > said.length * 0.45 ? linesAt(m, said.slice(0, end + 1), size, weight, room, most) : [...all.slice(0, most - 1), cut(m, all.slice(most - 1).join(' '), size, weight, room)];
  }
  if (lines.size > 6000) lines.clear();
  lines.set(key, out);
  return out;
}

// The first of these lines, and the last of them says that more follows.
export function firstOf(m: Model, all: readonly string[], most: number, size: number, weight: number, room: number): string[] {
  if (all.length <= most) return [...all];
  let l = `${all[most - 1]} ${all[most]}`.replaceAll(`${JOIN} `, '').replace(/\s*…$/, '');
  while (width(m, `${l} …`, size, weight) > room && l.length > 1) l = l.slice(0, l.includes(' ') ? l.lastIndexOf(' ') : -1);
  return [...all.slice(0, most - 1), `${l.replace(/[.,:;]$/, '')} …`];
}

// A text of a chat without its links, headings, code and lists: what one says aloud of it.
export function clean(text: string): string {
  let s = cleaned.get(text);
  if (s === undefined) {
    if (cleaned.size > 2000) cleaned.clear();
    cleaned.set(text, (s = cleanOf(text)));
  }
  return s;
}
function cleanOf(text: string): string {
  let s = text
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/^\s*(#{1,6}\s.*|\|.*|[-=*_]{3,})$/gm, ' ')
    .replace(/!?\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*`]|^\s*>\s?/gm, '')
    .replace(/\n\s*(?:[-•+]|\d+[.)])\s+/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();
  for (const list of [/\s*[^.!?]*:\s+-\s.*$/, /\s*[^.!?]*\s1\.\s.*$/]) {
    const n = s.replace(list, '');
    if (n.length > 30) s = n;
  }
  s = s.replace(/^-\s+/, '').replace(/([.!?])\s-\s/g, '$1 ').replace(/\s-\s(?=\p{Lu})/gu, '. ');
  if (/(…|\.\.\.)$/.test(s)) {
    const end = lastEnd(s);
    if (end > s.length * 0.35) s = s.slice(0, end + 1);
  }
  return s;
}
