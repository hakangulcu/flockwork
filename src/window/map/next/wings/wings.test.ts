// The map without a window: a canvas that only remembers which words and lines were put where.
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { CHAT, arrange, type Arrange } from '../../../../shared/arranged';
import { WAITS_FOR_USER } from '../../../../shared/describe';
import type { MapAgent, MapChat } from '../../../../shared/map-data';
import { APP_QUIT } from '../../../../shared/cuts';
import type { AgentJob, HeardChat, Id, Message, Project, Task, TranscriptEvent } from '../../../../shared/protocol';
import { standOf, takeBack } from '../../arrange';
import { withAfarDay } from '../../../demo/afar-day';
import { withCrowd } from '../../../demo/crowd';
import { withProjects } from '../../../demo/projects-day';
import { withBothDay } from '../../../demo/both-day';
import { makeDemo } from '../../../demo/data';
import { withMapDay } from '../../../demo/map-day';
import { come, dayOf, give, newChat, type Case, type Day } from '../../../demo/next-day';
import { Model as ChatModel } from '../../../model';
import { arrangedOf } from '../hands/arranged';
import { onMapOf, type OnMap } from '../../../heard';
import { canName, spread } from './calm';
import { carry, dropped, frames, ground, howMany, lift, newGroup, outOfGroup, withLed, wordsFor, type Arranged } from '../hands/places';
import { offersBy } from '../hands/Offer';
import { along, grab, moreNames, release, stay, stays, whole } from '../hands/view';
import { FOOT, byHand, byWheel, endOf, fit, fitTo, hasButtons, light, look, pan, resized, settle, show, slideAgain, slideTo, tick, unlight, unreveal, zoomAt, zoomTo } from './camera';
import { canAnswer, closed, closes, isClear, outside, rests, sameWay, seat, toolsAre, wordsOf, type Pressed } from './edge';
import { along as pointAt, meets } from './beside';
import { bounds, layout, sized } from './layout';
import { litBy, orderOf, waysOf } from './heard';
import { piecesOf, sentenceOf, telling } from './pieces';
import { questionIn, toggle } from './questions';
import { one, COLOURS, newModel, valuesOf, viewOf, type Chat, type Model, type Talk, type ChatState } from './model';
import { paint, type Palette } from './paint';
import { farKey, farY } from './beyond';
import { agentCurve, at, half, leadCurves, ownFrom, talkCurves, type Curve } from './paths';
import { DETAILS, hasName } from './steps';
import { farAt, width, wrap } from './text';
import { arrives } from './lettering';
import { recountRows } from './rows';
import { DOWN, JOB, REST, UP, doesIn, doesOf, groundOf, wayOf, type Track } from './tracks';
import { mayAllow, standing, type Stood } from '../../../allowGuard';
import { AGAIN, asLeft, askers, buttonsOn, clock, isBusy, isPast, latest, sameHere, short, stateOf, sync, topOf } from './world';

