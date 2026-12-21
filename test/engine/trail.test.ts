import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../../src/engine/store.js';
import { readTrail } from '../../src/engine/trail.js';
import type { Chat, Message, Trail, TrailDetail, TrailOf, TrailRows, TranscriptItem } from '../../src/shared/protocol.js';
import { startHarness } from './harness.js';

let dir: string;
let store: Store;
let now: number;
const chats = new Map<string, Chat>();
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'orch-trail-'));
  store = new Store(dir);
  now = Date.parse('2026-12-21T10:00:00.000Z');
  chats.clear();
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const chat = (id: string, x: Partial<Chat> = {}) => void chats.set(id, { id, name: id, accountId: 'a', state: 'idle', createdAt: '2026-12-01T00:00:00.000Z', step: null, ...x } as Chat);
const tick = () => new Date((now += 10_000)).toISOString();
// The lines of a chat, 10 seconds apart; gives the number of the first one.
const lines = (chatId: string, ...items: TranscriptItem[]) => items.map((item) => store.appendTranscript(chatId, tick(), item).seq)[0]!;
const user = (text: string, from = 'user'): TranscriptItem => ({ type: 'user_text', text, from });
const says = (text: string): TranscriptItem => ({ type: 'assistant_text', text });
const call = (callId: string, name: string, input: unknown, subagentOf: string | null = null): TranscriptItem => ({ type: 'tool_call', callId, name, input, subagentOf });
const back = (callId: string, text = 'ok', ok = true, diff?: string): TranscriptItem => ({ type: 'tool_result', callId, ok, text, ...(diff ? { diffs: [{ path: diff, created: false, truncated: false, hunks: [{ oldStart: 1, newStart: 1, lines: ['+new', '-old', '+more'] }] }] } : {}) });
const end: TranscriptItem = { type: 'turn_end', costUsd: null, inputTokens: 100, outputTokens: 20 };
const letter = (from: string, text: string, head = '') => user(`[${head}From chat "${from}", project P, account A]\n${text}`, from);
const message = (id: string, from: string, to: string, kind: Message['kind'], text: string, x: Partial<Message> = {}): Message => {
  const m: Message = { id, from, to, kind, text, replyTo: null, status: kind === 'ask' ? 'answered' : 'delivered', reason: null, at: tick(), ...x };
  store.putMessage(m);
  return m;
};
const read = (of: TrailOf) => readTrail(store, (id) => chats.get(id), of) as Trail;
const detail = (rows: TrailRows | undefined) => readTrail(store, (id) => chats.get(id), { chatId: '' }, rows) as TrailDetail;
// The tree as text: "- ask Beta: What is X? [done]".
const drawn = (t: Trail) => {
  const depth = new Map<string | null, number>([[null, -1]]);
  return t.steps.map((s) => {
    depth.set(s.id, depth.get(s.parentId)! + 1);
    return `${'  '.repeat(depth.get(s.id)!)}${s.kind} ${s.name ?? s.chatId}: ${s.text}${s.count ? ` x${s.count}` : ''} [${[s.state, ...(s.tags ?? [])].join(' ')}]`;
  });
};

