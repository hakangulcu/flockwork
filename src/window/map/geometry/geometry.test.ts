// What every map can rely on, held against 500 invented ones: one alone, a star of 1 with 12, chains, trees of 40, crowds in
// which all talk with all, and swarms.
import { describe, expect, it } from 'vitest';
import { labels, route } from '../lines';
import { dice, invent, linesOf, type Invented } from './check/invented';
import { judge, shift } from './check/measure';
import { draw, PEN } from './lines';
import { GROUND, settle, tidy } from './places';
import { wayOf } from './travel';
import type { Drawing, Line, Places, Pt, Rect } from './types';

const MAPS = Array.from({ length: 500 }, (_, seed) => {
  const map = invent(seed);
  const lines = linesOf(map);
  const places = settle(map.bodies, map);
  return { seed, map, lines, places, drawing: draw(places, lines), roll: dice(seed + 5) };
});

const room = (a: Rect, b: Rect) => Math.max(b.x - a.x - a.w, a.x - b.x - b.w, b.y - a.y - a.h, a.y - b.y - b.h);
function smallestRoom(places: Places): number {
  const all = Object.values(places);
  return Math.min(Infinity, ...all.flatMap((a, i) => all.slice(i + 1).map((b) => room(a, b))));
}
const corner = (places: Places, but?: string) => Object.fromEntries(Object.entries(places).flatMap(([id, r]) => (id === but ? [] : [[id, [r.x, r.y]]])));
const without = (map: Invented, id: string): Invented => ({
  ...map,
  bodies: map.bodies.filter((b) => b.id !== id),
  leads: map.leads.filter((l) => l.from !== id && l.to !== id),
  talks: map.talks.filter((l) => l.from !== id && l.to !== id),
});

// The changes of a day, each on every map.
type Change = (map: Invented, one: string, other: string, places: Places) => Invented;
const CHANGES: Record<string, Change> = {
  'one grows a little': (map, one) => ({ ...map, bodies: map.bodies.map((b) => (b.id === one ? { ...b, w: b.w + 11, h: b.h + GROUND.spare } : b)) }),
  'one comes': (map, one) => ({ ...map, bodies: [...map.bodies, { id: 'new', w: 200, h: 90 }], leads: [...map.leads, { from: one, to: 'new' }] }),
  'one goes': (map, one) => without(map, one),
  'one opens wide': (map, one) => ({ ...map, bodies: map.bodies.map((b) => (b.id === one ? { ...b, h: b.h + 160 } : b)) }),
  'the user puts one over another': (map, one, other, places) => ({ ...map, bodies: map.bodies.map((b) => (b.id === one ? { ...b, at: { x: places[other]!.x + 30, y: places[other]!.y + 20 } } : b)) }),
};
const STILL = ['one grows a little', 'one comes', 'one goes'];

const after = (change: string) =>
  MAPS.flatMap((m) => {
    const pick = () => m.map.bodies[Math.floor(m.roll() * m.map.bodies.length)]!.id;
    const one = pick();
    const map = CHANGES[change]!(m.map, one, pick(), m.places);
    if (!map.bodies.length) return [];
    const places = settle(map.bodies, map, m.places);
    const lines = linesOf(map);
    return [{ ...m, before: m, one, map, places, lines, drawing: draw(places, lines, m.drawing) }];
  });
const CHANGED = Object.fromEntries(Object.keys(CHANGES).map((c) => [c, after(c)]));

