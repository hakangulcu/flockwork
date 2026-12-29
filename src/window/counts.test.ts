import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { Chat, ChatAgent } from '../shared/protocol';
import { StatusBar } from './components/chrome';
import { tabsOf } from './components/TopBar';
import { listOf } from './calm/list/pieces';
import { NOBODY_WAITS, asksOnScreen, atWorkWords, countOf, mayAsk, needsHim, modelAtWork, needsUser, pieceAtWork, seenFailures, waitsForHim } from './counts';
import { makeDemo } from './demo/data';
import { DemoEngine } from './demo/engine';
import { withHomeDay } from './demo/home-days';
import { withSideDay } from './demo/side-day';
import { homeNow, piecesOf } from './home-new/brought';
import { newModel, valuesOf } from './map/next/wings/model';
import { sync, topOf } from './map/next/wings/world';
import { Model, troubleOf } from './model';
import { buildPaletteItems } from './palette';
import { columnsOf, goesOf } from './projects/columns';
import { SmallWindow, type SmallWindowProps } from './small/SmallWindow';
import { initialState, reduce } from './state/reducer';

const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
const plain = (over: Partial<Chat>): Chat => ({ ...app.chats[0]!, taskId: null, state: 'idle', screenWaits: undefined, needs: undefined, quietSince: null, found: undefined, agents: [], limitResetsAt: null, ...over }) as Chat;
const agents = (...states: ChatAgent['state'][]) => states.map((state, i) => ({ id: `${i}`, name: 'Look', state }) as ChatAgent);

it.each<[string, Partial<Chat>, [waits: number, chats: number, agents: number]]>([
  ['at rest', {}, [0, 0, 0]],
  ['at work', { state: 'working' }, [0, 1, 0]],
  ['at rest while its agents work', { agents: agents('working', 'working', 'done', 'failed') }, [0, 1, 2]],
  ['a permission, while its agents work', { state: 'needs_permission', agents: agents('working') }, [1, 0, 1]],
  ['a question', { state: 'asked_you' }, [1, 0, 0]],
  ['behind another chat that asks whether the project is trusted', { state: 'working', asksTrust: { since: '2026-12-22T14:00:00Z', first: false } }, [0, 0, 0]],
  ['crashed', { state: 'crashed' }, [1, 0, 0]],
  ['answers a short question of another chat', { state: 'working', found: 'command', parentId: 'lead' }, [0, 0, 0]],
  ['no sign for long', { state: 'working', quietSince: '2026-12-22T14:00:00Z' }, [0, 0, 0]],
  ['used up, and nobody knows until when', { state: 'account_limit' }, [0, 0, 0]],
  ['used up, and it asks', { state: 'account_limit', needs: [{ id: 'n', what: 'Turn on the VPN', at: '2026-12-22T14:00:00Z', mergeOf: null }] }, [1, 0, 0]],
])('%s', (_, over, counted) => {
  const model = new Model({ ...app, chats: [plain(over)] }, {});
  const c = countOf(model);
  expect([c.waits.length, c.chats, c.agents]).toEqual(counted);
  expect(countOf(new Model({ ...app, chats: [plain(over)] }, {}, new Set(), Date.now(), undefined, true))).toEqual({ waits: [], asks: [], tasks: [], ended: [], chats: 0, agents: 0, left: [], reads: false }); // not connected
});

it('a number that counts only who failed is white, one with a question among them yellow, and who failed counts until he presses Seen', () => {
  const failed = plain({ id: 'f', state: 'crashed' });
  const at = (chats: Chat[], seen: string[] = []) => {
    const model = new Model({ ...app, tasks: [], chats }, {}, new Set(), Date.now(), undefined, false, seen);
    const bar = renderToStaticMarkup(createElement(StatusBar, { model, needs: countOf(model).waits.length, status: 'open', engineNote: '', onNeeds() {}, onNight() {}, onSetup() {}, children: null }));
    const [tab] = tabsOf(model, [model.project(failed.projectId)!]);
    return [tab!.is, tab!.needs, !!tab!.calm, /class="need"[^>]*data-calm/.test(bar)];
  };
  expect(at([failed])).toEqual(['crashed', 1, true, true]);
  expect(at([failed, plain({ id: 'q', state: 'asked_you' })])).toEqual(['waiting', 2, false, false]);
  expect(at([failed], [troubleOf(failed)!])).toEqual(['crashed', 0, false, false]); // the sign stays, without a number
});

