import { describe, expect, it } from 'vitest';
import { events, steady, talks, teams, works, type MapAgent, type MapChat, type MapState } from './map-data.js';
import type { AppState, Message } from './protocol.js';

// Invented days: nobody's real words.
const NOW = Date.parse('2026-12-17T12:00:00.000Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const chat = (id: string, x: Partial<MapChat> = {}): MapChat => ({
  id, name: `Chat ${id}`, accountId: 'acc', projectId: 'p', taskId: null, parentId: null, isCoder: false, model: 'm', effort: null, permissionMode: 'auto', cwd: '/x', sessionId: null,
  state: 'idle', waitingFor: null, step: null, quietSince: null, card: { knows: '', sendMe: '', asksUserFirst: '' }, contextTokens: null, contextWindow: null, lastTurnAt: null, warmUntil: null,
  openElsewhere: false, limitResetsAt: null, unread: false, openReason: null, commands: [], imageInput: null, createdAt: ago(60), removedAt: null, ...x,
});
const agent = (id: string, name: string, x: Partial<MapAgent> = {}): MapAgent => {
  const state = x.state ?? 'working';
  return { id, parentId: null, callId: id, name, kind: 'implementer', state, step: null, startedAt: ago(30), endedAt: state === 'working' ? null : ago(3), lastAt: ago(1), ...x };
};
const msg = (id: string, from: string, to: string, min: number, x: Partial<Message> = {}): Message => ({ id, from, to, kind: 'tell', text: `Words of ${id}. And more.`, replyTo: null, status: 'delivered', reason: null, at: ago(min), ...x });
const state = (chats: MapChat[], messages: Message[] = [], x: Partial<MapState> = {}): MapState => ({ chats, removedChats: [], messages, pairs: [], tasks: [], ...x });
const many = <T>(n: number, one: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => one(i));

// 85 agents under one chat: two phases of a workflow, builders, readers under an adviser, and a few of other kinds.
const swarm = (): MapAgent[] => [
  agent('adviser', 'Adviser: how to go on', { kind: 'general-purpose' }),
  ...many(34, (i) => agent(`b${i}`, `Build part ${String.fromCharCode(97 + (i % 26))} of the shop`, { lastAt: ago(i === 5 ? 9 : 1), ...(i > 30 ? { state: 'stopped' as const } : {}) })),
  ...many(24, (i) => agent(`f${i}`, `find:area-${i}`, { kind: 'workflow-subagent', run: { id: 'w', name: 'Fault hunt', phase: 'Find' }, ...(i < 20 ? { state: 'done' as const } : i === 20 ? { state: 'failed' as const } : {}) })),
  ...many(11, (i) => agent(`r${i}`, `reproduce:area-${i}`, { kind: 'workflow-subagent', run: { id: 'w', name: 'Fault hunt', phase: 'Reproduce' } })),
  ...many(6, (i) => agent(`e${i}`, `Fresh reader, page ${i}`, { kind: 'Explore', parentId: 'adviser', state: 'done' })),
  ...many(4, (i) => agent(`g${i}`, `Look at idea ${i} again`, { kind: 'general-purpose' })),
  ...many(3, (i) => agent(`s${i}`, `Study ${i}x`, { kind: 'researcher' })),
  ...many(2, (i) => agent(`v${i}`, `Check ${i}x`, { kind: 'workbench:reviewer' })),
];

