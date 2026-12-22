import { describe, expect, it } from 'vitest';
import { arrange } from '../../shared/arranged';
import type { Project, Task } from '../../shared/protocol';
import { arrangedOf, groupUnder, keepInSight, putDown, standOf, stillOn, stillThere, takeBack, wayInto, wayOut, type Spot } from './arrange';
import { frameOf, placeMap, type AreaBox, type Board, type Kept, type MapArea, type Rect } from './layout';

const ROOM = { width: 1440, height: 780 };
const none: Kept = { order: [], row: 0, places: {}, groupOf: {}, rooms: {}, shown: {}, saw: {} };

// A map as it shows. A box is [x, y], 300 x 200 unless it says more; a group is its tasks, or the corner of an empty one.
type Box = [x: number, y: number, w?: number, h?: number];
function mapOf(boxes: Record<string, Box>, groups: Record<string, string[] | Spot> = {}, slim: string[] = []): Board {
  const areas = Object.entries(boxes).map(([key, [x, y, w = 300, h = 200]]) => ({ key, x, y, w, h, kind: 'task', slim: slim.includes(key) }) as AreaBox);
  const frames = Object.entries(groups).map(([id, g]) => (Array.isArray(g) ? { id, name: id, tasks: g, ...frameOf(areas.filter((a) => g.includes(a.key))) } : { id, name: id, tasks: [], ...g, w: 336, h: 168 }));
  return { x: 0, y: 0, w: 0, h: 0, areas, groups: frames, links: [], kept: none };
}
// What an act stores, in px.
const px = (of: Record<string, Spot | null> | undefined) => Object.fromEntries(Object.entries(of ?? {}).map(([k, p]) => [k, p && [Math.round(p.x * 14), Math.round(p.y * 14)]]));
const all = (b: Board) => Object.fromEntries(b.areas.map((a) => [a.key, { x: a.x, y: a.y }]));

describe('putting something down', () => {
  it('leaves it there and moves only what is in its way, by the shortest way', () => {
    const b = mapOf({ a: [0, 0], b: [324, 0], c: [1000, 0], d: [0, 600] });
    // Over a by 100 px from below: a goes up. b is no more in its way than before.
    expect(px(putDown(b, all(b), 'd', { x: 0, y: 100 })!.places)).toEqual({ d: [0, 100], a: [0, -156] });
    // Close to c, but not over it.
    expect(px(putDown(b, all(b), 'd', { x: 684, y: 0 })!.places)).toEqual({ d: [684, 0] });
  });

  it('gives all the map to the user with the first act, but for what is folded', () => {
    const b = mapOf({ a: [0, 0], b: [324, 0], old: [648, 0, 264, 56] }, { g: { x: 0, y: 256 } }, ['old']);
    const act = putDown(b, {}, 'a', { x: 0, y: 700 })!;
    expect(px(act.places)).toEqual({ a: [0, 700], b: [324, 0] });
    expect(px(act.groups)).toEqual({ g: [0, 256] });
  });

  it('moves a group with its tasks, and another group out of its way as a whole', () => {
    const b = mapOf({ a: [16, 44], b: [340, 44], x: [16, 444], y: [340, 444], z: [1200, 0] }, { g: ['a', 'b'], h: ['x', 'y'] });
    const act = putDown(b, all(b), 'g', { x: 0, y: 200 })!;
    expect(px(act.places)).toEqual({ a: [16, 244], b: [340, 244], x: [16, 560], y: [340, 560] });
    expect(act.tasks).toEqual({});
  });

  it('makes room inside the group that a task comes into, and then around it', () => {
    const b = mapOf({ a: [16, 44], t: [900, 900], n: [360, 0] }, { g: ['a'], left: { x: 0, y: 900 } });
    const act = putDown(b, all(b), 't', { x: 60, y: 60 }, 'g')!;
    expect(act.tasks).toEqual({ t: 'g' });
    const at = px(act.places);
    expect(at.t).toEqual([60, 60]);
    expect(at.a).toEqual([16, -196]); // up, clear of it
    expect(at.n).toEqual([400, 0]); // clear of the frame, which is wider now
    expect(putDown(b, all(b), 'a', { x: 900, y: 0 }, null)!.tasks).toEqual({ a: null });
  });

  it('leaves the place that the user gave to one that something else pushes away for a while', () => {
    // a grew: b stands lower than the user put it.
    const b = mapOf({ a: [0, 0, 300, 400], b: [0, 456], c: [900, 0] });
    const placed = { a: { x: 0, y: 0 }, b: { x: 0, y: 256 }, c: { x: 900, y: 0 } };
    expect(px(putDown(b, placed, 'c', { x: 900, y: 300 })!.places)).toEqual({ c: [900, 300] });
    expect(px(putDown(b, placed, 'c', { x: 200, y: 250 })!.places).b).toBeDefined(); // that place is taken now
  });

  it('does nothing for what has left the map', () => {
    expect(putDown(mapOf({ a: [0, 0] }), {}, 'gone', { x: 0, y: 0 })).toBeNull();
  });
});

