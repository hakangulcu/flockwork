import { describe, expect, it } from 'vitest';
import { frameOf, groupUnder, keepInSight, makeRoom, newSpot, type Area, type Group, type Moved } from './arrange';
import type { Rect } from './layout';

const REM = 10; // the gap is 16, a frame 11 wider than its tasks at the sides and below, and 28 above
const at = (id: string, x: number, y: number, group: string | null = null, w = 100, h = 100): Area => ({ id, x, y, w, h, group });
const after = (areas: readonly Area[], m: Moved): Area[] => areas.map((a) => ({ ...a, ...m.areas[a.id] }));
const over = (a: Rect, b: Rect) => a.x + a.w > b.x && b.x + b.w > a.x && a.y + a.h > b.y && b.y + b.h > a.y;
const room = { width: 1000, height: 600 };

describe('a group', () => {
  it('has a frame around its tasks, which grows with the text, and one of its own size while it is empty', () => {
    const areas = [at('a', 0, 0, 'g'), at('b', 200, 50, 'g'), at('c', 900, 900)];
    expect(frameOf({ id: 'g', at: null }, areas, REM)).toEqual({ x: -11, y: -28, w: 322, h: 189 });
    expect(frameOf({ id: 'g', at: { x: 5, y: 6 } }, [at('c', 0, 0)], 2 * REM)).toEqual({ x: 5, y: 6, w: 480, h: 240 });
  });

  it('takes the task whose title is over it, also back when it was only dragged about inside', () => {
    const frames = new Map([['g', { x: 0, y: 0, w: 300, h: 200 }], ['far', { x: 900, y: 0, w: 300, h: 200 }]]);
    expect(groupUnder(at('t', 240, 100), frames, REM)).toBe('g');
    expect(groupUnder(at('t', 260, 100), frames, REM)).toBeNull(); // most of it is outside
    expect(groupUnder(at('t', 200, 185), frames, REM)).toBeNull(); // only its top edge is in it
  });
});

describe('making room', () => {
  it('moves only what is in the way, by the shortest way, and what that then covers', () => {
    const row = [at('new', 0, 60), at('a', 90, 0), at('b', 206, 0), at('c', 600, 0)];
    // a goes 26 to the right rather than 56 up, b gives way to a, and c is far enough.
    expect(makeRoom(row, [], REM, 'new')).toEqual({ areas: { a: { x: 116, y: 0 }, b: { x: 232, y: 0 } }, groups: {} });
    expect(makeRoom([at('new', 0, 0), at('a', 116, 0)], [], REM, 'new')).toEqual({ areas: {}, groups: {} });
  });

  it('makes room inside a group first, and then moves other groups as a whole', () => {
    const groups: Group[] = [{ id: 'g', at: null }, { id: 'h', at: null }, { id: 'empty', at: { x: 0, y: 160 } }];
    const areas = [at('a', 0, 0, 'g'), at('dropped', 80, 0, 'g'), at('x', 210, 0, 'h'), at('y', 210, 130, 'h')];
    const m = makeRoom(areas, groups, REM, 'dropped');
    expect(m.areas.dropped).toBeUndefined();
    expect(m.areas.a).toEqual({ x: -36, y: 0 });
    expect(m.areas.x!.x).toBe(80 + 100 + 11 + 16 + 11); // its frame clear of the other one's
    expect([m.areas.y!.x - m.areas.x!.x, m.areas.y!.y - m.areas.x!.y]).toEqual([0, 130]);
    expect(m.groups).toEqual({ empty: { x: -49, y: 160 } }); // and that gives way to it
  });

  it('leaves nothing over anything else, whatever was dropped or grew, and is done then', () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let run = 0; run < 300; run++) {
      const groups: Group[] = ['g', 'h', 'i'].map((id) => ({ id, at: { x: random(900), y: random(900) } }));
      const areas = Array.from({ length: 1 + random(14) }, (_, i) => at(`t${i}`, random(900), random(900), [null, 'g', 'h'][random(3)]!, 40 + random(300), 40 + random(300)));
      const first = [null, 'i', 't0'][run % 3]!;
      const m = makeRoom(areas, groups, REM, first);
      const now = after(areas, m);
      const all = groups.map((g) => ({ ...g, at: m.groups[g.id] ?? g.at }));
      if (first) expect(m.areas[first] ?? m.groups[first], `run ${run}: ${first} stays`).toBeUndefined();
      const lists = [[...all.map((g) => frameOf(g, now, REM)), ...now.filter((a) => !a.group)], ...groups.map((g) => now.filter((a) => a.group === g.id))];
      for (const list of lists) for (const [i, a] of list.entries()) for (const b of list.slice(i + 1)) expect(over(a, b), `run ${run}`).toBe(false);
      expect(makeRoom(now, all, REM, first), `run ${run}: nothing left to do`).toEqual({ areas: {}, groups: {} });
    }
  });
});

it('puts what is new where it covers nothing and the map stays the largest: in a gap, else beside or below', () => {
  const one = { w: 100, h: 100 };
  expect(newSpot(one, [], room, REM)).toEqual({ x: 0, y: 0 });
  const wide = [at('a', 0, 0, null, 1200, 200)];
  expect(newSpot(one, wide, room, REM)).toEqual({ x: 0, y: 216 });
  expect(newSpot(one, [at('a', 0, 0, null, 200, 1200)], room, REM)).toEqual({ x: 216, y: 0 });
  expect(newSpot(one, [...wide, at('b', 0, 216), at('c', 400, 216)], room, REM)).toEqual({ x: 116, y: 216 });
});

it('the map moves any way until a corner of an area is left in sight, never to the empty space between two', () => {
  const things = [at('a', 0, 0), at('b', 5000, 0)];
  const v = (tx: number, ty: number, scale = 1) => ({ scale, tx, ty });
  expect(keepInSight(v(400, -10), things, room, REM)).toEqual(v(400, -10));
  expect(keepInSight(v(9000, 9000), things, room, REM)).toEqual(v(920, 520));
  expect(keepInSight(v(-9000, -9000, 0.5), things, room, REM)).toEqual(v(80 - 2550, 30, 0.5));
  expect(keepInSight(v(-1500, 0), things, room, REM)).toEqual(v(-20, 0)); // a is nearer than b
  expect(keepInSight(v(0, 0), things, { width: 100, height: 100 }, REM)).toEqual(v(0, 0)); // a window smaller than that
});
