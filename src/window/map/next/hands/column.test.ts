// Who moves for whom: each line of the table in the design notes of the map, and three sentences that hold for every map.
import { expect, it } from 'vitest';
import type { Id } from '../../../../shared/protocol';
import { lay, letGo, rowsOf, type Bunched, type Laid, type Plan, type Unit } from './column';

const LONG = 120_000; // hundreds of maps, all of it calculation: 35 s on a busy Mac
const HALF = 160;
const card = (id: Id, h = 100, kids: Unit[] = []): Unit => ({ id, h, kids, boxes: [[-HALF, -h / 2, HALF, h / 2]], left: HALF, reach: 460 });
const all = (u: Unit): Unit[] => [u, ...u.kids.flatMap(all)];

// A map as one uses it: it remembers how it stood, as the window does.
function mapOf(roots: Unit[], x: Partial<Plan> = {}) {
  const map = {
    plan: { roots, mid: { id: roots[(roots.length - 1) >> 1]!.id, y: 0 }, half: HALF, places: new Map(), groups: [], head: 34, gap: 40, you: { left: 100, card: 300, r: 26 }, talks: new Map(), ...x } as Plan,
    laid: null as unknown as Laid,
    set: (y: Partial<Plan>) => {
      map.plan = { ...map.plan, ...y };
      map.laid = lay(map.plan, map.laid);
      return map;
    },
    y: (id: Id) => Math.round(map.laid.at.get(id)!.y * 10) / 10 + 0,
    ys: (...ids: Id[]) => ids.map(map.y),
    // He takes it so far and lets it go. into: the group it comes into.
    drop: (id: Id, dx: number, dy: number, into: Id | null = null) => {
      const g = map.plan.groups.find((q) => q.id === id);
      const ids = g ? g.chats : [id];
      const its = new Map(ids.map((k) => [k, { x: map.laid.at.get(k)!.x + dx, y: map.laid.at.get(k)!.y + dy }]));
      const units = new Map(map.plan.roots.flatMap(all).map((u) => [u.id, u]));
      const hand = new Set(ids.flatMap((k) => all(units.get(k)!).filter((u) => u.id === k || !map.plan.places.has(u.id)).map((u) => u.id)));
      const put = letGo(map.plan, map.laid, { its, by: { x: dx, y: dy }, hand, group: g?.id ?? null, into });
      const groups = g ? map.plan.groups : map.plan.groups.map((q): Bunched => ({ ...q, chats: [...q.chats.filter((k) => k !== id), ...(q.id === into ? [id] : [])] }));
      return map.set({ groups, places: new Map([...map.plan.places, ...[...put].map(([k, at]) => [k, { x: at.x - HALF, y: at.y - units.get(k)!.h / 2 }] as const)]) });
    },
  };
  return map.set({});
}
// Lets it go with its middle there.
const put = (m: ReturnType<typeof mapOf>, id: Id, x: number, y: number, into: Id | null = null) => m.drop(id, x + HALF - m.laid.at.get(id)!.x, y - m.laid.at.get(id)!.y, into);
const five = (x: Partial<Plan> = {}) => mapOf(['a', 'b', 'c', 'd', 'e'].map((id) => card(id)), x); // 140 apart, c at 0
const grown = (m: ReturnType<typeof mapOf>, id: Id, h: number) => m.set({ roots: m.plan.roots.map((u) => (u.id === id ? card(id, h, [...u.kids]) : u)) });
const pay = (...chats: Id[]) => ({ groups: [{ id: 'pay', chats }] });

it('a chat takes only the height that it needs in each column, and two that talk have the room of their talk, also of two leads', () => {
  const m = mapOf([card('a', 100, [card('a1'), card('a2')]), card('b'), card('c', 100, [card('c1'), card('c2')])]);
  expect(m.ys('a', 'b', 'c')).toEqual([-140, 0, 140]); // b stands beside the others' chats
  expect(m.ys('a1', 'a2', 'c1', 'c2')).toEqual([-210, -70, 70, 210]);
  m.set({ talks: new Map([['a2|c1', 300]]) });
  expect(m.y('c1') - m.y('a2')).toBe(400);
});

