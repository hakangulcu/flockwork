// What stands around the map: the tabs, the page of all projects and the messages that wait.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { prerender } from 'react-dom/static';
import { describe, expect, it, vi } from 'vitest';
import type { Chat, Message, Task } from '../shared/protocol';
import { APP_QUIT } from '../shared/cuts';
import { boxOf, foldOf } from './allProjects';
import { keepInSight } from './components/openTab';
import { TopBar, tabsOf, type ListIs, type ProjectTab } from './components/TopBar';
import { ChatList } from './calm/list/ChatList';
import { runningCount } from './components/chrome';
import { Log, waiting } from './components/messages';
import { makeDemo } from './demo/data';
import { withMapDay } from './demo/map-day';
import { projectItems } from './calm/find/ThingMenus';
import { Model } from './model';
import { buildPaletteItems, filterPalette } from './palette';
import { blank } from './ruleDraft';
import { initialState, reduce } from './state/reducer';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const day = () => withMapDay(makeDemo(NOW), NOW, 50).events.reduce(reduce, initialState);
type App = ConstructorParameters<typeof Model>[0];
const modelOf = (app: App, transcripts = {}) => new Model(app, transcripts, new Set(), NOW);

// open: what he opened or shut himself, by its key in the list; the projects stand shut without it.
const drawnList = (model: Model, view: string, only: string | null = null, open: Record<string, boolean> = Object.fromEntries(model.projects.map((p) => [`all:${p.id}`, false]))) => {
  const nothing = () => {};
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => (k === 'list:open' ? JSON.stringify(open) : null) });
  const html = renderToStaticMarkup(createElement(ChatList, { model, view, shown: null, only, needsOnly: false, history: null, onOpen: nothing, onFull: nothing, onGo: nothing, onAsked: nothing, onOnly: nothing, onNeedsOnly: nothing, onHistory: nothing }));
  vi.unstubAllGlobals();
  return html;
};