describe('works', () => {
  it('has a work for each chat he leads, with all that it leads, and one for each that a chat started in the Claude app', () => {
    const chats = [
      chat('late', { createdAt: ago(5) }),
      chat('lead', { createdAt: ago(50), state: 'working' }),
      chat('kid', { parentId: 'lead', createdAt: ago(40), state: 'needs_permission' }),
      chat('run', { parentId: 'kid', found: 'command', createdAt: ago(30) }),
      chat('beside', { startedBy: { chatId: 'lead', name: 'x' }, found: 'claude_app', createdAt: ago(20), agents: [agent('a', 'Look')] }),
      chat('over', { taskId: 'done' }),
      chat('afar', { projectId: 'q', startedBy: { chatId: 'lead', name: 'x' } }),
      chat('lost', { projectId: 'q', createdAt: ago(9), startedBy: { chatId: null, name: 'An old chat' } }),
    ];
    const s = state(chats, [], { tasks: [{ id: 'done', status: 'done' } as AppState['tasks'][number]] });
    const [lead, beside, late] = works(s, 'p');
    expect(lead!.chats.map((c) => [c.id, c.by, c.how, c.depth])).toEqual([['lead', 'user', 'user', 0], ['kid', 'lead', 'app', 1], ['run', 'kid', 'command', 2]]);
    expect(lead).toMatchObject({ key: 'lead', by: 'user', atWork: 1, agents: 0, asks: ['kid'], lastAt: ago(30) });
    // It has a job of its own: nobody on the map leads it, and who started it is only said.
    expect(beside).toMatchObject({ key: 'beside', by: 'lead', atWork: 1, agents: 1, lastAt: ago(1), chats: [{ id: 'beside', by: null, byName: 'Chat lead', how: 'claude_app', depth: 0 }] });
    expect(late!.key).toBe('late');
    expect(works(s, 'q').map((w) => [w.key, w.by, w.chats[0]!.by, w.chats[0]!.byName])).toEqual([['afar', 'lead', null, 'Chat lead'], ['lost', null, null, 'An old chat']]);
  });

  it('loses no chat when two name each other, and has nothing to show of an empty project', () => {
    expect(works(state([chat('a', { parentId: 'b' }), chat('b', { parentId: 'a' })]), 'p').map((w) => w.chats.map((c) => c.id))).toEqual([['a', 'b']]);
    expect(works(state([]), 'p')).toEqual([]);
    expect(works(state([chat('a')]), 'p')).toMatchObject([{ atWork: 0, agents: 0, asks: [] }]);
  });
});

describe('talks', () => {
  const chats = [chat('a'), chat('b', { parentId: 'a' }), chat('c'), chat('d', { projectId: 'q' })];

  it('is one connection for each two chats, however old, with the last words and who owes an answer', () => {
    const s = state(chats, [
      msg('1', 'a', 'b', 600, { kind: 'open_chat' }),
      msg('2', 'b', 'a', 300, { kind: 'ask', summary: 'Which colour\nshall it have?' }),
      msg('3', 'a', 'b', 200),
      msg('4', 'c', 'a', 20, { kind: 'ask', status: 'answered' }),
      msg('5', 'a', 'c', 10, { kind: 'answer', replyTo: '4', text: '## Result\n\nThe gate is **open**. The rest follows.' }),
      msg('6', 'c', 'a', 5, { status: 'failed' }),
      msg('7', 'user', 'a', 1, { kind: 'user' }),
      msg('8', 'd', 'c', 2, { kind: 'ask' }),
    ]);
    const all = talks(s, 'p', NOW);
    expect(all.map((t) => [t.key, t.sent, t.got, t.starter])).toEqual([['a|b', 2, 1, 'a'], ['a|c', 1, 1, null], ['c|d', 0, 1, null]]);
    expect(all[0]).toMatchObject({ firstAt: ago(600), lastAt: ago(200), ageMs: 200 * 60_000, last: { from: 'a', text: 'Words of 3. And more.' }, owed: [{ by: 'a', text: 'Which colour shall it have?', ageMs: 300 * 60_000 }] });
    expect(all[1]).toMatchObject({ last: { from: 'a', text: 'The gate is open. The rest follows.' }, owed: [] });
    expect(talks(s, 'q', NOW).map((t) => t.key)).toEqual(['c|d']);
  });

  it('counts what the engine knows of and the window has not loaded', () => {
    const pairs = [{ a: 'a', b: 'b', roundTrips: 0, sent: 30, got: 14, firstAt: ago(900), lastAt: ago(3) }, { a: 'a', b: 'c', roundTrips: 2 }, { a: 'b', b: 'c', roundTrips: 0, sent: 1, got: 0, firstAt: ago(800), lastAt: ago(800) }];
    expect(talks(state(chats, [msg('1', 'b', 'a', 3)], { pairs }), 'p', NOW)).toMatchObject([
      { key: 'a|b', sent: 30, got: 14, firstAt: ago(900), last: { messageId: '1' } },
      { key: 'b|c', sent: 1, got: 0, last: null, ageMs: 800 * 60_000 },
    ]);
  });
});

