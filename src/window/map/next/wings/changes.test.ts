// The canvas here is a grid: each field knows what was drawn over it since the ground was laid there. So two pictures are the same when
// all their fields are.
import { expect, it } from 'vitest';
import { Sheet, type Pen } from './changes';
import { Sky, type Comet } from './comets';

const [W, H, FIELD] = [800, 600, 10];
type Box = [number, number, number, number];
class Grid {
  fields = Array.from({ length: (W / FIELD) * (H / FIELD) }, (): string[] => []);
  globalAlpha = 1;
  fillStyle: unknown = '';
  strokeStyle: unknown = '';
  lineWidth = 1;
  font = '';
  private dash = '';
  private at = [1, 1, 0, 0];
  private seen: Box = [0, 0, W, H];
  private path: Box[] = [];
  private kept: { at: number[]; seen: Box }[] = [];
  private put(what: string, [x0, y0, x1, y1]: Box): void {
    const s = this.seen;
    const [a, b, c, d] = [Math.max(x0, s[0]), Math.max(y0, s[1]), Math.min(x1, s[2]), Math.min(y1, s[3])];
    for (let y = Math.floor(b / FIELD); y * FIELD < d; y++)
      for (let x = Math.floor(a / FIELD); x * FIELD < c; x++) {
        // A field that is only cut into counts for the part in which it lies: its middle.
        const [mx, my] = [x * FIELD + FIELD / 2, y * FIELD + FIELD / 2];
        if (mx < a || mx >= c || my < b || my >= d) continue;
        const f = this.fields[y * (W / FIELD) + x]!;
        if (what === 'ground') f.length = 0;
        f.push(what);
      }
  }
  private of = (x0: number, y0: number, x1: number, y1: number): Box => {
    const [sx, sy, x, y] = this.at as Box;
    return [x0 * sx + x, y0 * sy + y, x1 * sx + x, y1 * sy + y];
  };
  private hull = (): Box => [Math.min(...this.path.map((b) => b[0])), Math.min(...this.path.map((b) => b[1])), Math.max(...this.path.map((b) => b[2])), Math.max(...this.path.map((b) => b[3]))];
  save(): void {
    this.kept.push({ at: this.at, seen: this.seen });
  }
  restore(): void {
    Object.assign(this, this.kept.pop());
  }
  setTransform(a: number, _b: number, _c: number, d: number, e: number, f: number): void {
    this.at = [a, d, e, f];
  }
  translate(x: number, y: number): void {
    const [sx, sy, x0, y0] = this.at as Box;
    this.at = [sx, sy, x0 + x * sx, y0 + y * sy];
  }
  scale(x: number, y: number): void {
    const [sx, sy, x0, y0] = this.at as Box;
    this.at = [sx * x, sy * y, x0, y0];
  }
  setLineDash(d: number[]): void {
    this.dash = d.join();
  }
  beginPath(): void {
    this.path = [];
  }
  rect(x: number, y: number, w: number, h: number): void {
    this.path.push(this.of(x, y, x + w, y + h));
  }
  roundRect = this.rect;
  moveTo(x: number, y: number): void {
    this.path.push(this.of(x, y, x, y));
  }
  lineTo = this.moveTo;
  closePath(): void {}
  arc(x: number, y: number, r: number): void {
    this.path.push(this.of(x - r, y - r, x + r, y + r));
  }
  clip(): void {
    const [a, b] = [this.seen, this.hull()];
    this.seen = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
  }
  fill(shape?: unknown): void {
    this.put(`fill ${String(this.fillStyle)} ${this.globalAlpha}`, shape ? this.of(-1, -1, 1, 1) : this.hull());
  }
  stroke(): void {
    const [x0, y0, x1, y1] = this.hull();
    const w = this.lineWidth / 2;
    this.put(`stroke ${String(this.strokeStyle)} ${this.globalAlpha} ${this.lineWidth} ${this.dash}`, [x0 - w, y0 - w, x1 + w, y1 + w]);
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.put(this.fillStyle === 'ground' ? 'ground' : `rect ${String(this.fillStyle)} ${this.globalAlpha}`, this.of(x, y, x + w, y + h));
  }
  private wide = (s: string) => s.length * 6;
  measureText(s: string) {
    return { actualBoundingBoxLeft: 0, actualBoundingBoxRight: this.wide(s), actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3 };
  }
  fillText(s: string, x: number, y: number): void {
    this.put(`text ${s} ${String(this.fillStyle)} ${this.globalAlpha}`, this.of(x, y - 10, x + this.wide(s), y + 3));
  }
}
const canvas = () => new Grid() as Grid & CanvasRenderingContext2D;

