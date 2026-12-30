import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { workOf } from '../../src/engine/handover-facts.js';
import { Store } from '../../src/engine/store.js';
import { readTrail } from '../../src/engine/trail.js';
import { WAITS_FOR_USER } from '../../src/shared/describe.js';
import type { Chat, Message, Task, Trail, TrailDetail, TrailOf, TrailRows, TrailSummary, TranscriptItem } from '../../src/shared/protocol.js';
import { callKind } from '../../src/shared/trail.js';
import { checksNow } from '../../src/shared/verdict.js';
import { gate, startHarness, type TurnContext } from './harness.js';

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
let finished = ''; // when a task of these tests was
const known = {
  chat: (id: string) => chats.get(id),
  task: (id: string) => ({ id, status: id.startsWith('Done') ? 'done' : 'open', log: [{ at: finished, level: 'info', text: 'Removed the worktree.' }], createdAt: id === 'U' ? '2026-12-16T09:00:00.000Z' : '2026-12-01T00:00:00.000Z' }) as unknown as Task,
  chats: () => chats.values(),
  leftOf: () => 0,
  worktreesOf: (t: Task) => (t.id === 'Done, no folder' ? [] : ['/r']),
};
const read = (of: TrailOf) => readTrail(store, known, of) as Promise<Trail>;
const detail = (rows: TrailRows | undefined, whole = false) => readTrail(store, known, { chatId: '' }, { rows, whole }) as Promise<TrailDetail>;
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
  lines('Gem', call('g', 'run_command', { CommandLine: 'npm test' }), back('g'), call('h', 'write_file', { Path: '/r/notes.md', Content: 'Fine', Overwrite: true }), back('h'), says('Looks fine'));
  message(`run-Gem-${seq}-answer`, 'Gem', 'Lead', 'answer', 'Looks fine', { replyTo: `run-Gem-${seq}` });
  lines('Lead', back('5', 'Looks fine'));
  lines('Lead', call('6', 'Edit', { file_path: '/r/a.ts' }), back('6', '', true, '/r/a.ts'), call('7', 'Bash', { command: 'npm test' }), back('7', '1 failed', false), call('8', 'Edit', { file_path: '/r/a.ts' }), back('8', '', true, '/r/a.ts'), call('9', 'Bash', { command: 'npm test' }), back('9'));
  lines('Lead', { type: 'permission_request', requestId: 'p', tool: 'Bash', input: { command: 'git push' } }, call('10', 'Bash', { command: 'git push' }), { type: 'permission_closed', requestId: 'p', allow: false }, back('10', 'The user refused this in Orchestrator.', false), call('11', 'Bash', { command: 'git commit -m fix' }), back('11'), says('Fixed.'), end);
  lines('Lead', user('Now the docs'), call('12', 'Write', { file_path: '/r/README.md' }), back('12', '', true, '/r/README.md'), says('Written'), end);
  return { order, beta };
}

it('shows one order as a tree: agents at any depth, chats that were asked or started, what each changed and ran', async () => {
  const { order, beta } = story();
  const t = await read({ chatId: 'Lead', seq: order });
  expect(drawn(t)).toEqual([
    'order Lead: Fix the login [done]',
    '  agent Find callers: Find every caller of login() [done]',
    '    agent Read tests: Read them [done]',
    '      reads Lead: 1 search [done]',
    '  ask Beta: What does **login** return? [done]',
    '    ask Gamma: Is null possible? [done]',
    '  started Gem: review the fix [done]',
    '    command Gem: npm test [done]',
    '    file Gem: /r/notes.md [done change]',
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
  ] as [TrailOf, string][]) expect(await read(of)).toEqual({ ...t, at });
  expect(drawn(await read({ chatId: 'Lead' }))[0]).toBe('order Lead: Now the docs [done]');

  // Each part in full.
  expect(await detail(t.steps[0]!.rows)).toMatchObject({ order: { text: 'Fix the login' }, answer: 'Fixed.', hidden: 0 });
  expect(await detail(by('Find every caller of login()').rows)).toMatchObject({ order: { text: 'Find every caller of login()' }, answer: 'Two callers', events: [] });
  expect(await detail(by('Is null possible?').rows)).toMatchObject({ order: { text: 'Is null possible?' }, answer: 'Yes' });
  expect((await detail(by('npm test').rows)).events.map((e) => e.item.type)).toEqual(['tool_call', 'tool_result']); // of Gem, the first one

  // A call that waited has a note about the report of its agent, and lines of older versions have it at the agent's end too.
  chat('Waits');
  const note = '\nThis agent\'s report was delivered to you as a message from "a" (its SubagentHandback call).';
  const agent = (id: string, text?: string): TranscriptItem[] => [call(id, 'Agent', { description: id, prompt: id }), { type: 'subagent', callId: id, status: 'started', description: '', agentId: id }, back(id, note), { type: 'subagent', callId: id, status: 'done', description: '', ...(text ? { text } : {}) }];
  lines('Waits', user('Look'), ...agent('no report'), ...agent('older', note), ...agent('report', 'Two callers'), says('ok'), end);
  const { steps } = await read({ chatId: 'Waits' });
  const answers = await Promise.all(['no report', 'older', 'report'].map(async (text) => (await detail(steps.find((s) => s.text === text)!.rows)).answer));
  expect(answers).toEqual([null, null, 'Two callers']);
});

it('gives an answer and an agent that come after the next order to the order that they are for', async () => {
  chat('Lead');
  chat('Beta');
  const first = lines('Lead', user('Ask Beta'), call('1', 'mcp__orchestrator__ask', { chat: 'Beta', message: 'Slow one' }), call('bg', 'Agent', { description: 'Behind', prompt: 'Go' }), { type: 'subagent', callId: 'bg', status: 'started', description: '', agentId: 'b' }, back('bg', 'Async agent launched'));
  message('ticket-1', 'Lead', 'Beta', 'ask', 'Slow one', { at: new Date(now - 35_000).toISOString() });
  lines('Lead', back('1', 'It works on: ticket'), says('Later'), end);
  const second = lines('Lead', user('Something else'), call('late', 'Bash', { command: 'make' }, 'bg'), back('late'), call('own', 'Bash', { command: 'npm run lint\n\nnpm run typecheck\nnpm test' }), back('own'), { type: 'subagent', callId: 'bg', status: 'done', description: '', text: 'Built' }, says('Linted'), end);
  message('t1-answer', 'Beta', 'Lead', 'answer', 'It is 7', { replyTo: 'ticket-1' });
  lines('Lead', letter('Beta', 'It is 7', 'Answer to your ask, ticket ticket-1] '), call('w', 'Write', { file_path: '/r/seven' }), back('w'), says('Seven'), end);
  expect(drawn(await read({ chatId: 'Lead', seq: first }))).toEqual([
    'order Lead: Ask Beta [done]',
    '  ask Beta: Slow one [done]',
    '  agent Behind: Go [done]',
    '    command Lead: make [done]',
    '  file Lead: /r/seven [done change]',
  ]);
  expect(drawn(await read({ chatId: 'Lead', seq: second }))).toEqual(['order Lead: Something else [done]', '  command Lead: npm run lint … 2 more lines [done]']);
  expect(drawn(await read({ chatId: 'Lead' }))[0]).toBe('order Lead: Ask Beta [done]'); // the last turn was for the first order
});

it('says what works now, and what the app does not know, and never calls that a success', async () => {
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
  const t = await read({ chatId: 'Lead' });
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
  expect(await read({ messageId: 'stray' })).toMatchObject({ at: 'm:stray', steps: [{ kind: 'tell' }], notes: [expect.stringContaining('is not known')] });
});

it('reads a chat from its session file: the order can be older than its lines, and lines of agents can come late', async () => {
  chat('Out', { found: 'terminal' });
  lines('Out', call('1', 'Edit', { file_path: '/r/a.ts' }), back('1', '', true, '/r/a.ts'), says('All done'));
  // Found later in the files of its agents, with the times of then.
  const then = new Date(now - 25_000).toISOString();
  for (const item of [call('a', 'Agent', { description: 'Look', prompt: 'Look around' }), call('b', 'Bash', { command: 'make' }, 'a'), back('b')]) store.appendTranscript('Out', then, item);
  const t = await read({ chatId: 'Out' });
  expect(t).toMatchObject({ live: false, steps: [{ kind: 'order', state: 'done', text: '', fromFile: true, notes: [expect.stringContaining('The order itself is not in the app')] }, {}, {}, {}] });
  expect(t.steps.map((s) => s.text)).toEqual(expect.arrayContaining(['Look around', 'make', '/r/a.ts']));
  // Where the app's copy begins, its oldest order says that there was more, and only that one.
  chat('Long', { found: 'terminal' });
  const first = lines('Long', { type: 'note', text: 'Earlier messages from this outside chat were left out.' }, user('Fix the login'), says('Done'), user('And the logout'), says('Done')) + 1;
  expect(await read({ chatId: 'Long', seq: first })).toMatchObject({ steps: [{ text: 'Fix the login', state: 'done' }], notes: [expect.stringContaining('Older work is not shown')] });
  expect((await read({ chatId: 'Long' })).notes).toEqual([]);
  chat('Empty');
  expect((await read({ chatId: 'Empty' })).steps[0]).toMatchObject({ kind: 'order', state: 'stopped', notes: [expect.stringContaining('no order in this chat')] });
});

it('keeps a word that came in the middle of a turn in its order, whoever sent it, and where the CLI says that the turn goes on', async () => {
  chat('Lead', { state: 'working' });
  chat('Beta');
  chat('Out', { found: 'terminal' });
  const write = [call('1', 'Write', { file_path: '/r/a.ts' }), back('1', '', true, '/r/a.ts')];
  lines('Lead', user('Fix the login'), says('I write the file now.'), user('Keep the old name'), ...write);
  lines('Beta', user('Fix the login'), says('I write the file now.'));
  message('fyi', 'Lead', 'Beta', 'tell', 'The name is x');
  lines('Beta', { ...letter('Lead', 'The name is x'), messageId: 'fyi' } as TranscriptItem, ...write, end);
  lines('Out', user('Fix the login'), { type: 'assistant_text', text: 'I write the file now.', goesOn: true }, user('Keep the old name'), ...write, says('Done'), user('Next one'));
  expect(drawn(await read({ chatId: 'Lead' }))).toEqual(['order Lead: Fix the login [working]', '  said Lead: Keep the old name [done decision]', '  file Lead: /r/a.ts [done change]', '  tell Beta: The name is x [done]']);
  expect(drawn(await read({ chatId: 'Beta' }))).toEqual(['order Beta: Fix the login [done]', '  said Beta: The name is x [done]', '  file Beta: /r/a.ts [done change]']);
  expect(drawn(await read({ chatId: 'Out', seq: 1 }))).toEqual(['order Out: Fix the login [done]', '  said Out: Keep the old name [done decision]', '  file Out: /r/a.ts [done change]']);
});

