import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AppState, Chat, ChatAgent, Message, Task } from '../../shared/protocol';
import { makeDemo } from '../demo/data';
import { Model } from '../model';
import { initialState, reduce } from '../state/reducer';
import { AreaView } from './AreaView';
import { Asks } from './Asks';
import { ChatCard } from './ChatCard';
import type { MapActs } from './MapView';
import { formIn, formsOf, wordsOf } from './card';
import { placeMap } from './layout';
import { areaText, areasOf, linksOf, mapAreas, quietAreas, saysOf, stateOf, talksOf } from './scene';
import { foldedIn, showsIn, sightOf } from './sight';
import { countsText, linesOf, tallyText } from './tray';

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
    expect(areas.map((a) => areaText(model, a, stateOf(model, a)))).toEqual(['Quiet for 2 min', 'Quiet for 1 h', '1 chat', 'Failed']);
  });
});

describe('the words on a card', () => {
  it('say who it waits for, that it is silent, and how many agents work when those have no room', () => {
    const agents = [agent('x'), agent('y'), agent('z', 'done')];
    const model = modelOf([chat('a', { state: 'waiting_for_chat', waitingFor: 'b' }), chat('b', { state: 'working', quietSince: ago(14) }), chat('c', { state: 'working', agents })]);
    expect(model.chats.slice(0, 3).map((c) => saysOf(model, c))).toEqual(['Waits for b', 'Silent for 14 min', '2 agents at work']);
    expect(saysOf(model, model.chat('c')!, true)).not.toContain('agents');
  });

  it('say how many agents failed, also after the turn and on a folded area, until the user has looked', () => {
    const agents = [agent('x', 'failed'), agent('y', 'failed'), agent('z')].map((a) => (a.state === 'failed' ? { ...a, endedAt: ago(1) } : a));
    const over = { state: 'idle', agents: agents.map((a) => ({ ...a, endedAt: ago(1), state: a.state === 'failed' ? 'failed' : 'done' })) } as Partial<Chat>;
    const chats = [chat('busy', { state: 'working', agents }), chat('over', { taskId: 't1', ...over })];
    const model = modelOf(chats);
    expect(model.chats.map((c) => saysOf(model, c))).toEqual(['1 agent at work, 2 failed', '2 agents failed']);
    const [folded] = areasOf(model, project);
    expect(areaText(model, folded!, stateOf(model, folded!))).toBe('2 agents failed');
    const looked = modelOf(chats.map((c) => ({ ...c, lookedAt: ago(0) })));
    expect(saysOf(looked, looked.chat('over')!)).toBe('Done');
  });
});

it('a request has no Allow until it is known that all of it can be read, and shows signs that cannot be seen', () => {
  const html = renderToStaticMarkup(createElement(Asks, { id: 'a', cwd: '/r', p: { requestId: 'r', tool: 'Bash', input: { command: 'ls \u202e~' } }, of: 1, onMore() {}, onAnswer() {} }));
  expect(html).toContain('>See what<');
  expect(html).not.toContain('>Allow<');
  expect(html).toContain('ls ⟨U+202E⟩~');
});