describe('the tabs', () => {
  const projects: ProjectTab[] = [
    { id: 'p1', name: 'Shop', is: 'waiting', says: 'Asks you', needs: 2 },
    { id: 'p2', name: 'Scripts', is: 'done', says: 'Finished', needs: 0, found: true },
  ];
  const nothing = () => {};
  const props = { onGo: nothing, onOrder: nothing, onNew: nothing, onNewTask: nothing, onNewProject: nothing, onProjectSettings: nothing, onRecord: nothing, onSwitches: nothing, switches: () => true, onImport: nothing, onHistory: nothing, onPalette: nothing, night: false, onNight() {}, onSettings: nothing };
  const bar = (at: string | null, listIs?: ListIs) => renderToStaticMarkup(createElement(TopBar, { ...props, at, projects, listIs }));
  const tabs = (at: string | null) =>
    [...bar(at).matchAll(/<button[^>]*role="tab"[^>]*aria-selected="(\w+)" tabindex="(-?\d)"[^>]*>(.*?)<\/button>/g)].map((m) => [m[3]!.replace(/<[^>]*>/g, ' ').trim().replace(/\s+/g, ' '), m[1], m[2]]);

  it('mark the one that shows, and count what needs the user in each project', () => {
    expect(tabs('p1')).toEqual([['Home', 'false', '-1'], ['All projects', 'false', '-1'], ['Shop 2', 'true', '0'], ['Scripts', 'false', '-1']]);
  });

  it('say their state and their number in words to who does not see the sign', () => {
    const said = [...bar('p1').matchAll(/<button[^>]*role="tab"[^>]*?aria-label="([^"]*)"/g)].map((m) => m[1]);
    expect(said).toEqual(['Shop, 2 need you', 'Scripts, finished']);
  });

  it('say first who asks, else who works, and nothing while the engine is not connected', () => {
    const s = day();
    const signs = (offline: boolean) => {
      const model = new Model(s.app!, s.transcripts, new Set(), NOW, {}, offline);
      return new Set(tabsOf(model, model.projects).map((t) => `${t.is} ${t.needs > 0}`));
    };
    expect([signs(false), signs(true)]).toEqual([new Set(['waiting true']), new Set(['offline false'])]);
  });

  it('show the calm tick only where all went well and nothing needs the user', () => {
    const s = day();
    const rest: Chat = { ...s.app!.chats[0]!, state: 'idle', step: null, quietSince: null, waitingFor: null, agents: undefined, found: null, openElsewhere: false };
    const is = (x: Partial<Chat>) => {
      const model = modelOf({ ...s.app!, chats: [rest, { ...rest, id: 'other', ...x }] });
      return tabsOf(model, [model.project(rest.projectId)!])[0]!.is;
    };
    expect(is({})).toBe('done');
    expect(is({ state: 'asked_you' })).toBe('waiting');
    expect(is({ failedCommand: 'npm test' })).toBe('problem');
    expect(is({ state: 'asked_you', failedCommand: 'npm test' })).toBe('waiting');
  });

  it('have the sign that the project and the folded task have in the list of chats: of all there the one that matters most', () => {
    const s = day();
    const task: Task = { ...s.app!.tasks.find((t) => t.status === 'open')!, id: 'one', merged: null };
    const plain: Chat = { ...s.app!.chats[0]!, projectId: task.projectId, taskId: task.id, parentId: null, state: 'idle', step: null, quietSince: null, waitingFor: null, needs: undefined, openRequests: undefined, screenWaits: undefined, agents: [], failedCommand: undefined, words: undefined, limitResetsAt: null, found: undefined, openElsewhere: false };
    const quit = { chatId: 'cut', seq: 1, at: '2026-12-17T11:00:00Z', item: { type: 'note' as const, text: APP_QUIT } };
    const suggested: Task = { ...task, id: 'two', status: 'suggested' };
    // What matters most comes first. Each stands with all that come after it.
    const order: [string, Partial<Chat> | null, sign: string, words: string, still?: boolean][] = [
      ['asks', { state: 'asked_you' }, 'waiting', 'Asks you'],
      ['cut', { id: 'cut', state: 'finished_unread' }, 'waiting', 'Cut off'],
      ['suggested', null, 'waiting', 'Suggested'],
      ['failed', { state: 'crashed' }, 'crashed', 'Failed'],
      ['works', { state: 'working' }, 'working', 'At work'],
      ['problem', { failedCommand: 'npm test' }, 'problem', 'Finished, npm test failed'],
      ['silent', { state: 'working', quietSince: '2026-12-17T11:46:00Z' }, 'new', 'Silent', true],
      ['used up', { state: 'account_limit' }, 'new', 'Used up', true],
      ['finished', {}, 'done', 'Finished'],
    ];
    order.forEach(([name, , sign, words, still = false], i) => {
      const there = order.slice(i).flatMap(([id, x]) => (x ? [{ ...plain, id, name: id, ...x }] : []));
      const offers = name === 'suggested';
      const model = modelOf({ ...s.app!, chats: there, tasks: offers ? [task, suggested] : [task] }, { cut: [quit] });
      const project = model.project(task.projectId)!;
      const [tab] = tabsOf(model, [project]);
      expect([tab!.is, tab!.says, !!tab!.still], name).toEqual([sign, words, still]);
      const list = (view: string) => drawnList(model, view);
      const signOf = (html: string, id: string) => new RegExp(`data-tree-id="${id}"[^>]*>(?:<span class="wl-sign" role="img" aria-label="[^"]*">)?<(?:svg|i) class="cw-sign" data-is="(\\w+)"`).exec(html)?.[1];
      // Shut, a project has it; one that stands open has it at the piece. The list has fewer signs: silent and used up are both a ring,
      // and as long as somebody there is not done, a command that failed at the end of another chat is none.
      const inList = { waiting: 'asks', crashed: 'failed', working: 'works', problem: 'open', new: 'open' }[sign];
      expect(signOf(list('all'), `p:${project.id}`), `project: ${name}`).toBe(inList);
      if (!offers) expect(signOf(list(project.id), `t:${task.id}`), `task: ${name}`).toBe(inList ?? 'done'); // the suggested one is a row of its own
    });
  });

  it('have the button of the list at the left before them: it says what a press does, or why it does nothing now', () => {
    const button = (is?: ListIs) => /<button[^>]*aria-label="((?:Show|Hide) the list of chats)" title="([^"]*)"[^>]*?( disabled="")?>.*role="tab"/.exec(bar('all', is))?.slice(1);
    expect(button('hidden')).toEqual(['Show the list of chats', 'Show the list of chats (⌘F)', undefined]);
    expect(button('shown')).toEqual(['Hide the list of chats', 'Hide the list of chats', undefined]);
    expect(button('narrow')).toEqual(['Show the list of chats', expect.stringContaining('too narrow'), ' disabled=""']);
    expect(button()).toBeUndefined();
  });

  it('mark none on a page of its own, and stay in reach of the keyboard', () => {
    expect(tabs(null).map(([, on, stop]) => [on, stop])).toEqual([['false', '0'], ['false', '-1'], ['false', '-1'], ['false', '-1']]);
  });
});

