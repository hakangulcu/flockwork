// What the engine tells of the use and the progress of a task, with real git and a real store.
import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { AppState, Chat, EngineEvent, Provider, Task } from '../../src/shared/protocol.js';
import type { ImportedTranscriptEntry, TurnUsage } from '../../src/engine/adapters/types.js';
import { Store } from '../../src/engine/store.js';
import { Tally, lastChange } from '../../src/engine/tally.js';
import { gate, git, startHarness, type Harness } from './harness.js';

let h: Harness | undefined;
afterEach(() => h?.close());

const used = (state: AppState, taskId: string) => state.use!.tasks.find((t) => t.taskId === taskId)?.today.tokens;

it('counts the turns and the agents of the chats of a task, once, also after a move, a removed chat and a restart', async () => {
  h = await startHarness();
  const task = (await h.setup({ Coder: 'Claude Work', Helper: 'Claude Personal' }, { task: true })).taskId!;
  h.claude.turnUsage = { inputTokens: 100, outputTokens: 10, cacheReadTokens: 1000, costUsd: 0.1, replies: ['msg_1'] };
  const reply = { id: 'msg_agent', at: new Date().toISOString(), input: 7, output: 3, cached: null, agent: 'x' };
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
  const tally = new Tally({ store, now: Date.now, chat, chats: () => [], tasks: new Map(), provider: () => 'claude', sessionFile: () => null, emit: () => {} });
  const line = (id: string, output: number): ImportedTranscriptEntry => ({ at, key: `u:${id}${output}`, item: { type: 'assistant_text', text: 'x' }, use: { id, at, input: 5, output, cached: 50 } });
  tally.read(chat('one'), [line('m1', 1), line('m1', 30), line('m2', 4)]);
  tally.read(chat('one'), [line('m1', 1), line('m1', 30), line('m2', 4)]);
  tally.read(chat('fork'), [line('m1', 30), line('m2', 4), line('m3', 6)]);
  const { use } = tally.state();
  expect(use!.chats.map((c) => [c.chatId, c.today])).toEqual([
    ['one', { tokens: { input: 10, output: 34, cached: 100 }, workMs: 0 }],
    ['fork', { tokens: { input: 5, output: 6, cached: 50 }, workMs: 0 }],
  ]);
  tally.shutdown();
  store.close();
});

it('a turn cut at a limit without a reply used nothing on Claude; of the others nobody knows', async () => {
  h = await startHarness();
  await h.setup({});
  const store = new Store(path.join(h.dataDir, 'own'));
  const chat = (id: string) => ({ id, name: id, taskId: 't', accountId: id, sessionId: `s-${id}` }) as Chat;
  const tally = new Tally({ store, now: Date.now, chat, chats: () => [], tasks: new Map(), provider: (id) => id as Provider, sessionFile: () => null, emit: () => {} });
  for (const p of ['claude', 'gemini', 'grok']) tally.turn(chat(p), { inputTokens: null, outputTokens: null } as TurnUsage, 'limit');
  expect(tally.state().use!.chats.map((c) => [c.chatId, c.today.gaps])).toEqual([['gemini', true], ['grok', true]]);
  tally.shutdown();
  store.close();
});

it('a chat in the Claude app counts for the account of its sign-in, or for none when nobody knows it', async () => {
  h = await startHarness();
  await h.setup({});
  const store = new Store(path.join(h.dataDir, 'own'));
  const at = new Date().toISOString();
  const chat = (id: string, runsOn: string | null) => ({ id, name: id, taskId: 't', accountId: 'a', found: 'claude_app', runsOn, sessionId: `s-${id}` }) as Chat;
  const chats = [chat('known', 'b'), chat('unknown', null)];
  const open = () => new Tally({ store, now: Date.now, chat: (id) => chats.find((c) => c.id === id), chats: () => [], tasks: new Map(), provider: () => 'claude', sessionFile: () => null, emit: () => {} });
  let tally = open();
  for (const c of chats) tally.read(c, [{ at, item: { type: 'assistant_text', text: 'x' }, use: { id: `m-${c.id}`, at, input: 5, output: 7, cached: null } }]);
  for (let again = 0; again < 2; again++) {
    const { use } = tally.state();
    expect(use!.accounts.map((a) => [a.accountId, a.today.tokens?.output])).toEqual([['b', 7]]);
    expect([use!.chats.length, use!.tasks[0]!.today.tokens?.output]).toEqual([2, 14]);
    tally.shutdown();
    tally = open();
  }
  tally.shutdown();
  store.close();
});

