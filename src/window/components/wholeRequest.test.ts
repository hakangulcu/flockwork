// Allow and Deny wherever a request shows: Home and a card of the map, which show the first lines of a long one, the foot of a
// chat at the side, where all of it stands, and the earlier look. React draws them for
// real on a page made of plain objects, so the effects run; a press calls what React keeps for that button.
import { act, createElement, type ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { TranscriptItem } from '../../shared/protocol';
import { ALLOW_HOLD_MS, markAllowAt } from '../allowGuard';
import { stateDay } from '../demo/map-states';
import { Model } from '../model';

// Every box is as high as the window; `full` is how high all of what it holds is, `cut` how much of it something hides above.
const page = { full: 0, cut: 0 };
class El {
  nodeType = 1;
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  parentNode: El | null = null;
  childNodes: El[] = [];
  style = { setProperty() {} };
  dataset = {};
  nodeValue = '';
  scrollTop = 0;
  offsetTop = 0;
  offsetLeft = 0;
  offsetHeight = 800;
  clientWidth = 1440;
  clientHeight = 800;
  constructor(public nodeName: string, public ownerDocument: unknown) {}
  get tagName() { return this.nodeName; }
  get scrollHeight() { return page.full; }
  get parentElement() { return this.parentNode; }
  get firstChild(): El | null { return this.childNodes[0] ?? null; }
  get lastChild(): El | null { return this.childNodes.at(-1) ?? null; }
  get firstElementChild(): El | null { return this.firstChild; }
  get nextSibling(): El | null { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null; }
  get textContent(): string { return this.nodeValue + this.childNodes.map((x) => x.textContent).join(''); }
  set textContent(text: string) {
    this.childNodes = [];
    this.nodeValue = text;
  }
  insertBefore(x: El, next: El | null) {
    x.parentNode?.removeChild(x);
    this.childNodes.splice(next ? this.childNodes.indexOf(next) : this.childNodes.length, 0, x);
    x.parentNode = this;
  }
  appendChild(x: El) { this.insertBefore(x, null); }
  removeChild(x: El) {
    this.childNodes.splice(this.childNodes.indexOf(x), 1);
    x.parentNode = null;
  }
  all(): El[] { return [this, ...this.childNodes.flatMap((x) => x.all())]; }
  get props() { return (this as unknown as Record<string, Record<string, (e?: object) => void>>)[Object.keys(this).find((k) => k.startsWith('__reactProps'))!]!; }
  checkVisibility() { return true; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 80, bottom: 800, height: 800 }; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  setAttribute() {}
  removeAttribute() {}
  addEventListener() {}
  removeEventListener() {}
  scrollIntoView() {}
  contains(x: El) { return this.all().includes(x); }
  closest() { return this; }
  focus() {}
}

let root: { render(x: ReactNode): void; unmount(): void };
let body: El;
const heard: ((e: object) => void)[] = []; // what listens for a press anywhere on the page
beforeAll(async () => {
  const doc: Record<string, unknown> = { nodeType: 9, addEventListener: (type: string, f: (e: object) => void) => void (type === 'pointerdown' && heard.push(f)), removeEventListener() {}, visibilityState: 'visible', hasFocus: () => true };
  doc.createElement = (name: string) => new El(name.toUpperCase(), doc);
  doc.createElementNS = (_: string, name: string) => new El(name, doc);
  doc.createTextNode = (text: string) => Object.assign(new El('#text', doc), { nodeType: 3, nodeValue: text });
  body = new El('DIV', doc);
  // At each place of the page lies the text of the request, or what hides it.
  Object.assign(doc, { elementFromPoint: (_: number, y: number) => (y < page.cut ? body : readBox()?.firstChild), querySelectorAll: () => [], body: new El('BODY', doc), activeElement: null, documentElement: new El('HTML', doc), defaultView: globalThis });
  const store = { getItem: () => null, setItem() {}, removeItem() {}, length: 0, key: () => null };
  const none = class { observe() {} unobserve() {} disconnect() {} };
  const globals: Record<string, unknown> = { window: globalThis, document: doc, HTMLIFrameElement: none, ResizeObserver: none, localStorage: store, sessionStorage: store, innerWidth: 1440, innerHeight: 900, devicePixelRatio: 1, addEventListener() {}, removeEventListener() {}, requestAnimationFrame: () => 0, cancelAnimationFrame() {}, CSS: { escape: String }, IS_REACT_ACT_ENVIRONMENT: true };
  for (const [k, v] of Object.entries(globals)) vi.stubGlobal(k, v);
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: Date.parse('2026-12-22T14:00:00Z') });
});
beforeEach(async () => {
  const { createRoot } = await import('react-dom/client');
  root = createRoot(body as unknown as HTMLElement);
  markAllowAt(0);
  sent.length = 0;
});
afterEach(() => act(async () => root.unmount()));
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// The chat "Receipts" asks for one thing.
const modelOf = (requestId: string, command: string, facts: string[] = []) => {
  const now = Date.now();
  const day = stateDay('long', now);
  const item = { type: 'permission_request', requestId, tool: 'Bash', input: { command }, about: { place: 'Shop', branch: null, facts, tellsAll: true } } as TranscriptItem;
  day.transcripts.u = [...day.transcripts.u!.filter((e) => e.item.type !== 'permission_request'), { chatId: 'u', seq: 99, at: new Date(now).toISOString(), item }];
  return new Model(day.app, day.transcripts, new Set(), now);
};
type Draw = (requestId: string, command: string, sent: (requestId: string, allow: boolean) => Promise<boolean>, facts?: string[]) => Promise<ReactNode>;
const places: Record<string, Draw> = {
  Home: async (id, command, sent, facts) => {
    const { HomeNew } = await import('../home-new/HomeNew');
    const on = (a: { do: string; requestId?: string }) => (a.do === 'allow' || a.do === 'deny' ? sent(a.requestId!, a.do === 'allow') : undefined);
    const none = () => {};
    return createElement(HomeNew, { model: modelOf(id, command, facts), conn: { send: async () => null } as never, since: '2026-12-22T09:00:00Z', noAccount: null, opened: null, covered: 0, onOpen: none, onMap: none, onAll: none, onAct: on, onMerges: none });
  },
  'a card of the map': async (id, command, sent, facts) => {
    const { overChat } = await import('../map/next/over/Over');
    return overChat({ model: modelOf(id, command, facts), onOpenChat() {}, onAnswer: (_: string, requestId: string, allow: boolean) => sent(requestId, allow) } as never, 'u');
  },
  'the foot of a chat': async (id, command, sent, facts) => {
    const { Asks } = await import('./ChatFoot');
    const model = modelOf(id, command, facts);
    const run = (x: { requestId: string; allow: boolean }) => sent(x.requestId, x.allow);
    return createElement(Asks, { whole: true, model, c: model.chat('u')!, run, onAnswered() {} } as never);
  },
};

