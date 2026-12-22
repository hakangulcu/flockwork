// A place for the words of each line: on it, over no body, no other words and no other line.
import type { Drawn, Line, Pt, Rect, Size, Words } from './types';

const STEP = 12; // px: places down a line that are tried
const MOST = 48; // of them on one leg
const TURN = 30; // words on a bend hide where the line goes

interface Place extends Words {
  cost: number;
}

const over = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const legsOf = (pts: readonly Pt[]): Rect[] => pts.slice(1).map((q, i) => {
  const p = pts[i]!;
  return { x: Math.min(p[0], q[0]), y: Math.min(p[1], q[1]), w: Math.abs(q[0] - p[0]), h: Math.abs(q[1] - p[1]) };
});

// `lines`: the first ones get the best places. `was`: the words that were there; they stay where nothing came in their way.
export function placeWords(lines: readonly Line[], ways: ReadonlyMap<string, Pt[]>, bodies: readonly Rect[], was: Readonly<Record<string, Drawn>>, air: number, least: number): Map<string, Words> {
  const grow = (r: Rect): Rect => ({ x: r.x - air, y: r.y - air, w: r.w + 2 * air, h: r.h + 2 * air });
  const solid = bodies.map(grow);
  const legs = new Map([...ways].map(([id, pts]) => [id, legsOf(pts)] as const));
  const drawn = [...legs].flatMap(([id, rs]) => rs.map((r) => ({ id, r: grow(r) })));
  const out = new Map<string, Words>();
  const free = (id: string, r: Rect) => !solid.some((o) => over(r, o)) && !drawn.some((o) => o.id !== id && over(r, o.r));
  const rest: Line[] = [];
  const short = new Map<string, Words>(); // these move only where they get all the room they need
  for (const l of lines) {
    const pts = ways.get(l.id);
    if (!pts || !l.words) continue;
    const old = was[l.id];
    const w = old?.words;
    if (!w || w.h !== l.words.h || !same(old!.pts, pts) || !free(l.id, w)) rest.push(l);
    else if (w.w === l.words.w) {
      out.set(l.id, w);
      solid.push(grow(w));
    } else {
      rest.push(l);
      short.set(l.id, w);
    }
  }
  for (const l of rest) {
    const place = best(legs.get(l.id)!, l.words!, [...solid, ...drawn.flatMap((o) => (o.id === l.id ? [] : [o.r]))], least);
    if (!place) continue;
    const old = short.get(l.id);
    const { x, y, w, h, whole } = !place.whole && old && old.w <= l.words!.w && free(l.id, old) ? { ...old, whole: false } : place;
    out.set(l.id, { x, y, w, h, whole });
    solid.push(grow({ x, y, w, h }));
  }
  return out;
}

const same = (a: readonly Pt[], b: readonly Pt[]) => a.length === b.length && a.every((p, i) => p[0] === b[i]![0] && p[1] === b[i]![1]);

// As near to the middle of the line as it goes. When the words have no room anywhere: the widest place there is.
function best(legs: readonly Rect[], { w, h }: Size, solid: readonly Rect[], least: number): Place | null {
  const half = legs.reduce((sum, l) => sum + l.w + l.h, 0) / 2;
  let whole: Place | null = null;
  let widest: Place | null = null;
  const take = (l: number, r: number, y: number, at: number, far: number) => {
    const room = Math.floor(r - l);
    const wide = Math.min(w, room);
    if (wide < least && wide < w) return;
    const x = Math.round(Math.min(r - wide, Math.max(l, at - wide / 2)));
    const place = { x, y, w: wide, h, whole: wide === w, cost: far + Math.abs(x + wide / 2 - at) };
    if (place.whole) {
      if (!whole || place.cost < whole.cost) whole = place;
    } else if (!widest || wide > widest.w || (wide === widest.w && place.cost < widest.cost)) widest = place;
  };
  let gone = 0;
  for (const leg of legs) {
    const long = leg.w + leg.h;
    const down = leg.h > leg.w;
    const zone = { x: leg.x - w, y: leg.y - h, w: leg.w + 2 * w, h: leg.h + 2 * h };
    const near = solid.filter((o) => over(o, zone));
    // The free pieces of the strip that the words would stand in, as far as the line goes.
    const strip = (y: number, x1: number, x2: number, far: (x: number) => number, aim: number) => {
      const shut = near.filter((o) => o.y < y + h && o.y + o.h > y).sort((a, b) => a.x - b.x);
      let l = x1 - w / 2;
      const end = x2 + w / 2;
      for (const o of [...shut, { x: end, w: 0 }]) {
        const r = Math.min(end, o.x);
        if (r > l && r >= x1 && l <= x2) {
          const at = Math.min(Math.max(aim, l, x1), r, x2);
          take(l, r, y, at, far(at));
        }
        l = Math.max(l, o.x + o.w);
      }
    };
    if (down) {
      const n = Math.min(MOST, Math.max(1, Math.floor(long / STEP)));
      for (let i = 0; i <= n; i++) {
        const y = leg.y + (long * i) / n;
        const bend = Math.min(y - leg.y, leg.y + long - y) < h ? TURN : 0;
        strip(Math.round(y - h / 2), leg.x, leg.x, () => bend + Math.abs(gone + long / 2 - half) * 0.5 + Math.abs(y - leg.y - long / 2), leg.x);
      }
    } else {
      const bend = long < w ? TURN : 0;
      strip(Math.round(leg.y - h / 2), leg.x, leg.x + leg.w, (x) => bend + Math.abs(gone + long / 2 - half) * 0.5 + Math.abs(x - leg.x - leg.w / 2), leg.x + leg.w / 2);
    }
    gone += long;
  }
  return whole ?? widest;
}