it('a chat that ended with a question needs him, once, and nothing waits for it: no key, no message and no Restart', () => {
  const at = '2026-12-01T14:00:00Z'; // however long ago
  const ends = { id: 'e', text: 'Shall I merge it?', at, over: true as const };
  const words = { seq: 2, orderAt: at, answeredAt: at, ends };
  const seen = (over: Partial<Chat>) => {
    const c = plain({ words, ...over });
    const model = new Model({ ...app, tasks: [], chats: [c] }, {});
    const counts = countOf(model);
    return [needsUser(model, c), needsHim(counts), counts.ended.length, waitsForHim(model, c) || mayAsk(model, c) || asksOnScreen(c)];
  };
  expect(seen({})).toEqual([true, 1, 1, false]);
  expect(seen({ state: 'working' })).toEqual([true, 1, 1, false]);
  expect(seen({ state: 'crashed' })).toEqual([true, 1, 0, true]); // it failed since, and that stands still
  expect(seen({ words: { ...words, ends: undefined } })).toEqual([false, 0, 0, false]); // Seen
});

it('a piece of work is lit in the colour of its lead while he or his agents work, else of who has worked longest; a project is white where several models work', () => {
  const accounts = [...app.accounts, { ...app.accounts[0]!, id: 'local', provider: 'local' as const }];
  const on = (provider: string) => accounts.find((a) => a.provider === provider)!.id;
  const of = (id: string, provider: string, min: number | null, over: Partial<Chat> = {}) => plain({ id, accountId: on(provider), state: min === null ? 'idle' : 'working', words: { seq: 1, orderAt: new Date(Date.now() - (min ?? 90) * 60_000).toISOString() }, ...over });
  const lit = (...chats: Chat[]) => {
    const model = new Model({ ...app, accounts, chats }, {});
    return [pieceAtWork(model, chats), modelAtWork(model, chats)];
  };
  expect(lit(of('lead', 'claude', 1), of('b', 'gemini', 60))).toEqual(['claude', null]);
  expect(lit(of('lead', 'claude', null, { agents: agents('working') }), of('b', 'gemini', 60))).toEqual(['claude', null]);
  expect(lit(of('lead', 'claude', null), of('b', 'claude', 5), of('c', 'gemini', 60))).toEqual(['gemini', null]);
  expect(lit(of('lead', 'claude', null), of('b', 'gemini', 5))).toEqual(['gemini', 'gemini']);
  expect(lit(of('lead', 'local', 5))).toEqual([null, null]);
});

it('says them in one way', () => {
  expect([atWorkWords({ chats: 1, agents: 2 }), atWorkWords({ chats: 0, agents: 1 }), atWorkWords({ chats: 0, agents: 0 })]).toEqual(['1 chat and 2 agents at work', '1 agent at work', '']);
});

