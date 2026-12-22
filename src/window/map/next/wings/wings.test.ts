// The map without a window: a canvas that only remembers which words and lines were put where.
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { come, dayOf, newChat, type Case, type Day } from '../../../demo/next-day';
import { spread } from './calm';
import { look, outside, settle, zoomTo } from './camera';
import { layout, sized } from './layout';
import { COLOURS, newModel, valuesOf, type Model } from './model';
import { paint, type Palette } from './paint';
import { joinedTo, short, sync } from './world';
import { farKey } from './beyond';
import type { Message } from '../../../../shared/protocol';

vi.stubGlobal('Path2D', class {});
const NOW = Date.now();
const css = readFileSync(new URL('./values.css', import.meta.url), 'utf8');
const values = valuesOf((n) => new RegExp(`${n}:([^;}]+)`).exec(css)![1]!);
const WIDE = /[A-ZÜİÖMWmw@%&]/;
const measure = (s: string, f: string) => [...s].reduce((w, c) => w + (/[iljt.,:;'| ]/.test(c) ? 0.29 : WIDE.test(c) ? 0.72 : 0.55), 0) * Number(/([\d.]+)px/.exec(f)![1]);
const colours = { ...Object.fromEntries(COLOURS.map((n) => [n, n])), dark: true } as Palette;

function open(day: Day, w: number, h: number): Model {
  const m = newModel(values, measure, NOW);
  m.top = { right: 460, bottom: 80 };
  sync(m, { app: day.app, transcripts: day.transcripts, project: 'shop' }, NOW);
  sized(m, w, h);
  settle(m);
  return m;
}
type Word = { s: string; x0: number; x1: number; y0: number; y1: number; size: number };
function drawn(m: Model) {
  const words: Word[] = [];
  const lines: { colour: string; points: [number, number][] }[] = [];
  let path: [number, number][] = [];
  const g = {
    font: '',
    textAlign: 'left',
    globalAlpha: 1,
    strokeStyle: '',
    fillStyle: '',
    beginPath: () => (path = []),
    moveTo: (x: number, y: number) => path.push([x, y]),
    lineTo: (x: number, y: number) => path.push([x, y]),
    bezierCurveTo(a: number, b: number, c: number, d: number, x: number, y: number) {
      const [x0, y0] = path.at(-1)!;
      for (let i = 1; i <= 40; i++) {
        const [t, u] = [i / 40, 1 - i / 40];
        path.push([u ** 3 * x0 + 3 * u * u * t * a + 3 * u * t * t * c + t ** 3 * x, u ** 3 * y0 + 3 * u * u * t * b + 3 * u * t * t * d + t ** 3 * y]);
      }
    },
    // Ground over a line: it stops there.
    fillRect(x: number, y: number, w: number, h: number) {
      if (g.fillStyle === 'ground') for (const l of lines) l.points = l.points.filter((p) => p[0] < x || p[0] > x + w || p[1] < y || p[1] > y + h);
    },
    stroke: () => path.length > 20 && g.globalAlpha > 0.2 && lines.push({ colour: g.strokeStyle, points: path }),
    fillText(s: string, x: number, y: number) {
      if (g.globalAlpha < 0.2) return;
      const [w, size] = [measure(s, g.font), Number(/([\d.]+)px/.exec(g.font)![1])];
      const x0 = g.textAlign === 'right' ? x - w : g.textAlign === 'center' ? x - w / 2 : x;
      words.push({ s, x0, x1: x0 + w, y0: y - size * 0.72, y1: y + size * 0.05, size });
    },
  };
  const all = new Proxy(g, { get: (o, key) => (key in o ? o[key as keyof typeof o] : () => {}), set: (o, key, v) => Reflect.set(o, key, v) });
  layout(m);
  paint(m, all as unknown as CanvasRenderingContext2D, colours, 1, false);
  return { words, lines };
}

const DAYS: Case[] = ['swarm', 'alone', 'four', 'many', 'led', 'rest', 'three', 'stress'];
// The same day with four chats of another project that talk with chats here: [from, to, minutes ago].
const beyond = (day: Day, ...talks: [string, string, number][]): Day => {
  const like = day.app.chats[0]!;
  const chats = ['x1', 'x2', 'x3', 'x4'].map((id) => ({ ...like, id, name: `Cost report ${id}`, projectId: 'other', parentId: null, agents: [] }));
  const messages = talks.map(([from, to, min], i): Message => ({ id: `x${i}`, from, to, kind: 'tell', text: 'Does the importer keep the payer of each order?', replyTo: null, status: 'delivered', reason: null, at: new Date(NOW - min * 60_000).toISOString() }));
  return { ...day, app: { ...day.app, projects: [{ id: 'other', name: 'little-shop' } as NonNullable<Day['app']['projects']>[number]], chats: [...day.app.chats, ...chats], messages: [...day.app.messages, ...messages] } };
};
const SIZES = [[1720, 980], [2560, 1300], [1440, 900]] as const;
const read = (day: Day, w: number, h: number) => {
  const { words, lines } = drawn(open(day, w, h));
  expect(words.length).toBeGreaterThan(3);
  expect(words.filter((x) => x.size < 12).map((x) => x.s)).toEqual([]);
  const twice = words.flatMap((a, i) => words.slice(i + 1).filter((b) => a.x0 < b.x1 - 1 && b.x0 < a.x1 - 1 && a.y0 < b.y1 && b.y0 < a.y1).map((b) => `${a.s} / ${b.s}`));
  expect(twice).toEqual([]);
  const crossed = lines.flatMap((l) => words.filter((a) => l.points.some(([x, y]) => x > a.x0 && x < a.x1 && y > a.y0 + 1 && y < a.y1 - 1)).map((a) => `${a.s} (${l.colour})`));
  expect([...new Set(crossed)]).toEqual([]);
};
it.each(DAYS.flatMap((d) => SIZES.map(([w, h]) => [d, w, h] as const)))('%s at %i x %i: every word can be read, none lies on another one or on a line', (which, w, h) => {
  read(dayOf(which, NOW), w, h);
  const { chats } = dayOf(which, NOW).app;
  read(beyond(dayOf(which, NOW), ['x1', chats[0]!.id, 4], [chats.at(-1)!.id, 'x2', 200], ['x3', chats[1 % chats.length]!.id, 9]), w, h);
});

it('opens at full size on the chat where most goes on, counts what lies outside, and shows all of it only when asked', () => {
  let day = dayOf('swarm', NOW);
  for (let i = 0; i < 30; i++) day = newChat(day, null);
  const m = open(day, 1440, 900);
  expect(m.k).toBeGreaterThanOrEqual(0.9);
  const c = m.chats.find((x) => x.id === m.unfolded)!;
  expect(m.chats.filter((x) => x.open > 0.5)).toEqual([c]);
  const onScreen = (x: { x: number; y: number }) => Math.abs(x.y * m.k + m.ty - 450) < 450 && Math.abs(x.x * m.k + m.tx - 720) < 720;
  expect(onScreen(c)).toBe(true);
  const out = outside(m).reduce((n, e) => n + e.n, 0);
  expect(out).toBeGreaterThanOrEqual(20);
  expect(out + m.chats.filter(onScreen).length).toBeGreaterThanOrEqual(m.chats.length);
  for (let i = 0; i < 12; i++) {
    zoomTo(m, 0.8);
    for (let n = 0; n < 400 && look(m); n++) layout(m);
  }
  expect(outside(m)).toEqual([]);
  expect(drawn(m).words.filter((x) => x.size < 12)).toEqual([]);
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
  expect(said().some((s) => s.startsWith(`${done} finished`))).toBe(true);
  sync(m, { app, transcripts: day.transcripts, project: 'shop', offline: true }, NOW + 1000);
  sync(m, { app, transcripts: day.transcripts, project: 'shop', offline: true }, NOW + 30 * 60_000);
  m.alive = false;
  expect(said().filter((s) => /at work|silent|asks you/i.test(s))).toEqual([]);
  expect(said()).toContain('Not known');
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
  for (const f of m.far) expect(joinedTo(m, farKey(f))).toEqual(new Set([farKey(f), f.here.id])); // "On the map" lights the line and his end of it
});

it('names a chat of a task with its task, also where there is little room, and without it to one of the same task', () => {
  const day = dayOf('four', NOW);
  const app = { ...day.app, tasks: [{ id: 't', name: 'Search filters for the new table of orders' } as Day['app']['tasks'][number]], chats: day.app.chats.map((c) => (c.id === 'l0' ? { ...c, taskId: 't', name: 'Lead' } : c.id === 'k0' ? { ...c, taskId: 't', name: 'Coder' } : c)) };
  const m = open({ ...day, app }, 1720, 980);
  const [lead, coder] = ['l0', 'k0'].map((id) => m.chats.find((c) => c.id === id)!);
  expect([coder!.name, short(coder!), short(coder!, lead)]).toEqual(['Search filters for the new table of orders · Coder', 'Search filters for… · Coder', 'Coder']);
});
