import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AppState, Chat, ChatAgent, Message, Task } from '../../shared/protocol';
import { makeDemo } from '../demo/data';
import { Model, seenNow } from '../model';
import { initialState, reduce } from '../state/reducer';
import { AreaView } from './AreaView';
import { Asks } from './Asks';
import { LastLine } from './LastLine';
import type { MapActs } from './MapView';
import { placeMap } from './layout';
import { areaText, areasOf, farBand, mapAreas, quietAreas, saysOf, stateOf, talksOf } from './scene';
import { feetOf, linesOf } from './tray';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const demo = makeDemo(NOW).events.reduce(reduce, initialState).app!;
const project = demo.projects[0]!;
const chat = (id: string, more: Partial<Chat> = {}): Chat => ({
  ...demo.chats[0]!,
  ...{ id, name: id, projectId: project.id, taskId: null, parentId: null, state: 'idle', stateDetail: null, found: undefined, closedAt: null, waitingFor: null, agents: undefined, createdAt: ago(300), lastTurnAt: ago(60) },
  ...more,
});
const task = (id: string, more: Partial<Task> = {}): Task => ({ ...demo.tasks[0]!, id, name: id, projectId: project.id, status: 'open', coderChatId: null, merged: null, createdAt: ago(300), ...more });
const modelOf = (chats: Chat[], more: Partial<AppState> = {}) => new Model({ ...demo, chats, tasks: [task('t1'), task('t2')], messages: [], ...more }, {}, new Set(), NOW);
const agent = (id: string, state: ChatAgent['state'] = 'working', parentId: string | null = null): ChatAgent => ({ id, name: id, state, parentId, callId: id, kind: '', step: null, startedAt: ago(1), endedAt: null });

describe('the areas of a project', () => {
  it('are its tasks, then the chats without one and those in terminals, with what a command started beside who ran it', () => {
    const model = modelOf([
      chat('lead', { taskId: 't1' }),
      chat('run', { taskId: null, parentId: 'lead', found: 'command' }),
      chat('alone'),
      chat('mine', { found: 'terminal' }),
      chat('sub', { found: 'command', parentId: 'mine' }),
      chat('lost', { found: 'command', parentId: 'nobody' }),
    ]);
    const areas = areasOf(model, project);
    expect(areas.map((a) => [a.name, a.chats.map((c) => c.id)])).toEqual([
      ['t1', ['lead', 'run']],
      ['t2', []],
      ['Shared chats', ['alone']],
      ['In your terminals', ['mine', 'sub', 'lost']],
    ]);
  });

  it('come with those that need the user first, and are quiet only after a while without anything', () => {
    const model = modelOf(
      [chat('a', { taskId: 't1', lastTurnAt: ago(2) }), chat('b', { taskId: 't2' }), chat('c', { taskId: 't3', state: 'working', lastTurnAt: ago(0) }), chat('d', { taskId: 't4', state: 'crashed' })],
      { tasks: ['t1', 't2', 't3', 't4'].map((id) => task(id)) },
    );
    const areas = areasOf(model, project);
    const order = mapAreas(model, areas, quietAreas(model), new Set()).map((a) => [a.key, a.slim]);
    expect(order).toEqual([['t4', false], ['t3', false], ['t1', false], ['t2', true]]);
    expect(areas.map((a) => areaText(model, a, stateOf(model, a)))).toEqual(['Quiet for 2 min', 'Quiet for 1 h', '1 chat', 'Crashed']);
  });
});

it('a project among all of them has the chats that need the user first and those at rest last, and a task without chats as itself', () => {
  const model = modelOf([chat('old'), chat('waits', { state: 'waiting_for_chat', waitingFor: 'works' }), chat('works', { taskId: 't1', state: 'working' }), chat('asks', { state: 'asked_you' })]);
  const band = farBand(model, project.id, areasOf(model, project), new Set(['t2']), false);
  expect(band.chats.map((c) => [c.key, c.quiet, c.rests])).toEqual([['asks', false, false], ['works', false, false], ['t2', true, false], ['waits', false, false], ['old', false, true]]);
  expect([band.loose, farBand(model, project.id, areasOf(model, project).slice(2), new Set(), false).loose]).toEqual([false, true]);
});

