// What the list at the left says: which pieces of work there are, in which order, and that no chat is lost in it.
import { describe, expect, it } from 'vitest';
import type { AppState, Chat, ChatAgent, Task } from '../../../shared/protocol';
import { makeDemo } from '../../demo/data';
import { withMapDay } from '../../demo/map-day';
import { mergeAsks } from '../../home';
import { Model, tellTimesAs, troubleOf } from '../../model';
import { initialState, reduce } from '../../state/reducer';
import { finds, hold, listOf, needsFound, type WorkList } from './pieces';

tellTimesAs('en-GB');
const NOW = new Date(2026, 11, 17, 12).getTime();
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const DAY = 24 * 60;
const day = withMapDay(makeDemo(NOW), NOW, 300).events.reduce(reduce, initialState);
const app = day.app!;
const [shop, bot] = app.projects as [AppState['projects'][number], AppState['projects'][number]];
const CLAUDE = app.accounts.find((a) => a.provider === 'claude')!.id;
const GEMINI = app.accounts.find((a) => a.provider === 'gemini')!.id;

const task = (id: string, x: Partial<Task> = {}): Task => ({ ...app.tasks[0]!, id, name: `Task ${id}`, projectId: shop.id, status: 'open', merged: null, unheard: undefined, pair: undefined, log: [], createdAt: ago(300), coderChatId: null, ...x });
// At rest since `min` minutes, and he has looked at it.
const chat = (id: string, min = 30, x: Partial<Chat> = {}): Chat => ({
  ...app.chats[0]!, id, name: `Chat ${id}`, accountId: CLAUDE, projectId: shop.id, taskId: null, parentId: null, startedBy: undefined, isCoder: false, state: 'idle', waitingFor: null, step: null, quietSince: null, needs: undefined,
  openRequests: undefined, screenWaits: undefined, asksTrust: undefined, failedCommand: undefined, agents: [], limitResetsAt: null, unread: false, found: undefined, openElsewhere: false, closedAt: undefined, createdAt: ago(min + 60),
  lastTurnAt: ago(min), lookedAt: ago(0), words: { seq: 1, answeredAt: ago(min) }, ...x,
});
const works = { state: 'working', step: { text: 'Reading', since: ago(1) } } as const;
const agent = (id: string, state: ChatAgent['state']): ChatAgent => ({ id, parentId: null, callId: id, name: id, kind: '', state, step: null, startedAt: ago(9), endedAt: state === 'working' ? null : ago(1) });
const run = (id: string, by: string | null, x: Partial<Chat> = {}) => chat(id, 5, { found: 'command', parentId: by, accountId: GEMINI, ...x });
const modelOf = (chats: Chat[], tasks: Task[] = [], projects = [shop], offline = false) => new Model({ ...app, projects, chats, tasks, removedChats: [], messages: [], limits: [] }, {}, new Set(), NOW, undefined, offline, chats.filter((c) => c.lookedAt && !c.unread).flatMap((c) => troubleOf(c) ?? []));
const names = (l: WorkList) => l.groups.flatMap((g) => g.pieces.map((p) => p.name));
const kids = (l: WorkList, key: string) => l.groups.flatMap((g) => g.pieces).find((p) => p.key === key)!.kids.map((k) => [k.name, k.says?.().end ?? '']);