it('begins no turn with what the user typed into one outside the app: not in the trail, and not in the summary at a move', async () => {
  chat('Out', { found: 'terminal' });
  const write = [call('1', 'Write', { file_path: '/r/a.ts' }), back('1', '', true, '/r/a.ts')];
  const typed = { ...user('Keep the old name'), within: true } as TranscriptItem;
  const first = lines('Out', user('Fix the login'), says('Fixed'), user('Now the logout'), call('0', 'Read', { file_path: '/r/a.ts' }), back('0'), says('I write the file now.'), { type: 'note', text: 'Message from "Beta": The name is x' }, typed, ...write);
  const trail = await read({ chatId: 'Out', seq: first + 2 });
  expect(trail.steps[0]!.text).toBe('Now the logout');
  expect(trail.steps.map((s) => s.text).filter((t) => t === 'Keep the old name')).toHaveLength(1);
  expect(trail.steps.map((s) => s.text)).toContain('/r/a.ts');
  // Asked from the typed line, it is the same trail.
  expect((await read({ chatId: 'Out', seq: first + 7 })).steps.map((s) => s.text)).toEqual(trail.steps.map((s) => s.text));
  const { last } = workOf(store.transcriptAfter('Out', 0));
  expect(last!.orders.map(({ item }) => item.type === 'user_text' && item.text)).toEqual(['Now the logout', 'Keep the old name']);
  expect(last!.steps).toHaveLength(2);
});

it('shows what another chat told or asked in the middle of an order at its place, by whom, and leads to the trail of that', async () => {
  for (const id of ['Beta', 'Gamma', 'Term']) chat(id);
  lines('Gamma', user('Name things'));
  lines('Beta', user('Fix the login'), says('I write the file now.'));
  message('fyi', 'Gamma', 'Beta', 'tell', 'The name is x');
  const told = lines('Beta', { ...letter('Gamma', 'The name is x'), messageId: 'fyi' } as TranscriptItem);
  message('ask', 'Gamma', 'Beta', 'ask', 'Is it done?', { status: 'delivered' });
  lines('Beta', letter('Gamma', 'Is it done?'), call('1', 'Write', { file_path: '/r/a.ts' }), back('1', '', true, '/r/a.ts'), says('Fixed'), end);
  lines('Gamma', says('ok'), end);
  const t = await read({ chatId: 'Beta' });
  expect(drawn(t)).toEqual(['order Beta: Fix the login [done]', '  said Beta: The name is x [done]', '  said Beta: Is it done? [stopped problem]', '  file Beta: /r/a.ts [done change]']);
  expect(t.steps[1]).toMatchObject({ by: 'Gamma', rows: { ranges: [[told, told]], messageId: 'fyi' } });
  expect(t.steps[2]!.notes).toEqual(['Not answered.']);
  expect((await detail(t.steps[1]!.rows)).order).toEqual({ text: 'The name is x' });
  expect(drawn(await read({ messageId: 'fyi' }))).toEqual(['order Gamma: Name things [done]', '  tell Beta: The name is x [done]', '  ask Beta: Is it done? [stopped problem]']);
  // Between two terminals it is a note, which has only the name.
  lines('Term', user('Go'), { type: 'note', text: 'Message from "Planner": use port 80' }, end);
  expect(drawn(await read({ chatId: 'Term' }))).toEqual(['order Term: Go [done]', '  note Term: Message from "Planner": use port 80 [done]']);
});

it('gives what an agent sent behind the next order to the order that started the agent, from the message too', async () => {
  chat('Lead');
  chat('Beta');
  const one = lines('Lead', user('Order one'), call('bg', 'Agent', { description: 'Behind', prompt: 'Go' }), { type: 'subagent', callId: 'bg', status: 'started', description: '', agentId: 'b' }, back('bg', 'Async agent launched'), says('Started'), end);
  const two = lines('Lead', user('Order two'), call('x', 'Bash', { command: 'npm run lint' }), call('q', 'mcp__orchestrator__ask', { chat: 'Beta', message: 'What is X?' }, 'bg'));
  message('ask', 'Lead', 'Beta', 'ask', 'What is X?');
  lines('Beta', letter('Lead', 'What is X?'), says('1'), end);
  message('answer', 'Beta', 'Lead', 'answer', '1', { replyTo: 'ask' });
  lines('Lead', back('q', '1'), back('x'), { type: 'subagent', callId: 'bg', status: 'done', description: '', text: 'Built' }, says('Linted'), end);
  const first = ['order Lead: Order one [done]', '  agent Behind: Go [done]', '    ask Beta: What is X? [done]'];
  expect(drawn(await read({ chatId: 'Lead', seq: one }))).toEqual(first);
  expect(drawn(await read({ chatId: 'Lead', seq: two }))).toEqual(['order Lead: Order two [done]', '  command Lead: npm run lint [done]']);
  expect(drawn(await read({ messageId: 'ask' }))).toEqual(first);
});

// What a chat tells another, and the reply that comes back, as the engine writes them.
const tells = (from: string, to: string, text: string, id: string) => {
  const seq = lines(from, call(id, 'mcp__orchestrator__tell', { chat: to, message: text }));
  message(id, from, to, 'tell', text, { status: 'answered' });
  lines(from, back(id, `Delivered to "${to}".`));
  return seq;
};
const reads = (from: string, to: string, text: string, id: string) => lines(to, { ...letter(from, text), messageId: id } as TranscriptItem);
const replies = (from: string, to: string, text: string, id: string) => void message(`${id}-reply`, from, to, 'answer', text, { replyTo: id });
const gets = (from: string, to: string, text: string, id: string) => lines(to, { type: 'user_text', from, text: `[Reply to your message] From chat "${from}", project P, account A\n${text}`, messageId: `${id}-reply` });
const works = (id: string, command: string) => lines(id, call(command, 'Bash', { command }), back(command), says(`${command} is done`), end);

it('keeps the turns that replies to a tell wake in the order that sent it, from wherever it is opened', async () => {
  for (const id of ['Lead', 'B', 'C', 'D']) chat(id);
  lines('Lead', user('Hand it out'));
  for (const to of ['B', 'C', 'D']) tells('Lead', to, `Job of ${to}`, `t${to}`);
  lines('Lead', says('Handed out'), end);
  for (const by of ['B', 'C', 'D']) {
    reads('Lead', by, `Job of ${by}`, `t${by}`);
    works(by, `make ${by}`);
    replies(by, 'Lead', `${by} is ready`, `t${by}`);
  }
  // One reply by itself, then two that are joined in one turn.
  const one = gets('B', 'Lead', 'B is ready', 'tB');
  const said = works('Lead', 'check B') + 2;
  const two = gets('C', 'Lead', 'C is ready', 'tC');
  gets('D', 'Lead', 'D is ready', 'tD');
  works('Lead', 'check C and D');
  const first = ['order Lead: Hand it out [done]', ...['B', 'C', 'D'].flatMap((x) => [`  tell ${x}: Job of ${x} [done]`, `    command ${x}: make ${x} [done]`]), '  command Lead: check B [done]', '  command Lead: check C and D [done]'];
  const opened = async (of: TrailOf) => {
    const t = await read(of);
    expect(drawn(t)).toEqual(first);
    return t.steps.find((s) => s.id === t.at)!.text;
  };
  expect(await opened({ chatId: 'Lead' })).toBe('Hand it out');
  expect(await opened({ chatId: 'Lead', seq: one })).toBe('Job of B');
  expect(await opened({ chatId: 'Lead', seq: said })).toBe('Hand it out');
  expect(await opened({ chatId: 'Lead', seq: two + 1 })).toBe('Job of D');
  expect(await opened({ messageId: 'tC-reply' })).toBe('Job of C');
  const t = await read({ chatId: 'Lead' });
  expect(await detail(t.steps[1]!.rows)).toMatchObject({ order: { text: 'Job of B' }, answer: 'B is ready' });
  expect((await detail(t.steps[0]!.rows)).answer).toBe('check C and D is done');
});

it('gives a reply behind the next order to the order that it answers, also when both come in one turn or that one was cut', async () => {
  for (const id of ['Lead', 'B', 'C']) chat(id);
  const one = lines('Lead', user('One'));
  tells('Lead', 'B', 'Job', 'tB');
  lines('Lead', { ...end, cut: 'interrupted' } as TranscriptItem);
  const two = lines('Lead', user('Two'));
  tells('Lead', 'C', 'Other job', 'tC');
  lines('Lead', says('ok'), end);
  replies('B', 'Lead', 'B is ready', 'tB');
  const reply = gets('B', 'Lead', 'B is ready', 'tB');
  works('Lead', 'check B');
  // The app wakes it once more: that goes on with the turn before.
  lines('Lead', { type: 'user_text', from: 'app', text: '[From the app] task/x was merged into main. "x" is done: go on.' });
  works('Lead', 'npm run release');
  replies('C', 'Lead', 'C is ready', 'tC');
  const first = ['order Lead: One [done problem]', '  tell B: Job [done]', '  command Lead: check B [done]', '  command Lead: npm run release [done]'];
  const second = ['order Lead: Two [done]', '  tell C: Other job [done]'];
  for (const seq of [one, reply, reply + 2, reply + 6]) expect(drawn(await read({ chatId: 'Lead', seq }))).toEqual(first);
  expect((await read({ chatId: 'Lead' })).steps[0]!.notes).toEqual(['An earlier turn of it was cut. It was interrupted.']);
  expect(drawn(await read({ chatId: 'Lead', seq: two }))).toEqual(second);
  // The user's next order in one turn with the reply to the second one: the user's word counts.
  gets('C', 'Lead', 'C is ready', 'tC');
  const three = lines('Lead', user('Three'));
  works('Lead', 'npm run lint');
  expect(drawn(await read({ chatId: 'Lead', seq: two }))).toEqual(second);
  expect(drawn(await read({ chatId: 'Lead', seq: three + 1 }))).toEqual(['order Lead: Three [done]', '  command Lead: npm run lint [done]']);
});

it('follows a chain of tells whose replies come back one after the other', async () => {
  for (const id of ['Lead', 'Mid', 'Low', 'Deep']) chat(id);
  lines('Lead', user('Top'));
  tells('Lead', 'Mid', 'For Mid', 't1');
  lines('Lead', says('sent'), end);
  for (const [by, to, id, from, was] of [['Mid', 'Low', 't2', 'Lead', 't1'], ['Low', 'Deep', 't3', 'Mid', 't2']] as const) {
    reads(from, by, `For ${by}`, was);
    tells(by, to, `For ${to}`, id);
    lines(by, says('sent on'), end);
    replies(by, from, 'sent on', was);
    gets(by, from, 'sent on', was);
    works(from, `${from} waits`);
  }
  reads('Low', 'Deep', 'For Deep', 't3');
  works('Deep', 'make');
  replies('Deep', 'Low', 'made', 't3');
  const last = gets('Deep', 'Low', 'made', 't3');
  works('Low', 'make install');
  const t = await read({ chatId: 'Low', seq: last });
  expect(drawn(t)).toEqual([
    'order Lead: Top [done]',
    '  tell Mid: For Mid [done]',
    '    tell Low: For Low [done]',
    '      tell Deep: For Deep [done]',
    '        command Deep: make [done]',
    '      command Low: make install [done]',
    '    command Mid: Mid waits [done]',
    '  command Lead: Lead waits [done]',
  ]);
  expect(t.at).toBe('m:t3');
});