it('the row of tabs brings the open one back when the window gets another width, and never while he scrolls it or goes along it with the keys', () => {
  const heard: Record<string, () => void> = {};
  let resize = () => {};
  vi.stubGlobal('innerWidth', 2324);
  vi.stubGlobal('ResizeObserver', class { constructor(f: () => void) { resize = f; } observe() {} disconnect() {} });
  const row = { addEventListener: (type: string, f: () => void) => void (heard[type] = f), removeEventListener() {} } as unknown as HTMLElement;
  const [bring, look] = [vi.fn(), vi.fn()];
  const end = keepInSight(row, { current: true }, bring, look);
  const narrower = (window: number) => (vi.stubGlobal('innerWidth', window), resize(), bring.mock.calls.length);
  expect(narrower(1054)).toBe(1);
  expect(narrower(1054)).toBe(2); // the count beside it came
  for (const type of ['wheel', 'focusin']) {
    const was = bring.mock.calls.length;
    heard[type]!();
    heard.scroll!();
    expect([type, narrower(innerWidth)]).toEqual([type, was]); // that count came while he scrolls
    expect([type, narrower(innerWidth - 10)]).toEqual([type, was + 1]);
  }
  expect(look).toHaveBeenCalledTimes(8);
  end();
  vi.unstubAllGlobals();
});