describe('the order', () => {
  const chats = [
    chat('old', 3 * DAY),
    chat('seen', 200),
    chat('seen later', 100),
    chat('yesterday', DAY + 60),
    chat('new', 90, { lookedAt: undefined }),
    chat('used up', 40, { state: 'account_limit', limitResetsAt: ago(-60) }),
    chat('silent', 40, { ...works, quietSince: ago(14) }),
    chat('works', 10, works),
    chat('failed', 33, { state: 'crashed', unread: true }),
    chat('failed, seen', 300, { state: 'crashed' }),
    chat('asks first', 5, { state: 'asked_you', words: { seq: 1, asks: { id: 'q', text: 'x', at: ago(11) } } }),
    chat('asks last', 5, { state: 'asked_you', words: { seq: 1, asks: { id: 'q', text: 'x', at: ago(4) } } }),
    chat('question', 2 * DAY, { words: { seq: 1, answeredAt: ago(2 * DAY), orderBy: 'user', ends: { id: 'e', text: 'Shall I?', at: ago(2 * DAY), over: true } } }),
  ];

  it('is first who needs him, also with a question at its end, then who works, who is idle and who stands still; under each head that of Home; what is older is counted', () => {
    const { groups: [g] } = listOf(modelOf(chats));
    expect(g!.pieces.map((p) => [p.head, p.name.slice(5), p.is, p.end, p.strong])).toEqual([
      ['needs', 'asks first', 'asks', '11 min', true],
      ['needs', 'asks last', 'asks', '4 min', true],
      ['needs', 'failed', 'failed', '11:27', true],
      ['needs', 'question', 'ended', 'Tuesday', true],
      ['works', 'works', 'works', '', true],
      ['idle', 'new', 'done', '10:30', true],
      ['idle', 'seen later', 'done', '10:20', false],
      ['idle', 'seen', 'done', '08:40', false],
      ['idle', 'failed, seen', 'failed', '07:00', false],
      ['idle', 'yesterday', 'done', 'Yesterday', false],
      ['still', 'silent', 'open', '14 min', false],
      ['still', 'used up', 'open', 'until 13:00', false],
    ]);
    expect(g!.older.map((p) => p.name)).toEqual(['Chat old']);
    // One that ended outside and still stands here is in History too: it counts once.
    const left = listOf(modelOf([chat('left', 3 * DAY, { found: 'terminal', closedAt: ago(3 * DAY) })])).groups[0]!;
    expect([left.older.flatMap((p) => p.chats).length + left.closed, left.older.map((p) => p.name)]).toEqual([1, ['Chat left']]);
  });

  it('waits while he points at the list: nothing goes, comes or changes its place, but each row says what is so now', () => {
    const was = listOf(modelOf(chats));
    const now = listOf(modelOf([chat('just opened', 0, works), ...chats.filter((c) => c.id !== 'new').map((c) => (c.id === 'seen' ? { ...c, state: 'asked_you' as const, words: { seq: 1, asks: { id: 'q', text: 'x', at: ago(2) } } } : c))]));
    expect(names(now).slice(0, 3)).toEqual(['Chat asks first', 'Chat asks last', 'Chat seen']); // who asks later comes in below
    const held = hold(now, was);
    expect(names(held)).toEqual(names(was));
    expect(held.groups[0]!.pieces.filter((p) => p.gone).map((p) => p.name)).toEqual(['Chat new']);
    expect(held.groups[0]!.pieces.find((p) => p.key === 'seen')).toMatchObject({ head: 'idle', is: 'asks', end: '2 min' });
    expect(held.needs.map((r) => r.id)).toEqual(was.needs.map((r) => r.id));
    expect([was.need, held.need]).toEqual([4, 5]); // how many need him is never old
  });

  it('takes the state of who is not done yet, not a tick or a failure that he has seen', () => {
    const says = (coder: Partial<Chat>, helper: Partial<Chat>) => {
      const l = listOf(modelOf([chat('coder', 3 * DAY, { taskId: 't', ...coder }), chat('helper', 3 * DAY, { taskId: 't', ...helper })], [task('t', { createdAt: ago(4 * DAY) })])).groups[0]!;
      return [...l.pieces.map((p) => [p.is, p.says, p.end, p.still]), l.older.length];
    };
    const badEnd = { failedCommand: 'npm test' }; // its last command failed
    expect(says({ state: 'account_limit', limitResetsAt: ago(-60) }, badEnd)).toEqual([['open', 'Used up', 'until 13:00', true], 0]);
    expect(says({ ...works, quietSince: ago(14) }, badEnd)).toEqual([['open', 'Silent', '14 min', true], 0]);
    expect(says({ state: 'waiting_for_chat', waitingFor: 'helper' }, badEnd)).toEqual([['open', 'Waits', 'Waits', false], 0]);
    expect(says(works, { state: 'crashed' })).toEqual([['works', undefined, '', false], 0]);
    expect(says({}, { state: 'crashed' })).toEqual([1]);
  });

  it('has a quiet project shut, with the time of its last piece, and a busy one open', () => {
    const { groups } = listOf(modelOf([chat('a', 5), chat('b', 3 * DAY, { projectId: bot.id })], [], [shop, bot]));
    expect(groups.map((g) => [g.name, g.busy, g.end])).toEqual([[shop.name, true, '11:55'], [bot.name, false, 'Monday']]);
  });
});

