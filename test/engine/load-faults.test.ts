// What the load test (docs/load-test.md) found, each in a run of its own.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, promises, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { encodeClaudeFolder } from '../../src/engine/adapters/claude-common.js';
import { processStart, type Process } from '../../src/engine/adapters/common.js';
import { GeminiAgents } from '../../src/engine/adapters/gemini-agents.js';
import { geminiBrainDir } from '../../src/engine/adapters/gemini-common.js';
import { logOf } from '../../src/engine/adapters/gemini-log.js';
import { createClaudeAdapter } from '../../src/engine/adapters/claude.js';
import { createGeminiAdapter } from '../../src/engine/adapters/gemini.js';
import type { Adapter } from '../../src/engine/adapters/types.js';
import { loadFollowCursor, saveFollowCursor } from '../../src/engine/outside.js';
import { startServer } from '../../src/engine/server.js';
import { StartedChats } from '../../src/engine/started.js';
import { Store } from '../../src/engine/store.js';
import type { Account, Trail, TranscriptEvent, TranscriptItem } from '../../src/shared/protocol.js';
import { FakeAdapter, gate, git, startHarness, type Harness } from './harness.js';

let h: Harness;
const made: string[] = []; // folders of a test
afterEach(async () => {
  vi.unstubAllEnvs();
  await h?.close();
  h = undefined as never; // the next test may need none
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('a chat that waits for a late answer', () => {
  it.each([false, true])('works while it does something else, and waits again after it (moved to another account first: %s)', async (moved) => {
    h = await startHarness({ askWaitMs: 50 });
    await h.setup({ Asker: 'Claude Work', Slow: 'Claude Personal' });
    const answer = gate();
    const work = gate();
    h.scripts.set('Slow', async () => (await answer.promise, 'the slow answer'));
    h.scripts.set('Asker', async (p, ctx) => {
      if (p === 'go') return (await ctx.call('ask', { chat: 'Slow', message: 'take your time' })).text;
      if (p.includes('now this')) await work.promise;
      return 'done';
    });
    const chatId = h.chat('Asker').id;
    await h.cmd({ type: 'send', chatId, text: 'go' });
    await h.waitFor(() => h.chat('Asker').state === 'waiting_for_chat' && h.turns.find((t) => t.chat === 'Asker')?.result, 'Asker waits');
    if (moved) await h.cmd({ type: 'move_chat_account', chatId, accountId: h.account('Claude Personal').id });
    await h.cmd({ type: 'send', chatId, text: 'now this' });
    await h.waitFor(() => h.turns.filter((t) => t.chat === 'Asker').length === 2, 'its second turn');
    await h.waitFor(() => h.chat('Asker').state === 'working', 'it works');
    expect(h.chat('Asker').waitingFor).toBeNull();

    work.open();
    await h.waitFor(() => h.chat('Asker').state === 'waiting_for_chat', 'it waits again');
    expect(h.chat('Asker').waitingFor).toBe(h.chat('Slow').id);
    answer.open();
    await h.waitFor(() => h.turns.filter((t) => t.chat === 'Asker').length === 3 && h.chat('Asker').state === 'finished_unread', 'it read the answer');
  });
});

describe('the look for merges', () => {
  it('asks git once for all tasks of a repository, and about a task only when its branch or the base moved', async () => {
    const TASKS = 6;
    h = await startHarness({ mergeLook: { firstMs: 200, waitingMs: 200, usualMs: 200 }, sameWorkMs: 600_000 });
    const { projectId } = await h.setup({ Alpha: 'Claude Work' });
    git(h.repo, 'remote', 'remove', 'origin');
    const tasks = [];
    for (let i = 0; i < TASKS; i++) tasks.push(await h.cmd<{ id: string; worktreePath: string; branch: string }>({ type: 'create_task', projectId, name: `Task ${i}` }));
    const trace = path.join(h.dataDir, 'git-trace');
    vi.stubEnv('GIT_TRACE', trace); // git writes there what it runs
    const ran = () => (existsSync(trace) ? readFileSync(trace, 'utf8').split('\n').flatMap((l) => / git (\S+)/.exec(l.split('trace: built-in:')[1] ?? '')?.[1] ?? []) : []);
    await h.waitFor(() => ran().filter((x) => x === 'log').length >= TASKS, 'the first look at every task');
    await new Promise((r) => setTimeout(r, 300)); // its last question
    writeFileSync(trace, '');
    await h.waitFor(() => ran().length >= 6, 'some more looks');
    expect(new Set(ran())).toEqual(new Set(['remote', 'for-each-ref']));

    const { id, worktreePath, branch } = tasks[2]!;
    writeFileSync(path.join(worktreePath, 'new.md'), 'new\n');
    git(worktreePath, 'add', '.');
    git(worktreePath, 'commit', '-q', '-m', 'the work');
    git(h.repo, 'merge', '-q', '--ff-only', branch);
    const of = (task: string) => h.engine.snapshot().tasks.find((t) => t.id === task)!;
    await h.waitFor(() => of(id).merged, 'the merge is noticed');
    expect(tasks.filter((t) => of(t.id).merged)).toHaveLength(1);
  });
});

describe('the look for merges, when it knows a branch already', () => {
  const setup = async () => {
    h = await startHarness({ mergeLook: { firstMs: 100, waitingMs: 100, usualMs: 100 } });
    const { projectId } = await h.setup({ Alpha: 'Claude Work' });
    git(h.repo, 'remote', 'remove', 'origin');
    return () => h.cmd<{ id: string; worktreePath: string; branch: string }>({ type: 'create_task', projectId, name: 'Fix login' });
  };
  const merged = (id: string) => h.engine.snapshot().tasks.find((t) => t.id === id)!.merged;
  const works = (t: { worktreePath: string; branch: string }) => {
    writeFileSync(path.join(t.worktreePath, 'new.md'), 'new\n');
    git(t.worktreePath, 'add', '.');
    git(t.worktreePath, 'commit', '-q', '-m', 'the work');
    git(h.repo, 'merge', '-q', '--ff-only', t.branch);
  };

  it('a new task whose branch has the name and the commit of a merged one is not merged', async () => {
    const create = await setup();
    const first = await create();
    works(first);
    await h.waitFor(() => merged(first.id), 'the merge');
    await h.cmd({ type: 'finish_task', taskId: first.id });
    git(h.repo, 'branch', '-d', first.branch);
    const second = await create();
    expect(second.branch).toBe(first.branch);
    await new Promise((r) => setTimeout(r, 1_000)); // some looks
    expect(merged(second.id)).toBeFalsy();
  });

  it('one question that git could not answer does not hide a merge', async () => {
    const create = await setup();
    const task = await create();
    await new Promise((r) => setTimeout(r, 500));
    const bin = path.join(h.dataDir, 'bin');
    mkdirSync(bin);
    const real = execFileSync('which', ['git']).toString().trim();
    writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nif [ "$1" = log ] && [ "$2" = -g ] && mkdir ${bin}/failed 2>/dev/null; then exit 128; fi\nexec ${real} "$@"\n`, { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    works(task);
    await h.waitFor(() => existsSync(path.join(bin, 'failed')), 'it fails once');
    await h.waitFor(() => merged(task.id), 'the merge');
  });
});

describe('the agents of an agy chat in a terminal, when the app begins to follow it', () => {
  const MAIN = 'aaaaaaaa-0000-4222-8333-444444444444';
  let root = '';
  let since: number | null = 0; // when the CLI began; null: not known yet
  const spies: { mockRestore(): void }[] = [];
  const at = (session: string) => logOf(geminiBrainDir({ configDir: null }, path.join(root, 'home')), session);
  const steps = new Map<string, number>();
  const log = (session: string, line: object) => {
    const step = steps.get(session) ?? 0;
    steps.set(session, step + 1);
    mkdirSync(path.dirname(at(session)), { recursive: true });
    writeFileSync(at(session), `${JSON.stringify({ step_index: step, status: 'DONE', created_at: new Date().toISOString(), ...line })}\n`, { flag: 'a' });
  };
  const user = (text: string) => log(MAIN, { type: 'USER_INPUT', content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` });
  const calls = (id: string, parent = MAIN) => log(parent, { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'invoke_subagent', args: { Role: id, TypeName: 'self', Prompt: 'x' } }] });
  const begins = (id: string, parent = MAIN) => {
    log(id, { type: 'USER_INPUT', content: 'x' });
    log(parent, { type: 'GENERIC', content: JSON.stringify({ conversationId: id }) });
  };
  const runs = (id: string, command: string) => log(id, { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: command } }] });
  const reports = (id: string, parent = MAIN) => {
    log(id, { type: 'GENERIC', content: 'ok' });
    log(id, { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'send_message', args: { Recipient: parent, Message: `${id} is done` } }] });
    log(id, { type: 'GENERIC', content: 'Message sent.' });
    log(id, { type: 'PLANNER_RESPONSE', content: 'told it' });
  };
  const hears = (id: string, parent = MAIN) => log(parent, { type: 'SYSTEM_MESSAGE', content: `[Message] timestamp=x sender=${id} priority=MESSAGE_PRIORITY_HIGH content=${id} is done` });
  const ends = (id: string, parent = MAIN) => {
    reports(id, parent);
    hears(id, parent);
  };
  const start = async (dir: string, more: Parameters<typeof startHarness>[0] = {}) => {
    h = await startHarness({ ...more, home: path.join(root, 'home'), dataDir: path.join(root, dir), processes: () => [{ pid: 1, ppid: 0, tty: null, startedAt: 'x', command: '/sbin/launchd' }], openElsewhereCheckMs: 20, followPollMs: 20 });
    await h.waitFor(() => chat()?.openElsewhere, 'the chat');
  };
  const killed = async (from: string, to: string, meanwhile = () => {}) => {
    cpSync(path.join(root, from), path.join(root, to), { recursive: true });
    await h.close(true);
    meanwhile();
    await start(to);
  };
  const chat = () => h.engine.snapshot().chats.find((c) => c.sessionId === MAIN)!;
  const agents = () => (chat().agents ?? []).map((a) => [a.name, a.state, a.step, chat().agents!.find((x) => x.id === a.parentId)?.name ?? null]);
  const shows = (...list: unknown[]) => vi.waitFor(() => expect(agents()).toEqual(list), { timeout: 45_000, interval: 20 });
  // What the transcript has of an agent, in its order: its own steps, and what became of it.
  const told = async (id: string) => {
    const items = (await h.cmd<TranscriptEvent[]>({ type: 'get_transcript', chatId: chat().id, afterSeq: 0 })).map((e) => e.item);
    const call = items.flatMap((i) => (i.type === 'tool_call' && (i.input as { Role?: string }).Role === id ? [i.callId] : []))[0];
    return items.flatMap((i) => (i.type === 'tool_call' && i.subagentOf === call ? [(i.input as { CommandLine?: string }).CommandLine ?? i.name] : i.type === 'subagent' && i.callId === call ? [i.status] : []));
  };

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'orch-agy-')));
    made.push(root);
    since = 0;
    steps.clear();
    const home = path.join(root, 'home');
    mkdirSync(path.join(home, 'work'), { recursive: true });
    const real = createGeminiAdapter({ home, command: 'false' });
    const fake = FakeAdapter.prototype as Adapter; // before the engine starts: it asks at once
    const sessions = { openSessions: fake.openSessions, openElsewhereIds: fake.openElsewhereIds, describeSession: fake.describeSession, openSince: fake.openSince, waitForUser: fake.waitForUser };
    spies.push(vi.spyOn(FakeAdapter.prototype, 'sessionFile').mockImplementation((a, id, cwd) => real.sessionFile!(a, id, cwd)), vi.spyOn(FakeAdapter.prototype, 'readTranscript').mockImplementation((a, id) => real.readTranscript!(a, id, '')));
    Object.assign(fake, {
      openSessions: async (accounts: { id: string }[]) => [{ pid: 7, sessionId: MAIN, accountId: accounts[0]!.id, cwd: path.join(home, 'work'), name: null, where: 'terminal', headless: false }],
      openElsewhereIds: async (_: unknown, ids: string[]) => new Set(ids),
      describeSession: real.describeSession,
      openSince: () => since,
      waitForUser: real.waitForUser,
    });
    spies.push({ mockRestore: () => void Object.assign(fake, sessions) });
  });
  afterEach(() => {
    for (const x of spies.splice(0)) x.mockRestore();
  });

  it('shows those at work after a kill, once, until they end', async () => {
    user('go');
    calls('one');
    begins('one');
    calls('two');
    begins('two');
    await start('first');
    runs('one', 'npm test');
    runs('two', 'npm run lint');
    await shows(['one', 'working', 'Running npm test', null], ['two', 'working', 'Running npm run lint', null]);
    await killed('first', 'second', () => {
      ends('two');
      log('one', { type: 'GENERIC', content: 'ok' });
      runs('one', 'npm run build');
    });
    // The app knew "two", and "one" of the same order still works: what came of "two" stays until that work is over.
    const two = ['two', 'done', null, null];
    await shows(['one', 'working', 'Running npm run build', null], two);
    expect(await told('one')).toEqual(['started', 'npm test', 'npm run build']);
    expect(await told('two')).toEqual(['started', 'npm run lint', 'send_message', 'done']);
    // Quit, and started again.
    await h.close(true);
    await start('second');
    await shows(['one', 'working', 'Running npm run build', null], two);
    ends('one');
    await shows(['one', 'done', null, null], two);
    expect(await told('one')).toEqual(['started', 'npm test', 'npm run build', 'send_message', 'done']);
    expect(await told('two')).toEqual(['started', 'npm run lint', 'send_message', 'done']);
  });

  it('shows one whose call was read before a kill, and its result after it', async () => {
    user('go');
    await start('first');
    calls('one');
    await h.waitFor(() => chat().step?.text.includes('one') || chat().step?.text !== 'Thinking', 'the call');
    await killed('first', 'second');
    begins('one');
    runs('one', 'npm test');
    await shows(['one', 'working', 'Running npm test', null]);
    expect(await told('one')).toEqual(['started', 'npm test']);
  });

  it('shows those of a chat that it finds, with their own agents, and nothing that has ended', async () => {
    user('go');
    calls('old');
    begins('old');
    ends('old');
    log(MAIN, { type: 'PLANNER_RESPONSE', content: 'Done.' });
    user('more');
    calls('one');
    begins('one');
    calls('under', 'one');
    begins('under', 'one');
    runs('under', 'npm test');
    calls('over');
    begins('over');
    ends('over');
    await start('first');
    await shows(['one', 'working', 'Thinking', null], ['under', 'working', 'Running npm test', 'one']);
    await killed('first', 'second');
    await shows(['one', 'working', 'Thinking', null], ['under', 'working', 'Running npm test', 'one']);
    ends('under', 'one');
    ends('one');
    await shows(['one', 'done', null, null], ['under', 'done', null, 'one']);
  });

  it('is not quiet while one of them writes, whatever that is, and is once they rest, also after a restart', async () => {
    let clock = Math.ceil(Date.now() / 1_000) * 1_000;
    const opts = { quietMs: 5_000, quietCheckMs: 10, now: () => clock };
    const hears = (when: number) => {
      log('one', { type: 'SYSTEM_MESSAGE', content: 'a word to it' });
      utimesSync(at('one'), when / 1_000, when / 1_000);
    };
    user('go');
    calls('one');
    begins('one');
    runs('one', 'npm test');
    await start('first', opts);
    await shows(['one', 'working', 'Running npm test', null]);
    clock += 10_000;
    await h.waitFor(() => chat().quietSince, 'nobody writes');
    hears(clock);
    await h.waitFor(() => !chat().quietSince, 'a sign of the agent');

    await h.close(true);
    const last = clock + 60_000;
    hears(last);
    clock = last + 3_000;
    since = null;
    await start('first', opts);
    await new Promise((r) => setTimeout(r, 200));
    since = 0;
    await h.waitFor(() => agents().length, 'the agent');
    await new Promise((r) => setTimeout(r, 200));
    expect(chat().quietSince).toBeNull();
    clock += 3_000;
    await h.waitFor(() => chat().quietSince, 'quiet again');
    expect([...new Set(h.events.flatMap((e) => (e.type === 'chat' && e.chat.quietSince) || []))]).toEqual([new Date(last).toISOString()]);
  });

  it('does not show one whose CLI died, and shows one that the user canceled as stopped while others of its order work', async () => {
    user('go');
    calls('dead');
    begins('dead');
    runs('dead', 'npm test');
    utimesSync(at('dead'), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    since = Date.now() - 30_000;
    calls('canceled');
    begins('canceled');
    log(MAIN, { type: 'SYSTEM_MESSAGE', content: '[Message] timestamp=x sender=system priority=x content=Subagent "canceled" has been explicitly canceled by the user' });
    calls('one');
    begins('one');
    await start('first');
    // It brought nothing back: without its line nobody would see that a part of this work is missing.
    await shows(['canceled', 'stopped', null, null], ['one', 'working', 'Thinking', null]);
  });

  it.each(['was killed', 'failed', 'ended without a message', 'was at work when its CLI died'])('the chat rests when its turn is over and the agent behind it %s', async (how) => {
    let later = 0;
    const real = Date.now;
    spies.push(vi.spyOn(Date, 'now').mockImplementation(() => real() + later));
    user('go');
    calls('one');
    begins('one');
    runs('one', 'npm test');
    log(MAIN, { type: 'PLANNER_RESPONSE', content: 'I wait for it.' });
    await start('first');
    await shows(['one', 'working', 'Running npm test', null]);
    expect(chat().state).toBe('working');
    if (how === 'was killed') {
      const files = path.join(path.dirname(at(MAIN)), '../subagents');
      mkdirSync(files, { recursive: true });
      writeFileSync(path.join(files, 'one.json'), JSON.stringify({ conversationId: 'one', state: 'SUBAGENT_STATE_KILLED' }));
    } else if (how === 'failed') {
      log('one', { type: 'PLANNER_RESPONSE', status: 'ERROR', error: '429' });
      await new Promise((r) => setTimeout(r, 300));
      expect(chat().state).toBe('working'); // agy tries again by itself at first
      later = 11_000;
    } else if (how === 'ended without a message') {
      log('one', { type: 'GENERIC', content: 'ok' });
      log('one', { type: 'PLANNER_RESPONSE', content: 'That is all.' });
      await new Promise((r) => setTimeout(r, 300));
      later = 4_000;
    } else {
      await killed('first', 'second', () => {
        utimesSync(at('one'), new Date(real() - 60_000), new Date(real() - 60_000));
        since = real() - 30_000;
      });
      await new Promise((r) => setTimeout(r, 500)); // an app that starts shows each chat at rest until its first look
    }
    await vi.waitFor(() => expect(chat()).toMatchObject({ state: 'idle', step: null, quietSince: null }), { timeout: 5_000, interval: 20 });
  });

  // As agy 1.6.4 does at `k` in /agents: the chat's own log gets these words only with the user's next prompt.
  const words = (id: string) => `Subagent "${id}" has been explicitly canceled by the user and will be idle until you send a message to it directly.`;
  const file = (id: string) => {
    const dir = path.join(path.dirname(at(MAIN)), '../messages');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${id}-${readdirSync(dir).length}.json`), JSON.stringify({ recipient: MAIN, sender: 'system', priority: 'MESSAGE_PRIORITY_LOW', timestamp: new Date().toISOString(), hideFromUser: true, content: words(id) }));
  };
  const writing = (id: string) => log(id, { type: 'PLANNER_RESPONSE', status: 'CANCELED', content: 'The river did not' });
  const asking = (id: string) => log(id, { type: 'GENERIC', status: 'CANCELED', content: 'Step was canceled' });
  const pause = () => new Promise((r) => setTimeout(r, 300));

  it.each([
    ['while it writes', 'the file first', writing],
    ['while it writes', 'its log first', writing],
    ['at its question', 'the file first', asking],
    ['at its question', 'its log first', asking],
    ['while its command runs in the background', 'its log says nothing', () => {}],
  ] as const)('an agent that the user kills %s is stopped, and its chat rests (%s)', async (_, first, ends) => {
    user('go');
    calls('one');
    begins('one');
    if (ends !== writing) runs('one', 'npm test');
    if (first === 'its log says nothing') {
      log('one', { type: 'GENERIC', status: 'RUNNING', content: 'Tool is running as a background task with task id: one/task-2' });
      log('one', { type: 'PLANNER_RESPONSE', content: 'I wait for the tests.' });
    }
    log(MAIN, { type: 'PLANNER_RESPONSE', content: 'I wait for it.' });
    await start('first');
    await h.waitFor(() => agents()[0]?.[1] === 'working' && chat().state === 'working', 'the agent at work');
    for (const sign of first === 'the file first' ? [file, ends] : [ends, file]) {
      sign('one');
      await pause();
    }
    expect(agents()).toEqual([['one', 'stopped', null, null]]);
    expect(chat()).toMatchObject({ state: 'idle', step: null });
    expect(chat().agents![0]!.result).toBeUndefined(); // half a text is no result
  });

  // agy's list of its conversations, open as agy has it: what it says there about a question comes up to a second after the log.
  const summaries = (columns = 'has_waiting_steps NUMERIC NOT NULL DEFAULT 0') => {
    const db = new DatabaseSync(path.join(root, 'home/.gemini/antigravity-cli/conversation_summaries.db'));
    spies.push({ mockRestore: () => db.close() });
    db.exec(`PRAGMA journal_mode = WAL; CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY, title text, ${columns})`);
    return (id: string, asks: boolean) => void db.prepare('INSERT OR REPLACE INTO conversation_summaries (conversation_id, title, has_waiting_steps) VALUES (?, ?, ?)').run(id, 'x', Number(asks));
  };
  const card = (text: string | null, state = text ? 'working' : 'idle') => vi.waitFor(() => expect([chat().state, chat().step?.text ?? null]).toEqual([state, text]), { timeout: 5_000, interval: 20 });
  const ASKS = 'Waiting for your answer in its terminal window';

  it('a chat that asks for permission in its terminal waits for the user until he answers, and rests when he cancels it', async () => {
    let clock = Date.now();
    user('go');
    runs(MAIN, 'npm test');
    const says = summaries();
    says(MAIN, false);
    await start('first', { quietMs: 60_000, quietCheckMs: 10, now: () => clock });
    await card('Running npm test'); // a command that runs looks the same in the log
    says(MAIN, true);
    await card(ASKS);
    clock += 10 * 60_000;
    await pause();
    expect(chat().quietSince).toBeNull();
    says(MAIN, false); // he allows it
    await card('Running npm test');
    log(MAIN, { type: 'GENERIC', content: 'ok' });
    runs(MAIN, 'npm run lint');
    says(MAIN, true);
    await card(ASKS);
    asking(MAIN); // Esc: the log says so first, the list a moment later
    await card(null);
    expect(h.events.filter((e) => e.type === 'notify')).toEqual([]);
    says(MAIN, false);
    user('go on');
    await card('Thinking');
  });

  it('a question of its subagent counts for the chat', async () => {
    user('go');
    calls('one');
    begins('one');
    runs('one', 'npm test');
    log(MAIN, { type: 'PLANNER_RESPONSE', content: 'I wait for it.' });
    const says = summaries();
    says(MAIN, false);
    says('one', true);
    await start('first');
    await card(ASKS);
    says('one', false);
    await h.waitFor(() => chat().step && chat().step!.text !== ASKS, 'at work again');
    expect(chat().state).toBe('working');
  });

  it('knows when the user cancelled a call of the chat in its terminal, and does not tell that call as run or failed', async () => {
    user('go');
    runs(MAIN, 'make');
    log(MAIN, { type: 'GENERIC', status: 'CANCELED', content: 'Created At: 2026-12-28T12:25:21+01:00\nCompleted At: 2026-12-28T12:25:24+01:00\nStep was canceled' });
    await start('first');
    const words = () => chat().words;
    await h.waitFor(() => words()?.canceledAt, 'the cancel');
    expect(words()!.canceledAt! >= words()!.orderAt!).toBe(true);
    const made = (await h.cmd<Trail>({ type: 'get_trail', of: { chatId: chat().id } })).steps.find((s) => s.text === 'make')!;
    expect([made.state === 'failed', made.tags]).toEqual([false, []]);
  });

  // As agy 1.6.4 writes a No on its question: with the words for the model, and nothing after it until the next prompt.
  const noTo = (command: string, more: object = {}) => {
    const error = `permission check failed for command "${command}": user denied permission to run command:\n${command}\nDo not attempt to circumvent this denial by rephrasing the command.`;
    log(MAIN, { type: 'GENERIC', status: 'ERROR', content: `Created At: 2026-12-28T12:25:21+01:00\nCompleted At: 2026-12-28T12:25:49+01:00\nEncountered error in step execution: ${error}`, error, ...more });
  };

  it('rests when the user says No to a call of the chat in its terminal, and tells that he refused it', async () => {
    user('go');
    runs(MAIN, 'make');
    await start('first');
    await card('Running make');
    noTo('make');
    await card(null);
    expect(chat().words!.canceledAt! >= chat().words!.orderAt!).toBe(true);
    const made = await h.cmd<Trail>({ type: 'get_trail', of: { chatId: chat().id } });
    expect(made.steps.filter((s) => s.text === 'make').map((s) => [s.kind, s.by])).toEqual([['refused', 'user']]);
    expect(made.summary.decisions.map((d) => [d.kind, d.text])).toEqual([['refused', 'make']]);
    expect(made.summary.problems).toEqual([]); // he wanted it so
  });

  // agy writes whole seconds, and the app sees the line some of a second later.
  it.each([['a No', 'ERROR'], ['an Esc', 'CANCELED'], ['an answer', 'DONE']])('the order after %s in its terminal is one of its own', async (_, status) => {
    const created_at = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString();
    log(MAIN, { type: 'USER_INPUT', content: '<USER_REQUEST>\ngo\n</USER_REQUEST>', created_at });
    log(MAIN, { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'make' } }], created_at });
    await start('first');
    await card('Running make');
    const at = `Created At: ${created_at}\nCompleted At: ${created_at}\n`;
    const no = 'permission check failed for command "make": user denied permission to run command:\nmake';
    const said = status === 'DONE' ? 'Command exited with code 0.' : status === 'ERROR' ? `Encountered error in step execution: ${no}` : 'Step was canceled';
    log(MAIN, { type: 'GENERIC', status, created_at, content: at + said, ...(status === 'ERROR' ? { error: no } : {}) });
    if (status === 'DONE') {
      await card('Thinking');
      log(MAIN, { type: 'PLANNER_RESPONSE', status, content: 'It is made.', created_at });
    }
    await card(null);
    user('Say hello');
    log(MAIN, { type: 'PLANNER_RESPONSE', content: 'Hello.' });
    const last = async () => (await h.cmd<Trail>({ type: 'get_trail', of: { chatId: chat().id } })).steps.map((s) => [s.kind, s.text]);
    await vi.waitFor(async () => expect(await last()).toEqual([['order', 'Say hello']]), { timeout: 5_000, interval: 50 });
  });

  it('two commands of one step: a No to one is not the end while the other is open, and what agy cancels with it does not begin the turn again', async () => {
    const two = () => log(MAIN, { type: 'PLANNER_RESPONSE', tool_calls: ['make', 'npm test'].map((CommandLine) => ({ name: 'run_command', args: { CommandLine } })) });
    // The step began long before the No: the time of that is in the line.
    const began = { created_at: '2026-12-28T11:25:21.000Z' };
    log(MAIN, { type: 'USER_INPUT', content: '<USER_REQUEST>\ngo\n</USER_REQUEST>', ...began });
    log(MAIN, { type: 'PLANNER_RESPONSE', tool_calls: ['make', 'npm test'].map((CommandLine) => ({ name: 'run_command', args: { CommandLine } })), ...began });
    log(MAIN, { type: 'GENERIC', status: 'CANCELED', content: 'Created At: 2026-12-28T12:25:21+01:00\nCompleted At: 2026-12-28T12:25:49+01:00\nStep was canceled', ...began });
    noTo('npm test', began);
    await start('first');
    await h.waitFor(() => chat().words?.canceledAt, 'the No');
    expect([chat().state, chat().words!.canceledAt]).toEqual(['idle', '2026-12-28T11:25:49.000Z']);
    user('again');
    two();
    noTo('make');
    await pause();
    await card('Running npm test');
    asking(MAIN);
    await card(null);
  });

  it('a question that agy gave up by itself is no No: the turn goes on', async () => {
    user('go');
    const command = 'echo "x": user denied permission'; // also when the command has these words
    runs(MAIN, command);
    await start('first');
    const error = `permission check failed for command "${command}": Permission prompt for action 'command' on target '${command}' timed out waiting for user response after 60s; the user did not respond, which is not an explicit denial.`;
    log(MAIN, { type: 'GENERIC', status: 'ERROR', content: `Encountered error in step execution: ${error}`, error });
    await card('Thinking');
    const made = await h.cmd<Trail>({ type: 'get_trail', of: { chatId: chat().id } });
    // It was asked, nobody answered, and it did not run: no failed command.
    expect(made.steps.slice(1).map((s) => [s.kind, s.text, s.state, s.notes])).toEqual([['permission', command, 'stopped', ['Not answered.']]]);
    expect([made.summary.decisions.map((d) => [d.kind, d.text]), made.summary.problems]).toEqual([[['unanswered', command]], []]);
  });

  it('an agent that was killed and gets a message works again, also for an app that starts then, and until it is killed again', async () => {
    user('go');
    calls('one');
    begins('one');
    log(MAIN, { type: 'PLANNER_RESPONSE', content: 'I wait for it.' });
    await start('first');
    file('one');
    writing('one');
    await shows(['one', 'stopped', null, null]);
    log('one', { type: 'SYSTEM_MESSAGE', content: '[Message] timestamp=x sender=user priority=MESSAGE_PRIORITY_HIGH content=go on' });
    runs('one', 'npm test');
    const works = ['one', 'working', 'Running npm test', null];
    await shows(works);
    // The chat hears of the first kill only now.
    log(MAIN, { type: 'SYSTEM_MESSAGE', content: `[Message] timestamp=x sender=system priority=MESSAGE_PRIORITY_LOW content=${words('one')}` });
    await pause();
    expect(agents()).toEqual([works]);
    await killed('first', 'second');
    await shows(works);
    await pause();
    expect(agents()).toEqual([works]);
    file('one');
    await shows(['one', 'stopped', null, null]);
  });

  it.each(['at once', 'later'])('an agent that had ended stays finished when the user kills it after that (%s), also for an app that starts after his next prompt', async (when) => {
    user('go');
    calls('one');
    begins('one');
    calls('two');
    begins('two');
    runs('two', 'npm test');
    await start('first');
    await h.waitFor(() => agents().length === 2, 'both at work');
    log('one', { type: 'PLANNER_RESPONSE', content: 'That is all.' });
    const now = [['one', 'done', null, null], ['two', 'working', 'Running npm test', null]];
    if (when === 'later') await shows(...now);
    file('one');
    await shows(...now);
    await pause();
    expect(agents()).toEqual(now);
    user('more');
    log(MAIN, { type: 'SYSTEM_MESSAGE', content: `[Message] timestamp=x sender=system priority=MESSAGE_PRIORITY_LOW content=${words('one')}` });
    await pause(); // the app has read it before it ends
    utimesSync(at('one'), new Date(Date.now() - 10_000), new Date(Date.now() - 10_000));
    await killed('first', 'second');
    await shows(...now);
    await pause();
    expect(agents()).toEqual(now);
  });

  it('works on for the agent behind its turn, is silent when that one gives no sign, and not while it waits for a command', async () => {
    let clock = Math.ceil(Date.now() / 1_000) * 1_000;
    user('go');
    calls('one');
    begins('one');
    runs('one', 'npm test');
    log(MAIN, { type: 'PLANNER_RESPONSE', content: 'I wait for it.' });
    await start('first', { quietMs: 5_000, now: () => clock });
    await shows(['one', 'working', 'Running npm test', null]);
    const { step } = chat();
    expect(chat()).toMatchObject({ state: 'working', quietSince: null });
    clock += 10_000;
    await h.waitFor(() => chat().quietSince, 'nobody writes');
    expect(chat()).toMatchObject({ state: 'working', step });

    log('one', { type: 'GENERIC', status: 'RUNNING', content: 'Tool is running as a background task with task id: one/task-2' });
    log('one', { type: 'PLANNER_RESPONSE', content: 'I wait for the tests.' });
    await h.waitFor(() => !chat().quietSince, 'it waits for its command');
    clock += 10_000;
    await new Promise((r) => setTimeout(r, 200));
    expect(chat()).toMatchObject({ state: 'working', step, quietSince: null });

    // Its report stands in its own log a moment before the chat has it: no rest between the two.
    const from = h.events.length;
    log('one', { type: 'SYSTEM_MESSAGE', content: '[Message] timestamp=x sender=one/task-2 priority=MESSAGE_PRIORITY_HIGH content=Task finished' });
    reports('one');
    await shows(['one', 'done', null, null]);
    await new Promise((r) => setTimeout(r, 100));
    hears('one');
    await h.waitFor(() => chat().step?.text === 'Thinking', 'the chat reads the report');
    expect(h.events.slice(from).flatMap((e) => (e.type === 'chat' ? [e.chat.state] : []))).not.toContain('idle');
  });
});

describe('a session that is open elsewhere, on a slow disk', () => {
  it('a message to its chat is answered, also when each read takes longer than the time between two', async () => {
    h = await startHarness({ followPollMs: 20, openElsewhereCheckMs: 60_000 });
    await h.setup({ Worker: 'Claude Work' });
    h.scripts.set('Worker', () => 'done');
    const chatId = h.chat('Worker').id;
    await h.cmd({ type: 'send', chatId, text: 'work' });
    await h.waitFor(() => h.chat('Worker').state === 'finished_unread', 'its turn');
    const file = path.join(h.dataDir, 'session.jsonl');
    writeFileSync(file, `${JSON.stringify({ type: 'user', uuid: 'u1', timestamp: new Date().toISOString(), message: { role: 'user', content: 'from the terminal' } })}\n`);
    Object.assign(h.claude, { sessionFile: () => file, openElsewhereIds: async (_: unknown, ids: string[]) => new Set(ids) });
    const { stat } = promises;
    const slow = vi.spyOn(promises, 'stat').mockImplementation((async (...args: Parameters<typeof stat>) => {
      if (args[0] === file) await new Promise((r) => setTimeout(r, 60));
      return stat(...args);
    }) as typeof stat);
    try {
      const late = new Promise((r) => setTimeout(r, 3_000, 'no word'));
      expect(await Promise.race([late, h.cmd({ type: 'send', chatId, text: 'go on' }).catch((err: Error) => err.message)])).toContain('is open elsewhere');
    } finally {
      slow.mockRestore();
    }
  });
});

describe('whose command started a run that stands alone after a kill', () => {
  const T = Date.parse('2026-12-22T10:00:00Z');
  const ps = (ms: number) => new Date(ms).toUTCString().replace(/^(\w+), 0?(\d+) (\w+) (\d+) (\S+) GMT$/, (_, day, d, month, year, time) => `${day} ${month} ${d.padStart(2)} ${time} ${year}`);
  const REVIEW = "agy -p 'Run npm test and fix what fails'";
  const wrapped = (command: string) => `/bin/zsh -c source /Users/x/.claude/shell-snapshots/snapshot-zsh-1.sh 2>/dev/null || true && setopt NO_EXTENDED_GLOB && eval ${command} < /dev/null && pwd -P >| /tmp/claude-1-cwd`;
  // The chats A and B had these commands without a result, so many seconds before the run began.
  const callerOf = (a: [string, number] | null, b: [string, number] | null, shell: string | null, run = 'agy -p Run npm test and fix what fails') => {
    const line = (c: [string, number] | null) => (c ? [{ seq: 1, at: new Date(T - c[1] * 1_000).toISOString(), item: { type: 'tool_call', callId: 'c', name: 'Bash', input: { command: c[0] }, subagentOf: null } }] : []);
    const lines: Record<string, unknown[]> = { A: line(a), B: line(b) };
    const started = new StartedChats({
      home: '/',
      store: { setting: () => undefined, putSetting() {}, lastTranscriptEvents: (id: string) => lines[id] } as never,
      chat: (id) => ({ id, accountId: 'x' }) as never, chatWith: () => undefined, ownChat: () => undefined, canTalk: () => true, saveMessage() {},
    });
    started.engineDied([{ pid: 11, chatId: 'A', startedAt: ps(T - 60_000) }, { pid: 12, chatId: 'B', startedAt: ps(T - 60_000) }]);
    const p: Process = { pid: 500, ppid: shell ? 499 : 1, tty: null, startedAt: ps(T + 1_000), command: run };
    const all = [...(shell ? [{ pid: 499, ppid: 1, tty: null, startedAt: ps(T), command: shell }] : []), p];
    started.look(all, [{ pid: 500, sessionId: 'S', accountId: 'x', cwd: '/', name: null, where: 'other_app', headless: true }]);
    return started.callerOf(p, 'x')?.id;
  };
  const DAY = 86_400;

  it.each<[string, string | undefined, Parameters<typeof callerOf>]>([
    ['the whole command counts more than a part of it', 'A', [[REVIEW, 0], ['npm test', 5], wrapped(REVIEW)]],
    ['words of the shell around a command say nothing', undefined, [null, ['pwd', 5], wrapped(REVIEW)]],
    ['a part of the prompt says nothing', undefined, [null, ['npm test', 5], wrapped(REVIEW)]],
    ['a command of a day before is no command of this run', undefined, [null, [REVIEW, DAY], wrapped(REVIEW)]],
    ['of two that ran the same, the nearest one before', 'A', [[REVIEW, 1], [REVIEW, 600], wrapped(REVIEW)]],
    ['two at the same moment: nobody knows', undefined, [[REVIEW, 1], [REVIEW, 1], wrapped(REVIEW)]],
    ['the shell is gone, and the CLI is a part of the command', 'A', [[`cd /tmp && ${REVIEW} | tail -5`, 1], ['npm test', 1], null]],
    ['a script of the command runs it', 'A', [['cd tools && python3 review-all.py --fast', 1], null, 'python3 review-all.py --fast']],
  ])('%s', (_what, who, args) => expect(callerOf(...args)).toBe(who));

  it('a command that a chat starts after the kill was not cut by it', async () => {
    const call = (seq: number, command: string) => ({ seq, at: new Date(T).toISOString(), item: { type: 'tool_call', callId: `c${seq}`, name: 'Bash', input: { command }, subagentOf: null } });
    const lines: Record<string, ReturnType<typeof call>[]> = { A: [call(1, 'make a')], B: [call(1, 'make b')] };
    const started = new StartedChats({
      home: '/',
      store: { setting: () => undefined, putSetting() {}, lastSeq: (id: string) => lines[id]!.length, lastTranscriptEvents: (id: string) => lines[id] } as never,
      chat: (id) => ({ id, accountId: 'x' }) as never, chatWith: () => undefined, ownChat: () => undefined, canTalk: () => true, saveMessage() {},
    });
    started.readCuts([{ pid: 11, chatId: 'A', startedAt: ps(T) }, { pid: 12, chatId: 'B', startedAt: ps(T) }], () => false, (err) => expect.unreachable(String(err)));
    lines['B']!.push(call(2, 'make c'));
    await started.cutKnown;
    expect(started.cutCommands.map((c) => c.command)).toEqual(['make a', 'make b']);
  });

  it('a process of the user that got the number of an old CLI is not that CLI', () => {
    const lines: Record<string, unknown[]> = { A: [] };
    const started = new StartedChats({
      home: '/',
      store: { setting: () => undefined, putSetting() {}, lastTranscriptEvents: (id: string) => lines[id] } as never,
      chat: (id) => ({ id, accountId: 'x' }) as never, chatWith: () => undefined, ownChat: () => undefined, canTalk: () => true, saveMessage() {},
    });
    started.engineDied([{ pid: 812, chatId: 'A', startedAt: ps(T - 60_000) }]);
    const mine: Process = { pid: 900, ppid: 812, tty: 'ttys001', startedAt: ps(T + 5_000), command: 'claude' };
    started.look([{ pid: 812, ppid: 1, tty: 'ttys001', startedAt: ps(T), command: '-zsh' }, mine], [{ pid: 900, sessionId: 'S', accountId: 'x', cwd: '/', name: null, where: 'terminal', headless: false }]);
    expect(started.callerOf(mine, 'x')).toBeNull();
  });
});

describe('a chat that a command started, when the engine was killed', () => {
  const SESSION = 'aaaaaaaa-1111-4222-8333-444444444444';
  const PROMPT = 'Look at the "login" part';

  // An engine died while the chat Caller ran this command.
  const killedDuring = async (root: string, running: ChildProcess[], command: string) => {
    const home = path.join(root, 'home');
    const work = path.join(home, 'work');
    for (const dir of [work, path.join(home, '.claude/sessions')]) mkdirSync(dir, { recursive: true });
    const caller = spawn('sleep', ['60']);
    running.push(caller);
    h = await startHarness({ home, dataDir: path.join(root, 'first') });
    h.claude.pid = caller.pid!;
    await h.setup({ Caller: 'Claude Work' });
    h.scripts.set('Caller', async (_p, ctx) => {
      ctx.emit({ type: 'item', item: { type: 'tool_call', callId: 'c1', name: 'Bash', input: { command }, subagentOf: null } });
      return new Promise(() => {}); // until the engine dies
    });
    await h.cmd({ type: 'send', chatId: h.chat('Caller').id, text: 'go' });
    await h.waitFor(() => h.chat('Caller').step?.text.includes('-p'), 'the command runs');
    const store = new Store(h.dataDir);
    const left = await h.waitFor(() => (store.listProcesses().length ? store.listProcesses() : null), 'its process is kept');
    store.close();
    const dataDir = path.join(root, 'second');
    cpSync(h.dataDir, dataDir, { recursive: true }); // as a kill leaves it
    const callerId = h.chat('Caller').id;
    await h.close();
    return { home, work, dataDir, callerId, caller, left };
  };

  // found: before the CLI of its caller is gone, or only after it. Long after: the run ended before the next engine began.
  it.each([
    ['claude', 'before'],
    ['claude', 'after'],
    ['gemini', 'after'],
    ['claude', 'long after'],
  ])('is found under its caller, with its question and answer (%s, %s the end of its CLI)', async (provider, found) => {
    const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'orch-killed-')));
    made.push(root);
    const running: ChildProcess[] = []; // they stand in for the two CLIs
    const startOf = async (pid: number) => (await processStart(pid))!;
    try {
      const { home, work, dataDir, callerId, caller } = await killedDuring(root, running, `cd /tmp && ${provider === 'claude' ? 'claude' : 'agy'} -p '${PROMPT}' | tail -5`);
      const run = spawn('sleep', ['60']);
      running.push(run);

      // Its CLI is a child of the caller's, or of nobody any more.
      const launchd = { pid: 1, ppid: 0, tty: null, startedAt: 'x', command: '/sbin/launchd' };
      let processes: Process[] = [{ pid: caller.pid!, ppid: 1, tty: null, startedAt: await startOf(caller.pid!), command: 'claude' }].filter(() => found === 'before');
      const mine: Process = { pid: run.pid!, ppid: found === 'before' ? caller.pid! : 1, tty: null, startedAt: await startOf(run.pid!), command: `${provider === 'claude' ? 'claude' : 'agy'} -p ${PROMPT}` };
      processes.push(launchd, ...(found === 'long after' ? [] : [mine]));
      const at = () => new Date().toISOString();
      const claudeFile = path.join(home, '.claude/projects', encodeClaudeFolder(work), `${SESSION}.jsonl`);
      const agyFile = logOf(geminiBrainDir({ configDir: null }, home), SESSION);
      const write = (...lines: object[]) => {
        const file = provider === 'claude' ? claudeFile : agyFile;
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(''), { flag: 'a' });
      };
      if (provider === 'claude') {
        if (found !== 'long after') writeFileSync(path.join(home, '.claude/sessions', `${run.pid}.json`), JSON.stringify({ pid: run.pid, sessionId: SESSION, cwd: work, procStart: mine.startedAt, kind: 'interactive', entrypoint: 'sdk-cli', status: 'busy', updatedAt: Date.now() }));
        write({ type: 'user', uuid: 'u1', timestamp: at(), cwd: work, message: { role: 'user', content: PROMPT } });
      } else write({ step_index: 0, created_at: at(), status: 'DONE', type: 'USER_INPUT', content: PROMPT });
      const answers = () =>
        provider === 'claude'
          ? write({ type: 'assistant', uuid: 'a1', timestamp: at(), message: { model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'It is fine.' }] } })
          : write({ step_index: 1, created_at: at(), status: 'DONE', type: 'PLANNER_RESPONSE', content: 'It is fine.' });
      if (found === 'long after') answers();
      h = await startHarness({ home, dataDir, processes: () => processes, openElsewhereCheckMs: 20, followPollMs: 20 });
      if (provider === 'gemini') {
        const { describeSession, readTranscript, sessionFile } = createGeminiAdapter({ home, command: 'false' });
        const open = () => (processes.includes(mine) ? [{ pid: mine.pid, sessionId: SESSION, accountId: h.account('Gemini').id, cwd: work, name: null, where: 'other_app' as const, headless: true }] : []);
        Object.assign(h.gemini, { describeSession, readTranscript, sessionFile, openSessions: async () => open(), openElsewhereIds: async () => new Set(open().map((s) => s.sessionId)) });
      }
      const started = await h.waitFor(() => h.engine.snapshot().chats.find((c) => c.found === 'command'), 'the started chat');
      expect(started).toMatchObject({ parentId: callerId, projectId: h.chat('Caller').projectId, sessionId: SESSION });

      if (found !== 'long after') answers();
      await new Promise((r) => setTimeout(r, 200)); // some looks
      processes = [launchd];
      const between = () => h.engine.snapshot().messages.filter((m) => [m.from, m.to].includes(started.id)).map((m) => [m.from === callerId, m.kind, m.text]);
      await h.waitFor(() => between().length === 2, 'the exchange');
      expect(between()).toEqual([[true, 'ask', PROMPT], [false, 'answer', 'It is fine.']]);
    } finally {
      for (const p of running) p.kill('SIGKILL');
    }
  });

  describe('and that was over before the next one looked', () => {
    const launchd: Process = { pid: 1, ppid: 0, tty: null, startedAt: 'x', command: '/sbin/launchd' };
    const OWN = 'bbbbbbbb-1111-4222-8333-444444444444';
    const DAYS = 3 * 86_400_000;
    // A session of Claude that was used just now.
    const session = (home: string, work: string, id: string, prompt: string, age = 0) => {
      const file = path.join(home, '.claude/projects', encodeClaudeFolder(work), `${id}.jsonl`);
      mkdirSync(path.dirname(file), { recursive: true });
      const lines = [
        { type: 'user', uuid: `u-${id}`, timestamp: new Date(Date.now() - age).toISOString(), cwd: work, message: { role: 'user', content: prompt } },
        { type: 'assistant', uuid: `a-${id}`, timestamp: new Date().toISOString(), message: { model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'It is fine.' }] } },
      ];
      writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
    };
    const found = () => h.engine.snapshot().chats.filter((c) => c.found === 'command').map((c) => c.sessionId);
    const looks = () => new Promise((r) => setTimeout(r, 1_000));

    it.each([
      ['is older than the command, and the run left no session', false, DAYS],
      ['is older than the command, and the run goes on', true, DAYS],
      ['began after the command, and the run goes on', true, 0],
    ])('a chat of the user is no run of it: it %s', async (_what, alive, age) => {
      const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'orch-killed-')));
      made.push(root);
      const running: ChildProcess[] = [];
      try {
        const { home, work, dataDir } = await killedDuring(root, running, "claude -p 'Fix the bug, then run the tests'");
        session(home, work, OWN, 'run the tests', age);
        const processes = [launchd];
        if (alive) {
          const run = spawn('sleep', ['60']);
          running.push(run);
          const startedAt = (await processStart(run.pid!))!;
          session(home, work, SESSION, 'Fix the bug, then run the tests');
          writeFileSync(path.join(home, '.claude/sessions', `${run.pid}.json`), JSON.stringify({ pid: run.pid, sessionId: SESSION, cwd: work, procStart: startedAt, kind: 'interactive', entrypoint: 'sdk-cli', status: 'busy', updatedAt: Date.now() }));
          processes.push({ pid: run.pid!, ppid: 1, tty: null, startedAt, command: 'claude -p Fix the bug, then run the tests' });
        }
        h = await startHarness({ home, dataDir, processes: () => processes, openElsewhereCheckMs: 20, followPollMs: 20 });
        if (alive) await h.waitFor(() => found().includes(SESSION), 'the run');
        await looks();
        expect(found()).toEqual(alive ? [SESSION] : []);
      } finally {
        for (const p of running) p.kill('SIGKILL');
      }
    });

    it.each(['claude', 'agy'])('is looked for once, also when it has left the map and the app is killed again (%s)', async (cli) => {
      const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'orch-killed-')));
      made.push(root);
      const running: ChildProcess[] = [];
      const spies = [];
      try {
        const { home, work, dataDir, left } = await killedDuring(root, running, `${cli} -p '${PROMPT}'`);
        if (cli === 'claude') session(home, work, SESSION, PROMPT);
        else {
          const file = logOf(geminiBrainDir({ configDir: null }, home), SESSION);
          const at = new Date().toISOString();
          mkdirSync(path.dirname(file), { recursive: true });
          writeFileSync(file, [{ step_index: 0, created_at: at, status: 'DONE', type: 'USER_INPUT', content: PROMPT }, { step_index: 1, created_at: at, status: 'DONE', type: 'PLANNER_RESPONSE', content: 'It is fine.' }].map((l) => `${JSON.stringify(l)}\n`).join(''));
          const real = createGeminiAdapter({ home, command: 'false' });
          // The engine asks right after its start: so before there is one to change.
          spies.push(
            vi.spyOn(FakeAdapter.prototype, 'listExisting').mockImplementation(async (a) => [{ accountId: a.id, sessionId: SESSION, cwd: work, title: PROMPT, model: null, lastUsedAt: new Date().toISOString(), openElsewhere: false }]),
            vi.spyOn(FakeAdapter.prototype, 'sessionFile').mockImplementation((a, id, cwd) => real.sessionFile!(a, id, cwd)),
            vi.spyOn(FakeAdapter.prototype, 'readTranscript').mockImplementation((a, id) => real.readTranscript!(a, id, work)),
          );
        }
        const start = (dir: string) => startHarness({ home, dataDir: dir, processes: () => [launchd], openElsewhereCheckMs: 20, followPollMs: 20 });
        h = await start(dataDir);
        await h.waitFor(() => found().length, 'the run');

        const again = path.join(root, 'third');
        cpSync(dataDir, again, { recursive: true });
        await h.close();
        const store = new Store(again);
        for (const p of left) store.putProcess(p);
        for (const c of store.listChats()) if (c.found) store.putChat({ ...c, closedAt: new Date(Date.now() - 31 * 60_000).toISOString(), leftAt: new Date(Date.now() - 60_000).toISOString() });
        store.close();
        h = await start(again);
        await looks();
        expect(found()).toEqual([]);
      } finally {
        for (const x of spies) x.mockRestore();
        for (const p of running) p.kill('SIGKILL');
      }
    });
  });
});

describe('a message that came into a turn, when the engine was killed before that turn ended', () => {
  it('goes to the chat again with a word that it may have read it, stands once in its transcript, and gets its reply', async () => {
    h = await startHarness();
    await h.setup({ Worker: 'Claude Work', Teller: 'Claude Personal' });
    const next = gate();
    h.scripts.set('Worker', async (_p, ctx) => {
      await next.promise;
      ctx.emit({ type: 'item', item: { type: 'assistant_text', text: 'I read about the port' } });
      return new Promise(() => {}); // until the engine dies
    });
    h.scripts.set('Teller', async (p, ctx) => (p === 'go' ? (await ctx.call('tell', { chat: 'Worker', message: 'the port moved' })).text : 'read'));
    const workerId = h.chat('Worker').id;
    await h.cmd({ type: 'send', chatId: workerId, text: 'work' });
    await h.waitFor(() => h.chat('Worker').state === 'working', 'Worker works');
    await h.cmd({ type: 'send', chatId: h.chat('Teller').id, text: 'go' });
    await h.waitFor(() => h.proc('Worker').sentNow.length, 'it is in the turn');
    next.open();
    await h.waitFor(() => h.events.some((e) => e.type === 'transcript' && e.event.item.type === 'assistant_text'), 'it went on');
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'orch-killed-'));
    made.push(h.dataDir);
    cpSync(h.dataDir, dataDir, { recursive: true }); // as a kill leaves it
    await h.close(true);
    h = await startHarness({ dataDir });
    h.scripts.set('Worker', () => 'I know the port');
    h.scripts.set('Teller', () => 'read');
    await h.cmd({ type: 'send', chatId: workerId, text: 'go on' });

    const again = await h.waitFor(() => h.turns.find((t) => t.chat === 'Worker'), 'the next turn');
    expect(again.prompt).toMatch(/\[From the app\] You may have read this message already: .*\n\[From chat "Teller".*\n(?:For the user: .*\n)?the port moved/);
    const reply = await h.waitFor(() => h.turns.find((t) => t.chat === 'Teller'), 'the reply');
    expect(reply.prompt).toContain('I know the port');
    const texts = (await h.cmd<TranscriptEvent[]>({ type: 'get_transcript', chatId: workerId, afterSeq: 0 })).flatMap(({ item }) => (item.type === 'user_text' ? [item.text] : []));
    expect(texts.filter((t) => t.includes('the port moved'))).toHaveLength(1);
  });

  it('has no such word when only an agent of the chat went on after it', async () => {
    h = await startHarness();
    await h.setup({ Worker: 'Claude Work' });
    const chatId = h.chat('Worker').id;
    h.scripts.set('Worker', () => new Promise(() => {}));
    await h.cmd({ type: 'send', chatId, text: 'work' });
    await h.waitFor(() => h.chat('Worker').state === 'working', 'it works');
    await h.cmd({ type: 'send', chatId, text: 'the port moved' });
    await h.waitFor(() => h.proc('Worker').sentNow.length, 'it is in the turn');
    h.proc('Worker').emit({ type: 'item', item: { type: 'tool_call', callId: 's1', name: 'Bash', input: { command: 'ls' }, subagentOf: 'c1' } });
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'orch-killed-'));
    made.push(h.dataDir);
    cpSync(h.dataDir, dataDir, { recursive: true });
    await h.close(true);
    h = await startHarness({ dataDir });
    h.scripts.set('Worker', () => 'ok');
    await h.cmd({ type: 'send', chatId, text: 'go on' });
    expect((await h.waitFor(() => h.turns[0], 'the next turn')).prompt).toBe('the port moved\n\ngo on');
  });
});

describe('an ask that was on its way when a question came', () => {
  const userSaysYes = async (name: string) => {
    const request = await h.waitFor(() => h.chat(name).openRequests?.[0], `the request of ${name}`);
    await h.cmd({ type: 'answer_permission', chatId: h.chat(name).id, requestId: request.requestId, allow: true });
  };
  const answersTo = (text: string) => {
    const { messages } = h.engine.snapshot();
    const id = messages.find((m) => m.text === text)?.id;
    return messages.filter((m) => m.kind === 'answer' && m.replyTo === id).map((m) => m.text);
  };

  it('is no answer to it', async () => {
    h = await startHarness();
    await h.setup({ Worker: 'Claude Work', Middle: 'Claude Work', Boss: 'Claude Work' });
    // Their asks to Boss, which may do more, wait on their way for the user.
    for (const name of ['Worker', 'Middle']) await h.cmd({ type: 'set_permission_mode', chatId: h.chat(name).id, mode: 'manual' });
    h.scripts.set('Boss', async (p, ctx) => (p.includes('the plan?') ? (await ctx.call('ask', { chat: 'Worker', message: 'which month?' }), 'the plan') : 'ok'));
    h.scripts.set('Middle', async (p, ctx) => (p.includes('ask Boss') ? (await ctx.call('ask', { chat: 'Boss', message: 'the plan?' })).text : 'ok'));
    h.scripts.set('Worker', async (p, ctx) => {
      if (p !== 'go') return 'ok';
      const first = ctx.call('ask', { chat: 'Middle', message: 'ask Boss' });
      const second = ctx.call('ask', { chat: 'Boss', message: 'something else' });
      expect((await first).text).toContain('which month?');
      await userSaysYes('Worker');
      await second;
      return (await ctx.call('ask', { chat: 'Boss', message: 'May' })).text;
    });
    await h.cmd({ type: 'send', chatId: h.chat('Worker').id, text: 'go' });
    await userSaysYes('Middle');
    await h.waitFor(() => answersTo('which month?').length, 'the answer');
    expect(answersTo('which month?')).toEqual(['May']);
  });
});

describe('many chats that start at once', () => {
  it('read the records of the open sessions together, and one that asks later sees what is new', async () => {
    const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'orch-many-')));
    made.push(home);
    const dir = path.join(home, '.claude/sessions');
    mkdirSync(dir, { recursive: true });
    const record = (n: number) => writeFileSync(path.join(dir, `${n}.json`), JSON.stringify({ pid: process.pid, sessionId: `s${n}`, cwd: home }));
    const RECORDS = 30;
    for (let n = 0; n < RECORDS; n++) record(n);
    let open = 0;
    let most = 0;
    const { readFile } = promises;
    vi.spyOn(promises, 'readFile').mockImplementation((async (...args: Parameters<typeof readFile>) => {
      most = Math.max(most, ++open);
      return readFile(...args).finally(() => open--);
    }) as typeof readFile);
    try {
      const adapter = createClaudeAdapter({ command: process.execPath, home });
      const account = { id: 'a', provider: 'claude', configDir: null } as Account;
      const asks = Array.from({ length: 40 }, () => adapter.openElsewhereIds!(account, ['s1', 'new']));
      await vi.waitFor(() => expect(most).toBeGreaterThan(0));
      writeFileSync(path.join(dir, 'new.json'), JSON.stringify({ pid: process.pid, sessionId: 'new', cwd: home }));
      expect([...(await adapter.openElsewhereIds!(account, ['s1', 'new']))].sort()).toEqual(['new', 's1']);
      for (const ids of await Promise.all(asks)) expect(ids.has('s1')).toBe(true);
      expect(most).toBeLessThanOrEqual(RECORDS + 1);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('leave the engine free between two of them, also when a window asks for all their transcripts', async () => {
    h = await startHarness();
    const names = Array.from({ length: 12 }, (_, n) => `Worker ${n}`);
    await h.setup(Object.fromEntries(names.map((n) => [n, 'Claude Work'])));
    const ids = names.map((n) => h.chat(n).id);
    for (const chatId of ids) await h.cmd({ type: 'stop_chat', chatId });
    let round = 0;
    let counts = true;
    const next = () => (round++, counts && setImmediate(next));
    next();
    const rounds: Record<string, number[]> = { starts: [], requests: [] };
    const start = h.claude.start.bind(h.claude);
    vi.spyOn(h.claude, 'start').mockImplementation((o) => (rounds.starts!.push(round), start(o)));
    const handle = h.engine.handleCommand.bind(h.engine);
    vi.spyOn(h.engine, 'handleCommand').mockImplementation((...args) => (rounds.requests!.push(round), handle(...args)));
    const server = await startServer({ engine: h.engine, token: 't', allowedOrigins: [], log: () => {} });
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/?token=t`);
    try {
      await new Promise((resolve) => ws.once('open', resolve));
      for (const chatId of ids) ws.send(JSON.stringify({ id: chatId, type: 'get_transcript', chatId, afterSeq: 0 }));
      await h.waitFor(() => rounds.requests!.length === ids.length, 'the requests');
      await Promise.all(ids.map((chatId) => h.cmd({ type: 'send', chatId, text: 'go' })));
      await h.waitFor(() => rounds.starts!.length === ids.length, 'the starts');
      expect(new Set(rounds.requests!.slice(0, ids.length)).size).toBe(ids.length);
      expect(new Set(rounds.starts).size).toBe(ids.length);
    } finally {
      counts = false;
      ws.terminate();
      await server.close();
      vi.restoreAllMocks();
    }
  });

  it('says what to do when the Mac cannot start one more program', async () => {
    h = await startHarness();
    await h.setup({ Worker: 'Claude Work' });
    const chatId = h.chat('Worker').id;
    await h.cmd({ type: 'stop_chat', chatId });
    const start = vi.spyOn(h.claude, 'start').mockRejectedValueOnce(Object.assign(new Error('spawn EBADF'), { code: 'EBADF', syscall: 'spawn' }));
    await h.cmd({ type: 'send', chatId, text: 'go on' });
    await h.waitFor(() => h.chat('Worker').state === 'crashed', 'the failed start');
    const events = await h.cmd<TranscriptEvent[]>({ type: 'get_transcript', chatId, afterSeq: 0 });
    expect(events.at(-1)!.item).toMatchObject({ type: 'error', text: 'Could not start: the Mac could not start one more program just now (spawn EBADF). Write to it to try again: what waits for it is kept and goes with your message.' });
    start.mockRestore();
    await h.cmd({ type: 'send', chatId, text: 'now' });
    expect((await h.waitFor(() => h.turns.find((t) => t.chat === 'Worker'), 'the next turn')).prompt).toBe('go on\n\nnow');
  });
});