describe('teams', () => {
  it('makes a few bodies of 85 agents, each in plain words, and says what is odd in each', () => {
    const all = teams(chat('lead', { agents: swarm() }), NOW);
    expect(all.map((t) => [t.name, t.agents.length, t.working, t.done, t.failed, t.stopped, t.late])).toEqual([
      ['All kinds of work', 5, 5, 0, 0, 0, 0],
      ['Building', 34, 31, 0, 0, 3, 1],
      ['Fault hunt, Find', 24, 3, 20, 1, 0, 0],
      ['Fault hunt, Reproduce', 11, 11, 0, 0, 0, 0],
      ['Fresh reader', 6, 0, 6, 0, 0, 0],
      ['Others', 5, 5, 0, 0, 0, 0],
    ]);
    expect(all.map((t) => t.odd.map((a) => a.id))).toEqual([[], ['b5'], ['f20'], [], [], []]);
    expect(all[4]).toMatchObject({ by: 'adviser', single: false });
  });

  it('leaves three agents alone, and has none of a chat without agents', () => {
    const three = [agent('1', 'find: a'), agent('2', 'find: b'), agent('3', 'find: c')];
    expect(teams(chat('x', { agents: three }), NOW).map((t) => [t.key, t.name, t.single])).toEqual([['1', 'find: a', true], ['2', 'find: b', true], ['3', 'find: c', true]]);
    expect(teams(chat('x', { agents: [...three, agent('4', 'Find: d', { kind: 'Explore' })] }), NOW).map((t) => [t.name, t.agents.length])).toEqual([['find', 4]]);
    expect(teams(chat('x'), NOW)).toEqual([]);
  });

  it('groups by who called them when nothing else is common', () => {
    const agents = [agent('boss', 'Lead the search', { lastAt: ago(30) }), ...['Read a', 'Count b', 'Weigh c', 'Try d'].map((n, i) => agent(`k${i}`, n, { parentId: 'boss', kind: `k${i}` }))];
    expect(teams(chat('x', { agents }), NOW)).toMatchObject([
      { key: 'boss', late: 0 }, // it waits for them, and they give signs
      { key: 'by:boss', name: 'For Lead the search', by: 'boss' },
    ]);
  });

  it('calls late only who is silent for longer than the others are, but never lets all be silent for good', () => {
    const silent = (mins: number[]) => teams(chat('x', { agents: mins.map((m, i) => agent(`a${i}`, `Job ${i}x`, { lastAt: ago(m) })) }), NOW)[0]!.late;
    expect(silent([1, 1, 2, 2, 6])).toBe(1);
    expect(silent([6, 6, 7, 7, 8])).toBe(0); // all of them wait in one queue
    expect(silent([6, 6, 7, 7, 19, 22])).toBe(1);
    expect(silent([60, 60, 60, 60])).toBe(4);
    expect(teams(chat('x', { agents: [agent('a', 'Job', { lastAt: undefined, startedAt: ago(90) })] }), NOW)[0]!.late).toBe(0); // not known
  });

  it('does not call odd what failed for an earlier order, but counts it', () => {
    const agents = [agent('a', 'Job', { state: 'failed', endedAt: ago(90) }), agent('b', 'Other job', { state: 'failed', endedAt: ago(9) })];
    expect(teams(chat('x', { agentsFrom: ago(60), agents }), NOW).map((t) => [t.failed, t.odd.length])).toEqual([[1, 0], [1, 1]]);
  });

  it('calls agents that went with a chat he stopped stopped, not failed', () => {
    const agents = [agent('a', 'Job', { state: 'failed', endedAt: ago(2) }), agent('b', 'Other job', { state: 'failed', endedAt: ago(9) })];
    expect(teams(chat('x', { state: 'stopped', stoppedAt: ago(3), agents }), NOW).map((t) => [t.stopped, t.failed])).toEqual([[1, 0], [0, 1]]);
  });

  it('keeps teams, members and order when agents come and go', () => {
    const [first, ...more] = swarm();
    const was = teams(chat('x', { agents: [first!, ...more.slice(0, 40)] }), NOW);
    const now = teams(chat('x', { agents: [first!, ...more] }), NOW, was);
    // The adviser stood alone and is in a team now; the rest stand where they stood, and the new ones behind them.
    expect(was.map((t) => t.name)).toEqual(['Adviser: how to go on', 'Building', 'Fault hunt, Find']);
    expect(now.map((t) => t.name)).toEqual(['Building', 'Fault hunt, Find', 'All kinds of work', 'Fault hunt, Reproduce', 'Fresh reader', 'Others']);
    // The builders that ended left: what is left of them is that team still, at its place, though it is small now.
    const less = teams(chat('x', { agents: [first!, ...more].filter((a) => !a.id.startsWith('b') || a.id === 'b7').reverse() }), NOW, now);
    expect(less.map((t) => t.key)).toEqual(now.map((t) => t.key));
    expect(less.find((t) => t.name === 'Building')).toMatchObject({ single: false, working: 1 });
    // Four of the builders get a helper with the same start of the name: nobody changes sides.
    const build = many(5, (i) => agent(`n${i}`, i < 3 ? `Mend: ${i}` : `Build ${i}x`));
    const four = teams(chat('x', { agents: build }), NOW);
    expect(teams(chat('x', { agents: [...build, agent('n9', 'Mend: 9')] }), NOW, four).map((t) => t.agents.length)).toEqual([6]);
  });
});