describe('a piece', () => {
  it('is a task or a chat with all that it leads; a chat that another one only started has a piece of its own', () => {
    const l = listOf(modelOf([
      chat('lead', 9, { taskId: 't', name: 'Lead' }),
      chat('ui', 8, { taskId: 't', name: 'Task t · UI engineer', parentId: 'lead', accountId: GEMINI, ...works }),
      chat('alone', 7),
      chat('helper', 6, { parentId: 'alone' }),
      chat('beside', 5, { startedBy: { chatId: 'alone', name: 'Chat alone' }, found: 'claude_app' }),
    ], [task('t'), task('done', { status: 'done', merged: { head: 'x', at: ago(20) } }), task('offer', { status: 'suggested', createdAt: ago(3) })]));
    expect(names(l)).toEqual(['Task offer', 'Task t', 'Chat beside', 'Chat alone', 'Task done']);
    expect(l.groups[0]!.pieces.map((p) => p.end)).toEqual(['Suggested', '', '11:55', '11:54', 'Merged']);
    expect(kids(l, 't:t')).toEqual([['Lead', '11:51'], ['UI engineer', 'At work']]);
    expect(kids(l, 'alone')).toEqual([['Lead', '11:53'], ['Chat helper', '11:54']]);
    expect(kids(l, 'beside')).toEqual([]);
    // A question that is open has its place also while the chat works on for another one.
    const on = listOf(modelOf([chat('q', 5, { ...works, words: { seq: 1, answeredAt: ago(9), orderAt: ago(3), orderBy: 'chat', hisAt: ago(20), ends: { id: 'e', text: 'Shall I?', at: ago(9), over: true } } })]));
    expect([on.need, on.groups[0]!.pieces.map((p) => [p.head, p.is])]).toEqual([1, [['needs', 'ended']]]);
    expect(l.groups[0]!.pieces.find((p) => p.key === 'beside')!.title()).toContain('In the Claude app');
  });

  it('has a row for each chat that a press on the piece does not open', () => {
    const l = listOf(modelOf([chat('coder', 9, { taskId: 't', name: 'Task t · Coder' }), run('r1', 'coder'), run('r2', 'coder')], [task('t')]));
    expect(kids(l, 't:t').map(([name]) => name)).toEqual(['Coder', '2 questions to Gemini, all answered']);
    const model = modelOf([chat('lead', 9), chat('helper', 8, { parentId: 'lead', accountId: GEMINI })]);
    const one = listOf(model, (c) => c.accountId === GEMINI);
    expect(kids(one, 'lead').map(([name]) => name)).toEqual(['Chat helper']);
    expect(finds(model, one, 'helper').map((h) => [h.open, h.first])).toEqual([[true, { kind: 'chat', id: 'helper' }]]);
  });

  it('with a question to him opens the chat that asked it, whose own row says so too, also while that works on', () => {
    const ends = { id: 'e', text: 'Shall I?', at: ago(9), over: true as const };
    const piece = (x: Partial<Chat>) => listOf(modelOf([chat('lead'), chat('led', 9, { parentId: 'lead', words: { seq: 1, answeredAt: ago(9), orderBy: 'user', ends }, ...x })])).groups[0]!.pieces.find((p) => p.key === 'lead')!;
    const says = (x: Partial<Chat>) => {
      const p = piece(x);
      const kid = p.kids.find((k) => k.ids[0] === 'led')!;
      return [p.is, p.opens, kid.ended, kid.lit, kid.says!().end];
    };
    expect(says({})).toEqual(['ended', { kind: 'chat', id: 'led' }, true, false, '11:51']);
    expect(says(works)).toEqual(['ended', { kind: 'chat', id: 'led' }, true, true, 'At work']);
  });

  it('has its agents only while they work, and its short questions to one model in one row from two on', () => {
    const l = listOf(modelOf([
      chat('lead', 9, { ...works, agents: [agent('a', 'working'), agent('b', 'working'), agent('c', 'done')] }),
      run('r1', 'lead'), run('r2', 'lead'), run('r3', 'lead', works), run('r4', 'lead', { accountId: CLAUDE }),
      chat('rests', 9, { agents: [agent('d', 'done')] }),
      run('r5', 'rests'), run('r6', 'rests'),
    ]));
    expect(kids(l, 'lead')).toEqual([['Lead', 'At work'], ['Chat r4', '11:55'], ['2 agents at work', ''], ['3 questions to Gemini: 1 at work, 2 answered', '']]);
    expect(kids(l, 'rests')).toEqual([['2 questions to Gemini, all answered', '']]);
    expect(l.groups[0]!.pieces.map((p) => p.key)).toEqual(['lead', 'rests']); // no question has a row of its own
    // They are no chats, as on the map. One that asks him is, until he answered it.
    const asks = listOf(modelOf([chat('lead', 9, works), chat('helper', 9, { parentId: 'lead' }), run('r1', 'lead', works), run('r2', 'lead'), run('r3', 'lead', { state: 'needs_permission' })]));
    expect(kids(asks, 'lead').map(([name]) => name)).toEqual(['Lead', 'Chat helper', 'Chat r3', '2 questions to Gemini: 1 at work, 1 answered']);
    expect(asks.groups[0]!.pieces[0]!.title()).toContain('2 chats in this piece of work, 1 at work');
  });

  it('says in its sign that something in it is open', () => {
    const finding = { id: 'f', kind: 'left_out', text: 'x', by: 'lead', at: ago(9), loud: true };
    const unheard = { answer: { findings: [finding] } } as unknown as Task['unheard'];
    const l = listOf(modelOf([chat('a', 9, { taskId: 't' }), chat('q', 8, { words: { seq: 1, answeredAt: ago(8), orderBy: 'user', ends: { id: 'e', text: 'Shall I?', at: ago(8), over: true } } }), chat('cmd', 7, { failedCommand: 'npm test' }), chat('d', 5, { taskId: 'green', isCoder: true, failedCommand: 'npm test' })], [task('t', { unheard }), task('green', { checks: { failed: 0, kinds: [] } })]));
    // The last command counts only of a chat without a task: of a task its verdict does (home-new/brought.test.ts has all pages).
    // One that its verdict holds back is a new result all the same.
    const model = modelOf([chat('c', 9, { taskId: 'red', isCoder: true, lookedAt: undefined })], [task('red', { coderChatId: 'c', branch: 'b', worktreePath: '/w' })], [{ ...shop, trusted: { at: ago(99), folder: '/' } }]);
    expect(listOf(model, undefined, 'all', new Map(mergeAsks(model).map((a) => [a.key, { step: 'conflict', way: 'merge' }] as const))).groups[0]!.pieces.map((p) => [p.is, p.strong])).toEqual([['failed', true]]);
    expect(l.groups[0]!.pieces.map((p) => [p.name, p.is]).sort()).toEqual([['Chat cmd', 'failed'], ['Chat q', 'ended'], ['Task green', 'done'], ['Task t', 'open']]);
  });
});