// As the window and the engine do it together, on maps of all kinds.
it('shows each thing where it was put, nothing over anything else, and as before once all is undone', () => {
  for (let seed = 1; seed <= 60; seed++) {
    let s = (seed * 2654435761) >>> 0;
    const random = (n: number) => (s = (s * 48271) % 2147483647) % n;
    const project = { id: 'p', name: 'P', groups: [{ id: 'g', name: 'G', at: null }, { id: 'h', name: 'H', at: null }] } as unknown as Project;
    const tasks = Array.from({ length: 3 + random(6) }, (_, i) => ({ id: `t${i}`, projectId: 'p', groupId: [null, null, 'g', 'h'][random(4)] }) as unknown as Task);
    const areas = tasks.map((t): MapArea => ({ key: t.id, name: t.id, kind: 'task', slim: random(5) === 0, chats: Array.from({ length: 1 + random(4) }, (_, i) => ({ id: `${t.id}-${i}`, parent: i ? `${t.id}-0` : null, heights: [92], quiet: false })) }));
    const show = (kept: Kept, hold = true) => placeMap(areas, ROOM, arrangedOf(project, tasks), kept, hold);
    let b = show(none, false);
    const first = b;
    const now = () => structuredClone([project.places ?? {}, project.groups, tasks.map((t) => t.groupId)]);
    const undo: (() => void)[] = [];
    for (let i = 0; i < 5; i++) {
      const whole = random(4) === 0;
      const id = whole ? ['g', 'h'][random(2)]! : tasks[random(tasks.length)]!.id;
      const to = { x: random(2400) - 400, y: random(1600) - 400 };
      const act = putDown(b, arrangedOf(project, tasks).placed, id, to, whole ? null : [null, 'g', 'h'][random(3)]!)!;
      const before = now();
      const was = standOf(project, tasks);
      arrange(project, tasks, act);
      const is = standOf(project, tasks);
      undo.push(() => {
        arrange(project, tasks, takeBack([{ was, is }], project, tasks)!);
        expect(now(), `seed ${seed}, act ${i} undone`).toEqual(before);
      });
      b = show(b.kept);
      const what = `seed ${seed}, act ${i}: ${id}`;
      const at = [...b.areas, ...b.groups].find((x) => ('key' in x ? x.key : x.id) === id)!;
      expect([Math.round(at.x), Math.round(at.y)], what).toEqual([to.x, to.y]);
      const grouped = new Set(b.groups.flatMap((g) => g.tasks));
      const lists: Rect[][] = [[...b.groups, ...b.areas.filter((a) => !grouped.has(a.key))], ...b.groups.map((g) => b.areas.filter((a) => g.tasks.includes(a.key)))];
      for (const list of lists) for (const [n, x] of list.entries()) for (const y of list.slice(n + 1)) expect(x.x + x.w <= y.x || y.x + y.w <= x.x || x.y + x.h <= y.y || y.y + y.h <= x.y, what).toBe(true);
    }
    for (const back of undo.reverse()) back();
    expect(show(first.kept).areas.map((a) => [a.key, a.x, a.y]), `seed ${seed}`).toEqual(first.areas.map((a) => [a.key, a.x, a.y]));
  }
});

