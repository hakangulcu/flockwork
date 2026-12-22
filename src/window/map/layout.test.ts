import { describe, expect, it } from 'vitest';
import { fitsIn } from './card';
import { CARD_W, GAP, betweenOf, columnsIn, frameOf, middles, placeMap, sceneOf, type AreaBox, type Arranged, type Board, type MapArea, type MapChat, type MapGroup, type Pt, type Rect } from './layout';
import { crosses, labels, route, type Scene } from './lines';
import { START, fit, reveal } from './view';

const WIDE = 1440;
const ROOM = { width: 1440, height: 780 };
const LOW = [92];
const chat = (id: string, parent: string | null = null, heights: number[] = LOW, quiet = false): MapChat => ({ id, parent, heights, quiet });
const area = (key: string, chats: MapChat[], more: Partial<MapArea> = {}): MapArea => ({ key, name: `Task ${key}`, kind: 'task', slim: false, chats, ...more });
const task = (key: string, kids = 2): MapArea => area(key, [chat(`${key}-lead`), ...Array.from({ length: kids }, (_, i) => chat(`${key}-${i}`, `${key}-lead`))]);

const apart = (a: Rect, b: Rect, by = 0) => a.x + a.w + by <= b.x + 0.01 || b.x + b.w + by <= a.x + 0.01 || a.y + a.h + by <= b.y + 0.01 || b.y + b.h + by <= a.y + 0.01;
const within = (a: Rect, b: Rect) => a.x >= b.x - 0.01 && a.y >= b.y - 0.01 && a.x + a.w <= b.x + b.w + 0.01 && a.y + a.h <= b.y + b.h + 0.01;
const inner = (r: Rect, by = 0.5): Rect => ({ x: r.x + by, y: r.y + by, w: r.w - 2 * by, h: r.h - 2 * by });