describe('the agents of an agy chat that have ended', () => {
  it('keep no file open, and one that is woken shows again', () => {
    const brain = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'orch-ended-')));
    made.push(brain);
    const items: TranscriptItem[] = [];
    let signs = 0;
    const agents = new GeminiAgents(brain, 'orchestrator', (item) => items.push(item), () => {}, () => signs++);
    const log = (id: string, line: object) => {
      mkdirSync(path.dirname(logOf(brain, id)), { recursive: true });
      appendFileSync(logOf(brain, id), `${JSON.stringify({ status: 'DONE', created_at: new Date().toISOString(), ...line })}\n`);
    };
    const files = () => readdirSync('/dev/fd').length;
    const before = files();
    const ids = Array.from({ length: 50 }, (_, n) => `agent-${n}`);
    for (const id of ids) {
      log(id, { type: 'USER_INPUT', content: 'look' });
      agents.started('chat', { callId: id, name: 'invoke_subagent', args: { Role: id } } as never, JSON.stringify({ conversationId: id }));
      log(id, { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'send_message', args: { Recipient: 'chat', Message: 'found' } }] });
      log(id, { type: 'GENERIC', content: 'Message sent.' });
      log(id, { type: 'PLANNER_RESPONSE', content: 'found' });
    }
    try {
      agents.look();
      expect(items.filter((i) => i.type === 'subagent' && i.status === 'done')).toHaveLength(ids.length);
      expect(files() - before).toBeLessThan(5);

      const until = signs;
      agents.look();
      expect(signs).toBe(until); // none wrote
      log(ids[0]!, { type: 'USER_INPUT', content: 'once more' });
      agents.look();
      expect(signs).toBe(until + 1);
      expect(items.at(-1)).toMatchObject({ type: 'subagent', status: 'started', callId: ids[0] });

      // Only agy's file about it says that it was killed.
      const about = path.join(brain, 'chat/.system_generated/subagents');
      mkdirSync(about, { recursive: true });
      for (const [state, status] of [['ALIVE', 'started'], ['KILLED', 'failed']]) {
        writeFileSync(path.join(about, `${ids[0]}.json`), JSON.stringify({ conversationId: ids[0], state: `SUBAGENT_STATE_${state}` }));
        agents.look();
        expect(items.at(-1)).toMatchObject({ type: 'subagent', status, callId: ids[0] });
      }
    } finally {
      agents.close();
    }
  });
});

