// How the real test (npm run real-test) ends what it started: with a stand-in for the app, and no CLI.
import { expect, it, vi } from 'vitest';
import type { Chat, WindowCommandBody } from '../../src/shared/protocol.js';
import { Seen } from './app.js';
import type { Brake } from './brake.js';
import { ordersOf } from './plan.js';
import { Runner, type RunnerDeps } from './runner.js';

function setUp(answer: (command: WindowCommandBody, seen: Seen) => unknown) {
  const seen = new Seen();
  const sent: WindowCommandBody[] = [];
  const link = { on() {}, send: async (command: WindowCommandBody) => (sent.push(command), answer(command, seen)) };
  const processes = { look: () => [], end: vi.fn(async () => ({ forced: ['process 7: claude'], left: [] })) };
  const accounts = Object.fromEntries(['claude1', 'claude2', 'gemini', 'limited'].map((id) => [id, { id, provider: id === 'gemini' ? 'gemini' : 'claude' }]));
  const repos = Object.fromEntries(['lib', 'texts', 'tool'].map((id) => [id, { name: id, path: `/${id}` }]));
  const models = { claude: { id: 'haiku', effort: null }, gemini: { id: 'helium', effort: null } };
  // The chat in a terminal would be a real one.
  const brake = { over: () => null, take: ({ id }: { id: string }) => { if (id === 'O1') throw new Error('not here'); } } as unknown as Brake;
  const deps = { app: { engine: { pid: 1 }, url: '' }, link, seen, processes, accounts, repos, models, brake, orders: ordersOf({ claude: 'haiku', gemini: 'helium' }, null, true), env: {}, home: '/', orderMs: 200, stopMs: 1_000, say() {} };
  return { seen, sent, processes, runner: new Runner(deps as unknown as RunnerDeps) };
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