describe('a card', () => {
  const html = (model: Model, c: Chat, h: number) => renderToStaticMarkup(createElement(ChatCard, { model, c, x: 0, y: 0, w: 200, h, open: false, picked: false, fade: false, act: {} as MapActs }));

  it('says whose account it is, that it writes the code, and since when it does what it does', () => {
    const model = modelOf([chat('a', { isCoder: true, state: 'working', step: { text: 'Running npm test', since: ago(3) } }), chat('b', { name: 'Find out why 214 rows are missing', isCoder: true, createdAt: ago(3000), lastTurnAt: ago(22 * 60) })]);
    const [a, b] = model.chats as [Chat, Chat];
    expect(wordsOf(model, a, false)).toMatchObject({ name: 1, tag: 'beside', text: 'Running npm test', time: '3 min' });
    expect(wordsOf(model, b, false)).toMatchObject({ name: 2, tag: 'below', time: '22 h ago' });
    const drawn = html(model, a, formsOf(model, a, false)[0]!.h);
    for (const word of [model.account(a.accountId).name, 'writes code', 'Running npm test', '3 min']) expect(drawn).toContain(word);
  });

  it('has up to three agents by name and more as a number, and without room for them says how many work', () => {
    const agents = (n: number) => Array.from({ length: n }, (_, i) => agent(`g${i}`, i < 2 ? 'working' : 'done'));
    const of = (n: number) => {
      const model = modelOf([chat('a', { state: 'working', agents: agents(n) })]);
      return { model, c: model.chat('a')!, forms: formsOf(model, model.chat('a')!, false) };
    };
    expect(of(3).forms.map((f) => f.agents)).toEqual(['names', 'count', null, null]);
    const many = of(14);
    expect(many.forms.map((f) => f.agents)).toEqual(['count', null, null]);
    expect(html(many.model, many.c, many.forms[0]!.h)).toMatch(/14 agents<.*>2 work, 12 done</);
    const least = html(many.model, many.c, many.forms.at(-1)!.h);
    expect(least).toContain('2 agents at work');
    expect(least).not.toContain('14 agents<');
    expect(formIn(many.forms, 0)).toBe(many.forms.at(-1));
    const cut = modelOf([chat('a', { state: 'working', agents: [agent('g0', 'stopped')] })]);
    expect(html(cut, cut.chat('a')!, formsOf(cut, cut.chat('a')!, false)[0]!.h)).toContain('title="g0: Stopped');
  });

  it.each([
    [{ dangerouslyDisableSandbox: true }, 'outside the sandbox'],
    [{ run_in_background: true }, 'in the background'],
    [{ dangerouslyDisableSandbox: true, run_in_background: true }, 'outside the sandbox and in the background'],
  ])('says before the command what it does not show, and keeps room for it however low the card is: %o', (flags, how) => {
    const c = chat('a', { state: 'needs_permission', step: null });
    const item = { type: 'permission_request' as const, requestId: 'r', tool: 'Bash', input: { command: 'npm test', ...flags } };
    const model = new Model({ ...demo, chats: [c], tasks: [], messages: [] }, { a: [{ chatId: 'a', seq: 1, at: ago(1), item }] }, new Set(), NOW);
    expect(saysOf(model, c)).toBe(`Wants to run ${how}: npm test`);
    expect(wordsOf(model, c, false).text).toBe(`Wants to run a command ${how}`);
    expect(formsOf(model, c, false).at(-1)!.lines).toBe(2);
  });

  it('keeps what the user has to do for it, however little room there is', () => {
    const model = modelOf([chat('a', { state: 'crashed', agents: [agent('x'), agent('y')] })]);
    expect(html(model, model.chat('a')!, formsOf(model, model.chat('a')!, false).at(-1)!.h)).toMatch(/Restart<.*Look</s);
  });
});

