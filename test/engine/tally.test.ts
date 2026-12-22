// What the engine tells of the use and the progress of a task, with real git and a real store.
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { AppState, Chat, EngineEvent, Task } from '../../src/shared/protocol.js';
import type { ImportedTranscriptEntry } from '../../src/engine/adapters/types.js';
import { Store } from '../../src/engine/store.js';
import { Tally, lastChange } from '../../src/engine/tally.js';
import { git, startHarness, type Harness } from './harness.js';

let h: Harness | undefined;
afterEach(() => h?.close());

const used = (state: AppState, taskId: string) => state.use!.tasks.find((t) => t.taskId === taskId)?.today.tokens;

it('counts the turns and the agents of the chats of a task, once, also after a move, a removed chat and a restart', async () => {
  h = await startHarness();
  const task = (await h.setup({ Coder: 'Claude Work', Helper: 'Claude Personal' }, { task: true })).taskId!;
  h.claude.turnUsage = { inputTokens: 100, outputTokens: 10, cacheReadTokens: 1000, costUsd: 0.1, replies: ['msg_1'] };
  const reply = { id: 'msg_agent', at: new Date().toISOString(), input: 7, output: 3, cached: null };
  h.scripts.set('Coder', (_, ctx) => {
    for (let i = 0; i < 2; i++) ctx.emit({ type: 'used', by: [reply] });
    return 'done';
  });
  const turn = async (name: string) => {
    const n = h!.turns.length;
    await h!.cmd({ type: 'send', chatId: h!.chat(name).id, text: 'Go' });
    await h!.waitFor(() => h!.turns[n]?.result && h!.chat(name).state !== 'working', `${name} is done`);
  };
  await turn('Coder');
  h.proc('Coder').emit({ type: 'used', by: [{ ...reply, id: 'msg_1' }] }); // a reply of that turn, met again
  await turn('Helper');
  await h.cmd({ type: 'move_chat_account', chatId: h.chat('Coder').id, accountId: h.account('Claude Personal').id });
  h.scripts.delete('Coder');
  await turn('Coder');
  await h.cmd({ type: 'remove_chat', chatId: h.chat('Helper').id });
  const before = h.engine.snapshot();
  expect(used(before, task)).toEqual({ input: 100 + 7 + 100 + 100, output: 10 + 3 + 10 + 10, cached: 3000 });
  const by = Object.fromEntries(before.use!.accounts.map((a) => [a.accountId, a.today.tokens!.output]));
  expect(by).toEqual({ [h.account('Claude Work').id]: 13, [h.account('Claude Personal').id]: 20 });
  await h.waitFor(() => h!.events.some((e) => e.type === 'use' && e.use.tasks.some((t) => t.taskId === task)), 'the window hears of it');

  await h.close(true);
  h = await startHarness({ dataDir: h.dataDir });
  expect(used(h.engine.snapshot(), task)).toEqual(used(before, task));
}, 30_000);

it('takes a session file that is read again, or copied, only once', async () => {
  h = await startHarness();
  await h.setup({});
  const store = new Store(path.join(h.dataDir, 'own'));
  const at = new Date().toISOString();
  const chat = (id: string) => ({ id, name: id, taskId: 't', accountId: 'a', sessionId: `s-${id}` }) as Chat;
  const tally = new Tally({ store, now: Date.now, chat, chats: () => [], tasks: new Map(), provider: () => 'claude', emit: () => {} });
  const line = (id: string, output: number): ImportedTranscriptEntry => ({ at, key: `u:${id}${output}`, item: { type: 'assistant_text', text: 'x' }, use: { id, at, input: 5, output, cached: 50 } });
  tally.read(chat('one'), [line('m1', 1), line('m1', 30), line('m2', 4)]);
  tally.read(chat('one'), [line('m1', 1), line('m1', 30), line('m2', 4)]);
  tally.read(chat('fork'), [line('m1', 30), line('m2', 4), line('m3', 6)]);
  const { use } = tally.state();
  expect(use.chats.map((c) => [c.chatId, c.today])).toEqual([
    ['one', { tokens: { input: 10, output: 34, cached: 100 }, workMs: 0 }],
    ['fork', { tokens: { input: 5, output: 6, cached: 50 }, workMs: 0 }],
  ]);
  tally.shutdown();
  store.close();
});

it('asks git before it says that a task is stalled: a command can change a file too', async () => {
  h = await startHarness();
  await h.setup({});
  const { repo } = h;
  const t0 = Date.now();
  let now = t0;
  const store = new Store(path.join(h.dataDir, 'own'));
  const chat = { id: 'c', name: 'Coder', taskId: 't', accountId: 'a', isCoder: true, state: 'working', step: null, cwd: repo } as unknown as Chat;
  const events: EngineEvent[] = [];
  const tally = new Tally({ store, now: () => now, chat: () => chat, chats: () => [chat], tasks: new Map([['t', { id: 't', status: 'open', worktreePath: repo, codeWorktreePath: null } as unknown as Task]]), provider: () => 'claude', emit: (e) => void events.push(e) });
  const minutes = (n: number) => {
    for (let i = 0; i < n; i++) {
      now += 60_000;
      (tally as unknown as { tick(): void }).tick();
    }
  };
  const say = (item: object, seq: number) => tally.hears({ type: 'transcript', event: { chatId: 'c', seq, at: new Date(now).toISOString(), item } } as EngineEvent);
  const tries = () => {
    for (let i = 0; i < 6; i++) {
      say({ type: 'tool_call', callId: `${now} ${i}`, name: 'Bash', input: { command: 'sed -i s/a/b/ a.txt' }, subagentOf: null }, i);
      say({ type: 'tool_result', callId: `${now} ${i}`, ok: true, text: '' }, i);
    }
  };
  const progress = () => tally.state().progress[0];
  minutes(1);
  tries();
  mkdirSync(path.join(repo, 'src'), { recursive: true });
  writeFileSync(path.join(repo, 'src/new.txt'), 'x');
  utimesSync(path.join(repo, 'src/new.txt'), new Date(t0 + 20 * 60_000), new Date(t0 + 20 * 60_000));
  minutes(31);
  await h.waitFor(() => progress()?.last, 'the file that git knows');
  expect(progress()).toMatchObject({ last: { kind: 'file', text: 'new.txt' }, stalled: null });
  tries();
  minutes(31);
  await h.waitFor(() => progress()?.stalled, 'the stall');
  expect(progress()!.stalled!.why).toBe('Coder ran the same command 6 times with the same result: sed -i s/a/b/ a.txt');
  tally.shutdown();
  store.close();

  git(repo, 'add', '.');
  git(repo, 'commit', '--quiet', '-m', 'Add it');
  expect(await lastChange(repo)).toMatchObject({ kind: 'commit', text: 'Add it' });
  await expect(lastChange(h.dataDir)).rejects.toThrow();
});
