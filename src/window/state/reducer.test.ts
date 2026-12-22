import { describe, expect, it } from 'vitest';
import { stillWaits } from '../../shared/messages';
import type { AppState, ChatAgent, ChatState, EngineEvent, Message } from '../../shared/protocol';
import { makeDemo } from '../demo/data';
import { MESSAGE_CAP, initialState, oldestInLine, reduce, type ClientAction, type ClientState } from './reducer';

const demo = () => makeDemo(Date.parse('2026-12-17T12:00:00Z'));
const snapshot = () => (demo().events[0] as Extract<EngineEvent, { type: 'snapshot' }>).state;
const start = (): ClientState => demo().events.reduce(reduce, initialState);
const apply = (s: ClientState, ...actions: ClientAction[]) => actions.reduce(reduce, s);
const app = (s: ClientState): AppState => s.app!;
const msg = (id: string, at: string, x: Partial<Message> = {}): Message => ({
  id, from: 'c-tlead', to: 'c-tcode', kind: 'tell', text: 'Hi.', replyTo: null, status: 'delivered', reason: null, at, ...x,
});

describe('reduce', () => {
  it('keeps the agents of a chat that comes without them, because they are the same', () => {
    const s = start();
    const chat = app(s).chats.find((c) => c.agents?.length)!;
    const { agents, ...rest } = chat;
    const after = (sameAgents?: true) => app(reduce(s, { type: 'chat', chat: { ...rest, unread: true }, sameAgents })).chats.find((c) => c.id === chat.id);
    expect(after(true)).toMatchObject({ unread: true, agents });
    expect(after()!.agents).toBeUndefined();
  });

  it('ignores events until the first snapshot', () => {
    const s = reduce(initialState, { type: 'message', message: msg('x', '2026-12-17T12:00:00Z') });
    expect(s.app).toBeNull();
  });

  it('replaces or adds accounts, limits, projects, tasks, chats, pairs and rules by their key', () => {
    const s0 = start();
    const a = app(s0);
    const chat = { ...a.chats[0]!, state: 'stopped' as const };
    const newChat = { ...a.chats[0]!, id: 'c-new' };
    const s = apply(
      s0,
      { type: 'account', account: { ...a.accounts[0]!, signedIn: false } },
      { type: 'limits', limits: { ...a.limits[0]!, fiveHour: { usedPct: 99, resetsAt: null } } },
      { type: 'project', project: { ...a.projects[0]!, name: 'Renamed' } },
      { type: 'task', task: { ...a.tasks[0]!, status: 'done' } },
      { type: 'chat', chat },
      { type: 'chat', chat: newChat },
      { type: 'pair', pair: { ...a.pairs[0]!, roundTrips: 9 } },
      { type: 'rules', rules: { ...a.rules[0]!, text: 'New text' } },
      { type: 'rules', rules: { ...a.rules[0]!, scope: { level: 'project', projectId: 'p-web' } } },
      ...[1, 2].map((n): EngineEvent => ({ type: 'use', use: { chats: [], accounts: [], tasks: [{ taskId: 't-dark', today: { tokens: null, workMs: n }, week: { tokens: null, workMs: n }, shares: [] }] }, progress: [{ taskId: `t-${n}`, last: null, stalled: null }] })),
    );
    const b = app(s);
    expect(b.use!.tasks.filter((t) => t.taskId === 't-dark').map((t) => t.today.workMs)).toEqual([2]);
    expect(b.progress!.map((p) => p.taskId)).toEqual(expect.arrayContaining(['t-1', 't-2']));
    expect(b.accounts[0]!.signedIn).toBe(false);
    expect(b.accounts).toHaveLength(a.accounts.length);
    expect(b.limits[0]!.fiveHour!.usedPct).toBe(99);
    expect(b.projects[0]!.name).toBe('Renamed');
    expect(b.tasks[0]!.status).toBe('done');
    expect(b.chats.find((c) => c.id === chat.id)!.state).toBe('stopped');
    expect(b.chats).toHaveLength(a.chats.length + 1);
    expect(b.pairs[0]!.roundTrips).toBe(9);
    expect(b.pairs).toHaveLength(a.pairs.length);
    expect(b.rules.find((r) => r.scope.level === 'app')!.text).toBe('New text');
    expect(b.rules).toHaveLength(a.rules.length + 1);
  });

  it('keeps the commands of a chat until others come, also through its removal', () => {
    const { commands, ...chat } = app(start()).chats.find((c) => c.commands.length)!;
    const of = (s: ClientState) => [...app(s).chats, ...app(s).removedChats].find((c) => c.id === chat.id)!.commands;
    const s = apply(start(), { type: 'chat', chat: { ...chat, state: 'working' } }, { type: 'chat', chat: { ...chat, removedAt: '2026-12-22T12:00:00Z' } }, { type: 'chat', chat });
    expect(of(s)).toEqual(commands);
    const other = [{ name: 'other', description: '', hint: '' }];
    expect(of(apply(s, { type: 'commands', chatId: chat.id, commands: other }, { type: 'chat', chat }))).toEqual(other);
    expect(app(apply(start(), { type: 'chat', chat: { ...chat, id: 'c-new' } })).chats.at(-1)!.commands).toEqual([]);
  });

  it('holds only the newest lines of chats that are not open, and none of a chat that left', () => {
    const chats = app(start()).chats.slice(0, 2).map((c) => c.id);
    const lines = [...chats, 'gone'].flatMap((chatId) => Array.from({ length: 200 }, (_, i): ClientAction => ({ type: 'transcript', event: { chatId, seq: i + 1, at: '2026-12-22T12:00:00Z', item: { type: 'assistant_text', text: 'x' } } })));
    const s = apply({ ...start(), transcripts: {}, past: {} }, ...lines, { type: 'shorten', open: [chats[0]!, null] });
    expect(Object.fromEntries(Object.entries(s.transcripts).map(([id, l]) => [id, l.length]))).toEqual({ [chats[0]!]: 200, [chats[1]!]: 40 });
    expect(apply(s, { type: 'shorten', open: [chats[0]!] })).toBe(s);
  });

  it('takes over the agents that changed, each in its place, and leaves the others and the chat as they are', () => {
    const agent = (id: string, step: string): ChatAgent => ({ id, parentId: null, callId: id, name: id, kind: '', state: 'working', step, startedAt: '2026-12-17T12:00:00Z', endedAt: null });
    const s0 = start();
    const chat = { ...app(s0).chats[0]!, agents: [agent('a', 'Thinking'), agent('b', 'Thinking')] };
    const s = apply(s0, { type: 'chat', chat }, { type: 'agents', chatId: chat.id, agents: [agent('a', 'Running ls'), agent('c', 'Thinking')] });
    expect(app(s).chats.find((c) => c.id === chat.id)).toEqual({ ...chat, agents: [agent('a', 'Running ls'), agent('b', 'Thinking'), agent('c', 'Thinking')] });
  });

  it('appends new messages, updates known ones, and counts what falls off as hidden', () => {
    const s0 = start();
    const hidden = app(s0).messagesHidden;
    const added = apply(s0, { type: 'message', message: msg('n1', '2026-12-17T12:01:00Z') });
    expect(app(added).messages.at(-1)!.id).toBe('n1');
    expect(added.liveMessageId).toBe('n1');
    const answered = apply(added, { type: 'message', message: msg('n1', '2026-12-17T12:01:00Z', { status: 'answered' }) });
    expect(app(answered).messages.filter((m) => m.id === 'n1')).toEqual([expect.objectContaining({ status: 'answered' })]);

    const many = Array.from({ length: MESSAGE_CAP }, (_, i) => ({ type: 'message', message: msg(`b${i}`, '2026-12-17T13:00:00Z') }) as const);
    const full = apply(answered, ...many);
    const waits = app(answered).messages.filter(stillWaits).length;
    expect(app(full).messages).toHaveLength(waits + MESSAGE_CAP);
    expect(app(full).messagesHidden).toBe(hidden + app(answered).messages.length - waits);
  });

  it('takes a found chat that left off the map, and what found chats wrote before is not live news', () => {
    const s0 = apply(start(), { type: 'message', message: msg('n1', '2026-12-17T12:01:00Z') });
    const chat = { ...app(s0).chats[0]!, found: 'terminal' as const, leftAt: '2026-12-17T12:00:00Z' };
    const left = reduce(s0, { type: 'chat', chat });
    expect([app(left).chats, app(left).removedChats].map((l) => l.some((c) => c.id === chat.id))).toEqual([false, true]);
    const back = reduce(left, { type: 'chat', chat: { ...chat, leftAt: null } });
    expect([app(back).chats, app(back).removedChats].map((l) => l.some((c) => c.id === chat.id))).toEqual([true, false]);
    const past = reduce(s0, { type: 'message', message: msg('p1', '2026-12-17T11:59:00Z') });
    expect(app(past).messages.some((m) => m.id === 'p1')).toBe(true);
    expect(past.liveMessageId).toBe('n1');
  });

  it('ignores an update to a message older than the ones it keeps: not added, not live, not counted', () => {
    const s0 = start();
    expect(app(s0).messagesHidden).toBeGreaterThan(0);
    const oldest = app(s0).messages[0]!;
    const before = new Date(Date.parse(oldest.at) - 60_000).toISOString();
    const s = apply(s0, { type: 'message', message: msg('gone-1', before, { status: 'answered' }) });
    expect(app(s).messages).toEqual(app(s0).messages);
    expect(app(s).messagesHidden).toBe(app(s0).messagesHidden);
    expect(s.liveMessageId).toBe(s0.liveMessageId);
  });

  it('updates a known message in place without making it live again', () => {
    const s0 = apply(start(), { type: 'message', message: msg('n1', '2026-12-17T12:01:00Z') }, { type: 'message', message: msg('n2', '2026-12-17T12:02:00Z') });
    const s = apply(s0, { type: 'message', message: msg('n1', '2026-12-17T12:01:00Z', { status: 'answered' }) });
    expect(app(s).messages.map((m) => m.id)).toEqual(app(s0).messages.map((m) => m.id));
    expect(app(s).messages.find((m) => m.id === 'n1')!.status).toBe('answered');
    expect(s.liveMessageId).toBe('n2');
  });

  it('remembers which permission requests the user answered', () => {
    const s = apply(start(), { type: 'permission_answered', chatId: 'c-tcode', requestId: 'perm-1' });
    expect(s.answered['c-tcode']!.map((a) => a.requestId)).toEqual(['perm-1']);
  });

  it('shows a chat that starts as starting until it works, not idle in between', () => {
    const s0 = start();
    const c = app(s0).chats.find((x) => x.id === 'c-traces')!;
    const state = (s: ClientState) => app(s).chats.find((x) => x.id === c.id)!.state;
    const as = (st: ChatState): ClientAction => ({ type: 'chat', chat: { ...c, state: st } });
    const blip = apply(s0, as('starting'), as('idle'));
    expect(state(blip)).toBe('starting');
    expect(state(apply(blip, as('working')))).toBe('working');
    // Nothing came after the start: the window lets go and shows it as the engine has it.
    expect(state(apply(blip, { type: 'start_settled', chatId: c.id }))).toBe('idle');
    expect(state(apply(s0, as('working'), as('idle')))).toBe('idle');
  });

  it('puts older messages in front and lowers the hidden count', () => {
    const s0 = start();
    const older = [msg('o2', '2026-12-17T08:02:00Z'), msg('o1', '2026-12-17T08:01:00Z')];
    const s = apply(s0, { type: 'older_messages', messages: older });
    expect(app(s).messages.slice(0, 2).map((m) => m.id)).toEqual(['o1', 'o2']);
    expect(app(s).messagesHidden).toBe(app(s0).messagesHidden - 2);
    expect(apply(s, { type: 'older_messages', messages: [] }).app!.messagesHidden).toBe(0);
  });

  it('keeps what still waits, however many messages come after it, and "Show older" goes on where it left off', () => {
    const minute = (n: number) => new Date(Date.parse('2026-12-17T10:00:00Z') + n * 60_000).toISOString();
    const all = [msg('question', minute(0), { kind: 'ask' }), msg('for-stopped', minute(1), { status: 'queued' }), msg('note', minute(2), { from: 'app', kind: 'note', status: 'queued' })];
    for (let i = 3; i < MESSAGE_CAP + 200; i++) all.push(msg(`m${i}`, minute(i)));
    const ids = (s: ClientState) => app(s).messages.map((m) => m.id);
    const newest = all.slice(-MESSAGE_CAP);
    // As they come one by one, and as the engine's snapshot has them.
    const empty = { ...snapshot(), messages: [], messagesHidden: 0 };
    const came = apply(initialState, { type: 'snapshot', state: empty }, ...all.map((message) => ({ type: 'message', message }) as const));
    const read = apply(initialState, { type: 'snapshot', state: { ...empty, messages: [...all.slice(0, 2), ...newest], messagesHidden: 198 } });
    for (const s of [came, read]) {
      expect(ids(s)).toEqual(['question', 'for-stopped', ...newest.map((m) => m.id)]);
      expect(app(s).messagesHidden).toBe(198);
      expect(oldestInLine(s)).toBe(newest[0]!.id);
      // The next page joins the newest ones, and stays when a message comes.
      const page = apply(s, { type: 'older_messages', messages: all.slice(150, 200) });
      const next = apply(page, { type: 'message', message: msg('new', minute(9999)) });
      expect(ids(next)).toEqual(['question', 'for-stopped', ...all.slice(150).map((m) => m.id), 'new']);
      expect([oldestInLine(next), app(next).messagesHidden]).toEqual(['m150', 148]);
      const whole = apply(next, { type: 'older_messages', messages: all.slice(0, 150) });
      expect(ids(whole)).toEqual([...all.map((m) => m.id), 'new']);
      expect(app(whole).messagesHidden).toBe(0);
    }
  });

  it('keeps each transcript sorted by seq without duplicates', () => {
    const at = '2026-12-17T12:00:00Z';
    const ev = (seq: number) => ({ chatId: 'c-x', seq, at, item: { type: 'assistant_text' as const, text: String(seq) } });
    const s = apply(
      start(),
      { type: 'transcript', event: ev(2) },
      { type: 'transcript_part', chatId: 'c-x', part: { events: [ev(1), ev(2), ev(3)], lead: [] } },
      { type: 'transcript', event: ev(3) },
    );
    expect(s.transcripts['c-x']!.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it('keeps transcripts of chats that survive a new snapshot and leaves state alone on notify and reply', () => {
    const s0 = start();
    const kept = s0.transcripts['c-tlead'];
    expect(kept?.length).toBeGreaterThan(0);
    const again = reduce(s0, { type: 'snapshot', state: { ...snapshot(), chats: snapshot().chats.filter((c) => c.id !== 'c-tcode') } });
    expect(again.transcripts['c-tlead']).toBe(kept);
    expect(again.transcripts['c-tcode']).toBeUndefined();
    expect(reduce(again, { type: 'notify', chatId: 'c-tlead', title: 't', body: 'b' })).toBe(again);
    expect(reduce(again, { type: 'reply', id: 'w1', ok: true, data: null })).toBe(again);
  });

  it('removes account and cached limits on account_removed and clears limits after sign_out', () => {
    const s0 = start();
    const afterSignOut = reduce(s0, { type: 'account_auth_done', accountId: 'acc-work', kind: 'sign_out', ok: true, message: 'Signed out.' });
    expect(app(afterSignOut).limits.some((l) => l.accountId === 'acc-work')).toBe(false);
    expect(app(afterSignOut).accounts.some((a) => a.id === 'acc-work')).toBe(true);
    const removed = {
      id: 'acc-personal',
      name: 'Claude Personal',
      provider: 'claude' as const,
      configDir: '~/.claude-personal',
      look: { color: 'orange' as const, icon: 'person' as const },
      removedAt: '2026-12-20T15:00:00Z',
    };
    const afterRemove = reduce(s0, { type: 'account_removed', accountId: 'acc-personal', account: removed });
    expect(app(afterRemove).accounts.some((a) => a.id === 'acc-personal')).toBe(false);
    expect(app(afterRemove).removedAccounts).toEqual([removed]);
    expect(app(afterRemove).limits.some((l) => l.accountId === 'acc-personal')).toBe(false);
    const restored = reduce(afterRemove, { type: 'account', account: app(s0).accounts.find((a) => a.id === 'acc-personal')! });
    expect(app(restored).accounts.some((a) => a.id === 'acc-personal')).toBe(true);
    expect(app(restored).removedAccounts).toEqual([]);
    expect(reduce(s0, { type: 'auth_screen', accountId: 'acc-work', data: 'hi' })).toBe(s0);
  });
});
