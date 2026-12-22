// The map of all projects: a card for every task or chat, a band for each project. Pure.
import type { Rect } from './layout';
import type { Scene } from './lines';

const EDGE = 40;
const GAP = 24;
const PAD = 20;
const HEAD_H = 24;
const G = 16;
const innerOf = (w: number) => w - 2 * PAD;
const headOf = (a: Rect): Rect => ({ x: a.x + PAD, y: a.y, w: a.w - 2 * PAD, h: PAD + HEAD_H });
const FAR_W = 290;
const FAR_H = 68;

export interface FarItem {
  key: string;
  quiet: boolean; // its area is quiet: shown only when the user asks
  rests?: boolean; // a chat in which nothing goes on: shown beside others, and gives its place away
}
export interface FarBand {
  key: string;
  all: boolean; // the user wants to see the quiet ones too
  loose: boolean; // no tasks
  areas: FarItem[];
  chats: FarItem[]; // the same as chats, the most pressing first; an area without any stands for itself
}
export type FarShown = Record<string, { chats: boolean; keys: string[]; hidden: string[] }>; // keys: '' is a free place
export interface FarBoard {
  bands: (Rect & { key: string; hidden: string[]; more: boolean })[]; // more: of its chats some show
  cards: Record<string, Rect>;
  w: number;
  h: number;
  shown: FarShown; // for the next layout
}

// Every project a band: with a card for each task, or, where these leave room, for each chat, in two rows at most. As on the
// map of one project, an event moves no card and no other band; only what comes in anew may push down what stands below.
export function placeFar(bands: readonly FarBand[], width: number, was?: FarShown, hold = false): FarBoard {
  const w = Math.max(width - 2 * EDGE, 320);
  const n = Math.max(1, Math.floor((innerOf(w) + G) / (FAR_W + G)));
  const cw = (innerOf(w) + G) / n - G;
  const out: FarBoard = { bands: [], cards: {}, w, h: 0, shown: {} };
  let y = 0;
  for (const b of bands) {
    const kept = hold ? was?.[b.key] : undefined;
    const chats = kept ? kept.chats : b.loose || (b.areas.filter((c) => !c.quiet).length || b.areas.length) <= n;
    const items = new Map((chats ? b.chats : b.areas).map((c) => [c.key, c]));
    const keys = (kept?.keys ?? []).map((k) => (items.has(k) ? k : ''));
    const had = new Set(keys);
    const known = new Set(kept && [...kept.keys, ...kept.hidden]);
    const most = b.all || !chats ? Infinity : 2 * n;
    const full = b.all ? Infinity : keys.length ? Math.ceil(keys.length / n) * n : chats ? most : n;
    for (const c of items.values()) {
      if (had.has(c.key) || (c.quiet && !b.all)) continue;
      let at = keys.includes('') ? keys.indexOf('') : keys.length;
      const starts = at === keys.length && at > 0 && at % n === 0; // a row
      if (at >= (known.has(c.key) ? full : most) || (starts && c.rests && !b.all)) at = c.rests ? -1 : keys.findIndex((k) => items.get(k)?.rests || items.get(k)?.quiet);
      if (at >= 0) keys[at] = c.key;
    }
    keys.forEach((k, i) => k && (out.cards[k] = { x: PAD + (i % n) * (cw + G), y: y + PAD + HEAD_H + G + Math.floor(i / n) * (FAR_H + G), w: cw, h: FAR_H }));
    const h = PAD + HEAD_H + Math.ceil(keys.length / n) * (G + FAR_H) + PAD;
    const shown = new Set(keys);
    const hidden = [...items.keys()].filter((k) => !shown.has(k));
    out.bands.push({ key: b.key, x: 0, y, w, h, hidden, more: chats && hidden.length < items.size });
    out.shown[b.key] = { chats, keys, hidden };
    y += h + GAP;
  }
  out.h = Math.max(0, y - GAP);
  return out;
}

export function farScene(b: FarBoard): Scene {
  // Between the title of a project with its counts and the button at the end there is room for a line.
  const heads = b.bands.map(headOf).flatMap((r) => [{ ...r, w: r.w / 2 }, { ...r, x: r.x + r.w - 88, w: 88 }]);
  return { cards: b.cards, solids: [...Object.values(b.cards), ...heads], lines: [], borders: [], world: { x: 0, y: 0, w: b.w, h: b.h } };
}
