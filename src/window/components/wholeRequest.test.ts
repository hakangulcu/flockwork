// Allow and Deny wherever a request shows: Home and a card of the map, which show the first lines of a long one, the foot of a
// chat at the side, where all of it stands, and the earlier look. Also Merge, which has the same guard, and Enter in the field of a chat.
// React draws them for real on a page made of plain objects, so the effects run; a press calls what React keeps for that button.
import { act, createElement, type ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { TranscriptItem } from '../../shared/protocol';
import { ALLOW_HOLD_MS, markAllowAt } from '../allowGuard';
import { QUESTION, withBothDay } from '../demo/both-day';
import { makeDemo } from '../demo/data';
import { stateDay } from '../demo/map-states';
import { Model } from '../model';
import { composerOf, setDraft } from '../state/drafts';
import { initialState, reduce } from '../state/reducer';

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
  querySelector(): El | null { return this; }
  querySelectorAll() { return []; }
  setAttribute() {}
  removeAttribute() {}
  addEventListener() {}
  removeEventListener() {}
  scrollIntoView() { return Promise.resolve(); } // as in the Chromium of today
  contains(x: El) { return this.all().includes(x); }
  closest() { return this; }
  focus() {}
}

let root: { render(x: ReactNode): void; unmount(): void };
let body: El;
const heard: Record<string, ((e: object) => void)[]> = {}; // what listens on the whole page
beforeAll(async () => {
  const doc: Record<string, unknown> = { nodeType: 9, addEventListener: (type: string, f: (e: object) => void) => void (heard[type] ??= []).push(f), removeEventListener() {}, visibilityState: 'visible', hasFocus: () => true };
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
const aboutOf = (facts: string[]) => ({ place: 'Shop', folder: '/shop', branch: null, why: null, order: null, waits: [], facts, tellsAll: true });
const inputOf = (command: string | null) => command === null ? null : { command }; // null: the app never saw what it gets
const modelOf = (requestId: string, command: string | null, facts: string[] = []) => {
  const now = Date.now();
  const day = stateDay('long', now);
  const item = { type: 'permission_request', requestId, tool: 'Bash', input: inputOf(command), about: aboutOf(facts) } as TranscriptItem;
  day.transcripts.u = [...day.transcripts.u!.filter((e) => e.item.type !== 'permission_request'), { chatId: 'u', seq: 99, at: new Date(now).toISOString(), item }];
  return new Model(day.app, day.transcripts, new Set(), now);
};
type Draw = (requestId: string, command: string | null, sent: (requestId: string, allow: boolean) => Promise<boolean>, facts?: string[]) => Promise<ReactNode>;
const places: Record<string, Draw> = {
  Home: async (id, command, sent, facts) => {
    const { HomeNew } = await import('../home-new/HomeNew');
    const on = (a: { do: string; requestId?: string }) => (a.do === 'allow' || a.do === 'deny' ? sent(a.requestId!, a.do === 'allow') : undefined);
    const none = () => {};
    return createElement(HomeNew, { model: modelOf(id, command, facts), conn: { send: async () => null } as never, since: '2026-12-22T09:00:00Z', noAccount: null, opened: null, side: 700, covered: 0, onOpen: none, onMap: none, onAll: none, onAct: on, onMerges: none });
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
const ask = async (place: string, id: string, command: string | null, facts?: string[]) => {
  const drawn = await places[place]!(id, command, async (...x) => (sent.push(x), false), facts);
  await act(async () => root.render(drawn));
  const folded = body.all().find((x) => x.props?.title === ('Answer it here' as never)); // Home opens another one only at a press
  if (folded) await click(folded);
};
const button = (name: string) => body.all().find((x) => x.nodeName === 'BUTTON' && x.textContent === name)!;
const click = (x: El, detail = 1) => act(async () => void (x.props.disabled || x.props.onClick!({ detail, preventDefault() {}, stopPropagation() {} })));
// at: where the pointer is; else it goes to another place for each press.
let far = 1000;
const press = async (name: string, detail = 1, at = (far += 20)) => {
  for (const f of heard.pointerdown ?? []) f({ clientX: at, clientY: 0, target: button(name) });
  if (!button(name).props.disabled) button(name).props.onPointerDown!();
  await click(button(name), detail);
};
// Enter goes down and up; the click comes only when the button let it.
const enter = async (name: string) => {
  const e = { key: 'Enter', repeat: false, target: button(name), preventDefault: vi.fn(), stopPropagation() {} };
  Object.assign(document, { activeElement: e.target });
  for (const f of heard.keydown ?? []) f(e);
  button(name).props.onKeyDown!(e);
  if (!e.preventDefault.mock.calls.length) await click(button(name), 0);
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

const after = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
it.each(['Home', 'a card of the map'])('%s: "Do not allow" takes no press of a pointer that presses on after "Read all of it"', async (place) => {
  Object.assign(page, { full: 2000, cut: 0 });
  await ask(place, 'r1', 'a long command');
  await after(5000);
  await press('Read all of it', 1, 20);
  // The side opens, the card moves, and the other button is under the pointer, longer than any button has to rest.
  for (let i = 0; i < 30; i++) {
    await after(120);
    await press('Do not allow', 1, 23);
  }
  expect(sent).toEqual([]);
  await press('Do not allow', 1, 60); // he went there
  expect(sent).toEqual([['r1', false]]);
});

it.each(Object.keys(places))('%s: who presses on at Allow never allows the next request, and it looks shut as long as it is', async (place) => {
  Object.assign(page, { full: 100, cut: 0 });
  for (const by of ['the mouse', 'the keyboard']) {
    sent.length = 0;
    const go = async () => (by === 'the mouse' ? press('Allow', 1, 20) : enter('Allow'));
    await ask(place, `${by} 1`, 'npm test');
    await after(5000);
    await go();
    await ask(place, `${by} 2`, 'rm -r build');
    for (let i = 0; i < 20; i++) {
      await after(120);
      await go();
    }
    expect(sent).toEqual([[`${by} 1`, true]]);
    expect(button('Allow').props['aria-disabled']).toBe(true);
    await after(900); // refused, he waits one beat and no more
    expect(button('Allow').props['aria-disabled']).toBeUndefined();
    await go();
    expect(sent).toHaveLength(2);
  }
});

it.each([1000, 1500, 1900])('honest presses on what comes in the same place all count, one every %i ms', async (gap) => {
  Object.assign(page, { full: 100, cut: 0 });
  await after(5000);
  for (const i of [1, 2, 3, 4]) {
    await ask('the foot of a chat', `r${i}`, `npm test ${i}`);
    await after(gap);
    await press(i % 2 ? 'Allow' : 'Deny', 1, 20); // another action under a mouse that rests
    expect(sent).toHaveLength(i);
  }
});

it('a stray press of the mouse is not counted against one without mouse and key', async () => {
  Object.assign(page, { full: 100, cut: 0 });
  await ask('the foot of a chat', 'r1', 'npm test');
  await after(5000);
  await press('Allow', 1, 20);
  await ask('the foot of a chat', 'r2', 'npm run lint');
  await after(750);
  for (const f of heard.pointerdown ?? []) f({ clientX: 20, clientY: 0, target: button('Allow') });
  button('Allow').props.onPointerDown!(); // and it is let go beside the button
  await after(750);
  await click(button('Allow'), 0);
  expect(sent).toEqual([['r1', true], ['r2', true]]);
});

const earlier: Record<string, (answer: (allow: boolean) => void, command?: string | null) => Promise<ReactNode>> = {
  'the earlier Home': async (answer, command = 'a long command') => {
    const { Home } = await import('./Home');
    return createElement(Home, { model: modelOf('r1', command, ['Deletes dist']), conn: { send: async () => null } as never, since: '2026-12-22T09:00:00Z', noAccount: null, onAct: (a) => (a.do === 'allow' || a.do === 'deny') && answer(a.do === 'allow'), onMerges() {} });
  },
  'the earlier map': async (answer, command = 'a long command') => {
    const { Asks } = await import('../map/Asks');
    return createElement('div', null, createElement(Asks, { id: 'u', cwd: '/shop', p: { requestId: 'r1', tool: 'Bash', input: inputOf(command), about: aboutOf(['Deletes dist']) }, of: 1, onMore() {}, onAnswer: answer }));
  },
};
it.each(Object.keys(earlier))('%s: "See what" opens all of it, and Allow waits until its end was in sight', async (place) => {
  Object.assign(page, { full: 2000, cut: 0 });
  const answer = vi.fn();
  const drawn = await earlier[place]!(answer);
  await act(async () => root.render(drawn));
  await click(button('See what'));
  expect(readBox()!.textContent).toBe('ShopDeletes dista long command');
  await later();
  await press('Allow');
  expect(answer).not.toHaveBeenCalled();
  await toEnd();
  await press('Allow');
  expect(answer).toHaveBeenCalledWith(true);
});

it.each([...Object.keys(places), ...Object.keys(earlier)])('%s: a request of which the app never saw what it gets has Deny and no Allow, and says so', async (place) => {
  Object.assign(page, { full: 100, cut: 0 });
  if (places[place]) await ask(place, 'r1', null);
  else {
    const drawn = await earlier[place]!((allow) => sent.push(['r1', allow]), null);
    await act(async () => root.render(drawn));
  }
  await later();
  expect(['Allow', 'See what', 'Read all of it'].map(button)).toEqual([undefined, undefined, undefined]);
  expect(body.textContent).toContain('The app does not know what this would do');
  expect(body.textContent).not.toContain('null');
  await press('Deny');
  expect(sent).toEqual([['r1', false]]);
});

it('Merge: a press that began before a finding came, or before its verdict changed, does not count, also when the finding takes the place of "Comparing…" and nothing moves', async () => {
  const { MergeButton } = await import('../calm/task/MergeButton');
  const act_ = vi.fn();
  const m = { way: 'merge', base: 'main', at: { head: 'h', base: 'b' } };
  let verdict = { kind: 'ready', sign: 'ring', adds: ['tests still run'] };
  const show = (state: string, ...ids: string[]) => act(async () => root.render(createElement(MergeButton, { t: { id: 't', unheard: { state, answer: { findings: ids.filter((id) => id !== 'done').map((id) => ({ id, text: id })) }, earlier: [], done: { answer: { findings: ids.includes('done') ? [{ id: 'done', what: 'It deleted it', line: 'rm' }] : [] } } } }, m, verdict, merging: { doing: null, act: act_ } } as never)));
  await show('asking');
  await later();
  button('Merge into main').props.onPointerDown!();
  await show('answered', 'f1');
  await click(button('Merge into main'));
  await after(150);
  await press('Merge into main');
  await later();
  button('Merge into main').props.onPointerDown!();
  await show('answered', 'f1', 'f2'); // and one more
  await click(button('Merge into main'));
  await later();
  button('Merge into main').props.onPointerDown!();
  await show('answered', 'f1', 'f2', 'done'); // and one of the other question
  await click(button('Merge into main'));
  await later();
  button('Merge into main').props.onPointerDown!();
  verdict = { kind: 'checks', sign: 'cross', adds: [] }; // and the tests failed
  await show('answered', 'f1', 'f2', 'done');
  await click(button('Merge into main'));
  expect(act_).not.toHaveBeenCalled();
  await later();
  await press('Merge into main');
  expect(act_).toHaveBeenCalledTimes(1);
});

it('a held Enter sends nothing from the field of a chat, whoever put the words there', async () => {
  const { Composer } = await import('./chat');
  const model = modelOf('r1', 'ls');
  const c = { ...model.chat('u')!, state: 'idle', openRequests: undefined, needs: undefined };
  setDraft(composerOf('u'), 'Is it still so?');
  const run = vi.fn(async () => null);
  Object.assign(document, { activeElement: null, querySelector: () => null });
  await act(async () => root.render(createElement(Composer, { model, c, run } as never)));
  const key = (repeat: boolean) => act(async () => void body.all().find((x) => x.nodeName === 'TEXTAREA')!.props.onKeyDown!({ key: 'Enter', repeat, nativeEvent: {}, preventDefault() {} }));
  for (let i = 0; i < 3; i++) await key(true);
  expect(run).not.toHaveBeenCalled();
  await key(false);
  expect(run).toHaveBeenCalledWith({ type: 'send', chatId: 'u', text: 'Is it still so?' }, undefined);
});

/* two answers to one question, both built (both/) */

const bothDay = (which: string) => {
  const first = withBothDay(makeDemo(Date.now()), which, Date.now()).events.reduce(reduce, initialState);
  const projects = first.app!.projects.map((p) => ({ ...p, trusted: { at: '', folder: p.repoPath } }));
  return new Model({ ...first.app!, projects }, first.transcripts, new Set(), Date.now());
};
// says: what the engine answers. What it is not asked for here never gets an answer.
const drawBoth = async (model: Model, drawn: (run: (x: { type: string }) => unknown) => ReactNode, says: Record<string, (x: { type: string }) => unknown> = {}) => {
  const { bothDoes, BothDoing } = await import('../both/acts');
  const went: object[] = [];
  const say = vi.fn();
  const run = (x: { type: string }) => {
    if (['go_both', 'keep_one'].includes(x.type)) went.push(x);
    return says[x.type] ? Promise.resolve(says[x.type]!(x)) : new Promise(() => {});
  };
  const does = bothDoes({ model: () => model, run: run as never, say, see() {}, kept: new Set() });
  await act(async () => root.render(createElement(BothDoing, { value: does }, drawn(run))));
  await later();
  return { went, say };
};
const sideOf = (model: Model, run: unknown) => ({ model, run, conn: { send: () => new Promise(() => {}), subscribe: () => () => {} }, project: 'all', width: 900, room: { min: 700, max: 1100 }, whole: false, far: null, tasks: { starting: new Set() }, heard: {}, onGo() {}, onTurn() {}, onWhole() {} });
const lost = { blockers: [{ text: 'the worktree has uncommitted changes (1)', items: ['a.css'], fix: 'Commit them.' }], ignored: [], checkedAt: 'now', text: 'The worktree was kept. The task stays open. Its chats were stopped; write to one to go on.' };

it('the page of one of two has Keep and nothing that merges or finishes it, and Keep keeps that one', async () => {
  const model = bothDay('rest');
  const t = model.task('b-cart')!;
  const { TaskSide } = await import('../calm/task/TaskSide');
  const ready = { way: 'merge', base: 'main', branch: t.branch, step: 'ready', at: { head: 'h', base: 'b' }, commits: 2, behind: false, conflicts: [], unfinished: false, blocker: null, link: null, running: null, waitsFor: [], looked: [] };
  const { went, say } = await drawBoth(model, (run) => createElement(TaskSide, { s: sideOf(model, run), thing: { kind: 'task', id: t.id }, t } as never), { get_merge: () => ready, keep_one: () => lost });
  await click(body.all().find((x) => x.props?.['aria-label'] === (`More of ${t.name}` as never))!);
  const names = body.all().flatMap((x) => (x.nodeName === 'BUTTON' ? [x.textContent] : []));
  expect(names).toEqual(expect.arrayContaining(['Keep this one', 'Stop everyone']));
  expect(names.filter((x) => /finish|merge|push/i.test(x))).toEqual([]);
  await press('Keep this one');
  expect(went).toEqual([{ type: 'keep_one', taskId: 'b-cart' }]);
  // Refused, with its foot out of sight as everything is on this page: the app says it, and that its chats were stopped.
  expect(say).toHaveBeenCalledWith('Nothing was closed: Side panel has work that is nowhere else. Its chats were stopped; write to one to go on.', expect.objectContaining({ label: 'Side by side' }));
  expect(body.textContent).toContain('Its chats were stopped; write to one to go on.');
  await later();
  await press('Keep Dialog anyway');
  expect(went[1]).toEqual({ type: 'keep_one', taskId: 'b-cart', anyway: true });
});

it('side by side: each Keep keeps the one that stands above it', async () => {
  const model = bothDay('rest');
  const { PairSide } = await import('../both/PairSide');
  const { pairOf, pairThing } = await import('../both/words');
  const two = pairOf(model, model.task('b-cart'))!;
  const { went } = await drawBoth(model, (run) => createElement(PairSide, { s: sideOf(model, run), thing: pairThing(two[0]), two } as never), { keep_one: () => lost });
  const second = body.all().filter((x) => x.nodeName === 'BUTTON' && x.textContent === 'Keep this one')[1]!;
  second.props.onPointerDown!();
  await click(second);
  expect(went).toEqual([{ type: 'keep_one', taskId: 'b-cart2' }]);
});

it.each(['the open chat', 'Home'])('%s: Build both gives the upper answer to this chat and the lower one to the copy', async (place) => {
  const model = bothDay('ask');
  const [{ ChatFoot }, { HomeNew }] = [await import('../calm/chat/ChatFoot'), await import('../home-new/HomeNew')];
  const none = () => {};
  const { went } = await drawBoth(model, (run) => place === 'Home'
    ? createElement(HomeNew, { model, conn: { send: async () => null } as never, since: new Date(0).toISOString(), noAccount: null, opened: null, side: 700, covered: 0, onOpen: none, onMap: none, onAll: none, onAct: none, onMerges: none })
    : createElement(ChatFoot, { model, c: model.chat('b-one')!, run, own: false, draft: null, onAnswered: none } as never));
  const row = body.all().find((x) => x.nodeName === 'BUTTON' && x.textContent.startsWith('Build both, then choose'))!;
  row.props.onPointerDown!();
  await click(row);
  expect(went).toEqual([{ type: 'go_both', chatId: 'b-one', requestId: QUESTION, here: 'Dialog (Recommended)', there: 'Side panel' }]);
});

it('the question of Finish goes away again, on Cancel and with its answer', async () => {
  const { Steps } = await import('../calm/task/End');
  const show = (finishing: object) => act(async () => root.render(createElement(Steps, { trust: null, run: async () => null, t: { id: 't', status: 'open', worktreePath: '/shop' }, finishing } as never)));
  await show({ asking: true });
  expect(body.textContent).toContain('Finish this branch?');
  await show({ asking: false });
  expect(body.textContent).toBe('');
});
