// While the small window shows, the whole one is still there behind it. React runs the effects of both for real, on a page that is
// only what these need of one.
import { act, createElement, type ReactNode } from 'react';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { useLookedAt } from '../state/look-back';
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