it('let go in the column, it stays there: those that it touches go on to their side, and the gap that it left closes', () => {
  expect(five().drop('d', 0, 12).ys('a', 'b', 'c', 'd', 'e')).toEqual([-280, -140, 0, 152, 292]);
  // Between b and c, more on b: b goes up and pushes a on; where d was, e comes nearer.
  expect(five().drop('d', 0, -230).ys('a', 'b', 'd', 'c', 'e')).toEqual([-370, -230, -90, 50, 190]);
  // There is room below: nobody moves for it.
  expect(five().drop('a', 0, 800).ys('b', 'c', 'd', 'e', 'a')).toEqual([-140, 0, 140, 280, 520]);
  // Far to the side with all it leads: only its gap closes.
  const m = mapOf([card('a'), card('b', 100, [card('k')]), card('c'), card('d')], { mid: { id: 'c', y: 0 } }).drop('b', 2000, 0);
  expect([m.ys('a', 'b', 'c', 'd'), m.laid.at.get('k')]).toEqual([[-140, -140, 0, 140], { x: 2000 + HALF + 460 + HALF, y: -140 }]);
  // The middle one: the one above it holds its place, and those below close the gap.
  expect(five().drop('c', 2000, 0).ys('a', 'b', 'd', 'e')).toEqual([-280, -140, 0, 140]);
});

it('let go on a card of a group, its middle decides: nobody above moves, and those below step down and keep their new place', () => {
  const m = () => mapOf(['a', 'b', 'c', 'd', 'x'].map((id) => card(id)), pay('b', 'c')).drop('pay', 1000, 0); // b at -140, c at 0
  expect(put(m(), 'x', 1000, 30, 'pay').ys('b', 'c', 'x')).toEqual([-140, 0, 134]); // lower: directly behind c
  expect(put(m(), 'x', 1000, -30, 'pay').ys('b', 'x', 'c')).toEqual([-140, -6, 128]); // higher: behind b, and c behind it
  const first = put(m(), 'x', 1000, -150, 'pay');
  expect(first.ys('x', 'b', 'c')).toEqual([-150, -16, 118]); // it is the first now
  expect([...first.plan.places.keys()].sort()).toEqual(['b', 'c', 'x']);
  // A group that the app placed counts as placed from then on.
  const own = mapOf(['a', 'b', 'c', 'd', 'x'].map((id) => card(id)), { ...pay('c', 'd'), mid: { id: 'c', y: 0 } });
  const [c, d] = own.ys('c', 'd');
  expect([put(own, 'x', 0, d! + 20, 'pay').ys('c', 'd', 'x'), [...own.plan.places.keys()].sort()]).toEqual([[c, d, d! + 134], ['c', 'd', 'x']]);
});

it('a card of a group that stands lower only while another one is large keeps the place that he gave it, also when he moves all of them', () => {
  const places = new Map([['a', { x: 1000, y: 0 }], ['b', { x: 1000, y: 300 }]]);
  const m = () => grown(mapOf(['a', 'b', 'c', 'd'].map((id) => card(id)), { ...pay('a', 'b'), places, mid: { id: 'c', y: 0 } }), 'a', 358); // b stands at 392 for now
  const saved = (q: ReturnType<typeof mapOf>, ...ids: Id[]) => ids.map((id) => Math.round(q.plan.places.get(id)!.y));
  expect(m().ys('a', 'b')).toEqual([179, 442]);
  const below = put(m(), 'c', 1000, 480, 'pay');
  expect([saved(below, 'a', 'b', 'c'), grown(below, 'a', 100).ys('a', 'b', 'c')]).toEqual([[0, 300, 526], [50, 350, 576]]);
  // Above b it steps down for the card that he let go.
  expect(saved(put(m(), 'c', 1000, 420, 'pay'), 'a', 'c', 'b')).toEqual([0, 392, 526]);
  // Above a both step down, as far from each other as he put them.
  expect(saved(put(m(), 'c', 1000, 40, 'pay'), 'c', 'a', 'b')).toEqual([-10, 124, 424]);
  expect(saved(m().drop('pay', 0, 40), 'a', 'b')).toEqual([40, 340]);
  // The whole group stands lower for now: what he lets go goes with it, and the one above stands still.
  const under = mapOf(['a', 'b', 'c', 'd'].map((id) => card(id)), { ...pay('a', 'b'), places: new Map([...places, ['d', { x: 1000, y: -150 }]]), mid: { id: 'c', y: 0 } });
  expect(under.ys('d', 'a', 'b')).toEqual([-100, 68, 368]); // with room for its name
  expect(put(under, 'c', 1000, 400, 'pay').ys('d', 'a', 'b', 'c')).toEqual([-100, 68, 368, 502]);
  expect(saved(under, 'a', 'b')).toEqual([0, 300]);
});