describe('the words on a card', () => {
  it('say who it waits for, that it is stuck, and how many agents work when those have no room', () => {
    const agents = [agent('x'), agent('y'), agent('z', 'done')];
    const model = modelOf([chat('a', { state: 'waiting_for_chat', waitingFor: 'b' }), chat('b', { state: 'working', quietSince: ago(14) }), chat('c', { state: 'working', agents })]);
    expect(model.chats.slice(0, 3).map((c) => saysOf(model, c))).toEqual(['Waits for b', 'Nothing new for 14 min', '2 agents at work']);
    expect(saysOf(model, model.chat('c')!, true)).not.toContain('agents');
  });

  it('say how many agents failed, also after the turn and on a folded area, until the user has looked', () => {
    const agents = [agent('x', 'failed'), agent('y', 'failed'), agent('z')];
    const over = { state: 'idle', agents: agents.map((a) => ({ ...a, state: a.state === 'failed' ? 'failed' : 'done' })) } as Partial<Chat>;
    const chats = [chat('busy', { state: 'working', agents }), chat('over', { taskId: 't1', ...over })];
    const model = modelOf(chats);
    expect(model.chats.map((c) => saysOf(model, c))).toEqual(['1 agent at work, 2 failed', '2 agents failed']);
    const [folded] = areasOf(model, project);
    expect(areaText(model, folded!, stateOf(model, folded!))).toBe('2 agents failed');
    const looked = new Model(model.app, {}, new Set(), NOW, {}, false, seenNow([], chats, 'over'));
    expect(saysOf(looked, looked.chat('over')!)).toBe('Done');
  });
});

it('a request has no Allow until it is known that all of it can be read, and shows signs that cannot be seen', () => {
  const html = renderToStaticMarkup(createElement(Asks, { id: 'a', p: { requestId: 'r', tool: 'Bash', input: { command: 'ls \u202e~' } }, of: 1, name: null, onMore() {}, onAnswer() {} }));
  expect(html).toContain('>See what<');
  expect(html).not.toContain('>Allow<');
  expect(html).toContain('ls ⟨U+202E⟩~');
});

it('the last line of an area names the chat its buttons are for when others want something too, after the buttons', () => {
  const area = (...states: Chat['state'][]) => {
    const model = modelOf(states.map((state, i) => chat(`c${i}`, { taskId: 't1', state })));
    const a = areasOf(model, project)[0]!;
    return renderToStaticMarkup(createElement(LastLine, { model, a, state: stateOf(model, a), hidden: [], talk: undefined, talks: 0, showAll: false, act: {} as MapActs }));
  };
  expect(area('crashed', 'crashed')).toMatch(/Restart<.*Look<.*<b>c0<\/b>.*1(<!-- -->)? more/s);
  expect(area('crashed')).not.toContain('c0');
});