it('draws of a map that stands still only who is still there', () => {
  const chat = (id: string) => ({ id, parent: ['a2', 'a3'].includes(id) ? 'a1' : null, heights: [92], quiet: id === 'a4' });
  const area = (key: string, ids: string[], trees: string[] = []): MapArea => ({ key, name: key, kind: key === 'a' ? 'loose' : 'task', slim: false, chats: ids.map(chat), trees: trees.map((id) => ({ id, name: id, depths: [0, 1] })) });
  const groups = [{ id: 'g', name: 'G', tasks: ['b'] }];
  const b = placeMap([area('a', ['a1', 'a2', 'a3', 'a4'], ['a2', 'a3']), area('b', ['b1'])], ROOM, { groups });
  const [box] = b.areas;
  expect([Object.keys(box!.cards), Object.keys(box!.trees), box!.hidden]).toEqual([['a1', 'a2', 'a3'], ['a2', 'a3'], ['a4']]);
  // a2 has no agents any more, a3 and a4 have left, and so has the task b.
  const after = stillOn(b, [area('a', ['a1', 'a2'])]);
  expect(after.areas).toEqual([{ ...box, cards: { a1: box!.cards.a1, a2: box!.cards.a2 }, trees: {}, hidden: [], boss: box!.boss.filter((l) => l.to === 'a2') }]);
  expect(after.groups).toEqual([{ ...b.groups[0], tasks: [] }]);
});

it('leaves out of an act what came or went since', () => {
  const project = { id: 'p', name: 'P', groups: [{ id: 'g', name: 'G', at: null }] } as unknown as Project;
  const act = { places: { t: null, 'term:p': null, gone: { x: 1, y: 1 } }, groups: { g: null, away: null }, tasks: { t: 'g', u: 'away', gone: null } };
  expect(stillThere(project, [{ id: 't' }, { id: 'u' }] as Task[], act)).toEqual({ places: { t: null, 'term:p': null }, groups: { g: null }, tasks: { t: 'g' } });
});

describe('a group', () => {
  it('takes the task when the pointer or the middle of its title is over it', () => {
    const frames = new Map([['g', { x: 0, y: 0, w: 300, h: 200 }]]);
    const task = (x: number, y: number) => ({ x, y, w: 200, h: 200 });
    expect(groupUnder(task(290, 100), { x: 295, y: 110 }, frames)).toBe('g');
    expect(groupUnder(task(190, 100), { x: 380, y: 110 }, frames)).toBe('g');
    expect(groupUnder(task(210, 100), { x: 380, y: 110 }, frames)).toBeNull();
    expect(groupUnder(task(0, 190), { x: 20, y: 210 }, frames)).toBeNull();
  });

  it('gives a task from the menu a free place inside, and one that leaves the nearest outside', () => {
    const b = mapOf({ a: [16, 44], b: [340, 44], t: [0, 900], n: [700, 0] }, { g: ['a', 'b'], empty: { x: 0, y: 1300 } });
    expect(wayInto(b, 'empty', 't')).toEqual({ x: 16, y: 1344 });
    const into = wayInto(b, 'g', 't');
    expect(px(putDown(b, all(b), 't', into, 'g')!.places)).toEqual({ t: [into.x, into.y] });
    const out = wayOut(b, 'b');
    expect(px(putDown(b, all(b), 'b', out)!.places)).toEqual({ b: [out.x, out.y] });
  });
});

it('the map moves any way until a corner of an area is left in sight, never to the empty space between two', () => {
  const room = { width: 1000, height: 600 };
  const things = [{ x: 0, y: 0, w: 200, h: 200 }, { x: 5000, y: 0, w: 200, h: 200 }];
  const v = (tx: number, ty: number, scale = 1) => ({ scale, tx, ty });
  expect(keepInSight(v(400, -10), things, room)).toEqual(v(400, -10));
  expect(keepInSight(v(9000, 9000), things, room)).toEqual(v(888, 488));
  expect(keepInSight(v(-9000, -9000, 0.5), things, room)).toEqual(v(112 - 2600, 12, 0.5));
  expect(keepInSight(v(-1500, 0), things, room)).toEqual(v(-88, 0)); // the first is nearer than the second
});