it('of two that he placed the upper one stands still, also of two groups; the lower one goes down for as long as that is so', () => {
  const m = five().drop('a', 1000, 0).drop('e', 1000, -a0()); // a at -280, e lower on it
  expect(m.ys('a', 'e')).toEqual([-280, -146]);
  m.drop('b', 1000, -170); // its middle is higher than that of a
  expect([m.ys('b', 'a', 'e'), m.plan.places.get('a')!.y]).toEqual([[-310, -176, -42], -330]);
  expect(m.drop('b', 1000, 0).ys('a', 'e')).toEqual([-280, -146]);
  const two = mapOf(['a', 'b', 'c', 'd', 'e'].map((id) => card(id)), { groups: [{ id: 'g', chats: ['a', 'b'] }, { id: 'h', chats: ['d', 'e'] }] }).drop('g', 1000, 0);
  const [a, b] = two.ys('a', 'b');
  expect(two.drop('h', 1000, b! - two.y('d') + 20).ys('a', 'b', 'd')).toEqual([a, b, b! + 100 + 34 + 34]); // with room for its name
});
const a0 = () => 540;

it('a card that he moved a little keeps its room: only those that it presses move, as far as it presses, and no lead because of a led one', () => {
  expect(five().drop('d', 0, 12).ys('a', 'b', 'c', 'd', 'e')).toEqual([-280, -140, 0, 152, 292]);
  expect(five().drop('d', 60, -90).ys('a', 'b', 'c', 'd', 'e')).toEqual([-370, -230, -90, 50, 280]); // d covers a part of its place, so e stands still
  expect(five().drop('d', 60, -90).drop('d', -60, 90).ys('a', 'b', 'c', 'd', 'e')).toEqual([-280, -140, 0, 140, 280]);
  const m = () => mapOf(['a', 'b', 'c'].map((id) => card(id, 100, [1, 2, 3].map((i) => card(id + i)))));
  const was = m().laid.at;
  const [b, c] = [m().drop('b1', 0, 12).laid.at, m().drop('b2', 2000, 0).laid.at];
  for (const id of ['a', 'b', 'c', 'a1', 'a3']) expect([id, b.get(id)]).toEqual([id, was.get(id)]);
  for (const id of ['b2', 'b3', 'c1']) expect([id, b.get(id)!.y - was.get(id)!.y]).toEqual([id, 12]); // one presses the next
  // The middle one of a led column went: the one above it holds its place, those below come nearer, and the leads stand still.
  for (const id of ['a', 'b', 'c', 'b1']) expect([id, c.get(id)]).toEqual([id, was.get(id)]);
  expect(was.get('b3')!.y - c.get('b3')!.y).toBe(140);
  const more = m().drop('b2', 2000, 0);
  more.set({ roots: more.plan.roots.map((u) => (u.id === 'b' ? card('b', 100, [...u.kids, card('b4'), card('b5')]) : u)) });
  expect(more.y('b3') - more.y('b1')).toBe(140); // b1 goes on holding it
});

it('whom a lead brings along gives way to the chats of leads that he placed before: a small move takes nobody elsewhere', () => {
  for (const dy of [12, -12]) {
    const m = mapOf([card('a'), card('b', 100, [card('b1'), card('b2'), card('b3')]), card('c', 100, [card('c1'), card('c2')])]).drop('c', 0, -60);
    const was = m.ys('a', 'c', 'c1', 'c2');
    expect(m.drop('b', 0, dy).ys('c1', 'c2')).toEqual(was.slice(2));
    expect(m.drop('b', 0, dy).ys('c1', 'c2')).toEqual(was.slice(2));
  }
});

it('taken away one after the other: who holds the middle stands still, and no gap that closed opens again, also when a chat goes', () => {
  const m = five().drop('b', 2000, 0); // c holds the middle
  expect(m.ys('a', 'c', 'd', 'e')).toEqual([-140, 0, 140, 280]);
  expect(m.drop('c', 2600, 0).ys('a', 'd', 'e')).toEqual([-140, 0, 140]); // now a, where it stands
  expect(m.drop('a', 3200, 0).ys('d', 'e')).toEqual([0, 140]);
  expect(m.drop('d', 3800, 0).ys('e')).toEqual([140]);
  // Leads with those that they lead, and one of the middle goes: what stands there now does not move.
  const three = () => mapOf(['a', 'b', 'c'].map((id) => card(id, 100, [1, 2, 3].map((i) => card(id + i)))));
  const still = (q: ReturnType<typeof mapOf>, act: () => unknown, ...ids: Id[]) => {
    const was = q.ys(...ids);
    act();
    expect(q.ys(...ids)).toEqual(was);
  };
  const q = three().drop('b', 2000, 0);
  still(q, () => q.drop('b1', 5000, 0), 'a', 'c', 'a1', 'c3');
  const [a, c1] = q.ys('a', 'c1');
  still(q, () => q.drop('c', 3500, 0), 'a', 'a1', 'a3');
  expect(q.ys('a')).toEqual([a]);
  const n = three().drop('b', 2000, 0);
  still(n, () => n.drop('a', 3500, 0), 'c', 'c1', 'c3');
  expect(n.y('c1')).toBe(c1);
  const gone = three().drop('b', 2000, 0);
  still(gone, () => gone.set({ roots: gone.plan.roots.slice(1) }), 'c', 'c1', 'c3');
});

