// What is on its way on a line: an order, words, a result. It moves in each frame, mostly while nothing else does. So it has a small canvas
// of its own over that of the map, and as long as the map stands only this one is drawn. The picture is the same as if it were painted
// between the lines and the cards (paint.ts): what stands above it there is drawn over it here once more.
import type { Pen, Sheet } from './changes';
import { clamp, type Look } from './model';
import { at, type Curve } from './paths';

export interface Comet {
  t0: number; // on the clock of the map
  ms: number;
  way: Curve[]; // px of the map
  look: Look; // as he looks at it. All else here is px of the window
  colour: string;
  head: string;
  wide: number;
  r: number;
}
type Box = [x0: number, y0: number, x1: number, y1: number];

const [N, TAIL] = [18, 0.28]; // pieces of the tail, and how much of the way it is long
// Draws it as it is at that moment, and says where.
export function fly(g: Pen, c: Comet, clock: number): Box {
  const [k, tx, ty] = c.look;
  const u = (clock - c.t0) / c.ms;
  const e = u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u);
  const along = (v: number) => {
    const w = clamp(v) * c.way.length;
    const i = Math.min(c.way.length - 1, Math.floor(w));
    const [x, y] = at(c.way[i]!, w - i);
    return [x * k + tx, y * k + ty] as const;
  };
  const points = Array.from({ length: N + 1 }, (_, i) => along(e - TAIL * (1 - i / N)));
  g.strokeStyle = c.colour;
  g.lineWidth = c.wide;
  for (let i = 0; i < N; i++) {
    g.globalAlpha = ((i + 1) / N) ** 1.4;
    g.beginPath();
    g.moveTo(...points[i]!);
    g.lineTo(...points[i + 1]!);
    g.stroke();
  }
  g.globalAlpha = 1;
  g.fillStyle = c.head;
  g.beginPath();
  g.arc(...points[N]!, c.r, 0, 7);
  g.fill();
  return around(points, c.r + c.wide);
}
function around(points: readonly (readonly [number, number])[], by: number): Box {
  const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
  return [Math.min(...xs) - by, Math.min(...ys) - by, Math.max(...xs) + by, Math.max(...ys) + by];
}
// All of its way: a curve stays between its points.
const groundOf = ({ way, look: [k, tx, ty], r, wide }: Comet): Box => around(way.flatMap((s) => [0, 2, 4, 6].map((i) => [s[i]! * k + tx, s[i + 1]! * k + ty] as const)), r + wide);
const hull = (a: Box, b: Box): Box => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
const meet = (a: Box, b: Box): boolean => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const area = (b: Box): number => (b[2] - b[0]) * (b[3] - b[1]);
// None of them has a part in another one: what lies there would be drawn twice.
export function apart(all: readonly Box[]): Box[] {
  const out: Box[] = [];
  for (let b of all) {
    for (let i = out.findIndex((o) => meet(o, b)); i >= 0; i = out.findIndex((o) => meet(o, b))) b = hull(b, out.splice(i, 1)[0]!);
    out.push(b);
  }
  return out;
}

const STEP = 64; // px: its canvas gets another size only in such steps, as each time it is a new one
export class Sky {
  private box: Box | null = null; // where it lies in the window; null: nothing is on its way
  // sheet: what the map drew last. w, h: of the window.
  draw(el: HTMLCanvasElement, all: readonly Comet[], clock: number, sharp: number, sheet: Sheet, w: number, h: number): void {
    const window: Box = [0, 0, w, h];
    const seen = all.map((c) => ({ c, b: groundOf(c) })).filter(({ b }) => meet(b, window));
    if (!seen.length) {
      if (this.box) [el.width, el.height, el.style.display] = [0, 0, 'none'];
      this.box = null;
      return;
    }
    const [x0, y0, x1, y1] = seen.map(({ b }) => b).reduce(hull);
    const need: Box = [Math.floor(Math.max(0, x0) / STEP) * STEP, Math.floor(Math.max(0, y0) / STEP) * STEP, Math.ceil(Math.min(w, x1) / STEP) * STEP, Math.ceil(Math.min(h, y1) / STEP) * STEP];
    const { box } = this;
    const fits = box && box[0] <= need[0] && box[1] <= need[1] && box[2] >= need[2] && box[3] >= need[3] && area(box) <= 2 * area(need);
    const [x, y, right, foot] = (this.box = fits ? box : need);
    const [wide, high] = [Math.round((right - x) * sharp), Math.round((foot - y) * sharp)];
    if (!fits || el.width !== wide || el.height !== high) {
      [el.width, el.height] = [wide, high];
      Object.assign(el.style, { display: 'block', left: `${x}px`, top: `${y}px`, width: `${right - x}px`, height: `${foot - y}px` });
    }
    const g = el.getContext('2d')!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, wide, high);
    g.setTransform(sharp, 0, 0, sharp, -x * sharp, -y * sharp);
    g.lineCap = g.lineJoin = 'round'; // as on the map: a line with another corner has other edges, also a straight one
    const drawn = seen.map(({ c }) => fly(g, c, clock).map((v, i) => (i < 2 ? Math.floor(v * sharp) : Math.ceil(v * sharp))) as Box);
    g.globalCompositeOperation = 'source-atop'; // only where something of a comet stands, and as strong as that is
    for (const b of apart(drawn)) sheet.above(g, b, -x * sharp, -y * sharp);
    g.globalCompositeOperation = 'source-over';
  }
}
