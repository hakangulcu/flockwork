// While the small window shows, the whole one is still there behind it, and a page can be behind another one, and the side can be hidden. React runs the effects of both for real, on a page that is
// only what these need of one.
import { act, createElement, Suspense, useEffect, useState, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { AppState, Chat } from '../../shared/protocol';
import { useMerge, useMergeAgain } from '../calm/task/useMerge';
import { makeDemo } from '../demo/data';
import type { Task } from '../../shared/protocol';
import { awayFromHome, useAway, useForgets, useVisit } from '../home-new/visit';
import { useKeysOut } from '../components/Screen';
import { Splitter } from '../components/Splitter';
import { focusBack } from '../focus';
import { withProjects } from '../demo/projects-day';
import { Model } from '../model';
import { useColumns } from '../projects/useColumns';
import { useDays } from '../projects/useDays';
import { ChatSide } from '../side/ChatSide';
import type { SideProps } from '../side/parts';
import { keyOf, type Thing } from '../side/thing';
import { useSide } from '../side/useSide';
import { loadedAhead } from '../state/ahead';
import { useLookedAt } from '../state/look-back';
import { InFront, isLate, useInFront, useLooks } from '../state/looks';
import { useAllMerges, useMerges } from '../state/merges';
import { isOpened } from '../state/opened';
import { initialState, reduce } from '../state/reducer';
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

it('what git called ready is asked again after a minute while the window shows, one at a time, and stays ready meanwhile; the rest is not', async () => {
  const start = START + 24 * 60 * 60_000;
  const asked: string[] = [];
  let answer: ((step: string) => void) | null = null;
  const conn = { send: (x: { taskId: string }) => (asked.push(x.taskId), new Promise((done) => (answer = (step) => done({ step, way: 'merge' })))) } as never;
  const asks = ['a', 'b', 'c'].map((x) => ({ taskId: x, key: `${x} 1` }));
  let ready: string[] = [];
  const Page = () => {
    ready = [...useMerges(conn, asks, true, 'then')].flatMap(([key, m]) => (m.step === 'ready' ? [key[0]!] : [])).sort();
    return null;
  };
  const at = (sec: number) => (vi.setSystemTime(start + sec * 1000), act(async () => root.render(createElement(Page))));
  const say = (step: string) => act(async () => answer!(step));
  const news = () => asked.splice(0);
  await at(0);
  for (const step of ['ready', 'empty', 'ready']) await say(step);
  expect([news(), ready]).toEqual([['a', 'b', 'c'], ['a', 'c']]);
  await at(59);
  expect(news()).toEqual([]);
  Object.assign(document, { visibilityState: 'hidden' });
  await at(300);
  expect(news()).toEqual([]);
  Object.assign(document, { visibilityState: 'visible' });
  await at(301);
  expect([news(), ready]).toEqual([['a'], ['a', 'c']]);
  await say('conflict');
  expect([news(), ready]).toEqual([['c'], ['c']]);
  await say('ready');
  await at(302);
  expect([news(), ready]).toEqual([[], ['c']]);
});

it('the open page of a task asks again as Home does: each minute what git called ready, and at once after a merge in its project', async () => {
  const start = START + 25 * 60 * 60_000;
  const demo = makeDemo(start).events.reduce(reduce, initialState).app!;
  const t = demo.tasks.find((x) => x.status === 'open' && x.branch && x.coderChatId)!;
  const state: AppState = { ...demo, tasks: [t], chats: demo.chats.filter((c) => c.id === t.coderChatId).map((c) => ({ ...c, state: 'idle', step: null, lastTurnAt: new Date(start).toISOString() })) };
  const other = { ...t, id: 'other', merged: { head: 'x', at: new Date(start).toISOString() } };
  let [step, asked] = ['ready', 0];
  const run = async () => (asked++, { step, way: 'merge' }) as never;
  let says: string | undefined;
  const Page = ({ app }: { app: AppState }) => {
    const model = new Model(app, {}, new Set(), start);
    const merging = useMerge(t, model.chat(t.coderChatId), run);
    useMergeAgain(merging, model, t, true);
    says = merging.m?.step;
    return null;
  };
  const at = (sec: number, app = state, hidden = false) => (vi.setSystemTime(start + sec * 1000), act(async () => root.render(createElement(Behind, { value: hidden }, createElement(Page, { app })))));
  const news = () => ((n) => ((asked = 0), n))(asked);
  await at(0);
  expect([says, news()]).toEqual(['ready', 1]);
  await at(59);
  expect(news()).toBe(0);
  step = 'conflict';
  await at(61, state, true);
  expect(news()).toBe(0);
  await at(61);
  expect([says, news()]).toEqual(['conflict', 1]);
  await at(200);
  expect(news()).toBe(0);
  step = 'ready';
  await at(201, { ...state, tasks: [...state.tasks, other] });
  expect([says, news()]).toEqual(['ready', 1]);
});

it('Home counts anew each time it opens, and what the map knows already stays until git says something else', async () => {
  const answers: ((step: string) => void)[] = [];
  const conn = { send: () => new Promise((done) => answers.push((step) => done({ step, way: 'merge' }))) } as never;
  const say = (step: string) => act(async () => answers.shift()!(step));
  let ready: string[] = [];
  const Page = ({ asks, shows, onMerges }: { asks: string[]; shows: boolean; onMerges: ReturnType<typeof useAllMerges>[1] }) => {
    const merges = useMerges(conn, asks.map((key) => ({ taskId: key.split(' ')[0]!, key })), shows, 'now');
    useEffect(() => void (merges.size && onMerges(merges)), [merges, onMerges]);
    return null;
  };
  const App = ({ home, asks }: { home: boolean; asks: string[] }) => {
    const [all, onMerges] = useAllMerges();
    ready = [...all].flatMap(([key, m]) => (m.step === 'ready' ? [key] : [])).sort();
    return [createElement(Page, { key: 'map', asks, shows: !home, onMerges }), home && createElement(Page, { key: 'home', asks, shows: true, onMerges })];
  };
  const show = (home: boolean, asks: string[]) => act(async () => root.render(createElement(App, { home, asks })));
  await show(false, ['a 1', 'b 1', 'c 1']);
  for (let n = 0; n < 3; n++) await say('ready');
  await show(true, ['a 1', 'b 1', 'c 1']);
  await say('ready'); // the first of three
  expect(ready).toEqual(['a 1', 'b 1', 'c 1']);
  await say('blocked');
  expect(ready).toEqual(['a 1', 'c 1']);
  await show(false, ['a 1', 'b 1', 'c 1']);
  expect(ready).toEqual(['a 1', 'c 1']);
  // Somebody worked on c since. The map asks only about that one, and still has its old word about b.
  await show(false, ['a 1', 'b 1', 'c 2']);
  answers.shift(); // of the Home that is gone
  await say('blocked');
  expect([ready, answers.length]).toEqual([['a 1'], 0]);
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

it('on All projects each keeps its place while he looks, and gets it anew after half an hour without a look; in front not while somebody asks', async () => {
  const start = START + 1000 * 60_000;
  vi.setSystemTime(start);
  const [first] = withProjects(makeDemo(start), 'five', start).events;
  let state = (first as { state: AppState }).state;
  const ids = state.projects.map((p) => p.id);
  const [none, NO_MERGES] = [{ folded: [], opened: [], hidden: [] }, new Map()];
  let whole: readonly string[] = [];
  const Page = () => {
    ({ whole } = useColumns(new Model(state, {}, new Set(), Date.now()), NO_MERGES, none, ids, 2, false));
    return null;
  };
  const at = (min: number, front: string | null = 'all') => (vi.setSystemTime(start + min * 60_000), act(async () => root.render(createElement(InFront, { value: front }, createElement(Page)))));
  const change = (name: string, x: Partial<AppState['chats'][number]>) => (state = { ...state, chats: state.chats.map((c) => (c.name === name ? { ...c, ...x } : c)) });
  await at(0);
  const came = whole;
  expect(came.slice(0, 2)).toEqual(['atlas', 'little-shop']); // who needs him, as there are more than two
  change('Offline sync', { state: 'asked_you' });
  await at(29);
  expect(whole).toEqual(came);
  await at(31); // somebody asks
  expect(whole).toEqual(came);
  await at(35, null);
  await at(62); // it was covered, and comes back
  expect(whole.slice(0, 3)).toEqual(['harbor', 'atlas', 'little-shop']);
});

it('the strip of a project comes when its own answer is there, and stands at once when he comes back', async () => {
  const [first] = makeDemo(Date.now()).events;
  const model = new Model((first as { state: AppState }).state, {}, new Set(), Date.now());
  const answers = new Map<string, () => void>();
  const conn = { send: ({ projectId }: { projectId: string }) => new Promise((ok) => answers.set(projectId, () => ok({ projectId, from: '', to: '', chats: [] }))) } as never;
  let seen: string[] = [];
  const Page = () => ((seen = [...useDays(conn, model, ['slow', 'quick', 'last'], []).keys()]), null);
  const show = async (key: string) => {
    await act(async () => root.render(createElement(InFront, { value: 'all', key }, createElement(Page))));
    await act(async () => void (await new Promise((ok) => setTimeout(ok, 5))));
  };
  await show('first');
  await act(async () => answers.get('quick')!());
  expect(seen).toEqual(['quick']);
  await act(async () => answers.get('last')!());
  expect(seen).toEqual(['quick', 'last']); // the slow one holds nobody back
  await show('again');
  expect(seen).toEqual(['quick', 'last']);
});

// The side as the App has it, with one field in it. key: another window, as after a restart.
const LEAD: Thing = { kind: 'chat', id: 'lead' };
const TASK: Thing = { kind: 'task', id: 'task' };
const both = { chats: [{ id: 'lead' }], tasks: [{ id: 'task', status: 'open' }], removedChats: [], accounts: [], projects: [], ownScreen: {} } as unknown as AppState;
let side: ReturnType<typeof useSide>;
let type: (text: string) => void;
let field = '';
const Field = () => {
  const [typed, setTyped] = useState('');
  [field, type] = [typed, setTyped];
  return null;
};
const Window = ({ app }: { app: AppState }) => {
  side = useSide(app, new Set(), 'home', 1440, () => {});
  return side.drawn && createElement(Field, { key: keyOf(side.drawn) });
};
const opens = (key: string, app = both) => act(async () => root.render(createElement(Window, { key, app })));

it('the side is hidden and comes back as it was, with what he typed; hidden over a restart nothing of it is drawn before he shows it, and a press on a card shows it', async () => {
  await opens('one');
  await act(async () => side.open(LEAD));
  await act(async () => (side.onGo(TASK), side.onWhole(true)));
  await act(async () => type('half a sentence'));
  await act(async () => side.onHide());
  expect([side.shown, side.covers, side.thing, side.width, field]).toEqual([null, 0, TASK, 700, 'half a sentence']);
  await act(async () => side.onShow());
  expect([side.shown, side.far, side.whole, field]).toEqual([TASK, LEAD, true, 'half a sentence']);
  await act(async () => side.onHide());
  await opens('two');
  expect([side.off, side.thing, side.drawn]).toEqual([true, TASK, null]);
  await act(async () => side.open(LEAD));
  expect([side.off, side.shown]).toEqual([false, LEAD]);
});

it('what is gone while the side is hidden is not shown again, nor what he had come by before it', async () => {
  await opens('three');
  await act(async () => (side.open(LEAD), side.onGo(TASK)));
  await act(async () => side.onHide());
  await opens('three', { ...both, tasks: [] });
  expect([side.thing, side.lost]).toEqual([null, true]);
  await act(async () => side.onShow());
  expect(side.shown).toBe(null);
});

it('a task that only stands there again after a restart was not opened by him; shown again by his press it was', async () => {
  kept.set('side:paths', JSON.stringify({ home: [{ kind: 'task', id: 'old' }] }));
  kept.set('side:hidden', 'true');
  await opens('old', { ...both, tasks: [{ id: 'old', status: 'open' }] } as unknown as AppState);
  expect(isOpened('old')).toBe(false);
  await act(async () => side.onShow());
  expect(isOpened('old')).toBe(true);
});

it('beside the open list the side gives way, but not over the whole window; the width that he chose stays until he really drags its edge or moves it with a key', async () => {
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => (f(), 1));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  kept.set('size:side', '1020');
  let edge: Record<string, (e: object) => void> = {};
  const Edge = () => ((edge = Splitter({ edge: 'left', label: '', size: side.width, limits: side.room, onSize: side.onWidth }).props), null);
  const Page = ({ list }: { list: boolean }) => {
    side = useSide(both, new Set(), 'home', list ? 1184 : 1440, () => {}, 1440);
    return createElement(Edge);
  };
  const list = (on: boolean) => act(async () => root.render(createElement(Page, { key: 'edge', list: on })));
  const drag = (...xs: number[]) =>
    act(async () => {
      edge.onPointerDown!({ button: 0, clientX: 576, currentTarget: { setPointerCapture() {} } });
      for (const clientX of xs) edge.onPointerMove!({ clientX });
      edge.onPointerUp!({});
    });
  const key = (k: string) => act(async () => edge.onKeyDown!({ key: k, preventDefault() {} }));
  await list(true);
  await act(async () => side.open(LEAD));
  expect(side.width).toBe(864);
  await act(async () => side.onWhole(true));
  expect(side.width).toBe(1020);
  await act(async () => side.onWhole(false));
  for (const does of [() => drag(), () => drag(576), () => drag(578, 577), () => drag(500), () => key('ArrowLeft')]) {
    await does();
    await list(false);
    expect([does.toString(), side.width]).toEqual([does.toString(), 1020]);
    await list(true);
  }
  await drag(676);
  expect(side.width).toBe(764);
  await key('ArrowRight');
  await list(false);
  expect(side.width).toBe(744);
});

it('when the side or the whole window comes back, or a dialog shuts, the keys go into the terminal again, but never while its chat waits for him in any way: then beside it', async () => {
  vi.stubGlobal('HTMLElement', class {});
  vi.stubGlobal('ResizeObserver', class {});
  const accounts = [{ id: 'acc', name: 'Work', provider: 'claude', look: { color: 'blue', icon: 'person' }, models: [] }];
  // Whether the terminal of a chat in this state is marked as one that waits, as the side draws it.
  const waits = (x: Partial<Chat>) => {
    const c = { id: 'lead', name: 'lead', projectId: 'p', taskId: null, parentId: null, accountId: 'acc', cwd: '/x', runs: 'screen', state: 'working', quietSince: null, ...x } as Chat;
    const model = new Model({ accounts, limits: [], projects: [], tasks: [], chats: [c], removedChats: [], messages: [], pairs: [], rules: [], ownScreen: { claude: true } } as unknown as AppState, {}, new Set(), START);
    const html = renderToStaticMarkup(createElement(ChatSide, { s: { model, whole: true, room: [300, 900], width: 460, draft: null, tasks: {} } as unknown as SideProps, thing: { kind: 'chat', id: 'lead' }, c }));
    return /<div class="s-term".* data-waits=/.test(html);
  };
  // What has the keys of a terminal, in its frame, in the side.
  const terminalOf = (marked: boolean) => {
    const make = (name: string, is: string[], up?: { closest(sel: string): unknown }) => {
      const el = { name, isConnected: true, checkVisibility: () => true, querySelectorAll: () => [], querySelector: () => null, focus: () => void Object.assign(document, { activeElement: el }), blur: () => void Object.assign(document, { activeElement: null }), closest: (sel: string): unknown => (sel.split(',').some((x) => is.includes(x)) ? el : (up?.closest(sel) ?? null)) };
      return Object.setPrototypeOf(el, HTMLElement.prototype) as typeof el;
    };
    return make('terminal', ['.xterm'], make('beside', ['.s-term', ...(marked ? ['[data-waits]', '.s-term[data-waits]'] : [])], make('side', ['.c-side'])));
  };
  await opens('four');
  const now = () => (document.activeElement as unknown as { name: string } | null)?.name;
  const keysAfter = async (x: Partial<Chat>) => {
    const terminal = terminalOf(waits(x));
    await act(async () => side.open(LEAD));
    terminal.focus(); // he was in it
    await act(async () => side.onHide());
    expect(document.activeElement).toBe(null);
    await act(async () => side.onShow());
    const all = [now()];
    // Back from the small window nothing has them. After a dialog the browser itself has given them back already.
    for (const from of [terminal.blur, terminal.focus]) {
      from();
      focusBack(terminal as unknown as Element);
      await new Promise((done) => setTimeout(done));
      all.push(now());
    }
    return all;
  };
  expect(await keysAfter({})).toEqual(['terminal', 'terminal', 'terminal']);
  for (const x of [{ state: 'needs_permission' }, { state: 'asked_you' }, { needs: [{ id: 'n', what: 'Sign in', at: new Date(START).toISOString() }] }, { screenWaits: 'It asks first' }, { state: 'account_limit' }] as unknown as Partial<Chat>[])
    expect([x, await keysAfter(x)]).toEqual([x, ['beside', 'beside', 'beside']]);
});

it('a question that opens while the keys are in the terminal by themselves gets them out, beside it, but not once he typed or clicked there', async () => {
  vi.stubGlobal('HTMLElement', class {});
  const on = new Map<string, (e: object) => void>();
  const beside = { name: 'beside', focus: () => void Object.assign(document, { activeElement: beside }) };
  const terminal = Object.assign(new HTMLElement(), { name: 'terminal', closest: (sel: string) => (sel === '.xterm' ? terminal : beside), focus: () => void Object.assign(document, { activeElement: terminal }) }) as HTMLElement;
  const box = { current: { contains: (x: unknown) => x === terminal, addEventListener: (type: string, f: (e: object) => void) => on.set(type, f), removeEventListener() {} } as unknown as HTMLElement };
  const Live = ({ asks }: { asks: boolean }) => (useKeysOut(box, asks), null);
  const show = (key: string, asks: boolean) => act(async () => root.render(createElement(Live, { key, asks })));
  const keysAfter = async (key: string, before: () => void) => {
    await show(key, false);
    terminal.focus();
    before();
    await show(key, true);
    return (document.activeElement as unknown as { name: string }).name;
  };
  const does = (type: string, e = {}) => on.get(type)!(e);
  expect(await keysAfter('opened', () => {})).toBe('beside');
  expect(await keysAfter('held', () => does('keydown', { repeat: true }))).toBe('beside'); // the Enter that opened it, still down
  expect(await keysAfter('typed', () => does('keydown'))).toBe('terminal');
  expect(await keysAfter('clicked', () => does('pointerdown'))).toBe('terminal');
  expect(await keysAfter('away', () => (does('keydown'), does('focusout')))).toBe('beside'); // to another app and back
  await show('there', true); // "Open its terminal", at a question that was there
  terminal.focus();
  await show('there', true);
  expect(document.activeElement).toBe(terminal);
});

it('a chat in full size over Home is no look at Home: a question of the night is still fresh when that is shut', async () => {
  const none = new Set<string>();
  let been = 0;
  const Home = ({ since, now }: { since: string; now: number }) => ((been = useVisit(since, none, now).been), null);
  const at = (min: number, since: string, front: string | null) => (vi.setSystemTime(START + min * 60_000), act(async () => root.render(createElement(InFront, { value: front }, createElement(Home, { since, now: START + min * 60_000 })))));
  await at(0, 'evening', 'home');
  await at(30, 'evening', null);
  await at(600, 'morning', null);
  await at(610, 'morning', 'home');
  expect(been).toBe(START);
  await at(700, 'noon', 'home');
  expect(been).toBe(START + 610 * 60_000);
});

it('a check that failed again after all had passed is news on Home, also when they passed while he was on another page', async () => {
  const demo = makeDemo(START).events.reduce(reduce, initialState).app!;
  const [t] = demo.tasks;
  const modelOf = (failed: string | null) => new Model({ ...demo, tasks: [{ ...t!, pull: { repo: 'demo/app', number: 1 }, pullNews: { at: new Date(START).toISOString(), failed: failed ? { of: failed, count: 1, at: new Date(START).toISOString() } : null, asks: null } } as Task] }, {}, new Set(), START);
  let away: readonly string[] = [];
  const Home = () => ((away = useAway()), null);
  const App = ({ model, home }: { model: Model; home: boolean }) => (useForgets(model), home ? createElement(Home) : null);
  const show = (failed: string | null, home: boolean) => act(async () => root.render(createElement(App, { model: modelOf(failed), home })));
  await show('a', true);
  await act(async () => awayFromHome({ key: `pull ${t!.id}`, matter: ['failed'] }));
  expect(away).toEqual([`pull ${t!.id}\nfailed`]);
  await show('a', false);
  await show(null, false);
  await show('b', true);
  expect(away).toEqual([]);
});

it('a page whose file was loaded ahead is there with the first drawing, and one that he came to before that stays the same when its file is there', async () => {
  const seen: string[] = [];
  const Said = ({ text }: { text: string }) => (seen.push(text), null);
  const Home = ({ text }: { text: string }) => (useEffect(() => void seen.push('began'), []), createElement(Said, { text }));
  let tries = 0;
  const load = async () => {
    if (!tries++) throw new Error('no file yet');
    return Home;
  };
  const Page = loadedAhead(load);
  const show = (page: ReactNode) => act(async () => root.render(createElement(Suspense, { fallback: createElement(Said, { text: 'nothing' }) }, page)));
  // The first try fails, and nobody hears of it: it is loaded again when it is needed.
  await act(async () => Page.ahead());
  await show(null);
  await act(async () => Page.ahead());
  await show(createElement(Page, { text: 'the page' }));
  expect(seen).toEqual(['the page', 'began']);

  await show(null);
  seen.length = 0;
  const Late = loadedAhead(async () => Home);
  await show(createElement(Late, { text: 'one' }));
  await show(createElement(Late, { text: 'two' }));
  expect(seen).toEqual(['nothing', 'one', 'began', 'two']);
});