it('he stands still: a card let go on him goes directly above or below him, its middle decides, or to the other side when that one is taken', () => {
  const m = five();
  const { x, y } = m.laid.him;
  expect(x).toBeLessThan(-HALF);
  const on = (dy: number) => put(five(), 'e', x - HALF, y + dy);
  expect([on(-5).ys('e'), on(5).ys('e'), on(5).laid.him]).toEqual([[y - 26 - 34 - 50], [y + 26 + 34 + 50], m.laid.him]);
  expect(put(on(5), 'a', x - HALF, y + 10).ys('e', 'a')).toEqual([110, -110]);
  // Below him words may stand: how many older chats there are.
  const older = (dy: number) => put(five({ you: { left: 100, card: 300, r: 26, foot: 30 } }), 'e', x - HALF, y + dy).y('e');
  expect([older(-5), older(5)]).toEqual([y - 26 - 34 - 50, y + 26 + 30 + 34 + 50]);
  // Also whom a card leads that he placed before him.
  const led = mapOf([card('p', 100, [card('k')]), card('q'), card('r')]);
  led.drop('p', led.laid.him.x - led.laid.at.get('k')!.x, -led.y('p'));
  expect(Math.abs(led.y('k'))).toBeGreaterThanOrEqual(26 + 40 + 50 - 1);
});

it('from the first card that he places he stands still, whoever comes, goes or grows; settled anew only when nothing is placed, and when the map opens', () => {
  const m = five();
  const { x, y } = m.laid.him;
  put(m, 'e', x - HALF, y + 5); // directly below him
  const [was, saved] = [m.y('e'), new Map(m.plan.places)];
  const roots = m.plan.roots;
  const news: Unit[][] = [[...roots, card('new')], [...roots, card('new'), card('f'), card('g', 400)], roots.slice(1), roots.map((u) => (u.id === 'a' ? card('a', 700) : u))];
  for (const now of news) expect([m.set({ roots: now }).ys('e'), m.laid.him]).toEqual([[was], { x, y }]);
  // Sideways the same: to the left when his column needs the room, and not back.
  const wing = (u: Unit): Unit => ({ ...u, left: HALF + 300, boxes: [...u.boxes, [-HALF - 300, -50, -HALF, 50]] });
  const wings = mapOf(roots.map(wing));
  const near = put(wings, 'e', -2000, 0).laid.him;
  const left = wings.set({ roots: roots.map((u) => (u.id === 'b' ? u : wing(u))) }).laid.him;
  expect([left.x < near.x, left.y, wings.set({ roots: roots.map(wing) }).laid.him]).toEqual([true, near.y, left]);
  m.set({ roots });
  // The map opens again, with more chats above: the card stands where he put it, and he at the free height nearest to the middle.
  const more = { ...m.plan, roots: [card('p'), card('q', 300), ...roots] };
  const again = lay(more, null);
  const middle = lay({ ...more, places: new Map() }, null).him;
  expect([again.at.get('e')!.y - 50, middle.y < y]).toEqual([saved.get('e')!.y, true]);
  expect(again.him.y).toBe(Math.min(middle.y, saved.get('e')!.y - 34 - 26));
  expect(lay({ ...more, places: new Map([['e', { x: x - HALF, y: middle.y - 60 }]]) }, null).him.y).toBe(middle.y + 40 + 34 + 26);
  expect(m.set({ roots: more.roots, places: new Map() }).laid.him).toEqual(middle);
});

it('one that grows keeps its upper left corner when he placed it, and those behind it go outward; nobody passes what he placed', () => {
  const m = five().drop('d', 0, 12);
  expect(grown(m, 'd', 200).ys('a', 'b', 'c', 'd', 'e')).toEqual([-280, -140, 0, 202, 392]);
  // One of the app, with no room before the one that he placed: the middle one gives way by what is missing.
  expect(grown(five().drop('d', 0, 12), 'c', 200).ys('a', 'b', 'c', 'd', 'e')).toEqual([-368, -228, -38, 152, 330]);
});