// An order that went through an agent and its agent, a chat that asked another one, and a chat that a command started.
function story() {
  chat('Lead');
  chat('Beta');
  chat('Gamma', { removedAt: '2026-12-21T12:00:00.000Z' });
  chat('Gem', { found: 'terminal' });
  lines('Lead', user('An older order'), call('x', 'Edit', { file_path: '/r/old.ts' }), back('x', '', true, '/r/old.ts'), says('Done'), end);
  const order = lines('Lead', user('Fix the login'), call('1', 'Read', { file_path: '/r/a.ts' }), back('1'), call('2', 'Bash', { command: 'git status && ls src' }), back('2'), call('a1', 'Agent', { description: 'Find callers', subagent_type: 'Explore', prompt: 'Find every caller of login()' }));
  lines('Lead', { type: 'subagent', callId: 'a1', status: 'started', description: '', agentId: 'ag-1' }, call('a2', 'Agent', { description: 'Read tests', prompt: 'Read them' }, 'a1'), call('3', 'Grep', { pattern: 'login' }, 'a2'), back('3'), { type: 'subagent', callId: 'a2', status: 'done', description: '', text: 'No tests' }, { type: 'subagent', callId: 'a1', status: 'done', description: '', text: 'Two callers' }, back('a1', 'Two callers'));
  lines('Lead', call('4', 'mcp__orchestrator__ask', { chat: 'Beta', message: 'What does **login** return?' }));
  const ask = message('ask-1', 'Lead', 'Beta', 'ask', 'What does **login** return?', { reason: 'It wrote it' });
  const beta = lines('Beta', letter('Lead', ask.text), call('1', 'mcp__orchestrator__ask', { chat: 'Gamma', message: 'Is null possible?' }));
  const deep = message('ask-2', 'Beta', 'Gamma', 'ask', 'Is null possible?');
  lines('Gamma', letter('Beta', deep.text), says('Yes'), end);
  message('ans-2', 'Gamma', 'Beta', 'answer', 'Yes', { replyTo: 'ask-2' });
  lines('Beta', back('1', 'Yes'), says('A user, or null'), end);
  message('ans-1', 'Beta', 'Lead', 'answer', 'A user, or null', { replyTo: 'ask-1' });
  lines('Lead', back('4', 'A user, or null'), call('5', 'Bash', { command: 'agy -p "review the fix"' }));
  const seq = lines('Gem', user('review the fix'));
  message(`run-Gem-${seq}`, 'Lead', 'Gem', 'ask', 'review the fix');
  lines('Gem', call('g', 'run_command', { CommandLine: 'npm test' }), back('g'), says('Looks fine'));
  message(`run-Gem-${seq}-answer`, 'Gem', 'Lead', 'answer', 'Looks fine', { replyTo: `run-Gem-${seq}` });
  lines('Lead', back('5', 'Looks fine'));
  lines('Lead', call('6', 'Edit', { file_path: '/r/a.ts' }), back('6', '', true, '/r/a.ts'), call('7', 'Bash', { command: 'npm test' }), back('7', '1 failed', false), call('8', 'Edit', { file_path: '/r/a.ts' }), back('8', '', true, '/r/a.ts'), call('9', 'Bash', { command: 'npm test' }), back('9'));
  lines('Lead', { type: 'permission_request', requestId: 'p', tool: 'Bash', input: { command: 'git push' } }, call('10', 'Bash', { command: 'git push' }), back('10', 'The user refused this in Orchestrator.', false), call('11', 'Bash', { command: 'git commit -m fix' }), back('11'), says('Fixed.'), end);
  lines('Lead', user('Now the docs'), call('12', 'Write', { file_path: '/r/README.md' }), back('12', '', true, '/r/README.md'), says('Written'), end);
  return { order, beta };
}

it('shows one order as a tree: agents at any depth, chats that were asked or started, what each changed and ran', () => {
  const { order, beta } = story();
  const t = read({ chatId: 'Lead', seq: order });
  expect(drawn(t)).toEqual([
    'order Lead: Fix the login [done]',
    '  agent Find callers: Find every caller of login() [done]',
    '    agent Read tests: Read them [done]',
    '      reads Lead: 1 search [done]',
    '  ask Beta: What does **login** return? [done]',
    '    ask Gamma: Is null possible? [done]',
    '  started Gem: review the fix [done]',
    '    command Gem: npm test [done]',
    '  file Lead: /r/a.ts x2 [done change]',
    '  command Lead: npm test x2 [done problem]',
    '  permission Lead: git push [failed decision problem]',
    '  commit Lead: git commit -m fix [done change]',
    '  reads Lead: 1 file read, 1 other look [done]',
  ]);
  const by = (text: string) => t.steps.find((s) => s.text === text)!;
  expect(t).toMatchObject({ at: t.steps[0]!.id, live: false, notes: [] });
  expect(t.steps[0]).toMatchObject({ tokens: { input: 100, output: 20 } });
  expect(by('/r/a.ts').lines).toEqual({ added: 4, removed: 2 });
  expect(by('What does **login** return?')).toMatchObject({ why: 'It wrote it', ms: 100_000 });
  expect(by('review the fix')).toMatchObject({ fromFile: true });

  // The same trail from anywhere in it, at the part that was asked for: also from a chat that was removed.
  for (const [of, at] of [
    [{ messageId: 'ans-2' }, 'm:ask-2'],
    [{ chatId: 'Beta', seq: beta }, 'm:ask-1'],
    [{ chatId: 'Gamma' }, 'm:ask-2'],
    [{ chatId: 'Gem' }, 'm:run-Gem-1'],
  ] as [TrailOf, string][]) expect(read(of)).toEqual({ ...t, at });
  expect(drawn(read({ chatId: 'Lead' }))[0]).toBe('order Lead: Now the docs [done]');

  // Each part in full.
  expect(detail(t.steps[0]!.rows)).toMatchObject({ order: { text: 'Fix the login' }, answer: 'Fixed.', hidden: 0 });
  expect(detail(by('Find every caller of login()').rows)).toMatchObject({ order: { text: 'Find every caller of login()' }, answer: 'Two callers', events: [] });
  expect(detail(by('Is null possible?').rows)).toMatchObject({ order: { text: 'Is null possible?' }, answer: 'Yes' });
  expect(detail(by('npm test').rows).events.map((e) => e.item.type)).toEqual(['tool_call', 'tool_result']); // of Gem, the first one
});