it('stays bounded and quick for two chats that go on answering each other', async () => {
  for (const id of ['A', 'B']) chat(id);
  const start = lines('A', user('Settle it'));
  for (let i = 0; i < 20; i++) {
    tells('A', 'B', `Round ${i}`, `r${i}`);
    lines('A', says('sent'), end);
    reads('A', 'B', `Round ${i}`, `r${i}`);
    works('B', `try ${i}`);
    replies('B', 'A', `no, ${i}`, `r${i}`);
    gets('B', 'A', `no, ${i}`, `r${i}`);
  }
  lines('A', says('Settled'), end);
  const { steps, notes } = await read({ chatId: 'A' });
  expect([steps.length, steps[0]!.text, steps[0]!.rows!.ranges, notes]).toEqual([41, 'Settle it', [[start, start + 102]], []]);
});

it('tells the user\'s next order from what a CLI goes on with by itself after the report of an agent, and gives that to the order of the agent', async () => {
  chat('Lead');
  const start = (id: string): TranscriptItem[] => [call(id, 'Agent', { description: id, prompt: 'Go' }), { type: 'subagent', callId: id, status: 'started', description: '', agentId: id }, back(id, 'Async agent launched')];
  const report = (id: string): TranscriptItem => ({ type: 'subagent', callId: id, status: 'done', description: '', text: 'found' });
  // A CLI without a screen: that turn has no end.
  const deeper: TranscriptItem[] = [call('n1', 'Agent', { description: 'n1', prompt: 'Look' }, 'a1'), { type: 'subagent', callId: 'n1', status: 'started', description: '', agentId: 'n1' }];
  lines('Lead', user('One'), ...start('a1'), ...deeper, says('Started'), end, report('a1'), call('1', 'Bash', { command: 'use it' }), back('1'), says('Used'));
  const two = lines('Lead', user('Two'), ...start('a2'), ...start('a3'), says('ok'), end, report('a2'), says('Used too'), end);
  const three = lines('Lead', user('Three'), says('ok'), end);
  // An agent of an agent wakes nobody here.
  const late = lines('Lead', report('a3'), report('n1'), call('2', 'Bash', { command: 'use the last' }), back('2'), says('All used'), end);
  const first = ['order Lead: One [done]', '  agent a1: Go [done]', '    agent n1: Look [done]', '  command Lead: use it [done]'];
  const second = ['order Lead: Two [done]', '  agent a2: Go [done]', '  agent a3: Go [done]', '  command Lead: use the last [done]'];
  expect(drawn(await read({ chatId: 'Lead', seq: two - 1 }))).toEqual(first);
  for (const seq of [two, late + 2]) expect(drawn(await read({ chatId: 'Lead', seq }))).toEqual(second);
  expect(drawn(await read({ chatId: 'Lead', seq: three }))).toEqual(['order Lead: Three [done]']);

  // The same outside the app, where no line ends a turn.
  chat('Out', { found: 'terminal' });
  const one = lines('Out', user('One'), ...start('a1'), ...deeper, says('It works'), report('a1'), says('Good'));
  const next = lines('Out', user('Two'), ...start('b'), says('It looks'), report('b'), report('n1'), call('3', 'Bash', { command: 'mend it' }), back('3'), says('Mended'));
  expect(drawn(await read({ chatId: 'Out', seq: one }))).toEqual(['order Out: One [done]', '  agent a1: Go [done]', '    agent n1: Look [done]']);
  expect(drawn(await read({ chatId: 'Out', seq: next }))).toEqual(['order Out: Two [done]', '  agent b: Go [done]', '  command Out: mend it [done]']);
});

it('says of an agent that somebody stopped that it was stopped, and calls it no failure', async () => {
  chat('Lead');
  const order = lines('Lead', user('One'), call('a1', 'Agent', { description: 'Hunt', prompt: 'Go' }), { type: 'subagent', callId: 'a1', status: 'started', description: '', agentId: 'a1' }, back('a1', 'Async agent launched'), { type: 'subagent', callId: 'a1', status: 'failed', stopped: true, description: '' }, says('ok'), end);
  const agent = (await read({ chatId: 'Lead', seq: order })).steps.find((s) => s.kind === 'agent')!;
  expect(agent).toMatchObject({ state: 'stopped', notes: expect.arrayContaining(['It was stopped before it was done.']) });
  expect(agent.tags ?? []).not.toContain('problem');
  expect(agent.ms).not.toBeNull();
});

it('notes a subagent that the app held back once, which is no agent and no failure', async () => {
  chat('Lead');
  const hint = 'PreToolUse:Agent hook error: [From the app] Not started yet. "Desk" seems to know this already, ask it first:\n- "Desk": the lamp\nIt has the context.';
  const order = lines('Lead', user('One'), call('a1', 'Agent', { description: 'Hunt', prompt: 'Go' }), back('a1', hint, false), says('Done'), end);
  const t = await read({ chatId: 'Lead', seq: order });
  expect(t.steps.slice(1).map((s) => [s.kind, s.state, s.text, s.tags ?? []])).toEqual([['note', 'done', 'Held back once: Hunt. "Desk" may know it already.', []]]);
  expect(t.summary!.problems).toEqual([]);
});

it('knows from an older line without an id, and from the news of an ask or tell that failed, what it was about', async () => {
  for (const id of ['Lead', 'B']) chat(id);
  lines('Lead', user('One'));
  tells('Lead', 'B', 'Job', 'tB');
  lines('Lead', says('sent'), end);
  message('tB-reply', 'B', 'Lead', 'answer', 'B is ready', { replyTo: 'tB' });
  const two = lines('Lead', user('Two'), says('ok'), end);
  lines('Lead', letter('B', 'B is ready', 'Reply to your message] '));
  works('Lead', 'check B');
  message('none', 'B', 'Lead', 'note', '[No reply to your message to "B"] It was stopped.', { replyTo: 'tB' });
  const none = lines('Lead', { type: 'user_text', from: 'B', text: '[No reply to your message to "B"] It was stopped.', messageId: 'none' });
  works('Lead', 'go without B');
  expect(drawn(await read({ chatId: 'Lead', seq: none + 1 }))).toEqual(['order Lead: One [done]', '  tell B: Job [done]', '  command Lead: check B [done]', '  command Lead: go without B [done]']);
  expect(drawn(await read({ chatId: 'Lead', seq: two }))).toEqual(['order Lead: Two [done]']);
});

it('gives work to the ask that was read, not to one with the same words that failed before', async () => {
  chat('Lead');
  chat('Beta');
  lines('Lead', user('Go'), call('1', 'mcp__orchestrator__ask', { chat: 'Beta', message: 'Run the tests' }));
  message('lost', 'Lead', 'Beta', 'ask', 'Run the tests', { status: 'failed', statusReason: 'It is at its limit.' });
  lines('Lead', back('1', 'at its limit', false), call('2', 'mcp__orchestrator__ask', { chat: 'Beta', message: 'Run the tests' }));
  message('read', 'Lead', 'Beta', 'ask', 'Run the tests');
  lines('Beta', letter('Lead', 'Run the tests'), call('t', 'Bash', { command: 'npm test' }), back('t'), says('Green'), end);
  message('green', 'Beta', 'Lead', 'answer', 'Green', { replyTo: 'read' });
  lines('Lead', back('2', 'Green'), says('ok'), end);
  expect(drawn(await read({ chatId: 'Lead' }))).toEqual(['order Lead: Go [done]', '  ask Beta: Run the tests [failed problem]', '  ask Beta: Run the tests [done]', '    command Beta: npm test [done]']);
});

it('takes the answer to a permission from its record, never from what a command printed', async () => {
  const asks = (id: string, command: string): TranscriptItem[] => [{ type: 'permission_request', requestId: id, tool: 'Bash', input: { command } }, call(id, 'Bash', { command })];
  chat('Lead');
  const denied = 'git@github.com: Permission denied (publickey).';
  lines('Lead', user('Push'), ...asks('1', 'git push'), { type: 'permission_closed', requestId: '1', allow: true }, back('1', denied, false), ...asks('2', 'make'), { type: 'permission_closed', requestId: '2' }, back('2', denied, false), call('3', 'Bash', { command: './run.sh' }), back('3', 'zsh: permission denied: ./run.sh', false), end);
  const t = await read({ chatId: 'Lead' });
  expect(drawn(t).slice(1)).toEqual(['  permission Lead: git push [done decision]', '  commit Lead: git push [failed problem]', '  permission Lead: make [stopped decision]', '  command Lead: make [failed problem]', '  command Lead: ./run.sh [failed problem]']);
  expect(t.steps[3]!.notes).toEqual([expect.stringContaining('the app does not know which')]);
  // That nobody answered is known where the CLI says so, also of what an agent asked in a terminal.
  chat('Gem');
  const late = `permission check failed for command "touch a": Permission prompt for action 'command' on target 'touch a' timed out waiting for user response after 60s; the user did not respond, which is not an explicit denial.`;
  lines('Gem', user('Make'), ...asks('1', 'make'), { type: 'permission_closed', requestId: '1' }, back('1', 'It did not run: Gemini no longer waited for your answer.', false), call('a', 'invoke_subagent', { Role: 'Maker', Prompt: 'x' }), { type: 'subagent', callId: 'a', status: 'started', description: '' }, call('2', 'run_command', { CommandLine: 'touch a' }, 'a'), back('2', late, false), { type: 'subagent', callId: 'a', status: 'done', description: '', text: 'No' }, end);
  const gem = await read({ chatId: 'Gem' });
  expect(drawn(gem).slice(1).sort()).toEqual(['    permission Gem: touch a [stopped decision]', '  agent Maker: x [done]', '  permission Gem: make [stopped decision]']);
  expect([gem.steps.filter((s) => s.kind === 'permission').map((s) => s.notes), gem.summary.decisions.map((d) => d.kind), gem.summary.problems]).toEqual([[['Not answered.'], ['Not answered.']], ['unanswered', 'unanswered'], []]);
});

it('a check that waited for the user when the app quit did not run: no command and no check tells of it', async () => {
  chat('Lead');
  lines('Lead', user('Test it'), { type: 'permission_request', requestId: '1', tool: 'Bash', input: { command: 'npm test' } }, call('1', 'Bash', { command: 'npm test' }), { ...end, cut: 'quit' } as TranscriptItem, { type: 'permission_closed', requestId: '1' });
  const t = await read({ chatId: 'Lead' });
  expect([drawn(t).slice(1), t.summary.checks]).toEqual([['  permission Lead: npm test [stopped decision]'], []]);
});

