// While the small window shows, the whole one is still there behind it, and a page can be behind another one. React runs the effects of both for real, on a page that is
// only what these need of one.
import { act, createElement, type ReactNode } from 'react';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { AppState } from '../../shared/protocol';
import { makeDemo } from '../demo/data';
import { withProjects } from '../demo/projects-day';
import { Model } from '../model';
import { flat } from '../projects/columns';
import { useColumns } from '../projects/useColumns';
import { useLookedAt } from '../state/look-back';
import { InFront, isLate, useInFront, useLooks } from '../state/looks';
import { useMerges } from '../state/merges';
import { Behind } from './now';

const START = Date.parse('2026-12-22T14:00:00Z');
const kept = new Map<string, string>();
let root: { render(x: ReactNode): void; unmount(): void };
beforeAll(async () => {
  const on = { addEventListener() {}, removeEventListener() {} };
  const doc = { ...on, nodeType: 9, visibilityState: 'visible', hasFocus: () => true, activeElement: null, documentElement: { dataset: {} } };
  const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k), key: () => null, length: 0 };
  const globals = { ...on, window: globalThis, document: doc, localStorage: store, sessionStorage: store, HTMLIFrameElement: class {}, IS_REACT_ACT_ENVIRONMENT: true };
  for (const [k, v] of Object.entries(globals)) vi.stubGlobal(k, v);
  vi.useFakeTimers({ toFake: ['Date'], now: START });
  const { createRoot } = await import('react-dom/client');
  root = createRoot({ ...on, nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', ownerDocument: doc } as unknown as HTMLElement);
});
afterAll(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('git is asked by the one that shows, and the other goes on from what it said', async () => {
  const asked: string[] = [];
  const conn = { send: async (x: { taskId: string }) => (asked.push(x.taskId), { step: 'ready', way: 'merge' }) } as never;
  const seen: Record<string, number> = {};
  const Page = ({ asks, small }: { asks: string[]; small: boolean }) => {
    seen[small ? 'small' : 'home'] = useMerges(conn, asks.map((x) => ({ taskId: x, key: `${x} 1` })), true, 'today', small).size;
    return null;
  };
  const show = (small: boolean, asks: string[]) =>
    act(async () => root.render([createElement(Behind, { key: 'whole', value: small }, createElement(Page, { asks, small: false })), small && createElement(Page, { key: 'small', asks, small: true })]));
  await show(false, ['a', 'b']);
  expect(asked).toEqual(['a', 'b']);
  await show(true, ['a', 'b']);
  await show(true, ['a', 'b', 'c']); // one more is at rest now
  expect([asked, seen]).toEqual([['a', 'b', 'c'], { home: 2, small: 3 }]);
  await show(false, ['a', 'b', 'c']);
  expect([asked, seen.home]).toEqual([['a', 'b', 'c'], 3]);
});

it('the time in which only the small one stood there is no look: what came meanwhile is still since he left', async () => {
  let since = '';
  const App = ({ small }: { small: boolean }) => {
    since = useLookedAt(Date.now(), undefined, small);
    return null;
  };
  const show = (small: boolean) => act(async () => root.render(createElement(App, { small })));
  await show(false);
  vi.setSystemTime(START + 60 * 60_000);
  await show(true); // he has looked for an hour
  vi.setSystemTime(START + 3 * 60 * 60_000);
  await show(true);
  await show(false);
  expect(since).toBe(new Date(START + 60 * 60_000).toISOString());
});

it('a page opens anew when it comes back into sight after half an hour without a look, before a press there counts as one, and where it stands in front never while something waits on it', async () => {
  const on = new Map<string, () => void>();
  const events = { addEventListener: (type: string, f: () => void) => on.set(type, f), removeEventListener: (type: string) => on.delete(type) };
  for (const [k, f] of Object.entries(events)) vi.stubGlobal(k, f);
  Object.assign(document, events);
  let anew = 0;
  const at = (min: number) => vi.setSystemTime(START + min * 60_000);
  at(0);
  const looked = { at: Date.now() };
  const Page = () => {
    useLooks(looked, useInFront('shop'), () => void anew++);
    return null;
  };
  const show = (front: string | null) => act(async () => root.render(createElement(InFront, { value: front }, createElement(Page))));
  const turns = (visibilityState: string) => act(async () => (Object.assign(document, { visibilityState }), on.get('visibilitychange')!()));
  await show('shop');
  // Behind another page, another project, or what covers the window.
  for (const [i, front] of ['home', 'other', null].entries()) {
    at(100 * i + 10);
    on.get('pointermove')!();
    await show(front);
    expect(on.has('pointermove')).toBe(false); // what he does there is no look at this one
    at(100 * i + 39);
    await show('shop');
    expect(anew).toBe(i);
    await show(front);
    at(100 * i + 70);
    await show('shop');
    expect(anew).toBe(i + 1);
    on.get('pointerdown')!();
    await show('shop');
    expect(anew).toBe(i + 1);
  }
  at(300);
  on.get('wheel')!();
  await turns('hidden');
  at(329);
  await turns('visible');
  expect(anew).toBe(3);
  await turns('hidden');
  at(360);
  await turns('visible');
  expect(anew).toBe(4);
  // It stands in front, and nobody touches anything.
  const late = (min: number, busy = false) => (at(min), isLate(looked, busy));
  expect([late(389), late(390)]).toEqual([false, true]);
  on.get('keydown')!(); // he writes at the side
  expect([late(419), late(421, true), late(450), late(451)]).toEqual([false, false, false, true]);
});

it('on All projects who finished keeps the row while he looks, and lies with the results after half an hour without a look; in front not while somebody asks', async () => {
  const start = START + 1000 * 60_000;
  vi.setSystemTime(start);
  const [first] = withProjects(makeDemo(start), 'five', start).events;
  let state = (first as { state: AppState }).state;
  let rows: string[] = [];
  const Page = () => {
    const harbor = useColumns(new Model(state, {}, new Set(), Date.now()), new Map(), false).find((c) => c.id === 'harbor')!;
    rows = flat(harbor.pieces).map((x) => x.name);
    return null;
  };
  const at = (min: number, front: string | null = 'all') => (vi.setSystemTime(start + min * 60_000), act(async () => root.render(createElement(InFront, { value: front }, createElement(Page)))));
  const ends = (name: string) => (state = { ...state, chats: state.chats.map((c) => (c.name === name ? { ...c, state: 'idle', agents: [], step: null, quietSince: null, lastTurnAt: new Date().toISOString() } : c)) });
  const all = ['Offline sync', 'Sign-in flow', 'Crash on resume'];
  await at(0);
  ends('Crash on resume');
  await at(29);
  expect(rows).toEqual(all);
  await at(31); // somebody asks in another project
  expect(rows).toEqual(all);
  await at(35, null);
  await at(62); // it was covered, and comes back
  expect(rows).toEqual(all.slice(0, 2));
  state = { ...state, chats: state.chats.filter((c) => !['needs_permission', 'asked_you'].includes(c.state)) };
  ends('Sign-in flow');
  await at(90);
  expect(rows).toEqual(all.slice(0, 2));
  await at(93);
  expect(rows).toEqual(all.slice(0, 1));
});