describe('the chats list', () => {
  const app = day().app!;
  const project = app.projects[0]!;
  const task = { ...app.tasks[0]!, id: 't1', projectId: project.id, status: 'open' as const };
  const chat = (id: string, more: Partial<Chat> = {}): Chat => ({ ...app.chats[0]!, id, name: id, projectId: project.id, taskId: null, parentId: null, found: null, closedAt: null, openElsewhere: false, ...more });
  const model = modelOf({
    ...app,
    tasks: [task],
    chats: [
      chat('lead', { taskId: 't1' }),
      chat('run', { parentId: 'lead', found: 'command' }),
      chat('alone'),
      chat('mine', { found: 'terminal' }),
      chat('sub', { parentId: 'mine', found: 'command' }),
      chat('far', { projectId: app.projects[1]!.id }),
      chat('helper', { parentId: 'far' }),
    ],
  });
  const nothing = () => {};
  const list = (view: string, only: string | null = null, of = model, open?: Record<string, boolean>) => [...drawnList(of, view, only, open).matchAll(/<h3>(?:<span class="on"[^>]*>)?([^<]+)|data-tree-id="[ct]:([^"]+)"/g)].map((m) => m[1]?.trim() ?? m[2]);

  it('has a row for each piece of work, and what he opens there shows its chats', () => {
    expect(list(project.id).sort()).toEqual(['Accounts', 'alone', 'helper', 'mine', 't1']);
    const open = list(project.id, null, model, { 't:t1': true, mine: true });
    expect(open.slice(open.indexOf('t1'), open.indexOf('t1') + 3)).toEqual(['t1', 'lead', 'run']);
    expect(open.slice(open.indexOf('mine'), open.indexOf('mine') + 3)).toEqual(['mine', 'mine', 'sub']); // the piece, then the chat that leads it
  });

  it('on Home a busy project stands open, and one that he shut stays shut', () => {
    expect(list('all', null, model, {})).toEqual(expect.arrayContaining(['t1', 'alone', 'far']));
    expect(list('all', null, model, { [`all:${project.id}`]: false })).toEqual(['far', 'Accounts']);
  });

  it('on Home holds the chats of all projects, whichever project he looked at last', async () => {
    const kept: Record<string, string> = { page: '"home"', view: JSON.stringify(project.id), 'tree:next': 'true' };
    const store = { getItem: (key: string) => kept[key] ?? null, setItem() {}, removeItem() {}, length: 0, key: () => null };
    const page = { visibilityState: 'visible', hasFocus: () => true, documentElement: { dataset: {}, classList: { contains: () => false } }, addEventListener() {} };
    for (const [k, v] of Object.entries({ devicePixelRatio: 1, innerWidth: 1440, innerHeight: 900, localStorage: store, sessionStorage: store, document: page, addEventListener() {} })) vi.stubGlobal(k, v);
    vi.resetModules();
    const first = (await import('./state/reducer')).initialState;
    Object.assign(first, makeDemo(NOW).events.reduce(reduce, initialState));
    const { App } = await import('./App');
    const conn = { send: async () => {}, subscribe: () => () => {}, onStatus: () => () => {}, close() {} };
    const { prelude } = await prerender(createElement(App, { conn, demo: '' } as unknown as Parameters<typeof App>[0]));
    const html = await new Response(prelude).text();
    vi.unstubAllGlobals();
    vi.resetModules();
    expect([...html.matchAll(/data-tree-id="p:([^"]+)"/g)].map((m) => m[1])).toEqual(first.app!.projects.map((p) => p.id));
  });

  it('says how many accounts there are, and at each one only its name', () => {
    const words = (html: string) => html.replace(/<[^>]*>/g, ' ').trim().replace(/\s+/g, ' ');
    const html = drawnList(model, 'all');
    expect(words(/<h3>Accounts.*?<\/h3>/.exec(html)![0])).toBe(`Accounts ${app.accounts.length}`);
    expect([...html.matchAll(/<button[^>]*data-tree-id="a:.*?<\/button>/g)].map((m) => words(m[0]))).toEqual(app.accounts.map((a) => a.name));
  });

  it('shows only the chats of the account he pressed, with the tasks and projects that hold one, and all of them again after', () => {
    const [one, two] = app.accounts.map((a) => a.id) as [string, string];
    const on = (id: string, accountId: string, more: Partial<Chat> = {}) => chat(id, { accountId, ...more });
    const of = modelOf({
      ...app,
      projects: app.projects.slice(0, 2),
      tasks: [task, { ...task, id: 't2' }, { ...task, id: 'offer', status: 'suggested' }, { ...task, id: 'over', status: 'done' }, { ...task, id: 'over2', status: 'done' }],
      chats: [
        on('lead', one, { taskId: 't1' }),
        on('code', two, { taskId: 't1', parentId: 'lead' }),
        on('other', one, { taskId: 't2' }),
        on('alone', two),
        on('asks', one, { state: 'asked_you' }),
        on('was', two, { taskId: 'over', closedAt: '2026-12-17T10:00:00Z' }),
        on('far', one, { projectId: app.projects[1]!.id }),
      ],
    });
    expect(list(project.id, two, of, { 't:t1': true })).toEqual([`${app.accounts[1]!.name} · ${project.name}`, 'alone', 't1', 'code', 'over', 'Accounts']);
    expect(list(project.id, null, of).sort()).toEqual(['Accounts', 'alone', 'asks', 'offer', 'over', 'over2', 't1', 't2']);
    const projects = (only: string | null) => [...drawnList(of, 'all', only).matchAll(/data-tree-id="p:([^"]+)"/g)].map((m) => m[1]);
    expect([projects(two), projects(null)]).toEqual([[], of.projects.map((p) => p.id)]); // the only one left says the account in its head
    // What each account has is said of all, whatever shows; and the press says what it does.
    const title = (only: string | null = null) => [one, two].map((id) => new RegExp(`data-tree-id="a:${id}"[^>]*title="([^"]*)"`).exec(drawnList(of, project.id, only))![1]);
    const [a, b] = app.accounts.map((x) => x.name);
    expect(title()).toEqual([`Show only the chats on ${a}: 3 chats in this project`, `Show only the chats on ${b}: 2 chats in this project`]);
    expect(title(two)).toEqual([title()[0], 'Show the chats of all accounts again']);
    expect(list(of.projects[1]!.id, two, of)).toEqual([`${b} · No chats here`, 'Accounts']);
  });

  it('Cmd+K names the group of the map too, so typing "terminal" finds those', () => {
    const items = buildPaletteItems({ model, projects: app.projects, view: 'all', shut: true, hasFolded: false, hasUnfolded: false, needingCount: 0 });
    const sub = (id: string) => items.find((x) => x.id === 'chat:' + id)!.sub;
    expect([sub('mine'), sub('alone'), sub('run')]).toEqual([expect.stringContaining('/ In your terminals'), expect.stringContaining('/ Shared chats'), expect.stringContaining(`/ ${task.name}`)]);
    expect(filterPalette(items, 'terminal').map((x) => x.id)).toContain('chat:mine');
  });

  it('Cmd+K and the menu of a tab lead to Switches, but not where they are off', () => {
    const ways = (m: Model) => buildPaletteItems({ model: m, projects: app.projects, view: 'all', shut: true, hasFolded: false, hasUnfolded: false, needingCount: 0 }).flatMap((x) => (x.action.type === 'switches' ? x.label : []));
    expect(ways(model)).toEqual(app.projects.filter((p) => !p.found).map((p) => `Switches of ${p.name}`));
    const off = modelOf({ ...app, rules: [{ ...blank({ level: 'project', projectId: project.id }), switches: false }] });
    expect(ways(off)).not.toContain(`Switches of ${project.name}`);
    const menu = (on: boolean) => projectItems({ onGo: nothing, onProjectSettings: nothing, onRecord: nothing, onSwitches: nothing, switches: () => on }, 'p').flatMap((x) => (x === 'line' ? [] : x.label));
    expect([menu(true).includes('Switches'), menu(false).includes('Switches')]).toEqual([true, false]);
  });
});

describe('all projects', () => {
  it('has each chat once: in the card of its task, as a card of its own, or counted as quiet; what needs the user first', () => {
    const s = day();
    const model = modelOf(s.app!, s.transcripts);
    for (const p of model.projects) {
      const b = boxOf(model, p, new Map());
      const chats = model.chats.filter((c) => c.projectId === p.id && model.live(c));
      expect(b.cards.flatMap((c) => c.who).reduce((n, w) => n + w.chats, 0) + b.quiet, p.name).toBe(chats.length);
      expect(b.needs, p.name).toBe(chats.filter((c) => model.needsYou(c)).length);
      expect(b.cards.map((c) => c.needs), p.name).toEqual(b.cards.map((c) => c.needs).sort((x, y) => Number(y) - Number(x)));
    }
    const shop = boxOf(model, model.projects.find((p) => p.name === 'Shop')!, new Map());
    expect(shop.quiet).toBeGreaterThan(0);
    expect(shop.cards.some((c) => !c.taskId && c.needs)).toBe(true); // the chat that asks in its terminal
  });

  it('says of a task what went wrong in it, at rest and at work', () => {
    const s = day();
    const task = s.app!.tasks.find((t) => t.name === 'Price rounding')!;
    const card = (all: Partial<Chat>, one: Partial<Chat>) => {
      const chats = s.app!.chats.map((c) => (c.taskId !== task.id ? c : { ...c, state: 'idle' as const, step: null, waitingFor: null, ...all, ...(c.id === task.coderChatId ? one : {}) }));
      const model = modelOf({ ...s.app!, chats });
      const { is, says } = boxOf(model, model.project(task.projectId)!, new Map([[task.id, 'Ready to merge']])).cards.find((c) => c.taskId === task.id)!;
      return [is, says];
    };
    const agents: Chat['agents'] = [{ id: 'a', parentId: null, callId: 'a', name: 'Read', kind: '', state: 'failed', step: null, startedAt: '', endedAt: '' }];
    expect(card({}, {})).toEqual(['done', 'Ready to merge']);
    expect(card({}, { failedCommand: 'npm test' })).toEqual(['problem', 'npm test failed, ready to merge']);
    expect(card({ state: 'working' }, { state: 'idle', agents })).toEqual(['working', '1 agent failed, 2 of 3 at work']);
  });

  it('has the sign of a problem where the tab of the project has it, and only there', () => {
    const s = day();
    const task = s.app!.tasks.find((t) => t.name === 'Price rounding')!;
    const signs = (other: Partial<Chat>, merged: Task['merged'] = null) => {
      const chats = s.app!.chats.filter((c) => c.taskId === task.id).map((c) => ({ ...c, step: null, waitingFor: null, agents: [], state: 'idle' as const, ...(c.id === task.coderChatId ? { failedCommand: 'npm test' } : other) }));
      const model = modelOf({ ...s.app!, chats, tasks: [{ ...task, merged }] });
      const project = model.project(task.projectId)!;
      return [tabsOf(model, [project])[0]!.is, boxOf(model, project, new Map()).cards[0]!.is].map((is) => is === 'problem');
    };
    for (const state of ['idle', 'waiting_for_chat', 'stopped'] as const) expect(signs({ state }), state).toEqual([true, true]);
    for (const state of ['working', 'asked_you'] as const) expect(signs({ state }), state).toEqual([false, false]);
    expect(signs({}, { at: '2026-12-17T10:00:00Z' } as Task['merged'])).toEqual([false, false]);
  });

  it('folds what is calm only as far as what needs the user would be out of sight', () => {
    const project = (needs: number) => ({ cards: Array.from({ length: 6 }, (_, i) => ({ needs: i < needs })) });
    const laptop = [5, 808] as const; // cards beside each other at 1440 x 900, and the height of the page
    expect(foldOf([project(1), project(0), project(0), project(0), project(0)], ...laptop)).toEqual({ tight: false, rows: [2, 2, 2, 2, 2] });
    expect(foldOf([1, 0, 1].map(project), ...laptop)).toEqual({ tight: true, rows: [2, 2, 2] });
    expect(foldOf([1, 1, 1, 1, 1].map(project), ...laptop)).toEqual({ tight: true, rows: [2, 1, 1, 1, 2] });
    expect(foldOf([0, 0, 0, 1, 6].map(project), 3, 676)).toEqual({ tight: true, rows: [1, 1, 0, 1, 2] });
  });
});

it('a quit asks about a chat that works and about a command that the user runs in one at rest', () => {
  const rest: Chat = { ...day().app!.chats[0]!, state: 'idle', agents: undefined, openElsewhere: false, shell: null };
  expect(runningCount([rest, { ...rest, state: 'working' }, { ...rest, shell: { id: 's', command: 'npm test', since: new Date(NOW).toISOString() } }])).toBe(2);
});

it('the messages that wait are the questions without an answer in all projects, and none to a chat that is gone', () => {
  const app = day().app!;
  const [a, b] = app.projects.map((p) => app.chats.filter((c) => c.projectId === p.id)) as [Chat[], Chat[]];
  const msg = (id: string, from: Chat, to: string, x: Partial<Message> = {}): Message => ({ id, from: from.id, to, kind: 'ask', text: id, replyTo: null, status: 'delivered', reason: null, at: new Date(NOW - Number(id.slice(1)) * 60_000).toISOString(), ...x });
  const messages = [msg('m9', a[0]!, a[1]!.id), msg('m7', b[0]!, b[1]!.id), msg('m5', a[0]!, 'c-gone'), msg('m4', a[0]!, a[1]!.id, { status: 'answered' }), msg('m3', a[1]!, a[0]!.id, { kind: 'tell' }), msg('m2', b[0]!, a[1]!.id)];
  expect(waiting(modelOf({ ...app, messages })).map((e) => e.id)).toEqual(['m9', 'm7', 'm2']);
});

it('Messages says of which task a chat is, and keeps who it is apart', () => {
  const app = day().app!;
  const task: Task = { ...app.tasks[0]!, id: 't', name: 'Refund flow' };
  const like: Chat = { ...app.chats[0]!, projectId: task.projectId };
  const chats: Chat[] = [{ ...like, id: 'a', name: 'Payments engineer', taskId: 't' }, { ...like, id: 'b', name: 'Refund flow · Implementer', taskId: 't' }, { ...like, id: 'c', name: 'Skeptic', taskId: null }];
  const msg = (id: string, from: string, to: string): Message => ({ id, from, to, kind: 'ask', text: id, replyTo: null, status: 'delivered', reason: null, at: new Date(NOW - 60_000).toISOString() });
  const props = { view: task.projectId, picked: null, height: 200, limits: { min: 100, max: 400 }, loadingOlder: false, onHeight() {}, onPick() {}, onToggle() {}, onOlder() {} };
  const html = renderToStaticMarkup(createElement(Log, { ...props, model: modelOf({ ...app, tasks: [task], chats, messages: [msg('m1', 'a', 'b'), msg('m2', 'c', 'a')] }) }));
  const names = [...html.matchAll(/<b class="whom"[^>]*>(.*?)<\/b>/g)].map((x) => [...x[1]!.matchAll(/<span[^>]*>(.*?)<\/span>/g)].map((y) => y[1]));
  expect(names).toEqual([['Skeptic'], ['Refund flow', '· Payments engineer'], ['Refund flow', '· Payments engineer'], ['Refund flow', '· Implementer']]);
});
