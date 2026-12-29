import { beforeEach, describe, expect, it } from 'vitest';
import type { AppState, BranchLook, Chat, Task } from '../../shared/protocol';
import { makeDemo } from '../demo/data';
import { withProjects } from '../demo/projects-day';
import { mergeAsks, type Merges } from '../home';
import { Model } from '../model';
import { columnsOf, dayOf, daysOf, goesOf, inTurn, isBusy, placesOf, workersOf, type Column } from './columns';
import { after, isWhole, type Kept } from './kept';

const NOW = new Date(2026, 4, 6, 14).getTime();
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
let state: AppState;
let makeTask: Task;
beforeEach(() => {
  const demo = makeDemo(NOW).events[0]!;
  if (demo.type === 'snapshot') makeTask = { ...demo.state.tasks[0]!, checks: { failed: 0, kinds: [{ kind: 'test', is: 'passed', at: ago(1), files: 0 }] } };
  const first = withProjects(makeDemo(NOW), 'five', NOW).events[0]!;
  if (first.type === 'snapshot') state = { ...first.state, projects: first.state.projects.map((p) => ({ ...p, trusted: { at: ago(9_000), folder: p.repoPath } })) };
});
const modelOf = (offline = false) => new Model(state, {}, new Set(), NOW, undefined, offline);
const ready = (...ids: string[]): Merges => new Map(mergeAsks(modelOf()).flatMap((a) => (ids.includes(a.taskId) ? [[a.key, { step: 'ready' as const, way: 'merge' as const }] as const] : [])));
const col = (id: string, merges?: Merges, offline = false): Column => columnsOf(modelOf(offline), merges).find((c) => c.id === id)!;
const change = (name: string, x: Partial<Chat>) => (state = { ...state, chats: state.chats.map((c) => (c.name === name && c.words ? { ...c, ...x } : c)) });
const only = (id: string, ...chats: Partial<Chat>[]) => {
  const like = state.chats.find((c) => c.projectId === id)!;
  state = { ...state, chats: [...state.chats.filter((c) => c.projectId !== id), ...chats.map((c, i): Chat => ({ ...like, state: 'idle', step: null, agents: undefined, quietSince: null, parentId: null, words: undefined, createdAt: ago(600), id: `${id}-x${i}`, name: `Chat ${i}`, ...c }))] };
};
const tasks = (...all: Partial<Task>[]) => (state = { ...state, tasks: all.map((t): Task => ({ ...makeTask, projectId: 'harbor', status: 'open', merged: null, unheard: undefined, ...t })) });
const said = (min: number, text = 'Two prices were rounded twice.', x: Partial<Chat['words']> = {}): Chat['words'] => ({ seq: 1, orderAt: ago(min + 20), answeredAt: ago(min), said: { text, at: ago(min) }, ...x });
const hm = (t: number) => new Date(t).toTimeString().slice(0, 5);
const goes = (c: Column) => {
  const g = goesOf(c, NOW);
  return [...g.parts.map((p) => p.says), g.done, g.ready?.says].filter(Boolean).join(' · ');
};