it('no room between two that he placed: nobody goes past, the lower one goes down by what is missing for as long as that is so, and its place is kept', () => {
  const tight = () => five().drop('b', 0, 0).drop('e', 0, -20); // c and d between them, 10 too low for e
  expect(tight().ys('a', 'b', 'c', 'd', 'e')).toEqual([-280, -140, 0, 140, 280]);
  // One between them grows: nobody goes farther than that, and all come back to the pixel. The saved place stays.
  const m = five().drop('b', 0, 0).drop('e', 0, 12);
  const [was, saved] = [m.ys('a', 'b', 'c', 'd', 'e'), new Map(m.plan.places)];
  const now = grown(m, 'c', 230).ys('a', 'b', 'c', 'd', 'e');
  expect(now).toEqual([-345, -140, 65, 270, 410]); // a: behind the room of b
  expect([grown(m, 'c', 100).ys('a', 'b', 'c', 'd', 'e'), m.plan.places]).toEqual([was, saved]);
  // Another drop while it stands lower, and its Undo: it keeps its room and who stands above it, and nothing is written for it.
  grown(m, 'c', 230);
  const before = m.plan.places;
  m.drop('a', 2000, 0);
  expect([m.ys('b', 'c', 'd', 'e'), m.plan.places.get('e')]).toEqual([now.slice(1), saved.get('e')]);
  expect(m.set({ places: before }).ys('a', 'b', 'c', 'd', 'e')).toEqual(now);
  // Opened again while it is so, nobody has seen an order yet: what he placed stands where he put it, and goes on standing there.
  m.laid = null as unknown as Laid;
  for (const _ of [1, 2]) expect(m.set({}).ys('b', 'e')).toEqual([was[1], was[4]]);
  // Only a group, or a chat with those that it leads, moves as one: there the outermost goes past.
  const one = mapOf(['a', 'b', 'c', 'd', 'e'].map((id) => card(id)), pay('b', 'd')).drop('pay', 0, 0);
  expect(one.y('c') < one.y('b')! || one.y('c') > one.y('d')!).toBe(true);
});

it('somebody new moves nobody: he comes outermost, also beyond what he placed there, and in a group below its last card', () => {
  const m = five().drop('d', 0, 12);
  const was = m.ys('a', 'b', 'c', 'd', 'e');
  m.set({ roots: [...m.plan.roots, card('new')] });
  expect(m.ys('a', 'b', 'c', 'd', 'e', 'new')).toEqual([...was, was[4]! + 140]);
  // Far below there is room before the one that he placed, directly below there is none.
  for (const [y, to] of [[600, 420], [430, 570]] as const) {
    const n = five();
    put(n, 'a', HALF, y);
    n.set({ roots: [...n.plan.roots, card('new')] });
    expect([y, n.ys('b', 'c', 'd', 'e', 'a', 'new')]).toEqual([y, [-140, 0, 140, 280, y, to]]);
  }
  const g = mapOf(['a', 'b', 'c', 'd', 'e'].map((id) => card(id)), pay('d', 'e')).drop('pay', 1000, 0);
  const [d, e] = g.ys('d', 'e');
  g.set({ roots: [...g.plan.roots, card('new')], ...pay('new', 'd', 'e') });
  expect(g.ys('d', 'e', 'new')).toEqual([d, e, e! + 134]);
});

it('a group in which he placed nothing stands in the column where its chat nearest to the middle is, also in one behind his; Tidy up brings it back there', () => {
  const m = five(pay('a', 'd'));
  expect(m.ys('b', 'c', 'a', 'd', 'e')).toEqual([-140, 0, 174, 314, 454]);
  const was = m.ys('a', 'b', 'c', 'd', 'e');
  m.drop('pay', 900, 300).drop('b', 40, 500);
  expect(m.ys('a', 'd')).toEqual([474, 614]);
  expect(m.set({ places: new Map() }).ys('a', 'b', 'c', 'd', 'e')).toEqual(was);
  // Of two leads: at the one that is nearer to the middle.
  const led = mapOf([card('a', 100, [card('a1'), card('a2')]), card('b', 100, [card('b1'), card('b2')])], { ...pay('a1', 'b2'), mid: { id: 'b', y: 0 } });
  expect([led.laid.at.get('a1')!.x, led.y('b1') < led.y('a1'), led.y('b2') - led.y('a1')]).toEqual([led.laid.at.get('b1')!.x, true, 140]);
  // Each waits for a chat in the other one: both stand somewhere.
  const ring = mapOf([card('r', 100, [card('b', 100, [card('a')])]), card('s', 100, [card('d', 100, [card('e')])])], { groups: [{ id: 'g', chats: ['a', 'd'] }, { id: 'h', chats: ['b', 'e'] }] });
  expect(ring.laid.at.size).toBe(6);
});