describe('who talks to whom', () => {
  const message = (id: string, from: string, to: string, min: number, more: Partial<Message> = {}): Message => ({ id, from, to, kind: 'ask', text: `About ${id}`, replyTo: null, status: 'delivered', reason: null, at: ago(min), ...more });

  it('is one line for two chats that wrote each other lately, none for a chat and its manager; a chosen chat shows all of its own', () => {
    const chats = [chat('a', { taskId: 't1' }), chat('b', { taskId: 't2' }), chat('c', { parentId: 'a' }), chat('d')];
    const model = modelOf(chats, { messages: [message('old', 'a', 'd', 90), message('m1', 'a', 'b', 5), message('m2', 'b', 'a', 2), message('m3', 'a', 'c', 1, { kind: 'tell' })] });
    expect(talksOf(model, project.id).map((x) => x.text)).toEqual(['b asked t1: About m2']);
    expect(talksOf(model, project.id, 'a').map((x) => x.message.id)).toEqual(['m3', 'm2', 'old']);
  });

  it('is also one for a chat and its manager while an ask is open, and when one of them is chosen', () => {
    const chats = [chat('lead', { taskId: 't1' }), chat('coder', { taskId: 't1', parentId: 'lead' })];
    const ids = (messages: Message[], chosen?: string) => talksOf(modelOf(chats, { messages }), project.id, chosen).map((x) => x.message.id);
    const answer = message('back', 'lead', 'coder', 1, { kind: 'answer', replyTo: 'ask' });
    expect(ids([message('ask', 'coder', 'lead', 2)])).toEqual(['ask']);
    expect(ids([message('ask', 'coder', 'lead', 2), answer])).toEqual([]);
    expect(ids([message('ask', 'coder', 'lead', 2), answer], 'lead')).toEqual(['ask']);
  });

  it('stays for two chats while one waits for the answer, however many wrote since', () => {
    const pairs = Array.from({ length: 8 }, (_, i) => [`p${i}`, `q${i}`]);
    const chats = [chat('a', { state: 'waiting_for_chat', waitingFor: 'b' }), chat('b'), ...pairs.flat().map((id) => chat(id))];
    const model = modelOf(chats, { messages: [message('old', 'a', 'b', 40), ...pairs.map(([p, q], i) => message(`m${i}`, p!, q!, 9 - i, { kind: 'tell' }))] });
    expect(talksOf(model, project.id).map((x) => x.message.id)).toEqual(['m7', 'm6', 'm5', 'm4', 'm3', 'm2', 'old']);
  });
});

describe('the agents of a chat', () => {
  const many = (n: number, failed = 0) => Array.from({ length: n }, (_, i) => agent(`g${i}`, i < failed ? 'failed' : 'working'));

  it('are a line each up to six, then dots with the failed ones by name, and only counted after the turn', () => {
    const feet = (agents: ChatAgent[], state: Chat['state'] = 'working') => feetOf(chat('a', { state, agents })).map((f) => [f.as, f.failed.length]);
    expect(feet(many(6))).toEqual([['lines', 0], ['count', 0]]);
    expect(feet(many(7))).toEqual([['cluster', 0], ['count', 0]]);
    expect(feet(many(50, 3))).toEqual([['cluster', 2], ['cluster', 0], ['count', 0]]);
    expect(feet(many(3).map((a) => ({ ...a, state: 'done' })), 'idle')).toEqual([['count', 0]]);
  });

  it('unfold to three levels, with a large group folded and what is deeper counted', () => {
    const deep = [agent('a'), agent('b', 'working', 'a'), agent('c', 'working', 'b'), agent('d', 'working', 'c'), agent('e', 'working', 'd'), agent('big'), ...many(8).map((x) => ({ ...x, parentId: 'big' }))];
    const short = (open?: string[]) => linesOf(deep, open).map((l) => `${l.depth} ${l.key} ${l.group.length}`);
    expect(short()).toEqual(['0 a 0', '1 b 0', '2 c 2', '0 big 0', '1 big/ 8']);
    expect(short(['big'])).toHaveLength(4 + 8);
  });

  it('stand once: unfolded as a tree they are not under the card too', () => {
    const model = modelOf([chat('a', { taskId: 't1', agents: many(3).map((a) => ({ ...a, state: 'done' })) })]);
    const [a] = areasOf(model, project);
    const lay = (unfolded: Record<string, string[]>, was?: ReturnType<typeof placeMap>) => placeMap(mapAreas(model, [a!], new Set(), new Set(), unfolded), 1440, was?.kept, !!was);
    const shows = (board: ReturnType<typeof placeMap>, unfolded: Record<string, string[]>) => {
      const html = renderToStaticMarkup(createElement(AreaView, { model, a: a!, box: board.areas[0]!, talk: undefined, talks: 0, sel: null, own: [], only: null, showAll: false, byHand: false, ready: undefined, unfolded, starting: false, act: {} as MapActs }));
      return ['foot', 'agent-tree'].filter((x) => html.includes(`class="${x}"`));
    };
    const folded = lay({});
    expect(shows(folded, {})).toEqual(['foot']);
    expect(shows(lay({ a: [''] }, folded), { a: [''] })).toEqual(['agent-tree']);
  });
});
