// How the real test (npm run real-test) ends what it started: with a stand-in for the app, and no CLI.
import { expect, it, vi } from 'vitest';
import type { Chat, WindowCommandBody } from '../../src/shared/protocol.js';
import { Seen } from './app.js';
import type { Brake } from './brake.js';
import { ordersOf } from './plan.js';
import { Runner, type RunnerDeps } from './runner.js';

// goes: the orders that may go out; without it, all but the one in a terminal, which would be a real one. presses: Trust, for the
// project with a task.
function setUp(answer: (command: WindowCommandBody, seen: Seen) => unknown, goes = (id: string) => id !== 'O1', agentsOf: RunnerDeps['agentsOf'] = () => 2, presses = true, answerMs?: number) {
  const seen = new Seen();
  const sent: WindowCommandBody[] = [];
  const said: string[] = [];
  const listeners: (() => void)[] = [];
  const link = {
    on: (l: () => void) => listeners.push(l),
    send: async (command: WindowCommandBody) => {
      sent.push(command);
      if (presses && command.type === 'open_chat' && command.name === 'Trust') seen.trusts.add(`${command.projectId} now`); // the user
      const reply = answer(command, seen);
      for (const l of listeners) l();
      return reply;
    },
  };
  const processes = { look: () => [], end: vi.fn(async () => ({ forced: ['process 7: claude'], left: [] })) };
  const accounts = Object.fromEntries(['claude1', 'claude2', 'gemini', 'limited'].map((id) => [id, { id, provider: id === 'gemini' ? 'gemini' : 'claude' }]));
  const repos = Object.fromEntries(['lib', 'texts', 'tool'].map((id) => [id, { name: id, path: `/${id}` }]));
  const models = { claude: { id: 'haiku', effort: null }, gemini: { id: 'helium', effort: null } };
  const brake = { over: () => null, take: ({ id }: { id: string }) => { if (!goes(id)) throw new Error('not here'); } } as unknown as Brake;
  const deps = { app: { engine: { pid: 1 }, url: '' }, link, seen, processes, accounts, repos, models, brake, orders: ordersOf({ models, names: { claude1: 'One', claude2: 'Two', gemini: 'Gemini', limited: 'Limited' }, geminiHome: null, fake: true }), agentsOf, env: {}, home: '/', orderMs: 200, answerMs, trustMs: { asked: 200, given: 500 }, stopMs: 1_000, say: (line: string) => void said.push(line) };
  return { seen, sent, said, processes, runner: new Runner(deps as unknown as RunnerDeps) };
}
const chat = (id: string, more: Partial<Chat>): Chat => ({ id, name: id, state: 'idle', runs: 'screen', ...more }) as Chat;

it('a stop reaches a chat that is still starting, comes again until none works, and names the one that goes on', async () => {
  const { seen, sent, processes, runner } = setUp((command, { chats }) => {
    if (command.type !== 'stop_chat') return;
    const c = chats.get(command.chatId)!;
    if (c.id === 'stubborn') throw new Error('it did not end');
    // This one's start was in flight: it works after the first stop.
    chats.set(c.id, { ...c, ...(c.state === 'starting' ? { state: 'working' } : { state: 'stopped', runs: null }) });
  });
  for (const c of [chat('starting', { state: 'starting', runs: null }), chat('works', { state: 'working' }), chat('stubborn', { state: 'working' }), chat('of the user', { state: 'working', found: 'terminal' })]) seen.chats.set(c.id, c);
  await runner.halt('Enough');
  const stops = sent.flatMap((c) => (c.type === 'stop_chat' ? [c.chatId] : []));
  expect(stops.filter((id) => id === 'starting')).toHaveLength(2);
  expect(stops).not.toContain('of the user');
  expect(runner.notStopped).toEqual(['"stubborn" (working): it did not end']);
  expect(processes.end).toHaveBeenCalledWith(0, 1); // the app's own engine stays, for the check
  expect(runner.forced).toEqual(['process 7: claude']);
});

it('an order that is given up stops its chat and the one that works on what it gave on', async () => {
  const { sent, runner } = setUp((command, seen) => {
    if (command.type === 'open_chat') {
      const c = chat(command.name, {});
      seen.chats.set(c.id, c);
      return c;
    }
    const work = (id: string, text: string) => {
      seen.chats.set(id, { ...seen.chats.get(id)!, state: 'working' });
      seen.has(id, [{ chatId: id, seq: (seen.rows.get(id)?.length ?? 0) + 1, at: '', item: { type: 'user_text', text } } as never]);
    };
    if (command.type === 'send') work(command.chatId, command.text);
    if (command.type === 'send' && command.text.startsWith('Order P1.')) work('Lib reader', 'Order P2. Answer with exactly one word: copper');
    if (command.type === 'stop_chat') seen.chats.set(command.chatId, { ...seen.chats.get(command.chatId)!, state: 'stopped' });
    return { id: 'x' };
  });
  await runner.run();
  const steps = sent.flatMap((c) => (c.type === 'stop_chat' ? [`stop ${c.chatId}`] : c.type === 'send' ? [`${c.text.slice(6, 8)} ${c.chatId}`] : []));
  const from = steps.indexOf('P1 Lib tests');
  expect(from).toBeGreaterThan(0);
  expect(steps.slice(from).filter((s) => s === 'stop Lib tests')).not.toHaveLength(0);
  expect(steps.slice(from)).toContain('stop Lib reader');
  // No order is left at work: after its last one, each chat got a stop.
  for (const { to } of runner.sent.map((x) => x.order)) expect(steps.lastIndexOf(`stop ${to}`)).toBeGreaterThan(steps.findLastIndex((s) => /^[A-Z]\d /.test(s) && s.endsWith(` ${to}`)));
  expect([...runner.cut]).toEqual(expect.arrayContaining(['S1', 'P1', 'P2', 'K1', 'R1']));
});