vi.stubGlobal('Path2D', class {});
// The afternoon of today: just after midnight a time of yesterday has its day before it.
vi.useFakeTimers({ toFake: ['Date'], now: new Date().setHours(15, 0, 0, 0) });
const NOW = Date.now();
const css = readFileSync(new URL('./values.css', import.meta.url), 'utf8');
const values = valuesOf((n) => new RegExp(`${n}:([^;}]+)`).exec(css)![1]!);
const WIDE = /[A-ZÜİÖMWmw@%&]/;
const measure = (s: string, f: string) => [...s].reduce((w, c) => w + (/[iljt.,:;'| ]/.test(c) ? 0.29 : WIDE.test(c) ? 0.72 : 0.55), 0) * Number(/([\d.]+)px/.exec(f)![1]);
const colours = { ...Object.fromEntries(COLOURS.map((n) => [n, n])), dark: true } as Palette;

function open(day: Day, w: number, h: number, now = NOW): Model {
  const m = newModel(values, measure, now);
  m.top = { right: 460, bottom: 80 };
  sync(m, { app: day.app, transcripts: day.transcripts, project: 'shop' }, now);
  sized(m, w, h);
  settle(m);
  return m;
}
const known = (m: Model) => viewOf(m).lettering!;
type Word = { s: string; x0: number; x1: number; y0: number; y1: number; size: number };
// With all words on the lines there that come: they come and go in a few frames.
function drawn(m: Model, frames = 60) {
  layout(m);
  const none = new Proxy({} as Record<string | symbol, unknown>, { get: (o, key) => o[key] ?? (() => {}), set: (o, key, v) => Reflect.set(o, key, v) }) as unknown as CanvasRenderingContext2D;
  for (let i = 0; i < frames; i++) {
    paint(m, none, colours, 1, false);
    const { blocks } = known(m).now!;
    if (blocks.length === m.sayings.size && blocks.every((b) => m.sayings.get(b.id)?.a === 1) && !m.turns) break;
  }
  return drawnAs(m);
}
// As it stands in this frame: without another step of the layout.
function drawnAs(m: Model) {
  const words: Word[] = [];
  const covered: string[] = [];
  let card: [number, number, number, number] | null = null;
  const lines: { colour: string; points: [number, number][] }[] = [];
  const edges: { colour: string; a: number; box: [number, number, number, number] }[] = []; // of cards
  let shape: [number, number, number, number] | null = null;
  const dots: [x: number, y: number, r: number, colour: string][] = [];
  const signs: { x: number; y: number; high: number; colour: string }[] = []; // how a chat stands, from far
  const small: { x: number; y: number; what: string }[] = []; // all that is drawn as small as a sign, with its form and its colour
  let path: [number, number][] = [];
  const mid = (all: number[]) => (Math.min(...all) + Math.max(...all)) / 2;
  const g = {
    font: '',
    textAlign: 'left',
    globalAlpha: 1,
    strokeStyle: '',
    fillStyle: '',
    beginPath: () => ([path, shape] = [[], null]),
    moveTo: (x: number, y: number) => path.push([x, y]),
    lineTo: (x: number, y: number) => path.push([x, y]),
    bezierCurveTo(a: number, b: number, c: number, d: number, x: number, y: number) {
      const [x0, y0] = path.at(-1)!;
      for (let i = 1; i <= 40; i++) {
        const [t, u] = [i / 40, 1 - i / 40];
        path.push([u ** 3 * x0 + 3 * u * u * t * a + 3 * u * t * t * c + t ** 3 * x, u ** 3 * y0 + 3 * u * u * t * b + 3 * u * t * t * d + t ** 3 * y]);
      }
    },
    arc(x: number, y: number, r: number) {
      dots.push([x, y, r, g.fillStyle]);
      if (r < 14 && g.globalAlpha > 0.5) small.push({ x, y, what: `ring ${g.fillStyle}` });
      if (g.fillStyle === 'ink') signs.push({ x, y, high: 2 * r, colour: 'ink' });
    },
    roundRect: (x: number, y: number, w: number, h: number) => (card = shape = [x, y, x + w, y + h]),
    fill() {
      if (!shape && path.length === 3 && g.fillStyle === 'waits') small.push({ x: mid(path.map((p) => p[0])), y: mid(path.map((p) => p[1])), what: `whole ${g.fillStyle}` });
      if (!card && path.length > 2) signs.push({ x: mid(path.map((p) => p[0])), y: mid(path.map((p) => p[1])), high: Math.max(...path.map((p) => p[1])) - Math.min(...path.map((p) => p[1])), colour: g.fillStyle });
      if (card && g.fillStyle === 'card') for (const a of words) if (a.x0 < card[2] && a.x1 > card[0] && a.y0 < card[3] && a.y1 > card[1]) covered.push(a.s);
      card = null;
    },
    // Ground over a line: it stops there.
    fillRect(x: number, y: number, w: number, h: number) {
      if (w < 4 && h > w) small.push({ x: x + w / 2, y: y + h / 2, what: `bar ${g.fillStyle}` });
      if (g.fillStyle === 'ground') for (const l of lines) l.points = l.points.filter((p) => p[0] < x || p[0] > x + w || p[1] < y || p[1] > y + h);
    },
    stroke(sign?: Path2D) {
      if (!shape && !sign && path.length > 1 && path.length < 5 && Math.max(...path.map((p) => p[0])) - Math.min(...path.map((p) => p[0])) < 20) small.push({ x: mid(path.map((p) => p[0])), y: mid(path.map((p) => p[1])), what: `line ${path.length} ${g.strokeStyle}` });
      if (shape && !sign) edges.push({ colour: g.strokeStyle, a: g.globalAlpha, box: shape });
      if (path.length > 20 && g.globalAlpha > 0.2) lines.push({ colour: g.strokeStyle, points: path });
    },
    fillText(s: string, x: number, y: number) {
      if (g.globalAlpha < 0.2) return;
      const [w, size] = [measure(s, g.font), Number(/([\d.]+)px/.exec(g.font)![1])];
      const x0 = g.textAlign === 'right' ? x - w : g.textAlign === 'center' ? x - w / 2 : x;
      words.push({ s, x0, x1: x0 + w, y0: y - size * 0.72, y1: y + size * 0.05, size });
    },
  };
  const all = new Proxy(g, { get: (o, key) => (key in o ? o[key as keyof typeof o] : () => {}), set: (o, key, v) => Reflect.set(o, key, v) });
  paint(m, all as unknown as CanvasRenderingContext2D, colours, 1, false);
  return { words, lines, covered, dots, edges, signs, small };
}

const DAYS: Case[] = ['swarm', 'alone', 'four', 'many', 'led', 'rest', 'three', 'stress'];
// The same day with four chats of another project that talk with chats here: [from, to, minutes ago].
const beyond = (day: Day, ...talks: [string, string, number][]): Day => {
  const like = day.app.chats[0]!;
  const chats = ['x1', 'x2', 'x3', 'x4'].map((id) => ({ ...like, id, name: `Cost report ${id}`, projectId: 'other', parentId: null, agents: [] }));
  const messages = talks.map(([from, to, min], i): Message => ({ id: `x${i}`, from, to, kind: 'tell', text: 'Does the importer keep the payer of each order?', replyTo: null, status: 'delivered', reason: null, at: new Date(NOW - min * 60_000).toISOString() }));
  return { ...day, app: { ...day.app, projects: [{ id: 'other', name: 'little-shop' } as NonNullable<Day['app']['projects']>[number]], chats: [...day.app.chats, ...chats], messages: [...day.app.messages, ...messages] } };
};
// The same with one more chat of his own, so that his lines bend beside the names.
const two = (which: Case): Day => newChat(dayOf(which, NOW), null);
const SIZES = [[1720, 980], [2560, 1300], [1440, 900]] as const;
const twice = (words: Word[]) => words.flatMap((a, i) => words.slice(i + 1).filter((b) => a.x0 < b.x1 - 1 && b.x0 < a.x1 - 1 && a.y0 < b.y1 && b.y0 < a.y1).map((b) => `${a.s} / ${b.s}`));
const read = (m: Model, which = '') => {
  const { words, lines, covered } = drawn(m);
  expect(covered).toEqual([]);
  if (which.startsWith('swarm')) expect(words.filter((x) => x.x0 < m.top.right && x.y0 < m.top.bottom).map((x) => x.s)).toEqual([]);
  expect(words.length).toBeGreaterThan(3);
  expect(words.filter((x) => x.size < 12).map((x) => x.s)).toEqual([]);
  expect(twice(words)).toEqual([]);
  const crossed = lines.flatMap((l) => words.filter((a) => l.points.some(([x, y]) => x > a.x0 && x < a.x1 && y > a.y0 + 1 && y < a.y1 - 1)).map((a) => `${a.s} (${l.colour})`));
  expect([...new Set(crossed)]).toEqual([]);
};
it.each([...DAYS, 'swarm+'].flatMap((d) => SIZES.map(([w, h]) => [d, w, h] as const)))('%s at %i x %i: every word can be read, none lies on another one, on a line, or under a card or the head', (which, w, h) => {
  const m = open(which === 'swarm+' ? two('swarm') : dayOf(which as Case, NOW), w, h);
  read(m, which);
  if (which === 'swarm+') return;
  // And with chats of another project beside three of these.
  const day = dayOf(which as Case, NOW);
  const { chats } = day.app;
  read(open(beyond(day, ['x1', chats[0]!.id, 4], [chats.at(-1)!.id, 'x2', 200], ['x3', chats[1 % chats.length]!.id, 9]), w, h));
});

it('just after midnight, when a time of yesterday has its day before it, what one chat alone said stands clear of its times', () => {
  const now = new Date(NOW).setHours(0, 20, 0, 0);
  vi.setSystemTime(now);
  try {
    for (const [w, h] of SIZES) read(open(dayOf('alone', now), w, h, now));
  } finally {
    vi.setSystemTime(NOW);
  }
});

it('opens with letters that he can read on the chat where most goes on, counts what lies outside, and shows all of it only when asked', () => {
  let day = dayOf('swarm', NOW);
  for (let i = 0; i < 30; i++) day = newChat(day, null);
  const m = open(day, 1440, 900);
  expect(m.cut).toBe(true);
  expect(drawn(m).words.filter((x) => x.size < 12)).toEqual([]);
  const c = m.chats.find((x) => x.id === m.unfolded)!;
  expect(m.chats.filter((x) => x.open > 0.5)).toEqual([c]);
  const onScreen = (x: { x: number; y: number }) => Math.abs(x.y * m.k + m.ty - 450) < 450 && Math.abs(x.x * m.k + m.tx - 720) < 720;
  expect(onScreen(c)).toBe(true);
  const out = outside(m).reduce((n, e) => n + e.n, 0);
  expect(out).toBeGreaterThanOrEqual(24);
  const partly = (x: Chat) => Math.abs(x.y * m.k + m.ty - 450) < 411 + (x.h! / 2) * m.k && Math.abs(x.x * m.k + m.tx - 720) < 681 + half(m) * m.k;
  expect(out + m.chats.filter(partly).length).toBeGreaterThanOrEqual(m.chats.length);
  for (let i = 0; i < 12; i++) {
    zoomTo(m, 0.8);
    for (let n = 0; n < 400 && look(m); n++) layout(m);
  }
  expect(outside(m)).toEqual([]);
  expect(drawn(m).words.filter((x) => x.size < 11)).toEqual([]);
});

it('draws no word behind the sentence at the top left, wherever the map is moved', () => {
  const m = open(two('swarm'), 1440, 900);
  for (let y = 0; y < 400; y += 23) {
    m.ty -= 23;
    const under = drawn(m).words.filter((w) => w.x0 < m.top.right && w.y0 < m.top.bottom && w.y1 > 0 && !m.chats.some((c) => Math.abs(c.x * m.k + m.tx - (w.x0 + w.x1) / 2) < 160 && Math.abs(c.y * m.k + m.ty - w.y1) < (c.h! / 2) * m.k));
    expect(under.map((w) => w.s)).toEqual([]);
  }
});

it('keeps everybody in his place when an agent comes', () => {
  let day = dayOf('swarm', NOW);
  const m = open(day, 1720, 980);
  const spots = () => new Map<string, unknown>(m.chats.flatMap((c) => [[c.id, [Math.round(c.x), Math.round(c.y)]] as const, ...c.agents.map((a) => [a.id, [a.spot?.half, a.spot?.side, a.slot]] as const)]));
  const was = spots();
  day = come(day, 'lead');
  sync(m, { app: day.app, transcripts: day.transcripts, project: 'shop' }, NOW + 1000);
  layout(m);
  const now = spots();
  expect(now.size).toBe(was.size + 1);
  for (const [id, at] of was) expect([id, now.get(id)]).toEqual([id, at]);
});

it('counts also those that are not drawn, and says nothing is known while the engine is gone', () => {
  const day = dayOf('swarm', NOW);
  const lead = day.app.chats.find((c) => c.id === 'lead')!;
  const over = (lead.agents ?? []).find((a) => a.state === 'done')!;
  const agents = [...(lead.agents ?? []), ...Array.from({ length: 150 }, (_, i) => ({ ...over, id: `past${i}`, endedAt: new Date(NOW - 9e6 - i).toISOString() }))];
  const app = { ...day.app, chats: day.app.chats.map((c) => (c === lead ? { ...c, agents } : c)) };
  const done = agents.filter((a) => a.state === 'done').length;
  const m = open({ ...day, app }, 1720, 980);
  const said = () => drawn(m).words.map((w) => w.s);
  expect(said().join()).toContain(`${done} agents finished`);
  sync(m, { app, transcripts: day.transcripts, project: 'shop', offline: true }, NOW + 1000);
  sync(m, { app, transcripts: day.transcripts, project: 'shop', offline: true }, NOW + 30 * 60_000);
  m.alive = false;
  expect(said().filter((s) => /at work|silent|asks you/i.test(s))).toEqual([]);
  expect(said()).toContain('Not known');
});

/* ---------- many that ended ---------- */

// Three chats of his; the first has so many agents in each state. x: more of a finished one.
const crew = (done: number, more: { work?: number; failed?: number; stopped?: number } = {}, x: Partial<MapAgent> = {}): Day => {
  const day = dayOf('three', NOW);
  const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
  const some = (n = 0, state: MapAgent['state'], y: Partial<MapAgent> = {}) =>
    Array.from({ length: n }, (_, i): MapAgent => ({ id: `${state}${i}`, parentId: null, callId: '', name: `Screen ${i} of ${state}`, kind: 'researcher', state, step: null, startedAt: at(60), endedAt: state === 'working' ? null : at(10 + i / 10), lastAt: at(1), ...y }));
  const agents = [...some(done, 'done', { result: 'One text is cut.', ...x }), ...some(more.work, 'working'), ...some(more.failed, 'failed', { result: 'The page did not open.' }), ...some(more.stopped, 'stopped')];
  return { ...day, app: { ...day.app, chats: day.app.chats.map((c) => (c.id === 'a' ? { ...c, agents, ...(more.work && { state: 'working' as const }) } : { ...c, agents: [] })) } };
};
const said = (m: Model) => drawn(m).words.map((w) => w.s);

it.each([
  [84, {}, '84 agents finished'],
  [83, { failed: 1 }, '83 agents finished'],
  [83, { stopped: 1 }, '83 agents finished, 1 stopped'],
  [81, { work: 3 }, '81 agents finished'],
  [140, { work: 12 }, '140 agents finished'],
  [7, { work: 15 }, '7 agents finished'],
  [7, { work: 24 }, '7 agents finished'],
])('%i finished and %o: they stand in the list, or where that has no room in the count on the card, and not as dots; each of the others has its name, and every word can be read', (done, more, head) => {
  for (const [w, h] of [...SIZES, [1728, 1117]] as const) {
    const m = open(crew(done, more), w, h);
    read(m);
    const c = m.byId.get('a') as Chat;
    const words = said(m);
    expect(words).toContain(c.listOn ? head : `${done} finished`);
    if (c.listOn && done > c.listN) expect(words).toContain(`${done - c.listN} more`);
    const there = c.agents.filter((a) => a.app > 0.5);
    expect(there.every((a) => a.st === 'work' || a.st === 'failed')).toBe(true);
    for (const a of there) expect(words).toContain(a.name);
    if (!('work' in more)) expect([c.listOn, c.list.length > 1]).toEqual([true, true]);
    if (!there.length) expect(c.ext).toEqual({ L: half(m), R: half(m) });
    if ('failed' in more) expect(words.join(' ')).toMatch(/The page did not open, \d/);
    expect(words.filter((s) => s === 'Research')).toEqual([]); // one team alone has no title
    if ('work' in more) continue;
    m.unfolded = 'b'; // folded, its card counts them
    layout(m);
    expect(said(m)).toContain(`${done} finished`);
  }
});

// The first of them is small, and one that leads it stands before it and those below it. down: a word between it and the next one.
const small = (done: number, more: Parameters<typeof crew>[1], down: boolean, beside = 0): Day => {
  let day = crew(done, more);
  for (let i = 0; i < beside; i++) day = newChat(day, 'b');
  const word: Message = { id: 'down', from: 'c', to: 'a', kind: 'tell', text: 'Test the phone first, please', replyTo: null, status: 'delivered', reason: null, at: new Date(NOW - 60_000).toISOString() };
  return { ...day, app: { ...day.app, chats: day.app.chats.map((c) => (c.id === 'b' ? c : { ...c, parentId: 'b' })), messages: [...day.app.messages, ...(down ? [word] : [])] } };
};
const fitted = (day: Day, w: number, h: number): Model => {
  const m = open(day, w, h);
  m.auto = true;
  settle(m);
  return m;
};
const rows = (m: Model) => {
  const c = m.byId.get('a') as Chat;
  return drawn(m).words.filter((w) => /\d+ (finished|stopped)/.test(w.s) && w.x0 > (c.x + half(m)) * m.k + m.tx).map((w) => w.s);
};
const inWing = (m: Model) => (m.byId.get('a') as Chat).agents.filter((a) => a.app > 0.5).map((a) => a.id);

it.each([
  [6, { work: 1 }, '6 agents finished', '6 finished'],
  [6, { failed: 1, stopped: 2 }, '6 agents finished, 2 stopped', '6 finished'],
  [6, {}, '6 agents finished', '6 finished'],
])('a small chat, %i finished and %o: they stand in the list, or with a talk below in the count on the card where that has room, and never in a row beside it', (done, more, head, count) => {
  // Beside three more chats the smaller window has no room for a list, and with a talk not for the count either.
  for (const [w, h, beside] of [[1440, 900, 0], [1440, 900, 3], [2324, 1189, 3]] as const)
    for (const talk of [false, true]) {
      const list = !talk && (w > 2000 || !beside);
      const counted = !list && !(talk && beside && w < 2000);
      const m = fitted(small(done, more, talk, beside), w, h);
      for (let i = 0; i < 4; i++) {
        read(m);
        const c = m.byId.get('a') as Chat;
        const words = said(m);
        expect(rows(m)).toEqual([]);
        expect([words.includes(head), words.includes(count)]).toEqual([list, counted]);
        if (list && done > c.listN) expect(words).toContain(`${done - c.listN} more`);
        expect(inWing(m)).toEqual(c.agents.filter((a) => a.st === 'work' || a.st === 'failed').map((a) => a.id));
        // A press on the count, or on "2 more", is one on all of them.
        if (counted || (list && done > c.listN)) expect(m.hits.map(([id]) => id)).toContain('done:a');
        zoomTo(m, 1.25);
        rest(m);
      }
    }
});

it('where a talk goes down from a small chat, who finished stands beside its dot for 3 minutes and who was stopped for 5; then the card alone counts them, also when the last one ended', () => {
  const at = (down: boolean, min: number, work = 1) => {
    const day = small(2, { work, stopped: 1 }, down);
    return { ...day, app: { ...day.app, chats: day.app.chats.map((c) => ({ ...c, agents: c.agents?.map((a) => (a.id === 'done0' || a.state === 'stopped' ? { ...a, endedAt: new Date(NOW - min * 60_000).toISOString() } : a)) })) } };
  };
  const wing = (down: boolean, min: number, work = 1) => inWing(fitted(at(down, min, work), 1440, 900)).sort();
  expect([wing(true, 2), wing(true, 4), wing(true, 6), wing(true, 6, 0)]).toEqual([['done0', 'stopped0', 'working0'], ['stopped0', 'working0'], ['working0'], []]);
  expect(said(fitted(at(true, 2), 1440, 900))).toEqual(expect.arrayContaining(['1 agent at work', '2 finished', '1 stopped']));
  expect([wing(false, 2), wing(false, 6)]).toEqual([['stopped0', 'working0'], ['working0']]);
  // Who stands in the list does not come back into the wing when a talk begins.
  const m = fitted(at(false, 2), 1440, 900);
  sync(m, { app: at(true, 2).app, transcripts: {}, project: 'shop' }, NOW);
  rest(m);
  expect(inWing(m).sort()).toEqual(['stopped0', 'working0']);
});

it.each([
  ['the last one finishes', small(6, { work: 1 }, false), small(7, {}, false)],
  ['a talk begins below the card', small(6, { work: 1 }, false), small(6, { work: 1 }, true)],
  ['that talk ends', small(6, { work: 1 }, true), small(6, { work: 1 }, false)],
])('in a small chat nothing jumps when %s: the cards glide, and none turns back', (_, from, to) => {
  const m = fitted(from, 1440, 900);
  rest(m);
  sync(m, { app: to.app, transcripts: {}, project: 'shop' }, NOW);
  const way = Array.from({ length: 300 }, () => (layout(m), m.chats.map((c) => c.y)));
  for (const [i, c] of m.chats.entries()) {
    const steps = way.slice(1).map((y, n) => y[i]! - way[n]![i]!).filter((d) => Math.abs(d) > 0.05);
    expect([c.id, Math.max(0, ...steps.map(Math.abs)) < 10, new Set(steps.map(Math.sign)).size < 2]).toEqual([c.id, true, true]);
  }
});

it('the name of a team stands over those who are left of it, not on another team, and counts nobody who finished', () => {
  const day = small(0, { work: 6 }, false);
  const over = ['working0', 'working2', 'working3']; // all above the lane, and the first one of the second team
  const chats = day.app.chats.map((c) => ({ ...c, agents: c.agents?.map((a, i) => ({ ...a, run: { id: `r${i < 3}`, name: i < 3 ? 'Fault hunt' : 'Second look', phase: '' }, ...(over.includes(a.id) && { state: 'done' as const, endedAt: new Date(NOW - 9 * 60_000).toISOString() }) })) }));
  const m = fitted({ ...day, app: { ...day.app, chats } }, 1440, 900);
  read(m);
  expect(rows(m)).toEqual([]);
  expect(said(m)).toEqual(expect.arrayContaining(['Fault hunt', '1 at work', 'Second look', '2 at work', '3 agents finished']));
});

it.each([[1440, 900, 0], [1440, 640, 2]])('what is said beside the name of an agent ends before the words under him, whole or not at all: %i x %i, level %i', (w, h, level) => {
  const day = dayOf('three', NOW);
  const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
  const names = ['Prices', 'Photo sizes', 'Return labels', 'Gift cards', 'Tax rules', 'Old orders', 'Delivery page', 'Shelf plan', 'Winter coats', 'Voucher text', 'Search words', 'Red boxes']; // no team: they stand at both sides
  const agents = names.map((name, i): MapAgent => ({ id: `w${i}`, parentId: null, callId: '', name, kind: 'researcher', state: 'working', step: 'Compares both lists with the invoice of the shop, line by line, and says which of the prices differ', startedAt: at(60), endedAt: null, lastAt: at(i % 3 ? 1 : 9) }));
  const m = open({ ...day, app: { ...day.app, chats: day.app.chats.slice(0, 1).map((c) => ({ ...c, state: 'working' as const, agents })) } }, w, h);
  const c = m.chats[0]!;
  m.older = ['x', 'y', 'z'].map((id) => ({ id, name: id }));
  m.level = level;
  layout(m);
  byHand(m);
  [m.k, m.tx, m.ty] = [1, 0, 0];
  const x = m.him.x;
  let near = 0;
  // Whatever height he has beside it: each agent at the left stands at that of the words under him once.
  for (let y = c.y - 330; y <= c.y + 230; y += 4) {
    [m.him.y, m.tx, m.ty] = [y, 200 - x, 300 - y];
    const { words } = drawnAs(m);
    const older = words.find((q) => q.s === '3 older chats')!;
    const beside = words.filter((q) => q.y0 < older.y1 && q.y1 > older.y0 && q.x0 > 100 && q.x1 < c.x - half(m) + m.tx - 40 && q !== older);
    near += beside.length;
    expect(beside.filter((q) => q.x0 < older.x1 + 11.9).map((q) => `${y - c.y} ${q.s}`)).toEqual([]);
  }
  expect(near).toBeGreaterThan(4);
});

it('a chat alone on the map keeps its agents beside it and has no list', () => {
  const day = crew(6, { work: 1 });
  const m = fitted({ ...day, app: { ...day.app, chats: day.app.chats.slice(0, 1) } }, 900, 560);
  read(m);
  expect([rows(m), inWing(m).length, said(m).includes('6 finished'), said(m).includes('6 agents finished')]).toEqual([[], 7, true, false]);
});

/* ---------- a list costs no words ---------- */

// One leads three and two stand beside it; all but the lead have agents, most of them finished. word: between the first two it leads.
const six = (word = false): Day => {
  const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
  const day = small(0, {}, word);
  const like = day.app.chats[0]!;
  const team = (id: string, n: number, work: number) => Array.from({ length: n }, (_, i): MapAgent => ({ id: `${id}${i}`, parentId: null, callId: '', name: `Screen ${i}`, kind: 'researcher', state: i < work ? 'working' : 'done', step: null, startedAt: at(60), endedAt: i < work ? null : at(10 + i), lastAt: at(1), ...(i >= work && { result: 'One text is cut.' }) }));
  const of = (id: string, by: string | null, n: number, work: number, min: number) => ({ ...like, id, name: `Work on ${id}`, parentId: by, createdAt: at(min), state: 'working' as const, agents: team(id, n, work) });
  return { ...day, app: { ...day.app, chats: [of('b', null, 0, 0, 80), of('a', 'b', 7, 2, 70), of('c', 'b', 5, 1, 60), of('d', 'b', 6, 1, 50), of('e', null, 3, 1, 40), of('f', null, 4, 0, 30)] } };
};
const more = (n: number): Day => {
  let day = six();
  for (let i = 0; i < n; i++) day = newChat(day, 'b');
  return { ...day, app: { ...day.app, chats: day.app.chats.map((c, i) => (i < 6 ? c : { ...c, id: `more${i}`, createdAt: new Date(NOW - 1000 + i).toISOString() })) } };
};
const later = (m: Model, day: Day, s: number) => {
  sync(m, { app: day.app, transcripts: {}, project: 'shop' }, NOW + s * 1000);
  rest(m, true);
  const c = m.byId.get('a') as Chat;
  return c.listOn ? c.list.map((o) => o.id) : [];
};

it('six chats are shown as large as without a list, and only where it costs nothing they have one', () => {
  const at = (w: number, h: number, word: boolean) => {
    const m = fitted(six(word), w, h);
    read(m);
    return [m.k >= (w > 2000 ? 0.93 : 0.9), (m.byId.get('a') as Chat).listOn];
  };
  expect([at(1440, 900, true), at(2324, 1189, false), at(2324, 1189, true)]).toEqual([[true, false], [true, true], [true, false]]);
  expect(at(1440, 900, false)[0]).toBe(true);
});

it('when chats come the list loses its rows from the end and then goes, and the map stays; no row comes back within a minute, then one after the other', () => {
  const m = fitted(six(), 2324, 1189);
  let had = later(m, six(), 0);
  expect(had.length).toBe(4);
  const seen = new Set<number>();
  for (const [i, n] of [2, 3, 4].entries()) {
    const now = later(m, more(n), 5 + i);
    expect([n, now, m.k >= 0.929]).toEqual([n, had.slice(0, now.length), true]);
    seen.add(now.length);
    had = now;
  }
  expect([seen.size > 1, had, said(m).includes('5 finished')]).toEqual([true, [], true]);
  const back = [10, 30, 66, 68, 70, 72, 74].map((s) => later(m, six(), s).length);
  expect(back).toEqual([0, 0, 0, 0, 1, 1, 2]);
});

it('when a chat unfolds each row of its list comes once the card below has made room for it, and only then it can be pressed', () => {
  const m = fitted(six(), 2324, 1189);
  const all = ['a', 'c', 'd'].map((id) => m.byId.get(id) as Chat).sort((p, q) => p.y - q.y);
  for (const [c, back] of [[all[0]!, all[2]!], [all[1]!, all[0]!]] as const) {
    m.unfolded = back.id;
    rest(m);
    m.dt = 1 / 60;
    m.unfolded = c.id;
    recountRows(m);
    const [bad, came]: [string[], number[]] = [[], []];
    for (let i = 0; i < 90; i++) {
      layout(m);
      const { words } = drawnAs(m);
      look(m);
      const tops = m.chats.filter((q) => q !== c && q.y > c.y && Math.abs(q.x - c.x) < 2 * half(m)).flatMap((q) => ground(m, q).map((b) => (q.y + b[1]) * m.k + m.ty));
      const list = words.filter((w) => w.y0 > (c.y + c.h! / 2) * m.k + m.ty && w.x0 > (c.x - half(m)) * m.k + m.tx && w.x1 < (c.x + half(m)) * m.k + m.tx && w.y0 < Math.min(...tops) + 200 && /finished|cut|Screen|more/.test(w.s));
      bad.push(...list.filter((w) => w.y1 > Math.min(...tops) - 8 && w.y0 < Math.min(...tops)).map((w) => `${i} ${w.s}`));
      came.push(m.hits.filter(([id]) => c.list.some((o) => o.id === id)).length);
    }
    expect([c.id, bad]).toEqual([c.id, []]);
    expect([came[0], came.at(-1), came.every((n, i) => !i || n >= came[i - 1]!)]).toEqual([0, c.list.length, true]);
    expect(c.list.length).toBeGreaterThan(1);
  }
});

it('the rows are counted only when something changed, not in the frame in which it came, and not again in each frame while the map glides', () => {
  const m = fitted(six(), 2324, 1189);
  rest(m);
  // Only a count tries the map without all that. Says in which frames there was one.
  let [rows, counts] = [m.rows, 0];
  Object.defineProperty(m, 'rows', { get: () => rows, set: (n: number) => void (n < 0 && counts++, (rows = n)), enumerable: true, configurable: true });
  const run = (day: Day, ms: number, frames: number) => {
    sync(m, { app: day.app, transcripts: {}, project: 'shop' }, NOW + ms);
    const at: number[] = [];
    for (let i = 0; i < frames; i++) {
      const before = counts;
      m.clock += m.dt * 1000;
      layout(m);
      look(m);
      if (counts > before) at.push(i);
    }
    return at;
  };
  for (let i = 1; i <= 8; i++) expect(run(six(), i * 250, 2)).toEqual([]);
  expect(run(more(2), 5000, 9)).toEqual([1]);
  expect(m.still).toBe(0); // it glides, and more come
  expect(run(more(3), 5300, 3)).toEqual([1]);
  const last = run(more(4), 5400, 400);
  expect([last.length, last[0]! > 1, last[0]! * m.dt < 0.25]).toEqual([1, true, true]); // it waits a little, and what it finds holds for the end of the way
});

it('the rows stay as they were while he looks nearer or moves the map, also when chats come; Fit counts them again', () => {
  const m = fitted(six(), 2324, 1189);
  zoomTo(m, 1.25);
  expect([later(m, six(), 1).length, later(m, more(4), 2).length]).toEqual([4, 4]);
  m.auto = true;
  settle(m);
  expect(later(m, more(4), 3)).toEqual([]);
});

it('of two cards that he put below each other the list of the upper one never pushes the lower one', () => {
  const day = six();
  const m = fitted(day, 2324, 1189);
  rest(m);
  const c = m.byId.get('a') as Chat;
  const { x, y } = corner(m, c);
  const below = { a: { x, y }, c: { x, y: y + c.h! + 34 + 150 } }; // room for one row, not for four
  put(m, day, below);
  m.auto = true;
  settle(m);
  rest(m);
  expect([c.listOn, c.list.length < 4, Math.round(corner(m, m.byId.get('c') as Chat).y - corner(m, c).y)]).toEqual([true, true, Math.round(c.h! + 184)]);
});

it('a count of the rows changes no place, no order and not who stands above whom, also in what the map remembers for an Undo', () => {
  const day = six();
  const m = fitted(day, 2324, 1189);
  rest(m);
  byHand(m);
  const [a, d, e] = ['a', 'd', 'e'].map((id) => corner(m, m.byId.get(id) as Chat)) as [Places[string], Places[string], Places[string]];
  put(m, day, { d: { x: d.x + 60, y: d.y - 40 } });
  put(m, day, { d: { x: d.x + 60, y: d.y - 40 }, e: { x: 1900, y: e.y } }, [{ id: 'g', name: 'Payments', chats: ['c', 'f'] }]);
  // No room for a list between two that he placed: with one, somebody would have to go past them.
  put(m, day, { d: { x: a.x, y: a.y + 480 }, f: { x: a.x, y: a.y - 200 } });
  // All of it, also what stands inside of what.
  const plain = (x: unknown): unknown => (x instanceof Map ? [...x].map(plain) : x instanceof Set ? [...x] : Array.isArray(x) ? x.map(plain) : x && typeof x === 'object' ? Object.entries(x).map(([k, v]) => [k, plain(v)]) : x);
  const all = () => JSON.stringify([plain(m.laid), plain(m.stood), plain(m.rooms), m.mid, m.order, m.opened, m.him, m.chats.map((c) => [c.id, c.X, c.Y, c.x, c.y])]);
  for (const rows of [0, 1, 4]) {
    m.rows = rows;
    rest(m);
    const was = all();
    for (const news of ['', 'more']) {
      [m.now, m.clock, m.still, m.counted] = [m.now + 120_000, m.clock + 5000, 9, { news, key: '', now: -Infinity, clock: -Infinity }];
      recountRows(m);
    }
    expect([rows, all() === was]).toEqual([rows, true]);
  }
});

it('a list above a card that he placed has only the rows that have room there: it never presses the chats between them against it, and moves nothing that he put down', () => {
  const day = six();
  const heights = (m: Model) => ['a', 'c'].map((id) => Math.round((m.byId.get(id) as Chat).Y));
  const free = fitted(day, 2324, 1189);
  rest(free);
  const seat = corner(free, free.byId.get('d') as Chat);
  expect((free.byId.get('a') as Chat).list.length).toBe(4);
  // d stands below c, and c below the list.
  const drop = (off: number) => {
    const m = fitted(day, 2324, 1189);
    rest(m);
    const [seen, d] = [new Set<string>(), m.byId.get('d') as Chat];
    for (let i = 0; i < 8; i++) {
      sync(m, { app: day.app, transcripts: {}, project: 'shop', arranged: arrangedWith(day, { d: { x: seat.x, y: seat.y + off } }) }, NOW + i * 61_000);
      rest(m);
      seen.add(JSON.stringify(corner(m, d)));
    }
    expect([off, [...seen], covers(m)]).toEqual([off, [JSON.stringify({ x: seat.x, y: seat.y + off })], []]);
    const [a, now] = [m.byId.get('a') as Chat, heights(m)];
    const rows = a.listOn ? a.list.length : 0;
    m.rows = 0;
    rest(m);
    const c = m.byId.get('c') as Chat;
    const room = d.Y - d.U - now[1]! - c.D;
    expect([off, rows, now[1] === heights(m)[1] || room > m.v.gap[m.level]! - 1]).toEqual([off, rows, true]);
    return { now, rows };
  };
  // Where there is room for all of them the list stays, and nobody moves for the drop.
  for (const off of [0, 60]) expect([off, drop(off)]).toEqual([off, { now: heights(free), rows: 4 }]);
  drop(400);
  const [some, few] = [-60, -100].map((off) => drop(off).rows) as [number, number];
  expect([some < 4, few <= some]).toEqual([true, true]);
  // Farther away d gives its room up: from then on c holds the middle, and the list has its room above it.
  expect(drop(-160).rows).toBe(4);
});

// Of six agents of each chat five finished, or none of chat v; two of the chats talk.
const fed = (his: string, led: string, v = ''): Day => {
  const day = spoken(his, led, [['s', 'd', 2, 'The total jumps on small phones']]);
  const agents = crew(5, { work: 1 }).app.chats.find((c) => c.id === 'a')!.agents!;
  return { ...day, app: { ...day.app, chats: day.app.chats.map((c) => ({ ...c, state: 'working' as const, agents: agents.filter((a) => c.id !== v || a.state === 'working').map((a) => ({ ...a, id: c.id + a.id })) })) } };
};
// Whose card counts them, whether a list stands there, and how large the map is drawn. b leads the others: it always counts.
const countedOn = (m: Model) => ({ on: m.chats.filter((c) => c.t.foot.some((f) => /finished/.test(f.text))).map((c) => c.id).sort().join(''), list: m.chats.some((c) => c.listOn), k: m.k });
it('in the closest way every chat counts who finished, before one of them has a list, but only where the map gets no smaller for it than 0.93: else none of the small cards does, and there is no list', () => {
  const [roomy, tight] = [760, 640].map((h) => countedOn(open(fed('ab', 'dsp'), 1440, h)));
  expect([roomy!.on, roomy!.list]).toEqual(['bdps', true]); // a has the list
  expect(roomy!.k).toBeGreaterThanOrEqual(0.93);
  expect(tight).toEqual({ on: 'b', list: false, k: expect.closeTo(0.925, 2) });
});

it.each([[720, 'b'], [740, 'bdps']])('when the agents of one more chat finish, the counts of all go or stay in one step, as the same day opens, and nothing comes back later: 1440 x %i', (h, end) => {
  const m = open(fed('ab', 'dsp', 's'), 1440, h);
  rest(m);
  const seen = [countedOn(m).on];
  m.dt = 1 / 30;
  // 80 s; the engine says something each second.
  for (let i = 0; i < 2400; i++) {
    if (i % 30 === 0) sync(m, { app: fed('ab', 'dsp').app, transcripts: {}, project: 'shop' }, NOW + 5000 + (i * 1000) / 30);
    m.clock += 1000 / 30;
    layout(m);
    look(m);
    const { on } = countedOn(m);
    if (on !== seen.at(-1)) seen.push(on);
  }
  expect(seen).toEqual(['bdp', end]);
  expect(countedOn(m)).toEqual({ ...countedOn(open(fed('ab', 'dsp'), 1440, h)), k: expect.closeTo(m.k) });
  expect(m.k).toBeGreaterThan(0.93);
});

it('a card that has no room for all it counts says the first part shorter, then leaves out the last ones, never who failed', () => {
  const foot = (day: Day) => {
    const m = open(day, 1440, 900);
    const c = m.byId.get('a') as Chat;
    const { foot } = c.t;
    expect(foot.reduce((x, f) => x + width(m, f.text, 13, f.is === 'work' ? 600 : 400) + 16, -16)).toBeLessThanOrEqual(2 * half(m) - 44);
    return foot.map((f) => f.text);
  };
  const lead = (x: Parameters<typeof crew>[1]) => {
    const day = crew(120, x);
    const word: Message = { id: 'w', from: 'b', to: 'a', kind: 'tell', text: 'Good', replyTo: null, status: 'delivered', reason: null, at: new Date(NOW - 60_000).toISOString() };
    return { ...day, app: { ...day.app, messages: [...day.app.messages, word], chats: day.app.chats.map((c) => (c.id === 'c' ? { ...c, parentId: 'a' } : c)) } };
  };
  expect(foot(lead({ work: 12, failed: 1, stopped: 3 }))).toEqual(['1 chat, 12 agents', '1 failed', '120 finished']);
});

it('nothing jumps when one of 25 at work ends and another one comes; from 18 on they close up, and so do the dots of a map that opens', () => {
  const m = open(crew(5, { work: 25 }), 1720, 980);
  const at = (work: number) => {
    sync(m, { app: crew(30 - work, { work }).app, transcripts: {}, project: 'shop' }, NOW);
    rest(m);
    const c = m.byId.get('a') as Chat;
    return [c.few, c.agents.filter((a) => a.app > 0.5).length];
  };
  expect([25, 24, 25, 19, 18, 24, 25].map(at)).toEqual([[false, 30], [false, 30], [false, 30], [false, 30], [true, 18], [true, 24], [false, 30]]);
  expect((open(crew(5, { work: 24 }), 1720, 980).byId.get('a') as Chat).few).toBe(true);
});

it('the names of a column with twelve go with the thirteenth, and come back when it has nine, not each time one ends', () => {
  // Three teams: the second one has a column of its own.
  const kinds = (work: number): Day => {
    const day = crew(20, { work });
    return { ...day, app: { ...day.app, chats: day.app.chats.map((c) => ({ ...c, agents: c.agents?.map((a) => (a.state === 'done' ? a : { ...a, kind: a.id === 'working0' ? 'reviewer' : 'implementer' })) })) } };
  };
  const m = open(kinds(13), 2560, 1300);
  const names = (column: number) => {
    sync(m, { app: kinds(column + 1).app, transcripts: {}, project: 'shop' }, NOW);
    rest(m);
    const c = m.byId.get('a') as Chat;
    expect(Math.max(...c.parts.map((p) => p.n))).toBe(column);
    return c.slim;
  };
  expect([12, 13, 12, 10, 9, 12].map(names)).toEqual([true, false, false, false, true, true]);
});

it('the agents of a workflow keep their dots until its last one ended; then they are one row that counts all of them, also those that are not drawn', () => {
  const run = { id: 'w', name: 'Fault hunt', phase: 'Find' };
  const day = crew(149, { work: 1 }, { run });
  const inRun = (state: MapAgent['state'], min: number): Day => ({ ...day, app: { ...day.app, chats: day.app.chats.map((c) => (c.id === 'a' ? { ...c, agents: c.agents!.map((a) => (a.id === 'working0' ? { ...a, run, state, endedAt: state === 'done' ? new Date(NOW - min * 60_000).toISOString() : null } : a)) } : c)) } });
  const dots = (m: Model) => m.agents.filter((a) => a.chat.id === 'a' && a.app > 0.5).length;
  expect(dots(open(inRun('working', 0), 1720, 980))).toBe(91);
  expect(dots(open(inRun('done', 0), 1720, 980))).toBe(90); // the next step may begin
  const m = open(inRun('done', 1), 1720, 980);
  expect(dots(m)).toBe(0);
  expect(said(m)).toEqual(expect.arrayContaining(['150 agents finished', '150 finished']));
  expect(said(m).filter((s) => /^\d+ more$/.test(s))).toEqual([]);
});

it('counts those that the list of the chat itself has no room for, as ended', () => {
  const day = crew(300);
  const app = { ...day.app, chats: day.app.chats.map((c) => (c.id === 'a' ? { ...c, agentsMore: 12 } : c)) };
  const m = open({ ...day, app }, 2560, 1300);
  expect(said(m)).toEqual(expect.arrayContaining(['300 agents finished, 12 more ended', `${312 - (m.byId.get('a') as Chat).listN} more`]));
});

it('says on the card how a chat stands, in words that are true, and at the top whom nobody heard of', () => {
  const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
  const of = (x: Partial<MapChat>, transcripts = dayOf('three', NOW).transcripts) => {
    const day = dayOf('three', NOW);
    const m = open({ ...day, transcripts, app: { ...day.app, chats: day.app.chats.map((c) => (c.id === 'a' ? { ...c, ...x } : c)) } }, 1720, 980);
    return { m, text: stateOf(m, m.byId.get('a') as Chat).text, words: said(m), top: topOf(m) };
  };
  const silent = of({ state: 'working', quietSince: at(7), step: { text: 'Running npm test', since: at(9) } });
  expect(silent.text).toBe('Silent for 7 min');
  expect(silent.words).toEqual(expect.arrayContaining(['Silent for 7 min', 'Running npm test']));
  expect(silent.top.hush).toEqual({ id: 'a', text: 'Text for the winter sale silent for 7 min' });
  // Nor is its sign the lit one of who is at work.
  const lit = ({ m }: { m: Model }) => {
    const c = m.byId.get('a') as Chat;
    const [x, y] = onScreen(m, c.x + half(m) - one(m, 'card-pad'), c.y - c.h! / 2);
    return drawn(m).dots.some(([dx, dy, r]) => r >= 7.5 && Math.abs(dx - x) < 12 && dy > y && dy < y + 60);
  };
  expect([lit(silent), lit(of({ state: 'working' }))]).toEqual([false, true]);
  // A long step is no silence: the engine hears of it.
  expect(of({ state: 'working', lastTurnAt: at(30), step: { text: 'Running npm test', since: at(20) } }).text).toBe('At work');
  const behind = of({ state: 'working', asksTrust: { since: at(1), first: false } });
  expect([behind.text, behind.words.includes('Starts once you trust the project.')]).toEqual(['Waits', true]);
  // "Its terminal" is the tab of a chat of the app.
  const there = of({ found: 'terminal', state: 'working', words: undefined, agents: [], step: { text: WAITS_FOR_USER, since: at(6) } });
  expect([there.text, (there.m.byId.get('a') as Chat).asks]).toEqual(['Asks you', 'Waiting for your answer in your terminal']);
  // It has started, and nobody wrote to it yet: it finished nothing.
  expect(of({ state: 'idle', step: null, lastTurnAt: null, words: undefined, agents: [] }, {}).text).toBe('New');
  expect(of({ state: 'stopped', stoppedAt: at(5) }).text).toBe(`Stopped by you ${clock(NOW - 5 * 60_000)}`);
  expect(of({ state: 'stopped' }).text).toMatch(/^Stopped \d/);
  expect(of({ state: 'idle', step: null, lastTurnAt: at(9), words: { seq: 1, orderAt: at(8), canceledAt: at(5) }, agents: [] }).text).toBe(`Stopped ${clock(NOW - 5 * 60_000)}`);
  const failed = of({ state: 'crashed', lastTurnAt: at(5) });
  expect([failed.text, failed.top.rest, silent.top.rest]).toEqual([`Failed ${clock(NOW - 5 * 60_000)}`, false, true]);
  // He starts it again: nobody tells when, but the window sees it.
  const again = (state: MapChat['state'], x: Partial<MapChat> = {}) => {
    const { m } = failed;
    const { app } = dayOf('three', NOW);
    sync(m, { app: { ...app, chats: app.chats.map((c) => (c.id === 'a' ? { ...c, state, lastTurnAt: at(5), ...x } : c)) }, transcripts: {}, project: 'shop' }, NOW + 1000);
    m.alive = false;
    return [stateOf(m, m.byId.get('a') as Chat).text, said(m).join(' ').includes(AGAIN)];
  };
  again('starting');
  expect(again('idle')).toEqual([`Restarted ${clock(NOW + 1000)}`, true]);
  const then = new Date(NOW + 2000).toISOString();
  expect(again('idle', { lastTurnAt: then, words: { seq: 1, said: { text: 'It is in the file.', at: then }, answeredAt: then } })).toEqual([`Finished ${clock(NOW + 2000)}`, false]);
});

it('says of a chat on a new order what it does now, and its answer to the order before only as the last one; its card keeps its height', () => {
  const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
  const day = dayOf('three', NOW);
  const answer = 'The command finished after 40 seconds.';
  const as = (x: Partial<MapChat>, orderAt: number) => ({ ...day, transcripts: { a: [{ chatId: 'a', seq: 1, at: at(12), item: { type: 'assistant_text' as const, text: answer } }] }, app: { ...day.app, chats: day.app.chats.map((c) => (c.id === 'a' ? { ...c, agents: [], state: 'working' as const, words: { seq: 1, orderAt: at(orderAt), said: { text: answer, at: at(12) }, answeredAt: at(12) }, ...x } : c)) } });
  const m = open(as({ state: 'idle', step: null }, 14), 1720, 980);
  const card = (day: Day) => {
    sync(m, { app: day.app, transcripts: day.transcripts, project: 'shop' }, NOW);
    settle(m);
    const words = drawn(m).words.map((w) => w.s).join(' ');
    return [words.includes('Running npm test'), words.includes('finished after 40'), words.includes(`Its last answer, ${clock(NOW - 12 * 60_000)}:`), (m.byId.get('a') as Chat).h];
  };
  const [, , , high] = card(as({ state: 'idle', step: null }, 14));
  const step = { text: 'Running npm test', since: at(1) };
  expect(card(as({ step }, 2))).toEqual([true, false, false, high]);
  expect(card(as({ step: { ...step, text: `Running npm test ${'-- a long list of files '.repeat(20)}` } }, 2))[3]).toBe(high);
  expect(card(as({ step: null }, 2))).toEqual([false, false, true, high]); // nobody knows what it does: one line, so the answer is cut
  expect(card(as({ step }, 14))).toEqual([false, true, false, high]); // what it says in the middle of its work is no old answer
});

it('names on the card the account whose limits a chat in the Claude app uses, not the one whose folder holds its file, and no account while nobody knows', () => {
  const day = dayOf('three', NOW);
  const accounts = [...day.app.accounts!, { ...day.app.accounts![0]!, id: 'p', name: 'Claude Personal' }];
  const as = (runsOn?: string | null) => ({ app: { ...day.app, accounts, chats: day.app.chats.flatMap((c) => (c.id === 'a' ? [{ ...c, accountId: 'c', found: 'claude_app' as const, runsOn, state: 'working' as const }] : [])) }, transcripts: {} });
  const m = open(as(), 2560, 1300);
  const names = (runsOn?: string | null) => {
    sync(m, { ...as(runsOn), project: 'shop' }, NOW);
    return [said(m).filter((s) => /^Claude |the Claude app/.test(s)), (m.byId.get('a') as Chat).vendor];
  };
  expect(names()).toEqual([['In the Claude app'], 'claude']);
  expect(names('p')).toEqual([['Claude Personal', 'in the Claude app'], 'claude']);
  expect(names(null)).toEqual([['In the Claude app'], 'claude']);
});

it('does not say that nothing waits while a card says that an agent failed, also one of an earlier order', () => {
  const day = crew(20, { failed: 1 });
  const app = { ...day.app, chats: day.app.chats.map((c) => (c.id === 'a' ? { ...c, agentsFrom: new Date(NOW).toISOString() } : c)) };
  const m = open({ ...day, app }, 1720, 980);
  expect(said(m)).toContain('1 failed');
  expect([topOf(m).failed, topOf(m).rest]).toEqual([0, false]);
});

it.each([['led', 5], ['four', 5], ['stress', 9]] as const)('%s: no word lies on another one after Fit and %i times +, also where a chat waits for one with a long name', (which, times) => {
  const day = dayOf(which, NOW);
  const chats = day.app.chats.map((c, i, all) => (i % 3 === 2 && !c.agents?.length ? { ...c, state: 'waiting_for_chat' as const, step: null, waitingFor: all[i - 1]!.id } : c));
  for (const [w, h] of [[1440, 900], [2324, 1189]] as const) {
    const m = open({ ...day, app: { ...day.app, chats } }, w, h);
    m.auto = true;
    settle(m);
    for (let i = 0; i < times; i++) {
      zoomTo(m, 1.25);
      rest(m);
      expect([w, i, twice(drawn(m).words)]).toEqual([w, i, []]);
    }
  }
});

it('the line to a chat that failed is red up to its card, but not the part that others share', () => {
  const day = dayOf('led', NOW);
  const m = open({ ...day, app: { ...day.app, messages: [], chats: day.app.chats.map((c) => (c.id === 's' ? { ...c, state: 'crashed' as const } : c)) } }, 2560, 1300);
  const [c, lead] = [m.byId.get('s') as Chat, m.byId.get('l') as Chat];
  const red = drawn(m).lines.filter((l) => l.colour === 'failed').map((l) => l.points.map(([x, y]) => [(x - m.tx) / m.k, (y - m.ty) / m.k] as const));
  const to = red.find((p) => Math.hypot(p.at(-1)![0] - (c.x - half(m)), p.at(-1)![1] - c.y) < 1)!;
  expect(to[0]![0]).toBeGreaterThan(lead.x + half(m) + 20);
});

it('names on the card who a chat wrote with that has no place on this map', () => {
  const day = dayOf('led', NOW);
  const said = { ...day.app.messages[0]!, id: 'x1', from: 's', to: 'not-found:Billing helper', at: new Date(NOW - 60_000).toISOString() };
  const m = open({ ...day, app: { ...day.app, messages: [...day.app.messages, said] } }, 2560, 1300);
  expect(drawn(m).words.filter((w) => w.s.startsWith('to Billing helper, not found'))).toHaveLength(1);
});

it('moves words apart just as far as they need, and keeps them in order', () => {
  const at = (y: number) => ({ y, h: 40, p: 0 });
  const out = spread([at(100), at(110), at(300)], 0, 400, 10);
  out.slice(1).forEach((o, i) => expect(o.p - out[i]!.p).toBeGreaterThanOrEqual(49.9));
  expect(out.at(-1)!.p).toBeCloseTo(300);
  expect(spread(Array.from({ length: 9 }, () => at(50)), 0, 200, 10).every((o) => o.p >= 0 && o.p <= 200)).toBe(true);
});

it.each([
  ['nobody', [], [], 0],
  ['a chat that wrote to one here', [['x1', 'l0', 4]], ['x1'], 0],
  ['a chat that one here wrote to', [['l1', 'x2', 90]], ['x2'], 0],
  ['none that was quiet for days', [['x1', 'l0', 4000]], [], 0],
  ['three at most', [['x1', 'l0', 4], ['x2', 'l1', 5], ['x3', 'l2', 6], ['x4', 'l3', 7]], ['x1', 'x2', 'x3'], 1],
] as [string, [string, string, number][], string[], number][])('shows of the talks with other projects: %s', (_, talks, ids, more) => {
  const m = open(beyond(dayOf('four', NOW), ...talks), 1720, 980);
  expect([m.far.map((f) => f.id).sort(), m.farMore]).toEqual([ids, more]);
  expect(m.chats.some((c) => c.id.startsWith('x'))).toBe(false);
  const small = open(beyond(dayOf('four', NOW), ...talks), 1200, 700); // what lies outside is counted, these cards too
  const seen = [...small.chats.map((c) => c.y), ...small.far.map(farY)].filter((y) => Math.abs(y * small.k + small.ty - 350) < 350).length;
  expect(outside(small).reduce((n, e) => n + e.n, 0) + seen).toBeGreaterThanOrEqual(small.chats.length + small.far.length);
});

it('names a chat of a task with its task, also where there is little room, and without it to one of the same task', () => {
  const day = dayOf('four', NOW);
  const app = { ...day.app, tasks: [{ id: 't', name: 'Search filters for the new table of orders' } as Day['app']['tasks'][number]], chats: day.app.chats.map((c) => (c.id === 'l0' ? { ...c, taskId: 't', name: 'Lead' } : c.id === 'k0' ? { ...c, taskId: 't', name: 'Coder' } : c)) };
  const m = open({ ...day, app }, 1720, 980);
  const [lead, coder] = ['l0', 'k0'].map((id) => m.chats.find((c) => c.id === id)!);
  expect([coder!.name, short(coder!), short(coder!, lead)]).toEqual(['Search filters for the new table of orders · Coder', 'Search filters for… · Coder', 'Coder']);
});

it('keeps the line of a question open until it is answered, and says how long that takes', () => {
  const day = dayOf('led', NOW);
  const [from, to] = day.app.chats.filter((c) => c.parentId === 'l');
  const ask: Message = { id: 'open', from: from!.id, to: to!.id, kind: 'ask', text: 'Which tax counts for a voucher?', replyTo: null, status: 'delivered', reason: null, at: new Date(NOW - 42 * 60_000).toISOString() };
  const words = (waits: boolean, more: Message[] = []) => {
    const app = { ...day.app, chats: day.app.chats.map((c) => (c === from && waits ? { ...c, state: 'waiting_for_chat' as const, waitingFor: to!.id } : c)), messages: [ask, ...more] };
    return drawn(open({ ...day, app }, 1720, 980)).words.map((w) => w.s).join(' ');
  };
  expect(words(true)).toMatch(/Which tax counts for a voucher\?.*Not answered for 42 min/);
  expect(words(false, [{ ...ask, id: 'then', from: to!.id, to: from!.id, kind: 'answer', replyTo: 'open', text: 'That of the goods.' }])).not.toContain('answered for');
});

it('cuts a name of one long word where its card ends', () => {
  const m = open(dayOf('alone', NOW), 1440, 900);
  for (const l of wrap(m, 'x'.repeat(200), 18, 600, 272, 4)) expect(width(m, l.replace('\u200b', ''), 18, 600)).toBeLessThanOrEqual(272);
});

/* ---------- the side beside it ---------- */

// long: also when nothing moves any more, for what comes back after a time.
function rest(m: Model, long = false): void {
  m.alive = true;
  m.dt = 1 / 30;
  // As the app draws (index.tsx): no more once nothing moves.
  for (let i = 0; i < 400; i++) {
    layout(m);
    if (!look(m) && !m.moving && m.still >= 11 && !long) return;
  }
}
const view = (m: Model) => [m.k, m.tx, m.ty].map((n) => Math.round(n * 100) / 100);
function press(m: Model, id: string, covered: number): [left: number, right: number] {
  const c = m.byId.get(id) as Chat;
  if (c.agents.length) m.unfolded = id;
  show(m, id, covered);
  rest(m);
  return [(c.x - half(m)) * m.k + m.tx, (c.x + half(m)) * m.k + m.tx];
}

it.each([[1728, 1117], [1440, 900], [1020, 700]])('brings what was opened clear of the side with its name in sight, also when it unfolds there or the map is large: %i x %i', (width, height) => {
  for (const id of ['l', 'p', 'q', 'u'])
    for (const large of [1, 1.25]) {
      const m = open(dayOf('led', NOW), width, height);
      rest(m);
      if (large > 1) zoomTo(m, large);
      rest(m);
      const [left, right] = press(m, id, 700);
      const room = width - 700;
      expect([id, large, left >= 23]).toEqual([id, large, true]);
      if (right - left <= room - 48) expect([id, large, right <= room - 23]).toEqual([id, large, true]);
    }
});

it('an agent that he presses and the chat it belongs to both stay in sight beside the side; without room for both the card does, and so does that of the first one in a list', () => {
  const [seen, bad] = [{ both: 0, card: 0, left: 0 }, [] as string[]];
  const isIn = (m: Model, c: Chat) => {
    const [x0, y0, x1, y1] = inWindow(m, c);
    return c.inside > 0.5 && x0 >= 23 && x1 <= m.VW - m.side - 23 && y0 >= m.top.bottom && y1 <= m.VH - 86;
  };
  for (const side of [700, 860]) {
    const first = open(dayOf('swarm', NOW), 1440, 900);
    rest(first);
    const its = first.agents.filter((a) => a.app > 0.5 && !a.listed && a.chat.id === first.unfolded);
    for (const id of its.filter((_, i) => i % 4 === 0).map((a) => a.id)) {
      const m = open(dayOf('swarm', NOW), 1440, 900);
      m.side = side;
      m.sel = id;
      show(m, id, side);
      rest(m);
      const a = m.agents.find((q) => q.id === id)!;
      const [x, y] = [a.x * m.k + m.tx, a.y * m.k + m.ty];
      const isWide = Math.abs(a.x - a.chat.x) * m.k + half(m) * m.k + 180 > 1440 - side - 48;
      seen[isWide ? 'card' : 'both']++;
      seen.left += Number(a.sg < 0);
      if (!isIn(m, a.chat) || (!isWide && (x < 180 || x > 1440 - side - 180))) bad.push(`beside ${side}, ${a.name}: card ${inWindow(m, a.chat).map(Math.round)}, dot ${Math.round(x)} ${Math.round(y)}`);
    }
  }
  // In the list the one that is silent for longest stands first, and the one that failed last.
  const day = crowd(25, {});
  const like = day.app.chats[4]!.agents![0]!;
  const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
  const own: Record<string, Partial<MapAgent>> = { n1: { state: 'failed', endedAt: at(20) }, n5: { state: 'failed', endedAt: at(3) }, n8: { lastAt: at(9) }, n6: { lastAt: at(30) } };
  day.app.chats = day.app.chats.map((c) => ({ ...c, agents: own[c.id] ? [{ ...like, id: `${c.id}w`, state: 'working', endedAt: null, ...own[c.id] }] : [] }));
  for (const [id, first] of [['silent', 'n6'], ['failed', 'n5']] as const) {
    const m = crowded(day, 1440, 900);
    m.side = 700;
    show(m, id, 700);
    rest(m);
    drawn(m);
    if (!isIn(m, m.byId.get(first) as Chat)) bad.push(`${id}: ${inWindow(m, m.byId.get(first) as Chat).map(Math.round)}`);
  }
  expect(bad).toEqual([]);
  expect([seen.both > 1, seen.card > 1, seen.left > 1], JSON.stringify(seen)).toEqual([true, true, true]);
});

it('beside an open side the map is never empty: with no card in sight comes what is open, else the nearest one, and with one in sight nothing moves', () => {
  const SIDE = 700;
  const seen = (m: Model) => {
    drawn(m);
    const at = (c: Chat) => c.x * m.k + m.tx;
    return m.chats.filter((c) => c.inside > 0.5 && at(c) > 0 && at(c) < m.VW - SIDE).map((c) => c.id);
  };
  const beside = (which: Case, w = 1440, h = 900) => {
    const m = open(dayOf(which, NOW), w, h);
    rest(m);
    const before = view(m);
    m.side = SIDE; // a suggested task, or a list: nothing of it is on the map
    rest(m);
    return { m, before };
  };
  for (const [which, w, h] of [['alone', 1440, 900], ['three', 1440, 900], ['three', 1728, 1117], ['many', 1054, 739]] as const) {
    const { m, before } = beside(which, w, h);
    expect([which, w, seen(m).length > 0]).toEqual([which, w, true]);
    // Shut again, it is as it was.
    m.side = 0;
    unreveal(m);
    rest(m);
    expect(view(m)).toEqual(before);
  }
  const { m, before } = beside('led');
  expect([seen(m), view(m)]).toEqual([['l'], before]);
  // The chat that suggested the open task.
  const asked = open(dayOf('three', NOW), 1440, 900);
  asked.stands = 'a';
  asked.side = SIDE;
  rest(asked);
  expect(seen(asked)).toContain('a');
  // He moves the map away himself: it stays, until another thing opens at the side.
  pan(asked, -3000, 0);
  rest(asked);
  expect(seen(asked)).toEqual([]);
  asked.fills = true;
  rest(asked);
  expect(seen(asked)).toContain('a');
});

it('the chat that is open comes back into sight when the others move it away while its side stands open', () => {
  const day = dayOf('three', NOW);
  const m = open(day, 1440, 900);
  m.sel = 'c';
  m.side = 700;
  press(m, 'c', 700);
  const { x, y } = corner(m, m.byId.get('c') as Chat);
  const far = Object.fromEntries(m.chats.map((c) => [c.id, { x: corner(m, c).x + 2000, y: corner(m, c).y + 1500 }]));
  put(m, day, far);
  const c = m.byId.get('c') as Chat;
  expect(corner(m, c)).toEqual({ x: x + 2000, y: y + 1500 });
  const [left, right] = [(c.x - half(m)) * m.k + m.tx, (c.x + half(m)) * m.k + m.tx];
  expect([left >= 23, right <= 1440 - 700 - 23]).toEqual([true, true]);
});

it('brings the card he pressed clear of the sentence at the top left', () => {
  for (const day of ['led', 'swarm'] as const) {
    const m = open(dayOf(day, NOW), 1440, 900);
    m.top = { right: 370, bottom: 100 };
    rest(m);
    for (const c of [...m.chats]) {
      press(m, c.id, 700);
      const [left, high] = [(c.x - 150) * m.k + m.tx, (c.y - c.h! / 2) * m.k + m.ty];
      expect(left > 370 || high > 100, `${day} ${c.id}`).toBe(true);
    }
  }
});

it.each([['as the map opens', true], ['once it stands', false]])('no card lies under the head when that gets a third line %s', (_, opens) => {
  // Three chats of his below each other, and one that the first leads: as wide and as high as the window.
  const day = crew(14, { work: 2 });
  const [a] = day.app.chats as [MapChat];
  day.app.chats = [...day.app.chats, { ...a, id: 'k', name: 'Reader', parentId: 'a', agents: a.agents!.slice(0, 5).map((x) => ({ ...x, id: `${x.id}k` })) }];
  const m = open(day, 2102, 971);
  rest(m);
  Object.assign(m, { top: { right: 440, bottom: 103 }, step: { right: 0, below: false }, recount: true }); // as the window measures it
  if (opens) settle(m);
  rest(m);
  expect(m.chats.filter((c) => (c.x - half(m)) * m.k + m.tx < 440 && (c.y - c.h! / 2) * m.k + m.ty < 103).map((c) => c.id)).toEqual([]);
});

it('zooms from where the map is, also right after the side is shut', () => {
  const m = open(dayOf('led', NOW), 1440, 900);
  rest(m);
  const before = view(m);
  m.dt = 1 / 30;
  show(m, 'u', 700);
  for (let i = 0; i < 3; i++) (layout(m), look(m));
  unreveal(m);
  rest(m);
  zoomTo(m, 1.25);
  rest(m);
  expect(m.tx).toBeCloseTo(720 - (720 - before[1]!) * 1.25, 0);
});

it('nothing moves that he did not touch when he answered one', () => {
  for (const [w, h] of [[1440, 900], [2324, 1189]] as const) {
    const day = dayOf('led', NOW);
    const to = (id: string, x: object) => ({ ...day.app, chats: day.app.chats.map((c) => (c.id === id ? { ...c, ...x } : c)) }) as Day['app'];
    const asked = open(day, w, h);
    const where = () => asked.chats.map((c) => [c.id, Math.round(c.x * asked.k + asked.tx), Math.round(c.y * asked.k + asked.ty)]);
    asked.chats.find((c) => c.id === 'u')!.askH = 140;
    rest(asked);
    const was = where();
    sync(asked, { app: to('u', { state: 'working', openRequests: undefined, needs: undefined }), transcripts: day.transcripts, project: 'shop' }, NOW + 1000);
    asked.chats.find((c) => c.id === 'u')!.askH = 0;
    rest(asked);
    expect(asked.chats.find((c) => c.id === 'u')!.asks).toBeNull();
    expect(where()).toEqual(was);
  }
});

it('no other card moves when a suggested task goes from its card, or the next one of the same chat comes, also where he placed cards', () => {
  const [few, many] = [dayOf('led', NOW), crowd(25, {})];
  for (const [day, id, places] of [[few, 'q', {}], [many, 'n6', {}], [few, 'q', { q: { x: 900, y: 40 } }], [many, 'n6', { n6: { x: 900, y: 40 } }], [many, 'n4', { n4: { x: 500, y: 40 } }]] as const)
    for (const [w, h] of [[1440, 900], [2324, 1189]] as const) {
      const m = open(day, w, h);
      if (Object.keys(places).length) put(m, day, places);
      const c = m.byId.get(id) as Chat;
      // As the window does it: its buttons, and how much higher those of its highest task are, both measured in each frame.
      const has = (task: string | null, high = 0, more = 0) => {
        buttonsOn(m, new Map(task === null ? [] : [[id, task]]));
        m.dt = 1 / 30;
        for (let i = 0; i < 300; i++) (layout(m), look(m), task !== null && hasButtons(m, c, high * m.Z, more * m.Z), (m.alive = true));
      };
      const where = () => m.chats.filter((q) => q !== c).map((q) => [q.id, Math.round(q.x * m.k + m.tx), Math.round(q.y * m.k + m.ty)]);
      has('one', 120, 60);
      const was = where();
      has('two', 180, 0);
      expect([w, id, places, where()]).toEqual([w, id, places, was]);
      has('three', 100, 0);
      expect([w, id, places, where()]).toEqual([w, id, places, was]);
      has(null);
      expect([w, id, places, where(), c.askH]).toEqual([w, id, places, was, 0]);
    }
});

it('a card is higher by the line that comes to what stands on it, and lies over no other', () => {
  for (const [day, id] of [[dayOf('led', NOW), 'u'], [crowd(25, {}), 'n6']] as const) {
    const m = open(day, 1440, 900);
    const c = m.byId.get(id) as Chat;
    const high = (px: number) => {
      buttonsOn(m, new Map([[id, 'task']]));
      m.dt = 1 / 30;
      for (let i = 0; i < 300; i++) (layout(m), look(m), hasButtons(m, c, px * m.Z), (m.alive = true));
      return Math.round(c.h! / m.Z);
    };
    const was = high(120);
    expect(Math.abs(high(140) - was - 20)).toBeLessThanOrEqual(3); // one pixel on the screen does not move a card
    expect(covers(m)).toEqual([]);
  }
});

/* ---------- what he moved and grouped ---------- */

type Places = Record<string, { x: number; y: number }>;
const REM = 14;
const arrangedWith = (day: Day, places: Places, groups: Arranged['groups'] = []): Arranged => ({ places: new Map(Object.entries(places)), groups, joins: new Set(day.app.chats.map((c) => c.id)) });
function put(m: Model, day: Day, places: Places, groups?: Arranged['groups']): void {
  sync(m, { app: day.app, transcripts: day.transcripts, project: 'shop', arranged: arrangedWith(day, places, groups) }, NOW);
  rest(m);
}
const corner = (m: Model, c: Chat) => ({ x: Math.round(c.x - half(m)), y: Math.round(c.y - c.h! / 2 + 0.01) }); // a half is a half on both sides
const covers = (m: Model) => {
  const on = (c: Chat) => ground(m, c).map((b) => [c.x + b[0], c.y + b[1], c.x + b[2], c.y + b[3]] as const);
  return m.chats.flatMap((a, i) => m.chats.slice(i + 1).filter((b) => on(a).some((p) => on(b).some((q) => p[0] < q[2] - 1 && q[0] < p[2] - 1 && p[1] < q[3] - 1 && q[1] < p[3] - 1))).map((b) => `${a.name} / ${b.name}`));
};
const kept = (act: ReturnType<typeof dropped>, before: Places = {}): Places => ({ ...before, ...Object.fromEntries(Object.entries(act!.places!).map(([k, p]) => [k, { x: p!.x * REM, y: p!.y * REM }])) });
// Lines that run behind a card which is not theirs, and so seem to come out of it.
const strays = (m: Model): string[] => {
  const ways = [...m.chats.filter((c) => c.parent || c.his).map((c) => [leadCurves(m, c), [c, c.parent]] as const), ...[...m.talks.values()].map((t) => [talkCurves(m, t.a, t.b), [t.a, t.b]] as const)];
  return ways.flatMap(([way, own]) => {
    const points = way.flatMap((s) => Array.from({ length: 41 }, (_, i) => at(s, i / 40)));
    return m.chats.filter((q) => !own.includes(q) && points.some(([x, y]) => Math.abs(x - q.x) < half(m) - 1 && Math.abs(y - q.y) < q.h! / 2 - 1)).map((q) => `to ${own[0]!.name} behind ${q.name}`);
  });
};
function drag(m: Model, id: string, x: number, y: number) {
  m.held = lift(m, id)!;
  const c = m.byId.get(id) as Chat;
  carry(m, m.held, { x, y }, { x: c.x + x, y: c.y + y });
  rest(m);
  const act = dropped(m, m.held);
  const { into } = m.held;
  m.held = null;
  return { act, into };
}

it.each(['four', 'led', 'many', 'three'] as const)('%s: a chat that he moved brings whom it leads and stays where he put it; the others make room, and every word can be read', (which) => {
  const day = dayOf(which, NOW);
  for (const [x, y] of [[0, 150], [60, 420], [500, 60], [900, -300], [-700, 100]] as const) {
    const m = open(day, 1440, 900);
    rest(m);
    byHand(m);
    const c = m.roots.find((r) => r.kids.length) ?? m.roots.at(-1)!;
    const others = m.chats.filter((q) => !withLed(c).includes(q)).map((q) => [q, q.x, q.y] as const);
    const apart = c.kids.map((q) => [q.x - c.x, q.y - c.y]);
    m.held = lift(m, c.id)!;
    carry(m, m.held, { x, y }, { x: 0, y: 0 });
    rest(m);
    for (const [q, qx, qy] of others) expect([q.x, q.y]).toEqual([qx, qy]); // nobody moves while he holds it
    const to = corner(m, c);
    const places = kept(dropped(m, m.held));
    m.held = null;
    put(m, day, places);
    // Let go on him it goes directly above or below him, else it stands where he let it go.
    const stands = (n: Model, q: Chat) => {
      const [off, high] = [Math.min(...ground(n, q).map((b) => q.y + b[1])) - n.him.y, Math.max(...ground(n, q).map((b) => q.y + b[3])) - n.him.y];
      if (which === 'many' && x === -700) expect([corner(n, q).x, Math.round(Math.min(Math.abs(off), Math.abs(high)))]).toEqual([to.x, n.v['him-r'][0]! + 34]);
      else expect([which, x, y, corner(n, q)]).toEqual([which, x, y, to]);
    };
    stands(m, c);
    c.kids.forEach((q, i) => expect(Math.hypot(q.x - c.x - apart[i]![0]!, q.y - c.y - apart[i]![1]!)).toBeLessThan(1));
    expect([which, x, y, covers(m), strays(m)]).toEqual([which, x, y, [], []]);
    settle(m);
    read(m);
    // Tomorrow, in another window.
    const later = open(day, 1440, 900);
    put(later, day, places);
    const q = later.byId.get(c.id) as Chat;
    stands(later, q);
  }
});

it('one that he puts on another one stays, and that one steps aside', () => {
  const day = dayOf('four', NOW);
  const m = open(day, 1720, 980);
  rest(m);
  byHand(m);
  const [a, b] = m.roots as [Chat, Chat];
  let places = kept(drag(m, a.id, -600, 700).act);
  put(m, day, places);
  const [from, on] = [corner(m, b), corner(m, a)];
  places = kept(drag(m, b.id, on.x - from.x + 20, on.y - from.y + 20).act, places);
  put(m, day, places);
  expect(corner(m, b)).toEqual({ x: on.x + 20, y: on.y + 20 });
  expect(corner(m, a)).not.toEqual(on);
  expect(covers(m)).toEqual([]);
});

it('chats that he put together stand below each other under their name, and one that he drops there comes in', () => {
  const day = dayOf('four', NOW);
  const m = open(day, 1720, 980);
  rest(m);
  byHand(m);
  put(m, day, {});
  const [a, b, c] = m.roots as [Chat, Chat, Chat];
  const act = newGroup(m, [b.id, a.id], 'g', 'Before the release');
  expect([act!.names, act!.tasks]).toEqual([{ g: 'Before the release' }, { [a.id]: 'g', [b.id]: 'g' }]);
  const places = kept(act);
  put(m, day, places, [{ id: 'g', name: 'Before the release', chats: [a.id, b.id] }]);
  settle(m);
  expect([covers(m), strays(m)]).toEqual([[], []]);
  read(m);
  expect(drawn(m).words.filter((w) => w.s === 'Before the release')).toHaveLength(1);
  frames(m);
  const { frame } = m.bunches[0]!;
  const { into, act: came } = drag(m, c.id, frame.x + frame.w / 2 - c.x, frame.y + frame.h / 2 - c.y);
  expect([into, came!.tasks]).toEqual(['g', { [c.id]: 'g' }]);
  // From far away its name can still be read, and pressed.
  [m.k, m.tx, m.ty] = [0.3, 300, 300];
  const name = drawn(m).words.find((w) => w.s === 'Before the release')!;
  const hit = m.hits.find(([id]) => id === 'group:g')!;
  expect(name.size).toBeGreaterThanOrEqual(12);
  expect(hit[4] * m.k).toBeGreaterThanOrEqual(24);
});

it('goes on holding a chat when one that it leads is removed meanwhile', () => {
  const day = dayOf('led', NOW);
  const m = open(day, 1440, 900);
  rest(m);
  byHand(m);
  const c = m.roots.find((r) => r.kids.length)!;
  const kid = c.kids.at(-1)!;
  m.held = lift(m, c.id)!;
  sync(m, { app: { ...day.app, chats: day.app.chats.filter((q) => q.id !== kid.id) }, transcripts: day.transcripts, project: 'shop' }, NOW);
  expect(m.held?.all.some(([q]) => q === kid)).toBe(false);
  carry(m, m.held!, { x: 0, y: 300 }, { x: 0, y: 0 });
  rest(m);
  expect(Object.keys(dropped(m, m.held!)!.places!)).toContain(c.id);
});

it('a line never comes out of a card that it does not belong to, however the cards were put', () => {
  let day = dayOf('led', NOW);
  for (let i = 0; i < 4; i++) day = newChat(day, null);
  const m = open(day, 1440, 900);
  rest(m);
  byHand(m);
  const bare = m.roots.filter((r) => !r.kids.length && !r.agents.length);
  const [a, b, c] = bare as [Chat, Chat, Chat];
  const lead = m.roots.find((r) => r.kids.length)!;
  const [w, kid] = [2 * half(m), lead.kids[0]!];
  const cases: Places[] = [
    ...[0, 40, -60].map((y): Places => ({ [a.id]: { x: 0, y: 900 }, [b.id]: { x: w + 40, y: 900 + y } })),
    { [a.id]: { x: 0, y: 900 }, [b.id]: { x: w + 40, y: 900 }, [c.id]: { x: 2 * w + 80, y: 900 } }, // three in a row
    { [a.id]: { x: -w - 200, y: corner(m, lead).y } }, // before one that he did not move
    { [a.id]: { x: 0, y: 900 }, [kid.id]: { x: w + 40, y: 900 } }, // one that somebody leads, beside another one
    { [kid.id]: { x: corner(m, kid).x + w + 60, y: corner(m, kid).y } },
  ];
  for (const [i, places] of cases.entries())
    for (const group of [false, true]) {
      put(m, day, places, group ? [{ id: 'g', name: 'Before the release', chats: Object.keys(places) }] : []);
      expect([i, group, covers(m), strays(m)]).toEqual([i, group, [], []]);
      settle(m);
      read(m);
    }
});

it.each(['led', 'stress'] as const)('%s: words on a line move no card: they are not drawn while a card that he placed lies on them or nearer than 8, and come back', (which) => {
  const day = dayOf(which, NOW);
  const m = open(day, 3400, 2600);
  rest(m);
  byHand(m);
  const c = m.roots.findLast((r) => !r.kids.length && !r.agents.length) ?? m.chats.findLast((r) => !r.kids.length)!;
  const on = (w: Word, q: Chat, more: number) => {
    const [x0, x1, y0, y1] = [w.x0, w.x1, w.y0, w.y1].map((v, i) => (v - (i < 2 ? m.tx : m.ty)) / m.k) as [number, number, number, number];
    return x0 < q.x + half(m) + more && x1 > q.x - half(m) - more && y0 < q.y + q.h! / 2 + more && y1 > q.y - q.h! / 2 - more;
  };
  const loose = () => drawn(m).words.filter((w) => !m.chats.some((q) => on(w, q, 1)) && w.s !== 'You');
  const before = loose();
  const lines = before.filter((w) => /^(You, |to |from |Work on .*, \d)/.test(w.s));
  expect(lines.length).toBeGreaterThan(0);
  const [k, tx, ty] = [m.k, m.tx, m.ty];
  for (const w of lines) {
    put(m, day, { [c.id]: { x: (w.x0 - tx) / k + 30, y: (w.y1 - ty) / k + 5 } }); // directly below them
    [m.k, m.tx, m.ty] = [k, tx, ty];
    expect([w.s, loose().filter((q) => on(q, c, 7)).map((q) => q.s)]).toEqual([w.s, []]);
  }
  put(m, day, {});
  [m.k, m.tx, m.ty] = [k, tx, ty];
  expect(loose().map((w) => w.s).sort()).toEqual(before.map((w) => w.s).sort());
});

it('a third chat let go on the lower half of the second card of a group: those two, he and the window stand still, and it comes directly below', () => {
  const day = dayOf('stress', NOW);
  const m = open(day, 1728, 1073);
  rest(m);
  byHand(m);
  put(m, day, {});
  const [a, b, c] = m.roots.find((r) => r.kids.length > 3)!.kids as [Chat, Chat, Chat];
  const groups = (...chats: Chat[]) => [{ id: 'g', name: 'Payments', chats: chats.map((q) => q.id) }];
  const places = kept(newGroup(m, [a.id, b.id], 'g', 'Payments'));
  put(m, day, places, groups(a, b));
  const seen = (x: { x: number; y: number }) => [x.x * m.k + m.tx, x.y * m.k + m.ty].map((n) => Math.round(n * 10) / 10);
  const was = [a, b, m.him].map(seen);
  const { act, into } = drag(m, c.id, b.x - c.x + 20, b.y + 30 - c.y);
  expect(into).toBe('g');
  put(m, day, kept(act, places), groups(a, b, c));
  expect([a, b, m.him].map(seen)).toEqual(was);
  expect([c.x, Math.round(c.y - c.U - b.y - b.D)]).toEqual([b.x, 34]);
  expect(covers(m)).toEqual([]);
});

it('lets go into a group in the frame in which a chat came into it that has no height yet: a place is a number, or none is written', () => {
  const day = with1(['a', 'b', 'c', 'd']);
  const m = open(day, 1440, 900);
  rest(m);
  byHand(m);
  const groups = [{ id: 'g', name: 'Payments', chats: ['a', 'b', 'e'] }];
  put(m, day, { a: { x: 1500, y: 0 } }, groups);
  const [a, c] = ['a', 'c'].map((id) => m.byId.get(id) as Chat) as [Chat, Chat];
  m.held = lift(m, 'c')!;
  const later = with1(['a', 'b', 'c', 'd', 'e']);
  sync(m, { app: later.app, transcripts: later.transcripts, project: 'shop', arranged: arrangedWith(later, { a: { x: 1500, y: 0 } }, groups) }, NOW);
  carry(m, m.held, { x: a.x - c.x, y: a.y - 30 - c.y }, { x: a.x, y: a.y });
  const act = dropped(m, m.held)!;
  m.held = null;
  expect([act.tasks, act.places!.c, 'e' in act.places!]).toEqual([{ c: 'g' }, expect.anything(), false]);
  for (const [id, q] of Object.entries(act.places!)) expect([id, Number.isFinite(q!.x), Number.isFinite(q!.y)]).toEqual([id, true, true]);
});

it('keeps the place of the card that he moved, and none of a group elsewhere that the app put there', () => {
  let day = dayOf('led', NOW);
  for (let i = 0; i < 4; i++) day = newChat(day, null);
  const m = open(day, 1440, 900);
  rest(m);
  byHand(m);
  const [a, b, c, d] = m.roots.filter((r) => !r.kids.length && !r.agents.length) as [Chat, Chat, Chat, Chat];
  const groups = [{ id: 'g', name: 'Payments', chats: [a.id, b.id] }];
  put(m, day, {}, groups);
  expect(Object.keys(drag(m, c.id, 0, -900).act!.places!)).toEqual([c.id]);
  // Also when it lands on them: they make room by themselves.
  const act2 = drag(m, c.id, b.x - half(m) - c.x - 40, b.y + b.h! / 2 + 60 - c.y);
  expect([act2.into, Object.keys(act2.act!.places!)]).toEqual([null, [c.id]]);
  put(m, day, kept(act2.act), groups);
  expect(covers(m)).toEqual([]);
  put(m, day, {}, groups);
  // But those that he puts one beside stay with it.
  const { act, into } = drag(m, d.id, b.x - d.x + 60, b.y - d.y);
  expect([into, new Set(Object.keys(act!.places!))]).toEqual(['g', new Set([a.id, b.id, d.id])]);
});

it.each([['swarm', 7, 12, 1300], ['many', 7, 12, 1300], ['stress', 7, 12, 12_000], ['stress', 174_218, 8, 1300]] as const)('%s, %i: after many drops anywhere no card lies on another one, and no line comes out of a strange card', (which, first, drops, high) => {
  const day = dayOf(which, NOW);
  const m = open(day, 2324, high);
  rest(m);
  byHand(m);
  let seed: number = first;
  const any = (n: number) => ((seed = (seed * 16807) % 2147483647) / 2147483647) * n;
  let places: Places = {};
  for (let i = 0; i < drops; i++) {
    const c = m.chats[Math.floor(any(m.chats.length))]!;
    places = kept(drag(m, c.id, any(3000) - 1000 - c.x, any(3000) - c.y).act, places);
    put(m, day, places);
    expect([i, c.name, covers(m), strays(m)]).toEqual([i, c.name, [], []]);
  }
});

it('says the day of a time from yesterday once midnight has passed', () => {
  vi.useFakeTimers();
  try {
    const at = new Date(2026, 11, 22, 14, 5).getTime();
    vi.setSystemTime(new Date(2026, 11, 22, 23, 59));
    const today = clock(at);
    vi.setSystemTime(new Date(2026, 11, 23, 0, 1));
    expect(clock(at)).not.toBe(today);
    expect(clock(at)).toContain(today); // and still the time
  } finally {
    vi.useRealTimers();
  }
});

it('a talk between two leads stops at the words beside one that stands between them', () => {
  const day = dayOf('stress', NOW);
  const m0 = open(day, 1720, 1300);
  rest(m0);
  const i = m0.roots.findIndex((c, n) => n > 0 && n < m0.roots.length - 1 && c.kids.length > 0 && c.agents.length > 0 && c.open < 0.02);
  const said: Message = { id: 'arc', from: m0.roots[i - 1]!.id, to: m0.roots[i + 1]!.id, kind: 'tell', text: 'Use the new names.', replyTo: null, status: 'delivered', reason: null, at: new Date(NOW - 3 * 60_000).toISOString() };
  const m = open({ ...day, app: { ...day.app, messages: [...day.app.messages, said] } }, 1720, 1300);
  rest(m);
  byHand(m);
  const c = m.roots[i]!;
  [m.k, m.tx, m.ty] = [1, 860 - c.x, 650 - c.y];
  expect(drawn(m).words.some((w) => /at work|finished/.test(w.s) && w.x0 > c.x + half(m) + m.tx && Math.abs(w.y1 - 650) < 200)).toBe(true);
  read(m);
});

it('a chat leaves a group that the app placed, dragged or by the menu, and nothing is kept of the others', () => {
  const day = dayOf('stress', NOW);
  const m = open(day, 2324, 1300);
  rest(m);
  byHand(m);
  const [a, b] = m.roots.filter((c) => c.kids.length);
  put(m, day, {}, [{ id: 'g', name: 'Payments', chats: [a!.id, b!.id] }]);
  const out = outOfGroup(m, b!.id)!;
  expect([out.tasks, Object.keys(out.places!)]).toEqual([{ [b!.id]: null }, [b!.id]]);
  const [{ frame }, at] = [m.bunches[0]!, kept(out)[b!.id]!];
  expect(at.x > frame.x + frame.w || at.x + 2 * half(m) < frame.x || at.y > frame.y + frame.h || at.y + b!.h! < frame.y).toBe(true); // not only out of the list
  const { act, into } = drag(m, a!.id, 0, -3000);
  expect([into, act!.tasks, Object.keys(act!.places!)]).toEqual([null, { [a!.id]: null }, [a!.id]]);
});

it('a chat leaves the group that it is in together with the one that leads it, dragged or by the menu', () => {
  const day = dayOf('stress', NOW);
  const m = open(day, 2324, 1300);
  rest(m);
  byHand(m);
  const lead = m.roots.find((c) => c.kids.length)!;
  const kid = lead.kids[0]!;
  put(m, day, {}, [{ id: 'g', name: 'Payments', chats: [lead.id, kid.id] }]);
  for (const act of [outOfGroup(m, kid.id), drag(m, kid.id, 700, 300).act]) expect([act?.tasks, Object.keys(act?.places ?? {})]).toEqual([{ [kid.id]: null }, [kid.id]]);
});

it('a chat stays in its group as long as the middle of its card is on the ground of that group, whose name waits there', () => {
  let day = dayOf('stress', NOW);
  for (let i = 0; i < 2; i++) day = newChat(day, null);
  const m = open(day, 2324, 1300);
  rest(m);
  byHand(m);
  const [a, b] = m.roots.filter((r) => !r.kids.length && !r.agents.length) as [Chat, Chat];
  const lead = m.roots.find((c) => c.kids.length)!;
  const kid = lead.kids[0]!;
  put(m, day, { [a.id]: { x: 3000, y: 0 }, [b.id]: { x: 3000, y: 150 } }, [{ id: 'g', name: 'Payments', chats: [a.id, b.id] }, { id: 'h', name: 'Storage', chats: [lead.id, kid.id] }]);
  const [low, high, side] = [b.h! / 2 + 24, a.h! / 2 + m.head + 24, half(m) + 24];
  const drops: [Chat, number, number, string | null][] = [
    [b, 0, 24, 'g'], [b, 0, low - 2, 'g'], [b, 0, low + 2, null],
    [a, 0, 2 - high, 'g'], [a, 0, -2 - high, null],
    [a, side - 2, 0, 'g'], [a, side + 2, 0, null],
    [kid, 0, 24, 'h'], // also one that stands beside the chat that leads it
  ];
  for (const [c, x, y, group] of drops) {
    const { act, into } = drag(m, c.id, x, y);
    expect([c.name, x, y, into, act!.tasks]).toEqual([c.name, x, y, group, group ? {} : { [c.id]: null }]);
    rest(m);
  }
  [m.k, m.tx, m.ty] = [1, 300 - a.x, 500 - a.y];
  const name = () => drawn(m).words.filter((w) => w.s === 'Payments').map((w) => [Math.round(w.x0), Math.round(w.y0)]);
  const was = name();
  expect(was).toHaveLength(1);
  m.held = lift(m, a.id)!;
  carry(m, m.held, { x: 60, y: -40 }, { x: a.x + 60, y: a.y - 40 });
  expect(name()).toEqual(was);
});

it('what he holds lies over the words beside another card, until it has settled after he let go', () => {
  const day = dayOf('stress', NOW);
  const m = open(day, 2324, 1300);
  rest(m);
  byHand(m);
  const q = m.chats.find((c) => c.open < 0.02 && c.agents.length)!;
  const [c] = m.chats.filter((r) => r !== q && !r.led.length && !withLed(r).includes(q)).sort((a, b) => Math.hypot(a.x - q.x, a.y - q.y) - Math.hypot(b.x - q.x, b.y - q.y)) as [Chat];
  [m.k, m.tx, m.ty] = [1, 1100 - q.x, 650 - q.y];
  const words = `${q.t.n.work} at work`;
  const under = () => drawn(m).covered.includes(words);
  expect(under()).toBe(false);
  m.held = lift(m, c.id)!;
  const to = { x: q.x + 2 * half(m), y: q.y };
  carry(m, m.held, { x: to.x - c.x, y: to.y - c.y }, to);
  expect(under()).toBe(true);
  m.held = null;
  expect(under()).toBe(true); // it only begins to glide
  rest(m);
  expect([under(), m.hand.size]).toEqual([false, 0]);
});

it('who goes along in his hand leaves the group with the one he took, and one Undo brings both back; one with a place of its own stays in it', () => {
  const day = dayOf('stress', NOW);
  const m = open(day, 2324, 1300);
  rest(m);
  byHand(m);
  const lead = m.roots.find((c) => c.kids.length)!;
  const [kid, own] = lead.kids as [Chat, Chat];
  const chats = [lead.id, kid.id, own.id];
  put(m, day, { [own.id]: { x: 3000, y: 0 } }, [{ id: 'g', name: 'Payments', chats }]);
  const keys = (all: Record<string, unknown>) => Object.keys(all).map((k) => k.replace(CHAT, '')).sort();
  for (const act of [outOfGroup(m, lead.id)!, drag(m, lead.id, 2000, 0).act!]) {
    expect(act.tasks).toEqual({ [lead.id]: null, [kid.id]: null });
    expect(wordsFor(m, lead.id, act, () => 'Payments')).toBe(`${lead.name} and 1 chat it leads left Payments`);
    const project = { id: 'shop', name: 'Shop', groups: [{ id: 'g', name: 'Payments', at: null }], places: {}, inGroup: Object.fromEntries(chats.map((id) => [CHAT + id, 'g'])) } as unknown as Project;
    const was = standOf(project, []);
    const kept: Arrange = { places: {}, tasks: Object.fromEntries(Object.entries(act.tasks!).map(([k, g]) => [CHAT + k, g])) };
    arrange(project, [], kept);
    expect(keys(project.inGroup!)).toEqual([own.id]);
    arrange(project, [], takeBack([{ was, is: standOf(project, []) }], project, [])!);
    expect(keys(project.inGroup!)).toEqual([...chats].sort());
  }
});

it('let go at most 40 px beside its column, or beside the cards of the group it comes into, a card stands in line with them; farther away, or where there is no column, it stays there', () => {
  let day = dayOf('stress', NOW);
  for (let i = 0; i < 4; i++) day = newChat(day, null);
  const m = open(day, 2324, 1300);
  rest(m);
  byHand(m);
  const [a, b, c, d] = m.roots.filter((r) => !r.kids.length && !r.agents.length) as [Chat, Chat, Chat, Chat];
  const groups = [{ id: 'g', name: 'Payments', chats: [a.id] }];
  const before = { [a.id]: { x: 3000, y: 0 }, [b.id]: { x: 1500, y: 0 }, [d.id]: { x: 1500, y: 2000 } };
  put(m, day, before, groups);
  const app = corner(m, c).x; // it stands in the column of the app
  const drops: [Chat, number, number, number][] = [
    [b, 40, 700, 1500], [b, -40, 700, 1500], [b, 41, 700, 1541],
    [b, 1540, 60, 3000], [b, 1541, 60, 3041], // into the group of a, directly below it
    [c, 40, -900, app], [c, 60, -900, app + 60],
    [a, 30, 1500, 3030], // it stood alone
  ];
  for (const [q, x, y, to] of drops) {
    const from = corner(m, q);
    const { act, into } = drag(m, q.id, x, y);
    put(m, day, kept(act, before), [{ ...groups[0]!, chats: [...(q === a ? [] : [a.id]), ...(into ? [q.id] : [])] }]);
    expect([x, corner(m, q), covers(m)]).toEqual([x, { x: Math.round(to), y: Math.round(y === 60 ? a.h! + 34 : from.y + y) }, []]);
    put(m, day, before, groups);
  }
});

it('brought back beside the column in which the app would put it, a card that stood alone stands in line again, also one that another chat leads', () => {
  const day = dayOf('stress', NOW);
  const m = open(day, 2324, 1300);
  rest(m);
  byHand(m);
  put(m, day, {});
  const root = m.roots.find((r) => !r.kids.length) ?? m.roots.at(-1)!;
  const kid = m.roots[0]!.kids.at(-1)!;
  for (const c of [root, kid]) {
    const { x, y } = corner(m, c);
    const before = { [c.id]: { x: x + 160, y } };
    put(m, day, before);
    const to = (dx: number) => {
      const { act } = drag(m, c.id, dx, 0);
      rest(m);
      return Math.round(kept(act, before)[c.id]!.x);
    };
    expect([to(-140), to(-119), to(300)]).toEqual([x, x + 41, x + 460]);
    put(m, day, {});
  }
});

it('the map goes along with what he holds near the edge of its window, faster the nearer, and only then', () => {
  const day = dayOf('stress', NOW);
  const m = open(day, 1440, 900);
  rest(m);
  byHand(m);
  m.dt = 0.1;
  const way = (x: number, y: number) => {
    const [tx, ty] = [m.tx, m.ty];
    const goes = along(m, { x, y }, 1440);
    return [goes, Math.round(m.tx - tx), Math.round(m.ty - ty)];
  };
  expect(way(1430, 450)).toEqual([false, 0, 0]); // he holds nothing
  m.held = lift(m, m.roots[0]!.id)!;
  expect(way(700, 450)).toEqual([false, 0, 0]);
  expect(way(1391, 450)).toEqual([false, 0, 0]);
  // Near, so that cards lie outside on all sides.
  const mid = m.roots[2]!;
  [m.k, m.tx, m.ty] = [2.4, 720 - mid.x * 2.4, 450 - mid.y * 2.4];
  expect(way(1440 - 24, 450)).toEqual([true, -45, 0]);
  expect(way(700, 900)).toEqual([true, 0, -90]);
  expect(way(3000, 450)).toEqual([true, -90, 0]); // outside the window it goes on as fast as at the edge
  // Until the outermost of the others stands 48 px inside.
  for (let i = 0; i < 400 && way(3000, 450)[0]; i++);
  const right = Math.max(...m.chats.filter((c) => !m.held!.all.some(([h]) => h === c)).map((c) => (c.x + half(m)) * m.k + m.tx));
  expect([Math.round(right), way(3000, 450)]).toEqual([1440 - 48, [false, 0, 0]]);
  m.held = null;
  expect(way(0, 0)).toEqual([false, 0, 0]);
});

it('a card of the group that begins to ask while he holds another one keeps its place when he lets go', () => {
  const day = with1(['a', 'b', 'c', 'd', 'e']);
  const m = open(day, 1440, 900);
  rest(m);
  byHand(m);
  const [groups, places] = [[{ id: 'g', name: 'Payments', chats: ['a', 'b'] }], { a: { x: 900, y: 0 }, b: { x: 900, y: 300 } }];
  put(m, day, places, groups);
  const [b, c] = ['b', 'c'].map((id) => m.byId.get(id)) as [Chat, Chat];
  m.held = lift(m, 'c')!;
  const by = { x: b.x - c.x, y: b.y + 40 - c.y };
  carry(m, m.held, by, { x: b.x, y: b.y + 40 });
  const asks = { ...day, app: { ...day.app, chats: day.app.chats.map((q) => (q.id === 'a' ? { ...q, state: 'asked_you' as const, step: null, openRequests: [{ requestId: 'r', question: 'Who gets the last cent when 10.00 is split by three, and what do the old receipts say about it?' }] as MapChat['openRequests'] } : q)) } };
  put(m, asks, places, groups);
  const now = kept(dropped(m, m.held), places);
  expect([now.a, now.b, now.c!.y > 300]).toEqual([places.a, places.b, true]);
});

it('a drop and its Undo leave all where they stood, also when a card grew since he put it there', () => {
  const day = with1(['a', 'b', 'c', 'd', 'e']);
  const m = open(day, 1440, 900);
  rest(m);
  byHand(m);
  const all = () => Object.fromEntries(m.chats.map((c) => [c.id, corner(m, c)]));
  const b = corner(m, m.byId.get('b') as Chat);
  const there = { e: { x: b.x, y: b.y - 15 } }; // a little above b, so b stands below it
  put(m, day, there);
  const asks = { ...day, app: { ...day.app, chats: day.app.chats.map((q) => (q.id === 'c' ? { ...q, state: 'asked_you' as const, step: null, openRequests: [{ requestId: 'r', question: 'Who gets the last cent when 10.00 is split by three, and what do the old receipts say about it?' }] as MapChat['openRequests'] } : q)) } };
  put(m, asks, there);
  const was = all();
  expect(was.b!.y).toBeGreaterThan(was.e!.y);
  put(m, asks, { e: { x: 1500, y: 2500 } });
  expect(all()).not.toEqual(was);
  put(m, asks, there);
  expect(all()).toEqual(was);
  // Also after "Tidy up" while the day went on: he himself stands again where he stood.
  const { X, Y } = m.him;
  const longer = { ...asks, app: { ...asks.app, chats: [...asks.app.chats, ...with1(['f', 'g', 'h']).app.chats] } };
  put(m, longer, {});
  expect(m.him.Y).not.toBe(Y);
  put(m, longer, there);
  expect([m.him.X, m.him.Y, all().e]).toEqual([X, Y, was.e]);
});

// His chats by name, each a minute younger than the one before, and who leads whom.
function with1(names: readonly string[], leads: Record<string, string> = {}): Day {
  const plain = dayOf('alone', NOW);
  const [like] = plain.app.chats as [MapChat];
  return { ...plain, app: { ...plain.app, messages: [], chats: names.map((id) => ({ ...like, id, name: id, parentId: leads[id] ?? null, createdAt: new Date(NOW - 9_000_000 + parseInt(id, 36) * 60_000).toISOString() })) } };
}

it('the one in the middle goes: the next that stands in his column holds its place, not one that he put elsewhere; it comes back to where it was', () => {
  const all = ['a', 'b', 'c', 'd', 'e'];
  const m = open(with1(all), 1440, 900);
  rest(m);
  byHand(m);
  const names = (d: Day, places: Places) => (put(m, d, places), Object.fromEntries([['you', m.him], ...m.chats.map((c) => [c.id, c] as const)].map(([k, o]) => [k, Math.round((o as Chat).y)])));
  const gone = with1(all.filter((k) => k !== 'c'));
  const far = { b: { x: 1500, y: 2500 } };
  const was = names(with1(all), far);
  expect([m.mid!.id, m.roots.map((c) => c.id)]).toEqual(['c', all]);
  const now = names(gone, far);
  expect([now.a, now.b, m.mid!.id]).toEqual([was.a, was.b, 'a']);
  expect(Math.abs(now.you! - was.you!)).toBeLessThan(160); // half of the room that one takes
  expect([names(with1(all), far), m.roots.map((c) => c.id)]).toEqual([was, all]);
  // All of them are elsewhere: the column stays as high as it was.
  const none = Object.fromEntries(all.map((k, i) => [k, { x: 1500, y: 2500 + 200 * i }]));
  names(with1(all), none);
  expect(Math.abs(names(gone, none).you! - was.you!)).toBeLessThan(160);
});

it('the order of his chats and who stands above whom are settled when the map opens, also when it rested long and drew no frame', () => {
  const day = with1(['w', 'r', 'p', 's', 'q', 'r1'], { r1: 'r' });
  const m = open(day, 1440, 900);
  for (let i = 0; i < 11; i++) (layout(m), look(m), (m.clock += 17)); // then it rests
  const order = m.roots.map((c) => c.id);
  const later = (d: Day, places: Places, s: number) => {
    sync(m, { app: d.app, transcripts: d.transcripts, project: 'shop', arranged: arrangedWith(d, places) }, NOW + s * 1000);
    settle(m);
    rest(m);
  };
  // He put q somewhere in another window, between the others: it is settled then who stands above it, also when one of them grows.
  const at = m.byId.get(order[1]!) as Chat;
  const places = { q: { x: at.X - half(m), y: at.Y + 20 } };
  later(with1(['w', 'r', 'p', 's', 'q', 'r1'], { r1: 'r' }), places, 30);
  const above = () => m.roots.filter((c) => c.id !== 'q' && c.y < (m.byId.get('q') as Chat).y).map((c) => c.id);
  const was = above();
  later(with1(['w', 'r', 'p', 's', 'q', 'r1', 'new', 's1', 's2', 's3'], { r1: 'r', s1: 's', s2: 's', s3: 's' }), places, 32);
  expect(m.roots.map((c) => c.id).filter((id) => id !== 'new')).toEqual(order);
  expect(m.mid!.id).toBe('r');
  expect(above().filter((id) => id !== 'new')).toEqual(was);
  // Nobody is left of those that it knew: it is another map, and settled anew.
  const other = with1(['f', 'g', 'h', 'i', 'j', 'g1'], { g1: 'g' });
  later(other, {}, 40);
  expect(m.roots.map((c) => c.id)).toEqual(open(other, 1440, 900).roots.map((c) => c.id));
});

// How many minutes ago something went on in each, 0: it is at work. Each was made after the one before.
function used(rested: Record<string, number>, leads: Record<string, string> = {}): Day {
  const day = with1(Object.keys(rested), leads);
  const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
  const chats = day.app.chats.map((c, i): MapChat => ({ ...c, agents: [], createdAt: ago(1000 - i), ...(rested[c.id] ? { state: 'idle', step: null, lastTurnAt: ago(rested[c.id]!) } : { state: 'working', lastTurnAt: null }) }));
  return { ...day, app: { ...day.app, chats } };
}
const column = (m: Model, all: readonly Chat[] = m.roots) => [...all].sort((a, b) => a.Y - b.Y).map((c) => c.id).join(' ');

it('the later something went on in a chat, the nearer to the middle it stands; one that leads others counts as the most active of them', () => {
  const m = open(used({ a: 200, b: 0, c: 90, d: 2, e: 0, f: 300, f1: 0 }, { f1: 'f' }), 1440, 900);
  expect([column(m), m.mid!.id]).toEqual(['c e f b d a', 'f']);
  // Of those that one chat leads more than six are put in order, up to six stand as they were made.
  const led = (n: number) => {
    const kids = [100, 0, 80, 3, 60, 0, 20].slice(0, n).map((min, i) => [`k${i}`, min] as const);
    const one = open(used({ l: 5, ...Object.fromEntries(kids) }, Object.fromEntries(kids.map(([id]) => [id, 'l']))), 1440, 900);
    return column(one, one.roots[0]!.kids);
  };
  expect([led(7), led(6)]).toEqual(['k0 k4 k3 k1 k5 k6 k2', 'k0 k1 k2 k3 k4 k5']);
});

it('while the map is open nobody changes places, whatever begins or ends, and it comes back so from another project; opened anew it stands in the order of then', () => {
  const led = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`k${i}`, 'a']));
  const rest = (kids: number) => Object.fromEntries(Object.keys(led).map((id) => [id, kids]));
  const m = open(used({ a: 200, b: 0, c: 350, d: 2, ...rest(200) }, led), 1440, 900);
  const [was, kids] = [column(m), column(m, (m.byId.get('a') as Chat).kids)];
  const day = used({ a: 230, b: 30, c: 380, d: 32, ...rest(230), k5: 0, e: 0, k9: 0 }, { ...led, k9: 'a' });
  const now = { app: day.app, transcripts: day.transcripts, project: 'shop' };
  expect(isPast(m, { ...now, app: used({ a: 230, b: 0, c: 350, d: 32, ...rest(230) }, led).app }, NOW)).toBe(false);
  sync(m, now, NOW);
  settle(m);
  const places = (q: Model) => JSON.stringify(q.chats.map((c) => [c.id, Math.round(c.X - q.him.X), Math.round(c.Y - q.him.Y)]));
  expect([column(m).replace(/ ?e ?/, ''), column(m, (m.byId.get('a') as Chat).kids)]).toEqual([was, `${kids} k9`]);
  expect(isPast(m, now, NOW)).toBe(true);
  const back = newModel(values, measure, NOW);
  back.top = m.top;
  asLeft(back, m);
  sync(back, now, NOW);
  sized(back, 1440, 900);
  settle(back);
  expect([places(back), back.older]).toEqual([places(m), []]);
  const anew = open(day, 1440, 900);
  expect([column(anew), anew.older.map((c) => c.id), isPast(anew, now, NOW)]).toEqual(['b a e d', ['c'], false]);
});

