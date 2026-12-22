// Where it all stands: the scene and the sizes that were measured go in, places and drawn lines come out. The geometry is only
// asked when something changed that it works with: who is there, a size, a line, a place of the user. Pure.
import { draw } from '../geometry/lines';
import { settle, tidy } from '../geometry/places';
import type { Body, Drawing, Ground, Lead, Line, Pen, Places, Rect, Size, Spot, Talk } from '../geometry/types';
import { YOU, type Scene, type Tie } from './scene';

// The form of the map. A design may turn all of it with one word here.
export const FORM: Partial<Ground> & Partial<Pen> = { flow: 'right', gap: 36, spare: 20, clear: 10, apart: 8 };
const WORDS_AIR = 40; // px of line that shows on both sides of its words

export interface Laid {
  key: string; // of all that places depend on
  lineKey: string;
  places: Places;
  drawing: Drawing;
}
export type Sizes = ReadonlyMap<string, Size>; // of things and of the words of lines, by id
export type Own = Readonly<Record<string, Spot>>; // the user's own places

// What has no size yet is not there yet: it comes with the next call, when it was measured.
export function lay(scene: Scene, sizes: Sizes, own: Own, was: Laid | null, aspect: number, before: Places = was?.places ?? {}, anew = false): Laid {
  const bodies = scene.things.flatMap((t): Body[] => {
    const size = sizes.get(t.id);
    return size ? [{ id: t.id, ...size, ...(own[t.id] && { at: own[t.id]! }) }] : [];
  });
  const here = new Set(bodies.map((b) => b.id));
  const lines = drawnOf(scene.ties.filter((t) => here.has(t.from) && here.has(t.to))).flatMap((t): Line[] => {
    const words = sizes.get(t.id);
    return [{ id: t.id, kind: t.kind, from: t.from, to: t.to, ...(words?.w && { words }) }];
  });
  const key = JSON.stringify(bodies);
  let places = was?.places ?? {};
  if (anew || key !== was?.key) {
    const leads: Lead[] = [];
    const talks: Talk[] = [];
    for (const t of scene.ties) {
      const words = sizes.get(t.id)?.w;
      if (t.kind === 'leads') leads.push({ from: t.from, to: t.to });
      if (words) talks.push({ from: t.from, to: t.to, much: t.kind === 'talks' ? t.count : 0, room: words + WORDS_AIR });
    }
    const form = { ...FORM, aspect };
    places = keepSame(anew ? tidy(bodies, { leads, talks }, before, form).places : settle(bodies, { leads, talks }, before, form), was?.places);
  }
  const lineKey = JSON.stringify(lines);
  if (was && places === was.places && lineKey === was.lineKey) return was;
  // What stands in order again gets new lines; else each stays as it was as long as it can.
  const drawing = keepSame(draw(places, lines, anew ? {} : was?.drawing, FORM), was?.drawing);
  return { key, lineKey, places, drawing };
}

// More lines than one can follow, and than can be drawn while the hand waits (300 take seconds): his lines to chats where
// nothing goes on are left out first, then the oldest talks. Their places still follow from all of them.
const LINES = 90;
export function drawnOf(ties: readonly Tie[]): readonly Tie[] {
  if (ties.length <= LINES) return ties;
  const some = ties.filter((t) => t.from !== YOU || (t.kind === 'leads' && t.works));
  const old = some.flatMap((t) => (t.kind === 'talks' && !t.fresh ? [t] : [])).sort((a, b) => (a.at < b.at ? -1 : 1)).slice(0, Math.max(0, some.length - LINES));
  const out = new Set<Tie>(old);
  return some.filter((t) => !out.has(t));
}

// What did not move is the same object, and when nothing did, so is the whole.
function keepSame<T extends object>(now: Record<string, T>, was: Record<string, T> | undefined): Record<string, T> {
  if (!was) return now;
  let all = Object.keys(now).length === Object.keys(was).length;
  const out = Object.fromEntries(
    Object.entries(now).map(([id, x]) => {
      const o = was[id];
      if (o && JSON.stringify(o) === JSON.stringify(x)) return [id, o];
      all = false;
      return [id, x];
    }),
  );
  return all ? was : out;
}

/* ---------- sizes ---------- */

const GRID = 4;
const SLACK = 48;

// The size a thing gets for what was measured. It grows at once, and shrinks only when it is much too large: its lines do not
// go up and down with every word.
export function roomFor(size: Size, was: Size | undefined): Size {
  const [w, h] = [Math.ceil(size.w / GRID) * GRID, Math.ceil(size.h / GRID) * GRID];
  if (was && w <= was.w && h <= was.h && was.w - w < SLACK && was.h - h < SLACK) return was;
  return { w, h };
}

export function boxOf(pts: readonly (readonly [number, number])[]): Rect {
  const [xs, ys] = [pts.map((p) => p[0]), pts.map((p) => p[1])];
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, w: Math.max(1, Math.max(...xs) - x), h: Math.max(1, Math.max(...ys) - y) };
}