// What the map must never draw: areas, frames of groups or cards over each other, anything outside its area, a line through
// a card, a tree of agents or a text, or one that ends elsewhere than at the edge of what it joins.
function expectClean(b: Board, areas: readonly MapArea[], groups: readonly MapGroup[] = []) {
  const groupOf = new Map(b.groups.flatMap((g) => g.tasks.map((k) => [k, g] as const)));
  for (const [i, a] of b.areas.entries()) {
    expect(within(a, groupOf.get(a.key) ?? b), `${a.key} in its place`).toBe(true);
    for (const o of b.areas.slice(i + 1)) expect(apart(a, o, 16), `${a.key} and ${o.key}`).toBe(true);
    for (const g of b.groups) expect(groupOf.get(a.key) === g ? a.y >= g.y + 40 : apart(a, g, 16), `${a.key} and the group ${g.id}`).toBe(true);
    const things = thingsOf(a);
    for (const [n, [k, r]] of things.entries()) {
      expect(within(r, { x: a.x + 16, y: a.y + 16, w: a.w - 32, h: a.h - 32 }), `${k} in ${a.key}`).toBe(true);
      for (const [k2, r2] of things.slice(n + 1)) expect(apart(r, r2, 8), `${k} and ${k2}`).toBe(true);
    }
    for (const l of a.boss) expect(things.filter(([, r]) => crosses(l.pts, [inner(r)])).map(([k]) => k), `line ${l.from} to ${l.to}`).toEqual([]);
  }
  for (const [i, g] of b.groups.entries()) for (const o of b.groups.slice(i + 1)) expect(apart(g, o, 16), `groups ${g.id} and ${o.id}`).toBe(true);
  expect(b.groups.map((g) => g.id).sort()).toEqual(groups.map((g) => g.id).sort());
  for (const l of b.links) expect(b.areas.filter((a) => crosses(l.pts, [inner(a)])).map((a) => a.key), `line ${l.from} to ${l.to}`).toEqual([]);
  // Every chat has a card, or is told as one without; every manager in the same area has its line.
  for (const a of areas) {
    const box = b.areas.find((x) => x.key === a.key)!;
    expect(new Set([...Object.keys(box.cards), ...box.hidden])).toEqual(new Set(a.chats.map((c) => c.id)));
    if (a.kind === 'task' && !a.slim) expect(box.hidden).toEqual([]);
    if (!a.slim) expect(box.hidden.filter((id) => a.chats.find((c) => c.id === id)!.needs), `need the user, in ${a.key}`).toEqual([]);
    for (const c of a.chats) {
      if (box.cards[c.id]) expect(box.cards[c.id]!.h, `${c.id} is as high as its least`).toBeGreaterThanOrEqual(c.heights.at(-1)!);
      if (c.parent && c.parent !== c.id && box.cards[c.id] && box.cards[c.parent] && !looped(a.chats, c)) expect(box.boss.some((l) => l.from === c.parent && l.to === c.id), `${c.parent} manages ${c.id}`).toBe(true);
    }
  }
}
const looped = (chats: MapChat[], c: MapChat) => {
  const seen = new Set<string>();
  for (let at: MapChat | undefined = c; at; at = chats.find((x) => x.id === at!.parent)) {
    if (seen.has(at.id)) return true;
    seen.add(at.id);
  }
  return false;
};
function thingsOf(a: AreaBox): [string, Rect][] {
  if (a.slim || a.kind === 'offer') return [];
  return [['title of ' + a.key, { x: a.x + 16, y: a.y + 16, w: a.w - 32, h: a.head }], ...Object.entries(a.trees).map(([k, r]): [string, Rect] => ['tree of ' + k, r]), ...Object.entries(a.cards)];
}
function expectTalks(s: Scene, pairs: [string, string][], x?: (id: string) => number): Pt[][] {
  const lines = route(s, pairs.map(([a, b]) => (x ? [a, b, [x(a), x(b)]] : [a, b])));
  return lines.flatMap((pts, i) => {
    const [a, b] = pairs[i]!;
    if (!s.cards[a] || !s.cards[b]) {
      expect(pts).toBeNull();
      return [];
    }
    expect(pts, `${a} to ${b}`).not.toBeNull();
    expect(crosses(pts!, s.solids.map((r) => inner(r))), `${a} to ${b} through something`).toBe(false);
    const on = (p: Pt, r: Rect) => within({ x: p[0], y: p[1], w: 0, h: 0 }, r);
    expect([on(pts![0]!, s.cards[a]!), on(pts!.at(-1)!, s.cards[b]!)]).toEqual([true, true]);
    return [pts!];
  });
}
// Within each task from card to card, and between the areas from edge to edge, with a text on each of these.
function expectLines(b: Board, pairs: [string, string][]) {
  const at = new Map(b.areas.flatMap((a) => Object.keys(a.cards).map((id) => [id, a] as const)));
  for (const a of b.areas) expectTalks(sceneOf(a), pairs.filter((p) => p.every((id) => at.get(id) === a)));
  const far = [...new Set(pairs.map((p) => p.map((id) => at.get(id)?.key)).filter(([p, q]) => p && q && p !== q).map((p) => p.join(' ')))].map((k) => k.split(' ') as [string, string]);
  const scene = betweenOf(b);
  const lines = expectTalks(scene, far, (key) => middles(b)('', key));
  const texts = labels(lines.map((pts) => ({ pts, sizes: [{ w: 400, h: 40 }, { w: 160, h: 22 }], solids: scene.solids })), lines).filter((r) => r);
  for (const [i, r] of texts.entries()) expect([...scene.solids, ...texts.slice(i + 1)].every((o) => apart(r!, o!, 7.4)), 'a text on a line').toBe(true);
}

