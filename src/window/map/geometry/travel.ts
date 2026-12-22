// Along a line: for what travels on it, and for drawing it with round corners. Both go exactly the same way.
import type { Pt } from './types';

export interface Stop {
  x: number;
  y: number;
  dx: number; // the direction, as a vector of length 1
  dy: number;
}
export interface Way {
  length: number;
  d: string; // of an SVG path
  at(share: number): Stop; // 0: where it begins, 1: where it ends
}

interface Part extends Stop {
  long: number;
  bend: number; // how far it turns, in radians; 0: straight
  r: number;
}

export function wayOf(pts: readonly Pt[], radius = 0): Way {
  const p = pts.filter((q, i) => !i || Math.hypot(q[0] - pts[i - 1]![0], q[1] - pts[i - 1]![1]) > 1e-6);
  const [x0, y0] = p[0] ?? [0, 0];
  if (p.length < 2) return { length: 0, d: `M${x0} ${y0}`, at: () => ({ x: x0, y: y0, dx: 1, dy: 0 }) };
  const legs = p.slice(1).map((q, i) => {
    const [x, y] = p[i]!;
    const long = Math.hypot(q[0] - x, q[1] - y);
    return { long, dx: (q[0] - x) / long, dy: (q[1] - y) / long };
  });
  const parts: Part[] = [];
  let d = `M${x0} ${y0}`;
  let [x, y] = [x0, y0];
  let cut = 0; // what the corner before took of this leg
  legs.forEach(({ long, dx, dy }, i) => {
    const next = legs[i + 1];
    const bend = next ? Math.atan2(dx * next.dy - dy * next.dx, dx * next.dx + dy * next.dy) : 0;
    const tan = Math.tan(Math.abs(bend) / 2);
    const take = next && Math.abs(bend) < 3 ? Math.min(radius * tan, long / 2, next.long / 2) : 0;
    const straight = long - cut - take;
    if (straight > 1e-9) parts.push({ x, y, dx, dy, long: straight, bend: 0, r: 0 });
    [x, y] = [p[i + 1]![0] - dx * take, p[i + 1]![1] - dy * take];
    d += `L${x} ${y}`;
    if (take > 1e-9) {
      const r = take / tan;
      parts.push({ x, y, dx, dy, long: r * Math.abs(bend), bend, r });
      [x, y] = [p[i + 1]![0] + next!.dx * take, p[i + 1]![1] + next!.dy * take];
      d += `A${r} ${r} 0 0 ${bend > 0 ? 1 : 0} ${x} ${y}`;
    }
    cut = take;
  });
  const length = parts.reduce((sum, a) => sum + a.long, 0);
  const at = (share: number): Stop => {
    let left = Math.min(1, Math.max(0, share)) * length;
    const last = parts.length - 1;
    const i = parts.findIndex((a, k) => k === last || left <= a.long || ((left -= a.long), false));
    const a = parts[i]!;
    if (!a.bend) return { x: a.x + a.dx * left, y: a.y + a.dy * left, dx: a.dx, dy: a.dy };
    const s = Math.sign(a.bend);
    const turn = (s * left) / a.r;
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const [dx, dy] = [a.dx * cos - a.dy * sin, a.dx * sin + a.dy * cos];
    // The middle of the bend lies beside the line; the point turns around it.
    return { x: a.x + s * a.r * (dy - a.dy), y: a.y - s * a.r * (dx - a.dx), dx, dy };
  };
  return { length, d, at };
}
