// What is good or bad about a drawn map, in numbers. Knows nothing of how it was drawn, so it can also judge other ways to do it.
import type { Line, Places, Pt, Rect } from '../types';

export interface Verdict {
  missing: number; // lines without a way
  through: number; // legs that go through a body
  crossings: number;
  onTop: number; // legs of two lines that lie on each other
  gap: number; // the smallest between two lines that run beside each other
  clear: number; // the smallest between a line and a body that is not its own
  detour: number; // the longest way of a line, over the shortest there could be, in px
  wordless: number; // words that have no place in full length
  covered: number; // words that lie on a body, on other words or on another line
}
interface Leg extends Rect {
  line: string;
  down: boolean;
}

const between = (a: Rect, b: Rect) => Math.hypot(Math.max(0, a.x - b.x - b.w, b.x - a.x - a.w), Math.max(0, a.y - b.y - b.h, b.y - a.y - a.h));
const over = (a: Rect, b: Rect) => a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01;
const crossing = (a: Rect, b: Rect) => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;

export function judge(places: Places, lines: readonly Line[], ways: Readonly<Record<string, { pts: readonly Pt[]; words?: (Rect & { whole?: boolean }) | null }>>): Verdict {
  const v: Verdict = { missing: 0, through: 0, crossings: 0, onTop: 0, gap: Infinity, clear: Infinity, detour: 0, wordless: 0, covered: 0 };
  const legs: Leg[] = [];
  const words: (Rect & { line: string })[] = [];
  for (const l of lines) {
    const way = ways[l.id];
    if (!way) {
      v.missing++;
      continue;
    }
    const [a, b] = [places[l.from]!, places[l.to]!];
    let long = 0;
    for (const [i, q] of way.pts.slice(1).entries()) {
      const p = way.pts[i]!;
      const leg: Leg = { line: l.id, down: Math.abs(q[0] - p[0]) < Math.abs(q[1] - p[1]), x: Math.min(p[0], q[0]), y: Math.min(p[1], q[1]), w: Math.abs(q[0] - p[0]), h: Math.abs(q[1] - p[1]) };
      if (Math.min(leg.w, leg.h) > 1) v.through++; // neither across nor down
      long += leg.w + leg.h;
      legs.push(leg);
      for (const [id, r] of Object.entries(places)) {
        if (over(!leg.down ? { ...leg, y: leg.y - 0.02, h: 0.04 } : { ...leg, x: leg.x - 0.02, w: 0.04 }, r)) v.through++;
        if (id !== l.from && id !== l.to) v.clear = Math.min(v.clear, between(leg, r));
      }
    }
    v.detour = Math.max(v.detour, long - Math.max(0, a.x - b.x - b.w, b.x - a.x - a.w) - Math.max(0, a.y - b.y - b.h, b.y - a.y - a.h));
    if (way.words) words.push({ ...way.words, line: l.id });
    if (l.words && !(way.words && way.words.whole !== false)) v.wordless++;
  }
  for (const [i, a] of legs.entries()) {
    for (const b of legs.slice(i + 1)) {
      if (a.line === b.line) continue;
      if (a.down !== b.down) {
        if (crossing(a, b)) v.crossings++;
        continue;
      }
      const [far, both] = a.down ? [Math.abs(a.x - b.x), Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)] : [Math.abs(a.y - b.y), Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)];
      if (both <= 0) continue;
      v.gap = Math.min(v.gap, far);
      if (far < 1) v.onTop++;
    }
  }
  for (const [i, w] of words.entries()) {
    if (Object.values(places).some((r) => over(w, r)) || words.slice(i + 1).some((o) => over(w, o)) || legs.some((o) => o.line !== w.line && crossing(w, o))) v.covered++;
  }
  return v;
}

// How far the lines moved: the greatest distance from a point of the one to the other.
export function shift(a: readonly Pt[], b: readonly Pt[]): number {
  const to = (p: Pt, way: readonly Pt[]) => Math.min(...way.slice(1).map((q, i) => between({ x: p[0], y: p[1], w: 0, h: 0 }, { x: Math.min(way[i]![0], q[0]), y: Math.min(way[i]![1], q[1]), w: Math.abs(q[0] - way[i]![0]), h: Math.abs(q[1] - way[i]![1]) })));
  return Math.max(...a.map((p) => to(p, b)), ...b.map((p) => to(p, a)));
}
