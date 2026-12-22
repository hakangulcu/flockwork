// Lines that are clear: between the bodies, beside each other, and still where they were when something else changed.
import { setApart, straight, type Track } from './apart';
import type { Drawing, Line, Pen, Places, Pt } from './types';
import { boxesOf, INSET, sideTo, Ways, type Box } from './ways';
import { placeWords } from './words';

export const PEN: Pen = { clear: 12, apart: 8, flow: 'down', least: 48, air: 6 };

const TURNS = 4;

// `before`: what was drawn a moment ago. A line stays as it was as long as it can: when its body grows it only gets longer or
// shorter, and when another body comes too near it steps aside. Without it, all lines are drawn anew.
export function draw(places: Places, lines: readonly Line[], before: Drawing = {}, pen: Partial<Pen> = {}): Drawing {
  const { clear, apart, flow, least, air } = { ...PEN, ...pen };
  const ids = Object.keys(places);
  const index = new Map(ids.map((id, i) => [id, i]));
  const boxes = boxesOf(ids.map((id) => places[id]!), clear);
  const asked = lines.filter((l) => l.from !== l.to && index.has(l.from) && index.has(l.to));
  if (!asked.length) return {};
  const ways = new Ways(boxes, apart, flow);

  const tracks = new Map<string, Track>();
  const anew: { l: Line; a: number; b: number; far: number }[] = [];
  const roomFor = (l: Line) => (l.words ? Math.ceil(l.words.h / 2 + air) + 1 : 0);
  for (const l of asked) {
    const [a, b] = [index.get(l.from)!, index.get(l.to)!];
    const old = before[l.id];
    const kept = old && mend(old.pts, boxes, a, b);
    if (kept) {
      const path = ways.pathOf(kept.pts, a, b);
      tracks.set(l.id, { path, a, b, was: kept.pts, free: kept.moved, words: 0 });
      ways.mark(path, a, b, 1);
    } else {
      const [p, q] = [boxes[a]!, boxes[b]!];
      anew.push({ l, a, b, far: Math.max(0, p.x - q.x - q.w, q.x - p.x - p.w) + Math.max(0, p.y - q.y - q.h, q.y - p.y - p.h) });
    }
  }
  // Who leads whom first, then the short ones: those have the fewest ways to choose from.
  anew.sort((p, q) => Number(q.l.kind === 'leads') - Number(p.l.kind === 'leads') || p.far - q.far);
  // Twice, as the first ones did not know who would come after them.
  for (let pass = 0; pass < 2; pass++) {
    for (const { l, a, b } of anew) {
      const old = tracks.get(l.id);
      if (old && ways.alone(old.path)) continue;
      if (old) ways.mark(old.path, a, b, -1);
      const path = ways.find(a, b, l.kind);
      if (!path) continue;
      ways.mark(path, a, b, 1);
      tracks.set(l.id, { path, a, b, was: null, free: true, words: roomFor(l) });
    }
    if (anew.length < 2) break;
  }

  const drawn = asked.filter((l) => tracks.has(l.id));
  const lay = () => setApart(drawn.map((l) => tracks.get(l.id)!), boxes, ways.xs.mid, ways.ys.mid, apart);
  let laid = lay();
  // Where some came too close to each other, they look for another way.
  for (let turn = 0, now = laid; turn < TURNS && now.close.length; turn++) {
    const all = [...new Set(now.close.map((c) => drawn[c.line]!))];
    const fresh = all.filter((l) => !tracks.get(l.id)!.was); // the others only when that does not help
    const again = fresh.length && turn < 2 ? fresh : all;
    now.close.forEach((c) => ways.avoid(c.leg));
    for (const l of again) {
      const { path, a, b, words } = tracks.get(l.id)!;
      ways.mark(path, a, b, -1);
      const other = ways.find(a, b, l.kind) ?? path;
      ways.mark(other, a, b, 1);
      tracks.set(l.id, { path: other, a, b, was: null, free: true, words });
    }
    now = lay();
    if (now.close.length < laid.close.length) laid = now;
  }
  const { pts } = laid;
  const by = new Map(drawn.map((l, i) => [l.id, pts[i]!]));
  const words = placeWords(drawn, by, boxes, before, air, least);
  return Object.fromEntries(drawn.map((l) => [l.id, { pts: by.get(l.id)!, words: words.get(l.id) ?? null }]));
}

// A line from before, on the bodies as they are now, or null when it needs another way.
function mend(old: readonly Pt[], boxes: readonly Box[], a: number, b: number): { pts: Pt[]; moved: boolean } | null {
  if (old.length < 2) return null;
  const same = (p: Pt, q: Pt, r: Pt, s: Pt) => sideTo(p, q) === sideTo(r, s);
  const pts = old.map(([x, y]): Pt => [x, y]);
  const last = pts.length - 1;
  // Both ends to the edges of their bodies.
  for (const [end, next, i] of [[0, 1, a], [last, last - 1, b]] as const) {
    const [p, q, box] = [pts[end]!, pts[next]!, boxes[i]!];
    const side = sideTo(p, q);
    if (side % 2) p[1] = side === 1 ? box.y + box.h : box.y;
    else p[0] = side === 0 ? box.x + box.w : box.x;
    if (sideTo(p, q) !== side) return null;
  }
  let moved = false;
  for (let turn = 0; turn < 6; turn++) {
    let clean = true;
    for (let k = 0; k < last && clean; k++) {
      const [p, q] = [pts[k]!, pts[k + 1]!];
      const down = p[0] === q[0];
      const [i, o] = down ? [0, 1] : [1, 0];
      const [from, to] = [Math.min(p[o]!, q[o]!), Math.max(p[o]!, q[o]!)];
      let at = p[i]!;
      let hit = false;
      for (const [n, box] of boxes.entries()) {
        const { far } = box;
        if ((k === 0 && n === a) || (k === last - 1 && n === b)) {
          const [side, long] = down ? [box.x, box.w] : [box.y, box.h];
          const inset = Math.min(INSET, long / 4);
          const on = Math.min(Math.floor(side + long - inset), Math.max(Math.ceil(side + inset), at));
          if (on !== at) [at, hit] = [on, true];
          continue;
        }
        const [s1, s2, f1, f2] = down ? [far.y, far.y + far.h, far.x, far.x + far.w] : [far.x, far.x + far.w, far.y, far.y + far.h];
        if (s1 >= to - 0.01 || s2 <= from + 0.01 || at <= f1 + 0.01 || at >= f2 - 0.01) continue;
        [at, hit] = [at - f1 < f2 - at ? Math.floor(f1) : Math.ceil(f2), true];
      }
      if (!hit) continue;
      if (at === p[i]) return null; // from one body into the next
      p[i] = q[i] = at;
      [clean, moved] = [false, true];
    }
    if (clean) {
      const out = straight(pts);
      return same(out[0]!, out[1]!, old[0]!, old[1]!) && same(out.at(-1)!, out.at(-2)!, old.at(-1)!, old.at(-2)!) ? { pts: out, moved } : null;
    }
  }
  return null;
}
