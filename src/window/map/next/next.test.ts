import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { events } from '../../../shared/map-data';
import { come, dayOf, give, newChat, say, step, write, type Case, type Day } from '../../demo/next-day';
import { judge } from '../geometry/check/measure';
import type { Size } from '../geometry/types';
import { drawnOf, lay, roomFor, type Laid } from './ground';
import { Reach } from './Reach';
import { lastSaid, movesOf, neighbours, sceneOf, type Scene } from './scene';
import { Touch } from './touch';
import { sent } from './Trips';

const NOW = Date.now();
const SIZE = { you: [96, 60], lead: [300, 160], chat: [300, 110], team: [240, 150], agent: [200, 60], older: [120, 40] } as const;
const sizesOf = (s: Scene) =>
  new Map<string, Size>([
    ...s.things.map((t) => [t.id, { w: SIZE[t.kind][0], h: SIZE[t.kind][1] }] as const),
    ...s.ties.map((t) => [t.id, t.kind === 'talks' ? { w: 180, h: 18 } : { w: 0, h: 0 }] as const),
  ]);
const sees = (d: Day, was: Scene | null = null, all = false) => sceneOf(d.app, { project: 'shop', now: NOW, said: lastSaid(d.transcripts, {}), all }, was);
const stands = (s: Scene, was: Laid | null = null) => lay(s, sizesOf(s), {}, was, 2);

it('shows him, the chats that work for each other, their teams and their talks', () => {
  const s = sees(dayOf('swarm'));
  const kinds = s.things.map((t) => t.kind);
  expect(s.things.filter((t) => t.kind === 'lead' || t.kind === 'chat').map((t) => [t.id, t.kind])).toEqual([['lead', 'lead'], ['design', 'chat'], ['front', 'chat']]);
  const agents = s.things.flatMap((t) => (t.kind === 'team' ? t.team.agents : t.kind === 'agent' ? [t.agent] : []));
  expect(agents).toHaveLength(85);
  expect(kinds.filter((k) => k === 'team').length).toBeLessThan(9);
  const leads = s.ties.filter((t) => t.kind === 'leads').map((t) => `${t.from}>${t.to}`);
  expect(leads).toEqual(expect.arrayContaining(['you>lead', 'lead>design', 'lead>front']));
  expect(leads.filter((l) => l.endsWith('fresh reader'))).toEqual([`${s.at.get('adviser')}>${s.at.get('e0')}`]); // not from the chat
  expect(s.ties.filter((t) => t.kind === 'talks').map((t) => [t.id, t.count])).toEqual(expect.arrayContaining([['talk:design|front', 20], ['talk:design|lead', 10], ['talk:front|lead', 10]]));
});

it('works out again only what changed: a line of a transcript nothing, a step one chat, and neither moves anything', () => {
  const day = dayOf('stress');
  const s1 = sees(day);
  const g1 = stands(s1);
  const said = lastSaid(day.transcripts, {});
  expect(lastSaid({ ...day.transcripts, s1: [] }, said)).toBe(said); // no new sentence
  const s2 = sees(step(day, 's3', 'Editing stock.ts'), s1);
  expect(s2.things.filter((t, i) => t !== s1.things[i]).map((t) => t.id)).toEqual(['s3']);
  expect(s2.ties).toBe(s1.ties);
  expect(stands(s2, g1)).toBe(g1);
  const s3 = sees(write(day, 's4', 'The stock is right again.'), s1);
  expect(s3.things.filter((t, i) => t !== s1.things[i])).toMatchObject([{ id: 's4', said: 'The stock is right again.' }]);
});

it.each<Case>(['swarm', 'alone', 'four', 'stress', 'many'])('draws %s without a line over a card, and nobody moves when somebody comes', (which) => {
  let day = dayOf(which);
  let s = sees(day);
  let g = stands(s);
  const lead = day.app.chats.at(-1)!.id;
  for (const change of [(d: Day) => come(d, lead), (d: Day) => newChat(d, lead), (d: Day) => newChat(d, null), (d: Day) => say(d, lead, d.app.chats[0]!.id)]) {
    day = change(day);
    const [was, now] = [g, sees(day, s)];
    g = stands((s = now), was);
    // Who became a lead by it is larger now; all others stand where they stood.
    for (const [id, r] of Object.entries(was.places)) if (g.places[id]?.h === r.h) expect([id, g.places[id]]).toEqual([id, r]);
  }
  expect(Object.keys(g.places)).toHaveLength(s.things.length);
  const lines = drawnOf(s.ties).map((t) => ({ id: t.id, kind: t.kind, from: t.from, to: t.to }));
  expect(judge(g.places, lines, g.drawing)).toMatchObject({ through: 0, missing: 0, covered: 0 });
});