it('gives an answer and an agent that come after the next order to the order that they are for', () => {
  chat('Lead');
  chat('Beta');
  const first = lines('Lead', user('Ask Beta'), call('1', 'mcp__orchestrator__ask', { chat: 'Beta', message: 'Slow one' }), call('bg', 'Agent', { description: 'Behind', prompt: 'Go' }), { type: 'subagent', callId: 'bg', status: 'started', description: '', agentId: 'b' }, back('bg', 'Async agent launched'));
  message('ticket-1', 'Lead', 'Beta', 'ask', 'Slow one', { at: new Date(now - 35_000).toISOString() });
  lines('Lead', back('1', 'It works on: ticket'), says('Later'), end);
  const second = lines('Lead', user('Something else'), call('late', 'Bash', { command: 'make' }, 'bg'), back('late'), call('own', 'Bash', { command: 'npm run lint' }), back('own'), { type: 'subagent', callId: 'bg', status: 'done', description: '', text: 'Built' }, says('Linted'), end);
  message('t1-answer', 'Beta', 'Lead', 'answer', 'It is 7', { replyTo: 'ticket-1' });
  lines('Lead', letter('Beta', 'It is 7', 'Answer to your ask, ticket ticket-1] '), call('w', 'Write', { file_path: '/r/seven' }), back('w'), says('Seven'), end);
  expect(drawn(read({ chatId: 'Lead', seq: first }))).toEqual([
    'order Lead: Ask Beta [done]',
    '  ask Beta: Slow one [done]',
    '  agent Behind: Go [done]',
    '    command Lead: make [done]',
    '  file Lead: /r/seven [done change]',
  ]);
  expect(drawn(read({ chatId: 'Lead', seq: second }))).toEqual(['order Lead: Something else [done]', '  command Lead: npm run lint [done]']);
  expect(drawn(read({ chatId: 'Lead' }))[0]).toBe('order Lead: Ask Beta [done]'); // the last turn was for the first order
});

