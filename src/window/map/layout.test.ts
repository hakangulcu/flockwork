import { describe, expect, it } from 'vitest';
import { GAP, bandOf, columnsIn, fitsIn, placeMap, sceneOf, type AreaBox, type Board, type MapArea, type MapChat, type Pt, type Rect } from './layout';
import { crosses, route, type Scene } from './lines';
import { farScene, placeFar, type FarBand, type FarItem } from './projects';
import { START, fit, reveal } from './view';

const WIDE = 1440;
const chat = (id: string, parent: string | null = null, feet: number[] = [], quiet = false): MapChat => ({ id, parent, feet, quiet });
const area = (key: string, chats: MapChat[], more: Partial<MapArea> = {}): MapArea => ({ key, kind: 'task', slim: false, chats, ...more });
const task = (key: string, kids = 2): MapArea => area(key, [chat(`${key}-lead`), ...Array.from({ length: kids }, (_, i) => chat(`${key}-${i}`, `${key}-lead`))]);

const apart = (a: Rect, b: Rect, by = 0) => a.x + a.w + by <= b.x + 0.01 || b.x + b.w + by <= a.x + 0.01 || a.y + a.h + by <= b.y + 0.01 || b.y + b.h + by <= a.y + 0.01;
const within = (a: Rect, b: Rect) => a.x >= b.x - 0.01 && a.y >= b.y - 0.01 && a.x + a.w <= b.x + b.w + 0.01 && a.y + a.h <= b.y + b.h + 0.01;
const inner = (r: Rect, by = 0.5): Rect => ({ x: r.x + by, y: r.y + by, w: r.w - 2 * by, h: r.h - 2 * by });
const headOf = (a: Rect): Rect => ({ x: a.x + 20, y: a.y + 20, w: a.w - 40, h: 24 });

