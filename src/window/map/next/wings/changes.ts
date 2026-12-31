// Between the painter (paint.ts) and the canvas: it keeps what a frame draws, compares it with the frame before, and draws again
// only where something is another one now. The picture is the same as if all of it had been drawn: what stands in such a place is
// drawn there in its order, from the ground up. What is on its way on a line has a canvas of its own (comets.ts).

// What the painter uses of a canvas. The sheet knows no more than this.
export type Pen = Pick<
  CanvasRenderingContext2D,
  | 'globalAlpha' | 'fillStyle' | 'strokeStyle' | 'lineWidth' | 'lineCap' | 'lineJoin' | 'font' | 'textAlign' | 'textBaseline' | 'shadowColor' | 'shadowBlur' | 'shadowOffsetY'
  | 'setLineDash' | 'beginPath' | 'moveTo' | 'lineTo' | 'bezierCurveTo' | 'arc' | 'roundRect' | 'closePath' | 'fill' | 'stroke' | 'clip' | 'fillRect' | 'fillText'
  | 'save' | 'restore' | 'translate' | 'scale' | 'setTransform' | 'createLinearGradient'
>;
type Box = [x0: number, y0: number, x1: number, y1: number]; // px of the window

const [FILL, STROKE, RECT, TEXT] = [0, 1, 2, 3];
const [MOVE, LINE, CURVE, ARC, ROUND, CLOSE] = [0, 1, 2, 3, 4, 5];
const NUMBERS = [2, 2, 6, 5, 5, 0]; // of each of these steps
const FAR = 120; // so many pieces may be new or gone in one place, until all counts as another picture
const SPARE = 6000; // px²: two places that are nearer than this cost less as one
const MOST = 0.6; // of the window: with more of it to draw again all is drawn

// A colour that fades along a line. Two that say the same are the same.
class Fade {
  key: string;
  private stops: [number, string][] = [];
  constructor(private along: [number, number, number, number]) {
    this.key = along.join();
  }
  addColorStop(at: number, colour: string): void {
    this.stops.push([at, colour]);
    this.key += `|${at} ${colour}`;
  }
  on(g: CanvasRenderingContext2D): CanvasGradient {
    const all = g.createLinearGradient(...this.along);
    for (const s of this.stops) all.addColorStop(...s);
    return all;
  }
}
// The shape that a card is cut to, and what that is cut to itself. The same shape is the same one in the next frame.
interface Cut {
  key: string;
  outer: Cut | null;
  size: State['size'];
  path: readonly number[];
  box: Box; // px of the canvas
}
const alike = (a: unknown, b: unknown): boolean => a === b || (a instanceof Fade && b instanceof Fade && a.key === b.key);

// The pieces of one frame: the numbers and the words of all of them in a row, and where each begins. The lists are used again.
class Frame {
  n = 0;
  above = 0; // from this piece on they lie over what is on its way
  numbers: number[] = [];
  words: unknown[] = [];
  at = [0]; // piece i has the numbers from at[i] to at[i + 1]
  of = [0]; // and the words from of[i]
  box: number[] = []; // four of each: the place it takes, in px of the canvas. NaN: words that were not measured yet
}
interface State {
  globalAlpha: number;
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  font: string;
  textAlign: CanvasTextAlign;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetY: number;
  dash: readonly number[];
  size: readonly [sx: number, sy: number, x: number, y: number]; // how it is scaled and where it stands
  cut: Cut | null;
}
const FIRST: State = {
  globalAlpha: 1, fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter', font: '10px sans-serif', textAlign: 'start',
  shadowColor: 'transparent', shadowBlur: 0, shadowOffsetY: 0, dash: [], size: [1, 1, 0, 0], cut: null,
};

export class Sheet implements Pen {
  globalAlpha!: number;
  fillStyle!: Pen['fillStyle'];
  strokeStyle!: Pen['strokeStyle'];
  lineWidth!: number;
  lineCap!: CanvasLineCap;
  lineJoin!: CanvasLineJoin;
  font!: string;
  textAlign!: CanvasTextAlign;
  textBaseline: CanvasTextBaseline = 'alphabetic';
  shadowColor!: string;
  shadowBlur!: number;
  shadowOffsetY!: number;
  drawn = 0; // so many pieces the last frame put on the canvas
  private dash!: State['dash'];
  private size!: State['size'];
  private cut!: State['cut'];
  private cuts = new Map<string, Cut>();
  private kept: State[] = [];
  private now = new Frame();
  private was = new Frame();
  private known = false; // what stands on the canvas is what the frame before drew
  private path: number[] = [];
  private bounds: Box = [Infinity, Infinity, -Infinity, -Infinity];
  private turns = false; // the path has a corner
  private corner: [x: number, y: number] = [0, 0]; // of the map, on the canvas that is drawn on