it('says what works now, and what the app does not know, and never calls that a success', () => {
  chat('Lead', { state: 'waiting_for_chat', step: { text: 'Asking Beta', since: '' } });
  chat('Beta', { state: 'working', step: { text: 'Running npm test', since: '' }, found: 'terminal' });
  chat('Old', { found: 'terminal' });
  lines('Beta', user('From before'), says('ok'));
  lines('Lead', user('Go'), call('0', 'mcp__orchestrator__ask', { chat: 'Wall', message: 'Hi' }), back('0', 'Refused: cannot reach that chat.', false));
  message('failed', 'Lead', 'Beta', 'ask', 'First try', { status: 'failed', statusReason: 'It was at its limit.' });
  message('lost', 'Lead', 'Old', 'ask', 'Do you remember?', { status: 'delivered' });
  message('gone', 'Lead', 'Old', 'ask', 'And this?');
  message('gone-answer', 'Old', 'Lead', 'answer', 'Yes', { replyTo: 'gone' });
  message('open', 'Lead', 'Beta', 'ask', 'Test it', { status: 'delivered' });
  lines('Beta', letter('Lead', 'Test it'), call('t', 'Bash', { command: 'npm test' }));
  const t = read({ chatId: 'Lead' });
  expect(drawn(t)).toEqual([
    'order Lead: Go [waiting]',
    '  refused Lead: Asking Wall [failed decision problem]',
    '  ask Beta: First try [failed problem]',
    '  ask Old: Do you remember? [stopped problem]',
    '  ask Old: And this? [done]',
    '  ask Beta: Test it [working]',
    '    command Beta: npm test [working]',
  ]);
  expect(t.live).toBe(true);
  const by = (text: string) => t.steps.find((s) => s.text === text)!;
  expect(by('First try').notes).toEqual(['It was at its limit.']);
  expect(by('Do you remember?').notes).toEqual([expect.stringContaining('older than what was read'), 'Not answered.']);
  expect(by('And this?').notes).toEqual([expect.stringContaining('older than what was read')]);
  expect(by('Test it')).toMatchObject({ now: 'Running npm test', fromFile: true, ms: null });
  // What the chat above did it for is not known: its part stands alone, and says so.
  message('stray', 'Nobody', 'Lead', 'tell', 'Hello');
  expect(read({ messageId: 'stray' })).toMatchObject({ at: 'm:stray', steps: [{ kind: 'tell' }], notes: [expect.stringContaining('is not known')] });
});

it('reads a chat from its session file: the order can be older than its lines, and lines of agents can come late', () => {
  chat('Out', { found: 'terminal' });
  lines('Out', call('1', 'Edit', { file_path: '/r/a.ts' }), back('1', '', true, '/r/a.ts'), says('All done'));
  // Found later in the files of its agents, with the times of then.
  const then = new Date(now - 25_000).toISOString();
  for (const item of [call('a', 'Agent', { description: 'Look', prompt: 'Look around' }), call('b', 'Bash', { command: 'make' }, 'a'), back('b')]) store.appendTranscript('Out', then, item);
  const t = read({ chatId: 'Out' });
  expect(t).toMatchObject({ live: false, steps: [{ kind: 'order', state: 'done', text: '', fromFile: true, notes: [expect.stringContaining('The order itself is not in the app')] }, {}, {}, {}] });
  expect(t.steps.map((s) => s.text)).toEqual(expect.arrayContaining(['Look around', 'make', '/r/a.ts']));
  chat('Empty');
  expect(read({ chatId: 'Empty' }).steps[0]).toMatchObject({ kind: 'order', state: 'stopped', notes: [expect.stringContaining('no order in this chat')] });
});

it('reads the trail of a real order through the engine, also once a chat of it was removed', async () => {
  const h = await startHarness();
  try {
    await h.setup({ Alpha: 'Claude Work', Beta: 'Claude Personal' });
    h.scripts.set('Beta', () => 'Forty-two');
    h.scripts.set('Alpha', async (_p, ctx) => (await ctx.call('ask', { chat: 'Beta', message: 'How many?', summary: 'Count them' })).text);
    const alpha = h.chat('Alpha').id;
    await h.cmd({ type: 'send', chatId: alpha, text: 'Count' });
    await h.waitFor(() => h.turns.find((t) => t.chat === 'Alpha' && t.result) && h.chat('Alpha').state !== 'working', 'Alpha done');
    const beta = h.chat('Beta').id;
    await h.cmd({ type: 'remove_chat', chatId: beta });
    const sent = h.engine.snapshot().messages.find((m) => m.kind === 'user')!;
    const t = await h.cmd<Trail>({ type: 'get_trail', of: { messageId: sent.id } });
    expect(t.steps.map((s) => [s.kind, s.chatId, s.text, s.state])).toEqual([
      ['order', alpha, 'Count', 'done'],
      ['ask', beta, 'Count them', 'done'],
    ]);
    expect(await h.cmd({ type: 'get_trail', of: { messageId: sent.id }, rows: t.steps[1]!.rows })).toMatchObject({ order: { text: 'How many?' }, answer: 'Forty-two' });
  } finally {
    await h.close();
  }
});