// What the map must never draw: areas or cards over each other, anything outside its area, a line through a card, the agents
// under it or a text.
function expectClean(b: Board, areas: readonly MapArea[]) {
  for (const [i, a] of b.areas.entries()) {
    expect(within(a, { x: 0, y: 0, w: b.w, h: b.h }), `${a.key} on the map`).toBe(true);
    for (const o of b.areas.slice(i + 1)) expect(apart(a, o, GAP), `${a.key} and ${o.key}`).toBe(true);
    const things = thingsOf(a);
    for (const [n, [k, r]] of things.entries()) {
      expect(within(r, { x: a.x + 20, y: a.y + 20, w: a.w - 40, h: a.h - 36 }), `${k} in ${a.key}`).toBe(true);
      for (const [k2, r2] of things.slice(n + 1)) expect(apart(r, r2, 8), `${k} and ${k2}`).toBe(true);
    }
  }
  const things = b.areas.flatMap(thingsOf);
  for (const l of [...b.areas.flatMap((a) => a.boss), ...b.links]) expect(things.filter(([, r]) => crosses(l.pts, [inner(r)])).map(([k]) => k), `line ${l.from} to ${l.to}`).toEqual([]);
  // Every chat has a card, or is told as one without; every manager in the same area has its line.
  for (const a of areas) {
    const box = b.areas.find((x) => x.key === a.key)!;
    expect(new Set([...Object.keys(box.cards), ...box.hidden])).toEqual(new Set(a.chats.map((c) => c.id)));
    if (a.kind === 'task' && !a.slim) expect(box.hidden).toEqual([]);
    for (const c of a.chats) if (c.parent && c.parent !== c.id && box.cards[c.id] && box.cards[c.parent] && !looped(a.chats, c)) expect(box.boss.some((l) => l.from === c.parent && l.to === c.id), `${c.parent} manages ${c.id}`).toBe(true);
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
  return [
    ['title of ' + a.key, headOf(a)],
    ['last line of ' + a.key, bandOf(a)],
    ...Object.entries(a.trees).map(([k, r]): [string, Rect] => ['tree of ' + k, r]),
    ...Object.entries(a.cards).flatMap(([k, c]): [string, Rect][] => [[k, c], ...(c.foot > 8 ? [['agents of ' + k, { x: c.fx, y: c.y + c.h + 8, w: c.fw, h: c.foot - 8 }] as [string, Rect]] : [])]),
  ];
}
function expectTalks(s: Scene, pairs: [string, string][]) {
  const lines = route(s, pairs);
  for (const [i, pts] of lines.entries()) {
    const [a, b] = pairs[i]!;
    if (!s.cards[a] || !s.cards[b]) {
      expect(pts).toBeNull();
      continue;
    }
    expect(pts, `${a} to ${b}`).not.toBeNull();
    expect(crosses(pts!, s.solids.map((r) => inner(r))), `${a} to ${b} through something`).toBe(false);
    const on = (p: Pt, r: Rect) => within({ x: p[0], y: p[1], w: 0, h: 0 }, r);
    expect([on(pts![0]!, s.cards[a]!), on(pts!.at(-1)!, s.cards[b]!)]).toEqual([true, true]);
  }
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
const feet = (r: R) => (r() < 0.6 ? [] : [[176, 36], [148, 124, 36], [92, 36], [36]][int(r, 4)]!);
function randomAreas(r: R): MapArea[] {
  const all: string[] = [];
  return Array.from({ length: 1 + int(r, 12) }, (_, k) => {
    const kind = r() < 0.15 ? 'loose' : r() < 0.08 ? 'offer' : 'task';
    const chats: MapChat[] = [];
    for (let i = kind === 'offer' ? 0 : int(r, r() < 0.1 ? 30 : 7); i > 0; i--) {
      const own = chats.map((c) => c.id);
      const parent = r() < 0.75 && own.length ? own[r() < 0.6 ? 0 : int(r, own.length)]! : r() < 0.05 && all.length ? all[int(r, all.length)]! : null;
      chats.push(chat(`c${k}.${i}`, parent, feet(r), r() < 0.4));
    }
    if (chats.length > 1 && r() < 0.05) chats[0] = { ...chats[0]!, parent: chats.at(-1)!.id }; // a loop
    all.push(...chats.map((c) => c.id));
    return area(`a${k}`, chats, { kind, slim: kind !== 'offer' && r() < 0.25, all: r() < 0.3, ...(chats.length && r() < 0.1 ? { trees: [{ id: chats[0]!.id, depths: Array.from({ length: 8 + int(r, 60) }, (_, i) => (i ? int(r, 3) : 0)) }] } : {}) });
  });
}
const pairsOf = (areas: MapArea[], r: R): [string, string][] => {
  const ids = areas.flatMap((a) => a.chats.map((c) => c.id));
  return ids.length < 2 ? [] : Array.from({ length: int(r, 7) }, (): [string, string] => [ids[int(r, ids.length)]!, ids[int(r, ids.length)]!]).filter(([a, b]) => a !== b);
};
const wheres = (b: Board, but?: string) => Object.fromEntries(b.areas.filter((a) => a.key !== but).map((a) => [a.key, [a.x, a.y, a.w, a.h]]));
const tell = (seed: number, f: () => void) => {
  try {
    f();
  } catch (e) {
    throw new Error(`seed ${seed}: ${(e as Error).message}`);
  }
};

describe('the map', () => {
  it('has a column for every chat side by side, the master over the middle of its chats', () => {
    const b = placeMap([task('a'), task('b'), task('c', 4)], WIDE);
    const [a, bb, c] = b.areas;
    expect([a!.x, a!.y, bb!.y]).toEqual([0, 0, 0]);
    expect(bb!.x).toBe(a!.w + GAP);
    expect(c!.w).toBeGreaterThan(a!.w * 1.5);
    const [lead, k0, k1] = ['a-lead', 'a-0', 'a-1'].map((id) => a!.cards[id]!);
    expect(k0!.y).toBe(k1!.y);
    expect(lead!.x + lead!.w / 2).toBeCloseTo((k0!.x + k1!.x + k1!.w) / 2);
    expect(b.areas.flatMap((x) => Object.values(x.cards)).every((x) => x.w >= 188 && x.w <= 260)).toBe(true);
  });

  it('draws nothing over anything else and no line through a card or a text, whatever the map', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const r = rng(seed);
      const areas = randomAreas(r);
      const b = placeMap(areas, [900, 1100, 1440, 1920, 2560][seed % 5]!);
      tell(seed, () => {
        expectClean(b, areas);
        expectTalks(sceneOf(b), pairsOf(areas, r));
      });
    }
  });

  it('puts the slim ones together after all others', () => {
    const areas = [task('a'), { ...task('b'), slim: true }, task('c'), { ...task('d'), slim: true }, task('e')];
    const b = placeMap(areas, WIDE);
    const end = Math.max(...b.areas.filter((a) => !a.slim).map((a) => a.y + a.h));
    expect(b.areas.filter((a) => a.slim).map((a) => a.y)).toEqual([end + GAP, end + GAP]);
  });

  it('counts the quiet chats outside tasks, and draws the others whole with what started them', () => {
    const chats = [chat('old', null, [], true), chat('busy'), chat('starter', null, [], true), chat('started', 'starter')];
    const [a] = placeMap([area('t', chats, { kind: 'loose' })], WIDE).areas;
    expect([Object.keys(a!.cards), a!.hidden]).toEqual([['busy', 'starter', 'started'], ['old']]);
    expect(placeMap([area('t', chats, { kind: 'loose', all: true })], WIDE).areas[0]!.hidden).toEqual([]);
  });

  it('has a card for the chosen one also when it is quiet and nothing is free, and takes no other away', () => {
    const chats = [chat('old', null, [], true), ...Array.from({ length: 6 }, (_, i) => chat(`busy${i}`))];
    const areas = [area('t', chats, { kind: 'loose' }), ...['a', 'b', 'c', 'd', 'e', 'f'].map((k) => task(k))];
    const b = placeMap(areas, WIDE);
    expect(b.areas[0]!.hidden).toEqual(['old']);
    const chosen = areas.map((a) => (a.key === 't' ? { ...a, chosen: 'old' } : a));
    for (const after of [placeMap(chosen, WIDE, b.kept, true), placeMap(chosen, WIDE)]) {
      expectClean(after, chosen);
      expect(after.areas[0]!.hidden).toEqual([]);
    }
  });

  it('keeps the buttons of a last line in it, however long their names, and puts none in the menu without need', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const r = rng(seed);
      const widths = Array.from({ length: 1 + int(r, 4) }, () => 40 + int(r, 400));
      const [room, name] = [150 + int(r, 500), r() < 0.5 ? 20 + int(r, 52) : 0];
      const takes = (n: number) => [...widths.slice(0, n), ...(n < widths.length ? [32] : []), ...(name ? [name] : [])].reduce((sum, w) => sum + w + 8, -8);
      const n = fitsIn(widths, room, name);
      tell(seed, () => {
        expect(n === 1 || takes(n) <= room).toBe(true);
        expect(n === widths.length || takes(n + 1) > room).toBe(true);
      });
    }
  });

  it('lays out 200 chats in 20 ms, with the lines between them', () => {
    const areas = Array.from({ length: 65 }, (_, i) => task(`t${i}`, 2 + (i % 3)));
    const lines = Array.from({ length: 6 }, (_, i): [string, string] => [`t${i * 9}-0`, `t${i * 7 + 3}-1`]);
    // The processor's time: the limit is for the code, not for how busy the machine is.
    const spent = () => ((t) => (t.user + t.system) / 1_000)(process.cpuUsage());
    const once = () => {
      const at = spent();
      const b = placeMap(areas, WIDE);
      placeMap(areas, WIDE, b.kept, true);
      route(sceneOf(b), lines);
      return spent() - at;
    };
    let best = Infinity; // other programs may slow down some of the tries
    for (let n = 0; n < 30 && best >= 20; n++) best = Math.min(best, once());
    expect(best).toBeLessThan(20);
  });
});

