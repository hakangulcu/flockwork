// Allow and Deny wherever the new look shows a whole request: Home, a card of the map, the foot of a chat. React draws them for
// real on a page made of plain objects, so the effects run; a press calls what React keeps for that button.
import { act, createElement, type ReactNode } from 'react';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { TranscriptItem } from '../../shared/protocol';
import { ALLOW_HOLD_MS, markAllowAt } from '../allowGuard';
import { stateDay } from '../demo/map-states';
import { Model } from '../model';

// Every box is as high as the window; `full` is how high all of what it holds is.
const page = { full: 0 };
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
  offsetHeight = 40;
  clientWidth = 1440;
  clientHeight = 800;
  constructor(public nodeName: string, public ownerDocument: unknown) {}
  get tagName() { return this.nodeName; }
  get scrollHeight() { return page.full; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  get firstElementChild() { return this.firstChild; }
  get nextSibling() { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null; }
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
  getBoundingClientRect() { return { left: 0, top: 0, right: 80, bottom: 24 }; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  setAttribute() {}
  removeAttribute() {}
  addEventListener() {}
  removeEventListener() {}
  scrollIntoView() {}
  contains() { return false; }
  focus() {}
}

let root: { render(x: ReactNode): void; unmount(): void };
let body: El;
beforeAll(async () => {
  const doc: Record<string, unknown> = { nodeType: 9, addEventListener() {}, removeEventListener() {}, visibilityState: 'visible', hasFocus: () => true };
  doc.createElement = (name: string) => new El(name.toUpperCase(), doc);
  doc.createElementNS = (_: string, name: string) => new El(name, doc);
  doc.createTextNode = (text: string) => Object.assign(new El('#text', doc), { nodeType: 3, nodeValue: text });
  body = new El('DIV', doc);
  Object.assign(doc, { body, activeElement: body, documentElement: new El('HTML', doc), defaultView: globalThis });
  const store = { getItem: () => null, setItem() {}, removeItem() {}, length: 0, key: () => null };
  const none = class { observe() {} unobserve() {} disconnect() {} };
  for (const [k, v] of Object.entries({ window: globalThis, document: doc, HTMLIFrameElement: none, ResizeObserver: none, localStorage: store, sessionStorage: store, innerWidth: 1440, innerHeight: 900, devicePixelRatio: 1, addEventListener() {}, removeEventListener() {}, requestAnimationFrame: () => 0, cancelAnimationFrame() {}, CSS: { escape: String }, IS_REACT_ACT_ENVIRONMENT: true })) vi.stubGlobal(k, v);
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: Date.parse('2026-12-22T14:00:00Z') });
});
beforeEach(async () => {
  const { createRoot } = await import('react-dom/client');
  root = createRoot(body as unknown as HTMLElement);
  markAllowAt(0);
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// The chat "Receipts" asks for one thing.
const modelOf = (requestId: string, command: string) => {
  const now = Date.now();
  const day = stateDay('long', now);
  const item = { type: 'permission_request', requestId, tool: 'Bash', input: { command } } as TranscriptItem;
  day.transcripts.u = [...day.transcripts.u!.filter((e) => e.item.type !== 'permission_request'), { chatId: 'u', seq: 99, at: new Date(now).toISOString(), item }];
  return new Model(day.app, day.transcripts, new Set(), now);
};
type Draw = (requestId: string, command: string, sent: (requestId: string, allow: boolean) => Promise<boolean>) => Promise<ReactNode>;
const places: Record<string, Draw> = {
  Home: async (id, command, sent) => {
    const { HomeNew } = await import('../home-new/HomeNew');
    const on = (a: { do: string; requestId?: string }) => (a.do === 'allow' || a.do === 'deny' ? sent(a.requestId!, a.do === 'allow') : undefined);
    const none = () => {};
    return createElement(HomeNew, { model: modelOf(id, command), conn: { send: async () => null } as never, since: '2026-12-22T09:00:00Z', noAccount: null, opened: null, covered: 0, onOpen: none, onMap: none, onAll: none, onAct: on, onMerges: none });
  },
  'a card of the map': async (id, command, sent) => {
    const { overChat } = await import('../map/next/over/Over');
    return overChat({ model: modelOf(id, command), onAnswer: (_: string, requestId: string, allow: boolean) => sent(requestId, allow) } as never, 'u');
  },
  'the foot of a chat': async (id, command, sent) => {
    const { PermissionCard } = await import('./chat');
    return createElement(PermissionCard, { whole: true, requestId: id, tool: 'Bash', input: { command }, onAnswer: (allow: boolean) => void sent(id, allow) });
  },
};

it.each(Object.keys(places))('%s: Allow allows once all was in sight, Deny denies, and no press counts for another request', async (place) => {
  const sent: [string, boolean][] = [];
  // The engine takes none of them, so the request stays and can be answered again.
  const ask = async (id: string, command: string) => {
    const drawn = await places[place]!(id, command, async (...x) => (sent.push(x), false));
    await act(async () => root.render(drawn));
  };
  const button = (name: string) => body.all().find((x) => x.nodeName === 'BUTTON' && x.textContent === name)!;
  const click = (x: El, detail = 1) => act(async () => void (x.props.disabled || x.props.onClick!({ detail, preventDefault() {}, stopPropagation() {} })));
  const press = async (name: string, detail = 1) => {
    if (!button(name).props.disabled) button(name).props.onPointerDown!();
    await click(button(name), detail);
  };
  const later = () => act(async () => void vi.advanceTimersByTime(ALLOW_HOLD_MS + 100));
  const toEnd = async () => {
    const box = body.all().find((x) => x.props?.['aria-label'] === ('All that it asks for' as never))!;
    box.scrollTop = page.full - box.clientHeight;
    await act(async () => box.props.onScroll!());
  };

  page.full = 2000;
  await ask('r1', 'a long command');
  await later();
  await press('Allow'); // its end was not in sight
  await toEnd();
  await later();
  await press('Allow', 2);
  const held = { key: 'Enter', repeat: true, preventDefault: vi.fn(), stopPropagation() {} };
  button('Allow').props.onKeyDown!(held);
  expect(held.preventDefault).toHaveBeenCalled();
  expect(sent).toEqual([]);

  // While the button is down another request takes the place of the first, and all of it is in sight at once.
  for (const name of ['Allow', 'Deny']) button(name).props.onPointerDown!();
  page.full = 100;
  await ask('r2', 'rm -r build');
  const folded = body.all().find((x) => x.props?.title === ('Answer it here' as never)); // Home opens another one only at a press
  if (folded) await click(folded);
  for (const name of ['Allow', 'Deny']) await click(button(name));
  await press('Allow');
  expect(sent).toEqual([]);

  await later();
  await press('Deny');
  await later();
  await press('Allow');
  expect(sent).toEqual([['r2', false], ['r2', true]]);
  await act(async () => root.unmount());
});