describe('places', () => {
  it('leaves room between all, and leads in one direction', () => {
    for (const { map, places } of MAPS) {
      expect(smallestRoom(places), map.name).toBeGreaterThanOrEqual(GROUND.gap + GROUND.spare);
      for (const { from, to } of map.leads) expect(places[to]!.y, `${map.name}: ${from} leads ${to}`).toBeGreaterThan(places[from]!.y + places[from]!.h);
    }
  });

  it.each(Object.keys(CHANGES))('keeps that room, and moves nobody who is not in the way, when %s', (change) => {
    for (const { map, places, before, one } of CHANGED[change]!) {
      expect(smallestRoom(places), map.name).toBeGreaterThanOrEqual(GROUND.gap);
      const was = corner(before.places, one);
      const is = corner(places, one);
      const moved = Object.keys(is).filter((id) => was[id] && was[id].join() !== is[id]!.join());
      if (STILL.includes(change)) expect(moved, map.name).toEqual([]);
      else for (const id of moved) expect(room(places[one]!, { ...before.places[id]!, w: places[id]!.w, h: places[id]!.h }), `${map.name}: ${id}`).toBeLessThan(GROUND.gap);
      const own = map.bodies.find((b) => b.id === one)?.at;
      if (own) expect(places[one], map.name).toMatchObject(own);
    }
  });

  it('gives a newcomer the free ground near the one who started it', () => {
    const far = GROUND.gap + GROUND.spare;
    for (const { map, places, before, one } of CHANGED['one comes']!) {
      const [lead, is] = [places[one]!, places.new!];
      const cost = (r: Rect) => Math.abs(r.x + r.w / 2 - lead.x - lead.w / 2) + (r.y - lead.y - lead.h);
      let least = Infinity;
      for (let y = lead.y + lead.h + far; y < is.y + is.h; y += 20) {
        for (let x = lead.x - 1500; x < lead.x + 1500; x += 20) {
          const r = { ...is, x, y };
          if (cost(r) < least && Object.values(before.places).every((o) => room(r, o) >= far)) least = cost(r);
        }
      }
      // Of two places about as good it takes the one that keeps the map together.
      expect(cost(is), map.name).toBeLessThanOrEqual(least * 1.25 + 40);
    }
  });

  it('puts those near each other who talk much', () => {
    let [knowing, not] = [0, 0];
    // Not the crowds: there all talk with all.
    for (const { map, places } of MAPS.filter((m) => m.map.leads.length)) {
      const blind = settle(map.bodies, { leads: map.leads, talks: [] });
      for (const { from, to, much } of map.talks) {
        knowing += much! * room(places[from]!, places[to]!);
        not += much! * room(blind[from]!, blind[to]!);
      }
    }
    expect(knowing).toBeLessThan(0.92 * not);
  });

  it('tidies up all but the places of the user, and says who goes from where to where, leaders first', () => {
    for (const { map, places, one } of CHANGED['the user puts one over another']!) {
      const { places: now, moves } = tidy(map.bodies, map, places);
      expect(smallestRoom(now), map.name).toBeGreaterThanOrEqual(GROUND.gap);
      expect(now[one], map.name).toEqual(places[one]);
      expect(Object.fromEntries(Object.entries(places).map(([id, r]) => [id, moves.find((m) => m.id === id)?.to ?? r])), map.name).toEqual(now);
      const at = new Map(moves.map((m, i) => [m.id, i]));
      for (const { from, to } of map.leads) if (at.has(from) && at.has(to)) expect(at.get(from), map.name).toBeLessThan(at.get(to)!);
    }
  });
});

