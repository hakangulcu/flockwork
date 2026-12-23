// Places beside a line: a line as points, and where a block of words stands beside it so that nothing lies on it, no card, no words
// and no line. Only places on the map; which words, and when one looks for a place, is in lettering.ts.
import type { Curve } from './paths';

export type Box = readonly [x0: number, y0: number, x1: number, y1: number];
const SIDES = ['right', 'left', 'above', 'below'] as const;
export type Side = (typeof SIDES)[number];
export interface Line {
  id: string;
  way: readonly Curve[];
  hull: Box; // no point of it is outside
  points: Points | null; // once somebody asked for them
}
interface Points {
  x: Float64Array;
  y: Float64Array;
  far: Float64Array; // how long the line is up to each of them
}

// px of the map, from map-b's note
const [BESIDE, LEVEL] = [14, 10]; // from words to their own line: beside it, above and below it
const OTHER = 16; // to a line that is not theirs, so that their own is always the nearest
const AROUND = 12; // to cards and to other words
export const KEPT = 6; // a place is kept until something comes nearer than this
const NEAR = 60; // to their point on the line, else nobody sees whose they are
const SAME = 4; // two lines nearer to each other are one line to look at
const STEP = 5; // between two points of a line
const ALONG = [0.5, ...[1, 2, 3, 4, 5, 6, 7, 8].flatMap((n) => [0.5 - n * 0.04, 0.5 + n * 0.04])]; // from its middle outward, never near a card

export const over = (a: Box, b: Box, by = 0): boolean => a[0] < b[2] + by && b[0] < a[2] + by && a[1] < b[3] + by && b[1] < a[3] + by;

// was: the same line a moment ago. Where nothing moved its points still hold.
export function lineOf(id: string, way: readonly Curve[], was?: Line): Line {
  if (was && was.way.length === way.length && way.every((s, i) => s === was.way[i] || s.every((v, n) => v === was.way[i]![n]))) return was;
  const hull: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const s of way)
    for (let i = 0; i < 8; i += 2) {
      hull[0] = Math.min(hull[0], s[i]!);
      hull[1] = Math.min(hull[1], s[i + 1]!);
      hull[2] = Math.max(hull[2], s[i]!);
      hull[3] = Math.max(hull[3], s[i + 1]!);
    }
  return { id, way, hull, points: null };
}
function pointsOf(line: Line): Points {
  if (line.points) return line.points;
  const steps = line.way.map((s) => Math.max(2, Math.ceil((Math.hypot(s[2] - s[0], s[3] - s[1]) + Math.hypot(s[4] - s[2], s[5] - s[3]) + Math.hypot(s[6] - s[4], s[7] - s[5])) / STEP)));
  const n = steps.reduce((a, b) => a + b, 1);
  const [x, y, far] = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
  [x[0], y[0]] = [line.way[0]![0], line.way[0]![1]];
  let at = 1;
  line.way.forEach((s, k) => {
    for (let i = 1; i <= steps[k]!; i++, at++) {
      const u = i / steps[k]!;
      const v = 1 - u;
      const [a, b, c, d] = [v * v * v, 3 * v * v * u, 3 * v * u * u, u * u * u];
      x[at] = a * s[0] + b * s[2] + c * s[4] + d * s[6];
      y[at] = a * s[1] + b * s[3] + c * s[5] + d * s[7];
      far[at] = far[at - 1]! + Math.hypot(x[at]! - x[at - 1]!, y[at]! - y[at - 1]!);
    }
  });
  return (line.points = { x, y, far });
}
function runsOn({ x, y }: Points, px: number, py: number): boolean {
  for (let i = 0; i < x.length; i++) if (Math.abs(x[i]! - px) < SAME && Math.abs(y[i]! - py) < SAME) return true;
  return false;
}
// Whether it comes as near as that to the words. own: where it runs on the way of their own line it is no other one.
export function meets(line: Line, b: Box, by: number, own?: Line): boolean {
  if (!over(line.hull, b, by)) return false;
  const { x, y } = pointsOf(line);
  const [x0, y0, x1, y1] = [b[0] - by, b[1] - by, b[2] + by, b[3] + by];
  for (let i = 0; i < x.length; i++) if (x[i]! > x0 && x[i]! < x1 && y[i]! > y0 && y[i]! < y1 && !(own && runsOn(pointsOf(own), x[i]!, y[i]!))) return true;
  return false;
}
// The point nearest to its middle that he sees.
export function seenOn(line: Line, sees: (x: number, y: number) => boolean): readonly [number, number] | null {
  const { x, y } = pointsOf(line);
  const mid = (x.length - 1) / 2;
  let best = -1;
  for (let i = 0; i < x.length; i++) if (Math.abs(i - mid) < Math.abs(best - mid) && sees(x[i]!, y[i]!)) best = i;
  return best < 0 ? null : [x[best]!, y[best]!];
}
// Whether a point of it that he sees belongs to these words: as near to them as they ever stand.
export function isBeside(line: Line, b: Box, sees: (x: number, y: number) => boolean): boolean {
  const { x, y } = pointsOf(line);
  for (let i = 0; i < x.length; i++) if (x[i]! > b[0] - NEAR && x[i]! < b[2] + NEAR && y[i]! > b[1] - NEAR && y[i]! < b[3] + NEAR && sees(x[i]!, y[i]!)) return true;
  return false;
}
export const longOf = (line: Line): number => pointsOf(line).far.at(-1)!;
export function along(line: Line, u: number): [x: number, y: number] {
  const { x, y, far } = pointsOf(line);
  const to = u * far[far.length - 1]!;
  let i = 0;
  while (i < far.length - 1 && far[i]! < to) i++;
  return [x[i]!, y[i]!];
}

