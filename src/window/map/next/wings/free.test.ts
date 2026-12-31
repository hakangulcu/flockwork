// The free map without a window: his tasks beside each other, what he moves, and what stays where it is.
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { OTHER, arrange, nextTurn, removeGroup, tidy, type Arrange } from '../../../../shared/arranged';
import type { Project, Task, TranscriptEvent } from '../../../../shared/protocol';
import { standOf, takeBack } from '../../arrange';
import { withAfarDay } from '../../../demo/afar-day';
import { makeDemo } from '../../../demo/data';
import { Model as ChatModel } from '../../../model';
import { arrangedOf, freeToKeep, toKeep } from '../hands/arranged';
import { added } from '../hands/inNone';
import { BUNCH, carry } from '../hands/places';
import { droppedFree, intoTask, newTask } from '../hands/tasks';
import { grab, release } from '../hands/view';
import { allAnew, allElsewhere, bring, byHand, fit, fitTo, fromTask, goBack, look, resized, seenNow, sees, settle, show, slideTo, tick, toNew, toTask, zoomAt } from './camera';
import { canAnswer, outside } from './edge';
import { isOn, isThereToPress, smallHigh, tabsOf } from './focus';
import { areApart, countOf, emptyBox, groundsOf, isleOf, nameBox, remembered, seatOf, toTell, underName, wouldTidy, type Isle } from './free';
import { layout, sized } from './layout';
import { paint, type Palette } from './paint';
import { at as along, half, smallWay } from './paths';
import { inRow } from './TaskTabs';
import { COLOURS, newModel, one, valuesOf, type Chat, type Model } from './model';
import { opens, sync } from './world';

vi.stubGlobal('Path2D', class {});
vi.useFakeTimers({ toFake: ['Date'], now: new Date().setHours(15, 0, 0, 0) });
const NOW = Date.now();
const css = readFileSync(new URL('./values.css', import.meta.url), 'utf8');
const values = valuesOf((n) => new RegExp(`${n}:([^;}]+)`).exec(css)![1]!);
const measure = (s: string, f: string) => s.length * 0.55 * Number(/([\d.]+)px/.exec(f)![1]);

// A project as the engine keeps it, and the map that shows it.
function shop(which = 'usual') {
  const { events } = withAfarDay(makeDemo(NOW), which, NOW, true);
  const [snap] = events;
  if (snap?.type !== 'snapshot') throw new Error('no snapshot');
  const transcripts: Record<string, TranscriptEvent[]> = {};
  for (const e of events) if (e.type === 'transcript') (transcripts[e.event.chatId] ??= []).push(e.event);
  const { state } = snap;
  const chats = new ChatModel(state, transcripts, new Set(), NOW);
  const s = {
    state, chats, transcripts, project: structuredClone(state.projects[0]!) as Project, tasks: structuredClone(state.tasks) as Task[],
    show(m: Model, at = NOW, offline = false) {
      const arranged = arrangedOf(s.chats, s.project, s.tasks);
      const [had, are] = [!!m.isles, m.chats.length];
      sync(m, { app: { ...s.state, projects: [s.project], tasks: s.tasks }, transcripts, project: s.project.id, arranged, offline, keeps: new Set(arranged.places.keys()) }, at);
      if (are && had !== !!m.isles) (allElsewhere(m), (m.top.bottom = m.isles ? 80 : 60)); // as the window does it (index.tsx), and it measures the sentence then
    },
    // A frame later the map has what the app placed by itself, as the window tells it to the engine.
    keep(m: Model) {
      const free = toTell(m);
      if (free) arrange(s.project, s.tasks, { free: { ...freeToKeep(s.chats, free), first: true } });
      s.show(m);
      return free;
    },
    act(m: Model, act: Arrange | null) {
      if (act) arrange(s.project, s.tasks, toKeep(s.chats, act));
      s.show(m);
      frames(m);
    },
    open(w = 2054, h = 969, recalled: Model['recalled'] = null, sorts = false) {
      const m = newModel(values, measure, NOW);
      m.sorts = sorts;
      m.recalled = recalled;
      m.top = { right: 460, bottom: s.project.groups?.length ? 80 : 60 };
      s.show(m);
      sized(m, w, h);
      settle(m);
      frames(m);
      s.keep(m);
      frames(m);
      return m;
    },
  };
  return s;
}
function frames(m: Model, n = 220): void {
  for (let i = 0; i < n; i++) {
    tick(m, 16);
    m.clock += 16;
    layout(m);
    look(m);
    m.alive = true;
  }
}
const isle = (m: Model, id: string): Isle => m.isles!.all.find((t) => t.id === id)!;
const chat = (m: Model, name: string): Chat => m.chats.find((c) => c.name === name)!;
const stood = (m: Model) => Object.fromEntries([...m.isles!.all.map((t) => [t.id, [t.him.X, t.him.Y].map(Math.round)] as const), ...m.chats.map((c) => [c.id, [c.X, c.Y].map(Math.round)] as const)]);
const moved = (m: Model, was: ReturnType<typeof stood>) => Object.entries(stood(m)).filter(([id, [x, y]]) => was[id] && Math.hypot(x! - was[id]![0]!, y! - was[id]![1]!) > 1).map(([id]) => id);
const lies = (m: Model) => {
  const all = m.isles!.all.filter((t) => t.at).map((t) => ({ t, its: groundsOf(m, t, seatOf(t)) }));
  return all.flatMap((a, i) => all.slice(i + 1).filter((b) => a.its.some((p) => b.its.some((q) => p[0] < q[2] - 1 && q[0] < p[2] - 1 && p[1] < q[3] - 1 && q[1] < p[3] - 1))).map((b) => `${a.t.id} on ${b.t.id}`));
};
const drag = (s: ReturnType<typeof shop>, m: Model, id: string, x: number, y: number) => {
  byHand(m);
  grab(m, id);
  carry(m, m.held!, { x, y }, { x: (m.byId.get(id) as Chat | undefined)?.x! + x, y: (m.byId.get(id) as Chat | undefined)?.y! + y });
  layout(m);
  const act = droppedFree(m, m.held!, nextTurn(s.project));
  release(m);
  s.act(m, act);
  return act;
};