describe('how a project goes', () => {
  it('counts pieces of work, not chats, and says only what there is', () => {
    expect(goes(col('little-shop'))).toBe('1 failed · 2 at work · 1 silent');
    change('Sign-in flow', { words: undefined });
    expect(goes(col('harbor'))).toMatch(/^2 at work/); // one of its three chats was started by another
    change('Crash on resume', { state: 'asked_you' });
    expect(goes(col('harbor'))).toMatch(/^1 asks you · 1 at work/);
    expect(goes(col('harbor', undefined, true))).not.toMatch(/ask|work|silent|finished/); // not connected: nobody knows
  });

  it('says what finished today, and how much of it is merged or can be', () => {
    tasks({ id: 'a', name: 'Slow start' }, { id: 'b', name: 'Limits' }, { id: 'c', name: 'Prices', status: 'done', merged: { head: 'x', at: ago(100) } });
    only('harbor',
      { taskId: 'a', isCoder: true, words: said(9) }, { taskId: 'b', isCoder: true, words: said(48) }, { taskId: 'c', isCoder: true, words: said(110) },
      { words: said(200, 'It works.') }, { words: said(30, 'Which one?', { ends: { id: 'e', text: 'Which one?', at: ago(30), over: true } }) }, { state: 'stopped', stoppedAt: ago(40), words: said(50) }, { words: said(24 * 60) });
    state = { ...state, tasks: state.tasks.map((t) => (t.id === 'c' ? t : { ...t, coderChatId: `harbor-x${t.id === 'a' ? 0 : 1}` })) };
    expect(goes(col('harbor', ready('a', 'b')))).toBe('1 asks you · 4 finished today: 1 merged · 2 ready to merge');
    const { now, head, yesterday } = daysOf(col('harbor', ready('a')).rests, NOW);
    expect(now.map((r) => [r.name, r.is, r.word, r.link?.says ?? r.text])).toEqual([
      ['Slow start', 'done', '', 'Ready to merge'],
      ['Chat 5', 'stopped', 'Stopped', 'You stopped it.'],
      ['Limits', 'done', '', 'Two prices were rounded twice.'],
      ['Prices', 'done', 'Merged', 'Two prices were rounded twice.'],
      ['Chat 3', 'done', '', 'It works.'],
    ]);
    expect([head, yesterday.length]).toEqual(['today', 1]);
  });

  it('shows the day before in its place when nothing ended today, and the closed chats of the history behind it', () => {
    only('harbor', { words: said(24 * 60) }, { found: 'terminal', closedAt: ago(4000), words: said(5000, 'The old one.') });
    state = { ...state, removedChats: [{ ...state.chats.find((c) => c.projectId === 'harbor')!, id: 'left', name: 'Left', found: 'terminal', closedAt: ago(9000), leftAt: ago(8000), words: said(9100) }] };
    const d = daysOf(col('harbor').rests, NOW);
    expect([d.head, d.now.length, d.yesterday.length, d.before.map((r) => r.name)]).toEqual(['yesterday', 1, 0, ['Chat 1', 'Left']]);
  });

  it('counts a chat that a command of another one started, and to which he never wrote, to the piece of its starter, or shuts it away with its like', () => {
    const run = (min: number, x: Partial<Chat> = {}): Partial<Chat> => ({ found: 'terminal', closedAt: ago(min - 1), parentId: 'harbor-x0', words: said(min, 'Ready.', { orderBy: 'user', userAt: ago(min + 20), asked: { text: 'Say ready.', at: ago(min + 20) } }), ...x });
    only('harbor', { words: said(30) }, run(9), run(8, { found: 'command', parentId: 'harbor-x1' }), run(7, { parentId: 'gone' }), run(6, { parentId: 'gone', words: said(6, 'Two of three.', { hisAt: ago(26) }) }));
    const of = (id: string) => state.chats.find((c) => c.id === id)!;
    state = { ...state, chats: state.chats.filter((c) => c.id !== 'harbor-x1'), removedChats: [{ ...of('harbor-x1'), leftAt: ago(2) }, { ...of('harbor-x3'), id: 'left', leftAt: ago(1) }] };
    const c = col('harbor');
    expect(c.rests.map((r) => [r.key, r.chats])).toEqual([['harbor-x4', ['harbor-x4']], ['harbor-x0', ['harbor-x0', 'harbor-x2', 'harbor-x1']]]); // to the first one he wrote himself
    expect([c.started.map((r) => r.key).sort(), goes(c), c.order]).toEqual([['harbor-x3', 'left'], '2 finished today', null]);
    expect(workersOf(c).map((w) => [w.name, w.chats.length])).toEqual([['Chat 4', 1], ['Chat 0', 3], ['2 chats that other chats started', 2]]);
  });

  it('says what he may not have heard of a task, and of a branch that a chat pushed without one', () => {
    tasks({ id: 'a', name: 'Limits', coderChatId: 'harbor-x0' });
    only('harbor', { taskId: 'a', isCoder: true, words: said(9) }, { words: said(20) });
    state = { ...state, branchLooks: [{ id: 'l', chatId: 'harbor-x1', chatName: 'Chat 1', projectId: 'harbor', remote: 'origin/x', state: 'looked', at: ago(15), model: 'Sonnet', findings: [{ id: 'f', kind: 'left', loud: true, text: 'Only the first 20 are read.' }] } as unknown as BranchLook] };
    expect(daysOf(col('harbor', ready('a')).rests, NOW).now.map((r) => [r.is, r.link?.says, r.link?.thing.kind])).toEqual([['done', 'Ready to merge', 'task'], ['open', '1 thing you may not have heard', 'told']]);
  });

  it('begins with his last order there, not with one that a chat gave', () => {
    change('Crash on resume', { words: { seq: 1, asked: { text: 'Bring it back as it was.', at: ago(30) } } });
    change('Sign-in flow', { words: { seq: 1, asked: { text: 'Look at the roles.', at: ago(5), byChat: true } } });
    expect(col('harbor').order).toMatchObject({ text: 'Bring it back as it was.', at: ago(30) });
  });

  it('tells the strip of the day who asks since when, who failed, and who is at work', () => {
    change('Search filters', { words: { seq: 1, asks: { id: 'q', text: 'Keep the old table?', at: ago(6) } } });
    expect(workersOf(col('atlas')).filter((w) => w.is !== 'over')).toMatchObject([{ name: 'Search filters', is: 'asks', at: Date.parse(ago(6)) }, { name: 'Nightly import', is: 'works', at: null }]);
    expect(workersOf(col('little-shop')).filter((w) => w.failed).map((w) => w.name)).toEqual(['Price rounding']);
  });

  it('says of one piece all that is true of it: a chat asks, another one failed, a third is at work', () => {
    const [failed, works, asks] = [{ state: 'crashed' as const, words: said(20, '', { failed: { text: 'Lost.', at: ago(20) } }) }, { state: 'working' as const, words: said(30) }, { state: 'asked_you' as const, words: said(5, '', { asks: { id: 'q', text: 'Which?', at: ago(5) } }) }];
    const of = (...chats: Partial<Chat>[]) => {
      tasks({ id: 'a', name: 'Refunds', coderChatId: 'harbor-x0' });
      only('harbor', ...chats.map((c) => ({ taskId: 'a', ...c })));
      const c = col('harbor');
      return [goes(c), ...workersOf(c).map((w) => [w.is, w.failed && hm(w.failed)])];
    };
    expect(of(failed, works)).toEqual(['1 failed · 1 at work', ['works', '13:40']]);
    expect(of(failed, asks)).toEqual(['1 asks you · 1 failed', ['asks', '13:40']]);
  });

  it('puts a chat that ended with a question to those that ask, once, and leaves the row of what goes on or came after it', () => {
    const asks = (min: number, x: Partial<Chat['words']> = {}) => said(min, 'Which one?', { ends: { id: `e${min}`, text: 'Which one?', at: ago(min), over: true }, ...x });
    tasks({ id: 'a', name: 'Refunds', coderChatId: 'harbor-x0' });
    only('harbor', { taskId: 'a', isCoder: true, words: asks(90, { answeredAt: ago(20), said: { text: 'Three are left.', at: ago(20) } }) }, { taskId: 'a', words: said(300) }, { words: asks(200) }, { state: 'working', words: asks(50, { orderAt: ago(10) }) }, { state: 'asked_you', words: said(1, '', { asks: { id: 'q', text: 'Now?', at: ago(1) } }) }, { state: 'crashed', words: said(2) });
    const c = col('harbor');
    expect(c.lanes.map((l) => [l.p.name, l.q ? `${l.q.who}|${l.q.text}|${!!l.q.row}` : l.w.is])).toEqual([['Chat 4', 'waits'], ['Chat 3', '|Which one?|false'], ['Refunds', 'Chat 0|Which one?|false'], ['Chat 2', '|Which one?|true'], ['Chat 5', 'failed']]);
    expect([c.works.map((p) => p.name), c.rests.map((x) => x.name)]).toEqual([['Chat 3'], ['Refunds']]);
    expect(goes(c)).toBe('4 ask you · 1 failed · 1 at work · 1 finished today');
    expect(workersOf(c).map((w) => [w.name, w.is])).toEqual([['Chat 4', 'asks'], ['Chat 5', 'over'], ['Chat 3', 'works'], ['Chat 2', 'over'], ['Refunds', 'over']]);
    expect(col('harbor', undefined, true).lanes).toEqual([]); // not connected: nobody knows
  });

  it('has no line in the strip for a task that is only suggested', () => {
    only('harbor');
    tasks({ id: 's', name: 'Tidy up', status: 'suggested', suggestedBy: null, createdAt: ago(50) });
    expect(goes(col('harbor'))).toBe('1 asks you');
    expect(workersOf(col('harbor')).filter((w) => w.at !== null || w.is !== 'over')).toEqual([]);
  });
});