it('work is older after six hours of rest, on a full map sooner, but never within its last hour', () => {
  const older = (rested: number, atWork: number) => open(used({ x: rested, ...Object.fromEntries(Array.from({ length: atWork }, (_, i) => [`w${i}`, 0])) }), 1440, 900).older.length;
  expect([older(350, 1), older(370, 1), older(370, 0)]).toEqual([0, 1, 0]);
  expect([older(50, 12), older(70, 12), older(70, 7)]).toEqual([0, 1, 0]);
  // One whose last turn ended with a question that is still open waits for him, however long ago that was.
  const day = used({ x: 5000, w: 0 });
  const chats = day.app.chats.map((c) => (c.id === 'x' ? { ...c, words: { ...c.words!, ends: { id: 'e', text: 'Shall I go on?', at: new Date(NOW - 5000 * 60_000).toISOString(), over: true as const } } } : c));
  expect([open(day, 1440, 900).older.length, open({ ...day, app: { ...day.app, chats } }, 1440, 900).older.length]).toEqual([1, 0]);
});

it('Tidy up keeps the zoom, and the chat in the middle of the window stays there', () => {
  let day = dayOf('stress', NOW);
  for (let i = 0; i < 3; i++) day = newChat(day, null);
  const m = open(day, 1440, 900);
  rest(m);
  byHand(m);
  const [a, b] = m.roots.filter((r) => !r.kids.length && !r.agents.length) as [Chat, Chat];
  put(m, day, { [a.id]: { x: 2500, y: 3000 }, [b.id]: { x: 2500, y: 3400 } });
  [m.k, m.tx, m.ty] = [0.9, 740 - a.x * 0.9, 440 - a.y * 0.9];
  const seen = () => [m.k, a.x * m.k + m.tx, a.y * m.k + m.ty].map((n) => Math.round(n * 10) / 10);
  const was = seen();
  stay(m, 1440);
  sync(m, { app: day.app, transcripts: day.transcripts, project: 'shop', arranged: arrangedWith(day, {}) }, NOW);
  for (let i = 0; i < 200; i++) {
    layout(m);
    stays(m);
    look(m);
    expect(seen()).toEqual(was);
  }
  expect(a.x).toBeLessThan(1000); // it went to its own place
  m.tx += 50; // and the map is his again
  look(m);
  expect(seen()[1]).toBe(was[1]! + 50);
});

it('Tidy up with a group in the window: its name and all its cards stand whole in it afterwards, when it is not higher than the window', () => {
  const day = dayOf('stress', NOW);
  const m = open(day, 1440, 900);
  rest(m);
  byHand(m);
  const chats = m.roots.find((r) => r.kids.length > 5)!.kids;
  const see = (n: number, at: (c: Chat) => number) => {
    const [groups, its] = [[{ id: 'g', name: 'Payments', chats: chats.slice(0, n).map((c) => c.id) }], chats.slice(0, n)];
    put(m, day, Object.fromEntries(its.map((c, i) => [c.id, { x: 2500, y: 3000 + 150 * i }])), groups);
    [m.k, m.tx, m.ty] = [1, 700 - its[0]!.x, at(its[0]!)];
    stay(m, 1440);
    put(m, day, {}, groups);
    for (let i = 0; i < 200; i++) (layout(m), stays(m), look(m));
    const [x0, y0, x1, y1] = [Math.min(...its.map((c) => c.x - half(m))), Math.min(...its.map((c) => c.y - c.h! / 2)) - m.head, Math.max(...its.map((c) => c.x + half(m))), Math.max(...its.map((c) => c.y + c.h! / 2))];
    return [m.k, ...[x0 + m.tx, y0 + m.ty, 1440 - x1 - m.tx, 900 - y1 - m.ty].map(Math.round), Math.round(its[0]!.y + m.ty)] as number[];
  };
  const [k, left, top, right, foot] = see(3, (c) => 700 - c.y); // the first one far down: the others would be outside
  expect([k, Math.min(left!, top!, right!) >= 24, foot]).toEqual([1, true, 92]); // 24 above the tools
  expect(see(6, (c) => 400 - c.y).at(-1)).toBe(400); // too high: only the chat keeps its place
});

it('after a drop the map moves only when the card is not whole in the window, and only until it is', () => {
  const m = open(dayOf('stress', NOW), 1440, 900);
  rest(m);
  byHand(m);
  const c = m.roots[2]!;
  const moved = (y: number, x = 700) => {
    [m.k, m.tx, m.ty, m.aim] = [1, x - c.X, y - c.Y, null];
    whole(m, c.id, 1000);
    return m.aim && [m.aim[0], Math.round(m.aim[1] - m.tx), Math.round(m.aim[2] - m.ty)];
  };
  const high = c.h! / 2;
  expect([moved(450), moved(900 - 92 - high)]).toEqual([null, null]);
  // At the top a map that is cut fades out over its whole width, any other one beside the sentence.
  const roof = m.top.bottom + 20;
  m.cut = true;
  expect(moved(roof + 24 + high - 30, 760)).toEqual([1, 0, 30]);
  m.cut = false;
  expect([moved(25 + high, 760), moved(roof + 24 + high - 30, 300)]).toEqual([null, [1, 0, 30]]);
  expect(moved(900 - 92 - high + 30)).toEqual([1, 0, -30]);
  expect(moved(450, 1000)).toEqual([1, -Math.round(half(m) + 24), 0]); // beside what lies open at the right
});