// A small, seeded random number source, so a failing map can be drawn again.
function rng(seed: number) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}
type R = () => number;
const int = (r: R, n: number) => Math.floor(r() * n);
const heights = (r: R) => [LOW, LOW, [110, 92], [176, 152, 110, 92], [152, 110, 92], [190]][int(r, 6)]!;
function randomAreas(r: R): MapArea[] {
  const all: string[] = [];
  return Array.from({ length: 1 + int(r, 12) }, (_, k) => {
    const kind = r() < 0.15 ? 'loose' : r() < 0.08 ? 'offer' : 'task';
    const chats: MapChat[] = [];
    for (let i = kind === 'offer' ? 0 : int(r, r() < 0.1 ? 30 : 7); i > 0; i--) {
      const own = chats.map((c) => c.id);
      const parent = r() < 0.75 && own.length ? own[r() < 0.6 ? 0 : int(r, own.length)]! : r() < 0.05 && all.length ? all[int(r, all.length)]! : null;
      chats.push(needing(chat(`c${k}.${i}`, parent, heights(r), r() < 0.4), r() < 0.1));
    }
    if (chats.length > 1 && r() < 0.05) chats[0] = { ...chats[0]!, parent: chats.at(-1)!.id }; // a loop
    all.push(...chats.map((c) => c.id));
    return area(`a${k}`, chats, { kind, slim: kind !== 'offer' && r() < 0.25, all: r() < 0.3, ...(chats.length && r() < 0.1 ? { trees: [{ id: chats[0]!.id, name: 'A chat with agents', depths: Array.from({ length: 8 + int(r, 60) }, (_, i) => (i ? int(r, 3) : 0)) }] } : {}) });
  });
}
const needing = (c: MapChat, needs: boolean): MapChat => ({ ...c, needs, quiet: c.quiet && !needs });
const pairsOf = (areas: MapArea[], r: R): [string, string][] => {
  const ids = areas.flatMap((a) => a.chats.map((c) => c.id));
  return ids.length < 2 ? [] : Array.from({ length: int(r, 7) }, (): [string, string] => [ids[int(r, ids.length)]!, ids[int(r, ids.length)]!]).filter(([a, b]) => a !== b);
};
// Groups of tasks, and some that the user placed: clear of each other, as the user would.
function randomArranged(areas: MapArea[], r: R): Arranged {
  const tasks = areas.filter((a) => a.kind === 'task').map((a) => a.key);
  const groups = Array.from({ length: int(r, 3) }, (_, i): MapGroup => ({ id: `g${i}`, name: `Group ${i}`, tasks: tasks.splice(0, int(r, 4)) }));
  const placed = Object.fromEntries(tasks.filter(() => r() < 0.4).map((k, i) => [k, { x: -900 + 1200 * i, y: int(r, 600) }]));
  return { groups, placed };
}
const wheres = (b: Board, but?: string) => Object.fromEntries(b.areas.filter((a) => a.key !== but).map((a) => [a.key, [a.x, a.y, a.w, a.h]]));
const tell = (seed: number, f: () => void) => {
  try {
    f();
  } catch (e) {
    throw new Error(`seed ${seed}: ${(e as Error).message}`);
  }
};