it('each chat stands in exactly one column, however the groups cross each other, also below who leads them', () => {
  // Each group stands with a chat of the other one: a and d in g, b and e in h.
  const ring = mapOf([card('r', 100, [card('b', 100, [card('a')]), card('d', 100, [card('e')])])], { groups: [{ id: 'g', chats: ['a', 'd'] }, { id: 'h', chats: ['b', 'e'] }] });
  expect([ring.laid.at.size, lie(ring)]).toEqual([5, []]);
  for (let map = 1; map <= 1500; map++) {
    const any = dice(map);
    let n = 0;
    const tree = (deep: number): Unit => card(`c${n++}`, 100, Array.from({ length: deep ? any(4) : 0 }, () => tree(deep - 1)));
    const roots = Array.from({ length: 1 + any(3) }, () => tree(3));
    const ids = roots.flatMap(all).map((u) => u.id);
    const parent = new Map(roots.flatMap(all).flatMap((u) => u.kids.map((k) => [k.id, u.id])));
    const groups: Bunched[] = Array.from({ length: 2 + any(3) }, (_, i) => ({ id: `g${i}`, chats: [] }));
    for (const id of ids) {
      const chats = groups[any(groups.length + 1)]?.chats as Id[] | undefined;
      let by: Id | undefined = id; // in a group is nobody whom one in it leads
      while ((by = parent.get(by)) && !chats?.includes(by));
      if (chats && !by) chats.push(id);
    }
    const its = groups.filter((g) => g.chats.length);
    const m = mapOf(roots, { groups: its });
    const rows = [...rowsOf(roots, m.plan.mid!.id, new Map(), its).values()].flatMap((row) => row.map((e) => e.id));
    expect([map, rows.sort(), lie(m)]).toEqual([map, [...ids].sort(), []]);
  }
});

/* ---------- any map ---------- */

// 2 to 8 leads, some of them with a wing, and whom they lead.
function someMap(any: (n: number) => number): Unit[] {
  let n = 0;
  const tree = (deep: number): Unit => {
    const kids = Array.from({ length: deep ? any(4) : 0 }, () => tree(deep - 1));
    const u = card(`c${n++}`, 80 + any(160), kids);
    return any(6) ? u : { ...u, left: HALF + 300, boxes: [...u.boxes, [-HALF - 300, -any(300), -HALF, any(300)]] };
  };
  return Array.from({ length: 2 + any(7) }, () => tree(any(3) ? 1 : 2));
}
const dice = (map: number) => {
  let seed = map * 7919;
  return (n: number) => Math.floor(((seed = (seed * 16807) % 2147483647) / 2147483647) * n);
};

it('any map in which he placed nothing yet: moved a little, nobody goes farther than the card; taken away, nobody farther than the step to the next one', () => {
  for (let map = 1; map <= 150; map++) {
    const roots = someMap(dice(map));
    const row = (id: Id): readonly Unit[] => [roots, ...roots.flatMap(all).map((u) => u.kids as Unit[])].find((k) => k.some((u) => u.id === id))!;
    const led = (id: Id) => all(roots.flatMap(all).find((u) => u.id === id)!).map((u) => u.id);
    const { laid } = mapOf(roots);
    for (const { id } of roots.flatMap(all)) {
      const its = row(id);
      const leads = roots.filter((u) => !its.includes(u));
      const i = its.findIndex((u) => u.id === id);
      const y = (k: Id) => laid.at.get(k)!.y;
      const edge = (u: Unit, far: 1 | 3) => y(u.id) + (far === 1 ? Math.min : Math.max)(...u.boxes.map((b) => b[far]));
      const steps = its.flatMap((u, k) => (k === i + 1 ? [edge(u, 1) - edge(its[i]!, 1)] : k === i - 1 ? [edge(its[i]!, 3) - edge(u, 3)] : []));
      for (const [dx, dy, most] of [[0, 12, 12], [0, -12, 12], [0, 60, 60], [0, -60, 60], [6000, 0, Math.max(0, ...steps)], [-6000, 0, Math.max(0, ...steps)]] as const) {
        const { at, him } = mapOf(roots).drop(id, dx, dy).laid;
        expect([map, id, dx, dy, him]).toEqual([map, id, dx, dy, laid.him]);
        for (const [k, q] of at) if (!led(id).includes(k)) expect([map, id, dx, dy, k, q.x === laid.at.get(k)!.x && Math.abs(q.y - y(k)) <= most + 0.01]).toEqual([map, id, dx, dy, k, true]);
        if (its !== roots && dx) for (const u of leads) expect([map, id, dx, u.id, at.get(u.id)!.y]).toEqual([map, id, dx, u.id, y(u.id)]);
      }
    }
  }
}, LONG);