it('says of a chat that asks him that it waits for him, what it asks, and of a call without a result only that', async () => {
  const work = (command: string) => [user('Make the file'), call('0', 'Bash', { command }), back('0'), call('1', 'Bash', { command })];
  const seen = async (chatId: string) => {
    const t = await read({ chatId });
    return { drawn: drawn(t), checks: t.summary.checks.map((c) => c.end), asked: t.summary.decisions.map((d) => [d.kind, d.text]) };
  };
  const step = { text: WAITS_FOR_USER, since: new Date(now).toISOString() };
  // In a terminal of his own. The same check ran before: it does not run now.
  chat('There', { state: 'working', found: 'terminal', step, words: { seq: 4, calls: [{ id: '1', text: 'It wants to run: npm test' }] } });
  lines('There', ...work('npm test'));
  expect(await seen('There')).toEqual({ drawn: ['order There: Make the file [waiting decision]', '  command There: npm test [done]', '  command There: npm test [waiting]'], checks: ['unknown'], asked: [['waiting', 'It wants to run: npm test']] });
  // One of the app: the request tells of its command.
  chat('Here', { state: 'needs_permission', step: { text: 'Make a file', since: '' } });
  lines('Here', user('Make the file'), { type: 'permission_request', requestId: 'p', tool: 'Bash', input: { command: 'touch a' } }, call('1', 'Bash', { command: 'touch a' }));
  expect(await seen('Here')).toEqual({ drawn: ['order Here: Make the file [waiting]', '  permission Here: touch a [waiting decision]'], checks: [], asked: [['waiting', 'touch a']] });
  expect((await read({ chatId: 'Here' })).steps[0]!.now).toBeUndefined(); // that is what it would do
  // One that asks on its own screen, one that rests and said what it needs, and one whose need is of an older order.
  chat('Screen', { state: 'working', screenWaits: 'It asks you: Which one?' });
  lines('Screen', user('Choose'), call('1', 'run_command', { CommandLine: 'make' }));
  expect(await seen('Screen')).toEqual({ drawn: ['order Screen: Choose [waiting decision]', '  command Screen: make [waiting]'], checks: [], asked: [['waiting', 'It asks you: Which one?']] });
  const needs = [{ id: 'n', what: 'Sign in to the shop', mergeOf: null, at: new Date(now).toISOString() }];
  chat('Before', { needs });
  chat('Needs', { needs: [{ ...needs[0]!, at: new Date(now + 60_000).toISOString() }] });
  for (const id of ['Before', 'Needs']) lines(id, user('Look'), says('I need you'), end);
  expect([await seen('Before'), await seen('Needs')]).toEqual([
    { drawn: ['order Before: Look [done]'], checks: [], asked: [] },
    { drawn: ['order Needs: Look [done decision]'], checks: [], asked: [['waiting', 'Sign in to the shop']] }, // its answer is there
  ]);
});

it('says before the command that a request leaves the sandbox or goes on in the background: one that waits, one that was allowed and one that was refused', async () => {
  const input = (command: string) => (command === 'npm start' ? { command, run_in_background: true } : { command, dangerouslyDisableSandbox: true });
  const asks = (id: string, command: string): TranscriptItem[] => [{ type: 'permission_request', requestId: id, tool: 'Bash', input: input(command) }, call(id, 'Bash', input(command))];
  chat('Lead', { state: 'needs_permission' });
  lines('Lead', user('Test it'), ...asks('1', 'npm test'), { type: 'permission_closed', requestId: '1', allow: true }, back('1'), call('2', 'Bash', input('make')), { type: 'tool_result', callId: '2', ok: false, text: '', refused: true } as TranscriptItem, ...asks('3', 'npm start'));
  const t = await read({ chatId: 'Lead' });
  const [allowed, refused, open] = ['outside the sandbox: npm test', 'outside the sandbox: make', 'in the background: npm start'];
  expect(t.steps.filter((s) => s.kind === 'permission' || s.kind === 'refused').map((s) => [s.state, s.text])).toEqual([['done', allowed], ['failed', refused], ['waiting', open]]);
  expect(t.summary.decisions.map((d) => [d.kind, d.text])).toEqual([['allowed', allowed], ['refused', refused], ['waiting', open]]);
  expect(t.steps.find((s) => s.kind === 'command')!.text).toBe('npm test'); // what ran is no request
});

it('says at each place what it leaves out, and shows that from there', async () => {
  for (let i = 0; i <= 70; i++) chat(`N${i}`);
  lines('N0', user('Top'));
  for (let i = 0; i < 70; i++) {
    message(`d${i}`, `N${i}`, `N${i + 1}`, 'ask', `Question ${i}`);
    lines(`N${i + 1}`, letter(`N${i}`, `Question ${i}`));
  }
  lines('N70', call('e', 'Edit', { file_path: '/r/deep.ts' }), back('e'), says('ok'), end);
  for (let i = 69; i >= 0; i--) {
    message(`r${i}`, `N${i + 1}`, `N${i}`, 'answer', 'ok', { replyTo: `d${i}` });
    lines(`N${i}`, says('ok'), end);
  }
  const deep = (await read({ chatId: 'N0' })).steps.at(-1)!;
  expect(deep).toMatchObject({ more: true, notes: [expect.stringContaining('left out here')] });
  const rest = await read({ messageId: deep.id.slice(2), only: true });
  expect(rest.steps[0]!.id).toBe(deep.id);
  expect(rest.steps.at(-1)).toMatchObject({ kind: 'file', text: '/r/deep.ts' });
  const alone = await read({ chatId: 'N70' });
  expect(alone.steps[0]).toMatchObject({ kind: 'ask', chatId: 'N70' });
  expect(alone.notes).toEqual([expect.stringContaining('too large to show')]);

  chat('Many');
  lines('Many', user('Tell it'));
  for (let i = 0; i < 520; i++) message(`t${i}`, 'Many', 'N0', 'tell', `note ${i}`);
  lines('Many', says('done'), end);
  const many = await read({ chatId: 'Many' });
  expect(many.steps).toHaveLength(501);
  expect(many.steps[0]!.notes).toEqual([expect.stringContaining('Only the first 500 messages')]);
});

it('gives a step with long texts cut, and whole when that is asked for', async () => {
  chat('Lead');
  const long = 'line of output\n'.repeat(60_000);
  lines('Lead', user('Go'), ...Array.from({ length: 300 }, (_, i) => [call(`c${i}`, 'Bash', { command: `make ${i}` }), back(`c${i}`, long.slice(0, 9_000))]).flat(), call('w', 'Bash', { command: 'make all' }), back('w', long), says('Made'), end);
  const { steps } = await read({ chatId: 'Lead' });
  const all = await detail(steps[0]!.rows);
  expect(JSON.stringify(all).length).toBeLessThan(1_000_000);
  expect(all).toMatchObject({ cut: true, answer: 'Made', hidden: expect.any(Number) });
  expect(all.hidden).toBeGreaterThan(0);
  const last = steps.find((s) => s.text === 'make all')!;
  const output = (d: TrailDetail) => d.events.flatMap(({ item }) => (item.type === 'tool_result' ? [item.text] : []))[0]!;
  const short = await detail(last.rows);
  expect([short.cut, output(short).length < 5_000]).toEqual([true, true]);
  expect(output(await detail(last.rows, true))).toBe(long);
});

it('tells the lines of a session file from its own by where they stand, whatever the clocks say, and messages of one millisecond by what sent them', async () => {
  // The clock of the file is an hour ahead. The turn was cut there, then the chat went on in the app.
  chat('Out', { outside: [[1, 3]] });
  now += 3_600_000;
  lines('Out', user('There'), call('1', 'Bash', { command: 'npm test' }), back('1'));
  now -= 3_600_000;
  const here = lines('Out', user('Here'), says('Yes'), end);
  expect(drawn(await read({ chatId: 'Out' }))).toEqual(['order Out: Here [done]']);
  const there = await read({ chatId: 'Out', seq: here - 1 });
  expect(drawn(there)).toEqual(['order Out: There [stopped]', '  command Out: npm test [done]']);
  expect(there.steps[0]).toMatchObject({ fromFile: true, notes: ['The app did not see it end.'] });

  // One order ends, and the next begins, in the millisecond in which a message was sent.
  chat('Lead');
  chat('Beta');
  const at = new Date(now).toISOString();
  const put = (...items: TranscriptItem[]) => items.map((item) => store.appendTranscript('Lead', at, item).seq)[0]!;
  const one = put(user('One'), call('a', 'mcp__orchestrator__tell', { chat: 'Beta', message: 'From one' }));
  message('m1', 'Lead', 'Beta', 'tell', 'From one', { at });
  put(back('a'), end);
  const two = put(user('Two'), call('b', 'mcp__orchestrator__tell', { chat: 'Beta', message: 'From two' }));
  message('m2', 'Lead', 'Beta', 'tell', 'From two', { at });
  put(back('b'), end);
  expect(drawn(await read({ chatId: 'Lead', seq: one }))).toEqual(['order Lead: One [done]', '  tell Beta: From one [done]']);
  expect(drawn(await read({ chatId: 'Lead', seq: two }))).toEqual(['order Lead: Two [done]', '  tell Beta: From two [done]']);
  expect(drawn(await read({ messageId: 'm1' }))[0]).toBe('order Lead: One [done]');
});

it('gives each run of a started chat to the chat that made that run', async () => {
  for (const id of ['One', 'Two']) chat(id);
  chat('Gem', { found: 'command' });
  for (const by of ['One', 'Two']) {
    lines(by, user(`Order ${by}`), call('c', 'Bash', { command: 'agy -p "review"' }));
    const seq = lines('Gem', user('review'));
    message(`run-Gem-${seq}`, by, 'Gem', 'ask', 'review');
    lines('Gem', says(`For ${by}`));
    message(`run-Gem-${seq}-answer`, 'Gem', by, 'answer', `For ${by}`, { replyTo: `run-Gem-${seq}` });
    lines(by, back('c'), says('ok'), end);
  }
  expect(drawn(await read({ chatId: 'Gem' }))).toEqual(['order Two: Order Two [done]', '  started Gem: review [done]']);
  expect(drawn(await read({ chatId: 'Gem', seq: 1 }))).toEqual(['order One: Order One [done]', '  started Gem: review [done]']);
});

it('shows a chat and the command that only started it as one row; what did more, or only ran at the same time, keeps its own', async () => {
  chat('Lead');
  chat('Gem', { found: 'command' });
  for (const [id, command, ok] of [['1', 'cd web && agy -p "Is it right?"', true], ['2', 'git commit -am fix && git push && agy -p "Is it right?"', true], ['3', 'terraform apply', true], ['4', 'agy -p again', false]] as const) {
    lines('Lead', ...(id === '1' ? [user('Ask Gemini')] : []), call(id, 'Bash', { command }));
    const seq = lines('Gem', user(`Is it right? ${id}`));
    message(`run-Gem-${seq}`, 'Lead', 'Gem', 'ask', `Is it right? ${id}`);
    lines('Gem', says('Yes'));
    message(`run-Gem-${seq}-answer`, 'Gem', 'Lead', 'answer', 'Yes', { replyTo: `run-Gem-${seq}` });
    lines('Lead', back(id, ok ? 'Yes' : 'Error: no network', ok));
  }
  lines('Lead', says('It is'), end);
  const t = await read({ chatId: 'Lead' });
  expect(drawn(t)).toEqual([
    'order Lead: Ask Gemini [done]',
    '  started Gem: Is it right? 1 [done]',
    '  commit Lead: git commit -am fix && git push && agy -p "Is it right?" [done change]',
    '  started Gem: Is it right? 2 [done]',
    '  command Lead: terraform apply [done]',
    '  started Gem: Is it right? 3 [done]',
    '  started Gem: Is it right? 4 [done problem]',
  ]);
  expect(t.steps[5]!.notes).toEqual([expect.stringContaining('does not know which command started it')]);
  expect(t.steps[6]!.notes).toContain('The command that ran it failed: no network');
});

