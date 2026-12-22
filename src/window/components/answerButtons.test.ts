// What a press on Allow and on Deny really does, on the card of a chat and on Home. There is no browser here: `Button` keeps
// its props and stands on a made-up screen, and the presses go through all that lies between it and the command.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { prerender } from 'react-dom/static';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WindowCommandBody } from '../../shared/protocol';
import { ALLOW_HOLD_MS, markAllowAt } from '../allowGuard';
import { makeDemo } from '../demo/data';
import type { ClientState } from '../state/reducer';

interface Pressed {
  children?: unknown;
  disabled?: boolean;
  ref?: { current: unknown };
  onPointerDown?(): void;
  onKeyDown?(e: object): void;
  onClick?(e: object): void;
}
const w = vi.hoisted(() => ({ buttons: [] as unknown[], state: null as unknown, opened: false }));
vi.mock('./parts', async (real) => ({
  ...(await real<object>()),
  Button: (p: Pressed) => {
    if (p.ref) p.ref.current = { checkVisibility: () => true, getBoundingClientRect: () => ({ left: 0, top: 0, right: 80, bottom: 24 }) };
    w.buttons.push(p);
    return null;
  },
}));
vi.mock('./useCut', () => ({ useCut: () => [() => {}, false] })); // every text fits where it stands
// "See what" was pressed: the first state of the card is whether all of the request shows.
vi.mock('react', async (real) => {
  const react = await real<typeof import('react')>();
  return { ...react, useState: (first: unknown) => react.useState(w.opened && first === false ? !(w.opened = false) : first) };
});
vi.mock('../state/reducer', async (real) => {
  const it = await real<{ initialState: object }>();
  return { ...it, get initialState() { return w.state ?? it.initialState; } };
});

const button = (name: string) => (w.buttons as Pressed[]).find((b) => String(b.children) === name)!;
const press = (name: string, detail = 1) => {
  const b = button(name);
  if (b.disabled) return;
  b.onPointerDown!();
  b.onClick!({ detail, preventDefault() {}, stopPropagation() {} });
};
const later = () => vi.advanceTimersByTime(ALLOW_HOLD_MS + 10);
const card = async () => {
  const { PermissionCard } = await import('./chat');
  const answers: boolean[] = [];
  renderToStaticMarkup(createElement(PermissionCard, { requestId: 'c:1', tool: 'Bash', input: { command: 'rm -r build' }, onAnswer: (allow) => void answers.push(allow) }));
  return answers;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  for (const [k, v] of Object.entries({ devicePixelRatio: 1, innerWidth: 1440, innerHeight: 900 })) vi.stubGlobal(k, v);
  Object.assign(w, { buttons: [], state: null, opened: false });
  markAllowAt(0);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('on the card of a request Allow allows and Deny denies: not at once, not with a double click, not with a held key', async () => {
  const answers = await card();
  press('Allow');
  press('Deny');
  later();
  press('Allow', 2);
  const held = { key: 'Enter', repeat: true, preventDefault: vi.fn(), stopPropagation() {} };
  button('Allow').onKeyDown!(held);
  expect(held.preventDefault).toHaveBeenCalled();
  expect(answers).toEqual([]);
  press('Deny');
  expect(answers).toEqual([false]);
  later();
  press('Allow');
  expect(answers).toEqual([false, true]);
});

it('a request too long for the card takes no Allow until its end was seen, and a Deny at any time', async () => {
  w.opened = true;
  await card();
  expect([button('Allow').disabled, !!button('Deny').disabled]).toEqual([true, false]);
});

it('on Home the engine gets what was pressed', async () => {
  // What the window kept: it was open, with the Home that draws its lines before they are measured.
  const kept: Record<string, string> = { view: '"all"', 'look:earlier': 'true' };
  const store = { getItem: (key: string) => kept[key] ?? null, setItem() {}, removeItem() {}, length: 0, key: () => null };
  const page = { visibilityState: 'visible', hasFocus: () => true, documentElement: { dataset: {}, classList: { contains: () => false } } };
  for (const [k, v] of Object.entries({ localStorage: store, sessionStorage: store, document: page })) vi.stubGlobal(k, v);
  const { initialState, reduce } = await import('../state/reducer');
  w.state = makeDemo(Date.now()).events.reduce(reduce, initialState as ClientState);
  const { App } = await import('../App');
  const sent: WindowCommandBody[] = [];
  const conn = { send: async (c: WindowCommandBody) => void sent.push(c), subscribe: () => () => {}, onStatus: () => () => {}, close() {} };
  await prerender(createElement(App, { conn, demo: '' } as unknown as Parameters<typeof App>[0]));
  for (const name of ['Deny', 'Allow']) {
    press(name); // it stands there since now
    later();
    press(name);
    later();
  }
  expect(sent.map((c) => c.type === 'answer_permission' && c.allow)).toEqual([false, true]);
});