it('after a drop the first one in sight who asks stands whole too, with its buttons, if both have room; and Allow, which comes back by that movement, takes no press before it stood still for 700 ms', () => {
  const [ASKS, OTHER, MOVED] = ['n19', 'n13', 'n16'];
  // Where those two stand, from the middle of the window, after he let go.
  const let1 = (ask: number, moved: [number, number]) => {
    const m = crowded(crowd(25, { [ASKS]: 30, [OTHER]: 9 }), 1440, 900);
    const [c, q] = [m.byId.get(MOVED) as Chat, m.byId.get(ASKS) as Chat];
    for (const o of m.chats) [o.x, o.y, o.X, o.Y] = [o.X - 9000, o.Y, o.X - 9000, o.Y]; // all others are outside, also one that asks
    byHand(m);
    m.chosen = true; // at rest: he moved a card and not the map
    const to = (o: Chat, x: number, bottom: number) => ([o.X, o.Y] = [o.x, o.y] = [(x - m.tx) / m.k, (bottom - m.ty) / m.k - o.h! / 2]);
    to(q, 1000, ask);
    to(c, 500 + moved[0], moved[1]);
    return { m, c, q };
  };
  const slid = (m: Model, id: string) => {
    const [tx, ty] = [m.tx, m.ty];
    m.aim = null;
    whole(m, id, 1440);
    return m.aim ? [Math.round(m.aim[1] - tx), Math.round(m.aim[2] - ty)] : null;
  };
  const END = 900 - 92; // so far down a card is whole
  const a = let1(END + 17, [0, 500]);
  expect(slid(a.m, MOVED)).toEqual([0, -17]);
  // It stands whole already; who asks is outside, or both have no room: only the card that he moved counts, as before.
  expect(slid(let1(END, [0, 500]).m, MOVED)).toBeNull();
  expect(slid(let1(END + 900, [0, 500]).m, MOVED)).toBeNull();
  const far = let1(END + 17, [0, 0]);
  expect(slid(far.m, MOVED)![1]).toBeGreaterThan(100);

  // The buttons, frame by frame, also when the card that he moved is the one that asks.
  const own = let1(END + 17, [0, 500]);
  expect(slid(own.m, ASKS)).toEqual([0, -17]);
  for (const { m, q, c } of [a, own]) {
    Object.assign(m, { alive: true, dt: 1 / 60, chats: m.chats.filter((o) => o === q || o === c) });
    let stood: Stood | null = null;
    let [last, still, first] = [NaN, 0, 0];
    for (let now = 10_000; now < 12_500; now += 1000 / 60) {
      look(m);
      drawnAs(m);
      const [x, y] = [(q.x - half(m)) * m.k + m.tx + 20, (q.y + q.askY) * m.k + m.ty];
      const place = [x, y + q.askH * m.k - 26, x + 60, y + q.askH * m.k] as const;
      if (Math.abs(place[1] - last) > 0.01 || Number.isNaN(last)) still = now;
      last = place[1];
      stood = standing(stood, 'Allow', canAnswer(m, q, x, y, x + 200, place[3], 0) ? place : null, now);
      const takes = !!stood && mayAllow({ shownAt: stood.since, lastAllowAt: 0 }, { detail: 1, key: 'Allow', began: { key: 'Allow', at: now } }, now);
      if (takes && !first) first = now;
    }
    expect([isWhole(m, q), still > 10_300]).toEqual([true, true]); // it glided for a while
    expect([first - still >= 700, first - still < 800]).toEqual([true, true]);
  }
});

it.each<[string, (m: Model, day: Day) => void]>([
  ['nothing', () => {}],
  ['−', (m) => zoomTo(m, 0.8)],
  ['a pinch to farther', (m) => { for (let i = 0; i < 4; i++) zoomAt(m, 900, 500, 0.96); }],
  ['+', (m) => zoomTo(m, 1.25)],
  ['Fit', fit],
  ['a drag of the map', (m) => pan(m, 0, 40)],
  ['another size of the window', (m) => (sized(m, 1500, 900), resized(m))],
  ['a press on a direction', (m) => slideTo(m, 'below')],
  ['an answer that is lit, and no more', (m) => (light(m, heardBy(m, ['n1'])), unlight(m))],
  ['the names and back', (m) => (moreNames(m, m.VW), moreNames(m, m.VW))],
  ['he answered', (m, day) => sync(m, { app: { ...day.app, chats: day.app.chats.map((c) => ({ ...c, state: 'working' })) }, transcripts: {}, project: 'shop' }, NOW)],
  ['the chat is gone', (m, day) => sync(m, { app: { ...day.app, chats: day.app.chats.filter((c) => c.id !== 'n2') }, transcripts: day.transcripts, project: 'shop' }, NOW)],
])('whatever ends the way back into sight after a drop, who asks has the buttons once map and card stand, and not before: %s', (_, act) => {
  const day = crowd(4, { n2: 30 });
  const m = crowded(day, 2102, 1053);
  const q = m.byId.get('n2') as Chat;
  const isHeld = () => !canAnswer(m, { ...q, inside: 1, shut: null, asks: q.asks }, 900, 400, 1000, 500, 0); // a box in the middle, so only the way counts
  byHand(m);
  m.chosen = true;
  m.ty = 1053 - 92 + 60 - (q.y + q.h! / 2) * m.k; // cut at the lower edge
  whole(m, 'n1', 2102);
  expect(m.aim).not.toBeNull();
  Object.assign(m, { alive: true, dt: 1 / 60 });
  const places: string[] = [];
  const held: boolean[] = [];
  for (let i = 0; i < 300; i++) {
    if (i === 6) act(m, day);
    layout(m);
    stays(m);
    look(m);
    drawnAs(m);
    m.clock += 1000 / 60;
    places.push([m.k, m.tx + q.x * m.k, m.ty + q.y * m.k].map((n) => n.toFixed(1)).join());
    held.push(isHeld());
  }
  const stands = places.findIndex((p) => p === places.at(-1));
  expect([held[5], held.at(-1)]).toEqual([true, false]);
  expect(held.lastIndexOf(true)).toBeLessThan(stands + 30);
  if (_ === 'nothing') expect(held.lastIndexOf(true)).toBeGreaterThanOrEqual(stands - 1);
});

it('a map that could not be laid out as he arranged it stands in the order of the app, and is his again when that is over', () => {
  const day = dayOf('stress', NOW);
  const m = open(day, 1440, 900);
  rest(m);
  byHand(m);
  const [a] = m.roots as [Chat];
  put(m, day, { [a.id]: { x: 2500, y: 3000 } });
  const [said, mid] = [vi.spyOn(console, 'error').mockImplementation(() => {}), m.mid];
  m.mid = { id: 'nobody', y: 0 };
  rest(m);
  expect([said.mock.calls.length, a.x < 1000, covers(m)]).toEqual([1, true, []]);
  said.mockRestore();
  m.mid = mid;
  rest(m);
  expect(corner(m, a)).toEqual({ x: 2500, y: 3000 });
});

it('a new group leaves a chat beside the one that leads it, and takes along who would go along in his hand', () => {
  const day = dayOf('stress', NOW);
  const m = open(day, 2324, 1300);
  rest(m);
  byHand(m);
  const lead = m.roots.find((c) => c.kids.length)!;
  const [kid, other] = lead.kids as [Chat, Chat];
  put(m, day, { [other.id]: { x: 3000, y: 0 } });
  // Of a lead and two that it leads: also the one with a place of its own comes back to it.
  const act = newGroup(m, [lead.id, kid.id, other.id], 'g', 'Release')!;
  expect(act.tasks).toEqual({ [lead.id]: 'g', [kid.id]: 'g', [other.id]: 'g' });
  expect([Object.keys(act.places!).sort(), act.places![other.id]]).toEqual([[lead.id, other.id].sort(), null]);
  put(m, day, {}, [{ id: 'old', name: 'Payments', chats: [lead.id, kid.id] }]);
  expect(newGroup(m, [lead.id], 'g', 'Release')!.tasks).toEqual({ [lead.id]: 'g', [kid.id]: 'g' });
});

it('a chat that he put beside a group of the app keeps its place when another one leaves that group', () => {
  const day = newChat(dayOf('stress', NOW), null);
  const m = open(day, 2324, 1300);
  rest(m);
  byHand(m);
  const [a, b] = m.roots.filter((c) => c.kids.length) as [Chat, Chat];
  const groups = [{ id: 'g', name: 'Payments', chats: [a.id, b.id] }];
  put(m, day, {}, groups);
  const c = m.roots.find((r) => !r.kids.length && !r.agents.length)!;
  const low = Math.max(...withLed(b).map((q) => q.y + q.D));
  put(m, day, kept(drag(m, c.id, b.x - c.x, low + 45 - (c.y - c.U)).act), groups);
  const { act, into } = drag(m, a.id, 2 * half(m), 60);
  expect([into, Object.keys(act!.places!)]).toEqual([null, [a.id]]);
  // By the menu it goes to a free place outside the frame of the group.
  const out = outOfGroup(m, a.id);
  expect(Object.keys(out!.places!)).toEqual([a.id]);
  expect(Math.round(kept(out)[a.id]!.x)).toBeGreaterThan(corner(m, a).x);
});

it('from afar a card that he put above his group stays above it, and the name of each group can be read', () => {
  let day = dayOf('stress', NOW);
  for (let i = 0; i < 3; i++) day = newChat(day, null);
  for (const [w, h] of [[1440, 900], [1200, 700]] as const) {
    const m = open(day, w, h);
    rest(m);
    const [a, b, c] = m.roots.filter((r) => !r.kids.length && !r.agents.length) as [Chat, Chat, Chat];
    const high = a.h! + 40;
    const leads = m.roots.filter((r) => r.kids.length).map((r) => r.id);
    put(m, day, { [a.id]: { x: 0, y: 0 }, [b.id]: { x: 0, y: high }, [c.id]: { x: 0, y: 3 * high } }, [{ id: 'g', name: 'Payments', chats: [b.id, c.id] }, { id: 'h', name: 'Storage', chats: leads.slice(0, 2) }]);
    fit(m);
    rest(m);
    expect([a, b, c].sort((p, q) => p.y - q.y).map((q) => q.id)).toEqual([a.id, b.id, c.id]);
    m.alive = false;
    byHand(m);
    [m.k, m.tx, m.ty] = [0.5, 200, 500 - c.y * 0.5]; // at the size of Fit there is no room for the names
    const { words, lines } = drawn(m);
    const seen = words.filter((q) => ['Payments', 'Storage'].includes(q.s));
    expect(seen.map((q) => q.s)).toContain('Payments');
    for (const word of seen) {
      expect(word.size).toBeGreaterThanOrEqual(12);
      expect(lines.filter((l) => l.points.some(([x, y]) => x > word.x0 && x < word.x1 && y > word.y0 + 1 && y < word.y1 - 1)).map((l) => l.colour)).toEqual([]);
    }
  }
});

/* ---------- a map that is too large for its window ---------- */

const HIGH = 140; // px of the buttons below a question
// So many chats, four in a row work together. asks: who asks him, and for how many minutes already.
function crowd(n: number, asks: Record<string, number>): Day {
  const day = dayOf('stress', NOW);
  const [like, busy] = [day.app.chats[0]!, day.app.chats[1]!];
  const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
  const chats = Array.from({ length: n }, (_, i): MapChat => {
    const asked = asks[`n${i}`] !== undefined;
    return { ...like, id: `n${i}`, name: `Work on part ${i + 1}`, createdAt: ago(200 - i), parentId: i % 4 && i < n * 0.8 ? `n${i - (i % 4)}` : null, agents: i % 9 === 4 ? busy.agents!.map((a) => ({ ...a, id: `${a.id}${i}` })) : [], ...(asked ? { state: 'needs_permission', step: null } : {}) };
  });
  const transcripts = Object.fromEntries(Object.entries(asks).map(([id, min]) => [id, [{ chatId: id, seq: 1, at: ago(min), item: { type: 'permission_request' as const, requestId: `r${id}`, tool: 'Bash', input: { command: 'npm test' } } }]]));
  const message = (from: string, to: string, min: number): Message => ({ id: `${from}${to}`, from, to, kind: 'tell', text: 'Two prices were rounded twice', replyTo: null, status: 'delivered', reason: null, at: ago(min) });
  return { ...day, transcripts, app: { ...day.app, chats, messages: [message('n1', 'n2', 2), { ...message('user', 'n4', 9), kind: 'user' }] } } as Day;
}
// With the buttons of those that ask, as the window measures them.
function crowded(day: Day, w: number, h: number): Model {
  const m = open(day, w, h);
  for (const c of m.chats) if (c.asks !== null) [c.askH, c.askF] = [HIGH, 42];
  settle(m);
  rest(m);
  m.alive = false;
  return m;
}
const inWindow = (m: Model, c: Chat) => [(c.x - half(m)) * m.k + m.tx, (c.y - c.h! / 2) * m.k + m.ty, (c.x + half(m)) * m.k + m.tx, (c.y + c.h! / 2) * m.k + m.ty] as const;
const isWhole = (m: Model, c: Chat) => {
  const [x0, y0, x1, y1] = inWindow(m, c);
  return x0 >= 0 && x1 <= m.VW && y0 >= m.top.bottom + 20 && y1 <= m.VH - 86;
};

it.each([9, 25, 60].flatMap((n) => [[1440, 900], [2324, 1189], [1440, 520]].map(([w, h]) => [n, w!, h!] as const)))('%i chats at %i x %i: no letter is small, nothing at the edge is half there, who waits longest is in sight, and all others are counted', (n, w, h) => {
  const last = `n${n - 2}`;
  // Of another project: x1 talks with two chats here, x2 with one.
  const m = crowded(beyond(crowd(n, { n2: 2, [last]: 30, n5: 7 }), ['x1', 'n6', 4], ['x1', `n${n - 1}`, 5], ['x2', 'n0', 6]), w, h);
  expect([isBusy(m), isBusy(open(crowd(n, {}), w, h))]).toEqual([true, false]); // it does not open anew under his eyes
  const { words, covered } = drawn(m);
  expect([covered, words.filter((a) => a.size < 12).map((a) => a.s)]).toEqual([[], []]);
  expect(isWhole(m, m.byId.get(last) as Chat)).toBe(true);
  const chats = m.chats.map((c) => c.id);
  const there = m.hits.filter(([id]) => chats.includes(id));
  const far = new Set(m.hits.flatMap(([id]) => (id.startsWith('beyond:') ? [id.replace(/^beyond:|\||n\d+/g, '')] : [])));
  expect(there.length + far.size + outside(m).reduce((sum, e) => sum + e.n, 0)).toBe(n + new Set(m.far.map((f) => f.id)).size);
  if (!m.cut) return;
  expect(words.filter((a) => a.x0 < 0 || a.x1 > w || a.y0 < m.top.bottom || a.y1 > h - 86).map((a) => a.s)).toEqual([]);
  // A card that reaches the edge is closed there, and its name can be read.
  for (const [id, x, y, wide, high] of there) {
    expect([id, x * m.k + m.tx >= 0, (x + wide) * m.k + m.tx <= w, y * m.k + m.ty >= m.top.bottom + 20, (y + high) * m.k + m.ty <= h - 85]).toEqual([id, true, true, true, true]);
    expect(words.map((a) => a.s)).toContain((m.byId.get(id) as Chat).name);
  }
});

it('a map that is cut stays where it is while others write, and goes to the next one who waits when he answered', () => {
  const day = crowd(60, { n2: 2, n58: 30 });
  const m = crowded(day, 1440, 900);
  const was = view(m);
  const word: Message = { ...day.app.messages[0]!, id: 'new', from: 'n13', to: 'n14', at: new Date(NOW).toISOString() };
  sync(m, { app: { ...day.app, messages: [...day.app.messages, word] }, transcripts: day.transcripts, project: 'shop' }, NOW + 1000);
  rest(m);
  expect(view(m)).toEqual(was);
  const { n58: _, ...open } = day.transcripts;
  sync(m, { app: { ...day.app, chats: day.app.chats.map((c) => (c.id === 'n58' ? { ...c, state: 'working' } : c)) }, transcripts: open, project: 'shop' }, NOW + 2000);
  (m.byId.get('n58') as Chat).askH = 0;
  m.auto = true; // he presses Fit back to it
  settle(m);
  rest(m);
  expect(isWhole(m, m.byId.get('n2') as Chat)).toBe(true);
});

// A project whose work goes on while its map is open, each state 4 s after the one before: six chats of his, of which one asks him; he
// answers; two of them open their coders; one comes from outside; at the end a reviewer.
function goesOn(): Day[] {
  const day = crowd(1, {});
  const [like] = day.app.chats;
  const states: Day[] = [];
  let chats: MapChat[] = [];
  const add = (id: string, x: Partial<MapChat> = {}) => (chats = [...chats, { ...like!, id, name: `Work of ${id}`, parentId: null, createdAt: new Date(NOW + chats.length).toISOString(), agents: [], state: 'working', ...x }]);
  const is = (id: string, x: Partial<MapChat>) => (chats = chats.map((c) => (c.id === id ? { ...c, ...x } : c)));
  const now = (transcripts: Day['transcripts'] = {}) => states.push({ ...day, transcripts, app: { ...day.app, chats, messages: [] } } as Day);
  for (const id of ['guide', 'small', 'lead', 'search', 'page', 'help']) add(id);
  now();
  is('lead', { state: 'needs_permission' });
  now({ lead: crowd(1, { n0: 1 }).transcripts.n0! });
  is('lead', { state: 'working' });
  now();
  add('coder', { parentId: 'lead' });
  now();
  add('search coder', { parentId: 'search' });
  now();
  add('outside', { agents: dayOf('stress', NOW).app.chats[1]!.agents! });
  now();
  add('reviewer', { parentId: 'lead' });
  now();
  return states;
}
// As the window does it, frame by frame (index.tsx). Says how often the map was cut, or whole again.
function plays(m: Model, states: readonly Day[], from = 0, s = 4): number {
  let turns = 0;
  states.forEach((day, i) => {
    m.alive = true;
    sync(m, { app: day.app, transcripts: day.transcripts, project: 'shop' }, NOW + (from + i) * 4000);
    for (let n = 0; n < s * 30; n++) {
      const { cut } = m;
      [m.dt, m.clock] = [1 / 30, m.clock + 1000 / 30];
      layout(m);
      look(m);
      for (const c of m.chats) hasButtons(m, c, c.asks === null ? 0 : c.folded ? 42 : HIGH);
      turns += Number(m.cut !== cut);
    }
  });
  return turns;
}

it.each([[2560, 1340], [2324, 1089], [1600, 900]])('a map that was open all the time shows as much as one that opens now, also after he answered, but one that he moved stays: %i x %i', (w, h) => {
  const [first, ...more] = goesOn();
  const m = open(first!, w, h);
  plays(m, more.slice(0, 1));
  const his = open(first!, w, h);
  plays(his, more.slice(0, 3));
  pan(his, 40, 30);
  const at = view(his);
  plays(his, more.slice(3), 3);
  expect(view(his)).toEqual(at);

  plays(m, more.slice(1), 1);
  const now = open(more.at(-1)!, w, h);
  rest(now);
  const all = (x: Model) => x.chats.map((c) => [c.name, inWindow(x, c)] as const).filter(([, [x0, y0, x1, y1]]) => x0 < 0 || y0 < 0 || x1 > w || y1 > h).map(([name]) => name);
  expect([now.cut, all(now)]).toEqual([false, []]);
  expect([m.cut, all(m)]).toEqual([false, []]);
});

it('a map that is cut is whole again within two seconds after enough of its chats went, also after he answered one, and turns only once', () => {
  for (const answers of [false, true]) {
    const day = crowd(16, { n2: 3 });
    const m = crowded(day, 1720, 980);
    expect(m.cut).toBe(true);
    const { n2: _, ...others } = day.transcripts;
    const free = { ...day, transcripts: others, app: { ...day.app, chats: day.app.chats.map((c) => (c.id === 'n2' ? { ...c, state: 'working' as const } : c)) } };
    if (answers) {
      const was = view(m);
      plays(m, [free]);
      expect([m.cut, m.auto, view(m)]).toEqual([true, false, was]); // nothing moved when he answered
    }
    const few = { ...(answers ? free : day), app: { ...free.app, chats: (answers ? free : day).app.chats.slice(0, 7) } };
    expect(crowded(few, 1720, 980).cut).toBe(false);
    expect(plays(m, [few], 1, 2)).toBe(1);
    expect([m.cut, m.auto, outside(m)]).toEqual([false, true, []]);
  }
});

it('a map that stands after he answered has no empty ground at one side while chats are outside at the other one', () => {
  const day = crowd(60, { n58: 30 });
  const m = crowded(day, 1440, 900);
  const chats = day.app.chats.map((c) => (c.id === 'n58' ? { ...c, state: 'working' as const } : c));
  plays(m, [{ ...day, transcripts: {}, app: { ...day.app, chats } }]);
  // Most of those above it, or below it, go.
  const at = (m.byId.get('n58') as Chat).y;
  const gone = new Set(m.chats.filter((c) => !c.parent && c.id !== 'n58' && (outside(m).some((e) => e.edge === 'below') ? c.y > at : c.y < at)).slice(0, 9).flatMap((c) => [c.id, ...c.kids.map((k) => k.id)]));
  plays(m, [{ ...day, transcripts: {}, app: { ...day.app, chats: chats.filter((c) => !gone.has(c.id)) } }], 1);
  const [, y0, , y1] = bounds(m);
  const [above, below] = [y0 * m.k + m.ty - m.top.bottom - 22, m.VH - 88 - y1 * m.k - m.ty];
  expect([m.cut, m.auto]).toEqual([true, false]);
  expect([Math.min(above, below) < -100, Math.max(above, below) < 1], `${above} ${below}`).toEqual([true, true]);
});

it('a chat that suggested a task stays on the map after six hours, for as long as the task waits', () => {
  const day = crowd(3, {});
  const lastTurnAt = new Date(NOW - 6.5 * 3_600_000).toISOString();
  const app = { ...day.app, chats: day.app.chats.map((c): MapChat => ({ ...c, parentId: null, agents: [], createdAt: lastTurnAt, lastTurnAt, ...(c.id === 'n0' ? {} : { state: 'idle', step: null }) })) };
  const here = (by: string | null) => {
    const m = newModel(values, measure, NOW);
    sync(m, { app, transcripts: {}, project: 'shop', keeps: new Set(offersBy([{ id: 't', suggestedBy: by, status: 'suggested', createdAt: lastTurnAt } as Task]).keys()) }, NOW);
    return m.chats.map((c) => c.id).sort();
  };
  expect([here('n2'), here(null)]).toEqual([['n0', 'n2'], ['n0']]);
});

it('only where height is missing one question stands open, that of who waits longest; the next one opens after it', () => {
  const day = crowd(25, { n2: 2, n19: 30, n5: 7 });
  const folded = (m: Model) => m.chats.filter((c) => c.asks !== null && c.folded).map((c) => c.id);
  expect(folded(crowded(crowd(4, { n2: 2, n1: 30 }), 2324, 1189))).toEqual([]);
  const m = crowded(day, 1440, 900);
  expect(folded(m)).toEqual(['n2', 'n5']);
  const [one, other] = ['n19', 'n5'].map((id) => m.byId.get(id) as Chat) as [Chat, Chat];
  expect(one.h!).toBeGreaterThan(other.h! + 60);
  sync(m, { app: { ...day.app, chats: day.app.chats.map((c) => (c.id === 'n19' ? { ...c, state: 'working' } : c)) }, transcripts: { ...day.transcripts, n19: [] }, project: 'shop' }, NOW + 1000);
  layout(m);
  expect(folded(m)).toEqual(['n2']);
});

it('a chat that the quit of the app cut off waits for him as one that asks does, in its own words and after all who ask', () => {
  const quit = (day: Day, ...ids: Id[]): Day => {
    const lines = (id: Id) => [{ chatId: id, seq: 1, at: new Date(NOW - 90 * 60_000).toISOString(), item: { type: 'note' as const, text: APP_QUIT } }];
    const chats = day.app.chats.map((c) => (ids.includes(c.id) ? { ...c, state: 'finished_unread' as const, step: null, lastTurnAt: new Date(NOW - 90 * 60_000).toISOString() } : c));
    return { ...day, app: { ...day.app, chats }, transcripts: { ...day.transcripts, ...Object.fromEntries(ids.map((id) => [id, lines(id)])) } };
  };
  const of = (m: Model, id: Id) => m.byId.get(id) as Chat;
  const heads = (m: Model) => topOf(m).asks?.text;
  // Alone. For days nobody may open it: the map is still put in order again.
  const alone = crowded(quit(crowd(25, {}), 'n2'), 1440, 900);
  expect([stateOf(alone, of(alone, 'n2')), heads(alone), topOf(alone).rest, isBusy(alone)]).toEqual([{ k: 'asks', text: 'Cut off' }, 'Work on part 3 waits for you', false, false]);
  expect(of(alone, 'n2').folded).toBe(false);
  // Once he has opened it, it waits for him no more, and still did not finish.
  const seen = quit(crowd(25, {}), 'n2');
  const read = crowded({ ...seen, app: { ...seen.app, chats: seen.app.chats.map((c) => (c.id === 'n2' ? { ...c, state: 'idle' as const, words: { seq: 1, cutAt: c.lastTurnAt! } } : c)) } }, 1440, 900);
  expect([stateOf(read, of(read, 'n2')), heads(read)]).toEqual([{ k: 'rests', text: 'Cut off' }, undefined]);
  // Beside one that asks since later, that one comes first and is the open one.
  const day = quit(crowd(25, { n19: 3 }), 'n2');
  const both = crowded(day, 1440, 900);
  expect([topOf(both).asks, of(both, 'n19').folded, of(both, 'n2').folded]).toEqual([{ id: 'n19', text: '2 chats wait for you' }, false, true]);
  const failed = open({ ...day, app: { ...day.app, chats: day.app.chats.map((c) => (c.id === 'n19' ? { ...c, state: 'crashed' as const } : c)) } }, 1440, 900);
  expect(failed.first).toBe('n2');
  // At the edge of the map, and beside the name of a group.
  const group = (chats: Id[]) => {
    const all = (d: Day) => ({ app: d.app, transcripts: d.transcripts, project: 'shop', arranged: { places: new Map(), joins: new Set(chats), groups: [{ id: 'g', name: 'G', chats }] } });
    sync(both, all(day), NOW);
    layout(both);
    return howMany(both, both.bunches[0]!);
  };
  expect([group(['n2', 'n19']), group(['n2', 'n0']), group(['n19', 'n0'])]).toEqual(['2 chats, 2 wait for you', '2 chats, 1 waits for you', '2 chats, 1 asks you']);
  const low = crowded(quit(crowd(60, { n1: 3 }), 'n45'), 1440, 900);
  const below = () => wordsOf(outside(low), false, false).find((o) => o.edge === 'below')!.calls;
  expect(below()).toBe('1 waits for you');
  // Its lines come after the chat itself: with them it counts.
  const [was, now] = [{ ...day, transcripts: {}, project: 'shop' }, { ...day, project: 'shop' }];
  expect(sameHere(was, now)).toBe(false);
});

it('who waits longest is right also with a question on the own screen of a chat, whose time nobody tells, and with chats that were cut off', () => {
  const day = crowd(25, { n2: 2 });
  const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
  const with1 = (d: Day, id: Id, x: Partial<MapChat>): Day => ({ ...d, app: { ...d.app, chats: d.app.chats.map((c) => (c.id === id ? { ...c, ...x } : c)) } });
  const order = (m: Model, d: Day, sec: number) => (sync(m, { app: d.app, transcripts: d.transcripts, project: 'shop' }, NOW + sec * 1000), askers(m).map((c) => c.id));
  const works = with1(day, 'n19', { state: 'working', step: null, lastTurnAt: at(10) });
  const m = open(works, 1440, 900);
  // It begins to ask after n2; that its turn before ended long ago says nothing.
  const asks = with1(works, 'n19', { screenWaits: 'It asks for your permission on its screen.' });
  expect(order(m, asks, 1)).toEqual(['n2', 'n19']);
  // It keeps its place while it asks, whatever else changes in it, and on a map that opens again.
  const third = (d: Day): Day => ({ ...with1(d, 'n5', { state: 'needs_permission', step: null }), transcripts: { ...d.transcripts, n5: [{ ...d.transcripts.n2![0]!, chatId: 'n5', at: new Date(NOW + 5000).toISOString() }] } });
  const later = third(with1(asks, 'n19', { model: 'other' } as Partial<MapChat>));
  expect([order(m, later, 6), order(newModel(values, measure, NOW), later, 7)]).toEqual([['n2', 'n19', 'n5'], ['n2', 'n19', 'n5']]);
  // The lines that say since when one asks can come after the chat itself.
  expect(sameHere({ ...later, project: 'shop' }, { ...later, transcripts: { ...later.transcripts, n2: [] }, project: 'shop' })).toBe(false);
  // The next question is another one.
  order(m, third(works), 8);
  expect(order(m, third(with1(works, 'n19', { screenWaits: 'It asks again.' })), 9)).toEqual(['n2', 'n5', 'n19']);
  // The window was loaded again: it does not know since when, so whose time is known comes first.
  expect(order(newModel(values, measure, NOW), structuredClone(later), 10)).toEqual(['n2', 'n5', 'n19']);
  const cut = (d: Day, id: Id, min: number): Day => ({ ...with1(d, id, { state: 'finished_unread', step: null, lastTurnAt: at(90 - min) }), transcripts: { ...d.transcripts, [id]: [{ chatId: id, seq: 1, at: at(min), item: { type: 'note', text: APP_QUIT } }] } });
  expect(order(newModel(values, measure, NOW), cut(cut(day, 'n7', 5), 'n8', 9), 0)).toEqual(['n2', 'n8', 'n7']);
});

it('no question can be answered under a band, half outside, or under the open side', () => {
  const m = crowded(crowd(60, { n2: 2 }), 1440, 900);
  const clear = (x: number, y: number, covered = 0) => isClear(m, x, y, x + 260, y + 120, covered);
  const [top, foot] = [m.top.bottom + 20, m.VH - 92];
  expect([clear(600, top), clear(600, foot - 120)]).toEqual([true, true]);
  expect([clear(600, top - 1), clear(600, foot - 119), clear(-1, 300), clear(1181, 300), clear(800, 300, 500)]).toEqual([false, false, false, false, false]);
  // A map that he moved goes on beside the sentence.
  m.cut = false;
  byHand(m);
  expect([clear(100, 60), clear(m.top.right + 90, 60), clear(600, foot - 119)]).toEqual([false, true, false]);
});

// The same map in many places: at rest, as the app shows it.
function* places(m: Model): Generator<ReturnType<typeof drawn>> {
  const [top, end] = [Math.min(...m.chats.map((c) => c.y - c.h! / 2)), Math.max(...m.chats.map((c) => c.y + c.h! / 2))];
  for (let y = top - m.VH / m.k; y < end; y += 31) {
    m.ty = m.top.bottom + 20 - y * m.k;
    yield drawn(m);
  }
}
it.each([[1440, 900], [1440, 520]])('a card at the edge has only whole lines and ends right below the last one, and a line comes in where it is still open: %i x %i', (w, h) => {
  const day = crowd(25, { n2: 2, n19: 30, n9: 4 });
  const m = crowded({ ...day, app: { ...day.app, chats: day.app.chats.map((c) => (c.id === 'n21' ? { ...c, state: 'crashed' } : c)) } }, w, h);
  let [closed, low] = [0, 0];
  for (const { words, lines } of places(m)) {
    for (const [id, x, y, wide, high] of m.hits.filter(([id]) => /^n\d+$/.test(id))) {
      const [x0, y0, x1, y1] = [x * m.k + m.tx, y * m.k + m.ty, (x + wide) * m.k + m.tx, (y + high) * m.k + m.ty];
      const its = words.filter((q) => q.x0 > x0 && q.x1 < x1 && q.y0 > y0 - 1 && q.y0 < y1);
      const c = m.byId.get(id) as Chat;
      expect([id, its.some((q) => q.s === c.name), Math.min(...its.map((q) => q.y0)) >= m.top.bottom + 33]).toEqual([id, true, true]);
      if ((c.y + c.h! / 2) * m.k + m.ty <= h - 86) continue;
      const last = Math.max(...its.map((q) => q.y1 - q.size * 0.05));
      expect([id, last <= h - 99, y1 - last > 8, y1 - last < 17]).toEqual([id, true, true, true]);
      closed++;
      if (its.length < 4) low++;
      for (const l of lines) for (const [lx, ly] of [l.points[0]!, l.points.at(-1)!]) if (Math.abs(lx - x0) < 1 && ly > y0 && ly < y1 + 60) expect([id, y1 - ly >= 19]).toEqual([id, true]);
    }
  }
  expect([closed > 20, low > 0]).toEqual([true, true]);
});

it('a question that is not all there has no buttons: at the edge its first line says that more follows, and it is whole again only when all of it is clear', () => {
  const m = crowded(crowd(25, { n19: 30 }), 1440, 900);
  const c = m.byId.get('n19') as Chat;
  c.inShort = 'Wants to run a command: Compare all of the eight tables with the ones that were exported yesterday, and delete what is not in both of them';
  let [short, whole] = [0, 0];
  for (const { words } of places(m)) {
    const s = m.Z * m.k;
    const [x0, y0] = [(c.x - half(m)) * m.k + m.tx + 20, (c.y + c.askY) * m.k + m.ty];
    const y1 = y0 + (c.askH / m.Z) * s;
    const ok = canAnswer(m, c, x0, y0, x0 + 200, y1, 0);
    const said = words.filter((q) => q.s.startsWith('Wants to run'));
    if (ok) expect([said, y0 >= m.top.bottom + 20, y1 <= m.VH - 92, (c.y + c.h! / 2) * m.k + m.ty <= m.VH - 86]).toEqual([[], true, true, true]);
    if (said.length) expect([ok, words.some((q) => q.s.endsWith(' …'))]).toEqual([false, y1 < m.VH ? expect.anything() : true]);
    short += Number(said.length > 0);
    whole += Number(ok);
  }
  expect([short > 0, whole > 0]).toEqual([true, true]);
});

it('above and below he stands at that edge at his own x, and every line of his begins at him; no other line begins or ends in sight without a card', () => {
  const m = crowded(crowd(25, { n19: 30 }), 1440, 900);
  m.tx += 40 - Math.min(40, m.him.x * m.k + m.tx - 60);
  const [place, seen] = [{ x: m.him.x, y: m.him.y }, new Set<string>()];
  for (const { words, lines } of places(m)) {
    const own = m.him.y * m.k + m.ty;
    const [you, r] = [words.find((q) => q.s === 'You')!, Math.max(m.v['him-r']![0]! * m.k, 17)];
    const [x, y] = [m.him.x * m.k + m.tx, Math.max(m.top.bottom + 20 + r, Math.min(own, m.VH - 90 - r))];
    expect([Math.round((you.x0 + you.x1) / 2), Math.abs((you.y0 + you.y1) / 2 - y) < 6]).toEqual([Math.round(x), true]);
    seen.add(y === own ? 'there' : y < own ? 'below' : 'above');
    const cards = m.hits.filter(([id]) => /^n\d+$/.test(id)).map(([, cx, cy, w, h]) => [cx * m.k + m.tx, cy * m.k + m.ty, (cx + w) * m.k + m.tx, (cy + h) * m.k + m.ty] as const);
    for (const { colour, points } of lines) {
      if (colour !== 'ink') continue;
      for (const [px, py] of [points[0]!, points.at(-1)!]) {
        if (py < m.top.bottom + 20 || py > m.VH - 92 || px < 0 || px > m.VW) continue;
        expect([px, py, Math.hypot(px - x, py - y) < r + 1 || cards.some(([x0, y0, x1, y1]) => px > x0 - 2 && px < x1 + 2 && py > y0 - 2 && py < y1 + 2)]).toEqual([px, py, true]);
      }
    }
  }
  expect([[...seen].sort(), { x: m.him.x, y: m.him.y }]).toEqual([['above', 'below', 'there'], place]);
});

it('where the window is too low for both of a talk the one who spoke last stands whole, also when the other one answers', () => {
  const day = crowd(9, {});
  const m = crowded(day, 1440, 420);
  for (const [i, id] of ['n1', 'n2', 'n1'].entries()) {
    const word: Message = { ...day.app.messages[0]!, id: `new${i}`, from: id, to: id === 'n1' ? 'n2' : 'n1', at: new Date(NOW + i * 1000).toISOString() };
    sync(m, { app: { ...day.app, messages: [...day.app.messages, word] }, transcripts: day.transcripts, project: 'shop' }, NOW + i * 1000);
    rest(m);
    expect([id, m.cut, isWhole(m, m.byId.get(id) as Chat)]).toEqual([id, true, true]);
  }
});

it('the line to a chat that stands farther right than its siblings bends where theirs bend, and not behind them', () => {
  const day = crowd(9, {});
  const agents = Array.from({ length: 28 }, (_, i) => ({ ...day.app.chats[4]!.agents![0]!, id: `s${i}`, callId: `s${i}` }));
  const m = open({ ...day, app: { ...day.app, chats: day.app.chats.map((c, i) => ({ ...c, parentId: i && i < 6 ? 'n0' : null, agents: i === 1 ? agents : [] })) } }, 2324, 1189);
  rest(m);
  const [a, b] = ['n1', 'n2'].map((id) => m.byId.get(id) as Chat) as [Chat, Chat];
  expect(a.x).toBeGreaterThan(b.x + 100);
  expect(strays(m)).toEqual([]);
});

it('beyond the left edge he is drawn at it on a line where no card is in his way, or not at all; his place stays', () => {
  const day = crowd(16, {});
  const m = open(day, 1440, 900);
  rest(m);
  byHand(m);
  const card = m.roots.find((c) => !c.kids.length)!;
  put(m, day, { [card.id]: { x: 0, y: 3000 } });
  const place = { x: m.him.x, y: m.him.y };
  [m.k, m.tx, m.ty] = [0.5, -m.him.x / 2 - 40, 450 - m.him.y / 2];
  const you = () => drawn(m).words.filter((q) => q.s === 'You').map((q) => Math.round((q.x0 + q.x1) / 2));
  const { y, on } = seat(m)!;
  expect([y, you()]).toEqual([on!.y, [20 + 17]]);
  expect({ x: m.him.x, y: m.him.y }).toEqual(place);
  // A card that he put at the edge, on that line.
  [card.x, card.y] = [(60 - m.tx) / m.k, y];
  const next = seat(m)!;
  expect(next.on).not.toBe(on);
  expect(Math.abs(next.y - card.y)).toBeGreaterThan(card.h! / 2);
  // No line is free any more when a card stands there from top to bottom.
  card.h = 4000;
  expect(seat(m)).toBeNull();
});

it('as long as the place where his lines fork is in the window he stands at the left edge at his own height, all his lines begin at him, and nothing stands left of him', () => {
  let slid = 0;
  for (const n of [2, 9, 25])
    for (const rests of [true, false]) {
      const m = crowded(crowd(n, {}), 1440, 900);
      const his = m.roots.length;
      if (!rests) byHand(m);
      m.ty = 450 - m.him.y * m.k;
      drawn(m);
      const was = placesNow(m);
      for (let left = 34; left > -44; left -= 6) {
        m.tx = left - m.him.x * m.k; // where his own place is, in the window
        const { words, lines } = drawn(m);
        const you = words.find((q) => q.s === 'You');
        const [x, y, r] = [20 + Math.max(m.v['him-r']![0]! * m.k, 17), m.him.y * m.k + m.ty, Math.max(m.v['him-r']![0]! * m.k, 17)];
        const fork = left + m.v['him-r']![0]! * m.k + (his > 3 ? 44 * m.k : 0);
        if (fork < 1 || !you) continue;
        slid++;
        expect([n, left, Math.round((you.x0 + you.x1) / 2), Math.abs((you.y0 + you.y1) / 2 - y) < 6]).toEqual([n, left, Math.round(x), true]);
        const own = lines.filter((l) => l.colour === 'ink' && Math.hypot(l.points[0]![0] - x, l.points[0]![1] - y) < r + 1);
        expect([n, left, own.length > 0]).toEqual([n, left, true]);
        for (const l of lines) if (l.colour === 'ink') for (const [px] of l.points) expect([n, left, px > x - r]).toEqual([n, left, true]);
        expect([n, left, faults({ words, lines, covered: [] })]).toEqual([n, left, []]);
        if (!rests) expect(placesNow(m)).toEqual(was);
      }
    }
  expect(slid).toBeGreaterThan(30);
});