describe('events', () => {
  const lead = chat('lead', { state: 'working', agents: [agent('old', 'Old job')] });
  const quiet = chat('quiet');

  it('says each thing once, the causes first, also when 30 come at once', () => {
    const before = state([lead, quiet], [msg('0', 'lead', 'quiet', 30)]);
    const agents = [agent('old', 'Old job', { state: 'done', endedAt: ago(0), result: 'All is well.' }), ...many(30, (i) => agent(`n${i}`, `New ${i}x`, { startedAt: ago(1) })), agent('sub', 'Sub', { parentId: 'n0', startedAt: ago(1), state: 'stopped', endedAt: ago(0) })];
    const after = state(
      [{ ...lead, agents }, { ...quiet, state: 'crashed' }, chat('kid', { parentId: 'lead', createdAt: ago(1) })],
      [...before.messages, msg('1', 'lead', 'kid', 0.5, { kind: 'ask' }), msg('2', 'kid', 'lead', 0.2, { kind: 'answer', replyTo: '1' }), msg('3', 'user', 'lead', 0.4, { kind: 'user', text: 'Go on, please.' }), msg('4', 'user', 'lead', 0.4, { kind: 'user', byApp: true })],
      { pairs: before.pairs, tasks: before.tasks },
    );
    const got = events(before, after, NOW);
    expect(new Set(got.map((e) => e.key)).size).toBe(got.length);
    expect(got.filter((e) => e.is === 'came' && e.agent)).toHaveLength(31);
    expect(got.filter((e) => !(e.is === 'came' && e.agent)).map((e) => [e.is, e.who, e.other, e.text])).toEqual([
      ['came', 'kid', 'lead', 'Chat kid'],
      ['said', 'lead', 'kid', 'Words of 1. And more.'],
      ['said', 'user', 'lead', 'Go on, please.'],
      ['gave', 'kid', 'lead', 'Words of 2. And more.'],
      ['gave', 'old', 'lead', 'All is well.'],
      ['stopped', 'sub', 'n0', ''],
      ['failed', 'quiet', 'user', ''],
    ]);
    expect(got[0]!.is).toBe('came');
    expect(events(after, { ...after, chats: after.chats.map((c) => ({ ...c })) }, NOW)).toEqual([]); // the same again
  });

  it('is silent when the window opens, connects again, or loads what is old', () => {
    const app = state([lead, quiet, chat('asks', { state: 'asked_you' })], [msg('1', 'lead', 'quiet', 0)]);
    expect(events(null, app, NOW)).toEqual([]);
    expect(events(state([quiet]), structuredClone(app), NOW)).toEqual([]);
    const older = { ...app, messages: [msg('0', 'quiet', 'lead', 50), ...app.messages], chats: app.chats.map((c) => (c.id === 'quiet' ? { ...c, agents: [agent('x', 'Read from a file', { state: 'done' })] } : c)) };
    expect(events(app, older, NOW)).toEqual([]);
  });

  it('says when a chat asks him, finishes for him, or is stopped', () => {
    const next = (from: MapChat, x: Partial<MapChat>) => {
      const s = state([from]);
      const lines = { quiet: [{ chatId: 'quiet', seq: 1, at: ago(0), item: { type: 'assistant_text' as const, text: 'The report of today is ready. It has three parts.' } }] };
      return events(s, { ...s, chats: [{ ...from, ...x }] }, NOW, lines).map((e) => [e.is, e.other, e.text]);
    };
    const need = (id: string) => ({ id, what: `Do ${id}`, mergeOf: null, at: ago(0) });
    expect(next(quiet, { state: 'needs_permission' })).toEqual([['asks', 'user', '']]);
    expect(next({ ...quiet, needs: [need('1')] }, { needs: [need('1'), need('2')] })).toEqual([['asks', 'user', 'Do 2']]);
    expect(next({ ...quiet, state: 'needs_permission' }, { step: { text: 'x', since: ago(0) } })).toEqual([]);
    expect(next({ ...quiet, state: 'working' }, { state: 'finished_unread', unread: true, lastTurnAt: ago(0) })).toEqual([['gave', 'user', 'The report of today is ready.']]);
    expect(next({ ...quiet, state: 'working' }, { state: 'stopped', stoppedAt: ago(0) })).toEqual([['stopped', 'user', '']]);
  });
});