  constructor() {
    Object.assign(this, FIRST);
  }
  // The canvas was drawn on without the sheet, or is a new one, or a frame did not come to its end.
  forget(): void {
    this.known = false;
    this.now.n = this.n = this.w = 0;
    this.kept = [];
    Object.assign(this, FIRST);
  }

  // What is on its way comes here in the order, on a canvas of its own (comets.ts).
  comets(): void {
    this.now.above = this.now.n;
  }
  // What the last frame drew over it at that place, on this canvas, whose corner stands so far from that of the map.
  above(g: CanvasRenderingContext2D, place: Box, x: number, y: number): void {
    this.corner = [x, y];
    this.draw(g, this.was, place, this.was.above);
    this.corner = [0, 0];
  }

  /* ---------- what the painter calls ---------- */

  save(): void {
    const { globalAlpha, fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, font, textAlign, shadowColor, shadowBlur, shadowOffsetY, dash, size, cut } = this;
    this.kept.push({ globalAlpha, fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, font, textAlign, shadowColor, shadowBlur, shadowOffsetY, dash, size, cut });
  }
  restore(): void {
    Object.assign(this, this.kept.pop());
  }
  setTransform(a?: number | DOMMatrix2DInit, _b?: number, _c?: number, d?: number, e?: number, f?: number): void {
    this.size = [a as number, d!, e!, f!];
  }
  translate(x: number, y: number): void {
    const [sx, sy, x0, y0] = this.size;
    this.size = [sx, sy, x0 + x * sx, y0 + y * sy];
  }
  scale(x: number, y: number): void {
    const [sx, sy, x0, y0] = this.size;
    this.size = [sx * x, sy * y, x0, y0];
  }
  setLineDash(dash: number[]): void {
    this.dash = dash;
  }
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
    return new Fade([x0, y0, x1, y1]);
  }
  beginPath(): void {
    this.path = [];
    this.bounds = [Infinity, Infinity, -Infinity, -Infinity];
    this.turns = false;
  }
  private reach(x: number, y: number): void {
    const b = this.bounds;
    if (x < b[0]) b[0] = x;
    if (y < b[1]) b[1] = y;
    if (x > b[2]) b[2] = x;
    if (y > b[3]) b[3] = y;
  }
  moveTo(x: number, y: number): void {
    this.path.push(MOVE, x, y);
    this.reach(x, y);
  }
  lineTo(x: number, y: number): void {
    this.turns ||= this.path.length > 3;
    this.path.push(LINE, x, y);
    this.reach(x, y);
  }
  bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void {
    this.turns = true;
    this.path.push(CURVE, x1, y1, x2, y2, x, y);
    this.reach(x1, y1); // the curve stays between these
    this.reach(x2, y2);
    this.reach(x, y);
  }
  arc(x: number, y: number, r: number, from: number, to: number): void {
    this.path.push(ARC, x, y, r, from, to);
    this.reach(x - r, y - r);
    this.reach(x + r, y + r);
  }
  roundRect(x: number, y: number, w: number, h: number, r?: unknown): void {
    this.path.push(ROUND, x, y, w, h, r as number);
    this.reach(x, y);
    this.reach(x + w, y + h);
  }
  closePath(): void {
    this.path.push(CLOSE);
  }
  clip(): void {
    const { cut: outer, size, path } = this;
    const key = `${outer?.key ?? ''}|${size.join()}|${path.join()}`;
    let cut = this.cuts.get(key);
    if (!cut) {
      const [[x0, y0, x1, y1], [sx, sy, x, y]] = [this.bounds, size];
      const o: Box = outer?.box ?? [-Infinity, -Infinity, Infinity, Infinity];
      cut = { key, outer, size, path, box: [Math.max(o[0], x0 * sx + x - 1), Math.max(o[1], y0 * sy + y - 1), Math.min(o[2], x1 * sx + x + 1), Math.min(o[3], y1 * sy + y + 1)] };
      if (this.cuts.size > 500) this.cuts.clear();
      this.cuts.set(key, cut);
    }
    this.cut = cut;
  }
  fill(shape?: unknown): void {
    this.piece(FILL, this.fillStyle, shape, 0);
  }
  stroke(shape?: unknown): void {
    // A corner that is not round goes on up to ten times as far as the line is wide.
    this.piece(STROKE, this.strokeStyle, shape, (this.lineWidth / 2) * (this.turns && this.lineJoin === 'miter' ? 10 : 1.5));
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    const f = this.begins(RECT, this.fillStyle);
    f.numbers[this.n++] = x;
    f.numbers[this.n++] = y;
    f.numbers[this.n++] = w;
    f.numbers[this.n++] = h;
    this.ends(x, y, x + w, y + h);
  }
  fillText(s: string, x: number, y: number): void {
    const f = this.begins(TEXT, this.fillStyle);
    f.numbers[this.n++] = x;
    f.numbers[this.n++] = y;
    f.words[this.w++] = s;
    f.words[this.w++] = this.font;
    f.words[this.w++] = this.textAlign;
    this.ends(NaN, NaN, NaN, NaN);
  }

  /* ---------- a piece of the frame ---------- */

  private n = 0; // the next number, and the next word
  private w = 0;
  private begins(kind: number, colour: unknown): Frame {
    const f = this.now;
    f.numbers[this.n++] = kind;
    f.numbers[this.n++] = this.globalAlpha;
    for (const v of this.size) f.numbers[this.n++] = v;
    const lifts = this.shadowBlur > 0 && this.shadowColor !== 'transparent';
    f.numbers[this.n++] = lifts ? this.shadowBlur : 0;
    f.numbers[this.n++] = lifts ? this.shadowOffsetY : 0;
    f.words[this.w++] = this.cut;
    f.words[this.w++] = colour;
    f.words[this.w++] = lifts ? this.shadowColor : 'transparent';
    return f;
  }
  private piece(kind: number, colour: unknown, shape: unknown, wide: number): void {
    const f = this.begins(kind, colour);
    if (kind === STROKE) {
      f.numbers[this.n++] = this.lineWidth;
      f.words[this.w++] = this.lineCap;
      f.words[this.w++] = this.lineJoin;
      f.numbers[this.n++] = this.dash.length;
      for (const v of this.dash) f.numbers[this.n++] = v;
    }
    f.words[this.w++] = shape;
    if (shape) return this.ends(-1.5, -1.5, 1.5, 1.5); // a sign: it is drawn round the middle, and never goes farther out
    for (const v of this.path) f.numbers[this.n++] = v;
    const b = this.bounds;
    this.ends(b[0] - wide, b[1] - wide, b[2] + wide, b[3] + wide);
  }
  // Its place is given as it was drawn.
  private ends(x0: number, y0: number, x1: number, y1: number): void {
    const f = this.now;
    const [sx, sy, x, y] = this.size;
    const lift = this.shadowColor === 'transparent' ? 0 : this.shadowBlur * 1.5;
    const i = f.n * 4;
    f.box[i] = x0 * sx + x - lift - 1;
    f.box[i + 1] = y0 * sy + y - lift - 1;
    f.box[i + 2] = x1 * sx + x + lift + 1;
    f.box[i + 3] = y1 * sy + y + lift + (lift ? this.shadowOffsetY : 0) + 1;
    if (this.cut) this.less(f, f.n);
    f.n++;
    f.at[f.n] = this.n;
    f.of[f.n] = this.w;
  }
  // Nothing of it is seen outside of what it is cut to.
  private less(f: Frame, i: number): void {
    const cut = f.words[f.of[i]!] as Cut | null;
    if (!cut) return;
    for (const q of [0, 1]) f.box[i * 4 + q] = Math.max(f.box[i * 4 + q]!, cut.box[q]!);
    for (const q of [2, 3]) f.box[i * 4 + q] = Math.min(f.box[i * 4 + q]!, cut.box[q]!);
  }

  /* ---------- on the canvas ---------- */

  // The frame is over: what of it is new comes on the canvas. w, h: px of the canvas.
  show(g: CanvasRenderingContext2D, w: number, h: number): void {
    const { now, was } = this;
    const places = this.known ? this.compare(g, was, now, w, h) : null;
    if (!places) for (let i = 0; i < now.n; i++) if (Number.isNaN(now.box[i * 4])) this.measure(g, now, i);
    this.drawn = 0;
    if (!places) this.draw(g, now, null);
    else for (const p of places) this.draw(g, now, p);
    [this.was, this.now, this.known] = [now, was, true];
    was.n = was.above = this.n = this.w = 0;
  }
  private same(a: Frame, i: number, b: Frame, j: number): boolean {
    const [a0, b0, n] = [a.at[i]!, b.at[j]!, a.at[i + 1]! - a.at[i]!];
    if (n !== b.at[j + 1]! - b0) return false;
    // What stands elsewhere differs at the end of its numbers.
    for (let q = n - 1; q >= 0; q--) if (a.numbers[a0 + q] !== b.numbers[b0 + q]) return false;
    const [a1, b1, o] = [a.of[i]!, b.of[j]!, a.of[i + 1]! - a.of[i]!];
    if (o !== b.of[j + 1]! - b1) return false;
    for (let q = 0; q < o; q++) if (!alike(a.words[a1 + q], b.words[b1 + q])) return false;
    return true;
  }
  // Where the two frames are not the same. null: nearly everywhere. What is the same in both keeps its order, so between these places
  // nothing changes.
  private compare(g: CanvasRenderingContext2D, was: Frame, now: Frame, w: number, h: number): Box[] | null {
    const places: Box[] = [];
    const add = (f: Frame, i: number): void => {
      if (Number.isNaN(f.box[i * 4])) this.measure(g, f, i);
      const at = i * 4;
      let b: Box = [Math.max(0, Math.floor(f.box[at]!)), Math.max(0, Math.floor(f.box[at + 1]!)), Math.min(w, Math.ceil(f.box[at + 2]!)), Math.min(h, Math.ceil(f.box[at + 3]!))];
      if (b[0] >= b[2] || b[1] >= b[3]) return;
      const area = (q: Box) => (q[2] - q[0]) * (q[3] - q[1]);
      for (let p = 0; p < places.length; p++) {
        const o = places[p]!;
        const both: Box = [Math.min(o[0], b[0]), Math.min(o[1], b[1]), Math.max(o[2], b[2]), Math.max(o[3], b[3])];
        if (area(both) > area(o) + area(b) + SPARE) continue;
        places.splice(p, 1);
        [b, p] = [both, -1]; // it may reach the others now
      }
      places.push(b);
    };
    let [i, j] = [0, 0];
    while (i < was.n || j < now.n) {
      if (i < was.n && j < now.n && this.same(was, i, now, j)) {
        for (let q = 0; q < 4; q++) now.box[j * 4 + q] = was.box[i * 4 + q]!; // measured once
        [i, j] = [i + 1, j + 1];
        continue;
      }
      const [a, b] = this.goesOn(was, i, now, j);
      if (a - i > FAR || b - j > FAR) return null;
      for (; i < a; i++) add(was, i);
      for (; j < b; j++) add(now, j);
    }
    return places.reduce((n, [x0, y0, x1, y1]) => n + (x1 - x0) * (y1 - y0), 0) > MOST * w * h ? null : places;
  }
  // The next piece that is in both, seen from i and j.
  private goesOn(was: Frame, i: number, now: Frame, j: number): [number, number] {
    const [a, b] = [was.n - i, now.n - j];
    for (let d = 1; d <= FAR; d++) {
      if (d < a && d < b && this.same(was, i + d, now, j + d)) return [i + d, j + d];
      for (let e = 0; e < d; e++) {
        if (d < a && e < b && this.same(was, i + d, now, j + e)) return [i + d, j + e];
        if (e < a && d < b && this.same(was, i + e, now, j + d)) return [i + e, j + d];
      }
    }
    return [was.n, now.n];
  }
  // The place that the letters take, as the canvas knows it.
  private measure(g: CanvasRenderingContext2D, f: Frame, i: number): void {
    const [n, w] = [f.at[i]!, f.of[i]!];
    const [sx, sy, x0, y0] = [f.numbers[n + 2]!, f.numbers[n + 3]!, f.numbers[n + 4]!, f.numbers[n + 5]!];
    const [x, y] = [f.numbers[f.at[i + 1]! - 2]!, f.numbers[f.at[i + 1]! - 1]!];
    g.font = f.words[w + 4] as string;
    g.textAlign = f.words[w + 5] as CanvasTextAlign;
    const t = g.measureText(f.words[w + 3] as string);
    f.box[i * 4] = (x - t.actualBoundingBoxLeft) * sx + x0 - 2;
    f.box[i * 4 + 1] = (y - t.actualBoundingBoxAscent) * sy + y0 - 2;
    f.box[i * 4 + 2] = (x + t.actualBoundingBoxRight) * sx + x0 + 2;
    f.box[i * 4 + 3] = (y + t.actualBoundingBoxDescent) * sy + y0 + 2;
    this.less(f, i);
  }
  // All pieces, or those that have a part in this place, from the first one or from that one.
  private draw(g: CanvasRenderingContext2D, f: Frame, place: Box | null, from = 0): void {
    g.save();
    if (place) {
      g.setTransform(1, 0, 0, 1, ...this.corner);
      g.beginPath();
      g.rect(place[0], place[1], place[2] - place[0], place[3] - place[1]);
      g.clip();
    }
    let cut: Cut | null = null;
    for (let i = from; i < f.n; i++) {
      const b = i * 4;
      if (place && (f.box[b]! >= place[2] || f.box[b + 2]! <= place[0] || f.box[b + 1]! >= place[3] || f.box[b + 3]! <= place[1])) continue;
      const its = f.words[f.of[i]!] as Cut | null;
      if (its !== cut) {
        if (cut) g.restore();
        if (its) (g.save(), this.cutTo(g, its));
        cut = its;
        this.stands = [];
      }
      this.put(g, f, i);
      this.drawn++;
    }
    if (cut) g.restore();
    g.restore();
    this.stands = [];
  }
  private cutTo(g: CanvasRenderingContext2D, { outer, size, path }: Cut): void {
    if (outer) this.cutTo(g, outer);
    g.setTransform(size[0], 0, 0, size[1], size[2] + this.corner[0], size[3] + this.corner[1]);
    this.walk(g, path, 0, path.length);
    g.clip();
  }
  // How the canvas stands now: scale, place, shadow and dots of a line are seldom another one than for the piece before.
  private stands: unknown[] = [];
  private isOther(at: number, v: unknown): boolean {
    if (this.stands[at] === v) return false;
    this.stands[at] = v;
    return true;
  }
  private put(g: CanvasRenderingContext2D, f: Frame, i: number): void {
    const v = f.numbers;
    let [n, w] = [f.at[i]!, f.of[i]!];
    const end = f.at[i + 1]!;
    const kind = v[n]!;
    g.globalAlpha = v[n + 1]!;
    let moved = false;
    for (let q = 2; q < 6; q++) if (this.isOther(q, v[n + q])) moved = true;
    if (moved) g.setTransform(v[n + 2]!, 0, 0, v[n + 3]!, v[n + 4]! + this.corner[0], v[n + 5]! + this.corner[1]);
    if (this.isOther(6, v[n + 6])) g.shadowBlur = v[n + 6]!;
    if (this.isOther(7, v[n + 7])) g.shadowOffsetY = v[n + 7]!;
    if (this.isOther(8, f.words[w + 2])) g.shadowColor = f.words[w + 2] as string;
    const colour = f.words[w + 1];
    const style = colour instanceof Fade ? colour.on(g) : (colour as string);
    n += 8;
    w += 3;
    if (kind === STROKE) {
      g.strokeStyle = style;
      g.lineWidth = v[n]!;
      g.lineCap = f.words[w++] as CanvasLineCap;
      g.lineJoin = f.words[w++] as CanvasLineJoin;
      const dash = v.slice(n + 2, n + 2 + v[n + 1]!);
      if (this.isOther(9, dash.join())) g.setLineDash(dash);
      n += 2 + dash.length;
    } else g.fillStyle = style;
    if (kind === RECT) return g.fillRect(v[n]!, v[n + 1]!, v[n + 2]!, v[n + 3]!);
    if (kind === TEXT) {
      g.font = f.words[w + 1] as string;
      g.textAlign = f.words[w + 2] as CanvasTextAlign;
      return g.fillText(f.words[w] as string, v[n]!, v[n + 1]!);
    }
    const shape = f.words[w] as Path2D | undefined;
    if (!shape) this.walk(g, v, n, end);
    if (kind === FILL) shape ? g.fill(shape) : g.fill();
    else shape ? g.stroke(shape) : g.stroke();
  }
  private walk(g: CanvasRenderingContext2D, v: readonly number[], n: number, end: number): void {
    g.beginPath();
    while (n < end) {
      const is = v[n++]!;
      if (is === MOVE) g.moveTo(v[n]!, v[n + 1]!);
      else if (is === LINE) g.lineTo(v[n]!, v[n + 1]!);
      else if (is === CURVE) g.bezierCurveTo(v[n]!, v[n + 1]!, v[n + 2]!, v[n + 3]!, v[n + 4]!, v[n + 5]!);
      else if (is === ARC) g.arc(v[n]!, v[n + 1]!, v[n + 2]!, v[n + 3]!, v[n + 4]!);
      else if (is === ROUND) g.roundRect(v[n]!, v[n + 1]!, v[n + 2]!, v[n + 3]!, v[n + 4]!);
      else g.closePath();
      n += NUMBERS[is]!;
    }
  }
}