export interface Spot {
  u: number; // how far along the line, 0 to 1
  side: Side;
}
export type Size = readonly [w: number, h: number];
// Beside the line, not on it: where the line leans the words go as far out as it does along all of their height.
export function boxAt(line: Line, { u, side }: Spot, [w, h]: Size): Box {
  const p = pointsOf(line);
  const [x, y] = along(line, u);
  const level = side === 'above' || side === 'below';
  const [mid, reach, run, off] = level ? [x, w / 2 + 8, p.x, p.y] : [y, h / 2 + 8, p.y, p.x];
  let [least, most] = [Infinity, -Infinity];
  for (let i = 0; i < run.length; i++) {
    if (Math.abs(run[i]! - mid) >= reach) continue;
    if (off[i]! < least) least = off[i]!;
    if (off[i]! > most) most = off[i]!;
  }
  if (level) {
    const y0 = side === 'above' ? least - LEVEL - h : most + LEVEL;
    return [x - w / 2, y0, x + w / 2, y0 + h];
  }
  const x0 = side === 'right' ? most + BESIDE : least - BESIDE - w;
  return [x0, y - h / 2, x0 + w, y + h / 2];
}

// Where a line comes in from outside: the first free place from that end inward for one of these sizes. back: that is its last end.
export function fromEdge(line: Line, back: boolean, sizes: readonly Size[], there: There, seen: (b: Box) => boolean): (Spot & { form: number }) | null {
  for (let i = 1; i < 50; i++) {
    const u = back ? 1 - i / 50 : i / 50;
    const [x, y] = along(line, u);
    if (!seen([x, y, x, y])) continue;
    for (const [form, size] of sizes.entries())
      for (const side of SIDES) {
        const box = boxAt(line, { u, side }, size);
        if (Math.hypot(Math.max(box[0] - x, 0, x - box[2]), Math.max(box[1] - y, 0, y - box[3])) > NEAR || !seen(box)) continue;
        if (!there.boxes.some((b) => over(b, box, AROUND)) && !meets(line, box, 8) && !there.lines.some((l) => meets(l, box, OTHER, line))) return { u, side, form };
      }
  }
  return null;
}

export interface There {
  boxes: readonly Box[]; // cards, words, rooms of others
  lines: readonly Line[]; // not its own
}
export const stands = (b: Box, there: There, own?: Line): boolean => !there.boxes.some((t) => over(b, t, KEPT)) && !(own && meets(own, b, 4)) && !there.lines.some((l) => meets(l, b, KEPT, own));
// Whether its own line is the only one beside it, also where others run on the same way.
export const isAlone = (b: Box, lines: readonly Line[]): boolean => !lines.some((l) => meets(l, b, OTHER - 1));

// The best free place for the first of these sizes that has one. later: words that choose after these: they are left where they
// are if there is another place. seen: what the window shows; places in it come first. nameless: the size that does not say who wrote,
// so it stands only where its line runs alone.
export function placeOf(line: Line, sizes: readonly (Size | null)[], there: There, later: readonly Box[], seen: (b: Box) => boolean, nameless: number): (Spot & { form: number }) | null {
  // Most of what stands on the map is too far away to matter.
  const far = NEAR + OTHER + Math.max(...sizes.map((s) => (s ? Math.max(...s) : 0)));
  const [boxes, others, after] = [there.boxes.filter((b) => over(b, line.hull, far)), there.lines.filter((l) => over(l.hull, line.hull, far)), later.filter((b) => over(b, line.hull, far))];
  let outside: (Spot & { form: number }) | null = null;
  for (const [form, size] of sizes.entries()) {
    if (!size) continue;
    let first: Spot | null = null;
    for (const u of ALONG) {
      const [x, y] = along(line, u);
      for (const side of SIDES) {
        const box = boxAt(line, { u, side }, size);
        if (Math.hypot(Math.max(box[0] - x, 0, x - box[2]), Math.max(box[1] - y, 0, y - box[3])) > NEAR) continue;
        const inside = seen(box) && seen([x, y, x, y]);
        if (!inside && outside) continue;
        const pushes = after.some((b) => over(b, box, AROUND));
        if (pushes && (first || !inside)) continue;
        if (boxes.some((b) => over(b, box, AROUND)) || meets(line, box, 8) || others.some((l) => meets(l, box, OTHER, form === nameless ? undefined : line))) continue;
        if (!inside) outside = { u, side, form };
        else if (!pushes) return { u, side, form };
        else first = { u, side };
      }
    }
    if (first) return { ...first, form };
  }
  return outside;
}