describe('the map', () => {
  it('has the master over the middle of its chats, all cards of one width, and an area no higher than what is in it', () => {
    const b = placeMap([task('a'), task('b'), task('c', 4)], { width: 3000, height: 700 });
    const [a, bb, c] = b.areas;
    expect([a!.x, a!.y, bb!.x, bb!.y]).toEqual([0, 0, a!.w + GAP, 0]);
    expect(c!.w).toBeGreaterThan(a!.w * 1.5);
    const [lead, k0, k1] = ['a-lead', 'a-0', 'a-1'].map((id) => a!.cards[id]!);
    expect(k0!.y).toBe(k1!.y);
    expect(lead!.x + lead!.w / 2).toBeCloseTo((k0!.x + k1!.x + k1!.w) / 2);
    expect(b.areas.every((x) => Object.values(x.cards).every((r) => r.w === CARD_W))).toBe(true);
    expect(a!.y + a!.h).toBe(k0!.y + k0!.h + 16);
  });

  it('draws nothing over anything else and no line through a card or a text, whatever the map and what the user arranged', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const r = rng(seed);
      const areas = randomAreas(r);
      const arranged = seed % 2 ? {} : randomArranged(areas, r);
      const b = placeMap(areas, { width: [900, 1100, 1440, 2400, 3458][seed % 5]!, height: 700 }, arranged);
      tell(seed, () => {
        expectClean(b, areas, arranged.groups);
        expectLines(b, pairsOf(areas, r));
      });
    }
  });

  it('shows all of it with Fit, and the names from far can be read, also with 6 tasks and 30 chats on a small screen', () => {
    const areas = Array.from({ length: 6 }, (_, i) => ({ ...task(`t${i}`, 4), chats: task(`t${i}`, 4).chats.map((c, n) => ({ ...c, heights: n % 2 ? [152, 92] : [176, 92] })) }));
    for (const room of [{ width: 1024, height: 640 }, ROOM, { width: 2402, height: 780 }, { width: 3458, height: 850 }]) {
      const b = placeMap(areas, room);
      const v = fit(b, room);
      const [x, y] = [b.x * v.scale + v.tx, b.y * v.scale + v.ty];
      expect(within({ x, y, w: b.w * v.scale, h: b.h * v.scale }, { x: 0, y: 0, w: room.width, h: room.height })).toBe(true);
      expect(Math.min(...b.areas.map((a) => a.w * v.scale)), `${room.width}`).toBeGreaterThan(170);
    }
  });

  it('puts the slim ones together after all others', () => {
    const areas = [task('a'), { ...task('b'), slim: true }, task('c'), { ...task('d'), slim: true }, task('e')];
    const b = placeMap(areas, ROOM);
    const end = Math.max(...b.areas.filter((a) => !a.slim).map((a) => a.y));
    expect(b.areas.filter((a) => a.slim).every((a) => a.y >= end)).toBe(true);
  });

  it('counts the quiet chats outside tasks, and draws the others whole with what started them', () => {
    const chats = [chat('old', null, LOW, true), chat('busy'), chat('starter', null, LOW, true), chat('started', 'starter')];
    const [a] = placeMap([area('t', chats, { kind: 'loose' })], ROOM).areas;
    expect([Object.keys(a!.cards).sort(), a!.hidden]).toEqual([['busy', 'started', 'starter'], ['old']]);
    expect(placeMap([area('t', chats, { kind: 'loose', all: true })], ROOM).areas[0]!.hidden).toEqual([]);
  });

  it('has a card for the chosen one also when it is quiet and nothing is free, and takes no other away', () => {
    const chats = [chat('old', null, LOW, true), ...Array.from({ length: 6 }, (_, i) => chat(`busy${i}`))];
    const areas = [area('t', chats, { kind: 'loose' }), ...['a', 'b', 'c', 'd', 'e', 'f'].map((k) => task(k))];
    const b = placeMap(areas, ROOM);
    expect(b.areas[0]!.hidden).toEqual(['old']);
    const chosen = areas.map((a) => (a.key === 't' ? { ...a, chosen: 'old' } : a));
    for (const after of [placeMap(chosen, ROOM, {}, b.kept, true), placeMap(chosen, ROOM)]) {
      expectClean(after, chosen);
      expect(after.areas[0]!.hidden).toEqual([]);
    }
  });

  it('keeps the buttons of a card in it, however long their names, and puts none in the menu without need', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const r = rng(seed);
      const widths = Array.from({ length: 1 + int(r, 4) }, () => 40 + int(r, 400));
      const room = 150 + int(r, 500);
      const takes = (n: number) => [...widths.slice(0, n), ...(n < widths.length ? [28] : [])].reduce((sum, w) => sum + w + 8, -8);
      const n = fitsIn(widths, room);
      tell(seed, () => {
        expect(n === 1 || takes(n) <= room).toBe(true);
        expect(n === widths.length || takes(n + 1) > room).toBe(true);
      });
    }
  });

  it('lays out 200 chats in 20 ms, with the lines between them', () => {
    const areas = Array.from({ length: 65 }, (_, i) => task(`t${i}`, 2 + (i % 3)));
    const lines = Array.from({ length: 6 }, (_, i): [string, string] => [`t${i * 9}`, `t${i * 7 + 3}`]);
    // The processor's time: the limit is for the code, not for how busy the machine is.
    const spent = () => ((t) => (t.user + t.system) / 1_000)(process.cpuUsage());
    const once = () => {
      const at = spent();
      const b = placeMap(areas, ROOM);
      placeMap(areas, ROOM, {}, b.kept, true);
      route(betweenOf(b), lines);
      return spent() - at;
    };
    let best = Infinity; // other programs may slow down some of the tries
    for (let n = 0; n < 30 && best >= 20; n++) best = Math.min(best, once());
    expect(best).toBeLessThan(20);
  });
});