it('at rest he stands at the left edge at his own height also when the place where his lines fork lies outside, and neither he nor a word jumps when the user takes the map', () => {
  let edge = 0;
  for (const n of [9, 25, 40])
    for (const w of [1054, 1200, 1440])
      for (const asks of [1, 2, 3, 5, 6, 7]) {
        const m = crowded(crowd(n, { [`n${asks}`]: 9 }), w, 739);
        const at = () => {
          const { words, lines } = drawn(m);
          const you = words.find((q) => q.s === 'You');
          return { you: you && [Math.round(you.x0), Math.round(you.y0)], from: lines.filter((l) => l.colour === 'ink' && l.points[0]![0] < 10).length, places: placesNow(m) };
        };
        const was = at();
        const X = m.him.x * m.k + m.tx;
        const Y = m.him.y * m.k + m.ty;
        const first = Math.min(...m.roots.filter((c) => !c.away).map((c) => (c.x - half(m)) * m.k + m.tx));
        if (X > -80 || first < 80 || Y < m.top.bottom + 40 || Y > m.VH - 130) continue; // his place is in sight, or he has no room
        edge++;
        expect([n, w, asks, was.you, was.from]).toEqual([n, w, asks, [expect.any(Number), Math.round(was.you![1]!)], 0]);
        expect(Math.abs(was.you![1]! + 6 - Y)).toBeLessThan(12);
        byHand(m);
        expect([n, w, asks, at()]).toEqual([n, w, asks, was]);
        pan(m, 6, 0);
        const then = at();
        expect([n, w, asks, then.you, then.places]).toEqual([n, w, asks, was.you, was.places]);
      }
  expect(edge).toBeGreaterThan(2);
});

it('where the list of chats takes 256 px of a map that is cut, he keeps his height at the edge below, and his lines begin at him', () => {
  const [first, ...lines23] = withMapDay(makeDemo(NOW), NOW, 23).events;
  if (first?.type !== 'snapshot') throw new Error('no state');
  const m = newModel(values, measure, NOW);
  m.top = { right: 460, bottom: 80 };
  const transcripts: Record<Id, Day['transcripts'][Id][number][]> = {}; // they say since when a chat asks
  for (const e of lines23) if (e.type === 'transcript') (transcripts[e.event.chatId] ??= []).push(e.event);
  sync(m, { app: first.state, transcripts, project: 'p-shop' }, NOW);
  const to = (width: number) => {
    sized(m, width, 816);
    resized(m);
    rest(m);
    const { words, lines } = drawn(m);
    const you = words.find((q) => q.s === 'You')!;
    const [x, y, r] = [(you.x0 + you.x1) / 2, (you.y0 + you.y1) / 2, Math.max(m.v['him-r']![0]! * m.k, 17)];
    return { y: Math.round(you.y0), own: m.him.x * m.k + m.tx, begin: lines.filter((l) => l.colour === 'ink' && Math.hypot(l.points[0]![0] - x, l.points[0]![1] - y) < r + 6).length };
  };
  const [wide, beside, again] = [to(1440), to(1440 - 256), to(1440)];
  expect([m.cut, wide.own > 20, beside.own < 0]).toEqual([true, true, true]);
  expect([beside.y, again.y, beside.begin > 0]).toEqual([wide.y, wide.y, true]);
});

it('a chat that is only counted takes its whole wing along: no name and no title of its agents stands without it, and none can be pressed', () => {
  let seen = 0;
  for (const [w, h] of [[1440, 900], [2324, 1189], [1440, 520]] as const)
    for (const asks of ['n8', 'n12', 'n16', 'n20', 'n24']) {
      const day = crowd(25, { [asks]: 9 });
      const like = day.app.chats[4]!.agents![0]!;
      const agents = Array.from({ length: 30 }, (_, i) => ({ ...like, id: `w${i}`, name: `Part ${i} of the price list`, kind: i % 2 ? 'reader' : 'writer', state: i % 5 ? ('working' as const) : ('failed' as const), endedAt: i % 5 ? null : new Date(NOW - 60_000 * (i + 1)).toISOString() }));
      const m = crowded({ ...day, app: { ...day.app, chats: day.app.chats.map((c) => ({ ...c, agents: c.id === 'n1' ? agents : [] })) } } as Day, w, h);
      const c = m.byId.get('n1') as Chat;
      const { words } = drawn(m);
      if (c.inside > 0.5 || c.open < 0.5) continue;
      seen++;
      expect(words.filter((x) => /of the price list|^(readers?|writers?)$|at work,? /i.test(x.s)).map((x) => x.s)).toEqual([]);
      expect(m.hits.filter(([id]) => /^w\d/.test(id))).toEqual([]);
    }
  expect(seen).toBeGreaterThan(3);
});

it('what is on its way to a chat that is only counted is not seen either: no dot moves where no line is', () => {
  const m = crowded(crowd(25, { n12: 9 }), 1440, 900);
  drawn(m);
  // How many round dots are drawn.
  const dots = (): number => {
    let n = 0;
    const g = new Proxy({} as Record<string | symbol, unknown>, { get: (o, key) => o[key] ?? (key === 'arc' ? () => n++ : () => {}), set: (o, key, v) => Reflect.set(o, key, v) });
    paint(m, g as unknown as CanvasRenderingContext2D, colours, 1, false);
    return n;
  };
  const quiet = dots();
  const goes = (path: Model['trips'][number]['path']) => {
    m.trips = [{ path, t0: m.clock - 500, ms: 1000 }];
    const more = dots() - quiet;
    m.trips = [];
    return more;
  };
  for (const c of m.roots) expect([c.id, goes({ order: c }) > 0]).toEqual([c.id, c.inside > 0.5]);
  expect(new Set(m.roots.map((c) => c.inside > 0.5)).size).toBe(2);
});

it('the map is not drawn for what is on its way, only at the moment in which words arrive', () => {
  const m = open(dayOf('four'), 1440, 900);
  const [from, to] = m.chats as [Chat, Chat];
  rest(m);
  for (let i = 0; i < 60; i++) (layout(m), drawnAs(m));
  m.trips = [{ path: { from, to }, t0: m.clock, ms: 1300 }, { path: { order: to }, t0: m.clock, ms: 1300 }];
  layout(m);
  drawnAs(m);
  expect([m.trips.length, m.moving]).toEqual([2, false]);
  const at = Array.from({ length: 80 }, () => {
    const clock = m.clock + 16;
    const now = arrives(m, clock);
    m.clock = clock;
    return now ? clock : 0;
  }).filter(Boolean);
  expect(at.length).toBe(1);
  // Then they stand on the line: until that moment it shows the word before them.
  expect(at[0]! - m.trips[0]!.t0).toBeGreaterThanOrEqual(950);
});

it('agents that end in a chat whose wings are shut move nothing there, as nobody sees it; in the open one the others close up', () => {
  const day = dayOf('four');
  for (const [unfolded, moves] of [['l3', false], ['l1', true]] as const) {
    const m = open(day, 1440, 900);
    m.unfolded = unfolded;
    m.recount = false;
    const run = () => {
      for (let i = 0; i < 300; i++) (tick(m, 16), (m.clock += 16), layout(m), look(m), (m.alive = true));
    };
    run();
    const its = () => (m.byId.get('l1') as Chat).agents.map((a) => [a.hp, a.w, a.u]);
    const was = its();
    sync(m, { app: give(day, 'l1', 2).app, transcripts: day.transcripts, project: 'shop' }, NOW);
    layout(m);
    const first = its();
    run();
    expect([unfolded, JSON.stringify(first) === JSON.stringify(its()), m.moving]).toEqual([unfolded, !moves, false]);
    expect(its()).not.toEqual(was);
  }
});

it('a third row of tools takes its height from the map: no question can be answered under it, a press brings who asks clear of it, and where the buttons go the question begins on the card', () => {
  const seen = { open: 0, begins: 0, brought: 0 };
  for (const hand of [false, true]) {
    const m = crowded(crowd(25, { n19: 30 }), 1054, 739);
    const c = m.byId.get('n19') as Chat;
    c.inShort = 'Wants to run a command: Compare all of the eight tables with the ones that were exported yesterday';
    expect([toolsAre(m, 66), m.foot, toolsAre(m, 100), m.foot]).toEqual([false, 0, true, 34]); // two rows have room
    const end = m.VH - 34;
    if (hand) byHand(m);
    for (const { words } of places(m)) {
      const [x0, y0] = [(c.x - half(m)) * m.k + m.tx + 20, (c.y + c.askY) * m.k + m.ty];
      const y1 = y0 + c.askH * m.k;
      if (x0 < 0 || x0 + 200 > m.VW) continue;
      const ok = canAnswer(m, c, x0, y0, x0 + 200, y1, 0);
      const said = words.filter((q) => q.s.startsWith('Wants to run'));
      if (ok) expect([hand, y1 <= end - 92, said]).toEqual([hand, true, []]);
      expect(words.filter((q) => q.y1 > end - 80 && q.y1 < m.VH && q.x0 > x0 - 5 && q.x1 < x0 + 2 * half(m) * m.k && q.s !== 'You').map((q) => q.s)).toEqual([]);
      seen.open += Number(ok);
      // By hand the card goes on under the tools, and its middle is not empty: with room for a line the question begins there.
      if (hand && !ok && y0 > m.top.bottom + 60 && y0 + 40 < end - 92 && y1 > end - 92) (seen.begins++, expect([Math.round(y0), said.length]).toEqual([Math.round(y0), 1]));
    }
    m.ty = m.top.bottom + 20 - Math.max(...m.chats.map((q) => q.y + q.h! / 2)) * m.k; // all of them above
    m.auto = false;
    drawn(m);
    slideTo(m, 'above');
    m.alive = false;
    for (let i = 0; i < 3; i++) (look(m), drawn(m));
    const [, top, , low] = inWindow(m, c);
    if (low - top < end - 88 - m.top.bottom - 22) (seen.brought++, expect([hand, isWhole(m, c), low <= end - 86]).toEqual([hand, true, true]));
  }
  expect([seen.open > 0, seen.begins > 0, seen.brought], JSON.stringify(seen)).toEqual([true, true, 2]);
});

it('the tools give their third row back only when he looks elsewhere: with less room a word goes, and with more it would come back, again and again', () => {
  const m = crowded(crowd(25, { n19: 30 }), 1054, 739);
  toolsAre(m, 100);
  expect([toolsAre(m, 66), m.foot]).toEqual([false, 34]);
  pan(m, 0, -40);
  expect([toolsAre(m, 66), m.foot]).toEqual([true, 0]);
});

it('a second press at the same place soon after goes on in the direction of the first one, though another word came under the pointer; later, elsewhere or without one before it means what it says', () => {
  const was = { edge: 'below', x: 900, y: 700, at: 1000 } as const;
  const to = (x: number, y: number, at: number) => sameWay(was, { x, y, at });
  expect([to(900, 700, 1080), to(904, 703, 2400), to(900, 700, 2600), to(910, 700, 1200), sameWay(null, was)]).toEqual(['below', 'below', null, null, null]);
});

it('presses that go on where nothing more is to be seen end that direction: he gets the word that came under the pointer, however fast he presses', () => {
  for (const beat of [600, 1000, 1450]) {
    const m = Object.assign(crowded(crowd(25, { n0: 30 }), 1440, 900), { alive: true, dt: 1 / 60 });
    slideTo(m, 'below');
    let was: Pressed | null = { edge: 'below', x: 700, y: 860, at: 0 };
    let at = 0;
    while (was && at < 15_000) {
      for (let i = 0; i < beat / (1000 / 60); i++) (layout(m), look(m), drawnAs(m));
      was = slideAgain(m, was, { x: 700, y: 860, at: (at += beat) });
    }
    expect([beat, outside(m).map((o) => o.edge), at > 1500, at < 6000]).toEqual([beat, ['above'], true, true]);
  }
});

it('the directions stand in one order, and what a press on one of them shows ends at the edge as at rest, until he drags or zooms', () => {
  const order = ['above', 'below', 'left', 'right'];
  let [views, answers, cards] = [0, 0, 0];
  for (const [w, h] of [[1440, 900], [2324, 1189], [1440, 520]] as const)
    for (const asks of ['n4', 'n9', 'n13', 'n19', 'n24'])
      for (const edge of order as ReturnType<typeof outside>[number]['edge'][]) {
        const m = crowded(crowd(25, { [asks]: 9, n2: 3 }), w, h);
        for (let i = 0; i < 4; i++) {
          const out = outside(m).map((o) => o.edge);
          expect(out).toEqual(order.filter((o) => out.includes(o as (typeof out)[number])));
          if (!out.includes(edge)) break;
          slideTo(m, edge);
          m.alive = false;
          for (let j = 0; j < 3; j++) (look(m), drawn(m));
          const { words } = drawn(m);
          views++;
          expect(edgeFaults(m)).toEqual([]);
          // Nobody stands there with a bare piece of his card, and a question can be answered only where all of it is clear.
          for (const [id, x, y, cw, ch] of m.hits.filter(([q]) => /^n\d+$/.test(q))) {
            cards++;
            const c = m.byId.get(id) as Chat;
            const [x0, y0, x1, y1] = [x * m.k + m.tx, y * m.k + m.ty, (x + cw) * m.k + m.tx, (y + ch) * m.k + m.ty];
            expect([id, y0 >= m.top.bottom + 20, y1 <= m.VH - 84, words.some((q) => q.s === c.t!.name[0] && q.x0 > x0 - 1 && q.x1 < x1 + 1 && q.y0 > y0 && q.y1 < y1)]).toEqual([id, true, true, true]);
          }
          for (const c of m.chats.filter((q) => q.asks !== null && !q.folded)) {
            const [bx, by] = [(c.x - half(m)) * m.k + m.tx + 20, (c.y + c.askY) * m.k + m.ty];
            const high = c.askH * m.k;
            const clear = isWhole(m, c) && by >= m.top.bottom + 20 && by + high <= m.VH - 92;
            const ok = canAnswer(m, c, bx, by, bx + 200, by + high, 0);
            if (ok) expect([c.id, clear]).toEqual([c.id, true]);
            answers += Number(ok);
          }
        }
        if (edge !== 'below') continue;
        pan(m, 0, 37);
        drawn(m);
        expect(m.chats.every((c) => c.inside === 1 && !c.shut)).toBe(true);
      }
  expect([views > 40, answers > 0, cards > 100]).toEqual([true, true, true]);
});

it('a direction says how many ask him there, and a press on it brings the one who waits longest into sight, whole; where nobody asks it says who failed, else who ended with a question, and where nobody needs him it goes one window far', () => {
  for (const [w, h] of [[1440, 900], [2324, 1189], [1054, 739]] as const) {
    // It opens on n45, far below, and he goes up to the first ones; n20 stands nearer to them and asks since later.
    const m = crowded(crowd(60, { n45: 30, n20: 9 }), w, h);
    const to = (edge: ReturnType<typeof outside>[number]['edge']) => {
      slideTo(m, edge);
      const { aim } = m;
      m.alive = false;
      for (let i = 0; i < 3; i++) (look(m), drawn(m));
      return aim;
    };
    const asks = () => Object.fromEntries(outside(m).map((o) => [o.edge, o.asks]));
    for (let i = 0; i < 20 && outside(m).some((o) => o.edge === 'above'); i++) {
      const [k, tx, ty] = [m.k, m.tx, m.ty];
      const [free, end] = [!asks().above, m.top.bottom + 30 - Math.min(...m.chats.map((c) => c.y - c.h! / 2)) * k];
      const aim = to('above');
      if (free) expect(aim).toEqual([k, tx, expect.closeTo(Math.min(ty + h - 220, end), 3)]);
    }
    expect([w, asks().below, Object.values(asks()).reduce((a, b) => a + b, 0)]).toEqual([w, 2, 2]);
    const { k } = m;
    to('below');
    const c = m.byId.get('n45') as Chat;
    expect([w, m.k, isWhole(m, c), asks()]).toEqual([w, k, true, expect.objectContaining({ above: 1 })]);
    expect(Object.values(asks()).reduce((a, b) => a + b, 0)).toBe(1);
    to('above');
    expect([w, isWhole(m, m.byId.get('n20') as Chat)]).toEqual([w, true]);
  }
  // Beside an open side with little room, when somebody asks in more than one direction: there only who asks, but a screen reader hears all.
  const said = wordsOf([{ edge: 'above', n: 11, asks: 1 }, { edge: 'right', n: 2, asks: 0 }, { edge: 'below', n: 12, asks: 2 }], false, true);
  expect(said.map((o) => [o.words + o.calls, o.whole])).toEqual([['1 asks you above', '11 chats above, 1 asks you'], ['2 to the right', '2 chats to the right'], ['2 ask you below', '12 chats below, 2 ask you']]);
  // Nobody asks there: then who failed, else who ended with a question, as the pages count them, and a press brings that one.
  const full = afarDay('full');
  byHand(full);
  full.alive = false;
  const his = full.chats.find((c) => c.asks !== null)!;
  const says = (y: number) => {
    [full.k, full.tx, full.ty] = [0.6, 720 - his.x * 0.6, y - his.y * 0.6];
    drawn(full);
    return wordsOf(outside(full), false, false).map((o) => [o.edge, o.calls, o.is]);
  };
  expect(says(620)).toEqual([['above', '1 ended with a question', 'asks'], ['below', '1 failed', 'failed']]);
  expect(says(-200)[0]).toEqual(['above', '1 asks you', 'asks']);
  // Not connected nobody knows it, as at the head.
  full.offline = true;
  expect([says(620).map((o) => o[1]), topOf(full).failed]).toEqual([['', ''], 0]);
  full.offline = false;
  says(620);
  slideTo(full, 'below');
  for (let i = 0; i < 3; i++) (look(full), drawn(full));
  expect(isWhole(full, full.chats.find((c) => c.name.endsWith('Data engineer'))!)).toBe(true);
  // Sideways, beside an open side: it comes out from under it, and the map moves neither up nor down.
  const m = crowded(crowd(60, { n5: 30 }), 1440, 900);
  m.side = 500;
  drawn(m);
  const { ty } = m;
  const c = m.byId.get('n5') as Chat;
  expect(outside(m).filter((o) => o.asks)).toEqual([{ edge: 'right', n: expect.any(Number), asks: 1 }]);
  slideTo(m, 'right');
  m.alive = false;
  for (let i = 0; i < 3; i++) (look(m), drawn(m));
  expect([m.ty, isWhole(m, c), inWindow(m, c)[2] <= 940]).toEqual([ty, true, true]);
});

it('the map ends as at rest with a chat open at the side and after he answered one, until he drags or zooms', () => {
  const SIDE = 620;
  let [cards, shut, open, covered] = [0, 0, 0, 0];
  // Whole lines, the name on its card, and a question that can be answered only where all of it is clear, up to where the side begins.
  const ended = (m: Model, side: number) => {
    m.side = side;
    m.alive = false;
    const { words } = drawn(m);
    expect(edgeFaults(m)).toEqual([]);
    for (const [id, x, y, cw, ch] of m.hits.filter(([q]) => /^n\d+$/.test(q))) {
      cards++;
      const c = m.byId.get(id) as Chat;
      const [x0, y0, x1, y1] = [x * m.k + m.tx, y * m.k + m.ty, (x + cw) * m.k + m.tx, (y + ch) * m.k + m.ty];
      expect([id, y0 >= m.top.bottom + 20, y1 <= m.VH - 84, words.some((q) => q.s === c.t!.name[0] && q.x0 > x0 - 1 && q.x1 < x1 + 1 && q.y0 > y0 && q.y1 < y1)]).toEqual([id, true, true, true]);
    }
    for (const c of m.chats.filter((q) => q.asks !== null && !q.folded)) {
      const [bx, by, high] = [(c.x - half(m)) * m.k + m.tx + 20, (c.y + c.askY) * m.k + m.ty, c.askH * m.k];
      const right = bx + 2 * half(m) * m.k - 40;
      const can = (px: number) => canAnswer(m, c, bx, by, right, by + high, px);
      if (c.shut) shut++;
      if (can(side)) expect([c.id, !c.shut, bx >= 0, by >= m.top.bottom + 20, by + high <= m.VH - 92, right <= m.VW - side]).toEqual([c.id, true, true, true, true, true]);
      open += Number(can(side));
      covered += Number(isClear(m, bx, by, right, by + high, 0) && !can(side));
    }
  };
  const byHim = (m: Model) => {
    pan(m, 0, 37);
    m.alive = false;
    drawn(m);
    expect(m.chats.every((c) => c.inside === 1 && !c.shut)).toBe(true);
  };
  for (const [w, h] of [[1440, 900], [1440, 520]] as const)
    for (const asks of ['n4', 'n13', 'n19']) {
      const day = crowd(25, { [asks]: 9, n2: 3 });
      const at = () => {
        const m = crowded(day, w, h);
        expect(m.cut).toBe(true);
        return m;
      };
      for (const id of ['n7', 'n20']) {
        const m = at();
        const before = view(m);
        show(m, id, SIDE);
        rest(m);
        ended(m, SIDE);
        unreveal(m);
        rest(m);
        ended(m, 0);
        expect(view(m)).toEqual(before);
        show(m, id, SIDE);
        rest(m);
        byHim(m);
      }
      const m = at();
      m.alive = true;
      const { [asks]: _, ...others } = day.transcripts;
      sync(m, { app: { ...day.app, chats: day.app.chats.map((c) => (c.id === asks ? { ...c, state: 'working' } : c)) }, transcripts: others, project: 'shop' }, NOW + 1000);
      (m.byId.get(asks) as Chat).askH = 0;
      expect(m.auto).toBe(false);
      rest(m);
      ended(m, 0);
      show(m, 'n12', SIDE);
      rest(m);
      ended(m, SIDE);
      unreveal(m);
      rest(m);
      ended(m, 0);
      byHim(m);
      // Opened on a map that he moved, it stays as he moved it.
      show(m, 'n1', SIDE);
      rest(m);
      expect(m.chats.every((c) => c.inside === 1 && !c.shut)).toBe(true);
    }
  expect([cards > 100, shut > 0, open > 0, covered > 0], `${[cards, shut, open, covered]}`).toEqual([true, true, true, true]);
});

/* ---------- from afar: the same map, and its cards say less ---------- */

// Invented work with tasks, pull requests and one chat that leads four tasks (demo/afar-day.ts). busy: the project web-shop of ?projects=busy; crowd: the settings app of ?crowd (demo/crowd.ts).
// talks: two chats that wrote to each other just now, there and back.
function afarDay(which: string, w = 1440, h = 900, change = (c: MapChat): Partial<MapChat> => c, talks: readonly (readonly [string, string])[] = []): Model {
  const { events } = which === 'busy' ? withProjects(makeDemo(NOW), 'busy', NOW) : which === 'crowd' ? withCrowd(makeDemo(NOW), NOW) : withAfarDay(makeDemo(NOW), which, NOW);
  const first = events[0]!;
  if (first.type !== 'snapshot') throw new Error('no state');
  const m = newModel(values, measure, NOW);
  m.top = { right: 460, bottom: 80 };
  const transcripts: Record<string, TranscriptEvent[]> = {};
  for (const e of events) if (e.type === 'transcript') (transcripts[e.event.chatId] ??= []).push(e.event);
  const said = (from: string, to: string, id: string, min: number) => ({ ...first.state.messages[0]!, id, from, to, text: `There are four towns in the list of ${to}, and two of them have the same name.`, at: new Date(NOW - min * 60_000).toISOString() });
  const messages = [...first.state.messages, ...talks.flatMap(([a, b], i) => [said(a, b, `there${i}`, 9 + i), said(b, a, `back${i}`, 4 + i)])];
  sync(m, { app: { ...first.state, messages, chats: first.state.chats.map((c) => ({ ...c, ...change(c as MapChat) })) }, transcripts, project: which === 'crowd' ? 'p-settings' : which === 'busy' ? 'web-shop' : 'p-shop' }, NOW);
  sized(m, w, h);
  for (const c of m.chats) if (c.asks !== null) [c.askH, c.askF, c.inShort] = [HIGH, 42, 'Wants to run a command: npm run refunds -- --all-shops'];
  settle(m);
  rest(m);
  return m;
}
const away = (m: Model) => {
  for (let n = 0; n < 20 && m.k > 0.42; n++) {
    zoomTo(m, 0.8);
    rest(m);
  }
  drawn(m);
  expect(m.near).toBe(0);
  return m;
};
// The words that begin at the left edge of the words of its card, from above: its name first. A cut one without "…".
const nameOn = (m: Model, words: readonly Word[], c: Chat): string[] => {
  const [x, y0, y1] = [(c.x - half(m) + one(m, 'card-pad')) * m.k + m.tx, (c.y - c.h! / 2) * m.k + m.ty, (c.y + c.h! / 2) * m.k + m.ty];
  return words.filter((w) => Math.abs(w.x0 - x) < 0.5 && w.y0 >= y0 && w.y1 <= y1).sort((a, b) => a.y0 - b.y0).map((w) => w.s.replace(/ ?…$/, ''));
};
// A point of the map on the screen.
const onScreen = (m: Model, x: number, y: number) => [x * m.k + m.tx, y * m.k + m.ty] as const;

it('a piece of work is a task, or a chat that he gave an order to, with all that it leads', () => {
  const m = afarDay('lead', 1440, 900, (c) => (c.id === 'delivery-tester' ? { taskId: null, parentId: null, startedBy: { chatId: 'delivery-lead', name: 'Lead' } } : {}));
  expect(Object.fromEntries(piecesOf(m).map((p) => [p.name, p.chats.length]))).toEqual({
    'Shop release': 1, // it leads four tasks: they are pieces of their own
    'Refunds over two cards': 3,
    'Delivery page in four sizes': 2,
    Tester: 1, // another chat only started it, for another job
    'Nightly import': 2, // it wrote with the lead of the limits: two pieces
    'Limits for each shop': 2,
  });
});

it('the second line of a small card says the step of its plan only while it keeps to it, and what it said after its question to him before that question', () => {
  const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
  const says = (name: string, change?: (c: MapChat) => Partial<MapChat>) => {
    const m = afarDay('shape', 1440, 900, change);
    return sentenceOf(m, m.chats.find((c) => c.name === name)!).s;
  };
  const look = 'Checkout before the sale';
  expect(says(look)).toBe('Step 2 of 6: Try each way to pay');
  // One from before his last order: nobody knows whether it still holds.
  expect(says(look, (c) => (c.plan ? { plan: { ...c.plan, at: ago(60) } } : {}))).toBe('Paying with a gift card');
  const was = says('Autumn prices', (c) => (c.name === 'Autumn prices' ? { state: 'idle' } : {}));
  expect(says('Autumn prices', (c) => (c.name === 'Autumn prices' ? { state: 'idle', words: { ...c.words!, ends: { id: 'e', text: 'Shall the old prices go?', at: ago(40), over: true } } } : {}))).toBe(`${was} Ended with a question: Shall the old prices go?`);
});
it.each([
  ['I am waiting for the others.', ''],
  ['Thanks. The bill is right now.', 'The bill is right now.'],
  ['Son yanıtları bekliyorum.', ''],
  ['I passed the list on to the tester.', ''],
  ['Waiters get their own page.', 'Waiters get their own page.'],
  ['The page waits for the bank for 5 s.', 'The page waits for the bank for 5 s.'],
])('of "%s" there is left what tells him something: "%s"', (text, left) => expect(telling(text)).toBe(left));

it('short questions of one chat to one model are one card and no chats in the title; a press opens their list, and there each of them can be pressed', () => {
  const m = afarDay('shape');
  const card = m.chats.find((c) => c.asked)!;
  drawn(m);
  expect([m.chats.length, topOf(m).title, card.name, card.t.foot.map((f) => f.text)]).toEqual([6, '2 of 5 chats and 5 agents at work', '7 questions to Gemini', ['3 at work', '4 answered']]);
  const listed = () => {
    rest(m);
    byHand(m);
    [m.k, m.tx, m.ty] = [1, 600 - card.x, 200 - card.y];
    const { words } = drawn(m);
    return m.hits.filter(([id]) => m.within.has(id)).map(([id, x, y, w, h]) => [id, words.find((q) => /[?…]$/.test(q.s) && q.y0 > y + m.ty && q.y1 < y + h + m.ty)?.s, pressed(m, x + w / 2, y + h / 2) === id]);
  };
  expect(listed()).toEqual([]);
  toggle(m, card.id);
  const all = listed();
  expect([all.length, all[0], all.at(-1)!.slice(1)]).toEqual([7, ['look-q1', 'Is the lock on gift cards enough?', true], [expect.stringMatching(/^Is the basket safe/), true]]);
  toggle(m, card.id);
  expect(listed()).toEqual([]);
  // Where it lies outside each question that failed counts, as at the head.
  const bad = afarDay('shape', 1440, 900, (c) => (['look-q1', 'look-q2'].includes(c.id) ? { state: 'crashed' } : {}));
  byHand(bad);
  bad.alive = false;
  [bad.k, bad.ty] = [1, -bad.chats.find((c) => c.asked)!.y - 400];
  drawn(bad);
  expect([topOf(bad).failed, outside(bad).find((o) => o.edge === 'above')?.failed]).toEqual([2, 2]);
  // One alone stays the card of that chat.
  const one1 = afarDay('shape', 1440, 900, (c) => (c.found === 'command' && c.id !== 'look-q1' ? { parentId: null, found: null } : {}));
  expect([one1.chats.some((c) => c.asked), one1.byId.has('look-q1')]).toEqual([false, true]);
  // Whose lead stands in another project: a piece of its own, with its answer.
  const lone = afarDay('shape', 1440, 900, (c) => (c.id === 'look-q4' ? { words: { ...c.words!, said: { text: 'Yes, the bill is complete.', at: c.words!.answeredAt! } } } : c.id.startsWith('look-') ? { projectId: 'elsewhere' } : {}));
  expect(piecesOf(lone).filter((p) => sentenceOf(lone, p.first).s === 'Yes, the bill is complete.').map((p) => [p.chats.length, stateOf(lone, p.first).text])).toEqual([[1, `Finished ${clock(NOW - 22 * 60_000)}`]]);
  expect(questionIn('You are a reviewer. Read only the file below. May tax be rounded twice? Answer in one line.')).toBe('May tax be rounded twice?');
});

const places25: Places = { n5: { x: 900, y: 0 }, n20: { x: 0, y: 2500 } };
it('Fit on a map that is too large shows all of it as it stands, small, with the name of each chat, and from there it goes back to what he saw', () => {
  const days = [[crowd(25, { n2: 2, n19: 30 }), {}], [crowd(25, { n2: 2, n19: 30 }), places25], [dayOf('stress', NOW), {}]] as const; // the last is larger than he can make small by hand
  for (const [day, places] of days) {
    const m = crowded(day, 1440, 900);
    put(m, day, places, [{ id: 'g', name: 'Payments', chats: ['n8', 'n12'] }]);
    settle(m);
    rest(m);
    const [was, before] = [spotsOf(m), view(m)];
    expect(m.cut).toBe(true);
    fit(m);
    rest(m);
    const { words } = drawn(m);
    expect([m.near, spotsOf(m) === was, outside(m), twice(words)]).toEqual([0, true, [], []]);
    for (const p of piecesOf(m)) if (hasName(m, p.first.h!)) expect(p.name.startsWith(nameOn(m, words, p.first)[0]!), p.name).toBe(true);
    fit(m);
    rest(m);
    expect([view(m), spotsOf(m) === was]).toEqual([before, true]);
  }
});

// As the app draws it with the side open: that chat in it, and so much of the window covered.
const beside = (m: Model, id: string | null, side: number) => {
  [m.sel, m.side] = [id, side];
  if (id) show(m, id, side);
  rest(m);
};
const isInView = (m: Model, id: string) => {
  const c = m.byId.get(id) as Chat;
  const [x, w, y, h] = [c.x * m.k + m.tx, half(m) * m.k, c.y * m.k + m.ty, (c.h! / 2) * m.k];
  return x - w >= 0 && x + w <= m.VW - m.side && y - h >= m.top.bottom && y + h <= m.VH - 40;
};

it('Fit stays on while the window, the list or the side get another width, and shows whom he opens, until he zooms or drags', () => {
  for (const [which, w, h] of [['full', 2102, 1053], ['full', 1440, 900], ['nine', 1054, 739]] as const) {
    const m = afarDay(which, w, h);
    rest(m);
    fit(m);
    rest(m);
    const inView = () => {
      const [x0, y0, x1, y1] = bounds(m);
      return x0 * m.k + m.tx >= 0 && x1 * m.k + m.tx <= m.VW - m.side + 1 && y0 * m.k + m.ty >= m.top.bottom - 1 && y1 * m.k + m.ty <= m.VH;
    };
    const was = view(m);
    expect([which, inView()]).toEqual([which, true]);
    sized(m, w - 180, h); // the list
    resized(m);
    rest(m);
    expect([which, 'list', m.fits, inView()]).toEqual([which, 'list', true, true]);
    sized(m, w, h);
    resized(m);
    rest(m);
    // The side: whom he opens is in the view beside it, whoever it is.
    for (const c of [m.chats[0]!, m.chats.at(-1)!, m.roots.at(-1)!]) {
      beside(m, c.id, Math.round(w * 0.45));
      expect([which, c.name, isInView(m, c.id), m.fits]).toEqual([which, c.name, true, true]);
    }
    // Another row of words among the tools: the lowest one stands clear of it, and does not go back when the row goes for that.
    const low = m.chats.reduce((a, b) => (b.y > a.y ? b : a));
    beside(m, low.id, Math.round(w * 0.45));
    const end = () => (low.y + low.h! / 2) * m.k + m.ty;
    m.foot = 34;
    rest(m);
    expect([which, end() <= m.VH - FOOT - 34 + 0.5]).toEqual([which, true]);
    const clear = view(m);
    m.foot = 0;
    rest(m);
    expect([which, view(m)]).toEqual([which, clear]);
    beside(m, null, 0);
    expect([which, view(m)]).toEqual([which, was]);
    zoomTo(m, 0.9);
    rest(m);
    const his = view(m);
    beside(m, null, 200);
    expect([which, m.fits, view(m)]).toEqual([which, false, his]);
  }
});

it('fits the width, and whom he opened with those that one leads, once: then the map stands as after a zoom by hand, whatever room it gets', () => {
  const m = afarDay('full', 1440, 900);
  rest(m);
  fitTo(m, 'open'); // nobody is open
  expect(m.aim).toBeNull();
  fitTo(m, 'width');
  rest(m);
  const wide = (x0 = bounds(m)[0], x1 = bounds(m)[2]) => [x0 * m.k + m.tx, x1 * m.k + m.tx].map(Math.round);
  const [l, r] = wide();
  expect([l! >= 0, r! <= 1440, r! - l! > 1300 || m.k >= 1.1]).toEqual([true, true, true]);
  const [a, c] = m.roots.filter((q) => q.kids.length) as [Chat, Chat];
  const { k } = m;
  beside(m, a.id, 500);
  expect([m.k, isInView(m, a.id), m.fits]).toEqual([k, true, false]);
  fitTo(m, 'width');
  rest(m);
  expect(wide()[1]! <= 941).toBe(true); // beside the open side
  const stands = () => {
    const was = m.k;
    beside(m, m.sel, 0);
    sized(m, 1652, 900);
    resized(m);
    rest(m);
    expect([m.k, m.fits]).toEqual([was, false]);
    sized(m, 1440, 900);
    resized(m);
    beside(m, m.sel, 500);
    expect(m.k).toBe(was);
  };
  stands();
  fitTo(m, 'open');
  rest(m);
  const now = () => piecesOf(m).find((q) => q.first.id === m.sel)!;
  const isIn = () => [now().x0 * m.k + m.tx >= 0, now().x1 * m.k + m.tx <= m.VW - m.side, now().y0 * m.k + m.ty >= m.top.bottom, now().y1 * m.k + m.ty <= m.VH];
  expect(isIn()).toEqual([true, true, true, true]);
  stands();
  const near = m.k;
  beside(m, c.id, 600); // the next one that he opens
  expect([m.k, isInView(m, c.id)]).toEqual([near, true]);
});

it('frames that come far apart, as in a window that lies behind another, end at once in the picture at rest: no word stays half gone', () => {
  const m = afarDay('nine', 1440, 900);
  rest(m);
  zoomTo(m, 0.5);
  const frame = (ms: number | null) => {
    m.alive = true;
    tick(m, ms);
    layout(m);
    look(m);
    drawn(m, 1);
    return [m.near, view(m)];
  };
  frame(null);
  frame(1000);
  const late = frame(1000);
  for (let i = 0; i < 400; i++) frame(16);
  expect(late).toEqual(frame(16));
});

// Every size from near to the end of the zoom, by hand.
function* sizes(m: Model, step = 0.96): Iterable<number> {
  byHand(m);
  m.alive = false;
  for (let k = 1.2; k > 0.1; k *= step) {
    [m.k, m.tx, m.ty] = [k, 60 - bounds(m)[0] * k, 160 - bounds(m)[1] * k];
    yield k;
  }
}
const AFAR = ['four', 'lead', 'many', 'nine', 'full'] as const;

it('zooms as a picture that comes nearer: at every size and with the pointer anywhere all distances and all cards grow by the factor of the zoom, both ways', () => {
  for (const which of AFAR)
    for (const [px, py] of [[160, 220], [720, 450], [1300, 800]] as const) {
      const m = afarDay(which);
      const places = spotsOf(m);
      zoomAt(m, px, py, 0.1 / m.k);
      const seen = () => drawn(m, 2).edges.map((e) => e.box); // the cards as they are painted
      const under = [(px - m.tx) / m.k, (py - m.ty) / m.k] as const;
      for (const by of [...Array(67).fill(1.05), ...Array(67).fill(1 / 1.05)] as number[]) {
        const [was, k] = [seen(), m.k];
        zoomAt(m, px, py, by);
        const at = Math.hypot(under[0] * m.k + m.tx - px, under[1] * m.k + m.ty - py);
        const now = seen();
        const off = now.flatMap((q, i) => q.map((v, n) => Math.abs(v - (n % 2 ? py : px) - (was[i]![n]! - (n % 2 ? py : px)) * (m.k / k))));
        expect([which, m.k, now.length === m.chats.length, at < 0.5, Math.max(...off) < 0.01]).toEqual([which, m.k, true, true, true]);
      }
      expect(spotsOf(m)).toBe(places);
    }
});