it('shows every order in a task, whoever got it, or those of one chat, and sums up checks, files, problems and decisions', async () => {
  for (const id of ['Boss', 'Other']) chat(id, { cwd: '/main' });
  for (const id of ['Lead', 'Coder']) chat(id, { taskId: 'T', cwd: '/r' });
  chat('Old', { taskId: 'T', cwd: '/r', removedAt: '2026-12-21T12:00:00.000Z' });
  lines('Other', user('Not of the task'), call('1', 'Edit', { file_path: '/main/x.ts' }), back('1', '', true, '/main/x.ts'), end);
  // From outside the task, and only that part of the order.
  lines('Boss', user('Plan the week'));
  tells('Boss', 'Old', 'Look at the login', 'told');
  reads('Boss', 'Old', 'Look at the login', 'told');
  lines('Old', call('1', 'Bash', { command: 'npm run build' }), back('1', 'error: no space', false), says('It cannot build'), end);
  lines('Lead', user('Fix the login'), { type: 'question', requestId: 'q', questions: [{ question: 'Keep the old name?', header: '', options: [], multiSelect: false }] }, { type: 'question_answered', requestId: 'q', text: 'Yes' });
  lines('Lead', call('a', 'Agent', { description: 'Find callers', prompt: 'Find' }), { type: 'subagent', callId: 'a', status: 'failed', description: '' } as TranscriptItem);
  tells('Lead', 'Coder', 'Fix it', 'fix');
  lines('Lead', says('Told'), end);
  const fix = reads('Lead', 'Coder', 'Fix it', 'fix');
  lines('Coder', call('1', 'Bash', { command: 'npx vitest run login' }), back('1', '1 failed', false), call('2', 'Edit', { file_path: '/r/a.ts' }), back('2', '', true, '/r/a.ts'), call('3', 'Bash', { command: 'npx vitest run 2>&1 | tail -5' }), back('3', `${'x'.repeat(5_000)}\n Test Files  2 passed (2)\n      Tests  9 passed (9)`));
  lines('Coder', { type: 'error', text: 'The process ended with code 1' }, end);
  // An order of its own, later.
  lines('Coder', user('Go on'), call('4', 'Edit', { file_path: '/r/a.ts' }), back('4', '', true, '/r/a.ts'), call('5', 'Write', { file_path: '/tmp/notes.md' }), back('5', '', true, '/tmp/notes.md'));
  lines('Coder', call('6', 'Bash', { command: 'git push' }), { ...back('6', 'The user refused this', false), refused: true } as TranscriptItem, call('7', 'Bash', { command: 'npx tsc --noEmit | head' }), back('7', ''), says('Ready'), end);

  const t = await read({ taskId: 'T' });
  expect(drawn(t).filter((l) => !/^ +(file|command|refused|error)/.test(l))).toEqual([
    'tell Old: Look at the login [done]',
    'order Lead: Fix the login [done]',
    '  question Lead: Keep the old name? [done decision]',
    '  agent Find callers: Find [failed problem]',
    '  tell Coder: Fix it [failed problem]',
    'order Coder: Go on [done]',
  ]);
  const s = t.summary;
  const at = (id: string) => t.steps.find((x) => x.id === id)?.text;
  expect(s.checks.map((c) => [c.kind, c.name, c.chatId, c.end, c.after, at(c.step)])).toEqual([
    ['build', '', 'Old', 'failed', { files: 1, commands: 0 }, 'npm run build'],
    ['types', '', 'Coder', 'unknown', { files: 0, commands: 0 }, 'tsc --noEmit | head'],
    ['test', '', 'Coder', 'passed', { files: 1, commands: 0 }, 'vitest run 2>&1 | tail -5'],
    ['test', 'login', 'Coder', 'failed', { files: 1, commands: 0 }, 'vitest run login'],
  ]);
  expect([s.checks[3]!.covered, s.counts, s.changed]).toEqual(['npx vitest run', { open: 2, maybe: 2, settled: 0 }, { files: 1, added: 4, removed: 2 }]);
  expect(s.files).toMatchObject([{ path: '/tmp/notes.md', away: true }, { path: '/r/a.ts', added: 4, removed: 2 }]);
  expect(s.problems.map((p) => [p.settled ? 'settled' : (p.maybe ?? 'open'), p.text, p.why])).toEqual([
    ['open', 'npm run build', 'no space'],
    ['open', 'Find callers', undefined],
    ['All tests passed later', 'npx vitest run login', '1 failed'],
    ['The chat went on later', 'The process ended with code 1', undefined],
  ]);
  expect(s.decisions.map((d) => [d.kind, d.text, d.answer])).toEqual([['question', 'Keep the old name?', 'Yes'], ['refused', 'git push', undefined]]);

  // One chat, and where a chat is in the whole.
  expect(drawn(await read({ taskId: 'T', chatId: 'Coder', only: true })).filter((l) => !l.startsWith(' '))).toEqual(['tell Coder: Fix it [failed problem]', 'order Coder: Go on [done]']);
  expect(t.steps.find((x) => x.id === t.at)?.text).toBe('Go on');
  expect(await read({ taskId: 'T', chatId: 'Lead' })).toEqual({ ...t, at: 'o:Lead:1' });
  // The same step by step ids as the order alone, so that one leads to the other.
  const alone = await read({ chatId: 'Coder', seq: fix });
  expect(alone.steps.map((x) => x.id)).toEqual(t.steps.filter((x) => alone.steps.some((y) => y.id === x.id)).map((x) => x.id));
  const brief = (await readTrail(store, known, { taskId: 'T' }, { brief: true })) as Trail;
  expect([brief.summary, brief.steps.map((x) => x.kind)]).toEqual([s, ['tell', 'order', 'agent', 'tell', 'order']]);
});