const boxes = (m: ReturnType<typeof mapOf>) => new Map(m.plan.roots.flatMap(all).map((u) => [u.id, u.boxes.map((b) => [b[0] + m.laid.at.get(u.id)!.x, b[1] + m.laid.at.get(u.id)!.y, b[2] + m.laid.at.get(u.id)!.x, b[3] + m.laid.at.get(u.id)!.y] as const)] as const));
const lie = (m: ReturnType<typeof mapOf>) => {
  const b = [...boxes(m)];
  return b.flatMap(([p, ps], i) => b.slice(i + 1).filter(([, qs]) => ps.some((x) => qs.some((y) => x[0] < y[2] - 1 && y[0] < x[2] - 1 && x[1] < y[3] - 1 && y[1] < x[3] - 1))).map(([q]) => `${p} on ${q}`));
};
const inOneColumn = (m: ReturnType<typeof mapOf>, p: Id, q: Id) => Math.abs(m.laid.at.get(p)!.x - m.laid.at.get(q)!.x) < 2 * HALF;

it('any map with 1 to 4 cards placed near each other: moved a little again, or grown, nobody goes farther; opened again, they stand where he put them', () => {
  const rooms = (m: ReturnType<typeof mapOf>) => [...m.laid.took].map(([id, q]) => [id, q.gone].join()).sort();
  for (let map = 1; map <= 200; map++) {
    const any = dice(map);
    const roots = [...someMap(any), card('z'), card('y')];
    const units = roots.flatMap(all);
    const rows = [roots, ...units.map((u) => u.kids as Unit[])].filter((q) => q.length > 1);
    const row = any(3) ? roots : rows[any(rows.length)]!;
    const [k, i] = [1 + any(4), any(row.length)];
    const near = row.slice(Math.max(0, i - k + 1), i + 1).map((u) => u.id);
    const m = () => near.reduce((q, id, n) => q.drop(id, n % 2 ? 0 : (map % 300) - 150, ((map * 37 + n * 101) % 360) - 180), mapOf(roots));
    const was = m().laid;
    const most = (q: ReturnType<typeof mapOf>, but: readonly Id[]) => Math.max(0, ...[...q.laid.at].filter(([id]) => !but.includes(id)).map(([id, { y }]) => Math.abs(y - was.at.get(id)!.y)));
    for (const id of near) {
      const led = all(units.find((u) => u.id === id)!).map((u) => u.id);
      for (const d of [12, -12, 60, -60]) {
        const [before, q] = [rooms(m()), m().drop(id, 0, d)];
        if (rooms(q).join() === before.join()) expect([map, id, d, most(q, led) <= Math.abs(d) + 0.5]).toEqual([map, id, d, true]);
      }
    }
    const one = units[any(units.length)]!.id;
    const larger = (u: Unit): Unit => ({ ...u, ...(u.id === one && { h: u.h + 130, boxes: [[-HALF, -u.h / 2 - 65, HALF, u.h / 2 + 65], ...u.boxes.slice(1)] }), kids: u.kids.map(larger) });
    const q = m().set({ roots: roots.map(larger) });
    expect([map, one, most(q, []) <= 130.5, most(q.set({ roots }), []) < 0.5]).toEqual([map, one, true, true]);
    const again = lay(q.plan, null);
    for (const id of near) if (Math.abs(was.at.get(id)!.y - q.plan.places.get(id)!.y - units.find((u) => u.id === id)!.h / 2) < 0.1) expect([map, id, again.at.get(id)]).toEqual([map, id, was.at.get(id)]);
  }
}, LONG);