it('counts the agents of a chat from their own files while they still work, also those of a workflow, each request once', async () => {
  h = await startHarness();
  await h.setup({});
  const session = path.join(h.dataDir, 'claude/s-1.jsonl');
  const file = (name: string) => path.join(session.replace('.jsonl', ''), 'subagents', name);
  mkdirSync(file('workflows/wf_1'), { recursive: true });
  const reply = (name: string, id: string, output: number, at = Date.now()) =>
    appendFileSync(file(name), `${JSON.stringify({ type: 'assistant', isSidechain: true, timestamp: new Date(at).toISOString(), message: { id, model: 'claude-opus-5-6', content: [], usage: { input_tokens: 2, cache_creation_input_tokens: 8, cache_read_input_tokens: 500, output_tokens: output } } })}\n`);
  let chat = { id: 'c', name: 'Lead', taskId: 't', accountId: 'a', sessionId: 's-1', cwd: '/', state: 'working' } as Chat;
  const open = (store: Store) => new Tally({ store, now: Date.now, chat: () => chat, chats: () => [chat], tasks: new Map(), provider: () => 'claude', sessionFile: (_, id) => (id === 's-1' ? session : null), emit: () => {} });
  const look = (t: Tally) => (t as unknown as { look(): Promise<void> }).look();
  let store = new Store(path.join(h.dataDir, 'own'));
  let tally = open(store);
  tally.hears({ type: 'chat', chat });
  reply('agent-x.jsonl', 'before', 9_000, Date.now() - 3_600_000); // before the app counted: it does not know what its lead used then
  reply('agent-x.jsonl', 'm1', 3);
  reply('agent-x.jsonl', 'm1', 3);
  reply('workflows/wf_1/agent-y.jsonl', 'm2', 400);
  await look(tally);
  reply('agent-x.jsonl', 'm1', 1_000); // the same request goes on
  appendFileSync(file('agent-x.jsonl'), '{"type":"assistant","half');
  chat = { ...chat, accountId: 'b', sessionId: 's-2' }; // it moved, and its agents wrote their last on the old account
  tally.hears({ type: 'chat', chat });
  reply('workflows/wf_1/agent-y.jsonl', 'm3', 50);
  await look(tally);
  const all = { tokens: { input: 30, output: 1_450, cached: 1_500 }, agents: 2, workMs: 0 };
  expect(tally.state().use!.tasks[0]!.week).toMatchObject({ ...all, workMs: expect.any(Number) });
  expect(tally.state().use!.accounts.find((a) => a.accountId === 'a')!.week.tokens).toEqual(all.tokens);
  tally.shutdown();
  store.close();
  chat = { ...chat, accountId: 'a', sessionId: 's-1' };
  tally = open((store = new Store(path.join(h.dataDir, 'own'))));
  await look(tally);
  expect(tally.state().use!.tasks[0]!.week).toMatchObject({ tokens: all.tokens, agents: 2 });
  tally.shutdown();
  store.close();

  chat = { ...chat, state: 'idle', found: 'terminal', createdAt: new Date().toISOString() } as Chat; // found while it rests: it may never work again
  store = new Store(path.join(h.dataDir, 'found'));
  tally = new Tally({ store, now: Date.now, chat: () => chat, chats: () => [], tasks: new Map(), provider: () => 'claude', sessionFile: () => session, emit: () => {} });
  tally.hears({ type: 'chat', chat });
  const at = new Date().toISOString();
  tally.read(chat, [{ at, key: 'k', item: { type: 'assistant_text', text: 'x' }, use: { id: 'own', at, input: 1, output: 1, cached: null } }]);
  await look(tally);
  expect(tally.state().use!.chats[0]!.week).toMatchObject({ tokens: { output: 1 + 9_000 + all.tokens.output }, agents: 2 });
  tally.shutdown();
  store.close();
});