interface Piece { is: 'dot' | 'line' | 'card' | 'words'; x: number; y: number; colour: string; alpha: number }
function draw(g: Pen, all: readonly Piece[]): void {
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.fillStyle = 'ground';
  g.fillRect(0, 0, W, H);
  for (const { is, x, y, colour, alpha } of all) {
    g.globalAlpha = alpha;
    g.fillStyle = g.strokeStyle = colour;
    g.beginPath();
    if (is === 'dot') (g.arc(x, y, 5, 0, 7), g.fill());
    if (is === 'line') {
      g.lineWidth = 2;
      g.setLineDash(alpha < 0.5 ? [4, 4] : []);
      (g.moveTo(x, y), g.lineTo(x + 90, y + 40), g.stroke());
    }
    if (is === 'words') ((g.font = '400 12px x'), g.fillText(`words ${colour}`, x, y));
    if (is !== 'card') continue;
    g.roundRect(x, y, 120, 80, 8);
    g.fill();
    g.save();
    g.clip();
    g.fillText('longer words than the card is wide', x + 10, y + 30);
    g.save();
    g.translate(x + 10, y + 50);
    g.scale(6, 6);
    g.fill('sign' as unknown as Path2D);
    g.restore();
    g.restore();
  }
}
function dice(seed: number): () => number {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

it('is the same picture as when all of it is drawn, whatever comes, goes, moves or changes its place in the order', () => {
  const roll = dice(7);
  const some = (): Piece => ({ is: (['dot', 'line', 'card', 'words'] as const)[Math.floor(roll() * 4)]!, x: Math.floor(roll() * W), y: Math.floor(roll() * H), colour: `c${Math.floor(roll() * 5)}`, alpha: roll() < 0.3 ? 0.4 : 1 });
  let all = Array.from({ length: 60 }, some);
  const [sheet, kept] = [new Sheet(), canvas()];
  const ways = new Set<string>();
  for (let i = 0; i < 300; i++) {
    const n = Math.floor(roll() * all.length);
    const how = Math.floor(roll() * 6);
    if (how === 0) all = all.toSpliced(n, 1);
    if (how === 1) all = all.toSpliced(n, 0, some(), some());
    if (how === 2) all = all.with(n, { ...all[n]!, x: all[n]!.x + 12, y: all[n]!.y + 3 });
    if (how === 3) all = [...all.slice(n), ...all.slice(0, n)];
    if (how === 4) all = all.map((p, q) => (q % 9 === n % 9 ? { ...p, alpha: p.alpha === 1 ? 0.4 : 1 } : p));
    if (i % 50 === 49) sheet.forget();
    draw(sheet, all);
    sheet.show(kept, W, H);
    const whole = canvas();
    draw(whole, all);
    expect(kept.fields).toEqual(whole.fields);
    ways.add(sheet.drawn === 0 ? 'nothing' : sheet.drawn < all.length ? 'a part' : 'more');
  }
  expect([...ways].sort()).toEqual(['a part', 'more', 'nothing']);
});

it('draws nothing while nothing changes, and little for one dot on its way', () => {
  const cards = Array.from({ length: 40 }, (_, i): Piece => ({ is: 'card', x: (i % 5) * 160, y: Math.floor(i / 5) * 75, colour: 'c', alpha: 1 }));
  const [sheet, g] = [new Sheet(), canvas()];
  const frame = (x: number) => {
    draw(sheet, [...cards, { is: 'dot', x, y: 300, colour: 'd', alpha: 1 }]);
    sheet.show(g, W, H);
    return sheet.drawn;
  };
  const all = frame(10);
  expect(all).toBe(1 + 40 * 3 + 1);
  expect(frame(10)).toBe(0);
  for (let x = 20; x < 800; x += 10) expect(frame(x)).toBeLessThan(all / 10);
  sheet.forget();
  expect(frame(800)).toBe(all);
});

it('what is on its way stays under a card, wherever its own canvas lies, and leaves nothing behind', () => {
  const sheet = new Sheet();
  draw(sheet, [{ is: 'line', x: 310, y: 300, colour: 'line', alpha: 1 }]);
  sheet.comets();
  Object.assign(sheet, { globalAlpha: 1, fillStyle: 'card' });
  sheet.beginPath();
  sheet.roundRect(400, 260, 120, 80, 8);
  sheet.fill();
  sheet.show(canvas(), W, H);
  const g = new Grid();
  let own: string[] = []; // what is drawn on it now, and how
  const pen = Object.assign(g, {
    globalCompositeOperation: 'source-over',
    clearRect: () => (g.fields.forEach((f) => (f.length = 0)), (own = [])),
  });
  const put = g.fill.bind(g);
  g.fill = () => (own.push(`${pen.globalCompositeOperation} ${g.fillStyle}`), put());
  const el = { width: 0, height: 0, style: {} as Record<string, string>, getContext: () => pen } as unknown as HTMLCanvasElement;
  const comet: Comet = { t0: 0, ms: 1000, way: [[200, 150, 300, 150, 400, 150, 500, 150]], look: [1, 100, 150], colour: 'c', head: 'head', wide: 4, r: 6 };
  const sky = new Sky();
  // What stands at a place of the map.
  const at = (x: number, y: number) => g.fields[Math.floor((y - parseInt(el.style.top!)) / FIELD) * (W / FIELD) + Math.floor((x - parseInt(el.style.left!)) / FIELD)]!;
  sky.draw(el, [comet], 300, 1, sheet, W, H); // it is at 354, 300: before the card
  expect([el.style.display, parseInt(el.style.left!) > 0, at(355, 300).at(-1)?.includes('head'), own]).toEqual(['block', true, true, ['source-over head']]);
  sky.draw(el, [comet], 500, 1, sheet, W, H); // at 450, 300: under it
  expect([at(455, 300).some((q) => q.includes('head')), at(455, 300).at(-1)?.includes('card'), own]).toEqual([true, true, ['source-over head', 'source-atop card']]);
  sky.draw(el, [], 1000, 1, sheet, W, H);
  expect([el.style.display, el.width]).toEqual(['none', 0]);
});