describe('a map laid out before', () => {
  // One event: a chat gets agents or loses them, goes quiet or wakes up, or needs the user (`calls`); an area folds or opens.
  const event = (areas: MapArea[], r: R, calls: boolean): [MapArea[], string] => {
    const i = int(r, areas.length);
    const a = areas[i]!;
    const n = int(r, Math.max(1, a.chats.length));
    // Its least stays: a card that asks the user something may need more room than there is.
    const next = r() < 0.25 && a.kind !== 'offer' ? { ...a, slim: !a.slim } : { ...a, chats: a.chats.map((c, k) => (k === n ? needing({ ...c, heights: r() < 0.7 ? [...heights(r).slice(0, -1).filter((h) => h > c.heights.at(-1)!), c.heights.at(-1)!] : c.heights, quiet: r() < 0.5 }, calls) : c)) };
    return [areas.map((x, k) => (k === i ? next : x)), a.key];
  };

  it('moves no other area with an event, but for a chat that needs the user, and stays as clean', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const r = rng(seed);
      let areas = randomAreas(r);
      const arranged = seed % 2 ? {} : randomArranged(areas, r);
      let b = placeMap(areas, ROOM, arranged);
      for (let n = 0; n < 8; n++) {
        const calls = r() < 0.2;
        const [next, key] = event(areas, r, calls);
        const after = placeMap(next, ROOM, arranged, b.kept, true);
        tell(seed, () => {
          // One that the user placed stays and opens there, and a group may need another place for its frame.
          if (!calls && !arranged.placed?.[key] && !arranged.groups?.some((g) => g.tasks.includes(key))) expect(wheres(after, key), `${key} changes`).toEqual(wheres(b, key));
          expectClean(after, next, arranged.groups);
          expectLines(after, pairsOf(next, r));
        });
        [areas, b] = [next, after];
      }
    }
  });

  it('lets a chat that comes in push down only what is below, and closes no gap when one goes', () => {
    const areas = ['a', 'b', 'c', 'd', 'e', 'f'].map((k) => task(k));
    const b = placeMap(areas, ROOM);
    const more = areas.map((a) => (a.key === 'b' ? { ...a, chats: [...a.chats, ...['x', 'y', 'z'].map((i) => chat(`b-${i}`, 'b-0'))] } : a));
    const after = placeMap(more, ROOM, {}, b.kept, true);
    expectClean(after, more);
    const moved = after.areas.filter((a, i) => a.y !== b.areas[i]!.y).map((a) => a.key);
    const under = b.areas.filter((a) => a.key !== 'b' && a.x < b.areas[1]!.x + b.areas[1]!.w && b.areas[1]!.x < a.x + a.w).map((a) => a.key);
    expect(moved.every((k) => under.includes(k))).toBe(true);
    expect(after.areas.every((a, i) => a.x === b.areas[i]!.x)).toBe(true);
    const gone = more.filter((a) => a.key !== 'a');
    expect(wheres(placeMap(gone, ROOM, {}, after.kept, true))).toEqual(wheres(after, 'a'));
  });

  it('gives a chat outside tasks that is new or needs the user a card at once, also when nothing is free there; one that wakes up only when it has room', () => {
    const lone = (...chats: MapChat[]) => [area('t', [...chats, ...Array.from({ length: 6 }, (_, i) => chat(`busy${i}`))], { kind: 'loose' }), ...['a', 'b', 'c', 'd', 'e', 'f'].map((k) => task(k))];
    const b = placeMap(lone(chat('old', null, LOW, true)), { width: 1000, height: 1000 });
    expect(placeMap(lone(chat('old')), ROOM, {}, b.kept, true).areas[0]!.hidden).toEqual(['old']);
    const more = lone(chat('old', null, LOW, true), chat('new'));
    const after = placeMap(more, ROOM, {}, b.kept, true);
    expect(after.areas[0]!.hidden).toEqual(['old']);
    expectClean(after, more);
    const asks = lone(needing(chat('old', null, [140]), true));
    const then = placeMap(asks, ROOM, {}, b.kept, true);
    expect(then.areas[0]!.cards.old!.h).toBe(140);
    expectClean(then, asks);
  });

  it('opens an area where it stood, and in order puts everything back', () => {
    const areas = ['a', 'b', 'c', 'd', 'e', 'f'].map((k) => task(k));
    const b = placeMap(areas, ROOM);
    const folded = areas.map((a) => (a.key === 'b' ? { ...a, slim: true } : a));
    const quiet = placeMap(folded, ROOM, {}, b.kept, true);
    expect(wheres(quiet, 'b')).toEqual(wheres(b, 'b'));
    expect(wheres(placeMap(areas, ROOM, {}, quiet.kept, true))).toEqual(wheres(b));
    const byHand = placeMap(folded, ROOM, {}, b.kept);
    expect(wheres(placeMap(areas, ROOM, {}, byHand.kept))).toEqual(wheres(b));
  });

  it('says less on a card where there is no room, and all of it once it is in order again', () => {
    const areas = ['a', 'b', 'c', 'd', 'e', 'f'].map((k) => task(k));
    const room = { width: 1000, height: 1000 };
    const b = placeMap(areas, room);
    const busy = (key: string) => areas.map((a) => (a.key === key ? { ...a, chats: a.chats.map((c) => (c.id === `${key}-0` ? { ...c, heights: [176, 130, 92] } : c)) } : a));
    const high = (x: Board, key = 'a') => x.areas.find((a) => a.key === key)!.cards[`${key}-0`]!.h;
    expect(high(placeMap(busy('a'), room, {}, b.kept, true))).toBe(92);
    expect(high(placeMap(busy('a'), room, {}, b.kept))).toBe(176);
    expect(high(placeMap(busy('f'), room, {}, b.kept, true), 'f')).toBe(176); // nothing is below it
  });

  it('leaves what the user placed where it is, also when all is put in order, and orders the rest around it', () => {
    const areas = ['a', 'b', 'c', 'd', 'e', 'f'].map((k) => task(k));
    const b = placeMap(areas, ROOM);
    // On top of others, and further up and to the left than the map went.
    const twice: Arranged['placed'][] = [{ a: { x: b.areas[4]!.x + 30, y: b.areas[4]!.y - 20 } }, { a: { x: -700, y: -300 }, d: { x: 100, y: 50 } }];
    for (const placed of twice)
      for (const after of [placeMap(areas, ROOM, { placed }), placeMap(areas, ROOM, { placed }, b.kept, true)]) {
        for (const [key, at] of Object.entries(placed!)) expect(after.areas.find((a) => a.key === key)).toMatchObject(at);
        expectClean(after, areas);
        // A new task moves none of them.
        const more = [...areas, task('g')];
        const then = placeMap(more, ROOM, { placed }, after.kept, true);
        expect(wheres(then, 'g')).toEqual(wheres(after));
        expectClean(then, more);
      }
  });

  it('draws a frame around the tasks of a group, also around none, and moves no task when one comes in or the group goes', () => {
    const areas = ['a', 'b', 'c', 'd', 'e', 'f'].map((k) => task(k));
    const groups = [{ id: 'g', name: 'Checkout', tasks: ['b', 'e'] }, { id: 'none', name: 'Later', tasks: [] }];
    const b = placeMap(areas, ROOM, { groups });
    expectClean(b, areas, groups);
    const [g] = b.groups;
    expect(g).toMatchObject({ name: 'Checkout', tasks: ['b', 'e'], ...frameOf(b.areas.filter((a) => ['b', 'e'].includes(a.key))) });
    const more = [{ ...groups[0]!, tasks: ['b', 'e', 'f'] }, groups[1]!];
    const after = placeMap(areas, ROOM, { groups: more }, b.kept, true);
    expectClean(after, areas, more);
    for (const key of ['b', 'e']) expect(wheres(after)[key]).toEqual(wheres(b)[key]);
    expect(wheres(placeMap(areas, ROOM, { groups: [groups[1]!] }, b.kept, true))).toEqual(wheres(b));
  });
});