const sent: [string, boolean][] = [];
// The engine takes none of the answers, so the request stays and can be answered again.
const ask = async (place: string, id: string, command: string, facts?: string[]) => {
  const drawn = await places[place]!(id, command, async (...x) => (sent.push(x), false), facts);
  await act(async () => root.render(drawn));
  const folded = body.all().find((x) => x.props?.title === ('Answer it here' as never)); // Home opens another one only at a press
  if (folded) await click(folded);
};
const button = (name: string) => body.all().find((x) => x.nodeName === 'BUTTON' && x.textContent === name)!;
const click = (x: El, detail = 1) => act(async () => void (x.props.disabled || x.props.onClick!({ detail, preventDefault() {}, stopPropagation() {} })));
// at: where the pointer is, when that matters.
const press = async (name: string, detail = 1, at?: number) => {
  if (at !== undefined) for (const f of heard) f({ clientX: at, clientY: 0, target: button(name) });
  if (!button(name).props.disabled) button(name).props.onPointerDown!();
  await click(button(name), detail);
};
const later = () => act(async () => void vi.advanceTimersByTime(ALLOW_HOLD_MS + 100));
const readBox = () => body.all().filter((x) => ['All that it asks for', 'The first lines of what it asks for'].includes(x.props?.['aria-label'] as never)).at(-1);
const toEnd = async () => {
  const box = readBox()!;
  box.scrollTop = page.full - box.clientHeight;
  await act(async () => box.props.onScroll!());
  await later();
};

it.each(Object.keys(places))('%s: Allow allows once all was in sight, Deny denies, and no press counts for another request', async (place) => {
  Object.assign(page, { full: 100, cut: 60 });
  await ask(place, 'r0', 'ls');
  await later();
  await press('Allow'); // its first lines are cut off
  const long = place === 'the foot of a chat'; // the two others never allow a long one: the test below
  Object.assign(page, { full: long ? 2000 : 100, cut: 0 });
  await ask(place, 'r1', 'npm run build');
  await press('Allow'); // it was not there long enough
  await later();
  if (long) {
    await press('Allow'); // its end was not in sight
    await toEnd();
  }
  await press('Allow', 2);
  const held = { key: 'Enter', repeat: true, preventDefault: vi.fn(), stopPropagation() {} };
  button('Allow').props.onKeyDown!(held);
  expect(held.preventDefault).toHaveBeenCalled();
  expect(sent).toEqual([]);

  // While the button is down another request takes the place of the first, and all of it is in sight at once.
  for (const name of ['Allow', 'Deny']) button(name).props.onPointerDown!();
  page.full = 100;
  await ask(place, 'r2', 'rm -r build');
  for (const name of ['Allow', 'Deny']) await click(button(name));
  await press('Allow');
  expect(sent).toEqual([]);

  await later();
  await press('Deny');
  await later();
  await press('Allow');
  expect(sent).toEqual([['r2', false], ['r2', true]]);
});