it('one notch of a mouse wheel with Cmd goes a fifth nearer, and a pinch as fast as before', () => {
  expect(byWheel(-100)).toBeGreaterThan(1.15);
  expect(byWheel(-100)).toBeLessThanOrEqual(1.2);
  expect(byWheel(100) * byWheel(-100)).toBeCloseTo(1);
  expect(byWheel(-6)).toBeCloseTo(Math.exp(0.06));
});

it('at every size each word stands on its own card or beside it: none lies on another word or touches another card, none is broken, and none is small', () => {
  for (const which of [...AFAR, 'shape', 'jobsmany', 'busy', 'crowd'])
    for (const [w, h] of [[2102, 1053], [1680, 1000], [1440, 900], [1054, 739]] as const) {
      const m = afarDay(which, w, h);
      const whole = new Set([...m.chats.flatMap((c) => [c.name, c.role, sentenceOf(m, c).s, c.order?.text, ...c.agents.map((a) => a.full)]), ...piecesOf(m).map((p) => p.name), ...m.jobs.flatMap((t) => [nameOfLine(t), doesOf(t), t.now?.branch]), ...[...m.talks.values()].map((t) => latest(t)?.text)].flatMap((x) => (x ?? '').split(/\s+/)).map((x) => x.replace(/[.,;:·–-]+$/, '')));
      for (const k of sizes(m)) {
        const { words } = drawn(m);
        m.alive = true; // from here on he zooms out, and a detail goes later than it would come
        const broken = m.near ? [] : words.filter((a) => / …$/.test(a.s) && !whole.has(a.s.slice(0, -2).split(' ').at(-1)!.replace(/[.,;:·–-]+$/, '')));
        expect([which, w, k, broken.map((a) => a.s)]).toEqual([which, w, k, []]);
        const cards = m.chats.map((c) => [...onScreen(m, c.x - half(m), c.y - c.h! / 2), ...onScreen(m, c.x + half(m), c.y + c.h! / 2)] as const);
        const touches = words.filter((a) => a.s !== 'You' && cards.some(([x0, y0, x1, y1]) => a.x0 < x1 && a.x1 > x0 && a.y0 < y1 - 1 && a.y1 > y0 + 1 && !(a.x0 >= x0 && a.x1 <= x1 + 1 && a.y0 >= y0 - 4 && a.y1 <= y1 + 4)));
        // A line stands whole in its card, with some room below it, or it is not there.
        const inIt = m.near ? [] : words.filter((a) => a.s !== '?' && cards.some(([x0, y0, x1, y1]) => a.x0 >= x0 && a.x0 < x1 && a.y1 > y0 && a.y0 < y1 && a.y1 + a.size * 0.2 + 1 > y1));
        expect([which, w, k, inIt.map((a) => a.s)]).toEqual([which, w, k, []]);
        // One word for one account: all of it, or it is not there yet.
        expect([which, w, k, words.filter((a) => a.s === 'Work' || a.s === 'Personal').length]).toEqual([which, w, k, 0]);
        // The name of a job stands clear of the card above it.
        const names = new Set(m.jobs.map((t) => t.now?.name));
        const close = words.filter((a) => names.has(a.s) && cards.some(([x0, , x1, y1]) => a.x0 < x1 && a.x1 > x0 && a.y0 < y1 + 3 && a.y1 > y1));
        expect([which, w, k, close.map((a) => a.s)]).toEqual([which, w, k, []]);
        expect([which, w, k, twice(words), touches.map((a) => a.s), words.filter((a) => a.size < 11).map((a) => a.s)]).toEqual([which, w, k, [], [], []]);
      }
    }
});

it('what a card says comes one after the other: at no size do two kinds of it change, and its name stays in its place from the farthest to 100 %', () => {
  for (const which of [...AFAR, 'shape', 'busy', 'crowd']) {
    const m = afarDay(which);
    byHand(m);
    [m.alive, m.VW, m.VH] = [false, 5000, 6000]; // all of them are in sight
    let was = new Map<string, { on: string[]; at: number }>();
    let kinds = 0;
    for (let k = 0.12; k < 1.02; k *= 1.01) {
      [m.k, m.tx, m.ty] = [k, 900 - m.him.x * k, 3000 - m.him.y * k];
      const { words } = drawn(m);
      const now = new Map(m.chats.filter((c) => hasName(m, c.h!)).map((c) => {
        const x = (c.x - half(m) + one(m, 'card-pad')) * k + m.tx;
        const top = (c.y - c.h! / 2) * k + m.ty;
        const [name] = words.filter((w) => Math.abs(w.x0 - x) < 0.5 && w.y1 > top && w.y0 < top + c.h! * k).sort((a, b) => a.y0 - b.y0);
        return [c.id, { on: Object.entries(c.steps).flatMap(([id, s]) => (s.on ? [id] : [])), at: name!.y1 - name!.size * 0.05 - top }] as const;
      }));
      for (const [id, { on, at }] of now) {
        const had = was.get(id);
        if (!had) continue;
        const turned = [...on.filter((x) => !had.on.includes(x)), ...had.on.filter((x) => !on.includes(x))];
        kinds += turned.length;
        expect([which, id, k, turned.length < 2 ? [] : turned, Math.abs(at - had.at * 1.01) <= 2]).toEqual([which, id, k, [], true]);
      }
      was = now;
    }
    // One turn of the wheel never brings all of its name and its first row together, on the way back neither.
    for (const { ladder } of m.chats) {
      const { name, row, gaps } = ladder!;
      expect([row / name > 1.08, row / gaps.row! / (name / gaps.name!) > 1.08]).toEqual([true, true]);
    }
    expect(kinds).toBeGreaterThan(m.chats.length * 5);
  }
});

it('how a chat stands has its sign at the upper right corner of its card at every size, with the word left of it, and the sign says the same as the word', () => {
  const m = afarDay('full');
  byHand(m);
  [m.alive, m.VW, m.VH] = [false, 9000, 9000];
  const at = (k: number) => {
    [m.k, m.tx, m.ty] = [k, 2000 - m.him.x * k, 4000 - m.him.y * k];
    const { small, words } = drawn(m);
    return m.chats.map((c) => {
      const [x, y] = onScreen(m, c.x + half(m) - one(m, 'card-pad'), c.y - c.h! / 2);
      const s = Math.max(1, k);
      const isIn = (p: { x: number; y: number }) => p.x > x - 16 * s && p.x < x + 6 * s && p.y > y && p.y < y + 40 * s;
      const its = [...small.filter(isIn).map((p) => p.what), ...words.filter((w) => w.s === '?' && isIn({ x: (w.x0 + w.x1) / 2, y: w.y1 })).map(() => '?')];
      const word = words.find((w) => w.s.split(' ')[0] === c.t.st.text.split(' ')[0] && w.x1 <= x + 1 && w.x1 > x - 40 * s && w.y1 > y && w.y1 < y + 40 * s);
      return { name: c.name, its: [...new Set(its.map((w) => w.replace(/ink\d?$/, 'ink')))], left: k < farAt(m) ? null : word ? word.x1 <= x - 12 : false };
    });
  };
  const far = at(0.5);
  expect(far.filter((c) => c.its.length !== 1)).toEqual([]);
  expect(new Set(far.flatMap((c) => c.its)).size).toBeGreaterThan(5);
  for (const k of [0.94, 1, 1.3]) expect([k, at(k).filter((c, i) => !c.left || c.its.join() !== far[i]!.its.join())]).toEqual([k, []]);
});

it('to and fro at the size where a detail comes it changes once at most: nothing flickers there', () => {
  const m = afarDay('full');
  byHand(m);
  [m.VW, m.VH] = [5000, 6000]; // all of them are in sight
  const go = (k: number) => {
    [m.k, m.tx, m.ty] = [k, 900 - m.him.x * k, 3000 - m.him.y * k];
    const { words } = drawn(m);
    const speaks = (c: Chat) => {
      const [[x0, y0], [x1, y1]] = [onScreen(m, c.x - half(m), c.y - c.h! / 2), onScreen(m, c.x + half(m), c.y + c.h! / 2)];
      return words.some((w) => w.x0 >= x0 && w.x0 < x1 && w.y1 > y0 && w.y1 < y1);
    };
    return m.chats.map((c) => [...DETAILS.map((id) => c.steps[id]!.on), ...c.ladder!.says.map((_, i) => c.steps[`says${i}`]!.on), speaks(c)]);
  };
  m.alive = false;
  go(0.5);
  m.alive = true;
  const sizes = new Set(m.chats.flatMap((c) => [...c.ladder!.says, c.ladder!.state, c.ladder!.account, c.ladder!.name, c.ladder!.row, c.ladder!.foot, c.ladder!.all].filter(Number.isFinite)));
  expect(sizes.size).toBeGreaterThan(10);
  // And where a card gets so small that no word has room.
  for (const { h } of m.chats) {
    let k = 0.4;
    while (hasName(m, h!, k)) k /= 1.002;
    sizes.add(k);
  }
  for (const at of [...sizes, farAt(m)]) {
    go(at * 0.85);
    let was = go(at * 0.99);
    const turns = was.map((c) => c.map(() => 0));
    for (const k of [1.015, 0.985, 1.015, 0.985, 1.015]) {
      const now = go(at * k);
      now.forEach((c, i) => c.forEach((on, n) => on !== was[i]![n] && turns[i]![n]!++));
      was = now;
    }
    expect([at, Math.max(...turns.flat())]).toEqual([at, 1]);
  }
});

it('"older" can be pressed where it stands, at every size', () => {
  const m = afarDay('full', 1440, 900);
  m.older = ['x', 'y'].map((id) => ({ id, name: id }));
  fit(m);
  rest(m);
  for (const by of [1, 2.6, 6]) {
    if (by > 1) zoomAt(m, 300, 450, by);
    [m.tx, m.ty] = [300 - m.him.x * m.k, 450 - m.him.y * m.k];
    rest(m);
    const word = drawn(m).words.find((q) => /^2 older/.test(q.s))!;
    const [, x, y, w, h] = m.hits.find(([id]) => id === 'older')!;
    const box = [x * m.k + m.tx, y * m.k + m.ty, (x + w) * m.k + m.tx, (y + h) * m.k + m.ty] as const;
    expect([by, box[0] <= word.x0 && box[2] >= word.x1, box[1] <= word.y0 && box[3] >= word.y1, box[3] - box[1] >= 20]).toEqual([by, true, true, true]);
  }
});

it('what is under the pointer stays under it while he zooms, on a card, on a line and on free ground', () => {
  for (const which of AFAR) {
    const m = afarDay(which);
    drawn(m);
    const c = m.chats.at(-1)!;
    const line = middle(leadCurves(m, m.chats.find((q) => q.parent) ?? m.chats[0]!)[0]!);
    for (const [x, y] of [[m.chats[0]!.x, m.chats[0]!.y], [c.x + half(m) - 9, c.y + 9], line, [m.him.x - 200, m.him.y + 170]] as const) {
      const [sx, sy] = onScreen(m, x, y);
      const id = pressed(m, x, y);
      for (const by of [...Array(60).fill(0.96), ...Array(90).fill(1.03), ...Array(20).fill(0.9)] as number[]) {
        zoomAt(m, sx, sy, by);
        const [nx, ny] = onScreen(m, x, y);
        expect([which, m.k, Math.hypot(nx - sx, ny - sy) < 0.01]).toEqual([which, m.k, true]);
      }
      drawn(m);
      if (id && m.byId.has(id)) expect(pressed(m, x, y)).toBe(id);
      fit(m);
      rest(m);
    }
  }
});

it('with − and + a map that has room as a whole stands whole in the free part of the window', () => {
  for (const which of AFAR)
    for (const [w, h] of [[2102, 1053], [1440, 900]] as const) {
      const m = afarDay(which, w, h);
      pan(m, 90, -240);
      let whole = 0;
      for (let i = 0; i < 9; i++) {
        zoomTo(m, 0.8);
        rest(m);
        const all = m.chats.map((c) => [c.x * m.k + m.tx, (c.y - c.h! / 2) * m.k + m.ty, (c.y + c.h! / 2) * m.k + m.ty] as const);
        const [top, end] = [Math.min(...all.map((q) => q[1])), Math.max(...all.map((q) => q[2]))];
        if (bounds(m)[3] * m.k - bounds(m)[1] * m.k > h - 80 - 110 || (bounds(m)[2] - bounds(m)[0]) * m.k > w - 48) continue;
        whole++;
        expect([which, w, m.k, top >= 80, end <= h - 80, all.every(([x]) => x > 0 && x < w)]).toEqual([which, w, m.k, true, true, true]);
      }
      expect([which, w, whole > 0]).toEqual([which, w, true]);
    }
});

it('from afar a press on a card is a press on that chat, and a drag takes it as long as its name stands there; later it takes the map', () => {
  const m = away(afarDay('full'));
  for (const c of m.chats) expect(pressed(m, c.x, c.y)).toBe(c.id);
  grab(m, m.chats[0]!.id);
  expect(m.held?.id).toBe(m.chats[0]!.id);
  release(m);
  byHand(m);
  m.k = 10 / m.chats[0]!.h!;
  grab(m, m.chats[0]!.id);
  expect(m.held).toBeNull();
});
it('from afar the last words of a talk stand at its line, or he who points at the line reads them', () => {
  let [stand, tips] = [0, 0];
  for (const m of [away(afarDay('four')), away(afarDay('nine')), away(afarDay('full'))]) {
    for (const { t, way } of known(m).now!.lines) {
      const text = latest(t)!.text;
      if (drawn(m).words.some((w) => text.startsWith(w.s.replace(/ …$/, '')))) {
        stand++;
        continue;
      }
      const [x, y] = middle(way[Math.floor(way.length / 2)]!);
      if (m.chats.some((c) => Math.abs(c.x - x) < half(m) && Math.abs(c.y - y) < c.h! / 2)) continue;
      tips++;
      expect(pressed(m, x, y)).toBe(t.key);
      m.hov = t.key;
      expect(drawn(m).words.map((w) => w.s).join(' ')).toMatch(/ (?:to|told) .*\d+ messages?, /);
      m.hov = null;
    }
  }
  expect([stand > 2, tips > 0]).toEqual([true, true]);
});

it('from afar no line runs through words, also with agents beside each card, two chats of one column that write to each other, and one that writes to the end of the next column', () => {
  const since = new Date(NOW - 60_000).toISOString();
  const busy = (c: MapChat): Partial<MapChat> => ({ state: 'working', agents: Array.from({ length: 6 }, (_, i) => ({ id: `${c.id} a${i}`, name: `Reads part ${i}`, state: 'working' as const, parentId: null, startedAt: since })) as unknown as MapChat['agents'] });
  const count = { talks: 0, agents: 0 };
  for (const which of ['full', 'four', 'lead', 'shape', 'jobsmany', 'busy'])
    for (const [w, h] of [[1440, 900], [2102, 1053]] as const) {
      const columns = new Map<number, Chat[]>();
      for (const c of afarDay(which, w, h).chats) columns.set(Math.round(c.X), [...(columns.get(Math.round(c.X)) ?? []), c]);
      const [first, next, ...others] = [...columns].sort((a, b) => a[0] - b[0]).map(([, l]) => l.sort((a, b) => a.Y - b.Y).map((c) => c.id));
      const pairs = [first!, next ?? [], ...others].filter((l) => l.length > 1).flatMap((l) => [[l[0]!, l[1]!], ...(l.length > 2 ? [[l[1]!, l.at(-1)!]] : [])] as [string, string][]);
      if (next) pairs.push([first![0]!, next.at(-1)!]);
      for (const [change, talks] of [[undefined, []], [undefined, pairs], [busy, pairs]] as const) {
        const m = afarDay(which, w, h, change, talks);
        for (const k of sizes(m)) {
          if (k > 1 || k < 0.2) continue;
          const { words, lines } = drawn(m);
          m.alive = true;
          if (!m.near) count.talks += words.filter((a) => a.s.startsWith('There are four')).length;
          if (!m.near) count.agents += words.filter((a) => /^6 agents/.test(a.s)).length;
          // The lines end under him.
          const crossed = words.filter((a) => a.s !== 'You' && lines.some((l) => l.points.some(([x, y]) => x > a.x0 && x < a.x1 && y > a.y0 && y < a.y1)));
          expect([which, w, !!change, talks.length, k, crossed.map((a) => a.s)]).toEqual([which, w, !!change, talks.length, k, []]);
        }
      }
    }
  expect([count.talks > 200, count.agents > 2000]).toEqual([true, true]);
});

/* ---------- as far out as he likes ---------- */

const zooms: [string, (m: Model, x: number, y: number, by: number) => void][] = [
  ['−', (m, _x, _y, by) => zoomTo(m, by < 1 ? 0.8 : 1.25)],
  ['a pinch', zoomAt],
];
// Everybody, with the lines between them, as they stand on the map. Not his own lines: on a map that is cut he stands at the edge while his
// place is out of sight.
const spotsOf = (m: Model) => JSON.stringify([m.him.x, m.him.y, ...m.chats.map((c) => [c.id, c.x, c.y, c.h, c.t.name, c.parent && leadCurves(m, c)]), ...m.agents.map((a) => [a.id, a.gx, a.gy])], (_, v) => (typeof v === 'number' ? Math.round(v) : v));
const asking = crowd(25, { n2: 2, n19: 30 });
const whose: [string, Day, () => Model][] = [
  ['a map that is whole', dayOf('four', NOW), () => open(dayOf('four', NOW), 1440, 900)],
  ['one with many agents', dayOf('swarm', NOW), () => open(dayOf('swarm', NOW), 1440, 900)],
  ['one that is cut', asking, () => crowded(asking, 1440, 900)],
];
it.each(whose.flatMap(([what, day, of]) => zooms.map(([by, go]) => [what, by, day, of, go] as const)))('%s goes on past Fit by %s, with all of it in its place, until the zoom ends; there it stays, whatever comes', (_, how, day, of, go) => {
  const m = of();
  rest(m);
  drawn(m);
  const [k, was] = [m.k, spotsOf(m)];
  const [x, y] = how === '−' ? [720, 450] : [300, 640];
  const under = () => [(x - m.tx) / m.k, (y - m.ty) / m.k] as const;
  const [ux, uy] = under();
  for (let n = 0; n < 100 && endOf(m) !== -1; n++) {
    const last = m.aim?.[0] ?? m.k;
    go(m, x, y, 0.94);
    expect(m.aim?.[0] ?? m.k).toBeLessThan(last);
    m.dt = 1 / 30;
    for (let i = 0; i < 3; i++) {
      look(m);
      const [vx, vy] = under();
      if (how !== '−') expect(Math.hypot(vx - ux, vy - uy) * m.k).toBeLessThan(0.5); // the point under the pointer
    }
  }
  rest(m);
  drawn(m);
  expect([m.auto, m.k < k / 5, spotsOf(m) === was]).toEqual([false, true, true]);
  // "−" has no pointer: the map stands in the window.
  if (how === '−') {
    const [x0, y0, x1, y1] = bounds(m);
    const all = [x0 * m.k + m.tx, x1 * m.k + m.tx - 1440, m.top.bottom - y0 * m.k - m.ty, y1 * m.k + m.ty - 820];
    expect([all[0]! > 0, all.slice(1).filter((v) => v > 0)]).toEqual([true, []]);
  }
  // As after a drag: a new chat, the side, another window.
  const far = view(m);
  const next = newChat(day, null);
  sync(m, { app: next.app, transcripts: next.transcripts, project: 'shop' }, NOW + 1000);
  rest(m);
  expect(view(m)).toEqual(far);
  show(m, m.chats[0]!.id, 620);
  rest(m);
  unreveal(m);
  sized(m, 1300, 800);
  resized(m);
  rest(m);
  expect(view(m)).toEqual(far);
  go(m, x, y, 1.06);
  expect(endOf(m)).toBe(0);
});

it('from afar no letter is small, and nothing can be answered: Allow is there only where he can read what it allows', () => {
  const m = crowded(crowd(9, { n2: 2 }), 2324, 1189);
  const n2 = m.byId.get('n2') as Chat;
  const can = () => canAnswer(m, n2, 900, 400, 1000, 500, 0); // a box in the middle, so only what he can read counts
  drawn(m);
  expect(can()).toBe(true);
  for (let n = 0; endOf(m) !== -1; n++) {
    expect(n).toBeLessThan(20);
    zoomTo(m, 0.8);
    rest(m);
    const { words } = drawn(m);
    if (m.near < 0.5) expect([can(), words.filter((q) => q.size < 11)]).toEqual([false, []]);
  }
});

it('chats whose names begin the same way are told apart, on their cards and where others speak of them', () => {
  const names = ['Fault hunt', 'Fault hunt: find it in the importer', 'Fault hunt: reproduce', 'Compare the tables of the old shop: orders', 'Compare the tables of the old shop: refunds', 'Print: one page'];
  const day = crowd(12, { n1: 5, n2: 30, n3: 3, n4: 2 });
  day.app.chats = day.app.chats.map((c, i) => ({ ...c, name: names[i] ?? c.name, parentId: null }));
  const m = crowded(day, 1440, 700);
  const chats = names.map((name) => m.chats.find((c) => c.name === name)!);
  const said = (c: Chat) => c.t.name.join(' ');
  expect(new Set(chats.map(said)).size).toBe(names.length);
  for (const [i, end] of [[1, 'importer'], [2, 'reproduce'], [3, 'rders'], [4, 'efunds']] as const) {
    expect([said(chats[i]!), said(chats[i]!).endsWith(end)]).toEqual([expect.anything(), true]);
    expect([short(chats[i]!), short(chats[i]!).endsWith(end)]).toEqual([expect.anything(), true]);
  }
  expect([short(chats[1]!), short(chats[2]!)]).toEqual(['Fault hunt: find it in the importer', 'Fault hunt: reproduce']); // as the card writes it
  expect([said(chats[0]!), said(chats[5]!), short(chats[5]!)]).toEqual(['Fault hunt', 'Print', 'Print']); // that one is alone with its name
});

it('red is only the last bend of the line to a chat that failed, also when he moved it, from near and from afar', () => {
  const day = crowd(9, {});
  day.app.chats = day.app.chats.map((c) => ({ ...c, parentId: null, ...(c.id === 'n2' && { state: 'crashed' as const }) }));
  const m = crowded(day, 1440, 700);
  const c = m.byId.get('n2') as Chat;
  const red = () => drawn(m).lines.filter((l) => l.colour === 'failed').flatMap((l) => l.points.map(([, y]) => Math.abs(y - c.y * m.k - m.ty)));
  for (const places of [{}, { n2: { x: 0, y: 900 } }] as Places[]) {
    put(m, day, places);
    for (const names of [false, true]) {
      if (names) fit(m);
      rest(m);
      byHand(m);
      m.ty = 350 - c.y * m.k;
      const far = red();
      expect([names, c.away, far.length > 0, Math.max(...far) <= 24 / Math.min(1, m.k)]).toEqual([names, !!places.n2, true, true]);
      [m.all, m.auto] = [null, true];
      rest(m);
    }
  }
});

it('the line of a talk answers from one card to the other, and not at all when neither card stands there', () => {
  const day = crowd(25, {});
  const like = day.app.messages[0]!;
  day.app.messages = [...day.app.messages, ...[['n1', 'n3'], ['n5', 'n22'], ['n9', 'n18'], ['n0', 'n24']].map(([from, to], i) => ({ ...like, id: `t${i}`, from: from!, to: to!, at: new Date(NOW - (i + 1) * 60_000).toISOString() }))];
  let [answered, away] = [0, 0];
  for (const h of [900, 520]) {
    const m = crowded(day, 1440, h);
    drawn(m);
    for (const { t } of known(m).now!.lines) {
      const line = known(m).lines.get(t.key);
      if (!line) continue;
      if (Math.max(t.a.inside, t.b.inside) < 0.5) {
        away++;
        expect([t.key, m.hits.some(([id]) => id === t.key)]).toEqual([t.key, false]);
        continue;
      }
      // What lies over the line answers for itself.
      const { way } = line;
      const free = way.flatMap((s) => Array.from({ length: 60 }, (_, i) => at(s, i / 60) as [number, number])).filter(([x, y]) => [way[0]!.slice(0, 2), way.at(-1)!.slice(6)].every(([a, b]) => Math.hypot(x - a!, y - b!) > 12));
      expect([t.key, free.filter(([x, y]) => pressed(m, x, y) === undefined)]).toEqual([t.key, []]);
      answered += free.length;
    }
  }
  expect([answered > 300, away > 1]).toEqual([true, true]);
});

it('where the line of a talk runs behind the card of another chat, all of that card is the card: its words and where its buttons stand', () => {
  const day = crowd(9, { n2: 5 });
  day.app.chats = day.app.chats.map((c) => ({ ...c, agents: [] }));
  day.app.messages = [{ ...day.app.messages[0]!, id: 't', from: 'n0', to: 'n8' }];
  {
    const m = crowded(day, 1440, 900);
    drawn(m);
    const [a, b, c] = ['n0', 'n8', 'n2'].map((id) => m.byId.get(id) as Chat) as [Chat, Chat, Chat];
    // Nothing goes around it here: the two stand at both sides of the window, it is laid on the middle of their line, all others are away.
    for (const q of m.chats) q.x -= 9000;
    for (const [q, x] of [[a, 260], [c, 720], [b, 1180]] as const) [q.x, q.y] = [(x - m.tx) / m.k, (450 - m.ty) / m.k];
    drawnAs(m);
    const [H, h] = [half(m), c.h! / 2];
    const behind = m.hits.filter(([id, x, y, w, high]) => id === 'n0|n8' && x < c.x + H && x + w > c.x - H && y < c.y + h && y + high > c.y - h);
    const points = Array.from({ length: 41 * 41 }, (_, i) => [c.x - H + 1 + ((i % 41) / 40) * (2 * H - 2), c.y - h + 1 + (Math.floor(i / 41) / 40) * (2 * h - 2)] as const);
    expect([behind.length > 0, [...new Set(points.map(([x, y]) => pressed(m, x, y)))]]).toEqual([true, ['n2']]);
  }
});

it('what a chat has alone of its line begins where it leaves the trunk, also when the line bends once more before its card, and nobody else has a piece of it', () => {
  const r = random(33);
  const bad: string[] = [];
  let [bends, longer] = [0, 0];
  // In the last one a line goes so little down that nothing stands between two of its bends.
  for (let n = 0; n <= 403; n++) {
    const { m } = invented(r, n);
    if (n >= 240 && n < 403) continue;
    drawn(m);
    const trace = (way: readonly Curve[]) => way.flatMap((s) => {
      const steps = Math.ceil(Math.hypot(s[6] - s[0], s[7] - s[1]) / 2) + 1;
      return Array.from({ length: steps }, (_, i) => at(s, i / steps));
    });
    const led = m.chats.filter((c) => c.parent || c.his);
    const lines = new Map(led.map((c) => [c, trace(leadCurves(m, c))]));
    const talks = [...m.talks.values()].filter((t) => t.a.parent !== t.b && t.b.parent !== t.a).map((t) => trace(talkCurves(m, t.a, t.b)));
    for (const c of led) {
      const way = leadCurves(m, c);
      const first = way.findIndex((s) => Math.abs(s[0] - s[6]) > 0.5 && Math.abs(s[1] - s[7]) > 0.5);
      const from = ownFrom(m, c, way);
      if (first < 0) continue;
      // How many of these points, one after the other, lie on the line of another chat, or on the trunk.
      const trunk = m.him.x + m.v['him-r'][0]! + 44;
      const shared = (points: [number, number][]) => {
        let [run, most] = [0, 0];
        for (const [x, y] of points) most = Math.max(most, (run = (!c.parent && m.roots.length > 3 && Math.abs(x - trunk) < 1) || [...led.filter((q) => q !== c).map((q) => lines.get(q)!), ...talks].some((l) => l.some(([a, b]) => Math.hypot(a - x, b - y) < 2.5)) ? run + 1 : 0));
        return most;
      };
      // The last piece comes in at its card: where the line of a lead meets those of the chat itself there is nothing before it.
      if (way.length - from > 2) {
        longer++;
        if (shared(trace(way.slice(from + 1, -1))) > 12) bad.push(`${n} ${c.name}: another one has a piece of it`);
      }
      const before = way.slice(first + 1, from);
      if (before.length) bends++;
      if (before.length && shared(trace(before)) < 3) bad.push(`${n} ${c.name}: more is its own`);
    }
  }
  expect([bad.length, bad.slice(0, 8)]).toEqual([0, []]);
  expect([bends > 20, longer > 100], `${[bends, longer]}`).toEqual([true, true]);
});

it('the words of an order stand beside the part of the line that its chat has alone, also after a drop; without room there he reads them when he points at that part', () => {
  const r = random(33);
  const bad: string[] = [];
  const all = { still: [0, 0], moved: [0, 0] };
  let tight = 0;
  for (let n = 0; n < 240; n++) {
    const { m, places } = invented(r, n);
    const { words } = drawn(m);
    const count = all[Object.keys(places).length ? 'moved' : 'still'];
    for (const c of m.roots) {
      if (!c.order || !c.his || m.loud.has(c.id)) continue;
      const id = `you|${c.id}`;
      const way = leadCurves(m, c);
      const own = way.slice(ownFrom(m, c, way)).flatMap((s) => Array.from({ length: 60 }, (_, i) => at(s, i / 59) as [number, number]));
      const block = known(m).now!.blocks.find((b) => b.id.startsWith(id));
      count[block ? 0 : 1]!++;
      if (block) {
        const [x0, y0, x1, y1] = block.box;
        if (Math.min(...own.map(([x, y]) => Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(y0 - y, 0, y - y1)))) > 24) bad.push(`${n}: ${c.name}`);
      } else if (m.near > 0.9 && c.inside > 0.5) {
        const [x, y] = own[30]!;
        if (pressed(m, x, y) === id) {
          m.hov = id;
          c.askH = 60; // its buttons would lie on those words
          const says = drawnAs(m).words;
          if (!says.map((w) => w.s).join(' ').includes(c.order.text.slice(0, 20))) bad.push(`${n}: ${c.name} says nothing`);
          const [x0, y0, x1, y1] = [(c.x - half(m)) * m.k + m.tx, (c.y - c.h! / 2) * m.k + m.ty, (c.x + half(m)) * m.k + m.tx, (c.y + c.h! / 2) * m.k + m.ty];
          if (says.some((w) => w.s.startsWith(c.order!.text.slice(0, 10)) && w.x0 < x1 && w.x1 > x0 && w.y0 < y1 && w.y1 > y0)) bad.push(`${n}: ${c.name} says it under its buttons`);
          // Its card stands a little below the sentence: the small one has no room above it.
          const ty = m.ty;
          m.ty = m.top.bottom + 40 - (c.y - c.h! / 2) * m.k;
          const high = drawnAs(m).words.filter((w) => w.s.startsWith('You to ') || w.s.startsWith(c.order!.text.slice(0, 10)));
          tight += Number(high.length > 1);
          if (high.length === 1 || high.some((w) => w.y0 < m.top.bottom + 22 + 8 && w.x0 < m.top.right + 90)) bad.push(`${n}: ${c.name} says it under the sentence`);
          m.ty = ty;
          [m.hov, c.askH] = [null, 0];
        } else if (!m.byId.has(pressed(m, x, y) ?? '') && !m.talks.has(pressed(m, x, y) ?? '')) bad.push(`${n}: ${c.name} can not be pointed at`);
      }
      expect(words.length).toBeGreaterThan(0);
    }
  }
  expect(bad).toEqual([]);
  expect([all.still[0]! > 100, all.moved[0]! > 200, tight > 1], `${tight}`).toEqual([true, true, true]);
});

it('more names can be had only where an agent at work in the window has none, and they never change the size', () => {
  const many = (n: number, works: number): Day => {
    const day = crowd(n, {});
    const like = day.app.chats[4 % n]!.agents![0] ?? dayOf('stress', NOW).app.chats[1]!.agents![0]!;
    const agents = Array.from({ length: 28 }, (_, i) => ({ ...like, id: `s${i}`, callId: `s${i}`, name: `Look at file ${i}`, state: i < works ? ('working' as const) : ('done' as const), endedAt: i < works ? null : new Date(NOW - 60_000 * (30 + i)).toISOString() }));
    return { ...day, app: { ...day.app, chats: day.app.chats.map((c) => ({ ...c, agents: c.id === 'n0' ? agents : [] })) } };
  };
  const at = (n: number, works: number, w: number) => {
    const m = open(many(n, works), w, 900);
    m.unfolded = 'n0';
    settle(m);
    for (let i = 0; i < 300; i++) (layout(m), stays(m), look(m));
    return m;
  };
  expect(canName(at(4, 4, 2324))).toBe(false); // all of them have one
  for (const [n, cut] of [[4, false], [25, true]] as const) {
    const m = at(n, 28, 2324);
    rest(m);
    const names = () => drawn(m).words.filter((q) => q.s.startsWith('Look at file')).length;
    const [k, few] = [m.k, names()];
    expect([n, m.cut, canName(m)]).toEqual([n, cut, true]);
    for (const more of [true, false]) {
      moreNames(m, m.VW);
      for (let i = 0; i < 300; i++) (layout(m), stays(m), look(m));
      expect([n, m.k, m.cut, canName(m), names() > few]).toEqual([n, k, cut, true, more]);
    }
  }
});

it('in another window a view that the app chose goes back to rest once all of the map can be read there; one that he moved stays, and Fit decides for the window as it is now', () => {
  const [small, large] = [[1054, 739], [2324, 1700]] as const;
  const to = (m: Model, [w, h]: readonly [number, number]) => {
    sized(m, w, h);
    resized(m);
    rest(m);
    m.alive = false;
    drawn(m);
  };
  const day = crowd(9, { n8: 2 });
  const fresh = (d: Day, [w, h]: readonly [number, number]) => crowded(d, w, h);
  const still = fresh(day, small); // at rest all the time
  to(still, large);
  const whole = view(still);
  const pressed = (d: Day) => {
    const m = fresh(d, small);
    expect(m.cut).toBe(true);
    slideTo(m, outside(m)[0]!.edge);
    rest(m);
    return m;
  };
  const m = pressed(day);
  to(m, large);
  expect([m.cut, m.auto, outside(m), view(m)]).toEqual([false, true, [], whole]);
  // The same with a chat open at the side, and after he shut it.
  const side = fresh(day, small);
  show(side, 'n1', 500);
  rest(side);
  expect(side.back).not.toBeNull();
  to(side, large);
  unreveal(side);
  rest(side);
  expect([side.cut, view(side)]).toEqual([false, whole]);
  // Still too much for the larger window: what he pressed stays.
  const many = pressed(crowd(60, { n2: 2 }));
  const was = view(many);
  to(many, large);
  expect([many.cut, many.chosen, view(many)]).toEqual([true, true, was]);

  for (const [from, at] of [[small, large], [large, small]] as const)
    for (const by of ['Fit', 'Fit from afar'] as const) {
      const h = fresh(day, from);
      if (by === 'Fit from afar') {
        if (from === large) continue; // it is large enough
        fit(h);
        rest(h);
      }
      pan(h, 40, 30);
      const his = view(h);
      to(h, at);
      expect([by, view(h), h.auto]).toEqual([by, his, false]);
      fit(h);
      rest(h);
      expect([by, at[0], h.all !== null, h.cut, h.auto]).toEqual([by, at[0], at === small, at === small, true]);
      if (at === large) expect(view(h)).toEqual(whole);
      expect(outside(h)).toEqual([]);
    }
});

// The side open over the right of the window, on what he pressed, until all stands.
const openAt = (m: Model, id: string, side: number) => {
  m.side = side;
  show(m, id, side);
  rest(m);
  m.alive = false;
  return drawn(m);
};
it('a chat that opens at the side of a map that was whole: each card in what is left is whole or closed at a whole line, no word is cut, and only what is all in sight can be answered', () => {
  let [cards, gone, answers, kept] = [0, 0, 0, 0];
  for (const [w, h, side] of [[2324, 1189, 700], [2324, 1189, 1500], [1440, 900, 700], [1054, 739, 620]] as const)
    for (const day of [crowd(9, { n8: 2, n5: 9 }), crowd(5, { n4: 3 }), dayOf('led', NOW), dayOf('three', NOW)])
      for (const { id } of day.app.chats.slice(0, 9)) {
        const m = crowded(day, w, h);
        if (!m.byId.has(id)) continue;
        const cut = m.cut;
        const { words } = openAt(m, id, side);
        const right = w - side;
        expect([m.cut, (m.byId.get(id) as Chat).inside]).toEqual([cut, 1]);
        if (!closes(m)) {
          // All of them stand whole in it: nothing is closed.
          kept++;
          for (const c of m.chats) expect([id, c.id, (c.x - half(m)) * m.k + m.tx >= -1, (c.x + half(m)) * m.k + m.tx <= right + 1, c.shut]).toEqual([id, c.id, true, true, null]);
          continue;
        }
        const chats = new Set(m.chats.map((c) => c.id));
        const there = m.hits.filter(([q]) => chats.has(q));
        gone += m.chats.length - there.length;
        for (const [q, x, y, cw, ch] of there) {
          cards++;
          const c = m.byId.get(q) as Chat;
          const [x0, y0, x1, y1] = [x * m.k + m.tx, y * m.k + m.ty, (x + cw) * m.k + m.tx, (y + ch) * m.k + m.ty];
          const name = words.some((a) => a.s === c.t.name[0] && a.x0 > x0 - 1 && a.x1 < x1 + 1 && a.y0 > y0 && a.y1 < y1);
          expect([id, q, x0 >= 0, x1 <= right, y0 >= (x0 < m.top.right + 60 ? m.top.bottom + 20 : 0), y1 <= h - 84, name]).toEqual([id, q, true, true, true, true, true]);
        }
        expect([id, words.filter((a) => a.s !== 'You' && (a.x0 < 0 || a.x1 > right)).map((a) => a.s)]).toEqual([id, []]);
        for (const c of m.chats.filter((q) => q.asks !== null && !q.folded && q.askH)) {
          const [bx, by, high] = [(c.x - half(m)) * m.k + m.tx + 20, (c.y + c.askY) * m.k + m.ty, c.askH * m.k];
          const ok = canAnswer(m, c, bx, by, bx + 2 * half(m) * m.k - 40, by + high, side);
          if (ok) expect([c.id, c.inside, c.shut, isWhole(m, c) || by >= m.top.bottom + 20, by + high <= h - 92]).toEqual([c.id, 1, null, true, true]);
          answers += Number(ok);
        }
        // Shut again it is the map that it was.
        m.side = 0;
        unreveal(m);
        rest(m);
        m.alive = false;
        drawn(m);
        expect([id, m.chats.every((c) => (c.inside === 1 && !c.shut) || m.cut)]).toEqual([id, true]);
      }
  expect([cards > 100, gone > 50, answers > 5, kept > 1], `${[cards, gone, answers, kept]}`).toEqual([true, true, true, true]);
});