it('says "at least" of a turn that was cut, by a stop or a crash, unless the CLI told of its replies, also when the app closed in it', async () => {
  h = await startHarness();
  const task = (await h.setup({ Mute: 'Claude Work', Tells: 'Claude Personal', Quit: 'Claude Work' }, { task: true })).taskId!;
  const ids = Object.fromEntries(['Mute', 'Tells', 'Quit'].map((n) => [n, h!.chat(n).id]));
  const never = gate();
  const at = new Date().toISOString();
  for (const n of ['Mute', 'Tells', 'Quit'])
    h.scripts.set(n, async (_, ctx) => {
      (h!.engine as unknown as { chats: Map<string, Chat> }).chats.get(ids[n]!)!.runs = 'screen'; // there it tells of whole replies
      if (n !== 'Mute') ctx.emit({ type: 'used', by: [{ id: `r ${n}`, at, input: 5, output: 2, cached: null }] });
      ctx.emit({ type: 'item', item: { type: 'assistant_text', text: 'long work' } });
      await never.promise;
      return '';
    });
  const begins = async (n: string) => {
    await h!.cmd({ type: 'send', chatId: ids[n]!, text: 'Go' });
    await h!.waitFor(() => h!.events.some((e) => e.type === 'transcript' && e.event.chatId === ids[n] && e.event.item.type === 'assistant_text'), `${n} works`);
  };
  const today = (n: string) => h!.engine.snapshot().use!.chats.find((c) => c.chatId === ids[n])?.today;
  await begins('Mute');
  await h.cmd({ type: 'stop_chat', chatId: ids.Mute! });
  await begins('Tells');
  h.proc('Tells').emit({ type: 'exit', code: 1, error: 'boom' });
  expect(today('Mute')).toMatchObject({ tokens: null, gaps: true });
  expect(today('Tells')).toMatchObject({ tokens: { input: 5, output: 2 } });
  expect(today('Tells')).not.toHaveProperty('gaps');
  h.claude.turnUsage = { inputTokens: null, outputTokens: null };
  h.scripts.set('Tells', () => '');
  await h.cmd({ type: 'send', chatId: ids.Tells!, text: 'Go' });
  await h.waitFor(() => today('Tells')?.gaps, 'a turn without a word and without a number is a gap too');

  await begins('Quit');
  expect(today('Quit')?.tokens ?? null).toBeNull(); // the end of the turn will say it
  await h.close(true);
  h = await startHarness({ dataDir: h.dataDir });
  expect(today('Quit')).toMatchObject({ tokens: { input: 5, output: 2 } });
  expect(today('Quit')).not.toHaveProperty('gaps');
  expect(used(h.engine.snapshot(), task)).toMatchObject({ input: 10 });
}, 30_000);

it('a turn that a limit cut without a word of its tokens is a gap for Grok, and nothing for Claude, which was refused at once', async () => {
  h = await startHarness();
  const store = new Store(path.join(h.dataDir, 'own'));
  const chat = (id: string) => ({ id, name: id, taskId: null, accountId: id, sessionId: `s-${id}`, createdAt: new Date().toISOString() }) as Chat;
  const tally = new Tally({ store, now: Date.now, chat: () => undefined, chats: () => [], tasks: new Map(), provider: (id) => id as 'grok', sessionFile: () => null, emit: () => {} });
  for (const id of ['claude', 'grok']) tally.cut(chat(id), true);
  expect(tally.state().use!.chats.map((c) => [c.chatId, c.today.gaps])).toEqual([['grok', true]]);
  tally.shutdown();
  store.close();
});