it.each([
  ['one day', (now: number) => withSideDay(makeDemo(now), false, now), null],
  ['a day on which seven chats of three projects ask for his trust', (now: number) => withHomeDay(makeDemo(now), 'trust', now), 3],
] as const)('the tabs, the bottom line, Home, All projects and the maps say the same numbers of %s', (_, dayOf, asking) => {
  const now = Date.now();
  const { app: read, transcripts } = dayOf(now).events.reduce(reduce, initialState);
  const suggested = { ...app.tasks.find((t) => t.status === 'suggested')!, projectId: read!.projects[0]!.id };
  // One of them, at rest, ended with a question to him five days ago, and another chat wrote to it since.
  const [asked, then] = [5 * 86_400_000, 60_000].map((ms) => new Date(now - ms).toISOString());
  const rests = read!.chats.find((c) => c.state === 'idle' && !c.found && !c.needs?.length && read!.tasks.every((t) => t.id !== c.taskId || t.status === 'open'))!;
  const ends = { id: 'e', text: 'Shall I merge it?', at: asked!, over: true as const };
  const withOne = read!.chats.map((c) => (c === rests ? { ...c, startedBy: null, stoppedAt: null, words: { seq: 1, userAt: asked!, orderAt: then!, orderBy: 'chat' as const, answeredAt: then!, ends } } : c));
  const day = { ...read!, chats: withOne, tasks: [...read!.tasks.filter((t) => t.status !== 'suggested'), suggested] };
  const model = new Model(day, transcripts, new Set(), now);
  const { waits, ended, chats, agents } = countOf(model);
  expect(ended.map((c) => c.id)).toContain(rests.id);
  const needs = waits.length + ended.length + 1; // and the suggested task
  expect([waits.length > 1, chats > 1, agents > 1]).toEqual([true, true, true]);
  if (asking) expect(waits.length).toBe(asking);

  const bar = renderToStaticMarkup(createElement(StatusBar, { model, needs, status: 'open', engineNote: '', onNeeds() {}, onNight() {}, onSetup() {}, children: null })).replace(/<[^>]*>/g, '');
  expect(bar).toContain(`${chats} chats at work${needs} need you`);
  const home = homeNow(model, piecesOf(model), new Date(now).toISOString());
  expect(home.title).toBe(`${needs - 1} chats and 1 suggested task need you`);

  const tabs = tabsOf(model, model.projects);
  const columns = columnsOf(model);
  const heads = model.projects.map((p) => {
    const m = newModel(valuesOf(() => '1'), () => 0, now);
    sync(m, { app: day, transcripts, project: p.id }, now);
    return topOf(m, countOf(model, p.id));
  });
  const sum = (list: number[]) => list.reduce((n, x) => n + x, 0);
  expect(sum(tabs.map((t) => t.needs))).toBe(needs);
  expect(columns.map((c) => c.waits)).toEqual(tabs.map((t) => t.needs));
  expect([sum(columns.map((c) => c.chats)), sum(columns.map((c) => c.agents))]).toEqual([chats, agents]);
  expect(heads.map((h) => Number(/^\d+/.exec(h.title)?.[0] ?? 0))).toEqual(columns.map((c) => c.chats));
  const askers = columns.map((c) => c.lanes.filter((l) => l.w?.is === 'waits' && l.w.card).length);
  heads.forEach((h, i) => askers[i]! > 1 && expect(h.asks!.text).toBe(`${askers[i]} chats wait for you`));
});

it('the head of a map counts a chat that failed once: it failed, it does not wait for him', () => {
  const chats = [plain({ id: 'a', state: 'asked_you' }), plain({ id: 'b', state: 'asked_you' }), plain({ id: 'c', state: 'crashed' })];
  const m = newModel(valuesOf(() => '1'), () => 0, Date.now());
  sync(m, { app: { ...app, chats }, transcripts: {}, project: chats[0]!.projectId }, Date.now());
  const head = topOf(m, countOf(new Model({ ...app, chats }, {})));
  expect([head.asks?.text, head.failed]).toEqual(['2 chats wait for you', 1]);
  sync(m, { app: { ...app, chats: [...chats, plain({ id: 'd', state: 'account_limit' })] }, transcripts: {}, project: chats[0]!.projectId, offline: true }, Date.now());
  expect(topOf(m)).toMatchObject({ asks: null, failed: 0, limits: '' }); // not connected: nobody knows
});

it('the head of a map leaves the agents out where the side would cut it', () => {
  const m = newModel(valuesOf(() => '1'), () => 0, Date.now());
  sync(m, { app: { ...app, chats: ['a', 'b', 'c'].map((id) => plain({ id })) }, transcripts: {}, project: plain({ id: 'a' }).projectId }, Date.now());
  const at = { asks: [], chats: 2, agents: 40, reads: false };
  expect([topOf(m, at).title, topOf(m, at, (s) => s.length < 30).title, topOf(m, at, () => true).title]).toEqual(['2 of 3 chats and 40 agents at work', '2 of 3 chats at work', '2 of 3 chats and 40 agents at work']);
});