describe('lines', () => {
  const all = (what: string, maps: readonly { map: Invented; places: Places; lines: Line[]; drawing: Drawing }[]) => {
    for (const { map, places, lines, drawing } of maps) {
      const name = `${map.name}, ${what}`;
      const v = judge(places, lines, drawing);
      expect(v, name).toMatchObject({ missing: 0, through: 0, covered: 0 });
      expect(v.clear, name).toBeGreaterThanOrEqual(PEN.clear);
      expect(v.gap, name).toBeGreaterThan(PEN.apart * 0.7);
      for (const l of lines) if (drawing[l.id]!.words) expect(drawing[l.id]!.words!.w, name).toBeGreaterThanOrEqual(PEN.least);
    }
  };
  it('never cross a body, and run beside each other with a gap; words cover nothing', () => all('new', MAPS));
  it.each(Object.keys(CHANGES))('do so still when %s', (change) => all(change, CHANGED[change]!));

  it('stay where they were when something else changes', () => {
    for (const change of STILL) {
      let [same, count] = [0, 0];
      for (const { before, drawing, lines, one } of CHANGED[change]!) {
        for (const l of lines) {
          const old = before.drawing[l.id];
          if (!old || l.from === one || l.to === one) continue;
          count++;
          if (shift(old.pts, drawing[l.id]!.pts) < 1) same++;
        }
      }
      expect(same / count, change).toBeGreaterThan(0.97);
    }
  });

  it('cross each other less often than those of today, which also lie on each other and leave some out', () => {
    const sum = { now: 0, today: 0, missing: 0 };
    for (const { places, lines, drawing } of MAPS.slice(0, 60)) {
      const cards = Object.values(places);
      const [x, y] = [Math.min(...cards.map((r) => r.x)), Math.min(...cards.map((r) => r.y))];
      const world = { x, y, w: Math.max(...cards.map((r) => r.x + r.w)) - x, h: Math.max(...cards.map((r) => r.y + r.h)) - y };
      const ways = route({ cards: places, solids: cards, lines: [], borders: [], world }, lines.map((l) => [l.from, l.to] as const));
      const today = judge(places, lines, Object.fromEntries(lines.flatMap((l, i) => (ways[i] ? [[l.id, { pts: ways[i] }]] : []))));
      sum.now += judge(places, lines, drawing).crossings;
      sum.today += today.crossings;
      sum.missing += today.missing;
    }
    expect(sum.now).toBeLessThan(0.8 * sum.today);
    expect(sum.missing).toBeGreaterThan(0);
  });

  it('are the same for the same map, and drawn from left to right too', () => {
    for (const { map, lines, places, drawing } of MAPS.slice(0, 60)) {
      expect(settle(map.bodies, map)).toEqual(places);
      expect(draw(places, lines)).toEqual(drawing);
      const right = settle(map.bodies, map, {}, { flow: 'right' });
      for (const { from, to } of map.leads) expect(right[to]!.x, map.name).toBeGreaterThan(right[from]!.x + right[from]!.w);
      const v = judge(right, lines, draw(right, lines, {}, { flow: 'right' }));
      expect(v, map.name).toMatchObject({ missing: 0, through: 0, covered: 0 });
      expect(v.gap, map.name).toBeGreaterThan(PEN.apart * 0.7);
    }
  });

  it('says how short words must be, or that there is no room at all', () => {
    const lines: Line[] = [{ id: 'l', kind: 'talks', from: 'a', to: 'b', words: { w: 150, h: 18 } }];
    // Two that stand opposite each other: the line between them is as long as the room is.
    const apart = (far: number): Places => ({ a: { x: 0, y: 0, w: 100, h: 60 }, b: { x: 100 + far, y: 0, w: 100, h: 60 } });
    expect(draw(apart(200), lines).l!.words).toMatchObject({ w: 150, whole: true });
    expect(draw(apart(100), lines).l!.words).toEqual({ x: 106, y: 21, w: 88, h: 18, whole: false });
    expect(draw(apart(50), lines).l!.words).toBeNull();
  });

  // 40 bodies and up to 60 lines: 8 ms for all, 2 ms for one change, on a Mac that has nothing else to do. Here only that it stays in that order.
  it('is quick', () => {
    const big = MAPS.filter((m) => m.map.bodies.length === 40).slice(0, 5);
    const best = (f: () => void) => Math.min(...Array.from({ length: 15 }, () => {
      const t = performance.now();
      f();
      return performance.now() - t;
    }));
    for (const { map, places, lines, drawing } of big) {
      const taller = settle(map.bodies.map((b, i) => (i === 7 ? { ...b, h: b.h + 20 } : b)), map, places);
      expect(best(() => draw(settle(map.bodies, map), lines))).toBeLessThan(40);
      expect(best(() => draw(taller, lines, drawing))).toBeLessThan(10);
    }
  });
});

describe('the way along a line', () => {
  it('goes at an even pace from end to end, round corners too, on what is drawn', () => {
    const pts: Pt[] = [[0, 0], [100, 0], [100, 50], [40, 50]];
    expect(wayOf(pts)).toMatchObject({ length: 210, d: 'M0 0L100 0L100 50L40 50' });
    const way = wayOf(pts, 10);
    expect(way.length).toBeCloseTo(210 - 40 + 10 * Math.PI);
    expect(way.at(0)).toEqual({ x: 0, y: 0, dx: 1, dy: 0 });
    const end = way.at(1);
    expect([end.x, end.y, end.dx, end.dy].map((v) => Math.round(v * 1000) / 1000 + 0)).toEqual([40, 50, -1, 0]);
    // The middle of the first corner lies on the circle around (90, 10).
    const bend = way.at((90 + (10 * Math.PI) / 4) / way.length);
    expect([bend.x, bend.y, bend.dx]).toEqual([90 + Math.SQRT1_2 * 10, 10 - Math.SQRT1_2 * 10, Math.SQRT1_2].map((v) => expect.closeTo(v)));
    for (let i = 1; i <= 200; i++) {
      const [p, q] = [way.at((i - 1) / 200), way.at(i / 200)];
      const step = Math.hypot(q.x - p.x, q.y - p.y);
      expect(step).toBeGreaterThan((way.length / 200) * 0.98);
      expect(step).toBeLessThan((way.length / 200) * 1.0001);
      expect(((q.x - p.x) * p.dx + (q.y - p.y) * p.dy) / step).toBeGreaterThan(0.98);
    }
  });
});
