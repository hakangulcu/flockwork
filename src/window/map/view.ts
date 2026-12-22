// Where the user looks at the map from: the zoom, what comes into sight, and the next card in a direction. Pure.
import type { Pt, Rect } from './layout';

export const EDGE = 24; // between the map and the sides of the window
export const MARGIN = { top: 16, foot: 56 }; // the legend and the zoom stand at the foot

export interface View {
  scale: number;
  tx: number;
  ty: number;
}
export interface Room {
  width: number;
  height: number;
}

const { top: TOP, foot: FOOT } = MARGIN;

// How the map shows at first: full size, from its top.
export const START: View = { scale: 1, tx: EDGE, ty: TOP };

// The size at which all of it shows.
export const scaleOf = (map: { w: number; h: number }, room: Room) => Math.min((room.width - 2 * EDGE) / map.w, (room.height - TOP - FOOT) / map.h);

// All of the map at once, never larger than life, in the middle from side to side.
export function fit(map: { x?: number; y?: number; w: number; h: number }, room: Room): View {
  const scale = Math.max(0.05, Math.min(1, map.w && map.h ? scaleOf(map, room) : 1));
  return { scale, tx: (room.width - map.w * scale) / 2 - (map.x ?? 0) * scale, ty: TOP - (map.y ?? 0) * scale };
}

// What fits stands in the middle again from side to side.
export const centred = (v: View, map: { x?: number; w: number }, room: Room): View => (map.w * v.scale + 2 * EDGE > room.width ? v : { ...v, tx: (room.width - map.w * v.scale) / 2 - (map.x ?? 0) * v.scale });

// Whether any of these is in sight.
export const sees = (v: View, all: readonly Rect[], room: Room): boolean => all.some((r) => r.x * v.scale + v.tx < room.width - EDGE && (r.x + r.w) * v.scale + v.tx > EDGE && r.y * v.scale + v.ty < room.height - FOOT && (r.y + r.h) * v.scale + v.ty > TOP);

// On the way from one view to another, `q` of it: the zoom goes evenly, about the point that stays where it is.
export function step(a: View, b: View, q: number): View {
  if (q >= 1) return b;
  const scale = a.scale * (b.scale / a.scale) ** q;
  const u = Math.abs(b.scale - a.scale) < 1e-6 ? q : (scale - a.scale) / (b.scale - a.scale);
  return { scale, tx: a.tx + (b.tx - a.tx) * u, ty: a.ty + (b.ty - a.ty) * u };
}

// Pans only as far as needed to show a box, and not at all when it is in sight already.
export function reveal(v: View, b: Rect, room: Room): View {
  const by = (at: number, size: number, all: number) => (at >= 0 && at + size <= all ? 0 : at < TOP || size > all - 2 * TOP ? TOP - at : all - TOP - size - at);
  return { ...v, tx: v.tx + by(b.x * v.scale + v.tx, b.w * v.scale, room.width), ty: v.ty + by(b.y * v.scale + v.ty, b.h * v.scale, room.height) };
}

// As a page scrolls: no further than the end of the map, and what fits stays in the window. `out`: it may stand so far outside
// of that.
export function within(v: View, map: { x?: number; y?: number; w: number; h: number }, room: Room, [right, down]: Pt = [0, 0]): View {
  const by = (t: number, size: number, all: number, from: number, to: number, out: number) => {
    const end = all - size - to;
    return Math.min(Math.max(from, end) + Math.max(0, out), Math.max(Math.min(from, end) + Math.min(0, out), t));
  };
  const [x, y] = [(map.x ?? 0) * v.scale, (map.y ?? 0) * v.scale];
  return { ...v, tx: by(v.tx + x, map.w * v.scale, room.width, EDGE, EDGE, right) - x, ty: by(v.ty + y, map.h * v.scale, room.height, TOP, FOOT, down) - y };
}

// How far it stands outside: the map moves for no event, so what comes or goes at its side can leave it there.
export function outside(v: View, map: { x?: number; y?: number; w: number; h: number }, room: Room): Pt {
  const to = within(v, map, room);
  return [v.tx - to.tx, v.ty - to.ty];
}

export type Dir = 'left' | 'right' | 'up' | 'down';

// The next card in a direction: the nearest one, and of these the one most in line.
export function near(cards: Record<string, Rect>, from: string, dir: Dir): string | null {
  const at = cards[from];
  if (!at) return null;
  const flat = dir === 'left' || dir === 'right';
  const sign = dir === 'left' || dir === 'up' ? -1 : 1;
  const mid = (r: Rect): Pt => [r.x + r.w / 2, r.y + r.h / 2];
  const [x, y] = mid(at);
  let best: string | null = null;
  let least = Infinity;
  for (const [k, r] of Object.entries(cards)) {
    const [cx, cy] = mid(r);
    const ahead = sign * (flat ? cx - x : cy - y);
    const aside = Math.abs(flat ? cy - y : cx - x);
    if (k === from || ahead < 1 || (flat && aside > ahead)) continue;
    if (ahead + 2 * aside < least) [best, least] = [k, ahead + 2 * aside];
  }
  return best;
}
