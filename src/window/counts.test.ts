import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { Chat, ChatAgent } from '../shared/protocol';
import { StatusBar } from './components/chrome';
import { tabsOf } from './components/TopBar';
import { NOBODY_WAITS, atWorkWords, countOf } from './counts';
import { makeDemo } from './demo/data';
import { DemoEngine } from './demo/engine';
import { withHomeDay } from './demo/home-days';
import { withSideDay } from './demo/side-day';
import { homeNow, piecesOf } from './home-new/brought';
import { newModel, valuesOf } from './map/next/wings/model';
import { sync, topOf } from './map/next/wings/world';
import { Model, troubleOf } from './model';
import { columnsOf } from './projects/columns';
import { ProjectsPage, type ProjectsPageProps } from './projects/ProjectsPage';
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
  expect(countOf(new Model({ ...app, chats: [plain(over)] }, {}, new Set(), Date.now(), undefined, true))).toEqual({ waits: [], asks: [], tasks: [], ended: [], chats: 0, agents: 0, reads: false }); // not connected
});

it('a number that counts only who failed is white, one with a question among them yellow, and who failed counts until he has looked', () => {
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
  const day = { ...read!, tasks: [...read!.tasks.filter((t) => t.status !== 'suggested'), suggested] };
  const model = new Model(day, transcripts, new Set(), now);
  const { waits, chats, agents } = countOf(model);
  const needs = waits.length + 1; // and the suggested task
  expect([waits.length > 1, chats > 1, agents > 1]).toEqual([true, true, true]);
  if (asking) expect(waits.length).toBe(asking);

  const bar = renderToStaticMarkup(createElement(StatusBar, { model, needs, status: 'open', engineNote: '', onNeeds() {}, onNight() {}, onSetup() {}, children: null })).replace(/<[^>]*>/g, '');
  expect(bar).toContain(`${chats} chats at work${needs} need you`);
  const home = homeNow(model, piecesOf(model), new Date(now).toISOString());
  expect([home.title, home.lines[0]]).toEqual([`${waits.length} chats and 1 suggested task need you`, expect.stringContaining(atWorkWords({ chats, agents }))]);

  const tabs = tabsOf(model, model.projects);
  const columns = columnsOf(model, new Map());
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
  heads.forEach((h, i) => columns[i]!.asks.length > 1 && expect(h.asks!.text).toBe(`${columns[i]!.asks.length} chats wait for you`));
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

it('the head of a map, All projects and the small window say like Home that chats ended with a question, whether they rest or work', () => {
  const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const asked = (id: string, min: number, over: Partial<Chat> = {}) => plain({ id, words: { seq: 2, orderAt: at(min + 1), answeredAt: at(min), ends: { id: `ends:${id}`, text: 'Shall I merge it?', at: at(min), over: true } }, ...over });
  const both = (...chats: Chat[]) => {
    const model = new Model({ ...app, tasks: [], chats }, {});
    const m = newModel(valuesOf(() => '1'), () => 0, Date.now());
    sync(m, { app: { ...app, tasks: [], chats }, transcripts: {}, project: chats[0]!.projectId }, Date.now());
    const { ended, asks, rest } = topOf(m, countOf(model));
    const said = ended?.text ?? NOBODY_WAITS;
    const props = { model, projects: model.projects, ready: new Map(), kept: { hidden: [], folded: [], opened: [] }, opened: null, sideWidth: 0, acts: null, children: null } as unknown as ProjectsPageProps;
    const small = { model, before: model, conn: null, since: at(0), projects: [], note: '' } as unknown as SmallWindowProps;
    for (const html of [renderToStaticMarkup(createElement(ProjectsPage, props)), renderToStaticMarkup(createElement(SmallWindow, small))]) {
      expect([said, NOBODY_WAITS].map((x) => html.includes(x))).toEqual([true, !ended]);
      expect(new RegExp(`<button class="[^"]*"( title="[^"]*")?>${said}</button>`).test(html)).toBe(!!ended); // one can press it, and it is not yellow
    }
    return [ended, asks, rest, homeNow(model, piecesOf(model), at(0)).title];
  };
  expect(both(asked('a', 9))).toEqual([{ id: 'a', text: '1 chat ended with a question' }, null, false, '1 chat ended with a question']);
  expect(both(asked('a', 9), asked('b', 5, { state: 'working' }))).toEqual([{ id: 'b', text: '2 chats ended with a question' }, null, false, '2 chats ended with a question']);
  expect(both(plain({}))).toEqual([null, null, true, NOBODY_WAITS]);
});
