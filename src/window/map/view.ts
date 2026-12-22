// Where the user looks at the map from: the zoom, what comes into sight, and the next card in a direction. Pure.
import { EDGE, type Pt, type Rect } from './layout';

export interface View {
  scale: number;
  tx: number;
  ty: number;
}
export interface Room {
  width: number;
  height: number;
}

const LEAST_ZOOM = 0.3; // smaller, not even the names of the tasks fit
const TOP = 16;

// How the map shows at first: full size, from its top.
export const START: View = { scale: 1, tx: EDGE, ty: TOP };

// All of the map at once, or of a very long one as much as can still be read.
export function fit(map: { w: number; h: number }, room: Room): View {
  const scale = Math.max(LEAST_ZOOM, Math.min(1, (room.width - 2 * EDGE) / map.w, (room.height - 2 * TOP) / map.h));
  return { scale, tx: Math.max(TOP, (room.width - map.w * scale) / 2), ty: TOP };
}

// Pans only as far as needed to show a box, and not at all when it is in sight already.
export function reveal(v: View, b: Rect, room: Room): View {
  const by = (at: number, size: number, all: number) => (at >= 0 && at + size <= all ? 0 : at < TOP || size > all - 2 * TOP ? TOP - at : all - TOP - size - at);
  return { ...v, tx: v.tx + by(b.x * v.scale + v.tx, b.w * v.scale, room.width), ty: v.ty + by(b.y * v.scale + v.ty, b.h * v.scale, room.height) };
}

// As a page scrolls: no further than the end of the map, and what fits stays where it is, in the middle from side to side.
export function within(v: View, map: { w: number; h: number }, room: Room): View {
  const [w, h] = [map.w * v.scale, map.h * v.scale];
  const by = (t: number, size: number, all: number, edge: number) => Math.min(edge, Math.max(all - size - edge, t));
  return { ...v, tx: w + 2 * EDGE <= room.width ? (room.width - w) / 2 : by(v.tx, w, room.width, EDGE), ty: h + 2 * TOP <= room.height ? TOP : by(v.ty, h, room.height, TOP) };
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