describe('where each project stands', () => {
  const none: Kept = { folded: [], opened: [], hidden: [] };

  it('has an area for one in which something goes on or ended since yesterday; what he did by hand wins', () => {
    const busy = (id: string) => isBusy(col(id), NOW);
    only('field-notes', { words: said(24 * 60) });
    only('tooling', { words: said(3 * 24 * 60) });
    expect([busy('atlas'), busy('field-notes'), busy('tooling')]).toEqual([true, true, false]);
    expect([isWhole({ id: 'a', busy: true }, after(none, 'fold', 'a')), isWhole({ id: 'a', busy: false }, after(none, 'open', 'a')), isWhole({ id: 'a', busy: false }, none)]).toEqual([false, true, false]);
  });

  it('keeps his order; are there more than places, those that need him come first', () => {
    const all = ['harbor', 'atlas', 'little-shop'].map((id) => col(id));
    const ids = (list: Column[]) => list.map((c) => c.id);
    expect(ids(inTurn(all, 3))).toEqual(['harbor', 'atlas', 'little-shop']);
    expect(ids(inTurn(all, 2))).toEqual(['atlas', 'little-shop', 'harbor']);
  });

  it('puts the fourth below the shortest, and the quiet ones at the right or below the shortest', () => {
    const tall = (id: string) => ({ a: 900, b: 300, c: 500, d: 400, e: 100 })[id]!;
    const at = (ids: string, places: number) => placesOf([...ids], places, tall);
    expect(at('ab', 3)).toEqual({ of: [['a'], ['b'], []], quiet: 2 });
    expect(at('abc', 3)).toEqual({ of: [['a'], ['b'], ['c']], quiet: 1 });
    expect(at('abcde', 3)).toEqual({ of: [['a'], ['b', 'd'], ['c', 'e']], quiet: 2 });
    expect(at('ab', 2).quiet).toBe(1);
    expect(at('', 3).quiet).toBe(0);
  });
});

it('writes the day of what is over', () => {
  const at = (iso: string) => dayOf(iso, new Date(2026, 4, 6, 14).getTime(), () => '09:00');
  const day = (y: number, m: number, d: number) => at(new Date(y, m, d, 23, 50).toISOString());
  expect([at(new Date(2026, 4, 6, 9).toISOString()), day(2026, 4, 5), day(2026, 4, 1), day(2026, 3, 28), day(2025, 11, 5)]).toEqual(['09:00', 'Yesterday', 'Friday', '28 Apr', '5 Dec 2025']);
});