describe('a map laid out before', () => {
  // One event: a chat gets agents or loses them, goes quiet or wakes up; an area folds or opens.
  const event = (areas: MapArea[], r: R): [MapArea[], string] => {
    const i = int(r, areas.length);
    const a = areas[i]!;
    const n = int(r, Math.max(1, a.chats.length));
    const next = r() < 0.25 && a.kind !== 'offer' ? { ...a, slim: !a.slim } : { ...a, chats: a.chats.map((c, k) => (k === n ? { ...c, feet: r() < 0.7 ? feet(r) : c.feet, quiet: r() < 0.5 } : c)) };
    return [areas.map((x, k) => (k === i ? next : x)), a.key];
  };

  it('moves no other area with an event, and stays as clean', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const r = rng(seed);
      let areas = randomAreas(r);
      let b = placeMap(areas, 1440);
      for (let n = 0; n < 8; n++) {
        const [next, key] = event(areas, r);
        const after = placeMap(next, 1440, b.kept, true);
        tell(seed, () => {
          expect(wheres(after, key), `${key} changes`).toEqual(wheres(b, key));
          expectClean(after, next);
          expectTalks(sceneOf(after), pairsOf(next, r));
        });
        [areas, b] = [next, after];
      }
    }
  });

  it('lets a chat that comes in push down only what is below, and closes no gap when one goes', () => {
    const areas = ['a', 'b', 'c', 'd', 'e', 'f'].map((k) => task(k));
    const b = placeMap(areas, WIDE);
    const more = areas.map((a) => (a.key === 'b' ? { ...a, chats: [...a.chats, ...['x', 'y', 'z'].map((i) => chat(`b-${i}`, 'b-0'))] } : a));
    const after = placeMap(more, WIDE, b.kept, true);
    expectClean(after, more);
    const moved = after.areas.filter((a, i) => a.y !== b.areas[i]!.y).map((a) => a.key);
    const under = b.areas.filter((a) => a.key !== 'b' && a.x < b.areas[1]!.x + b.areas[1]!.w && b.areas[1]!.x < a.x + a.w).map((a) => a.key);
    expect(moved.every((k) => under.includes(k))).toBe(true);
    expect(after.areas.every((a, i) => a.x === b.areas[i]!.x)).toBe(true);
    const gone = more.filter((a) => a.key !== 'a');
    expect(wheres(placeMap(gone, WIDE, after.kept, true))).toEqual(wheres(after, 'a'));
  });

  it('gives a new chat outside tasks a card at once, also when nothing is free there; one that wakes up only when it has room', () => {
    const lone = (...chats: MapChat[]) => [area('t', [...chats, ...Array.from({ length: 6 }, (_, i) => chat(`busy${i}`))], { kind: 'loose' }), ...['a', 'b', 'c', 'd', 'e', 'f'].map((k) => task(k))];
    const b = placeMap(lone(chat('old', null, [], true)), WIDE);
    expect(placeMap(lone(chat('old')), WIDE, b.kept, true).areas[0]!.hidden).toEqual(['old']);
    const more = lone(chat('old', null, [], true), chat('new'));
    const after = placeMap(more, WIDE, b.kept, true);
    expect(after.areas[0]!.hidden).toEqual(['old']);
    expectClean(after, more);
  });

  it('opens an area where it stood, and in order puts everything back', () => {
    const areas = ['a', 'b', 'c', 'd', 'e', 'f'].map((k) => task(k));
    const b = placeMap(areas, WIDE);
    const folded = areas.map((a) => (a.key === 'b' ? { ...a, slim: true } : a));
    const quiet = placeMap(folded, WIDE, b.kept, true);
    expect(wheres(placeMap(areas, WIDE, quiet.kept, true))).toEqual(wheres(b));
    const byHand = placeMap(folded, WIDE, b.kept);
    expect(wheres(placeMap(areas, WIDE, byHand.kept))).toEqual(wheres(b));
  });

  it('draws the agents of a chat in the room there is, and in all they want once it is in order again', () => {
    const areas = ['a', 'b', 'c', 'd', 'e', 'f'].map((k) => task(k));
    const b = placeMap(areas, WIDE);
    const busy = areas.map((a) => (a.key === 'a' ? { ...a, chats: a.chats.map((c) => (c.id === 'a-0' ? { ...c, feet: [176, 36] } : c)) } : a));
    const foot = (x: Board) => x.areas[0]!.cards['a-0']!.foot;
    expect(foot(placeMap(busy, WIDE, b.kept, true))).toBe(0);
    expect(foot(placeMap(busy, WIDE, b.kept))).toBe(176);
    const last = areas.map((a) => (a.key === 'f' ? { ...a, chats: a.chats.map((c) => (c.id === 'f-0' ? { ...c, feet: [176, 36] } : c)) } : a));
    expect(placeMap(last, WIDE, b.kept, true).areas[5]!.cards['f-0']!.foot).toBe(176); // nothing is below it
  });
});