it('holds five projects with 300 chats: a newcomer moves nothing, and all of it is quick', () => {
  const chats = many(300, (i) => chat(`c${String(i).padStart(3, '0')}`, { projectId: `p${i % 5}`, parentId: i % 15 >= 5 ? `c${String(i - 5).padStart(3, '0')}` : null, createdAt: ago(3000 - i), ...(i === 0 ? { state: 'working' as const, agents: swarm().concat(many(15, (n) => agent(`x${n}`, `Mend: ${n}`))) } : {}) }));
  const messages = many(5000, (i) => msg(`m${i}`, chats[i % 300]!.id, chats[(i * 7 + 5) % 300]!.id, 5000 - i, i % 9 ? {} : { kind: 'ask' }));
  const app = state(chats, messages) satisfies MapState;
  const look = (s: MapState, now = NOW) => ({ work: many(5, (i) => works(s, `p${i}`)), talk: talks(s, null, now), body: s.chats.flatMap((c) => teams(c, now)) });
  const was = look(app);
  expect(was.work.map((w) => w.reduce((n, x) => n + x.chats.length, 0))).toEqual([60, 60, 60, 60, 60]);

  const next: MapState = { ...app, chats: [chat('new', { projectId: 'p0', createdAt: ago(4000) }), ...chats], messages: [...messages, msg('new', 'new', 'c001', 9000)] };
  const now = look(next);
  expect(steady(now.work[0]!, was.work[0]!).map((w) => w.key)).toEqual([...was.work[0]!.map((w) => w.key), 'new']);
  expect(steady(now.talk, was.talk).map((t) => t.key)).toEqual([...was.talk.map((t) => t.key), 'c001|new']);

  // Generous, as the Mac may be full: it is about 2 ms on a free one.
  const times = many(15, (i) => {
    const at = performance.now();
    look(next, NOW + i);
    events(app, next, NOW + i);
    return performance.now() - at;
  }).sort((x, y) => x - y);
  expect(times[0]).toBeLessThan(25);
});

const app = {} as AppState;
app satisfies MapState; // a page gives the state it has, as it is