describe('nothing gets lost', () => {
  it('each chat that the list held before stands in one piece, and only in one, on the largest day of the demo', () => {
    const lead = app.chats.find((c) => !c.taskId)!;
    const more = [run('x1', lead.id), run('x2', lead.id), run('n1', null), run('n2', null), chat('closed task', 9, { taskId: 'over' }), chat('no task', 9, { taskId: 'no' }), chat('loop a', 9, { parentId: 'loop b' }), chat('loop b', 9, { parentId: 'loop a' })];
    const model = new Model({ ...app, chats: [...app.chats, ...more], tasks: [...app.tasks, task('over', { status: 'done' }), task('no', { status: 'dismissed' })] }, day.transcripts, new Set(), NOW);
    const all = listOf(model);
    const stand = all.groups.flatMap((g) => [...g.pieces, ...g.older]).flatMap((p) => p.chats);
    expect(stand.length).toBeGreaterThan(300);
    expect([...stand].sort()).toEqual(model.chats.filter((c) => model.live(c)).map((c) => c.id).sort());
    // And each is on a row, or in a row that leads to it.
    const reached = new Set(all.groups.flatMap((g) => [...g.pieces, ...g.older]).flatMap((p) => [...(p.opens.kind === 'chat' ? [p.opens.id] : []), ...p.kids.flatMap((k) => (k.kind === 'agents' ? [] : k.ids))]));
    expect(stand.filter((id) => !reached.has(id))).toEqual([]);
    // Each task that is open, suggested or done too. One that he dismissed is gone.
    const tasks = all.groups.flatMap((g) => [...g.pieces, ...g.older]).flatMap((p) => p.tasks);
    expect(tasks.sort()).toEqual(model.tasks.map((t) => t.id).filter((id) => id !== 'no').sort());
  });

  it('with one account, only its chats are left, and what holds one', () => {
    const model = modelOf([chat('a', 9, { taskId: 't' }), chat('b', 8, { taskId: 't', accountId: GEMINI }), chat('c', 7)], [task('t'), task('offer', { status: 'suggested' })]);
    const l = listOf(model, (c) => c.accountId === GEMINI);
    expect(l.groups.map((g) => g.pieces.map((p) => [p.name, p.chats]))).toEqual([[['Task t', ['b']]]]);
    expect(listOf(model, () => false).groups).toEqual([]);
    // Also where the chat that leads the piece runs on another one.
    const asked = listOf(modelOf([chat('lead', 9), run('r1', 'lead'), run('r2', 'lead')]), (c) => c.accountId === GEMINI);
    expect(asked.groups[0]!.pieces.map((p) => [p.key, p.name, p.opens, p.kids.map((k) => k.name)])).toEqual([['lead', 'Chat lead', { kind: 'chat', id: 'lead' }, ['2 questions to Gemini, all answered']]]);
  });

  it('a chat is found by its own name: its piece stands open, and a short question has a row then', () => {
    const model = modelOf([chat('lead', 9, { taskId: 't', name: 'Lead' }), chat('ui', 8, { taskId: 't', name: 'UI engineer', parentId: 'lead' }), run('r1', 'lead', { name: 'Think it over' }), run('r2', 'lead'), chat('old', 3 * DAY)], [task('t')]);
    const by = (words: string) => finds(model, listOf(model), words).map((h) => [h.piece.name, h.open, h.first.kind === 'chat' ? h.first.id : h.piece.key, h.kids.filter((k) => k.hit).map((k) => k.name)]);
    expect(by('ui eng')).toEqual([['Task t', true, 'ui', ['UI engineer']]]);
    expect(by('think')).toEqual([['Task t', true, 'r1', ['Think it over']]]);
    expect(by('task t')).toEqual([['Task t', false, 't:t', []]]);
    expect(by('chat old')).toEqual([['Chat old', false, 'old', []]]);
    expect(by('nobody')).toEqual([]);
    // While Needs you is pressed, only those.
    const asks = modelOf([chat('one'), chat('two', 5, { state: 'asked_you', step: { text: 'x', since: ago(4) } }), chat('three', 5, { state: 'asked_you', step: { text: 'x', since: ago(4) } })]);
    expect(['chat', 'two', 'one', ''].map((typed) => needsFound(asks, listOf(asks).needs, typed).map((n) => n.id).sort())).toEqual([['three', 'two'], ['two'], [], ['three', 'two']]);
  });
});