describe('the map of all projects', () => {
  const items = (key: string, n: number, more: (i: number) => Partial<FarItem> = () => ({})): FarItem[] => Array.from({ length: n }, (_, i) => ({ key: `${key}${i}`, quiet: false, ...more(i) }));
  const band = (key: string, areas: FarItem[], chats: FarItem[] = [], more: Partial<FarBand> = {}): FarBand => ({ key, all: false, loose: false, areas, chats, ...more });
  const bands = (quiet: string[]) => ['p', 'q'].map((key) => band(key, items(key, 7, (i) => ({ quiet: quiet.includes(key + i) }))));

  it('has a card for every task that is not quiet, and moves none of them when one goes quiet or wakes up', () => {
    const a = placeFar(bands(['p5', 'q0']), WIDE);
    expect(a.bands.map((b) => b.hidden)).toEqual([['p5'], ['q0']]);
    expectTalks(farScene(a), [['p0', 'q3'], ['p1', 'p4'], ['q5', 'p2']]);
    const b = placeFar(bands(['p5', 'p0']), WIDE, a.shown, true);
    const { q0, ...others } = b.cards;
    expect(others).toEqual(a.cards);
    expect(q0).toBeTruthy();
    // One that wakes up takes the place of a quiet one before the band grows.
    const five = placeFar(bands(['p4', 'p5', 'p6']).map((x) => ({ ...x, areas: [...x.areas, ...items(`${x.key}x`, 1)] })), WIDE);
    const c = placeFar(bands(['p0', 'p1', 'p2']), WIDE, five.shown, true);
    expect(Object.keys(c.cards)).toEqual(expect.arrayContaining(['p3', 'p4', 'p5', 'p6']));
  });

  it('has a card for every chat where the tasks leave room, up to two rows, and starts none for chats at rest', () => {
    const rests = (from: number) => (i: number) => ({ rests: i >= from });
    const cards = (b: FarBand) => Object.keys(placeFar([b], WIDE).cards).length;
    expect(cards(band('few', items('t', 4), items('c', 12)))).toBe(8);
    expect(cards(band('many', items('t', 5), items('c', 12)))).toBe(5);
    expect(cards(band('outside', items('t', 1), items('c', 10, rests(1)), { loose: true }))).toBe(4);
    expect(cards(band('outside', items('t', 1), items('c', 10, rests(5)), { loose: true }))).toBe(8);
    const quiet = band('quiet', items('t', 1, () => ({ quiet: true })), items('c', 9, () => ({ quiet: true, rests: true })), { loose: true });
    expect(cards(quiet)).toBe(0);
    const was = placeFar([quiet], WIDE);
    expect(Object.keys(placeFar([{ ...quiet, all: true }], WIDE, was.shown, true).cards)).toHaveLength(9);
  });

  it('loses no chat, and moves no card and no other band with an event', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const r = rng(seed);
      const width = [480, 900, WIDE, 1920, 3400][int(r, 5)]!;
      let id = 0;
      const chatsOf = (n: number) => items(`c${id++}.`, n, () => ({ quiet: r() < 0.3, rests: r() < 0.4 }));
      let all = Array.from({ length: 1 + int(r, 5) }, (_, k) => band(`b${k}`, items(`b${k}.`, 1 + int(r, 9), () => ({ quiet: r() < 0.3 })), chatsOf(int(r, 14)), { loose: r() < 0.4, all: r() < 0.1 }));
      let was = placeFar(all, width);
      for (let e = 0; e < 8; e++) {
        const i = int(r, all.length);
        const anew = r() < 0.2;
        const change = (l: FarItem[]) => l.filter(() => r() > 0.1).map((c) => (r() < 0.3 ? { ...c, quiet: r() < 0.5, rests: r() < 0.5 } : c));
        all = all.map((b, k) => (k === i ? { ...b, areas: change(b.areas), chats: [...change(b.chats), ...(anew ? chatsOf(1 + int(r, 3)) : [])] } : b));
        const now = placeFar(all, width, was.shown, true);
        tell(seed, () => {
          const cards = Object.entries(now.cards);
          for (const [n, [, c]] of cards.entries()) for (const [, o] of cards.slice(n + 1)) expect(apart(c, o, 16)).toBe(true);
          for (const [k, b] of all.entries()) {
            const box = now.bands[k]!;
            const there = (was.shown[b.key]!.chats ? b.chats : b.areas).map((c) => c.key);
            const shown = there.filter((c) => now.cards[c]);
            expect([...shown, ...box.hidden].sort()).toEqual(there.sort());
            expect(shown.every((c) => within(now.cards[c]!, box))).toBe(true);
            expect(shown.every((c) => !was.cards[c] || (was.cards[c]!.x === now.cards[c]!.x && was.cards[c]!.y - was.bands[k]!.y === now.cards[c]!.y - box.y))).toBe(true);
            if (!anew && !b.all) expect([k > i || box.y === was.bands[k]!.y, was.bands[k]!.h <= 64 || box.h === was.bands[k]!.h]).toEqual([true, true]);
          }
          const some = cards.map(([k]) => k);
          expectTalks(farScene(now), some.length < 2 ? [] : Array.from({ length: 4 }, (): [string, string] => [some[int(r, some.length)]!, some[int(r, some.length)]!]).filter(([a, b]) => a !== b));
        });
        was = now;
      }
    }
  });
});

describe('an unfolded tree of agents', () => {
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