describe('an area seen from far', () => {
  const chats = [chat('Lead', { taskId: 't1' }), chat('Coder', { taskId: 't1', state: 'working', step: { text: 'Running npm test', since: ago(3) } }), chat('Tester', { taskId: 't1', state: 'crashed' }), chat('Reader', { taskId: 't1', accountId: demo.accounts[1]!.id })];
  const model = modelOf(chats);
  const sight = sightOf(model, areasOf(model, project)[0]!, undefined);

  it('has its state and accounts, and its chats with what they do: first those that need the user, then those at work', () => {
    expect(sight).toMatchObject({ name: 't1', text: 'Failed', need: 'stuck' });
    expect(sight.accounts.map((a) => a.text.at(-1))).toEqual(['3', '1']);
    expect(sight.chats.map((c) => [c.name, c.does, c.time])).toEqual([['Tester', expect.any(String), ''], ['Coder', 'Running npm test', '3 min'], ['Lead', 'Done', '1 h ago'], ['Reader', 'Done', '1 h ago']]);
  });

  it('has a line for each chat where they fit, else their names, and says how many have no place', () => {
    const at = (w: number, h: number) => showsIn(sight, w, h);
    expect(at(320, 200)).toMatchObject({ as: 'lines', does: Array(4).fill({ at: 'beside' }), more: 0 });
    expect(at(180, 300).does[1]).toEqual({ at: 'below', text: 'Running npm test' }); // it would be cut beside the name
    const counts = { ...sight, text: '2 of 4 at work', chats: [{ ...sight.chats[1]!, does: '12 agents at work, 2 failed' }] };
    expect(showsIn(counts, 120, 130)).toMatchObject({ text: '2 of 4', does: [null] });
    expect(showsIn(counts, 220, 110)).toMatchObject({ text: '2 of 4 at work', does: [{ at: 'beside', text: '12 agents' }] });
    expect(at(320, 110)).toMatchObject({ as: 'names', more: 0 });
    expect(at(150, 140)).toMatchObject({ as: 'names', more: 3 });
    expect(at(60, 40)).toMatchObject({ does: [], more: 0 });
  });

  it('says how far it is also when it is folded: below its name or beside it, and not at all rather than cut', () => {
    const folded = { ...sight, text: '2 of 4 at work' };
    expect(foldedIn(folded, 185, 39)).toEqual({ below: true, text: '2 of 4 at work' });
    expect(foldedIn(folded, 185, 30)).toEqual({ below: false, text: '2 of 4 at work' });
    expect(foldedIn(folded, 120, 30)).toEqual({ below: false, text: '2 of 4' });
    expect(foldedIn(folded, 70, 20)).toEqual({ below: false, text: '' });
  });
});

describe('who talks to whom', () => {
  const message = (id: string, from: string, to: string, min: number, more: Partial<Message> = {}): Message => ({ id, from, to, kind: 'ask', text: `About ${id}`, replyTo: null, status: 'delivered', reason: null, at: ago(min), ...more });

  it('is one line for two chats that wrote each other lately, none for a chat and its manager; a chosen chat has all of its own as well', () => {
    const chats = [chat('a', { taskId: 't1' }), chat('b', { taskId: 't2' }), chat('c', { parentId: 'a' }), chat('d'), chat('e')];
    const model = modelOf(chats, { messages: [message('old', 'a', 'd', 90), message('m1', 'a', 'b', 5), message('m2', 'b', 'a', 2), message('m3', 'a', 'c', 1, { kind: 'tell' }), message('m4', 'd', 'e', 6)] });
    expect(talksOf(model, project.id).map((x) => x.text)).toEqual(['b asked t1: About m2', 'd asked e: About m4']);
    expect(talksOf(model, project.id, 'a').map((x) => x.message.id)).toEqual(['m3', 'm2', 'm4', 'old']);
  });

  it('is also one for a chat and its manager while an ask is open, and when one of them is chosen', () => {
    const chats = [chat('lead', { taskId: 't1' }), chat('coder', { taskId: 't1', parentId: 'lead' })];
    const ids = (messages: Message[], chosen?: string) => talksOf(modelOf(chats, { messages }), project.id, chosen).map((x) => x.message.id);
    const answer = message('back', 'lead', 'coder', 1, { kind: 'answer', replyTo: 'ask' });
    expect(ids([message('ask', 'coder', 'lead', 2)])).toEqual(['ask']);
    expect(ids([message('ask', 'coder', 'lead', 2), answer])).toEqual([]);
    expect(ids([message('ask', 'coder', 'lead', 2), answer], 'lead')).toEqual(['ask']);
  });

  it('is one between two tasks, with its words when it is the last or of the task of the chosen chat', () => {
    const chats = [chat('a', { taskId: 't1' }), chat('b', { taskId: 't2' }), chat('c', { taskId: 't1' }), chat('d'), chat('e'), chat('f')];
    const model = modelOf(chats, { messages: [message('m1', 'a', 'd', 5), message('m2', 'b', 'a', 3), message('m3', 'c', 'b', 2), message('m4', 'e', 'f', 1)] });
    const links = (chosen: string | null = null) => linksOf(talksOf(model, project.id, chosen), (id) => (id === 'a' || id === 'c' ? 't1' : id === 'b' ? 't2' : 'lone'), chosen).map((l) => [l.from, l.to, l.talks.map((x) => x.message.id), l.told]);
    expect(links()).toEqual([['lone', 'lone', ['m4'], true], ['t1', 't2', ['m3', 'm2'], false], ['t1', 'lone', ['m1'], false]]);
    expect(links('a')).toEqual([['lone', 'lone', ['m4'], true], ['t2', 't1', ['m2', 'm3'], true], ['t1', 'lone', ['m1'], true]]);
  });

  it('stays for two chats while one waits for the answer, however many wrote since', () => {
    const pairs = Array.from({ length: 8 }, (_, i) => [`p${i}`, `q${i}`]);
    const chats = [chat('a', { state: 'waiting_for_chat', waitingFor: 'b' }), chat('b'), ...pairs.flat().map((id) => chat(id))];
    const model = modelOf(chats, { messages: [message('old', 'a', 'b', 40), ...pairs.map(([p, q], i) => message(`m${i}`, p!, q!, 9 - i, { kind: 'tell' }))] });
    expect(talksOf(model, project.id).map((x) => x.message.id)).toEqual(['m7', 'm6', 'm5', 'm4', 'm3', 'm2', 'old']);
  });
});