it('after a drop, Undo and "Tidy up" the map ends at the edge as before; while he holds the card, and once he moved the map himself, he sees that it goes on', () => {
  let [views, shut] = [0, 0];
  const open = (m: Model) => (drawn(m), m.chats.every((c) => c.inside === 1 && !c.shut));
  const ended = (m: Model) => {
    m.alive = false;
    drawn(m);
    views++;
    shut += m.chats.filter((c) => c.shut || c.inside < 1).length;
    expect([rests(m), edgeFaults(m)]).toEqual([true, []]);
    for (const [id, , y, , ch] of m.hits.filter(([q]) => /^n\d+$/.test(q))) expect([id, y * m.k + m.ty >= m.top.bottom + 20, (y + ch) * m.k + m.ty <= m.VH - 84]).toEqual([id, true, true]);
  };
  for (const [w, h] of [[1440, 900], [1054, 739]] as const)
    for (const [day, id] of [[crowd(9, { n8: 2, n5: 9 }), 'n8'], [crowd(25, { n19: 9, n2: 3 }), 'n19']] as const) {
      const m = crowded(day, w, h);
      expect(m.cut).toBe(true);
      const hold = (x: number, y: number) => {
        grab(m, id);
        const c = m.byId.get(id) as Chat;
        carry(m, m.held!, { x, y }, { x: c.x + x, y: c.y + y });
        rest(m);
        m.alive = false;
        expect(open(m)).toBe(true);
      };
      hold(60, -240);
      const act = dropped(m, m.held!);
      release(m);
      put(m, day, kept(act));
      ended(m);
      put(m, day, {}); // Undo
      ended(m);
      put(m, day, kept(act));
      stay(m, w); // "Tidy up"
      put(m, day, {});
      ended(m);
      hold(0, 90); // and Escape puts it back
      release(m);
      rest(m);
      ended(m);
      hold(0, 90);
      pan(m, 0, 12);
      release(m);
      rest(m);
      m.alive = false;
      expect([rests(m), open(m)]).toEqual([false, true]);
    }
  expect([views, shut > 20]).toEqual([16, true]);
});

it('a card that is closed at the upper edge opens just above its first whole line, and is not empty there', () => {
  let [shut, ends] = [0, 0];
  const high1: string[] = [];
  for (const [w, h] of [[1440, 900], [2324, 1189]] as const)
    for (const day of [crowd(9, { n8: 2, n5: 9 }), crowd(25, { n19: 9, n2: 3 }), dayOf('stress', NOW), invented(random(5), 0, WINDOWS, 'ghijkl').day]) {
      const m = crowded(day, w, h);
      if (!m.cut) continue;
      const ty = m.ty;
      [m.auto, m.chosen] = [false, true];
      for (let by = -300; by <= 300; by += 14) {
        m.ty = ty + by;
        m.alive = false;
        const { words } = drawn(m);
        for (const c of m.chats) {
          const [, x, y, wide, high] = m.hits.find(([id]) => id === c.id) ?? [];
          if (x === undefined || c.inside < 1 || y! <= c.y - c.h! / 2 + 0.5) continue;
          shut++;
          const [x0, y0, x1, y1] = [x * m.k + m.tx, y! * m.k + m.ty, (x + wide!) * m.k + m.tx, (y! + high!) * m.k + m.ty];
          const first = Math.min(...words.filter((q) => q.x0 > x0 && q.x1 < x1 && q.y0 > y0 && q.y1 < y1).map((q) => q.y0));
          const gap = (first - y0) / (m.k * m.Z);
          expect([c.id, by, gap > 9, gap < 24, y0 >= m.top.bottom + 21.5], `${gap}`).toEqual([c.id, by, true, true, true]);
          // No line begins or ends beside it higher than that, or hangs in the air above it.
          const ways = [...m.chats.filter((q) => (q.parent ?? c) === c || q === c).filter((q) => q.parent || q.his).map((q) => leadCurves(m, q)), ...[...m.talks.values()].filter((t) => t.a === c || t.b === c).map((t) => talkCurves(m, t.a, t.b)), ...c.agents.map((a) => [agentCurve(m, a)])];
          for (const [ex, ey] of ways.flatMap((l) => [l[0]!.slice(0, 2), l.at(-1)!.slice(6)]) as [number, number][]) if (Math.abs(ex - c.x) <= half(m) + 1 && Math.abs(ey - c.y) <= c.h! / 2 + 1) (ends++, ey < y! - 0.5 && high1.push(`${c.id} ${by} ${Math.round(y! - ey)} ${Math.round(ex - c.x)}`));
        }
      }
    }
  expect([high1.length, high1.slice(0, 12)]).toEqual([0, []]);
  expect([shut > 20, ends > 40], `${[shut, ends]}`).toEqual([true, true]);
});

/* ---------- the words on the lines ---------- */

// Chats a, b, … of his, the others led by the second one; who said what to whom, and how many minutes ago.
type Said = [from: string, to: string, min: number, text: string, asks?: 'waits'];
const spoken = (his: string, led: string, said: readonly Said[]): Day => {
  const day = dayOf('three', NOW);
  const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
  const chats = [...his, ...led].map((id, i) => {
    const waits = said.find((x) => x[0] === id && x[4]);
    return { ...day.app.chats[0]!, id, name: `Work on ${id}`, parentId: led.includes(id) ? his[1]! : null, agents: [], state: waits ? ('waiting_for_chat' as const) : ('idle' as const), waitingFor: waits?.[1] ?? null, lastTurnAt: at(3 + i), createdAt: at(200 - i) };
  });
  const messages = said.map(([from, to, min, text, asks], i): Message => ({ id: `m${i}`, from, to, kind: from === 'user' ? 'user' : asks ? 'ask' : 'tell', text, replyTo: null, status: 'delivered', reason: null, at: at(min) })).sort((x, y) => (x.at < y.at ? -1 : 1));
  return { ...day, app: { ...day.app, tasks: [], chats, messages }, transcripts: {} };
};
const faults = (d: Omit<ReturnType<typeof drawnAs>, 'dots' | 'edges' | 'signs' | 'small'>): string[] => [
  ...d.covered.map((s) => `${s} under a card`),
  ...twice(d.words),
  ...d.lines.flatMap((l) => d.words.filter((w) => w.s !== 'You' && l.points.some(([x, y]) => x > w.x0 && x < w.x1 && y > w.y0 + 1 && y < w.y1 - 1)).map((w) => `${w.s} on a line`)),
];
const TOLD = ['The basket keeps its lines now', 'Which tax counts for a gift card?', 'Two prices were rounded twice, both mended', 'Take the shorter form of the title on the small screen, please', 'Good'];
const random = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const placesNow = (m: Model) => new Map(m.lettering!.places);

// The n-th invented map: talks, in every second one placed cards, in three windows.
function invented(r: () => number, n: number, sizes: readonly (readonly [number, number])[] = SIZES, more = ''): { m: Model; day: Day; all: string[]; his: string; led: string; said: Said[]; places: Places } {
  const some = <T,>(all: readonly T[] | string) => all[Math.floor(r() * all.length)] as T;
  const [his, led] = [r() < 0.3 ? 'abf' : 'ab', `${'dsprv'.slice(0, 1 + Math.floor(r() * 4))}${more}`];
  const all = [...his, ...led];
  const said: Said[] = [['user', 'a', 50, TOLD[0]!], ['user', 'b', 40, TOLD[3]!]];
  for (let i = 2 + Math.floor(r() * 6); i > 0; i--) {
    const [p, q] = [some<string>(all), some<string>(all)];
    if (p !== q) said.push([p, q, Math.ceil(r() * (r() < 0.5 ? 4 : 200)), some(TOLD)]);
  }
  const day = spoken(his, led, said);
  const [w, h] = sizes[n % 3]!;
  const m = open(day, w, h);
  const places: Places = n % 2 ? Object.fromEntries(all.filter(() => r() < 0.35).map((id) => [id, { x: Math.round(r() * 1500 - 300), y: Math.round(r() * 1200 - 600) }])) : {};
  if (n % 2) put(m, day, places);
  settle(m);
  return { m, day, all, his, led, said, places };
}

it('invented maps with talks and placed cards, in three windows: no words lie on words, on a card or on a line, and none change their place when he moves the map or zooms', () => {
  const r = random(7);
  const bad: string[] = [];
  let shown = 0;
  for (let n = 0; n < 120; n++) {
    const { m } = invented(r, n);
    const look = (what: string) => bad.push(...faults(drawn(m)).map((s) => `${n} ${what}: ${s}`));
    look('it opens');
    const was = placesNow(m);
    shown += was.size;
    byHand(m);
    const [k, tx, ty] = [m.k, m.tx, m.ty];
    for (const [x, y, zoom] of [[-300, 40, 1], [200, -200, 1.2], [90, 10, 1.5]] as const) {
      [m.k, m.tx, m.ty] = [k * zoom, tx + x, ty + y];
      look('moved');
      if (k >= 0.86) expect([n, placesNow(m)]).toEqual([n, was]);
    }
  }
  expect(bad).toEqual([]);
  expect(shown).toBeGreaterThan(400);
});

// Only how many messages, beside a line: it names nobody, so more than one line there is one too many.
const nobodys = (m: Model): string[] =>
  m.lettering!.now!.blocks.filter((b) => b.id.endsWith(':by') && !b.whole).flatMap((b) => {
    const by = [...m.lettering!.lines.values()].filter((l) => meets(l, b.box, 15.5)).map((l) => l.id);
    return by.length > 1 ? [`${b.id} ${b.rows[0]!.s} beside ${by.join(' and ')}`] : [];
  });

it('only how many messages, without a name, stands where its line runs alone, also when another line comes there later', () => {
  const r = random(21);
  const [first, later]: string[][] = [[], []];
  let counts = 0;
  for (let n = 0; n < 300; n++) {
    const { m, all, his, led, said, places } = invented(r, n);
    drawn(m);
    first!.push(...nobodys(m).map((s) => `${n}: ${s}`));
    const was = m.lettering!.now!.blocks.filter((b) => b.id.endsWith(':by') && !b.whole).length;
    counts += was;
    if (!was) continue;
    for (let i = 0; i < 3; i++) {
      const [p, q] = [all[Math.floor(r() * all.length)]!, all[Math.floor(r() * all.length)]!];
      if (p !== q) said.push([p, q, 190 - i, TOLD[4]!]);
    }
    const next = spoken(his, led, said);
    sync(m, { app: next.app, transcripts: {}, project: 'shop', arranged: arrangedWith(next, places) }, NOW);
    rest(m);
    drawn(m);
    later!.push(...nobodys(m).map((s) => `${n}: ${s}`));
  }
  expect(counts).toBeGreaterThan(10);
  expect({ first, later }).toEqual({ first: [], later: [] });
});

it('words along the line of a lead always say when: else an answer below a newer order reads as the answer to it', () => {
  const r = random(33);
  const without: string[] = [];
  let titles = 0;
  for (let n = 0; n < 160; n++) {
    const { m } = invented(r, n);
    drawn(m);
    for (const b of m.lettering!.now!.blocks) {
      if (!/:(up|dn)$/.test(b.id) || b.id.includes('|') || !b.whole) continue;
      titles++;
      if (!/, (\d+:\d\d|.*ago|now|not answered)/.test(b.rows.map((q) => q.s).join(' '))) without.push(`${n}: ${b.rows.map((q) => q.s).join(' / ')}`);
    }
  }
  expect(titles).toBeGreaterThan(40);
  expect(without).toEqual([]);
});

const pressed = (m: Model, x: number, y: number) => m.hits.findLast(([, hx, hy, w, h]) => x >= hx && x <= hx + w && y >= hy && y <= hy + h)?.[0];
const middle = (s: Curve) => at(s, 0.5) as [number, number];
// Talks whose line is in the window but which he can not read: neither there nor by pointing. And presses where nothing is drawn.
const mute = (m: Model): string[] => {
  const { words } = drawn(m);
  const inside = (x: number, y: number) => [x * m.k + m.tx, y * m.k + m.ty].every((v, i) => v > 30 && v < (i ? m.VH : m.VW) - 30);
  const reads = (all: Word[], t: Talk) => all.map((w) => w.s).join(' ').includes(latest(t)!.text);
  const at = [...known(m).now!.tips.values()].filter(({ t }) => Math.max(t.a.inside, t.b.inside) >= 0.5 && (known(m).lines.get(t.key)?.way ?? []).some((s) => inside(...middle(s))) && !reads(words, t));
  const out = known(m).now!.blocks.filter((b) => b.of !== 'you' && !words.some((w) => w.s === b.rows[0]!.s)).flatMap((b) => {
    const [x, y] = [(b.box[0] + b.box[2]) / 2, (b.box[1] + b.box[3]) / 2];
    const line = known(m).lines.get(b.of);
    return (line && meets(line, [x, y, x, y], 26)) || pressed(m, x, y) !== b.of ? [] : [`${b.of} is pressed where nothing is drawn`];
  });
  for (const { t } of at) {
    if (!m.hits.some(([id]) => id === t.key)) out.push(`${t.key} has no place to press`);
    m.hov = t.key;
    if (!reads(drawn(m).words, t)) out.push(`${t.key} says nothing when he points at it`);
    m.hov = null;
  }
  return out;
};

it('a talk whose words are not drawn, from far or at the edge of the window, is pressed at its line only and says them when he points there', () => {
  const said: Said[] = [['user', 'a', 46, TOLD[0]!], ['user', 'b', 20, TOLD[3]!], ['s', 'a', 2, 'Shelf 14 is empty, so that order has to wait'], ['d', 'a', 3, 'The new header fits on small screens'], ['p', 'b', 1, 'Crop the winter coat a little tighter at the top']];
  const out: string[] = [];
  for (const zoom of [1, 0.8, 0.7, 0.6]) {
    const m = open(spoken('ab', 'dsp', said), 1720, 980);
    drawn(m); // near first, so that their places are known
    byHand(m);
    [m.k, m.tx, m.ty] = [m.k * zoom, 860 - (860 - m.tx) * zoom, 490 - (490 - m.ty) * zoom];
    out.push(...mute(m).map((x) => `${zoom}: ${x}`));
  }
  const m = open(spoken('ab', 'dsp', said), 1720, 980);
  byHand(m);
  const b = m.byId.get('b') as Chat;
  for (const y of [45, 500, 900, 940]) {
    [m.tx, m.ty] = [500 - b.x * m.k, y - b.y * m.k];
    out.push(...mute(m).map((x) => `at ${y}: ${x}`));
  }
  expect(out).toEqual([]);
});

it('along the line of a lead the newest message stands first: an older one never without it, and pointing tells it', () => {
  const said: Said[] = [['user', 'a', 50, TOLD[0]!], ['user', 'b', 40, TOLD[3]!], ['b', 's', 3, 'Good'], ['s', 'b', 1, 'All of it is done, and the old test was wrong'], ['r', 'a', 2.2, 'Good']];
  const m = open(spoken('ab', 'dspr', said), 1440, 900);
  const words = () => drawn(m).words.map((w) => w.s).join(' ');
  const plain = words();
  m.hov = 'b|s';
  if (!plain.includes(said[3]![3])) expect(words()).toContain(said[3]![3]);
  const r = random(33);
  const alone: string[] = [];
  let both = 0;
  for (let n = 0; n < 160; n++) {
    const { m, his, led, said, places } = invented(r, n);
    // The answer to an order of the lead.
    said.push(['b', led[0]!, 1.5, TOLD[n % 5]!], [led[0]!, 'b', 1, TOLD[(n + 1 + (n % 3)) % 5]!]);
    put(m, spoken(his, led, said), places);
    drawn(m);
    const mine = m.lettering!.now!.blocks.filter((b) => /^b:(up|dn)$/.test(b.id));
    if (mine.length > 1) both++;
    const newest = mine[0] && latest(m.talks.get(mine[0].of)!)!.text.slice(0, 4);
    if (mine.some((b) => b.whole) && !mine.some((b) => b.whole && b.rows.some((q) => q.s.startsWith(newest!)))) alone.push(`${n}: ${mine.map((b) => b.rows.map((q) => q.s).join(' ')).join(' / ')}`);
  }
  expect(alone).toEqual([]);
  expect(both).toBeGreaterThan(10);
});

it('along the line of a lead a long name and the time stand whole, in two rows if one has no room; without room for the words that title stands alone, and a plain number only when the lead leads one chat', () => {
  const long: Record<string, string> = { s: 'Stock list for small shops', d: 'Page design of the shop', p: 'Photo sizes of the old shop', r: 'Return labels of the winter' };
  const seen = { two: 0, alone: 0 };
  const bad: string[] = [];
  const check = (n: number, m: Model, his: string, led: string, said: Said[], places: Places) => {
    const day = spoken(his, led, said);
    put(m, { ...day, app: { ...day.app, chats: day.app.chats.map((c) => ({ ...c, name: long[c.id] ?? c.name })) } }, places);
    const now = () => (drawn(m), m.lettering!.now!.blocks.filter((b) => /^b:(up|dn)$/.test(b.id)).map((b) => ({ ...b, all: b.rows.map((q) => q.s).join(' ') })));
    const blocks = now();
    for (const b of blocks) {
      const name = short(b.who[0]!.id === 'b' ? b.who[1]! : b.who[0]!);
      const title = [`to ${name}, `, `from ${name}, `].find((t) => b.all.startsWith(t));
      const number = /^\d+ messages?, /.test(b.all);
      if (!number && (!title || !/^(\d+:\d\d|now|not answered)/.test(b.all.slice(title.length)))) bad.push(`${n}: ${b.all}`);
      else if (!number && !b.whole) seen.alone++;
      if (number && led.length > 1) bad.push(`${n}: ${b.all}, and nobody knows with whom`);
      if (title && !b.rows[0]!.s.startsWith(title.trim())) seen.two++;
      if (b.whole === (number || b.rows.every((q) => q.colour === 'ink3'))) bad.push(`${n}: ${b.all} counts as the words themselves: ${b.whole}`);
    }
    m.now += 1; // something else is drawn: what stands there stays
    if (now().map((b) => b.all).join() !== blocks.map((b) => b.all).join()) bad.push(`${n}: ${blocks.map((b) => b.all)} became ${now().map((b) => b.all)}`);
  };
  const r = random(12);
  for (let n = 0; n < 160; n++) {
    const { m, his, led, said, places } = invented(r, n);
    check(n, m, his, led, [...said, ['b', led[0]!, 158, TOLD[n % 5]!], [led[0]!, 'b', 1, TOLD[(n + 1) % 5]!]], places);
  }
  // Leads one chat: there both the title and the number may stand, and it is the title.
  const one: Said[] = [['user', 'a', 50, TOLD[0]!], ['user', 'b', 40, TOLD[3]!], ['d', 'a', 4, TOLD[0]!], ['b', 'd', 158, TOLD[1]!], ['d', 'b', 1, TOLD[2]!]];
  check(-1, open(spoken('ab', 'd', one), 1440, 900), 'ab', 'd', one, { b: { x: 939, y: -248 } });
  expect(bad).toEqual([]);
  expect(seen.two).toBeGreaterThan(0);
  expect(seen.alone).toBeGreaterThan(0);
});

it('on the line of a lead whose agents are folded stands what was said where that has room, and not only how many messages', () => {
  const m = open(dayOf('four', NOW), 2102, 1400);
  drawn(m);
  const along = [...m.sayings.values()].map((q) => q.block).filter((b) => /^l\d:up$/.test(b.id));
  expect(m.chats.filter((c) => c.led.length && c.open < 0.5).length).toBe(3);
  expect(along.map((b) => [b.id, b.whole])).toEqual([['l0:up', true], ['l1:up', true], ['l2:up', true], ['l3:up', true]]);
});

it('words along the line of a lead keep clear of its agents, 24 from their names and dots: else they read as words of one of them', () => {
  const r = random(31);
  const near: string[] = [];
  const stood = { words: 0, title: 0 };
  for (let n = 0; n < 160; n++) {
    const { m, his, led, said, places } = invented(r, n);
    const day = spoken(his, led, [...said, ['b', led[0]!, 30, TOLD[n % 5]!], [led[0]!, 'b', 2, TOLD[(n + 1) % 5]!]]);
    const like = dayOf('stress', NOW).app.chats.flatMap((c) => c.agents ?? [])[0]!;
    const agents = (id: string) => Array.from({ length: [2, 5, 9, 16, 30][n % 5]! }, (_, i) => ({ ...like, id: `${id}w${i}`, name: `Agent ${i} reads the list`, state: 'working' as const, endedAt: null }));
    // The lead has them; or another one, and so those of the lead are folded.
    put(m, { ...day, app: { ...day.app, chats: day.app.chats.map((c) => ({ ...c, agents: c.id === 'b' ? agents('b') : c.id === 'a' && n % 3 === 0 ? [...agents('a'), ...agents('a2')] : [] })) } }, n % 2 ? places : {});
    if (n % 4 > 1) byHand(m);
    const { words } = drawn(m);
    const [k, tx, ty] = [m.k, m.tx, m.ty];
    const names = words.filter((w) => /^Agent \d+|reads the list$/.test(w.s)).map((w) => [w.s, w.x0, w.y0, w.x1, w.y1] as const);
    const dots = m.agents.filter((a) => a.app > 0.5 && a.hp !== undefined && !a.listed && a.chat.inside > 0.5).map((a) => [`dot of ${a.id}`, a.gx * k + tx - 3 * k, a.gy * k + ty - 3 * k, a.gx * k + tx + 3 * k, a.gy * k + ty + 3 * k] as const);
    for (const { block: b } of m.sayings.values()) {
      if (!/^b:(up|dn)$/.test(b.id)) continue;
      stood[b.whole ? 'words' : 'title']++;
      const box = [b.box[0] * k + tx, b.box[1] * k + ty, b.box[2] * k + tx, b.box[3] * k + ty] as const;
      for (const [s, x0, y0, x1, y1] of [...names, ...dots]) if (x0 < box[2] + 23 * k && x1 > box[0] - 23 * k && y0 < box[3] + 23 * k && y1 > box[1] - 23 * k) near.push(`${n}: "${b.rows.map((q) => q.s).join(' ')}" and ${s}`);
    }
  }
  expect(near).toEqual([]);
  expect([stood.words > 20, stood.title > 0]).toEqual([true, true]);
});

// Only what is wrong with the words on its lines: what he holds lies over cards, and lines go on behind them.
const ofLines = (m: Model, d: ReturnType<typeof drawnAs>): string[] => {
  const own = new Set([...m.sayings.values()].flatMap(({ block }) => block.rows.map((q) => q.s)));
  return faults({ ...d, words: d.words.filter((w) => own.has(w.s)), covered: d.covered.filter((w) => own.has(w)) });
};
// Pictures of the map while something goes on: what is wrong in each.
const film = (m: Model, frames: number): string[][] =>
  Array.from({ length: frames }, () => {
    m.dt = 1 / 60;
    layout(m);
    return ofLines(m, drawnAs(m));
  });
const TALKS: Said[] = [['user', 'a', 46, TOLD[0]!], ['user', 'b', 20, TOLD[3]!], ['s', 'a', 13, 'Shelf 14 is empty, so that order has to wait'], ['d', 'a', 42, 'The new header fits on small screens'], ['d', 'p', 300, 'Crop the winter coat a little tighter at the top']];
const theWords = (m: Model, text: string) => m.lettering!.now!.blocks.find((b) => b.whole && text.startsWith(b.rows[0]!.s))?.box;

it('a line that comes from a chat outside says from whom and when where one sees it, if its words have no place in sight; by hand nothing is added', () => {
  const r = random(23);
  let [mute, titles] = [0, 0];
  const bad: string[] = [];
  for (let n = 0; n < 160; n++) {
    const { m } = invented(r, n, WINDOWS, n % 3 === 0 ? 'ghijkl' : '');
    m.auto = true;
    settle(m);
    const d = drawn(m);
    if (!closes(m)) continue;
    bad.push(...edgeFaults(m).map((s) => `${n}: ${s}`));
    const seen = (w: Word) => w.y0 > m.top.bottom + 12 && w.y1 < m.VH - 86;
    for (const { t, lead } of m.lettering!.now!.lines) {
      const out = [t.a, t.b].filter((c) => c.inside < 0.5);
      if (out.length !== 1 || (lead && !t.now)) continue;
      const its = [...m.sayings.values()].filter(({ block: b }) => b.of === t.key && b.rows.every((q) => d.words.some((w) => w.s === q.s && seen(w) && w.y0 > b.box[1] * m.k + m.ty && w.y1 < b.box[3] * m.k + m.ty)));
      const title = its.find(({ block: b }) => b.id === `${t.key}:edge`)?.block;
      if (title) {
        titles++;
        const last = latest(t)!;
        if (!title.rows.map((q) => q.s).join(' ').startsWith(`${last.from === out[0] ? 'from' : 'to'} ${short(out[0]!)}, `) || its.length > 1 || title.whole) bad.push(`${n}: ${its.map(({ block: b }) => b.rows.map((q) => q.s).join(' '))}`);
      } else if (!its.length) mute++;
    }
    byHand(m);
    drawn(m);
    if ([...m.sayings.keys()].some((id) => id.endsWith(':edge'))) bad.push(`${n}: by hand`);
  }
  expect(bad).toEqual([]);
  expect([titles > 3, mute < titles]).toEqual([true, true]);
});

it('after a drop the words of a talk stand beside its line as it is drawn, also when the way back is another one', () => {
  const day = spoken('ab', 'dsp', TALKS);
  for (const places of [{ s: { x: 700, y: -260 } }, { p: { x: 60, y: 260 }, d: { x: 640, y: -120 } }, { a: { x: 900, y: 500 } }] as Places[]) {
    const m = open(day, 2324, 1189);
    put(m, day, places);
    m.auto = true;
    settle(m);
    const { lines, words } = drawn(m);
    expect(faults({ lines, words, covered: [] })).toEqual([]);
    // One line has all of these words beside it: at the side at most 60 away.
    const mine = words.filter((w) => /^(Shelf 14|The new header|Crop the winter)/.test(w.s));
    expect(mine.length).toBeGreaterThan(0);
    for (const w of mine) expect([w.s, lines.some((l) => l.points.some(([x, y]) => x > w.x0 - 60 && x < w.x1 + 60 && y > w.y0 - 90 && y < w.y1 + 90))]).toEqual([w.s, true]);
  }
});

it('the line of a talk never runs through the name of an agent or the list of those that finished; of two cards that stand over each other it goes straight from edge to edge', () => {
  // On which side the names stand, where the other card was let go, from the middle of the first, and how many finished.
  for (const [wing, x, done, straight] of [['L', -680, 0, false], ['R', 680, 0, false], ['L', -300, 0, true], ['R', 300, 0, true], ['R', 300, 2, false]] as const) {
    const crewed = crew(done, { work: 2 });
    const day = { ...crewed, app: { ...crewed.app, messages: spoken('abc', '', [['a', 'c', 3, 'Good']]).app.messages } };
    const m = open(day, 2324, 1189);
    const [a, c] = ['a', 'c'].map((id) => m.byId.get(id) as Chat) as [Chat, Chat];
    for (const q of a.agents) q.side = wing;
    put(m, day, {});
    byHand(m);
    put(m, day, { ...kept(drag(m, 'c', a.x + x - c.x, a.y + 460 - c.y).act), b: { x: 0, y: -900 } });
    const { words, lines } = drawn(m);
    expect([a.listOn, words.filter((w) => /of working$/.test(w.s)).length]).toEqual([done > 0, 2]);
    const way = talkCurves(m, a, c);
    expect([wing, x, faults({ words, lines, covered: [] }), way.length === 1 && way[0]![0] === way[0]![6]]).toEqual([wing, x, [], straight]);
  }
});

it('also on a map where he moved nothing the talk of two chats goes around the names and the card of the one between them, in a large window and in a small one', () => {
  const day = spoken('amb', 'c', [['b', 'a', 3, 'Good']]);
  const agents = crew(2, { work: 2 }).app.chats.find((c) => c.id === 'a')!.agents!.map((a) => (a.state === 'working' ? { ...a, name: `Lines go around the names of all agents ${a.id.slice(-1)}` } : a));
  day.app.chats = day.app.chats.map((c) => (c.id === 'm' ? { ...c, agents, state: 'working' as const } : c));
  for (const [w, h, zoom] of [[2326, 1192, 1], [1054, 739, 1.2]] as const) {
    const m = open(day, w, h);
    const [a, q, b] = ['a', 'm', 'b'].map((id) => m.byId.get(id) as Chat) as [Chat, Chat, Chat];
    for (const x of q.agents) x.side = 'L';
    put(m, day, {});
    settle(m);
    zoomAt(m, w / 2, h / 2, zoom);
    rest(m);
    const { words, lines } = drawn(m);
    expect([b.x === a.x, b.y < q.y && q.y < a.y, q.x > a.x, words.filter((x) => x.s.startsWith('Lines go around')).length > 0]).toEqual([true, true, true, true]);
    expect([w, faults({ words, lines, covered: [] }), strays(m)]).toEqual([w, [], []]);
  }
});

// Pairs of a talk and another line that lie on each other, or side by side closer than 11, for more than 24. The line of a talk with
// one's own lead is the line of that lead.
const together = (m: Model, less = 11): string[] => {
  const led = m.chats.filter((c) => (c.parent || c.his) && c.vis > 0.3).map((c) => [c.parent ? `${c.parent.id}>${c.id}` : `you>${c.id}`, leadCurves(m, c)] as const);
  const said = [...m.talks.values()].filter((t) => t.a.parent !== t.b && t.b.parent !== t.a).map((t) => [t.key, talkCurves(m, t.a, t.b)] as const);
  const points = (way: readonly Curve[]) => way.flatMap((s) => {
    const n = Math.max(1, Math.ceil((Math.abs(s[6] - s[0]) + Math.abs(s[7] - s[1])) / 4));
    return Array.from({ length: n }, (_, i) => [...at(s, i / n), ...at(s, (i + 1) / n)] as const);
  });
  const all = [...led, ...said].map(([id, way]) => [id, points(way)] as const);
  return all.slice(led.length).flatMap(([id, mine], i) => all.slice(0, led.length + i).flatMap(([other, its]) => {
    let long = 0;
    for (const [x0, y0, x1, y1] of mine) {
      const [d, x, y] = [Math.hypot(x1 - x0, y1 - y0) || 1, (x0 + x1) / 2, (y0 + y1) / 2];
      if (its.some(([p, q, r, s]) => Math.abs((x1 - x0) * (s - q) - (y1 - y0) * (r - p)) < 0.3 * d * Math.hypot(r - p, s - q) && Math.hypot(x - (p + r) / 2, y - (q + s) / 2) < Math.max(less, 3.5))) long += d;
    }
    return long > 24 ? [`${id} on ${other}`] : [];
  }));
};

it('two talks beside each other never run on one line, nor on the line of a lead or of him, and who writes last changes none of their ways', () => {
  const day = spoken('zolrm', '', [['z', 'm', 4, 'The refund needs the rounded price'], ['r', 'o', 2, 'Which tables are moved?']]);
  const agents = crew(7, { work: 6 }).app.chats.find((c) => c.id === 'a')!.agents!;
  day.app.chats = day.app.chats.map((c) => (c.id === 'l' ? { ...c, agents, state: 'working' as const } : c)).concat('udfx'.split('').map((id) => ({ ...day.app.chats[0]!, id, name: `Work on ${id}`, parentId: 'l' })));
  for (const [w, h] of [[2324, 1189], [1440, 900]] as const)
    for (const places of [{}, { o: { x: 600, y: -380 } }] as Places[]) {
      const m = open(day, w, h);
      put(m, day, places);
      rest(m);
      drawn(m);
      const ways = () => [...m.talks.values()].map((t) => [t.key, talkCurves(m, t.a, t.b)] as const).sort((p, q) => (p[0] < q[0] ? -1 : 1));
      const was = ways();
      expect([w, Object.keys(places), together(m), strays(m)]).toEqual([w, Object.keys(places), [], []]);
      const answered = spoken('zolrm', '', [['z', 'm', 4, 'The refund needs the rounded price'], ['r', 'o', 2, 'Which tables are moved?'], ['m', 'z', 1, 'Good']]);
      put(m, { ...day, app: { ...day.app, messages: answered.app.messages } }, places);
      rest(m);
      expect(ways()).toEqual(was);
    }
});

it('after a drop the words stand where he sees them if there is room, and moving the map leaves them there', () => {
  // Two talks share the way at the right side of the first, and right of that way the window ends.
  const day = spoken('ahg', '', [['a', 'h', 6, TOLD[3]!], ['g', 'a', 2, TOLD[2]!]]);
  const m = open(day, 2324, 1189);
  rest(m);
  byHand(m);
  const { x, y } = corner(m, m.byId.get('a') as Chat);
  m.tx = m.VW - (x + 2 * half(m) + 70) * m.k;
  m.ty = 200 - y * m.k;
  put(m, day, { h: { x: x - 160, y: y + 400 }, g: { x: x - 160, y: y + 560 } });
  const read = () => drawn(m).words.map((w) => w.s);
  for (const b of (drawn(m), m.lettering!.now!.blocks.filter((q) => q.of !== 'you'))) expect(read()).toEqual(expect.arrayContaining(b.rows.map((q) => q.s)));
  expect(new Set(m.lettering!.now!.blocks.map((b) => b.of))).toEqual(new Set(['a|h', 'a|g']));
  expect(faults(drawn(m))).toEqual([]);
  const was = placesNow(m);
  m.tx -= 900;
  read();
  expect(placesNow(m)).toEqual(was);
});

it('words go while he holds a card over them, and come back when he let go elsewhere; nothing is cut, and the others stay', () => {
  const day = spoken('ab', 'dsp', TALKS);
  const m = open(day, 2324, 1189);
  rest(m);
  byHand(m);
  drawn(m);
  const was = placesNow(m);
  const box = theWords(m, 'The new header fits on small screens')!;
  const there = () => drawnAs(m).words.some((w) => w.s.startsWith('The new header'));
  expect(there()).toBe(true);
  const c = m.byId.get('a') as Chat;
  m.held = lift(m, 'a')!;
  const to = { x: (box[0] + box[2]) / 2, y: (box[1] + box[3]) / 2 };
  carry(m, m.held, { x: to.x - c.x, y: to.y - c.y }, to);
  expect(film(m, 60).slice(10).flat()).toEqual([]);
  expect(there()).toBe(false);
  carry(m, m.held, { x: 0, y: 0 }, { x: c.x, y: c.y });
  m.held = null;
  expect(film(m, 200).slice(10).flat()).toEqual([]);
  expect(there()).toBe(true);
  expect(placesNow(m)).toEqual(was);
});

it('a new message takes no place that other words have, and an open question has its words before those of others', () => {
  const m = open(spoken('ab', 'dsp', TALKS), 2324, 1189);
  rest(m);
  drawn(m);
  const was = placesNow(m);
  sync(m, { app: spoken('ab', 'dsp', [...TALKS, ['a', 's', 1, TOLD[1]!]]).app, transcripts: {}, project: 'shop' }, NOW);
  rest(m);
  expect(faults(drawn(m))).toEqual([]);
  expect(theWords(m, TOLD[1]!)).toBeDefined();
  for (const [id, place] of was) if (id !== 'a|s' && !place.form) expect([id, placesNow(m).get(id)]).toEqual([id, place]);
  // The oldest of these talks has only room for its number, unless it is a question that waits.
  const last = (waits: boolean) => {
    const all: Said[] = [['r', 'a', 1, TOLD[0]!], ['a', 'v', 1.1, TOLD[2]!], ['s', 'p', 1.2, TOLD[3]!], ['r', 'b', 1.5, TOLD[3]!], ['v', 'p', 2, TOLD[3]!], waits ? ['a', 'p', 2.5, TOLD[3]!, 'waits'] : ['a', 'p', 2.5, TOLD[3]!]];
    const q = open(spoken('ab', 'dsprv', all), 2324, 1189);
    drawn(q);
    return q.lettering!.places.get('a|p')?.form;
  };
  expect([last(false), last(true)]).toEqual([2, 0]);
});

it('a talk whose words have no place, or only their number, says them in a small card when he points at its line', () => {
  const m = open(spoken('ab', 'dsprv', [['d', 'a', 2, TOLD[0]!], ['s', 'a', 3, TOLD[1]!], ['p', 'a', 4, TOLD[2]!], ['r', 'a', 1, TOLD[3]!], ['v', 'a', 2.5, 'Leave the old labels as they are']]), 1440, 900);
  drawn(m);
  const { tips, blocks } = m.lettering!.now!;
  const mute = [...tips.values()].filter(({ t }) => !blocks.some((b) => b.of === t.key && b.whole));
  expect(mute.length).toBeGreaterThan(0);
  for (const { t, last } of mute) {
    expect(m.hits.some(([id]) => id === t.key)).toBe(true);
    m.hov = t.key;
    const words = drawn(m).words.map((w) => w.s);
    expect(words).toContain(`${short(last.from)} to ${short(last.to)}`);
    expect(words.join(' ')).toContain(last.text);
  }
  m.hov = null;
  expect(drawn(m).words.some((w) => / to Work on a/.test(w.s))).toBe(false);
});

it('among many chats pointing at one shows its old talks, and no other words change their place for it', () => {
  const r = random(3);
  const ids = 'dsprvghi';
  const said: Said[] = Array.from({ length: 14 }, (_, i) => ['ab'[i % 2]!, ids[Math.floor(r() * 8)]!, i < 5 ? 2 + i / 10 : 60 + i, TOLD[i % 5]!]);
  const m = open(spoken('ab', ids, said), 2324, 1189);
  rest(m);
  byHand(m);
  drawn(m);
  const was = placesNow(m);
  let more = 0;
  for (const c of m.chats) {
    m.hov = c.id;
    expect([c.id, faults(drawn(m))]).toEqual([c.id, []]);
    more = Math.max(more, m.lettering!.now!.lines.filter((l) => l.passing).length);
    m.hov = null;
    drawn(m);
    for (const [id, place] of was) expect([c.id, id, m.lettering!.places.get(id)]).toEqual([c.id, id, place]);
  }
  expect(more).toBeGreaterThan(0);
});

/* ---------- those words where the map ends in its window ---------- */