describe('what the agents of a chat outside the app bring back', () => {
  let dir: string;
  let store: Store;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'orch-packed-'));
    store = new Store(dir);
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is packed after the transaction when there is much of it, and nothing of it changes', async () => {
    const texts = Array.from({ length: 300 }, (_, n) => Array.from({ length: 3_000 }, (_, i) => ((i * 7919 + n * 104_729) % 99_991).toString(36)).join(' '));
    store.atomic(() => texts.forEach((text, n) => store.appendTranscript('c', new Date().toISOString(), { type: 'tool_result', callId: `t${n}`, ok: true, text })));
    const unpacked = () => Number((store.db.prepare("SELECT count(*) AS n FROM transcript WHERE json_extract(item, '$.z') IS NULL").get() as { n: number }).n);
    expect(unpacked()).toBeGreaterThan(200);
    await vi.waitFor(() => expect(unpacked()).toBe(0), 20_000);
    expect(store.transcriptAfter('c', 0).map(({ item }) => item.type === 'tool_result' && item.text)).toEqual(texts);
  });

  it('is read once, also when an older version of the app ran in between', () => {
    const cursor = { file: '/x', dev: 1, ino: 1, offset: 5, seenKeys: [], lastAt: '2026-12-22T10:00:00.000Z', inTurn: false, step: null };
    saveFollowCursor(store, 'c', { ...cursor, agents: { a: 10, b: 20 } });
    const older = () => JSON.parse(store.setting('follow:c')!) as { agents: Record<string, number> }; // it knows only this place
    expect(older().agents).toEqual({ a: 10, b: 20 });
    store.putSetting('follow:c', JSON.stringify({ ...older(), agents: { a: 50, b: 20, c: 5 } }));
    expect(loadFollowCursor(store, 'c')?.agents).toEqual({ a: 50, b: 20, c: 5 });
  });
});