describe('an unfolded tree of agents', () => {
  it('gets room for whole names where it stands, beside, below and in groups, and touches nothing', () => {
    const wide = (b: Board, key: string) => b.areas.find((a) => a.key === key)!.w;
    for (let seed = 1; seed <= 60; seed++) {
      const r = rng(seed);
      const areas = randomAreas(r).map((a) => ({ ...a, trees: undefined }));
      const arranged = seed % 2 ? {} : randomArranged(areas, r);
      const b = placeMap(areas, ROOM, arranged);
      const a = areas.filter((x) => x.chats.length && !x.slim && x.kind !== 'offer')[int(r, 3)];
      if (!a) continue;
      const next = areas.map((x) => (x === a ? { ...a, trees: [{ id: a.chats[0]!.id, name: 'A chat with agents', depths: Array.from({ length: 41 }, () => int(r, 3)) }] } : x));
      const after = placeMap(next, ROOM, arranged, b.kept, true);
      tell(seed, () => {
        expectClean(after, next, arranged.groups);
        expect(wide(after, a.key)).toBeGreaterThanOrEqual(wide(b, a.key));
      });
    }
    const alone = [task('a')];
    const open = [{ ...alone[0]!, trees: [{ id: alone[0]!.chats[0]!.id, name: 'x', depths: Array<number>(41).fill(0) }] }];
    expect(wide(placeMap(open, ROOM, {}, placeMap(alone, ROOM).kept, true), 'a')).toBeGreaterThan(3 * 340);
  });

  it('stands in columns of about the same length, each from one that the chat started', () => {
    const three = Array.from({ length: 50 }, (_, i) => i % 5 && (i % 5 > 2 ? 2 : 1));
    const { starts, most } = columnsIn(three, 3);
    expect([starts.length, starts.every((s) => !three[s]), most < 25]).toEqual([3, true, true]);
    expect(columnsIn([0, ...Array(49).fill(1)], 3)).toEqual({ starts: [0, 17, 34], most: 17 }); // one started all
  });
});

describe('the view', () => {
  const room = { width: 800, height: 600 };
  it('pans only as far as it takes to show a card', () => {
    const v = START;
    expect(reveal(v, { x: 100, y: 100, w: 200, h: 64 }, room)).toEqual(v);
    const r = reveal(v, { x: 900, y: 700, w: 200, h: 64 }, room);
    expect([900 + 200 + r.tx, 700 + 64 + r.ty]).toEqual([800 - 16, 600 - 16]);
  });
  it('shows all of the map with Fit, never larger than life', () => {
    expect(fit({ w: 300, h: 200 }, room).scale).toBe(1);
    const v = fit({ w: 1360, h: 1800 }, room);
    expect(1800 * v.scale + v.ty).toBeLessThanOrEqual(600);
  });
});