it('counts for a task what a chat used in it: not what it did before it was imported, and also after the task is finished', async () => {
  h = await startHarness();
  const { projectId, taskId } = (await h.setup({}, { task: true })) as { projectId: string; taskId: string };
  const accountId = h.account('Claude Work').id;
  const at = new Date(Date.now() - 5 * 60_000).toISOString();
  h.claude.existing = [{ accountId, sessionId: 's9', cwd: h.repo, title: 'Old', model: 'sonnet', lastUsedAt: at, openElsewhere: false } as never];
  h.claude.transcripts.set('s9', { entries: [{ at, key: 'k', item: { type: 'assistant_text', text: 'x' }, use: { id: 'm9', at, input: 500_000, output: 9_000, cached: null } }], truncated: true, userPrompts: [], model: 'sonnet' } as never);
  await h.cmd({ type: 'import_chats', projectId, taskId, items: [{ accountId, sessionId: 's9' }] } as never);
  const chatId = h.engine.snapshot().chats.find((c) => c.taskId === taskId)!.id;
  expect(used(h.engine.snapshot(), taskId)).toBeUndefined();
  // Lines of the last days were left out, so there was more.
  expect(h.engine.snapshot().use!.chats.find((c) => c.chatId === chatId)!.week).toMatchObject({ tokens: { input: 500_000 }, gaps: true });
  await h.cmd({ type: 'send', chatId, text: 'Go' });
  await h.waitFor(() => used(h!.engine.snapshot(), taskId)?.input === 1, 'its first turn in the task');

  let now = Date.now();
  const store = new Store(path.join(h.dataDir, 'own'));
  let chat = { id: 'c', name: 'c', taskId: 't', accountId: 'a', sessionId: 's', found: 'terminal', createdAt: new Date(now).toISOString() } as unknown as Chat;
  const tasks = new Map([['t', { id: 't', createdAt: new Date(now - 3_600_000).toISOString() } as Task]]);
  const tally = new Tally({ store, now: () => now, chat: () => chat, chats: () => [chat], tasks, provider: () => 'claude', sessionFile: () => null, emit: () => {} });
  const line = (id: string, when: number): ImportedTranscriptEntry => ({ at: new Date(when).toISOString(), key: id, item: { type: 'assistant_text', text: 'x' }, use: { id, at: new Date(when).toISOString(), input: 1, output: 1, cached: null } });
  tally.read(chat, [line('before', now - 7_200_000), line('in it', now - 60_000)]); // it was found at work in the folder of the task
  now += 60_000;
  chat = { ...chat, taskId: null }; // finish_task leaves it where the user has it open
  tally.hears({ type: 'chat', chat });
  tally.read(chat, [line('late', now - 1_000), line('after', now + 1_000)]);
  const { use } = tally.state();
  expect([use!.tasks[0]!.week.tokens!.input, use!.chats.length, use!.chats[0]!.week.tokens!.input]).toEqual([2, 1, 4]);
  tally.shutdown();
  store.close();
}, 30_000);

it('starts without waiting for what was kept, and takes a long past in pieces: nothing twice, nothing lost', async () => {
  h = await startHarness();
  await h.setup({});
  const now = Date.now();
  const store = new Store(path.join(h.dataDir, 'own'));
  const chat = { id: 'c0', name: 'c', taskId: null, accountId: 'a', sessionId: 's', createdAt: new Date(now).toISOString() } as unknown as Chat;
  const open = () => new Tally({ store, now: Date.now, chat: () => chat, chats: () => [], tasks: new Map(), provider: () => 'claude', sessionFile: () => null, emit: () => {} });
  const { db } = store;
  const count = () => Number((db.prepare('SELECT count(*) AS n FROM used').get() as { n: number }).n);
  const put = db.prepare('INSERT INTO used (id, chat_id, account_id, at, input, output, cached, cost, fixed, agent, task_id) VALUES (?, ?, ?, ?, 1, 1, NULL, 0, 0, NULL, ?)');
  store.atomic(() => {
    for (let i = 0; i < 5_000; i++) put.run(`m${i}`, `c${i % 5}`, 'a', now, i % 5 ? 't' : null);
    for (let i = 0; i < 1_000; i++) put.run(`old${i}`, 'c0', 'a', now - 9 * 86_400_000, null);
  });
  const total = (t: Tally) => t.state().use?.accounts[0]?.week.tokens?.input;
  let tally = open();
  expect(tally.state().use).toBeUndefined(); // half of it would be a wrong number
  const at = new Date(now).toISOString();
  const lines = Array.from({ length: 3_000 }, (_, i): ImportedTranscriptEntry => ({ at, key: `${i}`, item: { type: 'thinking', text: '' }, use: { id: `m${i + 4_000}`, at, input: 1, output: 1, cached: null } }));
  tally.read(chat, lines);
  await h.waitFor(() => total(tally) === 7_000 && count() === 7_000, 'all of it, and the old ones are gone');
  tally.read(chat, lines.map((l) => ({ ...l, use: { ...l.use!, id: `x${l.key}` } })));
  expect(count()).toBeLessThan(10_000);
  tally.shutdown();
  tally = open();
  await h.waitFor(() => total(tally) === 10_000, 'the app closed in between');
  tally.shutdown();
  store.close();
}, 30_000);