it('chats that ended with a question need him on Home and in the small window, whether they rest or work, and the head of a map and All projects say how many', () => {
  const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const asked = (id: string, min: number, over: Partial<Chat> = {}) => plain({ id, words: { seq: 2, orderAt: at(min + 1), answeredAt: at(min), ends: { id: `ends:${id}`, text: 'Shall I merge it?', at: at(min), over: true } }, ...over });
  const both = (...chats: Chat[]) => {
    const model = new Model({ ...app, tasks: [], chats }, {});
    const m = newModel(valuesOf(() => '1'), () => 0, Date.now());
    sync(m, { app: { ...app, tasks: [], chats }, transcripts: {}, project: chats[0]!.projectId }, Date.now());
    const { ended, asks, rest } = topOf(m, countOf(model));
    const small = { model, before: model, conn: null, since: at(0), projects: [], note: '' } as unknown as SmallWindowProps;
    const html = renderToStaticMarkup(createElement(SmallWindow, small));
    expect(/<h2 class="sw-head sw-need" data-asks="true" aria-label="(\d+)/.exec(html)?.[1]).toBe(ended ? `${chats.length}` : undefined); // yellow
    expect([html.includes(NOBODY_WAITS), html.match(/data-group="waits" data-is="ended"/g)?.length ?? 0]).toEqual([!ended, ended ? chats.length : 0]);
    const there = columnsOf(model).flatMap((c) => goesOf(c, Date.now()).parts.filter((p) => p.is === 'asks').map((p) => p.says));
    expect(there).toEqual(!ended ? [] : [chats.length === 1 ? '1 asks you' : `${chats.length} ask you`]);
    return [ended, asks, rest, homeNow(model, piecesOf(model), at(0)).title];
  };
  expect(both(asked('a', 9))).toEqual([{ id: 'a', text: '1 chat ended with a question' }, null, false, '1 chat ended with a question']);
  expect(both(asked('a', 9), asked('b', 5, { state: 'working' }))).toEqual([{ id: 'b', text: '2 chats ended with a question' }, null, false, '2 chats need you']);
  expect(both(plain({}))).toEqual([null, null, true, NOBODY_WAITS]);
});

it('a chat that a command of another one ran, at rest and never written to by him, is in no number, as Home has no row for it; at work or with a question it is', () => {
  const at = '2026-12-22T14:00:00Z';
  const now = Date.parse(at) + 60_000;
  const agents = [{ id: 'x', name: 'Look', state: 'failed', endedAt: at }] as ChatAgent[];
  const seen = (over: Partial<Chat>, his: Partial<Chat> = {}) => {
    const ran = plain({ id: 'ran', found: 'terminal', parentId: 'gone', failedCommand: 'npm test', agents, words: { seq: 1, orderAt: at, orderBy: 'user', answeredAt: at }, ...over });
    const one = { ...app, tasks: [], chats: [plain({ id: 'his', parentId: null, words: undefined, ...his }), ran] };
    const model = new Model(one, {}, new Set(), now);
    const project = model.project(ran.projectId)!;
    const map = newModel(valuesOf(() => '1'), () => 0, now);
    sync(map, { app: one, transcripts: {}, project: project.id, saw: seenFailures(model) }, now);
    const counts = countOf(model, project.id);
    const found = buildPaletteItems({ model, projects: model.projects, view: 'all', shut: true, hasFolded: false, hasUnfolded: false, needingCount: 0 }).find((x) => x.id === `proj:${project.id}`)!;
    const { title, failed } = topOf(map, counts);
    return [piecesOf(model).some((p) => p.chats.includes('ran')), tabsOf(model, [project])[0]!.is, found.dot, found.sub, listOf(model).groups.find((g) => g.id === project.id)!.title(), title, failed];
  };
  expect(seen({})).toEqual([false, 'done', 'done', '1 chat', `1 chat in ${app.projects[0]!.name}`, 'Nobody is at work', 0]);
  expect(seen({}, { state: 'working' }).slice(3, 6)).toEqual(['1 chat · 1 working', `1 chat in ${app.projects[0]!.name}, 1 at work`, '1 chat at work']);
  expect(seen({ state: 'working', agents: [] })).toEqual([true, 'working', 'working', '2 chats · 1 working', `2 chats in ${app.projects[0]!.name}, 1 at work`, '1 of 2 chats at work', 0]);
  expect(seen({ state: 'asked_you', agents: [] }).slice(0, 3)).toEqual([true, 'waiting', 'waiting']);
  expect(seen({ words: { seq: 1, orderAt: at, orderBy: 'user', answeredAt: at, hisAt: at } }).slice(0, 3)).toEqual([true, 'problem', 'problem']);
});