it('200 maps with 10 drops each: what he placed stands still, nobody above moves in a group, the order stays, no card lies on another one, and he does not move', () => {
  // In the last two somebody new came where some had already gone past a card for want of room.
  for (const map of [...Array.from({ length: 200 }, (_, i) => i + 1), 663, 2092]) {
    const any = dice(map);
    const roots = someMap(any);
    let n = roots.flatMap(all).length;
    const ids = roots.flatMap(all).map((u) => u.id);
    const [p, q, r, s] = Array.from({ length: 4 }, () => ids[any(ids.length)]!) as [Id, Id, Id, Id];
    const parent = new Map(roots.flatMap(all).flatMap((u) => u.kids.map((k) => [k.id, u.id])));
    // In a group is nobody whom one in it leads.
    const apart = (list: Id[]) => [...new Set(list)].filter((id, _, l) => { for (let x = parent.get(id); x; x = parent.get(x)) if (l.includes(x)) return false; return true; });
    const m = mapOf(roots, { groups: [{ id: 'g', chats: apart([p, q]) }, { id: 'h', chats: apart([r, s].filter((id) => id !== p && id !== q)) }].filter((g) => g.chats.length) });
    expect([map, lie(m)]).toEqual([map, []]);
    let { him } = m.laid;
    for (let i = 0; i < 10; i++) {
      const g = m.plan.groups[any(m.plan.groups.length)];
      const own = ids.filter((id) => !m.plan.groups.some((o) => o.chats.includes(id)));
      const [was, before] = [new Map(m.laid.at), m.plan.places];
      const known = m.laid.free;
      const lower = (id: Id) => m.laid.his.find((h) => h.group === id)?.by ?? 0;
      const stood = g ? lower(g.id) : 0;
      let [moved, into, stays]: [Id[], Bunched | null, readonly Id[] | null] = [[], null, null];
      if (g && any(5) === 0) [moved] = [[...g.chats]], m.drop(g.id, any(800) - 400, any(900) - 450);
      else {
        const id = any(3) && own.length ? own[any(own.length)]! : ids[any(ids.length)]!;
        const at = was.get(id)!;
        const on = g && any(2) && (g.chats.includes(id) ? g.chats.length > 1 : apart([...g.chats, id]).length === g.chats.length + 1) ? was.get(g.chats[any(g.chats.length)]!)! : null;
        const to = on ?? was.get(ids[any(ids.length)]!)!;
        moved = [id];
        if (on) [into, stays] = [g!, g!.chats];
        m.drop(id, to.x - at.x + (on || any(2) ? 0 : any(60) - 30), to.y - at.y + any(240) - 120, into?.id ?? null);
      }
      const what = [map, i, moved.join(), into?.id ?? ''];
      expect([...what, lie(m)]).toEqual([...what, []]);
      expect([...what, m.laid.him]).toEqual([...what, him]);
      const now = m.laid.at;
      // In a group those that stood above the one that he let go stand still, or all of it goes down: there is no room above it.
      const more = g ? Math.max(0, lower(g.id) - stood) : 0;
      if (into) for (const id of into.chats) if (was.get(id)!.y < now.get(moved[0]!)!.y && now.get(id)!.y < now.get(moved[0]!)!.y) expect([...what, id, now.get(id)!.y + 0]).toEqual([...what, id, was.get(id)!.y + more]);
      // What he placed before goes down at most, and only for one that he placed too. One that grew toward him goes up until it stands right above him.
      const over = (id: Id) => (m.plan.groups.find((q) => q.chats.includes(id))?.chats ?? [id]).some((k) => boxes(m).get(k)!.some((b) => Math.abs(b[3] - m.laid.him.y + 60) < 0.1));
      for (const [id, at] of before) if (!moved.includes(id) && !into?.chats.includes(id)) expect([...what, id, now.get(id)!.y >= at.y + m.plan.roots.flatMap(all).find((u) => u.id === id)!.h / 2 - 0.01 || over(id)]).toEqual([...what, id, true]);
      // The others keep the order that he saw.
      const left = moved.some((id) => !own.includes(id) && !stays?.includes(id)); // a group that the app placed stands elsewhere without one of its chats
      const free = left ? [] : [...m.laid.free].filter((id) => known.has(id));
      for (const [k, x] of free.entries()) for (const y of free.slice(k + 1)) {
        if (!inOneColumn(m, x, y) || Math.abs(was.get(x)!.x - was.get(y)!.x) >= 2 * HALF) continue;
        expect([...what, x, y, now.get(x)!.y < now.get(y)!.y]).toEqual([...what, x, y, was.get(x)!.y < was.get(y)!.y]);
      }
      // The same again gives the same.
      expect([...lay(m.plan, m.laid).at]).toEqual([...now]);
      // One grows, or somebody new comes.
      const who = ids[any(ids.length)]!;
      const larger = (u: Unit): Unit => ({ ...u, ...(u.id === who && { h: u.h + 90, boxes: [[-HALF, -u.h / 2 - 45, HALF, u.h / 2 + 45], ...u.boxes.slice(1)] }), kids: u.kids.map(larger) });
      if (any(3)) m.set({ roots: m.plan.roots.map(larger) });
      else {
        const { his } = m.laid;
        m.set({ roots: any(2) ? [...m.plan.roots, card(`c${n}`)] : [card(`c${n}`), ...m.plan.roots] });
        ids.push(`c${n++}`);
        if (his.every((h, k) => h.by === m.laid.his[k]!.by)) for (const [id, at] of now) if (m.laid.free.has(id) || m.plan.places.has(id)) expect([...what, 'new', id, m.laid.at.get(id)]).toEqual([...what, 'new', id, at]);
      }
      expect([...what, who, lie(m)]).toEqual([...what, who, []]);
      expect([...lay(m.plan, m.laid).at]).toEqual([...m.laid.at]);
      expect([...what, who, m.laid.him.x <= him.x && m.laid.him.y === him.y]).toEqual([...what, who, true]);
      him = m.laid.him;
    }
  }
}, LONG);