// One case each: what a chat of a task ran, and what the summary says of it.
const FAILS = 'FAIL src/a.test.ts\n 3 failed';
const PASS = '      Tests  9 passed (9)';
const bash = (command: string, out = PASS, ok = true): TranscriptItem[] => {
  const id = `b${(now += 1)}`;
  return [call(id, 'Bash', { command }), back(id, out, ok)];
};
const agent = (type: string | undefined, ...items: TranscriptItem[]): TranscriptItem[] => [call('ag', 'Agent', { description: 'Test it', prompt: 'p', ...(type ? { subagent_type: type } : {}) }), ...items.map((i) => (i.type === 'tool_call' ? { ...i, subagentOf: 'ag' } : i)), { type: 'subagent', callId: 'ag', status: 'done', description: '', text: 'ok' }, back('ag')];
const tool = (name: string, ok = true): TranscriptItem[] => [call(`t${name}${ok}`, 'mcp__db__apply_migration', { name }), back(`t${name}${ok}`, ok ? 'ok' : 'relation exists', ok)];
const LONG = '# deploy step\naws s3 sync dist x\n'.repeat(100);
// "test in web passed, 2 files and 1 command after it"
const checked = ({ checks }: TrailSummary) => checks.map(({ kind, name, folder, end: how, after: { files, commands } }) => `${kind}${name ? ` (${name})` : ''}${folder === null ? ' in ?' : folder ? ` in ${folder}` : ''} ${how}${files || commands ? `, ${files} files and ${commands} commands after it` : ''}`).sort();
it.each<[string, TranscriptItem[], string[], string[]]>([
  ['a timeout settles nothing', [...bash('npm test', FAILS, false), ...bash('npm test', '> vitest run\n\nCommand did not complete within its 300s timeout and was moved to the background (ID: b1).')], ['test failed'], ['open npm test']],
  ['a command of agy that goes on after its turn has not ended', [call('d', 'run_command', { CommandLine: 'npm test', IsDaemon: true }), back('d', 'Command exited with code 0.\n\nCommand output:\n      Tests  9 passed (9)')], ['test unknown'], []],
  ['a file that Gemini wrote or edited counts as one of Claude does, and not where it was denied', [...bash('npm test'), call('g1', 'edit_file', { Path: '/r/a.ts', Target: 'a', Replacement: 'b' }), back('g1', 'no match', false), call('g2', 'edit_file', { Path: '/r/a.ts', Target: 'c', Replacement: 'b' }), back('g2'), call('g3', 'write_file', { Path: '/r/b.ts', Content: 'x', Overwrite: true }), back('g3'), call('g4', 'write_file', { Path: '/r/c.ts', Content: 'x' }), back('g4', 'Permission denied', false)], ['test passed, 2 files and 0 commands after it'], ['open /r/c.ts', 'maybe /r/a.ts']],
  ['the same command in another folder is another one', [...bash('cd web && npm test', FAILS, false), ...bash('cd api && npm test')], ['test in web failed', 'test in api passed'], ['open npm test']],
  ['in the same folder it settles', [...bash('cd /r/web && npm test', FAILS, false), ...bash('cd /r/web && ls'), ...bash('npm test 2>&1')], ['test in web passed'], ['settled npm test']],
  ['after a new turn the shell can stand elsewhere', [...bash('cd web && npm test'), end, user('go on'), ...bash('npm test')], ['test in ? passed', 'test in web passed'], []],
  ['a tool can take a chat to another worktree', [call('w', 'EnterWorktree', { name: 'x' }), back('w'), ...bash('npm test')], ['test in ? passed'], []],
  ['another config is another run', [...bash('npx vitest run --config e2e.ts', FAILS, false), ...bash('npx vitest run')], ['test (--config e2e.ts) failed', 'test passed'], ['open npx vitest run --config e2e.ts']],
  ['a tool with another input settles nothing for certain', [...tool('add_users', false), ...tool('other')], [], ['maybe Using db']],
  ['with the same input it does', [...tool('add_users', false), ...tool('add_users')], [], ['settled Using db']],
  ['the text of a script is no command, also a long one', bash(`cat > /tmp/ci.sh <<'EOF'\nset -euo pipefail\nnpm test\nnpm run build\n${LONG}EOF`), [], []],
  ['the end of a long command counts', bash(`npx vitest run ${'src/some/long/path/file.test.ts '.repeat(60)}|| true`, '3 bad'), [expect.stringMatching(/^test \(src.* unknown$/)], []],
  ['single files are not the tests', bash('npx vitest run src/a.test.ts'), ['test (src/a.test.ts) passed'], []],
  ['one that failed in the middle of a long output', bash('npm test --workspaces | tail -300', `${'x\n'.repeat(400)} Test Files  1 failed | 1 passed (2)\n      Tests  9 passed (9)\n${'y\n'.repeat(300)} Test Files  2 passed (2)\n      Tests  9 passed (9)\n`), ['test (--workspaces) failed'], ['open npm test --workspaces | tail -300']],
  ['what may have changed files after it', [...bash('npm test'), ...bash('git merge origin/main', ''), ...bash("sed -i '' 's/a/b/' src/*.ts", ''), ...bash('git status | head', '')], ['test passed, 0 files and 2 commands after it'], []],
  ['what Claude did in front of it in the same message, although its answer was written down later', [call('e', 'Edit', { file_path: '/r/a.ts' }), call('g', 'Bash', { command: 'npm run generate' }), call('t', 'Bash', { command: 'npm test' }), back('e', '', true, '/r/a.ts'), back('g'), back('t', PASS)], ['test passed'], []],
  ['what an agent did meanwhile, what stands behind it in the message, and what goes on in the background', [
    call('ag', 'Agent', { description: 'Help', prompt: 'p' }), call('x', 'Edit', { file_path: '/r/a.ts' }, 'ag'), call('e', 'Edit', { file_path: '/r/a.ts' }), call('g', 'Bash', { command: 'npm run generate & sleep 1' }), call('t', 'Bash', { command: 'npm test' }), call('l', 'Edit', { file_path: '/r/b.ts' }),
    back('x', '', true, '/r/a.ts'), back('e', '', true, '/r/a.ts'), back('g'), back('t', PASS), back('l', '', true, '/r/b.ts'), { type: 'subagent', callId: 'ag', status: 'done', description: '', text: 'ok' }, back('ag'),
  ], ['test passed, 2 files and 1 commands after it'], []],
  ['Gemini may do two at once', [call('e', 'edit_file', { Path: '/r/a.ts', Target: 'a', Replacement: 'b' }), call('t', 'run_command', { CommandLine: 'npm test' }), back('e'), back('t', `Command exited with code 0.\n\nCommand output:\n${PASS}`)], ['test passed, 1 files and 0 commands after it'], []],
  ['an agent works in the folder of its chat', agent('general-purpose', ...bash('npm test')), ['test passed'], []],
  ['one of a kind that the user made can have a worktree', agent('coder', ...bash('npm test')), ['test in ? passed'], []],
])('says "passed" and "settled" only where it is certain: %s', async (_name, items, checks, problems) => {
  chat('L', { taskId: 'T', cwd: '/r' });
  lines('L', user('go'), ...items, says('x'), end);
  const { summary } = await read({ taskId: 'T' });
  expect(checked(summary)).toEqual(checks.sort());
  expect(summary.problems.map((p) => `${p.settled ? 'settled' : p.maybe ? 'maybe' : 'open'} ${p.text}`)).toEqual(problems);
});

// How the checks of a task stand, and what of them the page lists as failed: "test failed, lint passed".
const edit = (file: string): TranscriptItem[] => {
  const id = `e${(now += 1)}`;
  return [call(id, 'Edit', { file_path: file }), back(id, '', true, file)];
};
it.each<[string, TranscriptItem[], number, string]>([
  ['one lint failure early, and tests that pass later', [...bash('npm run lint', 'a.ts: error', false), ...bash('npm test')], 1, 'test passed, lint failed'],
  ['a wide run settles a narrow failure', [...bash('npx vitest run a.test.ts', FAILS, false), ...bash('npx vitest run')], 0, 'test passed'],
  ['a narrow run settles no wide failure', [...bash('npx vitest run', FAILS, false), ...bash('npx vitest run a.test.ts'), ...bash('npx vitest run -t "one"')], 1, 'test failed'],
  ['a later run whose result nobody can tell settles nothing', [...bash('npm test', FAILS, false), ...bash('npm test || true', '?')], 1, 'test failed'],
  ['another folder settles nothing', [...bash('cd web && npm test', FAILS, false), ...bash('cd api && npm test')], 1, 'test failed'],
  ['a check of an agent counts, and one there that passed settles it', [...agent('general-purpose', ...bash('npm test', FAILS, false)), ...bash('npm run build', 'error', false), ...bash('npm test')], 1, 'test passed, build failed'],
  ['files that changed after the tests', [...bash('npm test'), ...edit('/r/a.ts'), ...edit('/r/b.ts')], 0, 'test passed +2'],
  ['what changed counts from the last run of all', [...bash('npm test'), ...edit('/r/a.ts'), ...bash('npm run test'), ...edit('/r/b.ts')], 0, 'test passed +1'],
  ['a runner is not the script that may run more: of two the one that proves less speaks', [...bash('npm test'), ...edit('/r/a.ts'), ...bash('npx vitest run')], 0, 'test passed +1'],
  ['but the whole script speaks for a runner that passed before, or whose result nobody knew', [...bash('node --test'), ...bash('npx jest | head', '?'), ...edit('/r/a.ts'), ...bash('git commit -am x', ''), ...bash('npm test')], 0, 'test passed'],
  ['nor does it settle a failure of the script, nor one script that of another, nor a linter that of a formatter', [
    ...bash('npm run typecheck', 'a.ts(1,2): error TS2322: no', false), ...bash('npx tsc --noEmit', ''), ...bash('make test', FAILS, false), ...bash('npm test'), ...bash('npm run build', 'error', false), ...bash('npx vite build', ''), ...bash('npx biome check .', 'error', false), ...bash('npx biome lint .', ''),
  ], 4, 'test failed, types failed, lint failed, build failed'],
  ['nor does a script that runs only a part lift the failure of another file, nor one of another folder', [...bash('npx vitest run a.test.ts', FAILS, false), ...bash('npm test -- b.test.ts'), ...bash('npm run test:unit'), ...bash('cd web && npm test')], 1, 'test failed'],
  ['the same script is the same check, however it is called', [...bash('npm run test', FAILS, false), ...bash('npm t'), ...bash('pnpm lint', 'error', false), ...bash('pnpm run lint', '')], 0, 'test passed, lint passed'],
  ['one folder whole, and another only in part', [...bash('cd api && npm test'), ...bash('cd web && npx vitest run a.test.ts')], 0, 'test some'],
  ['only a part', bash('npx vitest run a.test.ts'), 0, 'test some'],
  ['no check at all', bash('ls'), 0, ''],
])('knows how the checks of a task stand: %s', async (_name, items, failed, kinds) => {
  chat('L', { taskId: 'T', cwd: '/r' });
  lines('L', user('go'), ...items, says('x'), end);
  const stands = checksNow((await read({ taskId: 'T' })).summary);
  expect([stands.failed, stands.kinds.map((k) => `${k.kind} ${k.is}${k.files ? ` +${k.files}` : ''}`).join(', ')]).toEqual([failed, kinds]);
});

it.each<[string, TranscriptItem[], [failed: number, notAgain: number | undefined, kinds: string, wentWrong: string]]>([
  ['a file and all tests by a runner, then the script', [...bash('npx vitest run a.test.ts', FAILS, false), ...bash('npx vitest run', FAILS, false), ...bash('npm test')], [0, 2, 'test passed', '0 open, 2 maybe']],
  ['the same, and then the runner in vain', [...bash('npx vitest run', FAILS, false), ...bash('npm test'), ...bash('npx vitest run', 'Command timed out after 2m 0s', false)], [0, 1, 'test passed', '1 open, 0 maybe']],
  ['the same, and then the runner fails again', [...bash('npx vitest run', FAILS, false), ...bash('npm test'), ...bash('npx vitest run', FAILS, false)], [1, undefined, 'test failed', '1 open, 0 maybe']],
  ['the same, and then the runner passes', [...bash('npx vitest run', FAILS, false), ...bash('npm test'), ...bash('npx vitest run')], [0, undefined, 'test passed', '0 open, 0 maybe']],
  ['a linter for one file, then the script', [...bash('npx eslint src/a.ts', 'error', false), ...bash('npm run lint', '')], [0, 1, 'lint passed', '0 open, 1 maybe']],
  ['the script, then its runner', [...bash('npm test', FAILS, false), ...bash('npx vitest run')], [1, undefined, 'test failed', '1 open, 0 maybe']],
])('counts a check that failed by its runner as not run again, once the script of its kind passes: %s', async (_name, items, stands) => {
  chat('L', { taskId: 'T', cwd: '/r' });
  lines('L', user('go'), ...items, says('x'), end);
  const { summary } = await read({ taskId: 'T' });
  const { failed, notAgain, kinds } = checksNow(summary);
  expect([failed, notAgain, kinds.map((k) => `${k.kind} ${k.is}`).join(', '), `${summary.counts.open} open, ${summary.counts.maybe} maybe`]).toEqual(stands);
});

// A pipe swallows how the tests ended: that they failed stands only in their text.
it.each<[string, TranscriptItem[], [failed: number, noResult: number | undefined]]>([
  ['shows no failure any more', bash('npm test 2>&1 | tail -20'), [0, 1]],
  ['shows none, and then runs into its timeout', [...bash('npm test 2>&1 | tail -20'), ...bash('npm test 2>&1 | tail -20', 'Command timed out after 2m 0s', false)], [0, 1]],
  ['shows none, and then its script passes', [...bash('npm test 2>&1 | tail -20'), ...bash('npm test')], [0, undefined]],
  ['runs into its timeout', bash('npm test 2>&1 | tail -20', 'Command timed out after 2m 0s', false), [1, undefined]],
  ['prints nothing', bash('npm test 2>&1 | tail -20', ''), [1, undefined]],
  ['shows none in another folder', bash('cd web && npm test 2>&1 | tail -20'), [1, undefined]],
  ['fails for certain, and then shows none', [...bash('npm test', FAILS, false), ...bash('npm test 2>&1 | tail -20')], [1, undefined]],
])('knows no result of a check that failed behind a pipe, once the same command %s', async (_name, items, stands) => {
  chat('L', { taskId: 'T', cwd: '/r' });
  lines('L', user('go'), ...bash('npm test 2>&1 | tail -20', FAILS), ...edit('/r/a.ts'), ...items, says('x'), end);
  const { failed, noResult } = checksNow((await read({ taskId: 'T' })).summary);
  expect([failed, noResult]).toEqual(stands);
});

it('counts what the user ran himself in a chat at rest, and draws it, but not as time that the order took', async () => {
  chat('L', { taskId: 'T', cwd: '/r' });
  const shell = (id: string, command: string, text: string): TranscriptItem[] => [{ type: 'shell', id, command }, { type: 'shell_end', id, exitCode: 0, ended: null, text }];
  const stands = async () => {
    const { steps, summary } = await read({ taskId: 'T' });
    const { failed, kinds } = checksNow(summary);
    return [failed, kinds.map((k) => `${k.kind} ${k.is}${k.mayChange ? ', may have changed' : ''}`), steps.find((s) => s.kind === 'order')!.ms, steps.filter((s) => s.by === 'user' && s.kind === 'command').map((s) => `${s.text} [${s.state}]`)];
  };
  lines('L', user('go'), ...bash('npm test', FAILS, false), says('x'), end);
  const { 2: took } = await stands();
  lines('L', ...shell('s1', 'npm test', PASS));
  expect(await stands()).toEqual([0, ['test passed'], took, ['npm test [done]']]);
  lines('L', ...shell('s2', 'npm run generate', ''));
  expect(await stands()).toEqual([0, ['test passed, may have changed'], took, ['npm test [done]', 'npm run generate [done]']]);
  // One that he ended himself failed at nothing.
  lines('L', { type: 'shell', id: 's0', command: 'npm run lint' }, { type: 'shell_end', id: 's0', exitCode: null, ended: 'You ended it', text: '' });
  expect((await stands()).slice(0, 2)).toEqual([0, ['test passed, may have changed', 'lint unknown']]);
  // One that still runs.
  lines('L', { type: 'shell', id: 's3', command: 'npm test' });
  chat('L', { taskId: 'T', cwd: '/r', shell: { id: 's3', command: 'npm test', since: '' } });
  expect((await stands()).slice(0, 2)).toEqual([0, ['test running', 'lint unknown']]);
});

it('counts neither the checks nor the files of a chat that works elsewhere, but what others changed in the same folder', async () => {
  chat('L', { taskId: 'T', cwd: '/r' });
  chat('Q', { cwd: '/other' });
  chat('Near', { cwd: '/r/web' });
  lines('L', user('go'), ...bash('npm test', FAILS, false));
  tells('L', 'Q', 'Look', 'tt');
  reads('L', 'Q', 'Look', 'tt');
  lines('Q', call('e', 'Edit', { file_path: '/other/z.ts' }), back('e', '', true, '/other/z.ts'), ...bash('npm test'), ...bash('npm run build'), says('x'), end);
  lines('Near', user('mine'), call('e', 'Edit', { file_path: '/r/web/n.ts' }), back('e', '', true, '/r/web/n.ts'), ...bash('npm run generate'), end);
  lines('L', says('x'), end);
  const { summary: s } = await read({ taskId: 'T' });
  expect([checked(s), s.changed.files, s.counts]).toEqual([['test failed, 1 files and 1 commands after it'], 0, { open: 1, maybe: 0, settled: 0 }]);
});

it('counts for a task only what a chat did while it was in it, in the folder that it had then', async () => {
  const day = (n: number) => `2026-12-${n}T09:00:00.000Z`;
  const does = (id: string, n: number, name: string, folder: string) => {
    now = Date.parse(day(n));
    lines(id, user(name), ...bash('npm test'), call(`e${n}`, 'Edit', { file_path: `${folder}/${name}.ts` }), back(`e${n}`, '', true, `${folder}/${name}.ts`), says('x'), end);
  };
  // In one task from the 12th to the 14th, in another one since the 16th.
  chat('Mover', { taskId: 'T', cwd: '/r', tasks: [{ id: 'S', from: day(12), to: day(14), cwd: '/r' }, { id: 'T', from: day(16) }] });
  for (const [n, name] of [[10, 'old'], [13, 'first'], [15, 'between'], [17, 'second']] as const) does('Mover', n, name, '/r');
  // From before the app kept that: from the task's creation on.
  chat('Early', { taskId: 'U', cwd: '/r' });
  for (const [n, name] of [[10, 'old'], [17, 'second']] as const) does('Early', n, name, '/r');
  // What came after a test in the same folder counts, whoever it was for.
  for (const [taskId, order, after] of [['S', 'first', 3], ['T', 'second', 1], ['U', 'second', 1]] as const) {
    const t = await read({ taskId });
    expect([taskId, t.steps.filter((x) => x.kind === 'order').map((x) => x.text), checked(t.summary), t.summary.files.map((f) => f.path)]).toEqual([taskId, [order], [`test passed, ${after} files and 0 commands after it`], [`/r/${order}.ts`]]);
    expect(t.notes).toEqual([expect.stringContaining('outside this branch')]);
  }
});

it('finds the chats that an older version let go at Finish by the folder they worked in, up to then, and else says that some may be missing', async () => {
  chat('Term', { taskId: null, found: 'terminal', cwd: '/r/web' });
  lines('Term', user('For the task'), says('x'), end);
  finished = tick();
  lines('Term', user('For something else'), says('x'), end);
  expect(drawn(await read({ taskId: 'Done' }))).toEqual(['order Term: For the task [done]']);
  expect((await read({ taskId: 'Done, no folder' })).notes).toEqual([expect.stringContaining('may be missing here')]);
});

it('takes the decisions from the lines, also behind more steps than the tree has room for, and says when lines are missing', async () => {
  chat('L', { taskId: 'T', cwd: '/r' });
  store.atomic(() => {
    lines('L', user('first'), { type: 'question', requestId: 'q', questions: [{ question: 'Drop the table?', header: '', options: [], multiSelect: false }] }, { type: 'question_answered', requestId: 'q', text: 'No' }, says('x'), end);
    for (let o = 0; o < 26; o++) lines('L', user(`order ${o}`), ...Array.from({ length: 100 }, (_, i) => bash(`node s${o}-${i}.js`)).flat(), end);
  });
  const all = await read({ taskId: 'T' });
  expect([all.steps.length > 2_400, all.summary.decisions.map((d) => d.answer), all.summary.partial]).toEqual([true, ['No'], undefined]);
  chat('Out', { taskId: 'S', cwd: '/r' });
  lines('Out', { type: 'note', text: 'Earlier messages from this outside chat were left out: read the session file.' } as TranscriptItem, user('go'), says('x'), end);
  expect((await read({ taskId: 'S' })).summary.partial).toBe(true);
});

it('never shows a turn that was cut as finished: interrupted, stopped, at a limit, or cut by the quit of the app', async () => {
  let h = await startHarness();
  try {
    await h.setup({ Alpha: 'Claude Work', Beta: 'Claude Work', Gamma: 'Gemini', Boss: 'Claude Work' });
    for (const name of ['Alpha', 'Beta', 'Gamma', 'Delta']) {
      h.scripts.set(name, async (_p, ctx) => {
        ctx.emit({ type: 'item', item: says('I start with the tests.') });
        await new Promise((r) => setTimeout(r, 60_000).unref());
        return 'x';
      });
    }
    const [alpha, beta, gamma, boss] = ['Alpha', 'Beta', 'Gamma', 'Boss'].map((n) => h.chat(n).id) as [string, string, string, string];
    const seen = (chatId: string) => h.waitFor(() => h.events.some((e) => e.type === 'transcript' && e.event.chatId === chatId && e.event.item.type === 'assistant_text'), 'its first words');
    for (const id of [alpha, beta, gamma]) await h.cmd({ type: 'send', chatId: id, text: 'Big job' });
    for (const id of [alpha, beta, gamma]) await seen(id);
    const first = async (chatId: string) => (await h.cmd<Trail>({ type: 'get_trail', of: { chatId } })).steps[0];
    await h.cmd({ type: 'stop_chat', chatId: beta });
    expect(await first(beta)).toMatchObject({ state: 'stopped', notes: ['It was stopped before it was done.'] });
    h.scripts.set('Boss', async (_p, ctx) => {
      await ctx.call('open_chat', { name: 'Delta', account: 'Claude Work', purpose: 'p', knows: 'x', send_me: 'y', reason: 'r' });
      await ctx.call('tell', { chat: 'Delta', message: 'Build it' });
      await seen(h.chat('Delta').id);
      return (await ctx.call('interrupt', { chat: 'Delta', reason: 'wrong branch' })).text;
    });
    await h.cmd({ type: 'send', chatId: boss, text: 'Lead them' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Boss' && t.result), 'the interrupt');
    const told = (await h.cmd<Trail>({ type: 'get_trail', of: { chatId: boss } })).steps.find((s) => s.kind === 'tell');
    expect(told).toMatchObject({ state: 'stopped', notes: ['It was interrupted.'] });
    h.proc('Gamma').breakOff({ type: 'account_limit', resetsAt: null });
    await h.waitFor(() => h.chat('Gamma').state === 'account_limit', 'the limit');
    expect(await first(gamma)).toMatchObject({ state: 'waiting' });
    const { dataDir } = h;
    await h.close(true);
    h = await startHarness({ dataDir });
    expect(await first(alpha)).toMatchObject({ state: 'stopped', notes: ['The app quit before it was done.'] });
    expect(await first(gamma)).toMatchObject({ state: 'stopped', notes: ['It was cut at a limit of its account.'] });
    // What the user asks then is an order of its own.
    h.scripts.set('Alpha', () => 'Hello');
    await h.cmd({ type: 'send', chatId: alpha, text: 'Hi' });
    await h.waitFor(() => h.turns.some((t) => t.result === 'Hello') && h.chat('Alpha').state !== 'working', 'the next turn');
    expect(await first(alpha)).toMatchObject({ text: 'Hi', state: 'done' });
  } finally {
    await h.close();
  }
  chat('Lead');
  // It is a problem when another chat did it, or a limit; not when the user did.
  const interrupted = { ...end, cut: 'interrupted' } as TranscriptItem;
  for (const [text, last, problems] of [['Interrupted in its terminal.', end, 0], ['You interrupted it on its screen.', interrupted, 0], ['"Boss" interrupted this turn: wrong branch', interrupted, 1]] as const) {
    lines('Lead', user('Do it'), says('I start'), { type: 'note', text }, last);
    const t = await read({ chatId: 'Lead' });
    expect(t.steps[0]).toMatchObject({ state: 'stopped', notes: ['It was interrupted.'] });
    expect([t.steps.map((s) => !!s.tags?.includes('problem')), t.summary.problems.length], text).toEqual([[!!problems, !!problems], problems]);
  }
});

it('keeps a call that was cut apart from those that ended, also one that would only look', async () => {
  chat('Lead');
  lines('Lead', user('Look at it'), call('1', 'Bash', { command: 'make' }), back('1'), call('2', 'Bash', { command: 'git status' }), back('2'), call('3', 'Bash', { command: 'make' }), call('4', 'Bash', { command: 'git status' }), back('4', '[Request interrupted by user for tool use]', false), { type: 'note', text: 'Interrupted in its terminal.' });
  expect(drawn(await read({ chatId: 'Lead' })).slice(1).sort()).toEqual(['  command Lead: git status [stopped]', '  command Lead: make [done]', '  command Lead: make [stopped]', '  note Lead: Interrupted in its terminal. [done]', '  reads Lead: 1 other look [done]']);
});

// A line that names the message it brought.
const brings = (id: string, item: TranscriptItem) => ({ ...item, messageId: id }) as TranscriptItem;
const cut = (how: 'limit' | 'error') => ({ ...end, cut: how }) as TranscriptItem;

it('shows a question that is still open as waiting, and the work on it once its chat began that', async () => {
  chat('Lead', { state: 'waiting_for_chat' });
  chat('Beta', { state: 'working' });
  chat('Gamma', { state: 'waiting_for_chat' });
  lines('Beta', user('Your own job'), says('I start'));
  lines('Lead', user('Count'));
  message('q', 'Lead', 'Beta', 'ask', 'How many?', { status: 'delivered' });
  message('q2', 'Lead', 'Gamma', 'ask', 'Which one?', { status: 'delivered' });
  lines('Beta', brings('q', letter('Lead', 'How many?'))); // read in the middle of its own job
  lines('Gamma', brings('q2', letter('Lead', 'Which one?')), says('I ask another chat'), end, user('Which branch?'), says('main'), end); // it waits for that chat
  const open = await read({ chatId: 'Lead' });
  expect(drawn(open)).toEqual(['order Lead: Count [waiting]', '  ask Beta: How many? [waiting]', '  ask Gamma: Which one? [waiting]']);
  expect(open.steps[1]!.notes).toContain('Not answered yet.');
  // It left the question then, and gets it again as a turn of its own.
  lines('Beta', says('My job is done'), end);
  lines('Beta', brings('q', letter('Lead', 'How many?')), call('z', 'Bash', { command: 'npm test' }));
  expect(drawn(await read({ chatId: 'Lead' })).slice(2)).toEqual(['  ask Beta: How many? [working]', '    command Beta: npm test [working]']);
  const own = (await read({ chatId: 'Beta', seq: 1 })).steps.find((s) => s.kind === 'said')!;
  expect([own.tags, own.notes]).toEqual([undefined, ['Not answered yet.']]);
});

it('knows how an order of more than 20,000 lines stands, and the chats that it asked and told', async () => {
  chat('Lead', { state: 'working', step: { text: 'Running make', since: '' } });
  lines('Lead', user('Port it all'));
  const part = (id: string, kind: 'ask' | 'tell', state: Chat['state'], ...did: TranscriptItem[]) => {
    chat(id, { state });
    message(`m-${id}`, 'Lead', id, kind, `Part ${id}`, { status: 'delivered' });
    lines(id, brings(`m-${id}`, letter('Lead', `Part ${id}`)), ...did);
  };
  part('Told', 'tell', 'working', says('I start'));
  part('Asked', 'ask', 'working', says('I start'));
  part('Ready', 'tell', 'working', says('Ready'), end, user('Now this'), says('I start'));
  part('Cut', 'tell', 'crashed', says('I start'), cut('error'));
  store.atomic(() => {
    for (let i = 0; i < 6_700; i++) lines('Lead', call(`c${i}`, 'Bash', { command: `make ${i % 9}` }), back(`c${i}`), says(`step ${i}`));
  });
  const parts = (t: Trail) => t.steps.filter((s) => s.kind === 'ask' || s.kind === 'tell').map((s) => [s.chatId, s.state]);
  const working = await read({ chatId: 'Lead' });
  expect(working).toMatchObject({ live: true, steps: { 0: { state: 'working', now: 'Running make', ms: null } } });
  expect(parts(working)).toEqual([['Told', 'working'], ['Asked', 'working'], ['Ready', 'done'], ['Cut', 'failed']]);
  lines('Lead', says('All ported'), end, user('Now the docs'), says('I start'));
  const done = (await read({ chatId: 'Lead', seq: 1 })).steps[0]!;
  expect(done).toMatchObject({ state: 'done', notes: [expect.stringContaining('too long')] });
  expect((await detail(done.rows)).answer).toMatch(/All ported$/);
}, 30_000);

it.each(['limit', 'error'] as const)('leads from an order that was cut at once (%s) to the next one, with which it was done', async (how) => {
  chat('Beta');
  const order = (id: string, text: string, status: Message['status']) => brings(message(id, 'user', 'Beta', 'user', text, { status }).id, user(text));
  lines('Beta', order('m1', 'Order one', 'queued'), cut(how), order('m2', 'Order two', 'queued'), cut(how));
  expect((await read({ chatId: 'Beta', seq: 1 })).steps[0]).toMatchObject({ tags: ['problem'] }); // not done yet
  lines('Beta', call('z', 'Bash', { command: 'npm test' }), back('z'), says('Both done'), end);
  for (const id of ['m1', 'm2']) store.putMessage({ ...store.getMessage(id)!, status: 'delivered' });
  const t = await read({ chatId: 'Beta', seq: 1 });
  expect(drawn(t)).toEqual(['order Beta: Order one [done]', '  said Beta: Order two [done]']);
  expect(t.steps[0]!.notes).toEqual([expect.stringContaining('together with the next message: "Order two"')]);
  expect(drawn(await read({ messageId: t.steps[1]!.rows!.messageId! }))).toContain('  command Beta: npm test [done]');
});

it('ends an order where its turn ended, not where its idle CLI died or could not start the next day', async () => {
  chat('Beta', { state: 'crashed' });
  lines('Beta', user('Order one'), says('Done'), end);
  now += 20 * 3_600_000;
  lines('Beta', { type: 'error', text: 'The process ended with code 1.' }, { type: 'error', text: 'Could not start: claude is not installed' });
  const t = await read({ chatId: 'Beta' });
  expect(t.steps[0]).toMatchObject({ state: 'done', ms: 20_000 });
  expect(t.steps.map((s) => s.text)).not.toContain('Could not start: claude is not installed');
});

it('counts a commit whose push failed as a change, but no stash or search in the log', async () => {
  chat('Lead');
  const ran = ['git add -A && git commit -m "x" && git push', 'git commit -m "x; y"', 'git -C /r push', 'git stash push -m wip', 'git log --grep merge | tee x'];
  lines('Lead', user('Ship it'), ...ran.flatMap((command, i) => [call(`${i}`, 'Bash', { command }), back(`${i}`, '', i > 1)]), end);
  const { steps } = await read({ chatId: 'Lead' });
  expect(steps.slice(1).map((s) => [s.text, s.tags])).toEqual([[ran[0], ['change', 'problem']], [ran[1], ['problem']], [ran[2], ['change']], [ran[3], []], [ran[4], []]]);
  expect(steps[1]!.notes).toEqual([expect.stringContaining('a part of it may be done')]);
});

it('never counts a command that changes files as one that only read', () => {
  const kinds = (...commands: string[]) => commands.filter((command) => callKind('Bash', { command }) === 'look');
  expect(kinds("sed -Ei '' s/a/b/ x", 'sed --in-place s/a/b/ x', 'cd src && sed -nEi.bak s/a/b/ x', 'sort -o a a', 'git diff --output=p', 'ls & rm -rf build', 'find . -execdir rm {} +', 'find . -ok rm {} +', 'find . -fprint out', 'find . -delete')).toEqual([]);
  const looks = ['sed -n 1,5p x', 'grep -io login x 2>&1 | sort -u', 'find . -name x -o -name y', 'git diff --stat'];
  expect(kinds(...looks)).toEqual(looks);
  expect(callKind('run_command', { command: 'ls', CommandLine: 'rm -rf build' })).toBe('command'); // agy runs the second one
});

it('reads the trail of a real order through the engine, also once a chat of it was removed', async () => {
  const h = await startHarness();
  try {
    await h.setup({ Alpha: 'Claude Work', Beta: 'Claude Personal', Gamma: 'Claude Personal' });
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

    // The reply to a tell wakes the chat with a line of its own: that is still the user's order.
    h.scripts.set('Gamma', async () => {
      await h.waitFor(() => h.turns.some((x) => x.chat === 'Alpha' && x.result?.startsWith('Delivered')), 'the end of the turn that told it');
      return 'Noted';
    });
    h.scripts.set('Alpha', async (p, ctx) => {
      if (!p.includes('[Reply to your message]')) return (await ctx.call('tell', { chat: 'Gamma', message: 'It is x', summary: 'Say it' })).text;
      ctx.emit({ type: 'item', item: says('All know it') });
      return 'All know it';
    });
    await h.cmd({ type: 'send', chatId: alpha, text: 'Tell them' });
    await h.waitFor(() => h.turns.some((x) => x.result === 'All know it') && h.chat('Alpha').state !== 'working', 'the reply');
    const reply = h.engine.snapshot().messages.findLast((m) => m.kind === 'answer')!;
    for (const of of [{ chatId: alpha }, { messageId: reply.id }]) {
      const told = await h.cmd<Trail>({ type: 'get_trail', of });
      expect(told.steps.map((x) => [x.kind, x.text, x.state])).toEqual([['order', 'Tell them', 'done'], ['tell', 'Say it', 'done']]);
      expect(await h.cmd({ type: 'get_trail', of, rows: told.steps[0]!.rows })).toMatchObject({ answer: 'All know it' });
    }
  } finally {
    await h.close();
  }
});

it('sends with a task how its checks stand: once its chats rest, not while they work, and again after a start', async () => {
  const ran = (ok: boolean) => async (_p: string, ctx: TurnContext) => {
    for (const item of bash('npm test', ok ? PASS : FAILS, ok)) ctx.emit({ type: 'item', item });
    return 'done';
  };
  let h = await startHarness();
  try {
    const { taskId } = await h.setup({ Coder: 'Claude Work' }, { task: true });
    const task = () => h.engine.snapshot().tasks.find((t) => t.id === taskId)!;
    const told = () => h.events.flatMap((e) => (e.type === 'task' && e.task.id === taskId ? [e.task.checks?.failed] : []));
    await h.waitFor(() => task().checks, 'the first look');
    expect(task().checks).toEqual({ failed: 0, kinds: [] });
    const open = gate();
    h.scripts.set('Coder', async (p, ctx) => {
      const said = await ran(false)(p, ctx);
      await open.promise;
      return said;
    });
    await h.cmd({ type: 'send', chatId: h.chat('Coder').id, text: 'Test it' });
    await h.waitFor(() => !task().checks, 'what was known is old');
    await new Promise((r) => setTimeout(r, 500)); // longer than it settles
    expect(task().checks).toBeUndefined();
    open.open();
    await h.waitFor(() => task().checks, 'the end of the turn');
    expect(task().checks).toMatchObject({ failed: 1, kinds: [{ kind: 'test', is: 'failed' }] });
    const before = told().length;
    h.scripts.set('Coder', () => 'Nothing was run');
    await h.cmd({ type: 'send', chatId: h.chat('Coder').id, text: 'Say hello' });
    await h.waitFor(() => h.turns.some((t) => t.result === 'Nothing was run') && h.chat('Coder').state !== 'working', 'a turn without a command');
    await new Promise((r) => setTimeout(r, 500));
    expect(told().slice(before)).toEqual(told().slice(before).map(() => 1)); // it was not read anew, nor taken away
    // His own command between two turns says as much as one of a chat.
    await h.cmd({ type: 'run_shell', chatId: h.chat('Coder').id, command: 'touch made.ts' });
    await h.waitFor(() => !task().checks, 'the start of his command');
    await h.waitFor(() => task().checks, 'the end of his command');
    expect(task().checks).toMatchObject({ failed: 1, kinds: [{ kind: 'test', is: 'failed', mayChange: true }] });
    const turns = h.turns.length;
    // Read again from the lines, as nothing of it is on the disk.
    await h.close(true);
    const store = new Store(h.dataDir);
    expect(store.listTasks().find((t) => t.id === taskId)).not.toHaveProperty('checks');
    store.close();
    h = await startHarness({ dataDir: h.dataDir });
    await h.waitFor(() => task().checks, 'the look after the start');
    expect([task().checks!.failed, h.turns.length, turns]).toEqual([1, 0, 2]);
  } finally {
    await h.close();
  }
});