const WINDOWS = [[1440, 900], [2324, 1189], [1440, 520]] as const;
// Words of talks and orders that are cut, that lie under a band or on him, and talks that nobody can tell who speaks in.
const edgeFaults = (m: Model): string[] => {
  const d = drawn(m);
  const out = ofLines(m, d);
  const R = Math.max(18 * m.k, 17);
  const you = seat(m);
  for (const { block: b } of m.sayings.values()) {
    const seen = b.rows.filter((q) => d.words.some((w) => w.s === q.s && Math.abs(w.y1 - (b.box[1] + q.y) * m.k - m.ty) < 3 && w.x0 < b.box[2] * m.k + m.tx + 200 && w.x1 > b.box[0] * m.k + m.tx - 2));
    if (seen.length && seen.length < b.rows.length) out.push(`${b.id}: only a part of "${b.rows.map((q) => q.s).join(' ')}"`);
    if (!seen.length || b.who.length < 2) continue;
    const [c, q] = b.who as [Chat, Chat];
    if (Math.max(c.inside, q.inside) < 0.5) out.push(`${b.id}: both are outside`);
    const lost = [c, q].find((x) => x.inside < 0.5);
    if (lost && b.whole && !b.id.endsWith(':all') && !b.rows.some((x) => x.s.includes(short(lost)))) out.push(`${b.id}: does not name ${short(lost)}`);
  }
  if (closes(m))
    for (const w of d.words) {
      if (w.s === 'You' || /chats?$/.test(w.s)) continue;
      if (w.y0 < m.top.bottom + 12 || w.y1 > m.VH - 86) out.push(`${w.s} under a band`);
      if (you && w.x0 < you.x * m.k + m.tx + R - 1 && w.x1 > you.x * m.k + m.tx - R && w.y0 < you.y * m.k + m.ty + R - 1 && w.y1 > you.y * m.k + m.ty - R + 1) out.push(`${w.s} on him`);
    }
  return out;
};

// The part of his line that this chat has alone; and which of these points are drawn, and in what the side leaves free.
const alone = (m: Model, c: Chat) => {
  const way = leadCurves(m, c);
  return way.slice(ownFrom(m, c, way)).flatMap((s) => Array.from({ length: 60 }, (_, i) => at(s, i / 59) as [number, number]));
};
const inView = (m: Model, d: ReturnType<typeof drawnAs>, side: number, points: readonly (readonly [number, number])[]) =>
  points
    .map(([x, y]) => [x * m.k + m.tx, y * m.k + m.ty] as const)
    .filter(([x, y]) => x > 0 && x < m.VW - side && y > 0 && y < m.VH && d.lines.some((l) => l.points.some(([px, py]) => Math.abs(px - x) < 14 && Math.abs(py - y) < 14)));
it('words stand only beside a part of their line that is drawn and in sight, and the open side counts as outside', () => {
  const r = random(23);
  const bad: string[] = [];
  let [seen, opened] = [0, 0];
  for (let n = 0; n < 90; n++) {
    const { m } = invented(r, n, WINDOWS, n % 3 === 0 ? 'ghijkl' : '');
    const side = Math.round(m.VW * 0.45);
    for (const c of m.chats.filter((_, i) => i % 4 === n % 4)) {
      m.auto = true;
      m.back = null;
      settle(m);
      const d = openAt(m, c.id, side);
      opened++;
      for (const { block: b } of m.sayings.values()) {
        const [x0, y0, x1, y1] = [b.box[0] * m.k + m.tx, b.box[1] * m.k + m.ty, b.box[2] * m.k + m.tx, b.box[3] * m.k + m.ty];
        if (!b.rows.some((q) => d.words.some((w) => w.s === q.s && w.y0 > y0 - 5 && w.y1 < y1 + 5 && w.x0 > x0 - 40 && w.x1 < x1 + 40))) continue;
        seen++;
        const near = 62 * m.k;
        const points = b.of === 'you' ? alone(m, b.who[0]!) : Array.from({ length: 201 }, (_, i) => pointAt(known(m).lines.get(b.of)!, i / 200));
        const drawnBeside = inView(m, d, side, points).some(([x, y]) => x > x0 - near && x < x1 + near && y > y0 - near && y < y1 + near);
        if (!drawnBeside || x1 > m.VW - side) bad.push(`${n} ${c.id} ${b.id}: ${b.rows.map((q) => q.s).join(' ')}`);
      }
    }
  }
  expect([bad.length, bad.slice(0, 8)]).toEqual([0, []]);
  expect([seen > 200, opened > 100], `${[seen, opened]}`).toEqual([true, true]);
});
it('an order without words is said beside the part of the line that its chat has alone, where that is drawn and in sight, else nowhere, and never under the open side', () => {
  const r = random(33);
  const bad: string[] = [];
  let [told, silent] = [0, 0];
  for (let n = 0; n < 240; n++) {
    const { m } = invented(r, n);
    const hidden = (c: Chat) => !!c.order && !!c.his && !m.loud.has(c.id) && !known(m).now!.blocks.some((b) => b.id.startsWith(`you|${c.id}`));
    drawn(m);
    if (!m.roots.some(hidden)) continue;
    const side = Math.round(m.VW * 0.45);
    for (const c of m.chats) {
      const d = openAt(m, c.id, side);
      for (const q of m.roots.filter(hidden)) {
        const id = `you|${q.id}`;
        const points = inView(m, d, side, alone(m, q));
        const there = points.length > 0 && q.inside === 1;
        m.hov = id;
        const says = drawnAs(m).words.filter((w) => w.s === `You to ${short(q)}`);
        m.hov = null;
        if (there) told++;
        else silent++;
        if (says.some((w) => w.x1 > m.VW - side)) bad.push(`${n} ${c.id} ${id}: under the side`);
        if (!points.length && (says.length || m.hits.some(([h]) => h === id))) bad.push(`${n} ${c.id} ${id}: its line is not there`);
        if (there && (says.length !== 1 || !points.some(([x, y]) => x > says[0]!.x0 - 420 && x < says[0]!.x1 + 420 && Math.abs(y - says[0]!.y0) < 220))) bad.push(`${n} ${c.id} ${id}: not said there`);
      }
    }
  }
  expect([bad.length, bad.slice(0, 8)]).toEqual([0, []]);
  expect([told > 5, silent > 2], `${[told, silent]}`).toEqual([true, true]);
});

it('invented maps that are cut by their window: words stand whole between the bands and on nothing, name who is outside, and keep their place when he moves the map', () => {
  const r = random(17);
  const bad: string[] = [];
  let [cut, named] = [0, 0];
  for (let n = 0; n < 180; n++) {
    const { m } = invented(r, n, WINDOWS, n % 3 === 0 ? 'ghijkl' : '');
    m.auto = true;
    settle(m);
    bad.push(...edgeFaults(m).map((s) => `${n} ${m.VW}x${m.VH} it opens: ${s}`));
    if (closes(m)) cut++;
    named += [...m.sayings.values()].filter(({ block }) => block.who.length > 1 && block.who.filter((c) => c.inside < 0.5).length === 1).length;
    const was = placesNow(m);
    const same = m.hisY === null && m.chats.every((c) => !c.shut); // else his lines, or those to a card at the edge, go back to their places
    byHand(m);
    const [tx, ty] = [m.tx, m.ty];
    for (const [x, y] of [[0, 0], [-300, 60], [140, -220], [0, 260]] as const) {
      [m.tx, m.ty] = [tx + x, ty + y];
      bad.push(...ofLines(m, drawn(m)).map((s) => `${n} ${m.VW}x${m.VH} moved: ${s}`));
      if (same) expect([n, placesNow(m)]).toEqual([n, was]);
    }
  }
  expect(bad).toEqual([]);
  expect(cut).toBeGreaterThan(30);
  expect(named).toBeGreaterThan(10);
});

it('near the limit of what can be read a map opens in one way only, whether the buttons of a question are measured before, while it opens or later: its letters can be read', () => {
  const busy = dayOf('stress', NOW).app.chats[1]!.agents!;
  const over = crew(3).app.chats.find((c) => c.id === 'a')!.agents!;
  const bad: string[] = [];
  const all = { cut: 0, whole: 0 };
  for (let n = 5; n < 14; n += 2)
    for (let h = 700; h <= 1200; h += 50) {
      const day = crowd(n, { n2: 2 });
      // Every second one has some that finished: whether these counts have room is no other answer either.
      day.app.chats = day.app.chats.map((c, i) => ({ ...c, agents: !i ? busy : i % 2 ? over.map((a) => ({ ...a, id: c.id + a.id })) : [] }));
      const opened = [0, 1, 2].map((when) => {
        const m = open(day, 1440, h);
        const c = m.byId.get('n2') as Chat;
        if (when > 1) rest(m);
        if (when > 1) m.opened = -Infinity;
        for (let i = 0; i < 4; i++) hasButtons(m, c, HIGH * m.Z);
        if (!when) settle(m);
        rest(m);
        drawn(m);
        if (m.near < 0.9) bad.push(`${n} chats, ${h}, ${when}: ${m.k.toFixed(2)} ${m.KF} ${m.near.toFixed(2)}`);
        return [m.cut, m.k.toFixed(2), countedOn(m).on].join(' ');
      });
      if (opened[0] !== opened[1]) bad.push(`${n} chats, ${h}: ${opened.join(', ')}`);
      all[opened[0]!.startsWith('true') ? 'cut' : 'whole']++;
    }
  expect(bad).toEqual([]);
  expect(Math.min(all.cut, all.whole)).toBeGreaterThan(3);
});

/* ---------- a map that is cut takes in who works ---------- */

// 25 chats, all with a last sentence. asks: who asks him, work: who is at work; the others rest.
const some = (asks: readonly number[], work: readonly number[]): Day => {
  const day = crowd(25, Object.fromEntries(asks.map((i) => [`n${i}`, 30])));
  const chats = day.app.chats.map((c, i): MapChat => ({ ...c, agents: [], ...(asks.includes(i) ? {} : { state: work.includes(i) ? 'working' : 'idle', step: null }) }));
  const says = chats.map((c) => [c.id, [{ chatId: c.id, seq: 0, at: new Date(NOW - 50 * 60_000).toISOString(), item: { type: 'assistant_text' as const, text: 'Both cases are covered.' } }, ...(day.transcripts[c.id] ?? [])]]);
  return { ...day, transcripts: Object.fromEntries(says), app: { ...day.app, chats, messages: [] } };
};
it('a map that is cut opens with as many of those at work as have room beside who asks, the nearest first; who asks stands whole with the room for his buttons, and no letter is smaller', () => {
  const r = random(41);
  const n = { came: 0, stayed: 0 };
  for (let i = 0; i < 60; i++) {
    const any = () => Math.floor(r() * 25);
    const [asks, work] = [any(), [any(), any(), any(), any()]];
    const [w, h] = i % 2 ? [1440, 900] : [1720, 980];
    const m = crowded(some([asks], work), w!, h!);
    const c = m.byId.get(`n${asks}`) as Chat;
    expect([i, m.cut, isWhole(m, c), m.k]).toEqual([i, true, true, crowded(some([asks], []), w!, h!).k]);
    const there = [c, ...(c.parent ? [c.parent] : [])];
    const long = (lo: (q: Chat) => number, hi: (q: Chat) => number) => (Math.max(...there.map(hi)) - Math.min(...there.map(lo))) * m.k;
    const far = (q: Chat) => Math.hypot(q.x - c.x, q.y - c.y);
    for (const q of m.chats.filter((x) => x.works && !there.includes(x)).sort((a, b) => far(a) - far(b))) {
      there.push(q);
      const has = long((x) => x.x - half(m), (x) => x.x + half(m)) < w! - 48 && long((x) => x.y - x.h! / 2, (x) => x.y + x.h! / 2) < h! - m.top.bottom - 110;
      if (has) expect([i, q.id, isWhole(m, q)]).toEqual([i, q.id, true]);
      else there.pop();
      n[has ? 'came' : 'stayed']++;
    }
  }
  expect(Math.min(n.came, n.stayed), JSON.stringify(n)).toBeGreaterThan(20);
});

it.each([['who asks', [12]], ['one at work', []]] as const)('a map that is cut and opened on %s stands still when others begin to work or end', (_, asks) => {
  const m = crowded(some(asks, [10]), 1440, 900);
  const was = view(m);
  expect([m.cut, isWhole(m, m.byId.get('n10') as Chat)]).toEqual([true, true]);
  for (const [i, work] of [[10, 14, 18], [9, 11, 13], [], [2, 22]].entries()) {
    const day = some(asks, work);
    sync(m, { app: day.app, transcripts: day.transcripts, project: 'shop' }, NOW + (i + 1) * 5000);
    rest(m);
    expect([work, view(m)]).toEqual([work, was]);
  }
});

it('a map that is cut and stands still looks for its lines once, and not again in each frame, also when he is drawn at the edge', () => {
  let slid = 0;
  for (const w of [1000, 1440])
    for (const at of [0, 6, 12, 18, 24]) {
      const m = crowded(some([at], [10]), w, 700);
      const frame = () => {
        rest(m);
        drawnAs(m);
        return m.roots.map((c) => leadCurves(m, c));
      };
      frame();
      if (m.hisX !== null || m.hisY === null) continue;
      slid++;
      const was = frame();
      expect([w, at, frame().every((way, i) => way === was[i])]).toEqual([w, at, true]);
    }
  expect(slid).toBeGreaterThan(0);
});

it('shows the two that build both answers in one column below the question, the one that asked first, also when somebody leads it', () => {
  for (const led of [true, false]) {
    const first = withBothDay(makeDemo(NOW), 'half', NOW, { led }).events[0]!;
    if (first.type !== 'snapshot') throw new Error('no state');
    const app = first.state;
    const project = app.projects.find((p) => p.id === 'p-shop')!;
    const m = newModel(values, measure, NOW);
    m.top = { right: 460, bottom: 80 };
    const put = (p: Project) => sync(m, { app, transcripts: {}, project: p.id, arranged: arrangedOf(new ChatModel(app, {}, new Set(), NOW), p, app.tasks) }, NOW);
    put(project);
    sized(m, 1054, 560);
    settle(m);
    const two = () => ['b-one', 'b-two'].map((id) => m.byId.get(id) as Chat);
    const stand = () => {
      const [a, b] = two() as [Chat, Chat];
      return [Math.round(a.X - b.X), a.Y < b.Y];
    };
    expect(stand()).toEqual([0, true]);
    fit(m);
    settle(m);
    expect([!!m.all, stand()]).toEqual([true, [0, true]]);
    // As soon as he puts one of the two somewhere himself, his order counts.
    put({ ...project, places: { [CHAT + 'b-two']: { x: 900, y: 400 }, 'b-cart2': { x: 900, y: 400 } } });
    expect(m.bunches).toEqual([]);
    // That is the one that builds, and not who leads it.
    if (!led) continue;
    put({ ...project, places: { [CHAT + 'b-one']: { x: 900, y: 400 } } });
    expect(m.bunches).toEqual([]);
    put({ ...project, places: { 'b-cart': { x: 900, y: 400 } } });
    expect(m.bunches.length).toBe(1);
  }
});

/* ---------- who heard a sentence ---------- */

const heardBy = (m: Model, of: readonly Id[], keeps: readonly Id[] = []): OnMap => {
  const chats = of.map((chatId, i): HeardChat => ({ chatId, heard: 'has', at: new Date(NOW).toISOString(), tell: { how: 'now' }, ...(i && { way: { from: of[0]!, kind: 'tell', at: new Date(NOW).toISOString(), text: '', holds: true } }) }));
  // As the engine answers for words that he typed: no way to the chat where they were said.
  return { ...onMapOf({ said: { from: 'user', at: new Date(NOW - 90 * 60_000).toISOString() }, chats }, null, { chatId: of[0]!, seq: 1, text: 'Cancel orders after 14 days' }), ...(keeps.length && { keeps: new Set(keeps) }) };
};

it.each(['swarm', 'many', 'led', 'stress'] as Case[])('%s: when the light of who heard a sentence goes, the map is where it was, as large, and in the same view', (which) => {
  for (const moves of [() => {}, (m: Model) => (zoomTo(m, m.k * 1.5), rest(m), pan(m, 90, -60)), (m: Model) => byHand(m)]) {
    const m = open(dayOf(which, NOW), 1440, 900);
    rest(m);
    moves(m);
    rest(m);
    drawn(m);
    const now = () => [m.k, m.tx, m.ty, m.him.x, m.him.y, ...m.chats.flatMap((c) => [c.x, c.y])].map((v) => Math.round(v * 10) / 10);
    const [was, words] = [now(), drawn(m).words.map((w) => w.s).sort()];
    m.room = 420;
    light(m, heardBy(m, m.chats.slice(0, 5).map((c) => c.id)));
    rest(m);
    drawn(m);
    zoomTo(m, m.k * 1.7);
    rest(m);
    pan(m, -140, 80);
    rest(m);
    unlight(m);
    rest(m);
    expect(now()).toEqual(was);
    expect(drawn(m).words.map((w) => w.s).sort()).toEqual(words);
  }
});

it('an older chat that has the sentence stands on the map as long as the answer is lit', () => {
  const day = used({ x: 400, y: 400, w: 0 });
  const m = open(day, 1440, 900);
  const here = (guests?: ReadonlySet<Id>) => (sync(m, { app: day.app, transcripts: day.transcripts, project: 'shop', guests }, NOW), m.chats.map((c) => c.id).sort());
  expect([here(), here(new Set(['x'])), here(new Set(['x'])), here()]).toEqual([['w'], ['w', 'x'], ['w', 'x'], ['w']]);
});

it('the way from him to the chat where he said the sentence is lit, with those words on it and not with what he told it since', () => {
  const m = open(dayOf('many', NOW), 1440, 900);
  const first = m.chats.find((c) => c.his && c.order)!;
  const last = first.order;
  light(m, heardBy(m, [first.id]));
  rest(m);
  expect(waysOf(m).map((w) => [w.from, w.to.id, w.holds])).toEqual([[null, first.id, true]]);
  expect([...litBy(m, m.heard!)]).toContain('you');
  expect([orderOf(m, first), first.order]).toEqual([{ at: NOW - 90 * 60_000, text: 'Cancel orders after 14 days' }, last]);
  unlight(m);
  expect(orderOf(m, first)).toBe(last);
});

// A reload while it is lit, or a question from another page to a map that was not open: the answer is there before the first picture.
it.each(DAYS)('%s: a map that is lit from its first picture on can be drawn, and without the light it is as it opens, with all that it says then', (which) => {
  const day = dayOf(which, NOW);
  const is = (m: Model) => (rest(m), { view: view(m), cards: m.chats.map((c) => [c.id, Math.round(c.x), Math.round(c.y)]), words: drawn(m).words.map((w) => w.s).sort() });
  const opened = open(day, 1440, 900);
  const as = is(opened);
  const of = opened.chats.slice(0, 5).map((c) => c.id);
  // Before it has a size, before it is laid out, and before anything of it was drawn.
  for (const when of ['size', 'laid', 'drawn']) {
    const m = newModel(values, measure, NOW);
    m.top = { right: 460, bottom: 80 };
    sync(m, { app: day.app, transcripts: day.transcripts, project: 'shop' }, NOW);
    if (when !== 'size') sized(m, 1440, 900);
    if (when === 'drawn') settle(m);
    light(m, heardBy(m, of));
    if (when === 'size') (sized(m, 1440, 900), resized(m));
    drawn(m);
    rest(m);
    drawn(m);
    expect([when, m.chats.filter((c) => of.includes(c.id) && c.inside < 0.5).map((c) => c.id)]).toEqual([when, []]);
    unlight(m);
    const { words, ...now } = is(m);
    expect([when, now, as.words.filter((w) => !words.includes(w))]).toEqual([when, { view: as.view, cards: as.cards }, []]);
  }
});

it('lit from its first picture on, with a chat open behind it: without the light that card stands beside the side', () => {
  const day = dayOf('stress', NOW);
  for (const id of open(day, 1440, 900).chats.map((c) => c.id)) {
    const m = open(day, 1440, 900);
    light(m, heardBy(m, [m.chats[0]!.id]));
    drawn(m);
    rest(m);
    show(m, id, 700);
    unlight(m);
    rest(m);
    const c = m.byId.get(id) as Chat;
    const [x, y] = [c.x * m.k + m.tx, c.y * m.k + m.ty];
    expect([id, x > 0 && x < 740 && y > m.top.bottom && y < 900]).toEqual([id, true]);
  }
});

it('on the head of a card what a chat has heard, what it does and its account never lie on each other', () => {
  const day = dayOf('four', NOW);
  const states: ChatState[] = [
    { k: 'asks', text: 'Asks you' },
    { k: 'failed', text: 'Stopped by a fault 9:14 AM', short: 'Stopped by a fault' },
    { k: 'limit', text: 'Used up until 12:30 PM', short: 'Used up' },
    { k: 'rests', text: 'Waits for Implementer', short: 'Waits for a chat' },
  ];
  for (const w of [1440, 1054]) {
    const m = open(day, w, 900);
    const all = heardBy(m, m.chats.map((c) => c.id));
    for (const short of ['told', 'gets it next turn', 'may get it next turn', '12+ agents may have it']) {
      light(m, { ...all, words: new Map(m.chats.map((c) => [c.id, { short, text: `${short}, 9:14 AM`, strong: false }])) });
      rest(m);
      if (m.all) zoomTo(m, 1.7);
      rest(m);
      m.chats.forEach((c, i) => {
        [c.account, c.t] = ['Claude Personal', { ...c.t, st: states[i % states.length]! }];
      });
      const { words } = drawn(m);
      expect(words.filter((x) => x.s.startsWith(short.slice(0, 4))).length).toBeGreaterThan(0);
      const apart = words.filter((x) => x.s !== '·').map((x) => ({ ...x, x1: x.x1 + 4 }));
      expect([w, short, twice(words), twice(apart)]).toEqual([w, short, [], []]);
    }
  }
});

it('the card that has the keyboard shows it in every state, and still says its state', () => {
  const day = dayOf('four', NOW);
  const edges = (x: Partial<MapChat>, byHand = false, back = false) => {
    const m = open({ ...day, app: { ...day.app, chats: day.app.chats.map((c, i) => (i ? c : { ...c, ...x })) } }, 2102, 1400);
    const c = m.chats.find((q) => q.id === day.app.chats[0]!.id)!;
    if (byHand) m.picked = new Set([c.id]);
    if (back) light(m, heardBy(m, m.chats.filter((q) => q !== c).map((q) => q.id).slice(0, 1)));
    if (m.heard) m.joined = litBy(m, m.heard);
    rest(m);
    return [null, c.id].map((id) => {
      [m.hov, m.keyed] = [id, true];
      const all = drawn(m).edges;
      const [x, y, w, h] = [c.x * m.k + m.tx, c.y * m.k + m.ty, half(m) * m.k, (c.h! / 2) * m.k];
      return all.filter(({ box: [x0, y0, x1, y1] }) => [x0 - x + w, y0 - y + h, x1 - x - w, y1 - y - h].every((d) => Math.abs(d) < 8)).map((e) => (e.a > 0.95 ? e.colour : `${e.colour}, dimmed`));
    });
  };
  const own = day.app.accounts!.find((a) => a.id === day.app.chats[0]!.accountId)!.provider;
  expect(edges({ state: 'working' })).toEqual([['edge'], [own]]);
  expect(edges({ state: 'asked_you' })).toEqual([['waits-edge'], ['waits-edge', own]]);
  expect(edges({ state: 'crashed' })).toEqual([['failed'], ['failed', own]]);
  expect(edges({ state: 'working' }, true)).toEqual([['ink'], ['ink', own]]);
  // Who heard is open, and this one heard nothing: it stepped back, but where he is he sees.
  expect(edges({ state: 'working' }, false, true)).toEqual([['edge, dimmed'], [own]]);
});

it('what nobody told him stands in the place of the last sentence, cut with a sign, and while somebody asks no card moves for it', () => {
  const four = dayOf('four', NOW); // l2 asks
  const app = { ...four.app, chats: four.app.chats.filter((c) => c.id[0] === 'l') };
  const day = { ...four, app, transcripts: { ...four.transcripts, l1: [{ chatId: 'l1', seq: 1, at: new Date(NOW).toISOString(), item: { type: 'assistant_text' as const, text: 'It is done.' } }] } }; // one line
  const of = (m: Model, id: string) => m.chats.find((c) => c.id === id)!;
  const without = open(day, 2102, 1053);
  const boxes = (m: Model) => m.chats.map((c) => [c.id, Math.round(c.X), Math.round(c.Y), c.t.h]);
  const before = boxes(without);
  const text = `“${'Üç ürün yeni listede yok, eski fiyatını bıraktım. '.repeat(6).trim()}”`;
  const tell = (m: Model) => ((of(m, 'l1').told = { look: 'look', text }), settle(m), m);
  expect(boxes(tell(without))).toEqual(before);
  const { t } = of(without, 'l1');
  expect([t.told, t.say[0]!.startsWith('You may not have heard:'), t.say.at(-1)!.endsWith('…”')]).toEqual([true, true, true]);
  // It asks itself: the question has the card alone.
  const asks = of(without, 'l2');
  asks.told = { look: 'other', text };
  settle(without);
  expect(asks.t.told).toBeUndefined();
  // Nobody asks: it has two lines at least.
  const calm = { ...day, app: { ...day.app, chats: day.app.chats.map((c) => (c.id === 'l2' ? { ...c, state: 'working' as const, openRequests: undefined } : c)) } };
  expect(of(tell(open(calm, 2102, 1053)), 'l1').t.say.length).toBeGreaterThanOrEqual(2);
});

/* ---------- the jobs of agents (tracks.ts) ---------- */

// One chat that leads jobs, with invented words (demo/jobs-day.ts). turn: the same day later, with these jobs otherwise.
function jobDay(which: string, w = 2102, h = 1053) {
  const first = withAfarDay(makeDemo(NOW), which, NOW).events;
  const state = first[0]!.type === 'snapshot' ? first[0]!.state : null!;
  const transcripts: Record<string, TranscriptEvent[]> = {};
  for (const e of first) if (e.type === 'transcript') (transcripts[e.event.chatId] ??= []).push(e.event);
  const m = newModel(values, measure, NOW);
  m.top = { right: 460, bottom: 80 };
  const jobs = state.projects[0]!.jobs!;
  const turn = (change: (j: AgentJob) => AgentJob | null, offline = false, lead: Partial<MapChat> = {}) =>
    sync(m, { app: { ...state, chats: state.chats.map((c) => (c.id === jobs[0]!.leadId ? { ...c, ...lead } as typeof c : c)), projects: state.projects.map((p, i) => (i ? p : { ...p, jobs: jobs.map(change).filter((j) => !!j) })) }, transcripts, project: 'p-shop', offline }, NOW);
  turn((j) => j);
  sized(m, w, h);
  settle(m);
  rest(m);
  return { m, jobs, turn };
}
const FAULTS = ['Gift card counts only once', 'Tax is rounded once', 'Bank answers late', 'Mails go out twice', 'Order number on the bill'];
const linesOf = (m: Model) => m.jobs.filter((t) => t.lead.name === 'Faults before the sale').sort((a, b) => a.y - b.y);
const nameOfLine = (t: Track) => t.now?.name ?? `${t.rest.length} more`;

it('the jobs of a chat stand behind it in the order they started, and one that ends keeps its place; each word of them can be read', () => {
  const { m, turn } = jobDay('jobs');
  expect(linesOf(m).map(nameOfLine)).toEqual(FAULTS);
  read(m);
  const [lead] = linesOf(m).map((t) => t.lead);
  for (const t of linesOf(m)) expect(t.x - half(m)).toBeGreaterThan(lead!.x + half(m));
  expect(topOf(m).title).toBe('3 of 4 chats, 3 jobs and 14 agents at work'); // no job is a chat, and its agents count as before
  expect(lead!.t.foot.map((f) => f.text)).toEqual(['Leads 5 jobs and 3 agents', '1 failed']);
  const places = () => linesOf(m).map((t) => [nameOfLine(t), Math.round(t.x), Math.round(t.y)]);
  const was = places();
  turn((j) => (j.name === FAULTS[0] ? { ...j, state: 'finished', since: new Date(NOW).toISOString() } : j));
  rest(m);
  expect(places()).toEqual(was);
  expect(said(m)).toContain(`Finished ${clock(NOW)}`);
  // The engine is gone: nobody knows how those stand that were at work.
  turn((j) => j, true);
  rest(m);
  expect([said(m).filter((s) => s === 'Not known').length >= 3, said(m).some((s) => /at work/i.test(s))]).toEqual([true, false]);
});

it('of more than eight jobs the oldest that ended share one last line, and all of them count at their lead', () => {
  const { m, turn } = jobDay('jobsmany');
  const names = linesOf(m).map(nameOfLine);
  expect([names.length, names.at(-1)]).toEqual([9, '8 more']);
  expect(FAULTS.every((n) => names.includes(n))).toBe(true);
  read(m);
  expect(said(m)).toEqual(expect.arrayContaining(['8 more jobs ended', '4 pull requests open · 4 merged']));
  // Not all that ended there finished: it says so first, and only what failed is red. Only with nothing but finished ones it has their tick.
  expect(wayOf(m, linesOf(m).at(-1)!)).toBe('finished');
  turn((j) => (['Names with accents', 'Print in black'].includes(j.name) ? { ...j, state: j.name[0] === 'N' ? 'failed' : 'no_report', pull: null } : j));
  rest(m);
  const last = linesOf(m).at(-1)!;
  expect([wayOf(m, last), last.rest.some((j) => j.is === 'silent')]).toEqual(['silent', true]);
  expect(doesIn(last)[0]).toEqual(last.rest.some((j) => j.is === 'failed') ? { s: '1 failed', bad: true } : { s: expect.stringMatching(/^1 without a report · /) });
  // One that failed goes in there last, and its lead says it.
  turn((j) => (j.name === 'Mails go out twice' ? { ...j, since: new Date(NOW - 57 * 60_000).toISOString() } : j));
  rest(m);
  expect(linesOf(m).map(nameOfLine)).toContain('Mails go out twice');
  // The turn of the lead is over, and its jobs go on: the work goes on. Once they end too, it is at rest.
  const agents = m.chats[0]!.now.agents!;
  turn((j) => j, false, { state: 'idle', step: null });
  rest(m);
  expect(topOf(m).title).toEqual('1 chat, 4 jobs and 13 agents at work');
  turn((j) => (j.state === 'working' ? { ...j, state: 'finished' } : j), false, { state: 'idle', step: null, agents: agents.map((a) => ({ ...a, state: 'done' as const, endedAt: new Date(NOW).toISOString() })) });
  rest(m);
  expect(topOf(m).title).toEqual('Nobody is at work');
});

it('from afar each job keeps its line with its whole name, and says how it stands as soon as that has room beside it', () => {
  const { m } = jobDay('jobsask', 1440, 900);
  // The question stands in the same words with the job and with its lead.
  expect(said(m).filter((s) => /wants to run/i.test(s)).map((s) => s.slice(0, 27))).toEqual(['Wants to run a command: npm']);
  const states = [0.75, 0.4, 0.3, 0.24].map((k) => {
    byHand(m);
    [m.k, m.tx, m.ty] = [k, 40, 400 - m.him.y * k];
    const words = drawn(m).words.map((w) => w.s);
    expect([k, words]).toEqual([k, expect.arrayContaining(linesOf(m).map(nameOfLine))]);
    return linesOf(m).filter((t) => t.now && words.includes(t.now.word)).length;
  });
  expect([states[0]! > 2, states.at(-1)]).toEqual([true, 0]);
});

it('from afar the whole name of a job is pressed as that job, and on a card no job is pressed', () => {
  let names = 0;
  for (const which of ['full', 'jobs', 'jobsmany', 'jobsask', 'busy'])
    for (const [w, h] of [[1440, 900], [2102, 1053]] as const) {
      const m = afarDay(which, w, h);
      fit(m);
      rest(m);
      for (const at of [0, 0.25, 0.28, 0.35, 0.5, 0.7]) {
        if (at) byHand(m);
        if (at) [m.k, m.tx, m.ty] = [at, 60 - bounds(m)[0] * at, 160 - bounds(m)[1] * at];
        const { words } = drawn(m);
        for (const t of m.jobs) {
          const [x, y] = onScreen(m, t.x - half(m), t.y);
          const its = words.filter((a) => a.x0 >= x && a.x0 < x + 20 && a.y1 < y - 3 && a.y1 > y - 30 && nameOfLine(t).startsWith(a.s.replace(/ …$/, '')));
          for (const a of its) {
            names++;
            const points = Array.from({ length: 160 }, (_, i) => [a.x0 + ((i % 40) / 39) * (a.x1 - a.x0), a.y0 + (Math.floor(i / 40) / 3) * (a.y1 - a.y0)] as const);
            const got = new Set(points.map(([px, py]) => pressed(m, (px - m.tx) / m.k, (py - m.ty) / m.k)));
            expect([which, w, m.k, a.s, [...got]]).toEqual([which, w, m.k, a.s, [t.id]]);
          }
        }
        // On a card no job is pressed.
        const jobs = new Set(m.jobs.map((t) => t.id));
        for (const c of m.chats.filter((c) => c.inside === 1)) {
          const [x0, y0, x1, y1] = closed(m, c);
          const points = Array.from({ length: 121 }, (_, i) => [x0 + ((i % 11) / 10) * (x1 - x0), y0 + (Math.floor(i / 11) / 10) * (y1 - y0)] as const);
          expect([which, at, c.name, points.filter(([x, y]) => jobs.has(pressed(m, x, y) ?? '')).length]).toEqual([which, at, c.name, 0]);
        }
      }
    }
  expect(names).toBeGreaterThan(100);
});

it('a press on the line of a job finds that job, near and from afar; it goes along with its lead, and nobody can take it alone', () => {
  const { m } = jobDay('jobs');
  drawn(m);
  const tax = linesOf(m)[1]!;
  expect(tax.id.startsWith(JOB)).toBe(true);
  expect(pressed(m, tax.x, tax.y)).toBe(tax.id);
  expect(lift(m, tax.id)).toBeNull();
  const [dx, dy] = [tax.x - tax.lead.x, tax.y - tax.lead.y];
  m.held = lift(m, tax.lead.id)!;
  const to = { x: tax.lead.x + 60, y: tax.lead.y + 30 };
  carry(m, m.held, { x: 60, y: 30 }, to);
  for (let i = 0; i < 60; i++) layout(m);
  expect([tax.x - tax.lead.x, tax.y - tax.lead.y].map(Math.round)).toEqual([dx, dy].map(Math.round));
  m.held = null;
  rest(m);
  away(m);
  drawn(m);
  expect(pressed(m, tax.x, tax.y)).toBe(tax.id);
  // The last line stands for all others of its lead.
  const many = jobDay('jobsmany').m;
  drawn(many);
  const last = linesOf(many).at(-1)!;
  expect(pressed(many, last.x, last.y)).toBe(REST + last.lead.id);
});

it('what the lines of all jobs share has the colour of the model while one is at work, else that of a line at rest, whichever job stands at its height', () => {
  for (const which of ['jobs', 'jobsask', 'jobsmany']) {
    const { m, turn } = jobDay(which);
    const shared = () => {
      const { lead } = linesOf(m)[0]!;
      const x = (lead.x + half(m) + 20) * m.k + m.tx;
      const y = lead.y * m.k + m.ty;
      const own = drawn(m).lines.filter((l) => l.points.some((p, i) => i && Math.abs(p[1] - y) < 1 && l.points[i - 1]![0] <= x && p[0] >= x));
      return [...new Set(own.map((l) => l.colour))];
    };
    expect([which, shared().filter((c) => c !== 'ink')]).toEqual([which, ['claude']]);
    turn((j) => (j.state === 'working' ? { ...j, state: 'finished' } : j));
    rest(m);
    expect([which, shared()]).toEqual([which, ['ink']]);
  }
});

it('the job that is open at the side stands whole beside it', () => {
  for (const [which, w, h] of [['jobsday', 2102, 1053], ['jobsmany', 1440, 900], ['jobsday', 1440, 900]] as const) {
    const { m } = jobDay(which, w, h);
    const covered = w > 1500 ? 700 : 560;
    for (const t of [...m.jobs]) {
      [m.sel, m.side] = [t.id, covered];
      show(m, t.id, covered);
      rest(m);
      for (let i = 0; i < 20; i++) drawnAs(m);
      const [x0, y0, x1, y1] = [t.x - half(m), t.y - UP * m.Z, t.x + half(m), t.y + (t.now ? DOWN : UP) * m.Z];
      expect([which, w, nameOfLine(t), t.inside, x0 * m.k + m.tx >= 0, x1 * m.k + m.tx <= w - covered, y0 * m.k + m.ty >= m.top.bottom, y1 * m.k + m.ty <= m.VH - 60]).toEqual([which, w, nameOfLine(t), 1, true, true, true, true]);
    }
  }
});

it('jobs outside the window are counted beside the chats there, and none stands cut at the edge', () => {
  const { m } = jobDay('jobsmany', 1440, 900);
  const counted = () => outside(m).reduce((n, e) => n + (e.jobs ?? 0), 0);
  // As it opens there is no room for all of them.
  for (let i = 0; i < 20; i++) drawnAs(m);
  const { words } = drawnAs(m);
  const whole = m.jobs.filter((t) => t.inside > 0.5);
  expect(whole.length).toBeGreaterThan(2);
  expect(counted()).toBe(16 - whole.reduce((n, t) => n + (t.now ? 1 : t.rest.length), 0));
  expect(wordsOf(outside(m), false, false).map((x) => x.whole).join()).toMatch(/\d+ jobs? (above|below)/);
  for (const t of whole) {
    const [x0, y0, , y1] = groundOf(m, t);
    expect([y0 * m.k + m.ty > 0, y1 * m.k + m.ty < m.VH, x0 * m.k + m.tx > -12 * m.k]).toEqual([true, true, true]);
  }
  for (const t of m.jobs) if (!whole.includes(t) && t.now) expect(words.map((w) => w.s)).not.toContain(t.now.name);
  fit(m);
  rest(m);
  expect(counted()).toBe(0);
});

// A card counts as seen by its place in the window, not by the one on the map: on that, half of them have places below zero.
it('lets new words fade in on every card in the window, and on none outside it', () => {
  const m = Object.assign(crowded(crowd(25, {}), 1440, 900), { alive: true, dt: 1 / 60 });
  drawn(m);
  for (const c of m.chats) c.words = 'what it said before';
  drawnAs(m);
  const seen = { fades: 0, stands: 0, below: 0 };
  for (const c of m.chats.filter((o) => o.words !== 'what it said before' && o.vis * o.inside > 0.5)) {
    const [x0, y0, x1, y1] = closed(m, c);
    const isIn = x0 * m.k + m.tx < m.VW && x1 * m.k + m.tx > 0 && y0 * m.k + m.ty < m.VH && y1 * m.k + m.ty > 0;
    expect([c.id, c.fresh < 1]).toEqual([c.id, isIn]);
    seen[isIn ? 'fades' : 'stands']++;
    if (isIn && (x1 <= 0 || y1 <= 0)) seen.below++;
  }
  expect([seen.fades > 0, seen.stands > 0, seen.below > 0], JSON.stringify(seen)).toEqual([true, true, true]);
});