it('puts chats of long ago together, until he asks for them, and never while he looks', () => {
  const day = dayOf('many');
  const s = sees(day);
  expect(s.things.at(-1)).toMatchObject({ kind: 'older', chats: { length: 296 } });
  const awake = sees({ ...day, app: { ...day.app, chats: day.app.chats.map((c) => (c.id === 'o0' ? { ...c, state: 'working' as const } : c)) } }, s);
  expect(awake.things.some((t) => t.id === 'o0')).toBe(true);
  expect(sees(day, awake).things.some((t) => t.id === 'o0')).toBe(true); // it is quiet again, and stays
  expect(sees(day, s, true).things).toHaveLength(300 + s.things.length - 1 - 4);
});

it('sends what happened along its line, from who did it to who gets it', () => {
  const day = dayOf('swarm');
  const s = sees(day);
  const moves = (d: Day) => movesOf(events(day.app, d.app), sees(d, s), s).map((m) => [m.line, m.back, m.is]);
  expect(moves(say(day, 'design', 'front'))).toEqual([['talk:design|front', false, 'said']]);
  expect(moves(say(day, 'front', 'design'))).toEqual([['talk:design|front', true, 'said']]);
  expect(moves(say(day, 'user', 'lead'))).toEqual([['lead:you>lead', false, 'said']]);
  expect(moves(give(day, 'lead'))).toEqual([[`lead:lead>${s.at.get('adviser')}`, true, 'gave']]);
  expect(moves(come(day, 'design'))).toEqual([]); // a new thing: the stage brings it in
  expect(moves(come(day, 'lead', 'find:one more', { run: { id: 'w', name: 'Fault hunt', phase: 'Find' } }))).toEqual([[`lead:lead>${s.at.get('f0')}`, false, 'came']]);
  expect(movesOf(events(null, day.app), s, null)).toEqual([]); // the window just opened
  const two = sent(sent([], [{ line: 'a', back: false, is: 'said', key: '1' }]), [{ line: 'a', back: false, is: 'said', key: '2' }, { line: 'a', back: true, is: 'said', key: '3' }]);
  expect(two.map((g) => [g.key, g.n])).toEqual([['1', 2], ['3', 1]]);
});

it('lights what one points at with all it is joined to, over what is chosen', () => {
  const touch = new Touch();
  touch.join(neighbours(sees(dayOf('swarm')).ties));
  expect(touch.of('front')).toBeUndefined();
  touch.choose('front');
  expect(['front', 'design', 'talk:design|front', 'talk:design|lead'].map(touch.of)).toEqual(['on', 'near', 'near', 'off']);
  touch.point('you', true);
  expect(['front', 'lead', 'you'].map(touch.of)).toEqual(['off', 'near', 'on']);
  touch.point(null);
  expect(touch.of('front')).toBe('on');
});

it('gives a box that grows at once, and does not go up and down with every word', () => {
  const box = roomFor({ w: 299, h: 101 }, undefined);
  expect(box).toEqual({ w: 300, h: 104 });
  expect(roomFor({ w: 299, h: 80 }, box)).toBe(box);
  expect(roomFor({ w: 299, h: 140 }, box)).toEqual({ w: 300, h: 140 });
  expect(roomFor({ w: 299, h: 40 }, box)).toEqual({ w: 300, h: 40 });
});

it('puts a button with a name over each thing of a painted map, and one of them is where Tab goes', () => {
  const bodies = sees(dayOf('alone')).things.map((t, i) => ({ id: t.id, name: t.name, x: i * 100, y: 0, w: 80, h: 40 }));
  const html = renderToStaticMarkup(createElement(Reach, { bodies, opened: 'lead', onPoint() {}, onOpen() {}, onBack() {} }));
  expect(html.match(/tabindex="0"/g)).toHaveLength(1);
  expect(html).toContain('aria-label="You. Nobody waits for you"');
  const [task, app] = [{ id: 't', name: 'Late refunds', status: 'open' }, dayOf('alone').app];
  const lead = sees({ app: { ...app, tasks: [task as (typeof app.tasks)[number]], chats: app.chats.map((c) => ({ ...c, name: 'Lead', taskId: 't' })) }, transcripts: {} }).things[1]!;
  expect(lead.name).toMatch(/^Lead, Late refunds, at work/); // many are called Lead
  expect(html).toMatch(/aria-label="Why are two prices[^"]*at work[^"]*"/);
});