it.each(['Home', 'a card of the map'])('%s: a command that is cut has no Allow, also when its box is scrolled or the app learns more of it', async (place) => {
  Object.assign(page, { full: 2000, cut: 0 });
  const never = async () => {
    await later();
    expect([button('Allow'), button('Read all of it').props.disabled]).toEqual([undefined, undefined]);
  };
  await ask(place, 'r1', 'a long command');
  await never();
  await toEnd();
  await never();
  await ask(place, 'r1', 'a long command', ['Deletes dist']);
  await never();
  await toEnd();
  await never();
  // Also when only a part of its last line is cut: nothing scrolls there.
  page.full = 806;
  await ask(place, 'r1', 'a long command');
  await never();
  // One that was short, and read, is cut once more is known of it.
  page.full = 100;
  await ask(place, 'r2', 'npm run build');
  await later();
  button('Allow').props.onPointerDown!();
  page.full = 2000;
  await ask(place, 'r2', 'npm run build', ['Deletes dist']);
  await never();
  expect(sent).toEqual([]);
  await press('Do not allow');
  expect(sent).toEqual([['r2', false]]);
});

it.each(Object.keys(places))('%s: what the app learns of a request after it was read shuts Allow again', async (place) => {
  const long = place === 'the foot of a chat';
  Object.assign(page, { full: long ? 2000 : 100, cut: 0 });
  const read = long ? toEnd : later;
  await ask(place, 'r1', 'npm run build');
  await read();
  button('Allow').props.onPointerDown!();
  await ask(place, 'r1', 'npm run build', ['Deletes dist']);
  await click(button('Allow')); // it began before he could read of it
  if (long) await later();
  await press('Allow');
  expect(sent).toEqual([]);
  await read();
  await press('Allow');
  expect(sent).toEqual([['r1', true]]);
});

it.each(['Home', 'a card of the map'])('%s: "Do not allow" takes no press of a pointer that only wanted to read all of it, wherever the card moves', async (place) => {
  Object.assign(page, { full: 2000, cut: 0 });
  await ask(place, 'r1', 'a long command');
  await act(async () => void vi.advanceTimersByTime(5000));
  await press('Read all of it', 1, 300);
  // The side opens, the card moves, and the other button is under the pointer: each press after a rest that Allow accepts.
  for (let i = 0; i < 4; i++) {
    await later();
    await press('Do not allow', 1, 303);
  }
  expect(sent).toEqual([]);
  await press('Do not allow', 1, 340); // he went there
  expect(sent).toEqual([['r1', false]]);
  await press('Read all of it', 1, 300);
  await later();
  await later();
  await later();
  await press('Do not allow', 1, 300); // or he waited
  expect(sent).toHaveLength(2);
});

const earlier: Record<string, (answer: (allow: boolean) => void) => Promise<ReactNode>> = {
  'the earlier Home': async (answer) => {
    const { Home } = await import('./Home');
    return createElement(Home, { model: modelOf('r1', 'a long command'), conn: { send: async () => null } as never, since: '2026-12-22T09:00:00Z', noAccount: null, onAct: (a) => a.do === 'allow' && answer(true), onMerges() {} });
  },
  'the earlier map': async (answer) => {
    const { Asks } = await import('../map/Asks');
    return createElement('div', null, createElement(Asks, { id: 'u', p: { requestId: 'r1', tool: 'Bash', input: { command: 'a long command' } }, of: 1, onMore() {}, onAnswer: answer }));
  },
};
it.each(Object.keys(earlier))('%s: "See what" opens all of it, and Allow waits until its end was in sight', async (place) => {
  Object.assign(page, { full: 2000, cut: 0 });
  const answer = vi.fn();
  const drawn = await earlier[place]!(answer);
  await act(async () => root.render(drawn));
  await click(button('See what'));
  await later();
  await press('Allow');
  expect(answer).not.toHaveBeenCalled();
  await toEnd();
  await press('Allow');
  expect(answer).toHaveBeenCalledWith(true);
});