describe('the agents of a chat', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => agent(`g${i}`));

  it('unfold to three levels, with a large group folded and what is deeper counted', () => {
    const deep = [agent('a'), agent('b', 'working', 'a'), agent('c', 'working', 'b'), agent('d', 'working', 'c'), agent('e', 'working', 'd'), agent('big'), ...many(8).map((x) => ({ ...x, parentId: 'big' }))];
    const short = (open?: string[]) => linesOf(deep, open).map((l) => `${l.depth} ${l.key} ${l.group.length}`);
    expect(short()).toEqual(['0 a 0', '1 b 0', '2 c 2', '0 big 0', '1 big/ 8']);
    expect(short(['big'])).toHaveLength(4 + 8);
  });

  it('that were stopped are named so, neither done nor failed', () => {
    const of = (...states: ChatAgent['state'][]) => states.map((s, i) => agent(`g${i}`, s));
    expect([countsText, tallyText].map((text) => text(of('stopped', 'stopped')))).toEqual(['2 stopped', '2 stopped']);
    expect([countsText, tallyText].map((text) => text(of('done', 'stopped')))).toEqual(['1 done, 1 stopped', '1 done, 1 stopped']);
    expect(tallyText(of('done', 'done'))).toBe('all done');
  });

  it('stand once: unfolded as a tree, with the whole name of the chat, they are not on the card too', () => {
    const model = modelOf([chat('a', { taskId: 't1', name: 'Find out why 214 rows are missing', agents: many(3).map((a) => ({ ...a, state: 'done' })) })]);
    const [a] = areasOf(model, project);
    const lay = (unfolded: Record<string, string[]>, was?: ReturnType<typeof placeMap>) => placeMap(mapAreas(model, [a!], new Set(), new Set(), unfolded), { width: 1440, height: 780 }, {}, was?.kept, !!was);
    const shows = (board: ReturnType<typeof placeMap>, unfolded: Record<string, string[]>) => {
      const html = renderToStaticMarkup(createElement(AreaView, { model, a: a!, box: board.areas[0]!, sel: null, only: null, showAll: false, ready: undefined, unfolded, starting: false, act: {} as MapActs }));
      return ['ags', 'agent-tree'].filter((x) => html.includes(`class="${x}"`));
    };
    const folded = lay({});
    expect(shows(folded, {})).toEqual(['ags']);
    expect(shows(lay({ a: [''] }, folded), { a: [''] })).toEqual(['agent-tree']);
  });
});