it('a question that he does not answer ends the run, which says who waited for what: each answer gives it that time again, and no order is given up meanwhile', { timeout: 10_000 }, async () => {
  const began = Date.now();
  const { seen, sent, runner } = setUp(
    (command, { chats }) => {
      const put = (id: string, more: Partial<Chat>) => void chats.set(id, { ...(chats.get(id) ?? chat(id, { model: 'haiku' })), ...more });
      const row = (id: string, item: object) => seen.has(id, [{ chatId: id, seq: (seen.rows.get(id)?.length ?? 0) + 1, at: '', item } as never]);
      if (command.type === 'open_chat') return put(command.name, {}), chats.get(command.name);
      if (command.type === 'stop_chat') return put(command.chatId, { state: 'stopped', runs: null });
      if (command.type !== 'send') return { id: 'x' };
      row(command.chatId, { type: 'user_text', text: command.text });
      put(command.chatId, { state: 'needs_permission' });
      row(command.chatId, { type: 'permission_request', requestId: command.chatId, tool: 'Bash', input: { command: `make ${command.chatId.slice(0, 3)}` } });
      if (command.chatId === 'Texts lead') setTimeout(() => (row('Texts lead', { type: 'permission_closed', requestId: 'Texts lead', allow: true }), put('Texts lead', { state: 'working' })), 400);
    },
    (id) => id === 'S1' || id === 'S4',
    undefined,
    undefined,
    500,
  );
  await runner.run();
  expect(runner.halted).toBe('Nobody answered a question for 0 minutes. "Lib lead" still waits for you: your yes or no to "Running make Lib"');
  expect(Date.now() - began).toBeGreaterThan(900);
  expect([...runner.cut]).toEqual([]);
  expect(sent).toContainEqual({ type: 'stop_chat', chatId: 'Lib lead' });
});

it('a chat that a chat opened on another model, or that nobody asked for, is stopped until it rests; a master or a chat that did nothing gets its order once more', async () => {
  const { seen, sent, runner } = setUp(
    (command, { chats }) => {
      const put = (id: string, more: Partial<Chat>) => void chats.set(id, { ...(chats.get(id) ?? chat(id, { model: 'haiku' })), ...more });
      if (command.type === 'open_chat') return put(command.name, {}), chats.get(command.name);
      if (command.type === 'stop_chat') return put(command.chatId, chats.get(command.chatId)!.state === 'starting' ? { state: 'working' } : { state: 'stopped', runs: null });
      if (command.type !== 'send') return { id: 'x' };
      seen.has(command.chatId, [{ type: 'user_text', text: command.text }, { type: 'turn_end' }].map((item, i) => ({ chatId: command.chatId, seq: (seen.rows.get(command.chatId)?.length ?? 0) + i + 1, at: '', item }) as never));
      const opens = (name: string, more: Partial<Chat> = {}) => put(name, { parentId: command.chatId, openReason: 'asked', ...more });
      if (command.text.startsWith('Order N1.')) opens('Texts notes', { asksTrust: { since: '', first: true }, screenWaits: 'Trust it?' }), opens('Texts editor', { model: 'opus', state: 'starting' }), opens('Texts more', { state: 'working' });
    },
    (id) => ['S2', 'S5', 'N1', 'N7'].includes(id) || /^[AB]/.test(id),
    (order) => (order.id === 'S5' ? 0 : 2),
  );
  await runner.run();
  const stops = sent.flatMap((c) => (c.type === 'stop_chat' ? [c.chatId] : []));
  expect(stops.sort()).toEqual(['Texts editor', 'Texts editor', 'Texts more']);
  expect([...runner.refused]).toEqual([['Texts editor', 'it was opened on the model opus, and haiku was planned'], ['Texts more', 'a chat opened it, and nobody had asked for it']]);
  expect(runner.faults).toMatchObject([{ chat: 'Texts notes', proof: 'the user has trusted its project, and it asks him again: Trust it?' }]);
  const orders = runner.sent.map((x) => x.order);
  expect(orders.flatMap((o) => o.again ?? [])).toEqual(['S5', 'N7']);
  expect(seen.chats.get('Texts notes')!.state).toBe('idle');
});

it.each([
  { asks: 'Trust', asked: false, why: 'waited 0 s for the question whether you trust "lib", and the app did not ask it' },
  { asks: 'Trust', asked: true, why: 'waited 1 s for your Trust in "lib", and nobody pressed it' },
  { asks: 'Texts lead', asked: true, why: 'waited 0 s for the chats to start, and "Texts lead": Trust the project texts? still waits for you' },
])('a Trust that does not come ends the run before any order, and it says what to do: $why', { timeout: 5_000 }, async ({ asks, asked, why }) => {
  const { sent, said, runner } = setUp(
    (command, { chats }) => {
      if (command.type === 'create_project') return { id: command.name, name: command.name };
      if (command.type !== 'open_chat') return { id: 'x' };
      const c = chat(command.name, command.name === asks && asked ? { state: 'starting', runs: null, asksTrust: { since: '', first: true }, screenWaits: 'Trust the project texts?' } : {});
      chats.set(c.id, c);
      return c;
    },
    undefined,
    undefined,
    asks !== 'Trust',
  );
  await runner.run();
  expect(said.find((l) => l.includes(why))).toContain('Start again with a new folder for --dir');
  expect(runner.halted).toContain(why); // as the report has it
  expect(sent.some((c) => c.type === 'send')).toBe(false);
  expect(sent).toContainEqual({ type: 'remove_chat', chatId: 'Trust' });
});