it('takes a commit that says nothing from git, and none that was not made', async () => {
  h = await startHarness();
  await h.setup({});
  const { repo } = h;
  const store = new Store(path.join(h.dataDir, 'own'));
  const chat = { id: 'c', name: 'Coder', taskId: 't', accountId: 'a', cwd: repo } as unknown as Chat;
  const tally = new Tally({ store, now: Date.now, chat: () => chat, chats: () => [chat], tasks: new Map([['t', { id: 't', status: 'open' } as Task]]), provider: () => 'claude', sessionFile: () => null, emit: () => {} });
  const run = (command: string, act = () => {}) => {
    const say = (item: object) => tally.hears({ type: 'transcript', event: { chatId: 'c', seq: 1, at: new Date().toISOString(), item } } as EngineEvent);
    say({ type: 'tool_call', callId: command, name: 'Bash', input: { command }, subagentOf: null });
    act();
    say({ type: 'tool_result', callId: command, ok: true, text: '' });
  };
  git(repo, 'commit', '--quiet', '--allow-empty', '--date=2026-12-01T10:00:00', '-m', 'Long ago');
  await new Promise((r) => setTimeout(r, 2_100)); // git knows whole seconds only
  run('git merge --abort');
  await new Promise((r) => setTimeout(r, 500));
  expect(tally.state().progress).toEqual([]);
  run('git commit -q -m Quiet', () => git(repo, 'commit', '--quiet', '--allow-empty', '-m', 'Quiet'));
  await h.waitFor(() => tally.state().progress[0]?.last?.text === 'Quiet', 'the commit');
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
  const tally = new Tally({ store, now: () => now, chat: () => chat, chats: () => [chat], tasks: new Map([['t', { id: 't', status: 'open', worktreePath: repo, codeWorktreePath: null } as unknown as Task]]), provider: () => 'claude', sessionFile: () => null, emit: (e) => void events.push(e) });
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

it('a disk that was full for a moment stops nothing for good: a long past is there after the next start, and the next one at once', async () => {
  h = await startHarness();
  await h.setup({});
  const folder = path.join(h.dataDir, 'own');
  const at = new Date().toISOString();
  const chat = (id: string) => ({ id, name: id, taskId: 't', accountId: 'a', sessionId: `s-${id}` }) as Chat;
  const past = (id: string) => Array.from({ length: 501 }, (_, i): ImportedTranscriptEntry => ({ at, item: { type: 'assistant_text', text: 'x' }, use: { id: `${id}${i}`, at, input: 1, output: 1, cached: null } }));
  let store = new Store(folder);
  const said: string[] = [];
  const open = () => new Tally({ store, now: Date.now, chat, chats: () => [], tasks: new Map(), provider: () => 'claude', sessionFile: () => null, emit: () => {}, log: (l) => said.push(l) });
  const output = (t: Tally, id: string) => t.state().use!.chats.find((c) => c.chatId === id)?.today.tokens?.output;
  let tally = open();
  store.db.exec("CREATE TEMP TRIGGER full BEFORE INSERT ON main.used BEGIN SELECT RAISE(ABORT, 'full'); END");
  tally.read(chat('one'), past('one'));
  await h.waitFor(() => said.length, 'it could not be kept');
  store.db.exec('DROP TRIGGER full');
  tally.read(chat('two'), past('two'));
  await h.waitFor(() => output(tally, 'two') === 501, 'the next one is counted');
  tally.shutdown();
  store.close();
  store = new Store(folder);
  tally = open();
  await h.waitFor(() => tally.state().use && output(tally, 'one') === 501 && output(tally, 'two') === 501, 'both are there');
  tally.shutdown();
  store.close();
});