it('each task stands by itself, none on another one, and all of them are in the window', () => {
  for (const which of ['usual', 'full']) for (const [w, h] of [[2054, 969], [1392, 816]] as const) {
    const m = shop(which).open(w, h);
    expect(lies(m)).toEqual([]);
    for (const t of m.isles!.all) for (const b of groundsOf(m, t, seatOf(t))) {
      expect(b[0] * m.k + m.tx, `${which} ${t.id}`).toBeGreaterThan(-1);
      expect(b[2] * m.k + m.tx, `${which} ${t.id}`).toBeLessThan(w + 1);
      expect(b[3] * m.k + m.ty, `${which} ${t.id}`).toBeLessThan(h + 1);
    }
  }
});
it('a name that he lets go stands there; who is touched makes room, goes back when there is room again, and nobody else moves', () => {
  const s = shop();
  const m = s.open();
  const was = stood(m);
  const at = { ...isle(m, OTHER).him };
  drag(s, m, BUNCH + OTHER, -600, 160);
  expect(stood(m)[OTHER]).toEqual([at.X - 600, at.Y + 160].map(Math.round));
  expect(lies(m)).toEqual([]);
  expect(moved(m, was)).toContain('t2');
  expect(moved(m, was).filter((id) => ['t0', 't1'].includes(id))).toEqual([]);
  drag(s, m, BUNCH + OTHER, 600, -160);
  expect(moved(m, was)).toEqual([]);
});
it('a card that grows moves nobody but who is touched, its own name neither, and all go back when it is small again', () => {
  const s = shop();
  const m = s.open();
  const was = stood(m);
  const c = chat(m, 'Compare two models');
  c.asks = 'Which one?';
  [c.askH, c.askF] = [900, 900];
  m.isles!.news = true;
  for (let i = 0; i < 200; i++) (tick(m, 16), layout(m));
  expect(lies(m)).toEqual([]);
  expect(stood(m).t1).toEqual(was.t1);
  expect(moved(m, was)).toContain(OTHER);
  expect(moved(m, was).filter((id) => ['t0', 't2'].includes(id))).toEqual([]);
  s.show(m);
  [c.askH, c.askF, c.kept] = [0, 0, 0];
  frames(m);
  expect(moved(m, was)).toEqual([]);
});
it('a card that he lets go at another task comes into it between the two there, with all that it leads', () => {
  const s = shop();
  const m = s.open();
  const [c, tax, gift] = ['Product texts', 'Tax is rounded twice', 'Gift card used twice'].map((n) => chat(m, n)) as [Chat, Chat, Chat];
  drag(s, m, c.id, tax.x - c.x + 30, (tax.y + gift.y) / 2 - c.y);
  expect(isle(m, 't2').roots.map((q) => q.name)).toEqual(['Tax is rounded twice', 'Product texts', 'Gift card used twice']);
  expect(['Checker', 'Sizes and colours'].map((n) => isleOf(m, chat(m, n))!.id)).toEqual(['t2', 't2']);
  expect(isle(m, 't1').roots.map((q) => q.name)).toEqual(['Compare two models']);
  expect(new Set(isle(m, 't2').roots.map((q) => Math.round(q.X))).size).toBe(1);
  expect(lies(m)).toEqual([]);
});
it('one that another chat leads changes its place, and never its task', () => {
  const s = shop();
  const m = s.open();
  const [c, bill] = [chat(m, 'Checker'), chat(m, 'Bill of November')];
  drag(s, m, c.id, bill.x - c.x, bill.y - c.y);
  expect(isleOf(m, c)!.id).toBe('t1');
  expect(s.project.free!.cards).toMatchObject({ [`chat:${c.id}`]: { of: 't1' } });
});
it('in its own task a card stays where he let it go, in line with the column when it is near that, and the name keeps its place', () => {
  const s = shop();
  const m = s.open();
  const [c, name] = [chat(m, 'Old pictures to cold storage'), stood(m).t0];
  const [x, y] = [c.X, c.Y];
  drag(s, m, c.id, 60, -170);
  expect([c.X, c.Y].map(Math.round)).toEqual([x, y - 170].map(Math.round));
  drag(s, m, c.id, -700, -200);
  expect([c.X, c.Y].map(Math.round)).toEqual([x - 700, y - 370].map(Math.round));
  expect(stood(m).t0).toEqual(name);
});
it('stands as before when it opens again, also in a window of another size', () => {
  for (const which of ['usual', 'full']) {
    const s = shop(which);
    const m = s.open();
    const [t, o] = [isle(m, 't0').him, isle(m, 't1').him];
    drag(s, m, `${BUNCH}t1`, t.X - o.X + 120, t.Y - o.Y + 60);
    const c = isle(m, 't2').roots[0]!;
    drag(s, m, c.id, 40, 260);
    const was = stood(m);
    expect(moved(s.open(2054, 969, remembered(m)), was)).toEqual([]);
    const names = s.open(1392, 816, remembered(m));
    expect(names.isles!.all.map((q) => stood(names)[q.id])).toEqual(names.isles!.all.map((q) => was[q.id]));
    sized(m, 1392, 816);
    resized(m);
    frames(m);
    expect(m.isles!.all.map((q) => stood(m)[q.id])).toEqual(m.isles!.all.map((q) => was[q.id]));
  }
});
it('who comes by himself stands last in his task, and nobody moves for him', () => {
  const s = shop();
  const m = s.open();
  const was = stood(m);
  const like = s.state.chats.find((c) => c.name === 'Bill of November')!;
  s.state.chats = [...s.state.chats, { ...like, id: 'new-one', name: 'New one', createdAt: new Date(NOW - 60_000).toISOString() }];
  s.chats = new ChatModel(s.state, s.transcripts, new Set(), NOW);
  s.project.inGroup = { ...s.project.inGroup, 'chat:new-one': 't1' };
  s.show(m);
  frames(m);
  expect(isle(m, 't1').roots.at(-1)!.id).toBe('new-one');
  expect(moved(m, was).filter((id) => id === 't1' || isle(m, 't1').roots.some((c) => c.id === id))).toEqual([]);
  expect(lies(m)).toEqual([]);
  // The project hears of it once, and then there is nothing more to tell.
  expect(s.keep(m)).toEqual({ order: { t1: expect.arrayContaining(['new-one']) } });
  expect(toTell(m)).toBeNull();
});
it('a new task gets its chats at once, at a free place in what he sees', () => {
  const s = shop();
  const m = s.open();
  const ids = ['Tax is rounded twice', 'Titles with accents'].map((n) => chat(m, n).id);
  const was = stood(m);
  s.act(m, newTask(m, ids, 'n1', 'New task', nextTurn(s.project)));
  const t = isle(m, 'n1');
  expect(t.roots.map((c) => c.id).sort()).toEqual([...ids].sort());
  expect(lies(m)).toEqual([]);
  expect(moved(m, was).filter((id) => ['t0', 't1'].includes(id))).toEqual([]);
  const [x, y] = [t.him.X * m.k + m.tx, t.him.Y * m.k + m.ty];
  expect(x > 0 && x < m.VW && y > 0 && y < m.VH).toBe(true);
});
it('a new task without a chat moves nobody, also while he writes its name; chats that he adds bring those they lead, and stand beside it', () => {
  const s = shop();
  const m = s.open();
  const was = stood(m);
  const act = newTask(m, [], 'n1', 'New task', nextTurn(s.project), { x: 0, y: 0 });
  m.naming = { id: 'n1', el: {} as HTMLElement };
  s.act(m, act);
  expect([moved(m, was), lies(m)]).toEqual([[], []]);
  m.naming = null;
  s.act(m, { names: { n1: 'Texts' } });
  expect([moved(m, was), countOf(m, isle(m, 'n1')).text, tabsOf(m).map((t) => t.name)]).toEqual([[], 'No chats yet', expect.arrayContaining(['Texts'])]);

  const lead = chat(m, 'Product texts').id;
  s.act(m, intoTask(m, lead, OTHER, nextTurn(s.project)));
  const { act: adds, text } = added(s.chats, [lead], 'n1', 'Texts');
  s.act(m, adds);
  expect(text).toBe('3 chats are now in Texts');
  expect(['Product texts', 'Checker', 'Sizes and colours'].map((n) => isleOf(m, chat(m, n))!.id)).toEqual(['n1', 'n1', 'n1']);
  expect(lies(m)).toEqual([]);
});
it('a new task without a chat comes to stand whole in sight, with its words; where there is no such place the map goes to it', () => {
  const words = (m: Model) => emptyBox(m, seatOf(isle(m, 'n1')), m.k);
  const add = (s: ReturnType<typeof shop>, m: Model, near: { x: number; y: number }) => {
    const act = newTask(m, [], 'n1', 'New task', nextTurn(s.project), near);
    m.naming = { id: 'n1', el: {} as HTMLElement };
    s.act(m, act);
  };
  for (const [w, h] of [[1392, 816], [2054, 969]] as const) {
    const s = shop();
    const m = s.open(w, h);
    const was = lookOf(m);
    add(s, m, { x: (w * 0.93 - m.tx) / m.k, y: (h / 2 - m.ty) / m.k }); // he pressed near the right edge
    expect([sees(m, words(m)), lookOf(m)]).toEqual([true, was]);
  }
  // He looks at one card from near: no place is free there.
  const s = shop();
  const m = s.open(1392, 816);
  const c = chat(m, 'Compare two models');
  byHand(m);
  [m.k, m.tx, m.ty] = [2, 696 - 2 * c.x, 408 - 2 * c.y];
  frames(m);
  add(s, m, { x: c.x, y: c.y });
  expect(sees(m, words(m))).toBe(false);
  toNew(m, isle(m, 'n1'));
  frames(m);
  expect([sees(m, words(m)), m.k]).toEqual([true, 2]);
});
// The project as it was before it had a task, and the press that makes all of them.
const untasked = (which = 'usual') => {
  const s = shop(which);
  const { groups = [], inGroup = {} } = structuredClone(s.project);
  for (const key of ['groups', 'inGroup', 'free', 'places'] as const) delete s.project[key];
  return { s, make: (id = (x: string) => x): Arrange => ({ names: Object.fromEntries(groups.map((g) => [id(g.id), g.name])), tasks: Object.fromEntries(Object.entries(inGroup).filter(([key]) => key.startsWith('chat:')).map(([key, g]) => [key.slice(5), id(g)])), free: { said: true } }) };
};
// A name is as large as it is drawn at the size of the map now.
const asDrawn = <T>(m: Model, f: () => T): T => {
  const { scale } = m.isles!;
  m.isles!.scale = Math.min(1, m.k);
  try {
    return f();
  } finally {
    m.isles!.scale = scale;
  }
};
const cutNames = (m: Model) => asDrawn(m, () => m.isles!.all.filter((t) => t.at && nameBox(m, t, t.him)[0] * m.k + m.tx < 0).map((t) => t.id));
it('tasks that come while he looks stand as if the map had opened with them, all of them fitted; taken back and made again too', () => {
  for (const [w, h] of [[2054, 969], [1392, 816], [1275, 816]] as const) {
    const { s, make } = untasked();
    const m = s.open(w, h);
    const come = (act: () => void) => {
      m.side = 420; // the answer stands at the side; with the press it closes, and the fit comes before the tasks
      frames(m);
      fitTo(m, 'all');
      m.side = 0;
      frames(m, 3);
      act();
      s.show(m);
      frames(m);
      s.keep(m);
      frames(m);
    };
    const rounded = () => lookOf(m).map((v) => Math.round(v * 100));
    const makes = (n: number) => come(() => arrange(s.project, s.tasks, toKeep(s.chats, make((id) => `${id}-${n}`))));
    makes(1);
    const [first, look] = [m.isles!.all.map((t) => [t.him.X, t.him.Y].map(Math.round)), rounded()];
    expect([lies(m), cutNames(m)]).toEqual([[], []]);
    fitTo(m, 'all');
    frames(m);
    expect(rounded()).toEqual(look);
    const other = s.open(w, h, null);
    expect([first, look[0]]).toEqual([other.isles!.all.map((t) => [t.him.X, t.him.Y].map(Math.round)), Math.round(other.k * 100)]);
    come(() => m.isles!.all.filter((t) => !t.other).forEach((t) => removeGroup(s.project, s.tasks, t.id)));
    expect(m.isles).toBeNull();
    makes(2);
    expect([m.isles!.all.map((t) => [t.him.X, t.him.Y].map(Math.round)), rounded()]).toEqual([first, look]);
  }
  // He chose a view after the press: it stays.
  const { s, make } = untasked();
  const m = s.open();
  fitTo(m, 'all');
  frames(m, 3);
  zoomAt(m, 900, 400, 1.3);
  const his = lookOf(m);
  s.act(m, make());
  expect(lookOf(m)).toEqual(his);
});
it('after the last task went the next first one is placed as in a project that never had one', () => {
  const [one, two] = [untasked(), untasked()];
  const m = one.s.open(1067, 900);
  one.s.act(m, one.make());
  one.s.keep(m);
  for (const { id } of one.s.project.groups!) removeGroup(one.s.project, one.s.tasks, id);
  one.s.show(m);
  frames(m);
  const n = two.s.open(1067, 900);
  for (const [s, on] of [[one.s, m], [two.s, n]] as const) {
    s.act(on, { names: { refunds: 'Refunds' }, free: { said: true } });
    s.keep(on);
    frames(on);
  }
  const apart = (on: Model) => [isle(on, OTHER).him.X - isle(on, 'refunds').him.X, isle(on, OTHER).him.Y - isle(on, 'refunds').him.Y].map(Math.round);
  expect(apart(m)).toEqual(apart(n));
});
// Whose name, or the button under it, lies between the cards of another task, which stand below each other as the app put them.
const between = (m: Model) => m.isles!.all.flatMap((t) => {
  const column = t.roots.filter((c) => !m.places.has(c.id));
  const [x1, y0, y1] = [Math.max(...column.map((c) => c.X + half(m))), Math.min(...column.map((c) => c.Y - c.h! / 2)), Math.max(...column.map((c) => c.Y + c.h! / 2))];
  return m.isles!.all.filter((o) => {
    const [a, b, c, d] = nameBox(m, o, o.him);
    const low = o.other ? o.him.Y + (underName(m.k) + 30) / m.k : d;
    return o !== t && a < x1 && c > t.him.X && b < y1 && low > y0;
  }).map((o) => `${o.id} in ${t.id}`);
});
it('no task stands on another one, whatever the window remembered of them and however large it is now', () => {
  let seed = 7;
  const any = (lo: number, hi: number) => lo + ((seed = (seed * 16807) % 2147483647) / 2147483647) * (hi - lo);
  for (let i = 0; i < 40; i++) {
    const s = shop(i % 2 ? 'usual' : 'full');
    const m = s.open(2054, 969, null, true);
    const ids = m.isles!.all.map((t) => t.id);
    if (i % 4 > 1) drag(s, m, BUNCH + ids[i % ids.length]!, any(-900, 900), any(-600, 600));
    const recalled = { ...remembered(m)!, scale: any(0.3, 1), drawn: i % 3 ? remembered(m)!.drawn : null, isles: Object.fromEntries(ids.map((id) => [id, { by: { x: any(-600, 600), y: any(-500, 500), air: 10 }, mid: null }])) };
    const [w, h] = ([[2054, 969], [1392, 816], [1275, 816], [1232, 557]] as const)[i % 4]!;
    const n = s.open(w, h, recalled, true);
    expect([i, asDrawn(n, () => [...lies(n), ...between(n)]), cutNames(n)]).toEqual([i, [], []]);
    // And if two came to meet all the same, they are parted at rest.
    expect(areApart(n)).toBe(true);
    const [a, b] = [isle(n, ids[0]!), isle(n, ids[1]!)];
    b.by = { x: a.him.X + 40 - b.at!.x, y: a.him.Y - b.at!.y, air: 10 };
    expect([lies(n).length > 0, areApart(n)]).toEqual([true, false]);
    frames(n);
    expect([areApart(n), lies(n)]).toEqual([true, []]);
  }
});
it('in a smaller window the names stay whole in sight, and none lies on a card', () => {
  for (const which of ['usual', 'full']) for (const [w, h] of [[1392, 816], [1275, 816]] as const) {
    const m = shop(which).open(2054, 969);
    fitTo(m, 'all');
    frames(m);
    sized(m, w, h);
    resized(m);
    frames(m);
    expect([which, w, cutNames(m), asDrawn(m, () => lies(m))]).toEqual([which, w, [], []]);
  }
});
it('without its group a chat is in "Other chats", and stays in none when he put it there', () => {
  const s = shop();
  const m = s.open();
  const c = chat(m, 'Product texts');
  s.act(m, intoTask(m, c.id, OTHER, nextTurn(s.project)));
  expect(isle(m, OTHER).roots.at(-1)).toBe(c);
  // Whom it leads is asked only as long as he said nothing.
  s.project.inGroup = { ...s.project.inGroup, [`chat:${chat(m, 'Checker').id}`]: 't0' };
  s.show(m);
  expect(isleOf(m, c)!.id).toBe(OTHER);
  s.project.free = { ...s.project.free, none: [] };
  s.show(m);
  expect(isleOf(m, c)!.id).toBe('t0');
  removeGroup(s.project, s.tasks, 't2');
  s.show(m);
  expect(isle(m, OTHER).roots.map((q) => q.name)).toEqual(expect.arrayContaining(['Tax is rounded twice', 'Gift card used twice']));
});
it('a task whose chats are all older stays, and says how many they are; two that ask are said so', () => {
  expect(countOf(...((m: Model): [Model, Isle] => [m, isle(m, OTHER)])(shop().open())).text).toBe('1 chat, 1 older');
  const s = shop();
  for (const c of s.state.chats) if (['bill-', 'pics-', 'serv-'].some((x) => c.id.startsWith(x))) Object.assign(c, { state: 'idle', step: null, createdAt: new Date(NOW - 30 * 3_600_000).toISOString(), lastTurnAt: new Date(NOW - 20 * 3_600_000).toISOString() });
  const m = s.open();
  expect(countOf(m, isle(m, 't0'))).toMatchObject({ text: '3 older chats', older: '3 older chats' });
  expect(countOf(m, isle(m, 't2')).asks).toBe('1 asks you');
  chat(m, 'Tax is rounded twice').asks = 'Which one?';
  expect(countOf(m, isle(m, 't2')).asks).toBe('2 ask you');
});
it('the chats of a finished branch count as older in their task, which stays with its name and its tab when nobody else is left', () => {
  const s = shop();
  const ids = s.state.chats.filter((c) => ['Tax is rounded twice', 'Gift card used twice'].includes(c.name)).map((c) => c.id);
  const finish = (n: number) => {
    s.tasks = [{ ...s.state.tasks[0]!, id: 'branch', projectId: s.project.id, status: 'done', coderChatId: ids[0]!, groupId: null } as Task];
    s.state.chats = s.state.chats.map((c) => (ids.slice(0, n).includes(c.id) ? { ...c, taskId: 'branch' } : c));
    s.state.tasks = s.tasks;
    s.chats = new ChatModel(s.state, s.transcripts, new Set(), NOW);
    s.project.inGroup = { ...s.project.inGroup, ...Object.fromEntries(ids.map((id) => [`chat:${id}`, 't2'])) };
  };
  finish(1);
  expect(countOf(...((m: Model): [Model, Isle] => [m, isle(m, 't2')])(s.open())).text).toBe('1 chat, 1 older');
  finish(2);
  const m = s.open();
  expect(isle(m, 't2')).toMatchObject({ roots: [], older: [...ids].sort() });
  expect(countOf(m, isle(m, 't2'))).toMatchObject({ text: '2 older chats', older: '2 older chats' });
  expect(tabsOf(m).map((t) => t.name)).toContain('Checkout faults');
});
it('each step taken back brings the map back as it was, whatever he did before', () => {
  let seed = 0;
  const random = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), Math.floor((seed / 2 ** 31) * n));
  for (let run = 0; run < 80; run++) {
    seed = run * 7919 + 1;
    const s = shop();
    const m = s.open();
    const done: { was: ReturnType<typeof standOf>; is: ReturnType<typeof standOf>; stood: ReturnType<typeof stood> }[] = [];
    for (let n = 0; n < 3; n++) {
      const [was, at] = [standOf(s.project, s.tasks), stood(m)];
      const names = m.isles!.all.filter((t) => t.at).map((t) => BUNCH + t.id);
      const ids = [...names, ...names, ...m.chats.map((c) => c.id)];
      drag(s, m, ids[random(ids.length)]!, random(1600) - 800, random(1000) - 500);
      expect(lies(m), `run ${run}`).toEqual([]);
      done.push({ was, is: standOf(s.project, s.tasks), stood: at });
    }
    for (const { was, is, stood: at } of done.reverse()) {
      const back = takeBack([{ was, is }], s.project, s.tasks);
      if (back) arrange(s.project, s.tasks, back);
      s.show(m);
      frames(m);
      expect(moved(m, at), `run ${run}`).toEqual([]);
    }
  }
}, 60_000);
it('those whom a chat leads stand in the order in which they came, whoever is at work', () => {
  const orders = [0, 5].map((works) => {
    const s = shop();
    const lead = chat(s.open(), 'Product texts');
    const like = s.state.chats.find((c) => c.name === 'Checker')!;
    s.state.chats = [...s.state.chats, ...Array.from({ length: 7 }, (_, i) => ({ ...like, id: `k${i}`, name: `Helper ${i}`, state: i === works ? ('working' as const) : ('idle' as const), step: null, createdAt: new Date(NOW - (30 - i) * 60_000).toISOString() }))];
    s.chats = new ChatModel(s.state, s.transcripts, new Set(), NOW);
    return (s.open().byId.get(lead.id) as Chat).kids.map((c) => c.id);
  });
  expect(orders[0]!.length).toBe(9);
  expect(orders[1]).toEqual(orders[0]);
  expect(orders[0]!.filter((id) => id.startsWith('k'))).toEqual(['k0', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6']);
});
it('tasks without a chat on the map get their places as well, and then it has opened', () => {
  const s = shop();
  s.state.chats = [];
  s.chats = new ChatModel(s.state, s.transcripts, new Set(), NOW);
  const m = newModel(values, measure, NOW);
  s.show(m);
  sized(m, 2054, 969);
  settle(m);
  frames(m);
  expect(opens(m)).toBe(false);
  expect(Object.keys(toTell(m)!.names!)).toEqual(['t0', 't1', 't2']);
});
it('a short question is no chat under the name of a task, as in the head of the map', () => {
  const s = shop();
  const like = s.state.chats.find((c) => c.name === 'Checker')!;
  const ask = (id: string) => ({ ...like, id, name: 'One question', found: 'command' as const });
  s.state.chats = [...s.state.chats, ask('q1')];
  s.chats = new ChatModel(s.state, s.transcripts, new Set(), NOW);
  const one = s.open();
  expect(countOf(one, isle(one, 't1')).text).toBe('4 chats, 2 at work');
  s.state.chats = [...s.state.chats, ask('q2')];
  s.chats = new ChatModel(s.state, s.transcripts, new Set(), NOW);
  const two = s.open();
  expect(countOf(two, isle(two, 't1')).text).toBe('4 chats, 2 at work');
});
it('a drag ends with what he holds, also over a tab, and when nothing is known any more', () => {
  for (const ends of ['chat', 'task', 'offline'] as const) {
    const s = shop();
    const m = s.open();
    const c = chat(m, 'Servers at night');
    byHand(m);
    grab(m, ends === 'task' ? `${BUNCH}t2` : c.id);
    m.held!.over = 't1';
    if (ends === 'chat') s.state.chats = s.state.chats.filter((q) => q.id !== c.id);
    if (ends === 'task') removeGroup(s.project, s.tasks, 't2');
    s.chats = new ChatModel(s.state, s.transcripts, new Set(), NOW);
    s.show(m, NOW, ends === 'offline');
    expect(m.held, ends).toBeNull();
    frames(m, 2);
    paint1(m);
  }
});
it('"Tidy up" places all of them anew, and taking it back brings every place back', () => {
  const s = shop();
  const m = s.open();
  drag(s, m, `${BUNCH}t0`, -300, 700);
  drag(s, m, chat(m, 'Tax is rounded twice').id, 500, 90);
  const [was, arranged] = [stood(m), standOf(s.project, s.tasks)];
  tidy(s.project, true);
  const is = standOf(s.project, s.tasks);
  s.show(m);
  frames(m);
  s.keep(m);
  frames(m);
  expect(lies(m)).toEqual([]);
  expect(m.isles!.all.every((t) => !t.turn) && !m.places.size).toBe(true);
  arrange(s.project, s.tasks, takeBack([{ was: arranged, is }], s.project, s.tasks)!);
  s.show(m);
  frames(m);
  expect(moved(m, was)).toEqual([]);
});
it('"Tidy up" is there when it would change something, also where he moved nothing, and not once all stand as the app puts them', () => {
  const tidied = (s: ReturnType<typeof shop>, m: Model): void => {
    tidy(s.project, true);
    s.show(m);
    frames(m);
    s.keep(m);
    frames(m);
  };
  // All that the app itself just placed stand as it wants them, also when it was started again.
  for (const which of ['usual', 'full']) for (const [w, h] of [[1067, 900], [2102, 1053]] as const) for (const first of ['sorted', 'by name']) {
    const { s, make } = untasked(which);
    const m = s.open(w, h);
    if (first === 'by name') m.naming = { id: 'refunds', el: {} as HTMLElement }; // he writes it while they are placed
    s.act(m, first === 'sorted' ? make() : { names: { refunds: 'Refunds' }, free: { said: true } });
    s.keep(m);
    m.naming = null;
    m.isles!.news = true;
    frames(m);
    expect([which, w, first, wouldTidy(m), wouldTidy(s.open(w, h, remembered(m)))]).toEqual([which, w, first, false, false]);
  }
  for (const which of ['usual', 'full']) {
    const s = shop(which);
    const m = s.open(1067, 900);
    const says = (when: string, would: boolean) => expect([which, when, wouldTidy(m)]).toEqual([which, when, would]);
    says('opened', false);
    // Seen in a large window, or when a task in the middle went, there is a hole.
    sized(m, 2102, 1053);
    resized(m);
    frames(m);
    says('large', true);
    tidied(s, m);
    says('tidied', false);
    removeGroup(s.project, s.tasks, isle(m, 't1').id);
    s.show(m);
    frames(m);
    says('without one', true);
    tidied(s, m);
    says('tidied again', false);
    const stand = stood(m);
    drag(s, m, `${BUNCH}t0`, -300, 700);
    says('moved', true);
    tidied(s, m);
    expect([wouldTidy(m), moved(m, stand)]).toEqual([false, []]);
  }
});

const lookOf = (m: Model) => [m.k, m.tx, m.ty].map((v) => Math.round(v * 1000) / 1000);
it('"Tidy up" ends as Fit does, with one task alone in that one, and taking it back brings the view from before back', () => {
  for (const alone of [null, 't1']) {
    const s = shop();
    const m = s.open(1067, 900);
    sized(m, 2102, 1053);
    resized(m);
    frames(m);
    zoomAt(m, 700, 400, 0.8);
    const before = lookOf(m);
    if (alone) toTask(m, isle(m, alone));
    frames(m);
    const [was, places, seen, arranged] = [lookOf(m), stood(m), seenNow(m), standOf(s.project, s.tasks)];
    tidy(s.project, true);
    const is = standOf(s.project, s.tasks);
    s.show(m);
    allAnew(m);
    frames(m);
    s.keep(m);
    frames(m);
    const ends = lookOf(m);
    expect([m.on?.id ?? null, wouldTidy(m), moved(m, places).length > 0]).toEqual([alone, false, true]);
    if (alone) toTask(m, isle(m, alone));
    else fitTo(m, 'all');
    frames(m);
    expect(lookOf(m)).toEqual(ends);
    arrange(s.project, s.tasks, takeBack([{ was: arranged, is }], s.project, s.tasks)!);
    s.show(m);
    goBack(m, seen);
    frames(m);
    expect([m.on?.id ?? null, lookOf(m), moved(m, places)]).toEqual([alone, was, []]);
    if (alone) fromTask(m);
    frames(m);
    expect(lookOf(m)).toEqual(before);
  }
});

/* ---------- one task alone ---------- */

const inWindow = (m: Model, c: Chat) => (c.x - half(m)) * m.k + m.tx >= 0 && (c.x + half(m)) * m.k + m.tx <= m.VW - m.side && (c.y - c.h! / 2) * m.k + m.ty >= m.top.bottom && (c.y + c.h! / 2) * m.k + m.ty <= m.VH;
// Whether his press on Allow would count, as the window asks it in each frame.
const allows = (m: Model, c: Chat) => {
  const [x, y] = [(c.x - half(m) + one(m, 'card-pad')) * m.k + m.tx, (c.y + c.askY) * m.k + m.ty];
  return canAnswer(m, c, x, y, x + 2 * (half(m) - one(m, 'card-pad')) * m.k, y + 90 * m.k, m.side);
};
const paint1 = (m: Model) => {
  const g = new Proxy({}, { get: (_, k) => (k === 'measureText' ? (t: string) => ({ width: t.length * 7 }) : () => {}), set: () => true }) as CanvasRenderingContext2D;
  paint(m, g, { ...Object.fromEntries(COLOURS.map((n) => [n, '#000'])), dark: true } as Palette, 1, false);
};

it('a press on a task brings it whole into the window, nobody changes place, and the way back leads to the exact view from before', () => {
  for (const which of ['usual', 'full']) for (const his of [true, false]) {
    const m = shop(which).open();
    if (his) (byHand(m), ([m.k, m.tx, m.ty] = [0.9, 40, -60]));
    frames(m);
    const [was, before] = [stood(m), lookOf(m)];
    for (const t of m.isles!.all.slice(0, 3)) {
      toTask(m, t);
      frames(m);
      expect(moved(m, was)).toEqual([]);
      expect(m.chats.filter((c) => c.vis > 0).every((c) => isOn(m, c) && inWindow(m, c)), `${which} ${t.id}`).toBe(true);
      expect(t.roots.every((c) => c.vis === 1)).toBe(true);
    }
    if (his) fromTask(m);
    else fit(m);
    frames(m);
    expect(lookOf(m)).toEqual(before);
    expect(m.chats.every((c) => c.vis === 1)).toBe(true);
    expect(moved(m, was)).toEqual([]);
  }
});
it('the way back leads to that view also when he had pressed a word at the edge and somebody came or a task went meanwhile', () => {
  for (const news of ['comes', 'goes']) {
    const s = shop();
    const m = s.open();
    byHand(m);
    m.tx -= 1500;
    frames(m);
    slideTo(m, 'left');
    frames(m);
    const before = lookOf(m);
    toTask(m, isle(m, 't1'));
    frames(m);
    if (news === 'comes') s.state.chats = [...s.state.chats, { ...s.state.chats.find((c) => c.name === 'Bill of November')!, id: 'new', name: 'New one' }];
    else removeGroup(s.project, s.tasks, 't2');
    s.chats = new ChatModel(s.state, s.transcripts, new Set(), NOW);
    s.show(m);
    frames(m);
    s.keep(m);
    fromTask(m);
    frames(m);
    expect(lookOf(m), news).toEqual(before);
  }
});
it('where its buttons cannot stand, a card says what it asks and has no empty room; nobody moves for that', () => {
  const m = shop().open(2054, 1200);
  const gift = chat(m, 'Gift card used twice');
  Object.assign(gift, { askH: 118, askF: 42, inShort: 'Wants to run a command: npm run try-cards -- --two-pages' });
  const drawn = (n = 200) => { for (let i = 0; i < n; i++) (frames(m, 1), paint1(m)); };
  drawn();
  const [near, was] = [gift.h!, stood(m)];
  expect([allows(m, gift), gift.t.say]).toEqual([true, []]);
  byHand(m);
  const [k, x, y] = [m.k, (gift.x * m.k + m.tx), gift.y * m.k + m.ty];
  for (const look of [[k * 0.7, m.VW / 2 - gift.x * k * 0.7, m.VH / 2 - gift.y * k * 0.7], [k, m.tx - x + 60, m.ty], [k, m.tx, m.ty - y + 20], [k, m.tx, m.ty - y + m.VH - 90]] as const) {
    [m.k, m.tx, m.ty] = look;
    drawn();
    expect(allows(m, gift)).toBe(false);
    expect(allows(m, gift)).toBe(false);
    expect(gift.t.say.join(' ')).toContain('npm run try-cards');
    expect(gift.h!).toBeLessThan(near - 60);
    expect(moved(m, was)).toEqual([]);
  }
  [m.k, m.tx, m.ty] = [k, m.VW / 2 - gift.x * k, m.VH / 2 - gift.y * k];
  drawn();
  expect([allows(m, gift), Math.round(gift.h!)]).toEqual([true, Math.round(near)]);
});
it('the card of the chat that he opens stays as high as it was, for from afar more of it would be empty, and nobody moves', () => {
  const m = shop().open(1392, 816);
  const c = chat(m, 'Product texts');
  const [high, was] = [c.h, stood(m)];
  m.sel = c.id;
  frames(m);
  expect([c.h, moved(m, was)]).toEqual([high, []]);
});
it('where the map moves for the card that he opens it takes the name of its task into sight too, if both fit; a card in sight moves nothing', () => {
  const opens = (x: number, y: number, k = 0.9) => {
    const m = shop().open(1392, 816);
    const [c, t] = [chat(m, 'Compare two models'), isle(m, 't1')];
    byHand(m);
    [m.k, m.tx, m.ty] = [k, x - c.X * k, y - c.Y * k]; // so its middle stands there
    frames(m);
    const was = lookOf(m);
    [m.sel, m.side] = [c.id, 520];
    show(m, c.id, 520);
    frames(m);
    const name = asDrawn(m, () => nameBox(m, t, t.him));
    return { moved: lookOf(m).some((v, i) => Math.abs(v - was[i]!) > 0.5), card: inWindow(m, c), name: name[0] * m.k + m.tx >= 0 && name[2] * m.k + m.tx <= m.VW - 520 };
  };
  expect(opens(60, 400)).toEqual({ moved: true, card: true, name: true });
  expect(opens(1300, 400)).toEqual({ moved: true, card: true, name: true });
  expect(opens(300, 400)).toEqual({ moved: false, card: true, name: false });
  expect(opens(60, 400, 2)).toEqual({ moved: true, card: true, name: false }); // both have no room
});
it('who is hidden cannot be pressed, and Allow is there only once its card is whole again', () => {
  const m = shop().open(2054, 1200);
  const gift = chat(m, 'Gift card used twice');
  Object.assign(gift, { askH: 90, askF: 42 });
  frames(m);
  for (let i = 0; i < 60; i++) paint1(m);
  expect(allows(m, gift)).toBe(true);
  expect(m.hits.some(([id]) => id === gift.id)).toBe(true);
  toTask(m, isle(m, 't0'));
  expect(allows(m, gift)).toBe(false); // from the first frame, while it still fades
  for (let i = 0; i < 100; i++) {
    frames(m, 1);
    paint1(m);
    expect([allows(m, gift), m.hits.filter(([id]) => !isThereToPress(m, id) && !m.related.some((g) => id === g.id || isleOf(m, m.byId.get(g.id) as Chat)!.id === id.slice(BUNCH.length)))]).toEqual([false, []]);
  }
  expect(m.hits.some(([id]) => id === gift.id)).toBe(false);
  fromTask(m);
  for (let i = 0; i < 100; i++) (frames(m, 1), paint1(m), allows(m, gift) && expect(gift.vis).toBeGreaterThan(0.98));
  expect(allows(m, gift)).toBe(true);
});
it('who talked with the task stands there with it: at his own place where both fit, else as a small card that nothing lies under', () => {
  const by = (m: Model) => m.related.map((g) => [(m.byId.get(g.id) as Chat).name, g.own]).sort();
  const high = shop().open(2054, 1300);
  toTask(high, isle(high, 't1'));
  frames(high);
  expect(by(high)).toEqual([['Bill of November', true], ['Tax is rounded twice', true]]);
  expect(chat(high, 'Bill of November').vis).toBe(1);
  const m = shop().open();
  toTask(m, isle(m, 't1'));
  frames(m);
  expect(by(m)).toEqual([['Bill of November', false], ['Tax is rounded twice', false]]);
  paint1(m);
  const bill = m.hits.find(([id]) => id === chat(m, 'Bill of November').id)!;
  for (const c of m.chats.filter((q) => isOn(m, q))) expect(bill[1] > c.x + half(m) || bill[1] + bill[3] < c.x - half(m) || bill[2] > c.y + c.h! / 2 || bill[2] + bill[4] < c.y - c.h! / 2).toBe(true);
  // He opens it: the map stays. One of another task that does not stand there brings its own.
  const at = lookOf(m);
  bring(m, chat(m, 'Bill of November').id);
  frames(m);
  expect([m.on!.id, lookOf(m)]).toEqual(['t1', at]);
  bring(m, chat(m, 'Servers at night').id);
  expect(m.on!.id).toBe('t0');
});
it('a chat that comes into the task while it stands there alone has no line of a small card over it', () => {
  for (const [w, h] of [[1392, 816], [2054, 969]] as const) {
    const s = shop();
    const m = s.open(w, h);
    toTask(m, isle(m, 't1'));
    frames(m);
    const crossed = () => m.related.filter((g) => !g.own && !g.off).flatMap((g) => {
      const here = m.byId.get(g.here) as Chat;
      const dots = smallWay(m, here, g, smallHigh(m)).flatMap((c) => Array.from({ length: 41 }, (_, i) => along(c, i / 40)));
      return m.chats.filter((c) => isOn(m, c) && dots.some(([x, y]) => Math.abs(x - c.x) < half(m) - 2 && Math.abs(y - c.y) < c.h! / 2 - 2)).map((c) => `${g.id} over ${c.name}`);
    });
    expect([m.related.filter((g) => !g.own).length, crossed()]).toEqual([2, []]);
    const like = s.state.chats.find((c) => c.name === 'Bill of November')!;
    s.state.chats = [...s.state.chats, { ...like, id: 'new-one', name: 'New one', createdAt: new Date(NOW - 60_000).toISOString() }];
    s.chats = new ChatModel(s.state, s.transcripts, new Set(), NOW);
    s.project.inGroup = { ...s.project.inGroup, 'chat:new-one': 't1' };
    s.show(m);
    frames(m);
    expect([m.related.filter((g) => !g.own).length, crossed()]).toEqual([2, []]);
  }
});
it('the task moves over for the side as long as it does not get small, and not once he moved the map', () => {
  const m = shop().open();
  toTask(m, isle(m, 't1'));
  frames(m);
  m.side = 420;
  frames(m);
  expect(m.chats.filter((c) => isOn(m, c)).every((c) => inWindow(m, c))).toBe(true);
  m.side = 0;
  frames(m);
  const whole = lookOf(m);
  byHand(m);
  m.tx += 90;
  const his = lookOf(m);
  m.side = 420;
  frames(m);
  expect(lookOf(m)).toEqual(his);
  expect(his).not.toEqual(whole);
  // Too wide for what is left: it keeps its size.
  const n = shop().open(1392, 816);
  toTask(n, isle(n, 't1'));
  frames(n);
  const k = n.k;
  n.side = 700;
  frames(n);
  expect(n.k).toBe(k);
});
it('the words at the edge count only whom the tab shows; without the task that is on all come back', () => {
  const s = shop();
  const m = s.open();
  byHand(m);
  [m.k, m.tx, m.ty] = [1, 0, -5000];
  frames(m);
  const all = outside(m).reduce((n, o) => n + o.n, 0);
  toTask(m, isle(m, 't2'));
  frames(m);
  expect(outside(m)).toEqual([]);
  byHand(m);
  m.ty -= 5000;
  frames(m);
  expect(all).toBe(m.chats.length);
  expect(outside(m).reduce((n, o) => n + o.n, 0)).toBe(m.chats.filter((c) => isOn(m, c)).length);
  removeGroup(s.project, s.tasks, 't2');
  s.show(m);
  frames(m);
  expect(m.on).toBeNull();
  expect(m.chats.every((c) => c.vis === 1)).toBe(true);
});
it('with a task alone a card goes to none of the hidden ones, and none of them is taken', () => {
  const s = shop();
  const m = s.open();
  const [c, tax] = [chat(m, 'Compare two models'), chat(m, 'Titles with accents')];
  toTask(m, isle(m, 't1'));
  frames(m);
  grab(m, tax.id);
  expect(m.held).toBeNull();
  drag(s, m, c.id, tax.x - c.x, tax.y - c.y);
  expect(isleOf(m, c)!.id).toBe('t1');
  expect(lies(m)).toEqual([]);
});
it('a tab has the sign of what needs him most, and what has no room goes behind "more", never the one that is on', () => {
  const s = shop();
  const m = s.open();
  expect(tabsOf(m).map((t) => [t.name, t.sign])).toEqual([['AWS costs', 'works'], ['AI pipeline', 'works'], ['Checkout faults', 'asks'], ['Other chats', null]]);
  const tabs = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
  expect(inRow(tabs, [100, 100, 100, 100], 60, null, 400)).toEqual(['a', 'b', 'c', 'd']);
  expect(inRow(tabs, [100, 100, 100, 100], 60, null, 390)).toEqual(['a', 'b', 'c']);
  expect(inRow(tabs, [100, 100, 100, 100], 60, 'd', 390)).toEqual(['a', 'b', 'd']);
});

it('a talk between two tasks makes no room and keeps nothing moving; one within a task does until it has its room', () => {
  const m = shop().open();
  const [a, b] = isle(m, 't1').roots;
  const other = isle(m, OTHER).roots[0]!;
  const talk = (x: Chat, y: Chat) => {
    const [p, q] = x.id < y.id ? [x, y] : [y, x];
    m.talks.set(`${p.id}|${q.id}`, { key: `${p.id}|${q.id}`, a: p, b: q, list: [], count: 1, last: NOW, owed: null, now: true });
    layout(m);
    return m.moving;
  };
  m.talks.clear();
  frames(m);
  const was = stood(m);
  expect([m.moving, talk(a!, other), moved(m, was)]).toEqual([false, false, []]);
  expect(talk(a!, b!)).toBe(true);
  frames(m);
  expect([m.moving, moved(m, was).length > 0]).toEqual([false, true]);
});
