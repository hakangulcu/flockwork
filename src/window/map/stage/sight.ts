// What the stage shows of the map, in numbers: the zoom about a point, how large things are on the screen, and what is in
// view. Pure. A View says where the map stands: a point of the map is at `at * scale + (tx, ty)` in the room.
import type { Rect } from '../layout';
import type { Room, View } from '../view';

export interface Pad {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
export interface Limits {
  least: number;
  most: number;
}

// How large things are on the screen. What a body shows goes by this, and nothing is only made smaller.
export type Size = 'far' | 'middle' | 'near';
export interface Steps {
  middle: number; // from this zoom on
  near: number;
}
export const STEPS: Steps = { middle: 0.35, near: 0.6 };
const SLACK = 0.04; // of the zoom: at a border the size does not go back and forth

export function sizeAt(scale: number, was: Size | null, steps: Steps = STEPS): Size {
  const from = (at: number, held: boolean) => scale >= at * (held ? 1 - SLACK : 1);
  if (from(steps.near, was === 'near')) return 'near';
  return from(steps.middle, was === 'middle' || was === 'near') ? 'middle' : 'far';
}

// What a thing of 1 px on the screen measures on the map. In steps, because each change lays out all the text that uses it:
// text of 13 px * --k is between 11.9 and 14.2 px on the screen at every zoom.
export const inkAt = (scale: number) => 2 ** (Math.round(-4 * Math.log2(scale)) / 4);

export const between = (n: number, { least, most }: Limits) => Math.max(least, Math.min(most, n));

// The point of the map that is at (x, y) of the room stays there.
export function zoomAt(v: View, by: number, x: number, y: number, limits: Limits): View {
  const scale = between(v.scale * by, limits);
  return { scale, tx: x - ((x - v.tx) * scale) / v.scale, ty: y - ((y - v.ty) * scale) / v.scale };
}

const KEPT = 96; // px of the map that stay in the room, however far one pans

// The map is never lost: a part of it stays in the free part of the room.
export function hold(v: View, map: Rect, room: Room, pad: Pad): View {
  const by = (t: number, from: number, size: number, lo: number, hi: number) => {
    const kept = Math.min(KEPT, size * v.scale, (hi - lo) / 2);
    return Math.max(lo + kept - (from + size) * v.scale, Math.min(hi - kept - from * v.scale, t));
  };
  return { scale: v.scale, tx: by(v.tx, map.x, map.w, pad.left, room.width - pad.right), ty: by(v.ty, map.y, map.h, pad.top, room.height - pad.bottom) };
}

// All of a box in the middle of what is free, no larger than `most`.
export function around(box: Rect, room: Room, pad: Pad, { least, most }: Limits): View {
  const [w, h] = [Math.max(1, room.width - pad.left - pad.right), Math.max(1, room.height - pad.top - pad.bottom)];
  const scale = between(Math.min(w / Math.max(1, box.w), h / Math.max(1, box.h)), { least, most });
  return { scale, tx: pad.left + (w - box.w * scale) / 2 - box.x * scale, ty: pad.top + (h - box.h * scale) / 2 - box.y * scale };
}

export function boundsOf(all: readonly Rect[]): Rect {
  if (!all.length) return { x: 0, y: 0, w: 1, h: 1 };
  const [x, y] = [Math.min(...all.map((b) => b.x)), Math.min(...all.map((b) => b.y))];
  return { x, y, w: Math.max(...all.map((b) => b.x + b.w)) - x, h: Math.max(...all.map((b) => b.y + b.h)) - y };
}

export const meet = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// The part of the map to draw: what is in the room and a margin round it. As long as `was` still holds the room and is not much
// too large, it stays, so that a pan draws nothing anew on most of its frames.
export function toDraw(v: View, room: Room, was: Rect | null): Rect {
  const seen = { x: -v.tx / v.scale, y: -v.ty / v.scale, w: room.width / v.scale, h: room.height / v.scale };
  const holds = was && seen.x >= was.x && seen.y >= was.y && seen.x + seen.w <= was.x + was.w && seen.y + seen.h <= was.y + was.h;
  if (holds && was.w <= seen.w * 2.2) return was;
  const [x, y] = [seen.w / 3, seen.h / 3];
  return { x: seen.x - x, y: seen.y - y, w: seen.w + 2 * x, h: seen.h + 2 * y };
}
