// The chats that are open outside the app show by themselves (src/engine/finder.ts): fake session records and files in a
// temporary home, read by the real Claude adapter, and a list of processes that is given, not asked.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeClaudeFolder } from '../../src/engine/adapters/claude-common.js';
import { createClaudeAdapter } from '../../src/engine/adapters/claude.js';
import { claudeRunningSessions } from '../../src/engine/adapters/claude-history.js';
import { listProcesses, processStart, type Process } from '../../src/engine/adapters/common.js';
import { geminiBrainDir } from '../../src/engine/adapters/gemini-common.js';
import { logOf } from '../../src/engine/adapters/gemini-log.js';
import { createGeminiAdapter } from '../../src/engine/adapters/gemini.js';
import type { OpenSession } from '../../src/engine/adapters/types.js';
import { doorPath, type FromCompanion } from '../../src/shared/orch.js';
import type { Account, EngineEvent, ChatSearch, ExistingChat, RepoEntry, TakenOver, Trail, TranscriptEvent } from '../../src/shared/protocol.js';
import { endedAsking, planNow, planSays } from '../../src/shared/says.js';
import { openDoor } from '../../src/engine/door.js';
import { ChatFinder, type FinderDeps } from '../../src/engine/finder.js';
import { emptyRuleSet } from '../../src/engine/rules.js';
import { Store } from '../../src/engine/store.js';
import { ACCOUNTS, WITH_OLLAMA, git, startHarness, type Harness, type ToolReply } from './harness.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
let h: Harness;
let home: string;
let clock: number;
let processes: Process[];
const running: ChildProcess[] = [];

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-finder-')));
  clock = Date.now();
  processes = [{ pid: 1, ppid: 0, tty: null, startedAt: 'x', command: '/sbin/launchd' }];
  // Both accounts share one folder of records, as the user's do.
  fs.mkdirSync(path.join(home, '.claude/sessions'), { recursive: true });
  fs.mkdirSync(path.join(home, '.claude-personal'), { recursive: true });
  fs.symlinkSync(path.join(home, '.claude/sessions'), path.join(home, '.claude-personal/sessions'));
});
afterEach(async () => {
  await h?.close();
  for (const p of running.splice(0)) p.kill('SIGKILL');
  fs.rmSync(home, { recursive: true, force: true });
});

const start = async (more: Parameters<typeof startHarness>[0] = {}) => {
  const accounts = ACCOUNTS.map((a) => (a.name === 'Claude Personal' ? { ...a, configDir: path.join(home, '.claude-personal') } : a));
  h = await startHarness({ home, dataDir: path.join(home, 'data'), accounts, processes: () => processes, openElsewhereCheckMs: 20, followPollMs: 20, now: () => clock, ...more });
};
const folder = (name: string) => {
  fs.mkdirSync(path.join(home, name), { recursive: true });
  return path.join(home, name);
};
const repo = (name: string) => {
  const dir = folder(name);
  git(dir, 'init', '--quiet', '-b', 'main');
  git(dir, 'commit', '--quiet', '--allow-empty', '-m', 'first');
  return dir;
};
const fileOf = (sid: string, cwd: string, root = '.claude') => path.join(home, root, 'projects', encodeClaudeFolder(cwd), `${sid}.jsonl`);
const write = (file: string, ...lines: Record<string, unknown>[]) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, lines.map((l) => JSON.stringify({ timestamp: new Date().toISOString(), ...l }) + '\n').join(''));
};
const said = (cwd: string, uuid: string, content: unknown) => ({ type: 'user', uuid, cwd, message: { role: 'user', content } });
const answered = (uuid: string, text: string) => ({ type: 'assistant', uuid, message: { model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text }] } });
const session = (sid: string, cwd: string, title: string, root?: string) => write(fileOf(sid, cwd, root), said(cwd, `${sid}-1`, title), answered(`${sid}-2`, 'Done.'), { type: 'system', uuid: `${sid}-3`, subtype: 'turn_duration', durationMs: 5 });

// A process that stands in for a CLI in a terminal, with the record it keeps of its session.
async function open(sid: string, cwd: string, args = '', record: Record<string, unknown> = {}) {
  const child = spawn('sleep', ['60'], { stdio: 'ignore' });
  running.push(child);
  const pid = child.pid!;
  const startedAt = (await processStart(pid))!;
  const file = path.join(home, '.claude/sessions', `${pid}.json`);
  const says = (r: Record<string, unknown>) => fs.writeFileSync(file, JSON.stringify({ pid, cwd, procStart: startedAt, kind: 'interactive', entrypoint: 'cli', status: 'idle', updatedAt: Date.now(), ...record, ...r }));
  says({ sessionId: sid });
  processes.push({ pid, ppid: 1, tty: 'ttys001', startedAt, command: `claude ${args}`.trim() });
  return {
    pid,
    goTo: (next: string, more = {}) => says({ sessionId: next, ...more }),
    close: () => {
      processes = processes.filter((p) => p.pid !== pid);
      fs.rmSync(file, { force: true });
      child.kill('SIGKILL');
    },
  };
}
const chats = () => h.chats();
const projectOf = (name: string) => h.engine.snapshot().projects.find((p) => p.id === h.chat(name)?.projectId);
// The app looks at least twice from beginning to end, also at the files that it follows.
const looks = async () => {
  await claudeRunningSessions({ configDir: null } as Account, home, new Set(), new Set()); // reads the records now: the app's looks share a read for half a second
  const [from, since] = [h.listings.asked, Date.now()];
  await new Promise((r) => setTimeout(r, 100));
  await h.waitFor(() => h.listings.asked >= from + 4 || (h.listings.asked === from && Date.now() - since > 250), 'some looks'); // none when open chats do not show
};
// Also at a session that had no place in the app before.
const newLooks = () => ((clock += 31_000), looks());
const lines = async (name: string) => (await h.cmd<TranscriptEvent[]>({ type: 'get_transcript', chatId: h.chat(name).id, afterSeq: 0 })).flatMap(({ item }) => ('text' in item ? [item.text] : []));

const until = async (done: () => Promise<boolean>, what: string) => {
  for (const end = Date.now() + 45_000; !(await done()); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw new Error(`waited for ${what}`);
};

it('reads the list of all processes again only when a CLI has started, and sees at once who ended', async () => {
  const dir = repo('app');
  session('s-1', dir, 'First');
  session('s-2', dir, 'Second');
  await open('s-1', dir);
  const first = running.at(-1)!;
  await start();
  await h.waitFor(() => h.chat('First'), 'the first');
  await looks();
  const before = h.listings.n;
  await looks();
  expect(h.listings.n).toBe(before);

  first.kill('SIGKILL'); // its record stays
  await h.waitFor(() => h.chat('First').closedAt, 'its end');
  expect(h.listings.n).toBe(before);
  await open('s-2', dir);
  await h.waitFor(() => h.chat('Second'), 'the second');
  expect(h.listings.n).toBe(before + 1);
});

it('says that it still reads the open chats until its first look is over, and not for ever when that does not end', async () => {
  const dir = repo('app');
  session('s-1', dir, 'First');
  await open('s-1', dir);
  await start();
  await h.waitFor(() => !h.engine.snapshot().readsOpenChats, 'the first look');
  expect(h.chat('First')).toBeDefined();

  const { deps } = (h.engine as unknown as { finder: { deps: FinderDeps } }).finder;
  vi.useFakeTimers();
  try {
    const finder = new ChatFinder({ ...deps, processes: () => new Promise(() => {}) });
    const over = finder.start();
    expect(finder.reads).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    await over;
    expect(finder.reads).toBe(false);
    finder.shutdown();
  } finally {
    vi.useRealTimers();
  }
});

it('shows the chats that wrote last first when it starts, and says when it has read them all', async () => {
  const dir = repo('app');
  for (const [i, name] of ['Old', 'Newest', 'Older', 'New'].entries()) {
    session(`s-${i}`, dir, name);
    const wrote = new Date(Date.now() - { Newest: 1, New: 2, Old: 3, Older: 4 }[name]! * MINUTE);
    fs.utimesSync(fileOf(`s-${i}`, dir), wrote, wrote);
    await open(`s-${i}`, dir);
  }
  await start();
  await h.waitFor(() => !h.engine.snapshot().readsOpenChats, 'the first look');
  expect(chats().map((c) => c.name)).toEqual(['Newest', 'New', 'Old', 'Older']);
});

it('shows what is open in terminals by itself, on its account and in the place of its folder, and follows it', async () => {
  const mine = repo('code/mine');
  const other = repo('code/other');
  git(other, 'worktree', 'add', '--quiet', '-b', 'side', path.join(home, 'code/other-side'));
  const notes = folder('notes');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-finder-'));
  session('s-mine', mine, 'Fix the login', '.claude-personal');
  session('s-side', path.join(home, 'code/other-side'), 'Side work');
  write(fileOf('s-notes', notes), said(notes, 'c1', 'Plan the week'), { ...answered('c2', 'Done.'), message: { ...answered('c2', 'Done.').message, model: 'claude-sonnet-5-5', usage: { input_tokens: 300, output_tokens: 200 } } });
  session('s-print', mine, 'Printed');
  session('s-sdk', mine, 'Driven');
  session('s-temp', temp, 'Scratch');
  await open('s-mine', mine, '--resume s-mine');
  await open('s-side', path.join(home, 'code/other-side'), '', { entrypoint: 'claude-desktop' });
  processes.at(-1)!.tty = null;
  await open('s-notes', notes);
  await open('s-print', mine, '--model opus -p "Fix it"');
  await open('s-sdk', mine, '', { entrypoint: 'sdk-ts' });
  await open('s-temp', temp);
  // Ended since the list of processes was read, as a CLI of the app may have.
  session('s-ended', mine, 'Ended');
  await open('s-ended', mine);
  const last = running.at(-1)!;
  await new Promise((r) => (last.once('exit', r), last.kill('SIGKILL')));
  await start();
  const { id: mineId } = await h.cmd<{ id: string }>({ type: 'create_project', name: 'Mine', repoPath: mine, baseBranch: 'main' });
  await h.waitFor(() => chats().length === 3, 'three chats');
  await looks();
  fs.rmSync(temp, { recursive: true });

  expect(chats().map((c) => c.name).sort()).toEqual(['Fix the login', 'Plan the week', 'Side work']);
  expect(h.chat('Fix the login')).toMatchObject({ projectId: mineId, accountId: h.account('Claude Personal').id, model: 'claude-opus-5-5', found: 'terminal', openElsewhere: true, state: 'idle', unread: false });
  expect(projectOf('Fix the login')!.found).toBeFalsy(); // the user added the folder while the app showed it
  expect(h.chat('Side work')).toMatchObject({ found: 'claude_app', accountId: h.account('Claude Work').id });
  expect(projectOf('Side work')).toMatchObject({ found: true, name: 'other', repoPath: other, baseBranch: 'main' });
  expect(projectOf('Plan the week')).toMatchObject({ found: true, name: 'notes', repoPath: notes });
  expect(await lines('Fix the login')).toEqual(['Fix the login', 'Done.']);
  // How full it is: the file has the model's full name, the account's list a short one.
  expect(h.chat('Plan the week')).toMatchObject({ model: 'claude-sonnet-5-5', contextTokens: 500, contextWindow: 1000 });

  write(fileOf('s-mine', mine, '.claude-personal'), said(mine, 'n1', 'And the logout'), { type: 'assistant', uuid: 'n2', message: { model: 'claude-haiku-5-5', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: 'a.ts', old_string: 'a', new_string: 'b' } }] } });
  await h.waitFor(() => h.chat('Fix the login').step?.text === 'Editing a.ts', 'what it does now');
  expect(h.chat('Fix the login')).toMatchObject({ state: 'working', model: 'claude-haiku-5-5', unread: false });
  // A line the app cannot read: a note in the chat, no notification.
  fs.appendFileSync(fileOf('s-mine', mine, '.claude-personal'), '{"type":"assist\n');
  await until(async () => (await lines('Fix the login')).some((l) => l?.includes('could not read part')), 'the note');
  expect(h.events.filter((e) => e.type === 'notify')).toEqual([]);
  expect([...h.claude.started, ...h.turns]).toEqual([]);

  // Only a view: no message, no setting, no task in a project that is not the user's.
  const chatId = h.chat('Side work').id;
  await expect(h.cmd({ type: 'send', chatId, text: 'hi' })).rejects.toThrow('is open in the Claude app. This app only shows it');
  await expect(h.cmd({ type: 'start_fresh_chat', chatId })).rejects.toThrow('This app only shows it');
  await expect(h.cmd({ type: 'create_task', projectId: h.chat('Side work').projectId, name: 'x' })).rejects.toThrow('Add its folder as a project first');
});

it('counts a chat in the worktree of a task to that task, not as its coder, and lets it go on when the task ends', async () => {
  await start();
  const { projectId, taskId } = await h.setup({}, { task: true });
  const tree = h.engine.snapshot().tasks[0]!.worktreePath!;
  const sub = path.join(tree, 'sub');
  fs.mkdirSync(sub);
  session('s-task', sub, 'Look around');
  const cli = await open('s-task', sub);
  await h.waitFor(() => h.chat('Look around'), 'the chat');
  expect(h.chat('Look around')).toMatchObject({ taskId, isCoder: false });
  expect(h.engine.snapshot().tasks[0]!.coderChatId).toBeNull();
  await until(async () => (await lines('Look around')).length > 0, 'its lines');
  // Not under its hands: while it works there, the worktree stays.
  write(fileOf('s-task', sub), said(sub, 'n1', 'Write it down'), { type: 'assistant', uuid: 'n2', message: { model: 'claude-haiku-5-5', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Write', input: { file_path: `${tree}/a.md`, content: 'x' } }] } });
  await h.waitFor(() => h.chat('Look around').state === 'working', 'it works');
  expect(await h.cmd({ type: 'finish_task', taskId: taskId! })).toMatchObject({ removed: false, blockers: [{ text: '"Look around" works in it in a terminal window' }] });
  expect([fs.existsSync(tree), h.engine.snapshot().tasks[0]!.status, h.chat('Look around').taskId]).toEqual([true, 'open', taskId]);
  write(fileOf('s-task', sub), { type: 'user', uuid: 'n3', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } }, answered('n4', 'Done.'), { type: 'system', uuid: 'n5', subtype: 'turn_duration', durationMs: 5 });
  await h.waitFor(() => h.chat('Look around').state === 'idle', 'it rests');
  clock = Date.now();
  // Nor when the task was closed with its worktree kept, and the chat is in no task any more.
  await h.cmd({ type: 'finish_task', taskId: taskId!, anyway: true });
  write(fileOf('s-task', sub), said(sub, 'n6', 'Go on'), { type: 'assistant', uuid: 'n7', message: { model: 'claude-haiku-5-5', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't2', name: 'Write', input: { file_path: `${tree}/a.md`, content: 'x' } }] } });
  await h.waitFor(() => h.chat('Look around').state === 'working', 'it works again');
  expect(await h.cmd({ type: 'finish_task', taskId: taskId! })).toMatchObject({ removed: false, blockers: [{ text: '"Look around" works in it in a terminal window' }] });
  write(fileOf('s-task', sub), { type: 'user', uuid: 'n8', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: 'ok' }] } }, answered('n9', 'Done.'), { type: 'system', uuid: 'n10', subtype: 'turn_duration', durationMs: 5 });
  await h.waitFor(() => h.chat('Look around').state === 'idle', 'it rests again');
  clock = Date.now();
  await h.cmd({ type: 'finish_task', taskId: taskId! });
  expect(h.chat('Look around')).toMatchObject({ taskId: null, state: 'idle', openElsewhere: true });
  // What it did for the task stays part of that.
  const trail = await h.cmd<Trail>({ type: 'get_trail', of: { taskId: taskId! } });
  expect(trail.steps.flatMap((s) => (s.kind === 'order' ? [s.text] : []))).toEqual(['Look around', 'Write it down']);
  expect(trail.notes).toEqual(['What "Look around" did outside this branch, before or after it, is not here.']);
  // Its folder is gone, and the terminal goes on in it with /clear.
  expect(fs.existsSync(tree)).toBe(false);
  session('s-task-2', tree, 'And again');
  cli.goTo('s-task-2');
  await h.waitFor(() => h.chat('And again'), 'the next one');
  expect(h.chat('And again').projectId).toBe(projectId);
  expect(h.engine.snapshot().projects).toHaveLength(1);
});

it('counts for a task only what a session did since it came into it, and leaves the task before it what it did there', async () => {
  const dir = repo('code/app');
  const old = (uuid: string, content: unknown, type = 'assistant') => ({ type, uuid, cwd: dir, timestamp: new Date(clock - 10 * DAY).toISOString(), message: { role: type, model: 'claude-opus-5-5', content } });
  const test = (n: string) => [old(`${n}u`, [{ type: 'tool_use', id: n, name: 'Bash', input: { command: 'npm test' } }]), old(`${n}r`, [{ type: 'tool_result', tool_use_id: n, content: '      Tests  9 passed (9)' }], 'user')];
  write(fileOf('s-1', dir), old('1', 'Fix the invoices', 'user'), ...test('t1'), answered('3', 'Done.'));
  await start();
  const { id: projectId } = await h.cmd<{ id: string }>({ type: 'create_project', name: 'App', repoPath: dir, baseBranch: 'main' });
  const task = async (name: string) => (await h.cmd<{ id: string }>({ type: 'create_task', projectId, name })).id;
  const [first, second] = [await task('first'), await task('second')];
  const trail = async (taskId: string) => {
    const { steps, notes, summary } = await h.cmd<Trail>({ type: 'get_trail', of: { taskId } });
    return { orders: steps.filter((s) => s.kind === 'order').map((s) => s.text), checks: summary.checks.length, notes };
  };
  const accountId = h.account('Claude Work').id;
  const { id: chatId, name } = await h.cmd<{ id: string; name: string }>({ type: 'continue_chat', accountId, sessionId: 's-1', projectId, taskId: first });
  const outside = [expect.stringContaining('outside this branch')];
  expect(await trail(first)).toEqual({ orders: [], checks: 0, notes: outside });

  clock += MINUTE;
  h.claude.skipForkFile = true; // the script writes what the CLI would, and before its turn is over: what comes later is from outside
  h.scripts.set(name, (_p, { cwd }) => (session(h.chat(name).sessionId!, cwd, 'Pay them'), 'Paid'));
  await h.cmd({ type: 'send', chatId, text: 'Pay them' });
  await h.waitFor(() => h.turns.some((t) => t.result === 'Paid') && h.chat(name).state !== 'working', 'the turn');
  clock += MINUTE;
  const { sessionId } = h.chat(name);
  await h.cmd({ type: 'remove_chat', chatId });
  clock += MINUTE;
  expect(await h.cmd({ type: 'continue_chat', accountId, sessionId: sessionId!, projectId, taskId: second })).toMatchObject({ id: chatId, taskId: second });
  expect(await trail(first)).toEqual({ orders: ['Pay them'], checks: 0, notes: outside });
  expect(await trail(second)).toEqual({ orders: [], checks: 0, notes: outside });
  expect(h.engine.snapshot().tasks.find((t) => t.id === first)!.log.at(-1)!.text).toContain(`went on without this branch: "${name}"`);
});

it('keeps the worktree of a closed task while a chat in no task, continued in the app, works in it', async () => {
  await start();
  const { taskId } = await h.setup({}, { task: true });
  const tree = h.engine.snapshot().tasks[0]!.worktreePath!;
  session('s-task', tree, 'Look around');
  const cli = await open('s-task', tree);
  await h.waitFor(() => h.chat('Look around'), 'the chat');
  await h.cmd({ type: 'finish_task', taskId: taskId!, anyway: true });
  cli.close();
  await h.waitFor(() => !h.chat('Look around').openElsewhere, 'closed there');
  let done: (() => void) | null = null;
  h.scripts.set('Look around', () => new Promise<string>((r) => (done = () => r('done'))));
  const chatId = h.chat('Look around').id;
  await h.cmd({ type: 'take_over_chat', chatId });
  await h.cmd({ type: 'send', chatId, text: 'go on' });
  await h.waitFor(() => !!done && h.chat('Look around').state === 'working', 'it works in the app');
  expect(await h.cmd({ type: 'finish_task', taskId: taskId! })).toMatchObject({ removed: false, blockers: [{ text: '"Look around" works in it in this app' }] });
  expect(fs.existsSync(tree)).toBe(true);
  done!();
});

it('keeps a closed chat for 30 minutes, brings the same one back when it is opened again, and drops its copy after 14 days', async () => {
  const dir = repo('code/app');
  session('s-1', dir, 'Fix the login');
  await start();
  const first = await open('s-1', dir);
  await h.waitFor(() => h.chat('Fix the login'), 'the chat');
  const { id, projectId } = h.chat('Fix the login');
  first.close();
  await h.waitFor(() => h.chat('Fix the login').closedAt, 'closed');
  clock += 29 * MINUTE;
  await looks();
  expect(h.chat('Fix the login')).toMatchObject({ openElsewhere: false, state: 'idle' });

  const again = await open('s-1', dir);
  await h.waitFor(() => !h.chat('Fix the login').closedAt, 'open again');
  again.close();
  await h.waitFor(() => h.chat('Fix the login').closedAt, 'closed again');
  clock += 31 * MINUTE;
  await h.waitFor(() => !chats().length, 'off the map');
  expect((await h.cmd<ChatSearch>({ type: 'search_chats', text: '"done."' })).chats).toMatchObject([{ places: [{ text: 'Done.' }] }]); // its lines are still found
  expect(h.engine.snapshot().projects).toEqual([]);
  expect(h.engine.snapshot().removedChats).toMatchObject([{ id, name: 'Fix the login' }]);

  // Also after a restart, with what was written meanwhile, once.
  await h.close(true);
  write(fileOf('s-1', dir), said(dir, 'n1', 'And the logout'));
  await start();
  expect(chats()).toEqual([]);
  const third = await open('s-1', dir);
  await h.waitFor(() => h.chat('Fix the login'), 'back');
  expect(h.chat('Fix the login')).toMatchObject({ id, projectId });
  await h.waitFor(() => h.chat('Fix the login').state === 'working', 'caught up');
  expect(await lines('Fix the login')).toEqual(['Fix the login', 'Done.', 'And the logout']);

  third.close();
  await h.waitFor(() => h.chat('Fix the login').closedAt, 'closed for good');
  clock += 13 * DAY;
  await h.waitFor(() => !chats().length, 'off the map again');
  await looks();
  expect(h.engine.snapshot().removedChats).toHaveLength(1);
  // While the switch is off nothing is deleted, and once it is on again the 14 days begin anew.
  for (const [on, days] of [[false, 15], [true, 13]] as const) {
    await h.cmd({ type: 'set_show_open_chats', on });
    await looks();
    clock += days * DAY;
    await looks();
    expect(h.engine.snapshot().removedChats).toHaveLength(1);
  }
  clock += 2 * DAY;
  // Not where the company's rules keep the record: only once they are gone, at a later start.
  fs.writeFileSync(path.join(h.dataDir, 'policy.json'), '{ "version": 1, "keepRecord": true }');
  await h.close(true);
  await start();
  await looks();
  expect(h.engine.snapshot().removedChats).toHaveLength(1);
  fs.rmSync(path.join(h.dataDir, 'policy.json'));
  await h.close(true);
  await start();
  await h.waitFor(() => !h.engine.snapshot().removedChats.length, 'the copy dropped');
  expect(fs.existsSync(fileOf('s-1', dir))).toBe(true);
});

it('lets the chat of a terminal go at once when that goes on with another session', async () => {
  const dir = repo('code/app');
  session('s-1', dir, 'Fix the login');
  await start();
  const cli = await open('s-1', dir);
  await h.waitFor(() => h.chat('Fix the login'), 'the chat');
  cli.goTo('s-2', { name: 'app-7f' }); // /clear: it has no file yet
  await h.waitFor(() => !chats().length, 'gone at once');
  // With only the command in its file it has no title but the name its CLI gave it.
  write(fileOf('s-2', dir), said(dir, 'c1', '<command-name>/clear</command-name>'));
  await h.waitFor(() => h.chat('app-7f'), 'the new one');
  const { id } = h.chat('app-7f');
  // A title that is only the cut beginning of the message, as the Claude app writes one, is none of its own.
  write(fileOf('s-2', dir), said(dir, 'c2', 'Write the docs'), { type: 'custom-title', customTitle: 'Write the d...' });
  await h.waitFor(() => h.chat('Write the docs'), 'its title');
  // Its own title, once it has one, says more than the first message. A later one changes nothing: chats know it by its name.
  write(fileOf('s-2', dir), said(dir, 'c3', 'And the tests'), { type: 'ai-title', aiTitle: 'Docs and tests' });
  clock += 2 * MINUTE;
  await h.waitFor(() => h.chat('Docs and tests'), 'its own title');
  write(fileOf('s-2', dir), { type: 'custom-title', customTitle: 'Another' });
  clock += 2 * MINUTE;
  await looks();
  expect(chats()).toMatchObject([{ id, name: 'Docs and tests' }]);
});

it('gives chats from an earlier version the better name too, but not those that the user named', async () => {
  const dir = repo('code/app');
  const order = `${home}/code/app/docs/plan-for-the-new-search.md read this and say what is missing`;
  const start4 = '/Users/alice/Desktop/my-flockwork/.local/handoff/START.md dosyasını oku ve aynen uygula. Bu turda hiçbir şeyi değiştirme.';
  const start5 = 'Order S4. Start 3 subagents side by side in one step, each of them reads one file.';
  // What the app made of each.
  const old = [order.slice(0, 60), `${order.slice(0, 60)} (2)`, 'Order S4', '/Users/alice/Desktop/my-flockwork/.local/handoff/START.md d.', 'Order S4. Start 3 subagents side by side in one step, each o'];
  for (const [i, message] of [order, order, start5, start4, start5].entries()) session(`s-${i + 1}`, dir, message);
  write(fileOf('s-2', dir), { type: 'ai-title', aiTitle: 'Gaps in the search plan' });
  write(fileOf('s-4', dir), { type: 'custom-title', customTitle: '/Users/alice/Desktop/my-flockwork/.local/handoff/START.md d...' });
  await start();
  const { id: projectId } = await h.cmd<{ id: string }>({ type: 'create_project', name: 'App', repoPath: dir, baseBranch: 'main' });
  const accountId = h.account('Claude Work').id;
  await open('s-1', dir);
  await h.waitFor(() => chats().length === 1, 'the chat');
  const { imported } = await h.cmd<{ imported: { id: string }[] }>({ type: 'import_chats', projectId, taskId: null, items: [{ accountId, sessionId: 's-2' }, { accountId, sessionId: 's-3', name: 'Order S4' }, { accountId, sessionId: 's-4' }, { accountId, sessionId: 's-5' }] });
  const ids = [chats().find((c) => c.sessionId === 's-1')!.id, ...imported.map((c) => c.id)];
  const names = () => ids.map((id) => chats().find((c) => c.id === id)!.name);
  const better = [
    'read this and say what is missing',
    'Gaps in the search plan',
    'Order S4',
    'dosyasını oku ve aynen uygula. Bu turda hiçbir şeyi…',
    'Order S4. Start 3 subagents side by side in one step, each…',
  ];
  expect(names()).toEqual(better);
  const { dataDir } = h;
  await h.close(true);
  const store = new Store(dataDir);
  store.putSetting('betterNames', '');
  for (const c of store.listChats()) store.putChat({ ...c, name: old[ids.indexOf(c.id)]! });
  store.close();
  await start();
  await h.waitFor(() => names().every((n, i) => n === better[i]), 'the better names');
});

// What Claude Code keeps of an agent: a file about it, which it replaces as a whole, and the agent's own transcript.
const agentOf = (sid: string, cwd: string, id: string, about: Record<string, unknown>, folder = '') => {
  const base = path.join(fileOf(sid, cwd).replace(/\.jsonl$/, ''), 'subagents', folder, `agent-${id}`);
  const is = (more: Record<string, unknown> = {}) => {
    fs.mkdirSync(path.dirname(base), { recursive: true });
    fs.writeFileSync(`${base}.tmp`, JSON.stringify({ agentType: 'Explore', description: `job of ${id}`, spawnDepth: 1, ...about, ...more }));
    fs.renameSync(`${base}.tmp`, `${base}.meta.json`);
  };
  const does = (...lines: Record<string, unknown>[]) => write(`${base}.jsonl`, ...lines);
  does({ type: 'user', uuid: `${id}-0`, isSidechain: true, message: { role: 'user', content: `Do the job of ${id}` } });
  is();
  return { is, does, wrote: (at: number) => [`${base}.jsonl`, `${base}.meta.json`].forEach((f) => fs.utimesSync(f, at / 1000, at / 1000)) };
};
const calls = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'assistant', uuid: `call-${id}`, message: { model: 'claude-opus-5-5', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] } });
const runs = (id: string, command: string) => calls(id, 'Bash', { command });
const gave = (id: string, content: string, ok = true) => ({ type: 'user', uuid: `gave-${id}`, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: !ok }] } });
const launched = (id: string) => gave(id, 'Async agent launched successfully.');
const over = (id: string, status: string, result: string) => ({ type: 'queue-operation', operation: 'enqueue', content: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<result>${result}</result>\n</task-notification>` });
const agents = (name: string) => (h.chat(name).agents ?? []).map((a) => `${a.parentId ?? '-'} > ${a.id}: ${a.state}${a.step ? `, ${a.step}` : ''}`);
const saw = (name: string, want: string[]) => h.waitFor(() => JSON.stringify(agents(name)) === JSON.stringify(want), `${want.join(' | ')}; got ${agents(name).join(' | ')}`).catch(() => expect(agents(name)).toEqual(want));
const steps = async (name: string) =>
  (await h.cmd<TranscriptEvent[]>({ type: 'get_transcript', chatId: h.chat(name).id, afterSeq: 0 })).flatMap(({ item: i }) =>
    i.type === 'tool_call' ? [`${i.subagentOf ?? '-'} calls ${i.callId}`] : i.type === 'tool_result' ? [`${i.callId} gave`] : i.type === 'subagent' ? [`${i.callId} ${i.status}${i.text ? `: ${i.text}` : ''}`] : [],
  );
const twoHoursAgo = () => Date.now() - 120 * MINUTE;
// The terminal was opened two hours ago.
async function openLong(sid: string, cwd: string) {
  const procStart = `${new Date(twoHoursAgo()).toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) (.*) GMT$/, '$1 $3 $2 $5 $4')}`;
  const cli = await open(sid, cwd, '', { procStart });
  processes.at(-1)!.startedAt = procStart;
  return cli;
}

it('shows what an agent of a chat in a terminal does on a branch of its own as a job of the project, also once the worktree is gone and the app began anew', async () => {
  const dir = repo('code/app');
  write(fileOf('s-1', dir), said(dir, 'u1', 'Fix the login'), calls('c-a', 'Agent', { description: 'x' }), launched('c-a'), calls('c-r', 'Agent', { description: 'x' }), launched('c-r'));
  const agent = (id: string) => {
    const tree = path.join(dir, '.claude/worktrees', `agent-${id}`);
    git(dir, 'worktree', 'add', '--quiet', '-b', `worktree-agent-${id}`, tree);
    return { tree, ...agentOf('s-1', dir, id, { toolUseId: `c-${id}`, worktreePath: tree, worktreeBranch: `worktree-agent-${id}` }) };
  };
  const [a, reader] = [agent('a'), agent('r')];
  git(a.tree, 'switch', '--quiet', '-c', 'fix-login');
  reader.does(calls('r-1', 'Read', { file_path: `${reader.tree}/x.ts` }), gave('r-1', 'text'));
  a.does(calls('a-1', 'Write', { file_path: `${a.tree}/x.ts`, content: 'x' }), gave('a-1', 'ok'));
  await openLong('s-1', dir);
  await start();
  const jobs = () => h.engine.snapshot().projects.flatMap((p) => p.jobs ?? []);
  await h.waitFor(() => jobs().length, 'the job');
  const job = { branch: 'fix-login', name: 'job of a', leadId: h.chat('Fix the login').id, agents: [{ chatId: h.chat('Fix the login').id, id: 'a' }], state: 'working', pull: null };
  expect(jobs()).toEqual([expect.objectContaining(job)]);
  const { went } = jobs()[0]!;
  expect(went.changed).toBeTruthy();
  a.does(answered('a-2', 'It is fixed.'));
  a.is({ finished: true });
  write(fileOf('s-1', dir), over('a', 'completed', 'It is fixed.'));
  await h.waitFor(() => jobs()[0]?.state === 'finished', 'its end');
  await h.close(true);
  git(dir, 'worktree', 'remove', '--force', a.tree);
  await start();
  await looks();
  expect(jobs()).toEqual([expect.objectContaining({ ...job, state: 'finished', went })]); // and when it all happened
});

it('shows the agents of a chat in a terminal, those that ran before it was found too, and what each does now', async () => {
  const dir = repo('code/app');
  const chat = (...l: Record<string, unknown>[]) => write(fileOf('s-1', dir), ...l);
  const ago = (min: number) => new Date(Date.now() - min * MINUTE);
  const at = (min: number, l: Record<string, unknown>) => ({ ...l, timestamp: ago(min).toISOString() });
  // Of the order before the last one: one has ended, one works on and has written nothing for an hour.
  chat(at(90, said(dir, 'u1', 'Fix the login')), at(90, calls('c-old', 'Agent', { description: 'x' })), at(90, launched('c-old')), at(80, over('old', 'completed', 'Found it')));
  const old = agentOf('s-1', dir, 'old', { toolUseId: 'c-old', finished: true });
  old.wrote(+ago(80));
  const slow = agentOf('s-1', dir, 'slow', { toolUseId: 'c-slow' });
  slow.does(at(60, runs('slow-1', 'npm test')));
  slow.wrote(+ago(60));
  chat(at(50, said(dir, 'u2', 'And the logout')), at(49, calls('c-a', 'Agent', { description: 'x' })), at(49, launched('c-a')), at(49, calls('c-bad', 'Agent', { description: 'x' })), at(49, launched('c-bad')));
  const a = agentOf('s-1', dir, 'a', { toolUseId: 'c-a' });
  a.does(runs('a-1', 'npm run lint'), gave('a-1', 'ok'), calls('c-b', 'Agent', { description: 'x' }), launched('c-b'));
  const b = agentOf('s-1', dir, 'b', { toolUseId: 'c-b', parentAgentId: 'a', spawnDepth: 2 });
  b.does(calls('b-1', 'Read', { file_path: 'src/auth.ts' }));
  // An API error ended it: its file never says that it finished, and why stands in the summary alone.
  agentOf('s-1', dir, 'bad', { toolUseId: 'c-bad' }).does({ type: 'assistant', isApiErrorMessage: true, message: { model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'API Error: 529' }] } });
  chat({ type: 'queue-operation', operation: 'enqueue', content: '<task-notification>\n<task-id>bad</task-id>\n<status>failed</status>\n<summary>Agent "bad" failed: no network</summary>\n</task-notification>' }, answered('u3', 'They work on it.'), { type: 'system', uuid: 'u4', subtype: 'turn_duration', durationMs: 5 });
  await openLong('s-1', dir);
  await start();
  await h.waitFor(() => h.chat('Fix the login'), 'the chat');
  const name = 'Fix the login';
  await saw(name, ['- > slow: working, Running npm test', '- > a: working, Thinking', '- > bad: failed', 'a > b: working, Reading auth.ts']);
  expect(h.chat(name).agents![1]).toMatchObject({ name: 'job of a', kind: 'Explore', callId: 'c-a' });
  // Its own turn is over: it works as long as they do. The CLI says that it is busy since the turn began.
  h.claude.status = { state: 'busy', at: +ago(50) };
  clock += 10_000;
  await looks();
  expect(h.chat(name).step?.text).toBe('3 agents at work');
  expect(h.chat(name).state).toBe('working');

  b.does(gave('b-1', 'text'), runs('b-2', 'npm run build'));
  await saw(name, ['- > slow: working, Running npm test', '- > a: working, Thinking', '- > bad: failed', 'a > b: working, Running npm run build']);
  b.does(gave('b-2', 'ok'));
  b.is({ finished: true });
  chat(over('b', 'completed', 'All of <b> is fine'));
  slow.does({ type: 'user', uuid: 'cut', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } });
  chat(over('slow', 'killed', ''));
  // One of a workflow: only the journal of its run says that it has ended.
  const runDir = path.join(fileOf('s-1', dir).replace('.jsonl', ''), 'workflows');
  fs.mkdirSync(path.join(runDir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(runDir, 'scripts/hunt-faults-wf_1.js'), '');
  const w = agentOf('s-1', dir, 'w', { workflowPhase: 'Test' }, 'workflows/wf_1');
  await saw(name, ['- > slow: stopped', '- > a: working, Thinking', '- > bad: failed', 'a > b: done', '- > w: working, Thinking']);
  w.does(runs('w-1', 'ls'));
  expect(h.chat(name).agents!.at(-1)).toMatchObject({ name: 'job of w', run: { id: 'wf_1', name: 'hunt-faults', phase: 'Test' } });
  write(path.join(fileOf('s-1', dir).replace('.jsonl', ''), 'subagents/workflows/wf_1/journal.jsonl'), { type: 'started', agentId: 'w' }, { type: 'result', agentId: 'w', result: 'fine' });
  await saw(name, ['- > slow: stopped', '- > a: working, Thinking', '- > bad: failed', 'a > b: done', '- > w: done']);
  expect(h.chat(name).agents!.find((x) => x.id === 'b')).toMatchObject({ result: 'All of <b> is fine' });
  // Another one of it has no end of its own: somebody stopped the whole run.
  const k = agentOf('s-1', dir, 'k', { workflowPhase: 'Test' }, 'workflows/wf_1');
  k.does(runs('k-1', 'ls'));
  await saw(name, ['- > slow: stopped', '- > a: working, Thinking', '- > bad: failed', 'a > b: done', '- > w: done', '- > k: working, Running ls']);
  fs.writeFileSync(path.join(runDir, 'wf_1.json'), JSON.stringify({ runId: 'wf_1', status: 'killed' }));
  await saw(name, ['- > slow: stopped', '- > a: working, Thinking', '- > bad: failed', 'a > b: done', '- > w: done', '- > k: stopped']);
  b.is(); // written to again
  b.does(runs('b-3', 'git diff'));
  await saw(name, ['- > slow: stopped', '- > a: working, Thinking', '- > bad: failed', 'a > b: working, Running git diff', '- > w: done', '- > k: stopped']);

  // The next order: what has ended stays as long as one of them works.
  a.is({ finished: true });
  chat(over('a', 'completed', 'Lint is clean'));
  await h.waitFor(() => agents(name).includes('- > a: done'), 'the end of a');
  chat(said(dir, 'u5', 'Now the docs'), answered('u6', 'Fine.'));
  await saw(name, ['- > slow: stopped', '- > a: done', '- > bad: failed', 'a > b: working, Running git diff', '- > w: done', '- > k: stopped']);

  const all = await steps(name);
  expect([...all].sort()).toEqual([...new Set(all), 'c-b started'].sort()); // the one that was woken
  expect(all).toEqual(expect.arrayContaining(['- calls c-a', 'c-a started', 'c-a calls a-1', 'a-1 gave', 'c-a calls c-b', 'c-b calls b-1', 'c-b calls b-3', 'c-b done: All of <b> is fine', 'c-a done: Lint is clean', 'c-bad failed: no network', 'c-slow calls slow-1', 'w calls w-1', 'w done: fine']));
  expect(all.join()).not.toContain('c-old started');

  // The same after the app was closed for a while, with what they did meanwhile, once.
  await h.close(true);
  b.does(gave('b-3', 'ok'), runs('b-4', 'npm run docs'));
  await start();
  await h.waitFor(() => agents(name).includes('a > b: working, Running npm run docs'), 'the agents again');
  expect(agents(name).sort()).toEqual(['- > a: done', '- > bad: failed', '- > k: stopped', '- > slow: stopped', '- > w: done', 'a > b: working, Running npm run docs']);
  expect(h.chat(name).agents!.find((x) => x.id === 'bad')).toMatchObject({ result: 'no network' });
  await until(async () => (await steps(name)).includes('c-b calls b-4'), 'its steps');
  await looks();
  expect(await steps(name)).toEqual([...all, 'b-3 gave', 'c-b calls b-4']);

  // None works any more, and the user goes on: what they brought back stays, also when the app is opened again.
  b.does(gave('b-4', 'ok'));
  b.is({ finished: true });
  chat(over('b', 'completed', 'The docs are built'));
  await h.waitFor(() => agents(name).includes('a > b: done'), 'the end of b');
  chat(said(dir, 'u7', 'And the next thing'), answered('u8', 'Fine.'));
  await looks();
  const ended = ['- > a: done', '- > bad: failed', '- > k: stopped', '- > slow: stopped', '- > w: done', 'a > b: done'];
  expect(agents(name).sort()).toEqual(ended);
  await h.close(true);
  await start();
  await looks();
  expect(agents(name).sort()).toEqual(ended);
  expect(h.chat(name).agents!.find((x) => x.id === 'b')).toMatchObject({ result: 'The docs are built' });
});

it('takes no agent of a terminal for failed because the app was closed while it worked', async () => {
  const dir = repo('code/app');
  const name = 'Fix the login';
  const chat = (...l: Record<string, unknown>[]) => write(fileOf('s-1', dir), ...l);
  chat(said(dir, 'u1', name), calls('c-a', 'Agent', { description: 'x' }), launched('c-a'));
  const a = agentOf('s-1', dir, 'a', { toolUseId: 'c-a' });
  a.does(runs('a-1', 'npm run lint'));
  await openLong('s-1', dir);
  await start();
  await h.waitFor(() => h.chat(name), 'the chat');
  await saw(name, ['- > a: working, Running npm run lint']);
  await h.close(true);
  a.does(gave('a-1', 'ok'));
  a.is({ finished: true });
  chat(over('a', 'completed', 'Lint is clean'), answered('u2', 'All fine.'));
  const later = new Date(Date.now() + 3_000).toISOString(); // the next order comes after that end
  chat({ ...said(dir, 'u3', 'Now the docs'), timestamp: later }, { ...answered('u4', 'Done.'), timestamp: later });
  await start();
  await looks();
  expect(agents(name)).not.toContain('- > a: failed');
});

it('gives an agent to the order that caused it, however late it begins: of a workflow, or called again, also before the app found the chat', async () => {
  const dir = repo('code/app');
  const name = 'Hunt the faults';
  const chat = (...l: Record<string, unknown>[]) => write(fileOf('s-1', dir), ...l);
  const ago = (min: number) => new Date(Date.now() - min * MINUTE);
  const at = (min: number, ...l: Record<string, unknown>[]) => l.map((x) => ({ timestamp: ago(min).toISOString(), ...x }));
  const result = (id: string, content: string, toolUseResult: Record<string, unknown>) => ({ ...gave(id, content), toolUseResult });
  const ends = (uuid: string) => [answered(uuid, 'It works.'), { type: 'system', uuid: `${uuid}-end`, subtype: 'turn_duration', durationMs: 5 }];
  const run = path.join(fileOf('s-1', dir).replace('.jsonl', ''), 'subagents/workflows/wf_1-0d4');
  const ofRun = (id: string, phase: string) => agentOf('s-1', dir, id, { agentType: 'workflow-subagent', workflowPhase: phase }, 'workflows/wf_1-0d4');
  const journal = (agentId: string, given: unknown) => write(path.join(run, 'journal.jsonl'), { type: 'result', agentId, result: given });

  chat(...at(60, said(dir, 'u1', name), calls('c-wf', 'Workflow', { script: 'export const meta = {}' })));
  chat(...at(59, result('c-wf', 'Workflow launched in background. Task ID: wt1', { status: 'async_launched', taskId: 'wt1', taskType: 'local_workflow', workflowName: 'hunt-faults', runId: 'wf_1-0d4' }), ...ends('e1')));
  chat(...at(50, said(dir, 'u2', 'Now the docs'), calls('c-a', 'Agent', { description: 'Write docs', subagent_type: 'Explore', prompt: 'Write' }), result('c-a', 'Async agent launched successfully.', { status: 'async_launched', agentId: 'a' }), ...ends('e2')));
  chat(...at(40, said(dir, 'u3', 'And the tests'), ...ends('e3')));
  // An agent of the workflow reports to the workflow: what the chat does next is still for its last order.
  ofRun('w1', 'Find').wrote(+ago(39.5));
  journal('w1', { findings: 2 });
  chat(...at(39, runs('tests', 'npm test'), gave('tests', 'ok'), ...ends('e3b')));
  ofRun('w2', 'Find').wrote(+ago(38));
  // Its report wakes the chat behind the order after it, and the next message calls it again.
  chat(...at(36, over('a', 'completed', 'The docs are there'), runs('docs', 'npm run docs'), gave('docs', 'ok'), ...ends('e4')));
  chat(...at(30, said(dir, 'u5', 'Let it add a picture'), calls('c-msg', 'SendMessage', { to: 'a', message: 'Add a picture' }), result('c-msg', '{"success":true}', { success: true, resumedAgentId: 'a' }), ...ends('e5')));
  chat(...at(20, said(dir, 'u6', 'What is next?'), ...ends('e6')));
  chat(...at(15, over('a', 'completed', 'With a picture'), runs('look', 'npm run pictures'), gave('look', 'ok'), ...ends('e7')));
  agentOf('s-1', dir, 'a', { toolUseId: 'c-a', finished: true }).wrote(+ago(15));
  await openLong('s-1', dir);
  await start();
  await h.waitFor(() => h.chat(name), 'the chat');
  const trail = async (order: string) => {
    const { id: chatId } = h.chat(name);
    const { seq } = (await h.cmd<TranscriptEvent[]>({ type: 'get_transcript', chatId, afterSeq: 0 })).find(({ item }) => item.type === 'user_text' && item.text === order)!;
    const { steps } = await h.cmd<Trail>({ type: 'get_trail', of: { chatId, seq } });
    return steps.map((s) => `${steps.find((p) => p.id === s.parentId)?.name ?? '-'} > ${s.kind} ${s.name ?? s.text}: ${s.state}`);
  };
  await h.waitFor(() => agents(name).some((s) => s.startsWith('- > w2: working')), 'the first look at the agents');
  expect(await trail(name)).toEqual([`- > order ${name}: done`, '- > agent hunt-faults: working', 'hunt-faults > agent job of w1: done', 'hunt-faults > agent job of w2: working']);
  expect(await trail('Now the docs')).toEqual(['- > order Now the docs: done', '- > agent Write docs: done', '- > command npm run docs: done']);
  expect(await trail('And the tests')).toEqual(['- > order And the tests: done', '- > command npm test: done']);
  expect(await trail('Let it add a picture')).toEqual(['- > order Let it add a picture: done', '- > agent Write docs: done', '- > command npm run pictures: done']);
  expect(await trail('What is next?')).toEqual(['- > order What is next?: done']);

  // The next one of the workflow begins now, behind another order, and then all of it ends.
  chat(said(dir, 'u8', 'Thanks'), ...ends('e8'));
  ofRun('w3', 'Check').does(runs('w3-1', 'npm test'), gave('w3-1', 'ok'));
  await until(async () => (await steps(name)).includes('w3-1 gave'), 'the late agent');
  for (const id of ['w2', 'w3']) journal(id, 'fine');
  await until(async () => (await steps(name)).includes('w3 done: fine'), 'its end');
  chat({ type: 'queue-operation', operation: 'enqueue', content: '<task-notification>\n<task-id>wt1</task-id>\n<tool-use-id>c-wf</tool-use-id>\n<status>completed</status>\n<result>All found</result>\n</task-notification>' });
  await until(async () => (await steps(name)).includes('c-wf done: All found'), 'the end of the workflow');
  expect(await trail(name)).toEqual([
    `- > order ${name}: done`,
    '- > agent hunt-faults: done',
    'hunt-faults > agent job of w1: done',
    'hunt-faults > agent job of w2: done',
    'hunt-faults > agent job of w3: done',
    'job of w3 > command npm test: done',
  ]);
  expect(await trail('Thanks')).toEqual(['- > order Thanks: done']);
  const told = (await steps(name)).filter((s) => /^(?:w\d|c-wf|c-a) (?:started|done)|calls w\d$/.test(s));
  const once = ['c-wf calls w1', 'c-wf calls w2', 'c-wf calls w3', 'c-wf done: All found', 'c-wf started', 'w1 done: {"findings":2}', 'w1 started', 'w2 done: fine', 'w2 started', 'w3 done: fine', 'w3 started'];
  expect(told.sort()).toEqual([...once, 'c-a done: The docs are there', 'c-a done: With a picture', 'c-a started', 'c-a started'].sort());
});

it('ends the agents of a chat with its terminal, and takes none of them for alive when it is opened again', async () => {
  const dir = repo('code/app');
  session('s-1', dir, 'Fix the login');
  write(fileOf('s-1', dir), said(dir, 'u1', 'Again'), calls('c-a', 'Agent', { description: 'x' }));
  const cli = await open('s-1', dir); // first: an agent that wrote before this process began has ended with an earlier one
  const a = agentOf('s-1', dir, 'a', { toolUseId: 'c-a' });
  a.does(runs('a-1', 'npm test'));
  await start();
  await h.waitFor(() => h.chat('Fix the login'), 'the chat');
  await saw('Fix the login', ['- > a: working, Running npm test']);
  cli.close();
  await saw('Fix the login', ['- > a: failed']);
  expect(h.chat('Fix the login').state).toBe('idle');
  a.wrote(Date.now() - MINUTE);
  await open('s-1', dir);
  await h.waitFor(() => h.chat('Fix the login').openElsewhere, 'open again');
  await looks();
  expect(agents('Fix the login')).toEqual(['- > a: failed']);

  // Written to again, and the chat is taken into the app meanwhile: nothing of it stands there twice.
  a.is();
  a.does(gave('a-1', 'ok'), runs('a-2', 'ls'));
  await saw('Fix the login', ['- > a: working, Running ls']);
  const all = await steps('Fix the login');
  const { accountId } = h.chat('Fix the login');
  const { id: projectId } = await h.cmd<{ id: string }>({ type: 'create_project', name: 'App', repoPath: dir, baseBranch: 'main' });
  await h.cmd({ type: 'import_chats', projectId, taskId: null, items: [{ accountId, sessionId: 's-1' }] });
  await looks();
  expect(h.chat('Fix the login')).toMatchObject({ found: null, openElsewhere: true });
  expect(agents('Fix the login')).toEqual(['- > a: working, Running ls']);
  expect(await steps('Fix the login')).toEqual(all);
});

it('is not quiet while an agent of it writes, whatever that is, and is once they all rest, also after a restart', async () => {
  const dir = repo('code/app');
  clock = Math.ceil(clock / 1_000) * 1_000; // a file's time as it is set below
  const opts = { quietMs: 5_000, quietCheckMs: 10 };
  const quiet = () => h.chat('Fix the login').quietSince;
  const thinks = (uuid: string) => ({ type: 'assistant', uuid, message: { model: 'claude-opus-5-5', stop_reason: null, content: [{ type: 'thinking', thinking: 'Hm.' }] } });
  write(fileOf('s-1', dir), said(dir, 'u1', 'Fix the login'), calls('c-a', 'Agent', { description: 'x' }));
  await open('s-1', dir, '', { status: 'busy' });
  agentOf('s-1', dir, 'a', { toolUseId: 'c-a' }).does(calls('c-b', 'Agent', { description: 'x' }));
  const b = agentOf('s-1', dir, 'b', { toolUseId: 'c-b', parentAgentId: 'a', spawnDepth: 2 });
  await start(opts);
  await h.waitFor(() => h.chat('Fix the login'), 'the chat');
  await saw('Fix the login', ['- > a: working, Running a subagent', 'a > b: working, Thinking']);
  clock += 10_000;
  await h.waitFor(quiet, 'nobody writes');
  h.events.length = 0;
  await looks();
  expect(h.events.filter((e) => e.type === 'chat')).toEqual([]); // the card stays as it is
  b.does(thinks('b-1'));
  b.wrote(clock);
  await h.waitFor(() => !quiet(), 'a sign of the agent of an agent');

  // While the app was closed it wrote once more, and then nothing.
  await h.close(true);
  const last = clock + 60_000;
  b.does(thinks('b-2'));
  b.wrote(last);
  clock = last + 3_000;
  await start(opts);
  await saw('Fix the login', ['- > a: working, Running a subagent', 'a > b: working, Thinking']);
  await looks();
  expect(quiet()).toBeNull();
  clock += 3_000;
  await h.waitFor(quiet, 'quiet again');
  expect([...new Set(h.events.flatMap((e) => (e.type === 'chat' && e.chat.quietSince) || []))]).toEqual([new Date(last).toISOString()]);
});

it('never finds again what the user removed, and the switch takes all found chats off the map and back', async () => {
  const [a, b] = [repo('code/a'), repo('code/b')];
  session('s-a1', a, 'First');
  session('s-a2', a, 'Second');
  session('s-b', b, 'Third');
  await open('s-a1', a);
  await open('s-a2', a);
  await open('s-b', b);
  await start();
  await h.waitFor(() => chats().length === 3, 'three chats');
  const { id } = h.chat('Second');
  await h.cmd({ type: 'remove_chat', chatId: h.chat('First').id });
  await h.cmd({ type: 'remove_project', projectId: h.chat('Third').projectId });
  await looks();
  expect(chats().map((c) => c.name)).toEqual(['Second']);

  await h.cmd({ type: 'set_show_open_chats', on: false });
  await looks();
  expect(h.engine.snapshot()).toMatchObject({ chats: [], projects: [], showOpenChats: false });
  await h.close(true);
  await start();
  await looks();
  expect(h.engine.snapshot()).toMatchObject({ chats: [], projects: [], showOpenChats: false });
  clock += 20 * DAY; // open all the time
  await h.cmd({ type: 'set_show_open_chats', on: true });
  await h.waitFor(() => chats().length === 1, 'back on the map');
  await looks();
  expect(chats()).toMatchObject([{ id, name: 'Second' }]);
  await h.cmd({ type: 'remove_chat', chatId: id });
  await looks();
  expect(h.engine.snapshot()).toMatchObject({ chats: [], projects: [] }); // no empty tab
});

it('takes no message or work for a found chat, from the user or from another chat, and gives both the same reason', async () => {
  await start();
  await h.setup({ Alpha: 'Claude Work' });
  session('s-1', h.repo, 'Beta');
  await open('s-1', h.repo);
  await h.waitFor(() => h.chat('Beta'), 'the chat');
  const replies: ToolReply[] = [];
  h.scripts.set('Alpha', async (_p, ctx) => {
    replies.push(await ctx.call('list_chats'));
    for (const chat of ['Beta', h.chat('Beta').id]) {
      replies.push(await ctx.call('ask', { chat, message: 'do it' }), await ctx.call('tell', { chat, message: 'do it' }), await ctx.call('ask_many', { asks: [{ chat, message: 'do it', reason: 'test' }] }), await ctx.call('interrupt', { chat, reason: 'test' }));
    }
    replies.push(await ctx.call('open_chat', { name: 'Beta', account: 'Claude Work', purpose: 'p' }));
    return 'done';
  });
  await h.cmd({ type: 'send', chatId: h.chat('Alpha').id, text: 'go' });
  await h.waitFor(() => replies.length === 10, 'the replies');
  expect(JSON.parse(replies[0]!.text).chats.map((c: { name: string }) => c.name)).toEqual(['Alpha']);
  const why = '"Beta" is open in a terminal window. This app only shows it: it takes messages and work only there.';
  for (const r of replies.slice(1)) expect(r).toMatchObject({ isError: true, text: expect.stringContaining(why) });
  for (const cmd of [{ type: 'send', text: 'hi' }, { type: 'restart_chat' }] as const) await expect(h.cmd({ ...cmd, chatId: h.chat('Beta').id })).rejects.toThrow(why); // the user hears the same
  expect(h.engine.snapshot().messages.filter((m) => m.to === h.chat('Beta').id)).toEqual([]);
});

it('shows what two chats wrote each other in the last days, each message once', async () => {
  const dir = repo('code/app');
  const old = new Date(Date.now() - 4 * DAY).toISOString();
  const send = (n: string, text: string, more = {}) => [
    { type: 'assistant', uuid: `s${n}`, message: { model: 'sonnet', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `t${n}`, name: 'SendMessage', input: { to: 'builder', summary: `S${n}`, message: text } }] }, ...more },
    { type: 'user', uuid: `r${n}`, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: 'Message sent' }] }, toolUseResult: { success: true, msg_id: `m-${n}` }, ...more },
  ];
  const get = (n: string, text: string, more = {}) => ({ type: 'user', uuid: `g${n}`, isMeta: true, origin: { kind: 'peer', from: 'uds:/tmp/x.sock', verifiedPeerPid: 999991, msg_id: `m-${n}`, name: 'planner', body: text }, message: { role: 'user', content: text }, ...more });
  session('s-a', dir, 'Planner');
  session('s-b', dir, 'Builder');
  write(fileOf('s-a', dir), ...send('0', 'Long ago', { timestamp: old }), ...send('1', 'The plan is ready'));
  write(fileOf('s-b', dir), get('0', 'Long ago', { timestamp: old }), get('1', 'The plan is ready'));
  // Far above what a chat keeps of its transcript when it comes into the app.
  const much = () => ['s-a', 's-b'].forEach((sid) => fs.appendFileSync(fileOf(sid, dir), (JSON.stringify({ type: 'progress', timestamp: new Date().toISOString(), pad: 'p'.repeat(1_000) }) + '\n').repeat(6_000)));
  much();
  await open('s-a', dir);
  await open('s-b', dir);
  await start();
  const tells = () => h.engine.snapshot().messages.filter((m) => m.kind === 'tell');
  await h.waitFor(() => tells().length, 'the message');
  await h.close(true);
  write(fileOf('s-a', dir), ...send('2', 'While the app was closed'));
  write(fileOf('s-b', dir), get('2', 'While the app was closed'));
  much();
  await start();
  await h.waitFor(() => tells().length > 1, 'the message from before what the app reads of so much');
  await looks();
  expect(tells().map((m) => m.text)).toEqual(['The plan is ready', 'While the app was closed']);
  expect(tells()[0]).toMatchObject({ from: h.chat('Planner').id, to: h.chat('Builder').id, text: 'The plan is ready', summary: 'S1' });
});

it('keeps saying the plan of a lead that ended its turn to wait for a chat it gave work to, and not after an order of another one', async () => {
  const dir = repo('code/app');
  const min = (n: number) => ({ timestamp: new Date(Date.now() - n * MINUTE).toISOString() });
  const items = ['Read', 'Collect', 'Check'].map((content, i) => ({ content, status: ['completed', 'in_progress', 'pending'][i] }));
  for (const [id, name] of [['lead', 'Lead'], ['kid', 'Kid'], ['other', 'Other']]) {
    write(fileOf(`s-${id}`, dir), { ...said(dir, `${id}-1`, name), ...min(90) }, { ...answered(`${id}-2`, 'Done.'), ...min(89) });
    appRecord(id!, `s-${id}`);
    await open(`s-${id}`, dir, '', { entrypoint: 'claude-desktop', status: 'busy' });
  }
  await start();
  await h.waitFor(() => chats().length === 3, 'the three');
  const lead = fileOf('s-lead', dir);
  const shows = async (step: string) => {
    await h.waitFor(() => h.chat('Lead').step?.text.includes(step), step);
    await looks();
    return planSays(h.chat('Lead'));
  };
  const works = (id: string, command: string, at: number) => ({ ...calls(id, 'Bash', { command }), ...min(at) });
  write(lead, { ...calls('p', 'mcp__ccd_turn__update_plan', { items }), ...min(60) }, gives('p', 'Plan shown (3 steps).', {}, min(60)), ...toApp('1', 'kid', 'Look at the store', min(59)), { ...answered('e1', 'I wait for it.'), ...min(58) });
  write(fileOf('s-kid', dir), fromApp('1', 'lead', 'Look at the store', min(59)));
  await h.waitFor(() => h.engine.snapshot().messages.length === 1, 'the work it gave');
  write(fileOf('s-kid', dir), ...toApp('2', 'lead', 'Two faults', min(30)), { ...answered('k1', 'I told the lead.'), ...min(29) });
  write(lead, fromApp('2', 'kid', 'Two faults', min(30)), works('b1', 'make one', 30));
  expect(await shows('make one')).toBe('Step 2 of 3: Collect');

  // All of them rested, then somebody else gives it a job.
  write(lead, gives('b1', 'ok', {}, min(28)), { ...answered('e2', 'Both faults are known now.'), ...min(28) });
  write(fileOf('s-other', dir), ...toApp('3', 'lead', 'Now the import', min(5)));
  write(lead, fromApp('3', 'other', 'Now the import', min(5)), works('b2', 'make two', 5));
  expect(await shows('make two')).toBeNull();
});

// What the Claude app keeps of one of its sessions, far more than the app reads.
const APP_SESSIONS = 'Library/Application Support/Claude/claude-code-sessions';
const appRecord = (id: string, cliSessionId: string, more: Record<string, unknown> = {}) => {
  const dir = path.join(home, APP_SESSIONS, 'acc', 'org');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `local_${id}.json`), JSON.stringify({ sessionId: `local_${id}`, cliSessionId, cwd: home, title: `Title of ${id}`, toolSurfaceSnapshot: 'x'.repeat(20_000), ...more }));
};
const gives = (id: string, text: string, toolUseResult: unknown, more = {}) => ({ type: 'user', uuid: `r-${id}`, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] }, toolUseResult, ...more });
// A message through the Claude app, as each side's file has it: no id is in both.
const toApp = (n: string, to: string, text: string, more = {}) => {
  const said = `Forwarded to Claude Desktop's session messaging: Message queued for session local_${to} ("Some title"): that session is holding it. (delivery: queued; message_id: id-${n})`;
  return [{ ...calls(n, 'SendMessage', { to: `local_${to}`, summary: `S${n}`, message: text }), ...more }, gives(n, JSON.stringify({ success: true, message: said }), { success: true, message: said, display: said }, more)];
};
const fromApp = (n: string, from: string, body: string | string[], more = {}) => ({
  type: 'user', uuid: `g-${n}`, isMeta: true, message: { role: 'user', content: 'Another Claude session sent a message: …' },
  origin: { kind: 'peer', from: `local_${from}`, name: 'Its title', hostInjected: true, ...(typeof body === 'string' ? { body } : { members: body.map((b) => ({ body: b })) }) }, ...more,
});
const inTurn = (n: string, from: string, body: string) => ({ type: 'attachment', uuid: `q-${n}`, attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'x', origin: fromApp(n, from, body).origin } });

it('shows what chats of the Claude app wrote each other, each message once, and how much went each way', async () => {
  const dir = repo('code/app');
  session('s-a', dir, 'Lead');
  session('s-b', dir, 'Designer');
  appRecord('a', 's-a');
  appRecord('b', 's-b');
  const no = 'Session local_b does not take messages.';
  write(
    fileOf('s-a', dir),
    ...toApp('1', 'b', 'Draw the page'), ...toApp('2', 'b', 'In the middle\nof a turn'), ...toApp('3', 'b', 'Go on'), ...toApp('4', 'b', 'Go on'), ...toApp('5', 'b', 'Not read yet'),
    calls('6', 'SendMessage', { to: 'local_b', summary: 'S6', message: 'Refused' }), gives('6', JSON.stringify({ success: false, message: no }), { success: false, message: no }),
    calls('7', 'mcp__ccd_session_mgmt__send_message', { session_id: 'local_b', message: 'By the other tool' }), gives('7', 'Message delivered to session local_b ("Designer"); its turn has started on it. (delivery: delivered; message_id: id-7)', [{ type: 'text', text: 'x' }]),
  );
  write(
    fileOf('s-b', dir),
    fromApp('1', 'a', 'Draw the page\n\n<artifact-content-authored-by-others/>\nThe session that sent this message …'), inTurn('2', 'a', 'In the middle\nof a turn'), fromApp('3', 'a', ['Go on', 'Go on', 'By the other tool']),
    ...toApp('8', 'a', 'It is drawn'),
    // By the name of the chat, over the local socket: an id on both sides.
    calls('9', 'SendMessage', { to: 'Lead', summary: 'S9', message: 'Over the socket' }), gives('9', 'sent', { success: true, message: 'sent', msg_id: 'm-9' }),
  );
  write(fileOf('s-a', dir), fromApp('8', 'b', 'It is drawn'), { ...fromApp('9', 'b', 'Over the socket'), origin: { kind: 'peer', from: 'uds:/tmp/cc-socks/9.sock', fromSession: 'local_b', verifiedPeerPid: 999991, msg_id: 'm-9', name: 'Designer', body: 'Over the socket' } });
  await open('s-a', dir, '', { entrypoint: 'claude-desktop' });
  await open('s-b', dir, '', { entrypoint: 'claude-desktop' });
  await start();
  const tells = () => h.engine.snapshot().messages.filter((m) => m.kind === 'tell');
  const all = ['By the other tool', 'Draw the page', 'Go on', 'Go on', 'In the middle\nof a turn', 'It is drawn', 'Not read yet', 'Over the socket'];
  await h.waitFor(() => tells().length >= all.length, 'the messages');
  await h.close(true);
  await start();
  await looks();
  expect(tells().map((m) => m.text).sort()).toEqual(all);
  const [lead, designer] = [h.chat('Lead').id, h.chat('Designer').id];
  expect(tells().find((m) => m.text === 'Draw the page')).toMatchObject({ from: lead, to: designer, summary: 'S1', status: 'delivered' });
  // The Claude app said that it queued each: only what the other side has not got yet waits.
  expect(tells().filter((m) => m.statusReason).map((m) => m.text)).toEqual(['Not read yet']);
  expect(tells().find((m) => m.text === 'It is drawn')).toMatchObject({ from: designer, to: lead, summary: 'S8' });

  // New ones, the side that got it first.
  write(fileOf('s-b', dir), fromApp('10', 'a', 'One more'));
  await h.waitFor(() => tells().length === all.length + 1, 'the new one');
  write(fileOf('s-a', dir), ...toApp('10', 'b', 'One more', { timestamp: new Date(Date.now() - MINUTE).toISOString() }));
  await h.waitFor(() => tells().at(-1)!.summary === 'S10', 'its summary');
  expect(tells()).toHaveLength(all.length + 1);

  // The designer's session was cleared: the same one in the Claude app, another one of the CLI.
  session('s-b2', dir, 'Designer again');
  appRecord('b', 's-b2');
  await open('s-b2', dir, '', { entrypoint: 'claude-desktop' });
  await h.waitFor(() => h.chat('Designer again'), 'the cleared chat');
  write(fileOf('s-a', dir), ...toApp('11', 'b', 'After the clear'));
  await h.waitFor(() => tells().find((m) => m.text === 'After the clear')?.to === h.chat('Designer again').id, 'it goes to the session that is there now');

  const [a, b] = [lead, designer].sort();
  const [sent, got] = [tells().filter((m) => m.from === a && m.to === b).length, tells().filter((m) => m.from === b && m.to === a).length];
  const pair = h.engine.snapshot().pairs.find((p) => p.a === a && p.b === b)!;
  expect([sent + got, pair.sent, pair.got]).toEqual([all.length + 1, sent, got]);
  expect(pair.firstAt! <= pair.lastAt!).toBe(true);
  expect(h.events.findLast((e) => e.type === 'pair' && e.pair.a === a && e.pair.b === b)).toEqual({ type: 'pair', pair });
});

it('knows which chat of the Claude app started which, also from another project and when that one is closed', async () => {
  const [one, two] = [repo('code/one'), repo('code/two')];
  session('s-lead', one, 'Lead');
  session('s-said', two, 'Started in its words');
  session('s-later', one, 'Proposed, started later');
  session('s-own', one, 'By the user');
  session('s-freed', one, 'Set free before');
  const started = 'Started session "x" (session_id: local_said, name: said-1). It runs on its own.';
  write(fileOf('s-lead', one), calls('1', 'mcp__ccd_session__start_session', { initiation: 'user_asked', title: 'x', prompt: 'p' }), gives('1', started, [{ type: 'text', text: started }]));
  appRecord('lead', 's-lead');
  appRecord('said', 's-said');
  appRecord('later', 's-later', { spawnedFrom: { sessionId: 'local_lead', taskId: 't', title: 'The lead', sideSession: true } });
  appRecord('orphan', 's-own', { spawnedFrom: 'odd' });
  fs.writeFileSync(path.join(home, APP_SESSIONS, 'acc/org/local_broken.json'), '{"sessionId":"local_broken","cliSess');
  const lead = await open('s-lead', one, '', { entrypoint: 'claude-desktop' });
  await open('s-said', two, '', { entrypoint: 'claude-desktop' });
  await open('s-own', one, '', { entrypoint: 'claude-desktop' });
  appRecord('freed', 's-freed', { lineageDetached: true, spawnedFrom: { sessionId: 'local_lead', title: 'The lead' } });
  await open('s-freed', one, '', { entrypoint: 'claude-desktop' });
  await start();
  await h.waitFor(() => h.chat('Started in its words')?.startedBy, 'who started it');
  const { id } = h.chat('Lead');
  expect(h.chat('Started in its words').startedBy).toMatchObject({ chatId: id });
  lead.close();
  await h.waitFor(() => h.chat('Lead').closedAt, 'the lead is closed');
  await open('s-later', one, '', { entrypoint: 'claude-desktop' });
  await h.waitFor(() => h.chat('Proposed, started later')?.startedBy, 'who started the proposal');
  expect(h.chat('Proposed, started later')).toMatchObject({ startedBy: { chatId: id, name: 'The lead' }, parentId: null });
  expect(['By the user', 'Set free before'].map((name) => h.chat(name).startedBy)).toEqual([undefined, null]); // null: somebody else began it (sort.ts)

  // Set free, by the chat or by the user: the record keeps who started it, and says so beside that.
  const free = { lineageDetached: true, lineageDetachedBy: 'agent' };
  const words = () => h.chat('Proposed, started later').words;
  write(fileOf('s-later', one), answered('q1', 'The page is ready. Shall I push it?'));
  await h.waitFor(() => words()?.ends, 'its question to the lead');
  write(fileOf('s-later', one), fromApp('9', 'lead', 'Yes'), answered('q2', 'Pushed the page to the branch.'));
  await h.waitFor(() => words()!.said?.text.startsWith('Pushed'), 'what it did then');
  const startedIt = { spawnedFrom: { sessionId: 'local_lead', title: 'The lead' } };
  appRecord('later', 's-later', { ...free, ...startedIt });
  await h.waitFor(() => !h.chat('Proposed, started later').startedBy, 'it is on its own while the app runs');
  expect(endedAsking(h.chat('Proposed, started later'))).toBeNull(); // the lead answered that: it is no question to the user now
  await h.close(true);
  appRecord('said', 's-said', { ...free, lineageDetachedBy: 'user', ...startedIt });
  await start();
  await h.waitFor(() => !h.chat('Started in its words').startedBy, 'it is on its own after a restart');
  await looks();
  expect(['Started in its words', 'Proposed, started later'].map((name) => h.chat(name).startedBy)).toEqual([null, null]);
});

it('knows how far the plan of a chat outside is, and which pull requests its file names, also of what an earlier version read', async () => {
  const dir = repo('code/shop');
  const plans = (n: string, input: Record<string, unknown>) => calls(n, 'mcp__ccd_turn__update_plan', input);
  const link = (number: number, more = {}) => ({ type: 'pr-link', sessionId: 's-1', prNumber: number, prUrl: `https://github.com/acme/shop/pull/${number}`, prRepository: 'acme/shop', ...more });
  const items = ['Read the rules', 'Mend the export', 'Check it'].map((content, i) => ({ content, status: i ? 'pending' : 'in_progress' }));
  write(fileOf('s-1', dir), said(dir, 'u1', 'Mend the export'), plans('1', { scope: 'first_task', items }), gives('1', 'Plan shown (3 steps).', {}), link(7), link(7));
  await open('s-1', dir, '', { entrypoint: 'claude-desktop', status: 'busy' });
  await start();
  const one = () => h.chat('Mend the export');
  const pull = (number: number) => ({ repo: 'acme/shop', number, url: `https://github.com/acme/shop/pull/${number}` });
  await h.waitFor(() => one()?.plan && one().pulls, 'the plan and the pull request');
  expect(planNow(one())).toMatchObject({ of: 3, done: 0, step: { n: 1, text: 'Read the rules' }, next: 'Mend the export' });
  expect(one().pulls).toEqual([pull(7)]);

  // Of a copied line of another session, and of an address that is another one than it says, the app says nothing.
  write(fileOf('s-1', dir), plans('2', { advance: true }), gives('2', 'Plan updated: step 2 of 3 is in progress.', {}), link(8, { sessionId: 's-0' }), link(9, { prUrl: 'https://example.com/acme/shop/pull/9' }), link(10));
  await h.waitFor(() => one().pulls!.length > 1 && planNow(one())?.done, 'what came since');
  expect(one().pulls).toEqual([pull(7), pull(10)]);
  expect(planSays(one())).toBe('Step 2 of 3: Mend the export');

  // It rests, and a chat gives it a new job: that plan was for the one before.
  const later = (min: number) => ({ timestamp: new Date(Date.now() + min * MINUTE).toISOString() });
  write(fileOf('s-1', dir), { ...answered('e1', 'I stop here.'), ...later(1) }, fromApp('5', 'lead', 'Now the import', later(30)), { ...calls('5b', 'Bash', { command: 'make import' }), ...later(30) });
  await h.waitFor(() => one().step?.text.includes('make import'), 'its work on that');
  expect(planNow(one())).toBeNull();
  write(fileOf('s-1', dir), { ...plans('6', { start: 2 }), ...later(31) });
  await h.waitFor(() => planSays(one()), 'the plan that it goes on with');

  // An earlier version kept no plan: it is read once from the transcript.
  await h.close(true);
  const store = new Store(path.join(home, 'data'));
  store.putSetting('plansKept', '');
  const one1 = store.listChats().find((c) => c.sessionId === 's-1')!.id;
  for (let i = 0; i < 250; i++) store.appendTranscript(one1, new Date().toISOString(), { type: 'thinking', text: 'x' }); // more than it reads in one go
  const { plan: _, ...kept } = store.listChats().find((c) => c.sessionId === 's-1')!;
  store.putChat(kept);
  store.close();
  await start();
  await h.waitFor(() => one()?.plan && planSays(one()), 'the plan again');
  expect(planSays(one())).toBe('Step 2 of 3: Mend the export');
});

it('brings in the closed chats that an open one wrote with, or that started it, and those they wrote with', async () => {
  const dir = repo('code/app');
  const before = { timestamp: new Date(Date.now() - 120 * MINUTE).toISOString() };
  for (const [id, name] of [['open', 'Open one'], ['boss', 'Boss'], ['far', 'Far one'], ['else', 'Nobody knows it']]) {
    session(`s-${id}`, dir, name!);
    appRecord(id!, `s-${id}`, id === 'open' ? { spawnedFrom: { sessionId: 'local_boss', title: 'Boss' } } : {});
  }
  write(fileOf('s-boss', dir), ...toApp('1', 'open', 'Do this', before), ...toApp('2', 'far', 'And you that', before));
  write(fileOf('s-open', dir), fromApp('1', 'boss', 'Do this', before));
  write(fileOf('s-far', dir), fromApp('2', 'boss', 'And you that', before));
  fs.utimesSync(fileOf('s-boss', dir), new Date(before.timestamp), new Date(before.timestamp));
  await open('s-open', dir, '', { entrypoint: 'claude-desktop' });
  await start();
  const state = () => h.engine.snapshot();
  await h.waitFor(() => state().messages.length === 2 && h.chat('Open one').startedBy, 'both messages');
  await looks();
  expect(state().messages).toHaveLength(2);
  const boss = state().removedChats.find((c) => c.name === 'Boss')!; // closed for more than 30 minutes
  expect(boss).toMatchObject({ found: 'claude_app', openElsewhere: false, closedAt: before.timestamp });
  expect(h.chat('Open one').startedBy).toEqual({ chatId: boss.id, name: 'Boss' });
  expect(state().messages.map((m) => [m.from, m.to])).toEqual([[boss.id, h.chat('Open one').id], [boss.id, h.chat('Far one').id]]);
  expect(chats().map((c) => c.name).sort()).toEqual(['Far one', 'Open one']); // the first was closed just now
  expect(h.claude.started).toEqual([]);
});

it('puts a message between the two that wrote it when a fork holds copies of its lines, once', async () => {
  const dir = repo('code/app');
  const started = 'Started session "x" (session_id: local_kid, name: kid-1). It runs on its own.';
  const copied = [...toApp('1', 'b', 'Draw the page'), calls('s1', 'mcp__ccd_session__start_session', { title: 'x', prompt: 'p' }), gives('s1', started, [{ type: 'text', text: started }])];
  for (const [id, name] of [['a', 'Lead'], ['b', 'Designer'], ['c', 'Fork in the Claude app'], ['kid', 'Kid']]) {
    session(`s-${id}`, dir, name!);
    appRecord(id!, `s-${id}`);
  }
  session('s-t', dir, 'Fork in a terminal');
  for (const id of ['t', 'a', 'c']) write(fileOf(`s-${id}`, dir), ...copied);
  write(fileOf('s-b', dir), fromApp('1', 'a', 'Draw the page'));
  // The forks are read first.
  await open('s-t', dir);
  await start();
  await h.waitFor(() => h.engine.snapshot().messages.length, 'the message');
  await open('s-c', dir, '', { entrypoint: 'claude-desktop' });
  await open('s-a', dir, '', { entrypoint: 'claude-desktop' });
  await h.waitFor(() => h.chat('Kid')?.startedBy?.chatId === h.chat('Lead')?.id, 'who started the kid');
  await newLooks();
  const [lead, designer] = [h.chat('Lead').id, h.chat('Designer').id];
  expect(h.engine.snapshot().messages.map((m) => [m.from, m.to, m.summary])).toEqual([[lead, designer, 'S1']]);
  expect(h.engine.snapshot().pairs.filter((p) => p.sent || p.got)).toMatchObject([{ a: [lead, designer].sort()[0], b: [lead, designer].sort()[1] }]);
});

it('keeps a chat that one on the map names, however long it is closed, and what the two wrote', async () => {
  const dir = repo('code/app');
  const old = { timestamp: new Date(Date.now() - 15 * DAY).toISOString() };
  write(fileOf('s-boss', dir), { ...said(dir, 'b1', 'Boss'), ...old }, { ...answered('b2', 'Done.'), ...old });
  fs.utimesSync(fileOf('s-boss', dir), new Date(old.timestamp), new Date(old.timestamp));
  session('s-open', dir, 'Open one');
  session('s-peer', dir, 'Peer');
  appRecord('boss', 's-boss');
  appRecord('peer', 's-peer');
  appRecord('open', 's-open', { spawnedFrom: { sessionId: 'local_boss', title: 'Boss' } });
  write(fileOf('s-open', dir), ...toApp('1', 'peer', 'Still here'));
  await open('s-open', dir, '', { entrypoint: 'claude-desktop' });
  await start();
  await h.waitFor(() => h.chat('Open one')?.startedBy?.chatId && h.engine.snapshot().messages.length, 'both');
  const { chatId } = h.chat('Open one').startedBy!;
  for (let day = 0; day < 16; day += 5) {
    clock += 5 * DAY;
    await looks();
  }
  expect(h.chat('Open one').startedBy).toEqual({ chatId, name: 'Boss' });
  expect(h.engine.snapshot().removedChats.map((c) => c.name).sort()).toEqual(['Boss', 'Peer']);
  expect(h.engine.snapshot().messages).toHaveLength(1);
  expect(h.events.filter((e) => e.type === 'snapshot')).toEqual([]); // no project came for them, and none left
});

it('finds the closed chat at the other end of a message by its id in that file, and says so when no file has it', async () => {
  const dir = repo('code/app');
  const talk = { ...calls('1', 'SendMessage', { to: 'builder', summary: 'S1', message: 'Build it' }) };
  const got = { kind: 'peer', from: 'uds:/tmp/x.sock', verifiedPeerPid: 999991, msg_id: 'm-1', name: 'planner', body: 'Build it' };
  const ok = (n: string) => gives(n, 'sent', { success: true, message: 'sent', msg_id: `m-${n}` });
  session('s-plan', dir, 'Planner');
  session('s-build', dir, 'Builder in a file');
  session('s-quote', dir, 'Only quotes it');
  session('s-fork', dir, 'Fork of the planner');
  for (const sid of ['s-plan', 's-fork']) write(fileOf(sid, dir), talk, ok('1'));
  write(fileOf('s-plan', dir), calls('2', 'SendMessage', { to: 'ghost', summary: 'S2', message: 'Are you there?' }), ok('2'));
  write(fileOf('s-build', dir), { type: 'user', uuid: 'g1', isMeta: true, origin: got, message: { role: 'user', content: 'Build it' } });
  write(fileOf('s-quote', dir), said(dir, 'q1', JSON.stringify({ kind: 'peer', msg_id: 'm-2' })));
  await open('s-plan', dir);
  await start();
  const of = (text: string) => h.engine.snapshot().messages.find((m) => m.text === text);
  await h.waitFor(() => of('Build it') && of('Are you there?'), 'both messages');
  await looks();
  const { id } = h.chat('Planner');
  expect(of('Build it')).toMatchObject({ from: id, to: h.chat('Builder in a file').id, summary: 'S1' });
  expect(of('Build it')!.statusReason).toBeUndefined();
  expect(of('Are you there?')).toMatchObject({ from: id, to: 'not-found:ghost', statusReason: 'To a chat called "ghost", which this app did not find.' });
  expect(chats().map((c) => c.name).sort()).toEqual(['Builder in a file', 'Planner']);
  expect(h.engine.snapshot().pairs).toHaveLength(1);

  // It is there after all: the same message gets its chat.
  const { id: message } = of('Are you there?')!;
  session('s-ghost', dir, 'Ghost');
  write(fileOf('s-ghost', dir), { type: 'user', uuid: 'g2', isMeta: true, origin: { ...got, msg_id: 'm-2', body: 'Are you there?' }, message: { role: 'user', content: 'Are you there?' } });
  await h.close(true);
  await start();
  await h.waitFor(() => of('Are you there?')!.to === h.chat('Ghost')?.id, 'its chat');
  expect(of('Are you there?')).toMatchObject({ id: message, from: id });
  expect(of('Are you there?')!.statusReason).toBeUndefined();
  expect(h.engine.snapshot().messages).toHaveLength(2);
});

it('reads what a chat wrote with others also when a command that names it brought it in, in the running app', async () => {
  const dir = repo('code/app');
  const worker = '11111111-2222-4333-8444-555555555555';
  session('s-lead', dir, 'Lead');
  session('s-other', dir, 'Runs it');
  write(fileOf('s-lead', dir), ...sends('1', 'worker', 'Build it'), gets('2', 'Built'));
  write(fileOf('s-other', dir), commands('k1', `claude --resume ${worker} -p 'Go on'`), result('k1', 'Built'));
  await open('s-lead', dir);
  await open('s-other', dir);
  session(worker, dir, 'Worker');
  write(fileOf(worker, dir), gets('1', 'Build it'), ...sends('2', 'uds:/tmp/x.sock', 'Built'));
  await start();
  const written = () => h.engine.snapshot().messages.filter((m) => m.kind === 'tell').map((m) => [m.text, m.from, m.to]).sort();
  await h.waitFor(() => h.chat('Worker')?.parentId && h.chat('Lead'), 'the chat that the command names');
  const [lead, w] = [h.chat('Lead').id, h.chat('Worker').id];
  await h.waitFor(() => written().filter(([, , to]) => !to!.startsWith('not-found')).length === 2, 'both messages');
  expect(written()).toEqual([['Build it', lead, w], ['Built', w, lead]]);
});

it('brings in a chat that still counted as open when a message named it, and finds the starter of a closed chat that turns up later', async () => {
  const dir = repo('code/app');
  const before = { timestamp: new Date(Date.now() - 120 * MINUTE).toISOString() };
  for (const [id, name] of [['a', 'Lead'], ['cut', 'Cut off'], ['kid', 'Kid']]) {
    session(`s-${id}`, dir, name!);
    appRecord(id!, `s-${id}`, id === 'kid' ? { spawnedFrom: { sessionId: 'local_boss', title: 'Boss' } } : {});
  }
  appRecord('boss', 's-boss');
  write(fileOf('s-a', dir), ...toApp('1', 'cut', 'Go on'), ...toApp('2', 'kid', 'And you', before));
  write(fileOf('s-cut', dir), fromApp('1', 'a', 'Go on'));
  fs.writeFileSync(fileOf('s-kid', dir), JSON.stringify({ ...said(dir, 'k1', 'Kid'), ...before }) + '\n' + JSON.stringify(fromApp('2', 'a', 'And you', before)) + '\n');
  fs.utimesSync(fileOf('s-kid', dir), new Date(before.timestamp), new Date(before.timestamp));
  // Its process ended, and its record does not say so yet.
  const cut = await open('s-cut', dir, '', { entrypoint: 'claude-desktop' });
  processes = processes.filter((p) => p.pid !== cut.pid);
  await open('s-a', dir, '', { entrypoint: 'claude-desktop' });
  await start();
  const kid = () => h.engine.snapshot().removedChats.find((c) => c.name === 'Kid');
  await h.waitFor(() => kid()?.startedBy, 'the closed one');
  await looks();
  expect(h.chat('Cut off')).toBeUndefined();
  expect(kid()!.startedBy).toEqual({ chatId: null, name: 'Boss' });

  cut.close();
  session('s-boss', dir, 'Boss');
  await open('s-boss', dir, '', { entrypoint: 'claude-desktop' });
  clock += 61_000;
  await h.waitFor(() => h.engine.snapshot().messages.some((m) => m.text === 'Go on' && m.to === h.chat('Cut off')?.id), 'the message to the one that was cut off');
  await h.waitFor(() => kid()!.startedBy!.chatId && kid()!.startedBy!.chatId === h.chat('Boss')?.id, 'who started the closed one');
});

const sends = (n: string, to: string, message: string) => [calls(n, 'SendMessage', { to, summary: `S${n}`, message }), gives(n, 'sent', { success: true, message: 'sent', msg_id: `m-${n}` })];
const gets = (n: string, body: string) => ({ type: 'user', uuid: `got-${n}`, isMeta: true, origin: { kind: 'peer', from: 'uds:/tmp/x.sock', verifiedPeerPid: 999991, msg_id: `m-${n}`, name: 'planner', body }, message: { role: 'user', content: body } });

it('names no chat for a message that a fork has too, also when the app has the first of them or another file lies between', async () => {
  const [app, web, lib] = [repo('code/app'), repo('code/web'), repo('code/lib')];
  session('s-out', app, 'Taken out');
  await open('s-out', app);
  await start();
  await h.waitFor(() => h.chat('Taken out'), 'the chat');
  await h.cmd({ type: 'remove_chat', chatId: h.chat('Taken out').id });
  session('s-plan', app, 'Planner');
  write(fileOf('s-plan', app), ...sends('1', 'builder', 'Build it'), ...sends('2', 'tester', 'Test it'));
  session('s-out-fork', app, 'Fork of the one taken out');
  for (const sid of ['s-out', 's-out-fork']) write(fileOf(sid, app), gets('2', 'Test it'));
  for (const [i, [sid, dir]] of ([['s-build-fork', web], ['s-between', lib], ['s-build', web]] as const).entries()) {
    session(sid, dir, sid);
    if (dir === web) write(fileOf(sid, dir), gets('1', 'Build it'));
    fs.utimesSync(fileOf(sid, dir), Date.now() / 1000, Date.now() / 1000 - i);
  }
  await open('s-plan', app);
  await h.waitFor(() => h.engine.snapshot().messages.length === 2, 'both messages');
  await looks();
  expect(h.engine.snapshot().messages.map((m) => m.to).sort()).toEqual(['not-found:builder', 'not-found:tester']);
  expect(chats().map((c) => c.name)).toEqual(['Planner']);
});

it('finds, lists and keeps only the chats that work below one folder when it is told so', async () => {
  const [mine, company] = [repo('run/repos/texts'), repo('code/company')];
  const beside = repo('run-company');
  fs.symlinkSync(path.join(home, 'run'), path.join(home, 'link'));
  fs.symlinkSync(company, path.join(home, 'run/repos/elsewhere'));
  const [called, ghost] = ['c1c1c1c1-1111-4111-8111-111111111111', 'd2d2d2d2-2222-4222-8222-222222222222'];
  session('s-mine', mine, 'Order O1');
  session('s-open', company, 'The company plan');
  session('s-beside', beside, 'The company beside');
  session('s-linked', path.join(home, 'run/repos/elsewhere'), 'The company by a link');
  session(called, company, 'The company called');
  session(ghost, company, 'The company ghost');
  write(fileOf(ghost, company), gets('1', 'Are you there?'));
  // A chat of the run names one of the others in a command, and wrote to another.
  write(fileOf('s-mine', mine), commands('k1', `claude -r ${called} -p "Go on"`), ...sends('1', 'ghost', 'Are you there?'));
  write(fileOf(called, company), said(company, 'more', 'Go on'));
  await open('s-open', company);
  await open('s-beside', beside);
  await open('s-linked', path.join(home, 'run/repos/elsewhere'));
  await open('s-mine', mine);
  await start({ onlyChatsBelow: path.join(home, 'link') });
  await h.waitFor(() => h.chat('Order O1'), 'the chat of the run');
  for (let i = 0; i < 4; i++) await newLooks();

  const { projects, removedChats } = h.engine.snapshot();
  expect([...chats(), ...removedChats].map((c) => [c.name, c.called ?? []])).toEqual([['Order O1', []]]);
  expect(projects.map((p) => p.name)).toEqual(['texts']);
  expect((await h.cmd<ExistingChat[]>({ type: 'list_existing_chats' })).map((e) => e.title)).toEqual(['Order O1']);
  expect((await h.cmd<RepoEntry[]>({ type: 'list_repos' })).map((r) => r.name)).toEqual(['texts']);
  const kept = fs.readdirSync(h.dataDir).filter((f) => f.includes('.db')).map((f) => fs.readFileSync(path.join(h.dataDir, f), 'latin1')).join('');
  expect(kept).toContain('Order O1');
  expect(kept.match(/.{0,40}company.{0,40}/i)?.[0]).toBeUndefined();
});

it('keeps one message when a fork of its sender is read before the other chat turns up, and after', async () => {
  const dir = repo('code/app');
  for (const sid of ['s-plan', 's-fork-1', 's-fork-2']) {
    session(sid, dir, sid);
    write(fileOf(sid, dir), ...sends('1', 'ghost', 'Are you there?'));
  }
  await open('s-plan', dir);
  await start();
  const all = () => h.engine.snapshot().messages;
  await h.waitFor(() => all().length, 'the message');
  const { id } = all()[0]!;
  const from = h.chat('s-plan').id;
  await open('s-fork-1', dir);
  await h.waitFor(() => h.chat('s-fork-1'), 'the first fork');
  await looks();
  expect(all()).toMatchObject([{ id, from, to: 'not-found:ghost' }]);
  session('s-ghost', dir, 'Ghost');
  write(fileOf('s-ghost', dir), gets('1', 'Are you there?'));
  await open('s-ghost', dir);
  await h.waitFor(() => all().some((m) => m.to === h.chat('Ghost')?.id), 'its chat');
  await open('s-fork-2', dir);
  await h.waitFor(() => h.chat('s-fork-2'), 'the second fork');
  await looks();
  expect(all()).toMatchObject([{ id, from, to: h.chat('Ghost').id }]);
});

it('gives a message to the chat that wrote it, not to the one that its terminal went on with since', async () => {
  const dir = repo('code/app');
  session('s-plan', dir, 'Planner');
  session('s-build', dir, 'Builder');
  const planner = await open('s-plan', dir);
  await open('s-build', dir);
  const text = 'Drop the table';
  write(
    fileOf('s-plan', dir),
    { type: 'assistant', uuid: 't1', message: { model: 'sonnet', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'SendMessage', input: { to: 'builder', message: text } }] } },
    { type: 'user', uuid: 'r1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Message sent' }] }, toolUseResult: { success: true, msg_id: 'm-1' } },
  );
  write(fileOf('s-build', dir), { type: 'user', uuid: 'g1', isMeta: true, origin: { kind: 'peer', from: `uds:/tmp/${planner.pid}.sock`, verifiedPeerPid: planner.pid, msg_id: 'm-1', name: 'planner', body: text }, message: { role: 'user', content: text } });
  // /clear in the planner's terminal, and the app starts a minute later.
  session('s-card', dir, 'Holiday card');
  planner.goTo('s-card');
  clock += MINUTE;
  await start();
  const tells = () => h.engine.snapshot().messages.filter((m) => m.kind === 'tell').map((m) => [m.from, m.to]);
  await h.waitFor(() => chats().length === 2, 'the two that are open');
  await looks();
  expect(tells().flat()).not.toContain(h.chat('Holiday card').id); // until its own chat is known, a name in words
  planner.goTo('s-plan'); // /resume
  await h.waitFor(() => h.chat('Planner') && tells()[0]?.[0] === h.chat('Planner').id, 'the message');
  expect(tells()).toEqual([[h.chat('Planner').id, h.chat('Builder').id]]);
});

it('goes with a chat whose session went on in another folder: its lines, its project, and the folder it goes on in here', async () => {
  const [a, b] = [repo('code/a'), repo('code/b')];
  session('s-1', a, 'Fix the login');
  const cli = await open('s-1', a);
  await start();
  await h.waitFor(() => h.chat('Fix the login'), 'the chat');
  const { id } = h.chat('Fix the login');
  await looks();
  // /cd: the CLI moves the file, and then says so in it.
  fs.mkdirSync(path.dirname(fileOf('s-1', b)), { recursive: true });
  fs.renameSync(fileOf('s-1', a), fileOf('s-1', b));
  await looks();
  write(fileOf('s-1', b), { type: 'relocated', sessionId: 's-1', relocatedCwd: b }, said(b, 'n1', 'And the logout'), answered('n2', 'Did the logout.'));
  await until(async () => (await lines('Fix the login')).includes('Did the logout.'), 'its new lines');
  expect(await lines('Fix the login')).toEqual(['Fix the login', 'Done.', 'And the logout', 'Did the logout.']);
  await h.waitFor(() => projectOf('Fix the login')!.name === 'b', 'its project');
  expect(h.engine.snapshot().projects.map((p) => p.name)).toEqual(['b']);
  cli.close();
  await h.waitFor(() => h.chat('Fix the login').closedAt, 'closed');
  await h.cmd({ type: 'take_over_chat', chatId: id });
  await h.cmd({ type: 'restart_chat', chatId: id });
  await h.waitFor(() => h.claude.started.length, 'its CLI');
  expect(h.claude.started[0]!.options.cwd).toBe(b);
});

it('keeps the words of a prompt whose pictures are larger than what is read at once', async () => {
  const dir = repo('code/app');
  const prompt = (uuid: string, text: string, megabytes: number) => said(dir, uuid, [{ type: 'text', text }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(megabytes * 1024 * 1024) } }]);
  session('s-1', dir, 'Fix the login');
  write(fileOf('s-1', dir), prompt('u1', 'Make it look like this', 3));
  await open('s-1', dir);
  await start();
  await h.waitFor(() => h.chat('Fix the login'), 'the chat');
  expect((await lines('Fix the login')).at(-1)).toBe('Make it look like this');
  write(fileOf('s-1', dir), answered('a1', 'It does.'), prompt('u2', 'And like this', 5));
  await until(async () => (await lines('Fix the login')).at(-1) === 'And like this', 'the second prompt');
});

it('makes a found chat one of the app when the user imports it, with nothing twice', async () => {
  const dir = repo('code/app');
  session('s-1', dir, 'Fix the login');
  const cli = await open('s-1', dir);
  await start();
  await h.waitFor(() => h.chat('Fix the login'), 'the chat');
  const { id, projectId: found, accountId } = h.chat('Fix the login');
  await expect(h.cmd({ type: 'import_chats', projectId: found, taskId: null, items: [{ accountId, sessionId: 's-1' }] })).rejects.toThrow('Add its folder');
  cli.close();
  await h.waitFor(() => h.chat('Fix the login').closedAt, 'closed');
  const { id: projectId } = await h.cmd<{ id: string }>({ type: 'create_project', name: 'App', repoPath: dir, baseBranch: 'main' });
  expect(projectId).toBe(found);
  // Until then it manages nothing.
  await expect(
    h.cmd({ type: 'open_chat', projectId, taskId: null, parentId: id, name: 'Helper', accountId, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null }),
  ).rejects.toThrow('no chat goes under it');
  await h.cmd({ type: 'import_chats', projectId, taskId: null, items: [{ accountId, sessionId: 's-1' }] });
  clock += DAY;
  await looks();
  expect(h.chat('Fix the login')).toMatchObject({ id, projectId, found: null, model: 'sonnet' });
  expect((await lines('Fix the login')).slice(0, 2)).toEqual(['Fix the login', 'Done.']);
  h.scripts.set('Fix the login', () => 'on it');
  await h.cmd({ type: 'send', chatId: id, text: 'go on' });
  await h.waitFor(() => h.turns.find((t) => t.result === 'on it'), 'it goes on in the app');
  const trail = async (seq?: number) => (await h.cmd<Trail>({ type: 'get_trail', of: { chatId: id, ...(seq ? { seq } : {}) } })).steps.map((s) => [s.text, s.state, !!s.fromFile]);
  expect((await trail(1))[0]).toEqual(['Fix the login', 'done', true]);
  expect(await trail()).toEqual([['go on', 'done', false]]);
});

it('goes on here with a closed chat: the same session, now a chat of the app in a project of the user, and no turn starts by itself', async () => {
  const notes = folder('notes');
  session('s-1', notes, 'Plan the week');
  const cli = await open('s-1', notes);
  await start();
  await h.waitFor(() => h.chat('Plan the week'), 'the chat');
  const { id, projectId } = h.chat('Plan the week');
  await expect(h.cmd({ type: 'take_over_chat', chatId: id })).rejects.toThrow('still open in a terminal window: close it there first, or go on in a copy');
  expect(projectOf('Plan the week')!.found).toBe(true);
  cli.close();
  await h.waitFor(() => h.chat('Plan the week').closedAt, 'closed');
  // Not on an account that the rules leave out.
  const rules = emptyRuleSet({ level: 'app' });
  await h.cmd({ type: 'set_rules', rules: { ...rules, allowedProviders: ['gemini'] } });
  await expect(h.cmd({ type: 'take_over_chat', chatId: id })).rejects.toThrow('Refused: the app rules allow only gemini providers, not claude.');
  expect(h.chat('Plan the week').found).toBe('terminal');
  await h.cmd({ type: 'set_rules', rules });

  const taken = await h.cmd<TakenOver>({ type: 'take_over_chat', chatId: id });
  expect(taken).toMatchObject({ chat: { id, projectId, found: null }, said: 'notes is a project of yours now. Its folder is no git repository: chats work there, but a new branch needs one.' });
  await expect(h.cmd({ type: 'take_over_chat', chatId: id })).rejects.toThrow('a chat of the app already');
  await h.trust(projectId);
  await expect(h.cmd({ type: 'create_task', projectId, name: 'x' })).rejects.toThrow('not a git repository');
  clock += 15 * DAY;
  await looks();
  expect(h.chat('Plan the week')).toMatchObject({ id, sessionId: 's-1', openElsewhere: false });
  expect(projectOf('Plan the week')!.found).toBe(false);
  expect(h.claude.started).toEqual([]);

  // What its screen does when it opens.
  await h.cmd({ type: 'restart_chat', chatId: id });
  await h.waitFor(() => h.claude.started.length, 'its CLI');
  await looks();
  expect(h.claude.started).toMatchObject([{ options: { resumeSessionId: 's-1', cwd: notes } }]);
  expect(h.turns).toEqual([]);

  // Removed with its project, a folder without git is offered again, and brings the chat back.
  await h.cmd({ type: 'remove_project', projectId });
  expect((await h.cmd<RepoEntry[]>({ type: 'list_repos' })).find((r) => r.path === notes)?.before).toMatchObject({ name: 'notes' });
  await h.cmd({ type: 'create_project', name: 'notes', repoPath: notes, baseBranch: 'main' });
  expect(h.chat('Plan the week')).toMatchObject({ id, projectId });
});

it.each([false, true])('a chat that goes on here from a folder without git asks for his trust first, and one press sends what he wrote (in a copy: %s)', async (copy) => {
  const notes = folder('notes');
  session('s-1', notes, 'Plan the week');
  const cli = await open('s-1', notes);
  await start();
  await h.waitFor(() => h.chat('Plan the week'), 'the chat');
  const { id, projectId } = h.chat('Plan the week');
  if (!copy) cli.close();
  if (!copy) await h.waitFor(() => h.chat('Plan the week').closedAt, 'closed');
  const over = () => h.cmd<TakenOver>({ type: 'take_over_chat', chatId: id, copy });
  const asked = () => h.waitFor(() => h.chat('Plan the week').asksTrust, 'the question');

  // It fails half way: the app only shows the chat, as before, and asks nothing.
  const { store } = h.engine as unknown as { store: Store };
  const lost = vi.spyOn(store, copy ? 'putHandoff' : 'dropHandoff').mockImplementation(() => {
    throw new Error('the disk is full');
  });
  await expect(over()).rejects.toThrow('the disk is full');
  lost.mockRestore();
  expect([h.chat('Plan the week').found, projectOf('Plan the week')!.found, h.chat('Plan the week').asksTrust]).toEqual(['terminal', true, undefined]);

  const onlyShown: unknown[] = []; // was its project that, each time the question stood?
  h.engine.onEvent((e) => void (e.type === 'chat' && e.chat.asksTrust && onlyShown.push(projectOf('Plan the week')!.found)));
  await over();
  await h.cmd({ type: 'send', chatId: id, text: 'And the weekend' });
  await asked();
  expect(new Set(onlyShown)).toEqual(new Set([false]));
  // The app ends after it kept the chat, and before it kept that the project is the user's now.
  await h.close(true);
  const kept = new Store(h.dataDir);
  kept.putProject({ ...kept.listProjects().find((p) => p.id === projectId)!, found: true });
  kept.close();
  await start();
  await asked();
  expect([projectOf('Plan the week')!.found, h.claude.started]).toEqual([false, []]);

  await h.trust(projectId);
  await h.waitFor(() => h.turns.length, 'its turn');
  expect(h.claude.started).toMatchObject([{ options: { resumeSessionId: 's-1', cwd: notes, ...(copy ? { forkSession: true } : {}) } }]);
  expect(h.turns.map((t) => t.prompt)).toEqual([expect.stringContaining('And the weekend')]);
});

it('goes on in a copy of a chat that is still open, in the task it stands in and in its own folder', async () => {
  await start();
  const { taskId } = await h.setup({ Alpha: 'Claude Work' }, { task: true });
  const below = path.join(h.engine.snapshot().tasks[0]!.worktreePath!, 'docs');
  fs.mkdirSync(below);
  session('s-1', below, 'Beta');
  await open('s-1', below);
  await h.waitFor(() => h.chat('Beta'), 'the chat');
  write(fileOf('s-1', below), said(below, 'n1', 'And the tests'), { type: 'assistant', uuid: 'n2', message: { model: 'sonnet', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: 'a.ts', old_string: 'a', new_string: 'b' } }] } });
  await h.waitFor(() => h.chat('Beta').step?.text === 'Editing a.ts', 'its work there');
  await h.cmd({ type: 'take_over_chat', chatId: h.chat('Beta').id, copy: true });
  await looks();
  expect(h.chat('Beta')).toMatchObject({ state: 'idle', step: null, quietSince: null }); // what the open one does is not its own
  expect(chats().map((c) => c.name).sort()).toEqual(['Alpha', 'Beta']); // the one in the terminal does not come in again
  expect(h.chat('Beta')).toMatchObject({ found: null, taskId, cwd: below, openElsewhere: false, isCoder: false });
  // Another chat may give it work now.
  const replies: ToolReply[] = [];
  h.scripts.set('Beta', () => 'the answer');
  h.scripts.set('Alpha', async (_p, ctx) => {
    replies.push(await ctx.call('ask', { chat: 'Beta', message: 'what is it?' }));
    return 'done';
  });
  await h.cmd({ type: 'send', chatId: h.chat('Alpha').id, text: 'go' });
  await h.waitFor(() => replies.length, 'the answer');
  expect(replies[0]).toMatchObject({ isError: false, text: expect.stringContaining('the answer') });
  expect(h.claude.started.find((s) => s.name === 'Beta')!.options).toMatchObject({ resumeSessionId: 's-1', forkSession: true, cwd: below });
  // The order that goes on in the terminal ends in the copy where the copy began. What it is asked here is another one.
  const { seq } = (await h.cmd<TranscriptEvent[]>({ type: 'get_transcript', chatId: h.chat('Beta').id, afterSeq: 0 })).find((e) => e.item.type === 'tool_call')!;
  const there = (await h.cmd<Trail>({ type: 'get_trail', of: { chatId: h.chat('Beta').id, seq } })).steps;
  expect(there.map((s) => [s.kind, s.state])).toEqual([['order', 'stopped'], ['file', 'stopped']]);
  expect(there[0]).toMatchObject({ text: 'And the tests', fromFile: true });
  const { steps } = await h.cmd<Trail>({ type: 'get_trail', of: { chatId: h.chat('Beta').id } });
  expect(steps.map((s) => [s.kind, s.text, !!s.fromFile])).toEqual([['order', 'go', false], ['ask', 'what is it?', false]]);
});

it('keeps a chat of the Claude app that is closed on the map as long as its question to the user is open', async () => {
  const dir = repo('code/app');
  await start();
  for (const [sid, title] of [['s-asks', 'Sort by date'], ['s-done', 'Fix the login']] as const) session(sid, dir, title);
  write(fileOf('s-asks', dir), said(dir, 'n1', 'And the page of returns'), answered('n2', 'It sorts now. Shall I do the same on the page of returns?'), { type: 'system', uuid: 'n3', subtype: 'turn_duration', durationMs: 5 });
  const clis = [await openInApp('s-asks', dir), await openInApp('s-done', dir)];
  await h.waitFor(() => h.chat('Fix the login') && h.chat('Sort by date')?.words?.ends, 'both');
  for (const c of clis) c.close();
  await h.waitFor(() => chats().every((c) => c.closedAt), 'closed');
  clock += 31 * MINUTE;
  await h.waitFor(() => !h.chat('Fix the login'), 'the other one off the map');
  await looks();
  expect(chats().map((c) => c.name)).toEqual(['Sort by date']);
  await h.cmd({ type: 'close_need', chatId: h.chat('Sort by date').id, needId: h.chat('Sort by date').words!.ends!.id });
  await h.waitFor(() => !chats().length, 'off the map too, once he has seen it');
});

it('goes on here with a chat that left the map, in the repository it was in, and removes one for good', async () => {
  const dir = repo('code/app');
  session('s-1', dir, 'Fix the login');
  session('s-2', dir, 'Write the docs');
  const clis = [await open('s-1', dir), await open('s-2', dir)];
  await start();
  await h.waitFor(() => chats().length === 2, 'both');
  const [login, docs] = ['Fix the login', 'Write the docs'].map((n) => h.chat(n).id) as [string, string];
  for (const c of clis) c.close();
  await h.waitFor(() => chats().every((c) => c.closedAt), 'closed');
  clock += 31 * MINUTE;
  await h.waitFor(() => !chats().length, 'off the map');
  expect(h.engine.snapshot().projects).toEqual([]);
  git(dir, 'checkout', '--quiet', '-b', 'trunk');

  await h.cmd({ type: 'remove_chat', chatId: docs });
  await open('s-2', dir);
  expect(await h.cmd<TakenOver>({ type: 'take_over_chat', chatId: login })).toMatchObject({ chat: { id: login }, said: 'app is a project of yours now.' });
  await looks();
  expect(chats().map((c) => c.id)).toEqual([login]);
  expect(projectOf('Fix the login')).toMatchObject({ found: false, repoPath: dir, baseBranch: 'trunk' });
  expect((await lines('Fix the login')).slice(0, 2)).toEqual(['Fix the login', 'Done.']);
});

it('keeps the order that was cut in the terminal apart from the one the user gives here, in the trail of each, also while the chat is off the map', async () => {
  const dir = repo('code/app');
  session('s-1', dir, 'Fix the login');
  const cli = await open('s-1', dir);
  await start();
  await h.waitFor(() => h.chat('Fix the login'), 'the chat');
  const { id } = h.chat('Fix the login');
  write(fileOf('s-1', dir), said(dir, 'n1', 'And the tests'), { type: 'assistant', uuid: 'n2', message: { model: 'sonnet', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] } }, result('t1', '9 passed'));
  await until(async () => (await lines('Fix the login')).includes('9 passed'), 'its work there');
  cli.close(); // in the middle of the turn
  await h.waitFor(() => h.chat('Fix the login').closedAt, 'closed');
  const trail = (seq?: number) => h.cmd<Trail>({ type: 'get_trail', of: { chatId: id, seq } });
  const cut = { live: false, steps: [{ text: 'And the tests', state: 'stopped', fromFile: true }, { text: 'npm test' }] };
  clock += 31 * MINUTE;
  await h.waitFor(() => !chats().length, 'off the map');
  expect(await trail()).toMatchObject(cut);

  await h.cmd({ type: 'take_over_chat', chatId: id });
  h.scripts.set('Fix the login', () => 'Pushed');
  await h.cmd({ type: 'send', chatId: id, text: 'Now push it' });
  await h.waitFor(() => h.turns.some((t) => t.result === 'Pushed') && h.chat('Fix the login').state !== 'working', 'the turn here');
  const { steps } = await trail();
  expect(steps).toMatchObject([{ kind: 'order', text: 'Now push it', state: 'done' }]);
  expect(steps[0]!.fromFile).toBeUndefined();
  const before = steps[0]!.rows!.ranges[0]![0] - 1;
  expect(await trail(before)).toMatchObject(cut);
});

it('keeps a repository below a project without git apart from it, on the map and from the history, and brings that project back', async () => {
  const other = repo('code/other');
  const third = repo('code/third');
  const plain = folder('code/plain');
  session('s-home', home, 'Look around');
  session('s-other', other, 'Fix the login');
  session('s-third', third, 'Write the docs');
  session('s-plain', plain, 'Plan the week');
  const clis = [await open('s-home', home), await open('s-third', third)];
  await start();
  await h.waitFor(() => chats().length === 2, 'both');
  for (const c of clis) c.close();
  await h.waitFor(() => chats().every((c) => c.closedAt), 'closed');
  await h.cmd({ type: 'take_over_chat', chatId: h.chat('Look around').id });
  const { id: docs } = h.chat('Write the docs');
  clock += 31 * MINUTE;
  await h.waitFor(() => chats().length === 1, 'the other one off the map');

  const cli = await open('s-other', other);
  await open('s-plain', plain);
  await h.waitFor(() => chats().length === 3, 'two more');
  expect(projectOf('Plan the week')).toMatchObject({ name: 'Home', found: false });
  expect(projectOf('Fix the login')).toMatchObject({ name: 'other', found: true });
  cli.close();
  await h.waitFor(() => h.chat('Fix the login').closedAt, 'closed');
  await h.cmd({ type: 'take_over_chat', chatId: h.chat('Fix the login').id });
  await h.cmd({ type: 'take_over_chat', chatId: docs });
  expect(['Fix the login', 'Write the docs'].map((n) => projectOf(n))).toMatchObject([other, third].map((repoPath) => ({ repoPath, found: false })));

  const { id: homeId } = projectOf('Look around')!;
  await h.cmd({ type: 'remove_project', projectId: homeId });
  const entry = (await h.cmd<RepoEntry[]>({ type: 'list_repos' })).find((r) => r.path === home);
  expect(entry?.before).toEqual({ name: 'Home', baseBranch: 'main' });
  await h.cmd({ type: 'create_project', repoPath: home, ...entry!.before! });
  expect(h.chat('Look around').projectId).toBe(homeId);
});

it('goes on with a chat of the history also when another one leaves the map meanwhile, and lists it in a project added since', async () => {
  const [a, b] = [repo('code/a'), repo('code/b')];
  session('s-a', a, 'First');
  session('s-b', b, 'Second');
  const first = await open('s-a', a);
  await start();
  await h.waitFor(() => h.chat('First'), 'the chat');
  const { id } = h.chat('First');
  first.close();
  await h.waitFor(() => h.chat('First').closedAt, 'closed');
  clock += 31 * MINUTE;
  await h.waitFor(() => !chats().length, 'off the map');
  const second = await open('s-b', b);
  await h.waitFor(() => h.chat('Second'), 'the other one');

  const read = h.claude.readTranscript.bind(h.claude);
  let reads = false;
  let letGo = () => {};
  const gate = new Promise<void>((r) => (letGo = r));
  h.claude.readTranscript = async (...args) => {
    reads = true;
    await gate;
    return read(...args);
  };
  const going = h.cmd<TakenOver>({ type: 'take_over_chat', chatId: id });
  await h.waitFor(() => reads, 'the read');
  second.goTo('s-none');
  await h.waitFor(() => !chats().length, 'gone');
  letGo();
  expect((await going).said).toBe('a is a project of yours now.');
  expect(projectOf('First')).toMatchObject({ repoPath: a, found: false });

  // The window lists a chat of the history by its project.
  const { id: projectId } = await h.cmd<{ id: string }>({ type: 'create_project', name: 'B', repoPath: b, baseBranch: 'main' });
  expect(h.engine.snapshot().removedChats).toMatchObject([{ name: 'Second', projectId }]);
});

it('does not find the session of a chat of the app that is a copy of it, nor after the user removed that', async () => {
  const dir = repo('code/app');
  session('s-1', dir, 'Fix the login');
  session('s-2', dir, 'Write the docs');
  await start();
  const { id: projectId } = await h.cmd<{ id: string }>({ type: 'create_project', name: 'App', repoPath: dir, baseBranch: 'main' });
  const accountId = h.account('Claude Work').id;
  await open('s-1', dir);
  await h.waitFor(() => h.chat('Fix the login'), 'the chat');
  await h.cmd({ type: 'import_chats', projectId, taskId: null, items: [{ accountId, sessionId: 's-1', forkOpen: true }, { accountId, sessionId: 's-2' }] });
  // The move puts a copy with the same id, and newer, into the other account.
  await h.cmd({ type: 'move_chat_account', chatId: h.chat('Write the docs').id, accountId: h.account('Claude Personal').id });
  expect(fs.existsSync(fileOf('s-2', dir, '.claude-personal'))).toBe(true);
  await open('s-2', dir);
  await looks();
  await newLooks();
  expect(chats().map((c) => c.name).sort()).toEqual(['Fix the login', 'Write the docs']);
  // A found chat of such a session leaves the map, and one question is enough for all of them.
  const { deps } = (h.engine as unknown as { finder: { deps: FinderDeps } }).finder;
  const leaves = async () => {
    const [held, left] = [vi.fn(deps.held), vi.fn()];
    const found = ['s-1', 's-2', 's-3'].map((sessionId) => ({ ...chats()[0]!, sessionId, closedAt: null }));
    await new ChatFinder({ ...deps, on: () => false, foundChats: () => found, held, leave: left }).look();
    expect(held).toHaveBeenCalledTimes(1);
    return left.mock.calls.flatMap(([gone]) => (gone as typeof found).map((c) => c.sessionId));
  };
  expect(await leaves()).toEqual(['s-1', 's-2']);
  for (const c of chats()) await h.cmd({ type: 'remove_chat', chatId: c.id });
  await looks();
  expect(chats()).toEqual([]);
  expect(['s-1', 's-2', 's-3'].map((id) => deps.held().has(id))).toEqual([true, true, false]);
});

it('takes a session that two accounts have a file of for the account whose file its terminal writes', async () => {
  const dir = repo('code/app');
  session('s-1', dir, 'Fix the login');
  await start();
  fs.mkdirSync(path.dirname(fileOf('s-1', dir, '.claude-personal')), { recursive: true });
  fs.copyFileSync(fileOf('s-1', dir), fileOf('s-1', dir, '.claude-personal'));
  await new Promise((r) => setTimeout(r, 1_100)); // a process says when it began to the second

  await open('s-1', dir);
  await looks();
  await newLooks();
  expect(chats()).toEqual([]); // nothing says whose it is yet, also not the newer file
  write(fileOf('s-1', dir), said(dir, 'n1', 'And the logout'));
  await h.waitFor(() => h.chat('Fix the login'), 'the chat');
  await looks();
  expect(chats()).toMatchObject([{ accountId: h.account('Claude Work').id }]);
});

it('takes a session for the account whose record says that it runs, when two accounts share the folder of files', async () => {
  fs.rmSync(path.join(home, '.claude-personal/sessions'));
  fs.mkdirSync(path.join(home, '.claude-personal/sessions'));
  fs.mkdirSync(path.join(home, '.claude/projects'));
  fs.symlinkSync(path.join(home, '.claude/projects'), path.join(home, '.claude-personal/projects'));
  const dir = repo('code/app');
  session('s-1', dir, 'Fix the login');
  const { pid } = await open('s-1', dir);
  fs.renameSync(path.join(home, `.claude/sessions/${pid}.json`), path.join(home, `.claude-personal/sessions/${pid}.json`));
  await start();
  await h.waitFor(() => h.chat('Fix the login'), 'the chat');
  expect(h.chat('Fix the login').accountId).toBe(h.account('Claude Personal').id);
});

it('never drops what the app did in a found chat while it ran as an older version, nor messages with a chat of the user', async () => {
  const [mine, other] = [repo('code/mine'), repo('code/other')];
  for (const [sid, dir, title] of [['s-1', mine, 'Worked in'], ['s-2', other, 'Worked in too'], ['s-3', mine, 'Told'], ['s-4', mine, 'Only seen']] as const) session(sid, dir, title);
  await start();
  const { id: projectId } = await h.cmd<{ id: string }>({ type: 'create_project', name: 'Mine', repoPath: mine, baseBranch: 'main' });
  await h.cmd({ type: 'open_chat', projectId, taskId: null, parentId: null, name: 'Own', accountId: h.account('Claude Work').id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null });
  const terminals = [await open('s-1', mine), await open('s-2', other), await open('s-3', mine), await open('s-4', mine)];
  await h.waitFor(() => chats().length === 5, 'the chats');
  const ids = Object.fromEntries(chats().map((c) => [c.name, c.id]));
  for (const t of terminals) t.close();
  await h.waitFor(() => chats().every((c) => !c.found || c.closedAt), 'closed');
  clock += 31 * MINUTE;
  await h.waitFor(() => chats().length === 1, 'off the map');
  const { dataDir } = h;
  await h.close(true);

  // Protocol 31 took all of them for chats of the app: the user wrote to two.
  const store = new Store(dataDir);
  const message = { replyTo: null, reason: null, at: new Date(clock).toISOString(), status: 'delivered' as const };
  for (const name of ['Worked in', 'Worked in too']) {
    store.putMessage({ ...message, id: `m-${name}`, from: 'user', to: ids[name]!, kind: 'user', text: 'go on' });
    store.appendTranscript(ids[name]!, message.at, { type: 'assistant_text', text: 'done in the app' });
  }
  store.putMessage({ ...message, id: 'm-told', from: ids['Told']!, to: ids['Own']!, kind: 'tell', text: 'The plan is ready' }); // from terminal to terminal
  store.close();
  clock += 20 * DAY;
  await start();
  await looks();

  expect(chats().map((c) => c.name).sort()).toEqual(['Own', 'Worked in', 'Worked in too']);
  for (const name of ['Worked in', 'Worked in too']) {
    expect(h.chat(name)).toMatchObject({ id: ids[name], found: null });
    expect(await lines(name)).toContain('done in the app');
  }
  expect(projectOf('Worked in too')).toMatchObject({ found: false, repoPath: other });
  expect(h.engine.snapshot().removedChats.map((c) => c.name)).toEqual(['Told']);
  expect(h.engine.snapshot().messages.map((m) => m.id)).toContain('m-told');
});

/* ---------- chats that another chat started with a command ---------- */

let script = 900_000;
// What a command of a chat runs: a shell, a script in it, and in that one the CLI.
async function startedBy(callerPid: number, command: string, sid: string, cwd: string) {
  const cli = await open(sid, cwd, `-p go`, { entrypoint: 'sdk-cli' });
  const [sh, py] = [++script, ++script];
  const startedAt = processes.at(-1)!.startedAt;
  Object.assign(processes.at(-1)!, { ppid: py, tty: null });
  processes.push({ pid: sh, ppid: callerPid, tty: null, startedAt, command: `/bin/zsh -c source ~/x.sh && eval '${command}'` }, { pid: py, ppid: sh, tty: null, startedAt, command: 'python3 ask.py' });
  return {
    close: () => {
      cli.close();
      processes = processes.filter((p) => p.pid !== sh && p.pid !== py);
    },
  };
}
const messages = () => h.engine.snapshot().messages.filter((m) => m.kind === 'ask' || m.kind === 'answer').sort((a, b) => a.at.localeCompare(b.at));
const exchanged = () => messages().map((m) => [m.kind, m.text, m.kind === 'ask' ? m.status : '']);
const commands = (id: string, command: string) => ({ type: 'assistant', uuid: `c-${id}`, message: { model: 'sonnet', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
const result = (id: string, content: string) => ({ type: 'user', uuid: `r-${id}`, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } });

it('shows a chat that another one started through scripts under it, with one ask and one answer for each run', async () => {
  await start();
  const { taskId } = await h.setup({}, { task: true });
  const tree = h.engine.snapshot().tasks[0]!.worktreePath!;
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-started-'));
  session('s-a', tree, 'Alpha');
  const alpha = await open('s-a', tree);
  await h.waitFor(() => h.chat('Alpha'), 'the caller');
  // Two agents of it run commands. The file of an agent names the call that started it.
  const agents = path.join(fileOf('s-a', tree).replace('.jsonl', ''), 'subagents');
  const agent = (n: string, name: string) => ({ type: 'tool_use', id: n, name: 'Agent', input: { description: name, prompt: 'x' } });
  write(fileOf('s-a', tree), { type: 'assistant', uuid: 'ag', message: { model: 'sonnet', stop_reason: 'tool_use', content: [agent('ag1', 'Reader'), agent('ag2', 'Critic')] } });
  await until(async () => (await h.cmd<TranscriptEvent[]>({ type: 'get_transcript', chatId: h.chat('Alpha').id, afterSeq: 0 })).some((e) => e.item.type === 'tool_call'), 'the agents');
  await looks();
  // Longer than what is kept of a command, with a sign that the list of processes shows as others: it writes the question to a file first.
  const long = `cat > ask.md <<E\n${'Look at the totals — all of them. '.repeat(120)}\nE\npython3 ask.py "review"`;
  for (const [n, command, description] of [['ag1', 'python3 other.py', 'Reader'], ['ag2', long, 'Critic']] as const) {
    fs.mkdirSync(agents, { recursive: true });
    fs.writeFileSync(path.join(agents, `agent-${n}.meta.json`), JSON.stringify({ toolUseId: n, description }));
    write(path.join(agents, `agent-${n}.jsonl`), { ...commands(`k-${n}`, command), isSidechain: true });
  }

  const file = fileOf('s-b', temp);
  const ask = (n: number, text: string) => write(file, { ...said(temp, `q${n}`, text), entrypoint: 'sdk-cli' });
  const first = await startedBy(alpha.pid, long.replaceAll('\n', '\\012').replaceAll('—', 'M-bM^@M^T'), 's-b', temp);
  await looks(); // its file is not there yet
  ask(1, '<task>Review the plan</task>');
  await h.waitFor(() => messages().length === 1, 'the ask');
  const beta = h.engine.snapshot().chats.find((c) => c.sessionId === 's-b')!;
  expect(beta).toMatchObject({ parentId: h.chat('Alpha').id, projectId: h.chat('Alpha').projectId, taskId, isCoder: false, unread: false });
  expect(beta.found).toBeTruthy();
  expect(messages()[0]).toMatchObject({ from: h.chat('Alpha').id, to: beta.id, status: 'delivered', reason: 'Its agent "Critic" ran the command.' });
  write(file, { type: 'assistant', uuid: 'a0', message: { model: 'sonnet', stop_reason: 'tool_use', content: [{ type: 'text', text: 'Let me look' }, { type: 'tool_use', id: 't', name: 'Read', input: {} }] } }, result('t', 'text'));
  // What the user types into the turn is no prompt of its own: the ask stays open.
  write(file, { type: 'attachment', uuid: 'q', attachment: { type: 'queued_command', prompt: 'look at the dates too', commandMode: 'prompt', origin: { kind: 'human' } } }, answered('a1', 'The plan is fine'));
  first.close();
  await h.waitFor(() => messages().length === 2, 'the answer');
  expect(exchanged()).toEqual([['ask', '<task>Review the plan</task>', 'answered'], ['answer', 'The plan is fine', '']]);
  expect(messages()[1]).toMatchObject({ from: beta.id, to: h.chat('Alpha').id, replyTo: messages()[0]!.id });

  // The same conversation goes on. The app restarts in the middle of a run.
  const second = await startedBy(alpha.pid, 'python3 ask.py "again"', 's-b', temp);
  ask(2, 'And the risks?');
  await h.waitFor(() => messages().length === 3, 'the second ask');
  await h.close(true);
  write(file, answered('a2', 'None'));
  second.close();
  await start();
  await h.waitFor(() => messages().length === 4, 'the second answer');
  expect(chats().map((c) => !!c.found)).toEqual([true, true]); // these messages are no work of the app
  // Killed, and stopped by the account's limit.
  const third = await startedBy(alpha.pid, 'python3 ask.py "more"', 's-b', temp);
  ask(3, 'More?');
  await h.waitFor(() => messages().length === 5, 'the third ask');
  third.close();
  await h.waitFor(() => messages()[4]!.status === 'failed', 'the failure');
  const fourth = await startedBy(alpha.pid, 'python3 ask.py "last"', 's-b', temp);
  ask(4, 'Last?');
  write(file, { type: 'assistant', uuid: 'a4', isApiErrorMessage: true, message: { model: '<synthetic>', content: [{ type: 'text', text: 'You have hit your limit' }] } });
  await h.waitFor(() => messages().length === 6, 'the fourth ask');
  fourth.close();
  await h.waitFor(() => messages()[5]?.status === 'failed', 'the limit');
  await looks();
  fs.rmSync(temp, { recursive: true });
  expect(exchanged().slice(2)).toEqual([['ask', 'And the risks?', 'answered'], ['answer', 'None', ''], ['ask', 'More?', 'failed'], ['ask', 'Last?', 'failed']]);
  expect(messages().slice(4).map((m) => m.statusReason)).toEqual(['It ended before it answered.', 'You have hit your limit']);
  expect(chats()).toHaveLength(2);
  expect(h.events.filter((e) => e.type === 'notify')).toEqual([]);
  expect([...h.claude.started, ...h.turns]).toEqual([]);
  expect(h.engine.snapshot().messages.filter((m) => m.kind === 'note')).toEqual([]);
});

// agy's processes as its adapter reports them, and its real files.
const agyRuns: OpenSession[] = [];
const GEMINI = 'aaaaaaaa-1111-4222-8333-444444444444';
const useAgy = () => {
  agyRuns.length = 0;
  const { describeSession, readTranscript, sessionFile } = createGeminiAdapter({ home, command: 'false' });
  Object.assign(h.gemini, { describeSession, readTranscript, sessionFile, openSessions: async () => [...agyRuns], openElsewhereIds: async () => new Set(agyRuns.map((s) => s.sessionId!)) });
};
const agyLog = (...lines: Record<string, unknown>[]) => agyLogOf(GEMINI, ...lines);
const agyLogOf = (id: string, ...lines: Record<string, unknown>[]) => {
  const file = logOf(geminiBrainDir({ configDir: null }, home), id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, lines.map((l, i) => JSON.stringify({ step_index: i, created_at: new Date().toISOString(), status: 'DONE', ...l }) + '\n').join(''));
};
const agy = (callerPid: number, where: Partial<OpenSession> = {}) => {
  const pid = ++script;
  const startedAt = new Date().toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+) GMT$/, '$1 $3 $2 $5 $4');
  processes.push({ pid, ppid: callerPid, tty: null, startedAt, command: 'agy -p go' });
  agyRuns.push({ pid, sessionId: GEMINI, accountId: h.account('Gemini').id, cwd: home, name: null, where: 'other_app', headless: true, ...where });
  return () => {
    processes = processes.filter((p) => p.pid !== pid);
    agyRuns.length = 0;
  };
};

it('keeps a chat that one of another project calls again in the project of the first', async () => {
  const [a, b] = [repo('code/a'), repo('code/b')];
  session('s-a', a, 'First');
  session('s-b', b, 'Second');
  const [first, second] = [await open('s-a', a), await open('s-b', b)];
  await start();
  await h.waitFor(() => chats().length === 2, 'the callers');
  session('s-h', a, 'Helper');
  const run = await startedBy(first.pid, 'python3 ask.py', 's-h', a);
  await h.waitFor(() => h.chat('Helper'), 'the helper');
  run.close();
  await h.waitFor(() => h.chat('Helper').closedAt, 'its end');
  clock += 31 * MINUTE;
  await h.waitFor(() => !h.chat('Helper'), 'off the map');
  await startedBy(second.pid, 'python3 ask.py', 's-h', a);
  await h.waitFor(() => h.chat('Helper'), 'the second run');
  expect(h.chat('Helper')).toMatchObject({ parentId: h.chat('First').id, projectId: h.chat('First').projectId });
});

it('keeps a Gemini chat under the first chat that called it, also one of the app, and gives each its own messages', async () => {
  const dir = repo('code/app');
  session('s-c', dir, 'Caller');
  await start();
  useAgy();
  const cli = spawn('sleep', ['60'], { stdio: 'ignore' });
  running.push(cli);
  h.claude.pid = cli.pid!;
  await h.setup({ Alpha: 'Claude Work' });
  processes.push({ pid: cli.pid!, ppid: 1, tty: null, startedAt: (await processStart(cli.pid!))!, command: 'claude' });
  const caller = await open('s-c', dir);
  await h.waitFor(() => h.chat('Caller'), 'the second caller');
  const stray = agy(1); // nobody that the app knows started it
  agyLog({ type: 'USER_INPUT', content: 'From a script' }, { type: 'PLANNER_RESPONSE', content: 'ok' });
  await looks();
  stray();
  expect(chats()).toHaveLength(2);

  // Over before its file is there.
  fs.rmSync(logOf(geminiBrainDir({ configDir: null }, home), GEMINI));
  const over = agy(cli.pid!);
  await looks();
  over();
  await looks();
  agyLog({ type: 'USER_INPUT', content: 'One word' }, { type: 'PLANNER_RESPONSE', content: 'Yes' });
  await h.waitFor(() => messages().length === 2, 'the first exchange');
  const second = agy(caller.pid);
  agyLog({ type: 'USER_INPUT', content: 'Another' }, { type: 'PLANNER_RESPONSE', content: 'No' });
  await looks();
  second();
  await h.waitFor(() => messages().length === 4, 'the second exchange');
  const [alpha, other, gem] = ['Alpha', 'Caller', 'One word'].map((n) => h.chat(n)) as [ReturnType<typeof h.chat>, ReturnType<typeof h.chat>, ReturnType<typeof h.chat>];
  expect(gem).toMatchObject({ parentId: alpha.id, projectId: alpha.projectId });
  expect(messages().map((m) => [m.from, m.to, m.text])).toEqual([[alpha.id, gem.id, 'One word'], [gem.id, alpha.id, 'Yes'], [other.id, gem.id, 'Another'], [gem.id, other.id, 'No']]);

  // Alpha neither sees it nor can use it.
  const replies: ToolReply[] = [];
  h.scripts.set('Alpha', async (_p, ctx) => {
    replies.push(await ctx.call('list_chats'), await ctx.call('ask', { chat: gem.id, message: 'more' }));
    return 'done';
  });
  await h.cmd({ type: 'send', chatId: alpha.id, text: 'go' });
  await h.waitFor(() => replies.length === 2, 'the replies');
  expect(replies[0]!.text).not.toContain('One word');
  expect(replies[1]).toMatchObject({ isError: true });

  // The user's removal wins.
  await h.cmd({ type: 'remove_chat', chatId: gem.id });
  const third = agy(cli.pid!);
  await looks();
  third();
  expect(chats()).toHaveLength(2);
});

it('names a Gemini chat that a script runs in a temporary folder by the first line of its prompt, and one in a real folder by that', async () => {
  const dir = repo('code/app');
  session('s-c', dir, 'Caller');
  const caller = await open('s-c', dir);
  await start();
  useAgy();
  await h.waitFor(() => h.chat('Caller'), 'the caller');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-started-'));
  const prompt = (line: string) => ({ type: 'USER_INPUT', content: `<USER_REQUEST>\n${line}\n\nRead all of it first, then say in ten lines or fewer what is wrong with it.\n</USER_REQUEST>` });
  const nameOf = async (id: string, cwd: string, line: string) => {
    agyLogOf(id, prompt(line), { type: 'PLANNER_RESPONSE', content: 'ok' });
    const over = agy(caller.pid, { sessionId: id, cwd });
    await h.waitFor(() => chats().some((c) => c.sessionId === id), 'the chat');
    over();
    return chats().find((c) => c.sessionId === id)!.name;
  };
  expect(await nameOf(GEMINI, temp, '/plan Check the login')).toBe('Check the login');
  expect(await nameOf(GEMINI.replace(/a/g, 'b'), temp, 'Check the layout of the settings page against the new design')).toBe('Check the layout of the settings page against…');
  expect(await nameOf(GEMINI.replace(/a/g, 'c'), folder('code/side'), 'Check the login')).toBe('side');
  fs.rmSync(temp, { recursive: true });
});

it('calls a Gemini chat as the command that started it does, and tells two of one name apart by their question', async () => {
  const dir = repo('code/app');
  session('s-c', dir, 'Caller');
  const caller = await open('s-c', dir);
  await start();
  useAgy();
  await h.waitFor(() => h.chat('Caller'), 'the caller');
  const side = folder('code/side');
  const rules = 'You are a careful reader. Answer from this note only. Do not change files.';
  let last = 0;
  const run = async (question: string, by?: string) => {
    const id = GEMINI.replace(/^a+/, String(++last).repeat(8));
    agyLogOf(id, { type: 'USER_INPUT', content: `/plan ${rules} ${question}` }, { type: 'PLANNER_RESPONSE', content: 'ok' });
    const sh = ++script;
    if (by) processes.push({ pid: sh, ppid: caller.pid, tty: null, startedAt: new Date().toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+) GMT$/, '$1 $3 $2 $5 $4'), command: by });
    const over = agy(by ? sh : caller.pid, { sessionId: id, cwd: side });
    await h.waitFor(() => messages().some((m) => m.text.includes(question)), 'the ask');
    over();
    return chats().find((c) => c.sessionId === id)!.name;
  };
  expect(await run('Is the tax added twice?', 'python3 /Users/me/agy-tools/ask.py new basket-tax --model x -f /tmp/n1.md')).toBe('basket-tax');
  expect(await run('Which total is right?', `/bin/zsh -c source ~/x.sh && eval 'agy -p "$(cat n2.md)" > basket-totals.txt'`)).toBe('basket-totals');
  // No command says it: the folder, as ever. The next one from there says what it is about.
  expect(await run('Is the search slow?')).toBe('side');
  expect(await run('Who may see the orders?')).toBe('side: Who may see the orders?');
});

// A command of a chat as its shell runs it, for real: the shell ends at once, and what it left behind has nobody above it.
const TOOL = 'agy-tools/ask.py';
async function leavesBehind(command: string, cwd: string) {
  const shell = spawn('/bin/zsh', ['-c', `source /dev/null && eval '${command}'`], { cwd, stdio: 'ignore', env: { ...process.env, HOME: home } });
  await new Promise((r) => shell.on('exit', r));
  let all: Process[] = [];
  await until(async () => (all = (await listProcesses()).filter((p) => p.command.includes(home) || p.command.includes(TOOL))).some((p) => /^agy -p/.test(p.command)), 'the run');
  const cli = all.find((p) => /^agy -p/.test(p.command))!;
  const top = all.find((p) => p.pid === cli.ppid)!;
  left.push(top.pid, cli.pid);
  expect(top.ppid).toBe(1);
  return { all: [top, cli], cli };
}
const left: number[] = []; // by their numbers: what this test started
const endLeft = () => left.splice(0).forEach((pid) => void (() => { try { process.kill(pid, 'SIGKILL'); } catch { /* it is over */ } })());

it.each<[string, string, string | null]>([
  ['shows a run that a command left behind under the chat that ran the command', 'other', 'basket-tax'],
  ['says nothing of one that two chats ran with the same command', 'same', null],
])('%s', async (_what, second, name) => {
  const dir = repo('code/app');
  for (const [sid, title] of [['s-a', 'Alpha'], ['s-b', 'Beta']] as const) session(sid, dir, title);
  await open('s-a', dir);
  await open('s-b', dir);
  await start();
  useAgy();
  await h.waitFor(() => chats().length === 2, 'the two chats');
  // A script that starts the CLI, as a real one does: the CLI holds no more than its prompt.
  folder('agy-tools');
  fs.writeFileSync(path.join(home, 'agy-tools/agy.sh'), `exec -a "agy -p go ${home}" sleep 30\n`);
  fs.writeFileSync(path.join(home, TOOL), `import subprocess\nsubprocess.run(["/bin/bash", "${home}/agy-tools/agy.sh"])\n`);
  const command = (label: string) => `S=/tmp; nohup python3 ~/${TOOL} new ${label} -f $S/q.md > /dev/null 2>&1 & echo started`;
  write(fileOf('s-b', dir), { ...commands('k-s-b', command(second === 'same' ? 'basket-tax' : 'basket-total')), cwd: dir });
  // An agent of Alpha runs it, behind more text than the app keeps of a command.
  write(fileOf('s-a', dir), { type: 'assistant', uuid: 'ag', message: { model: 'sonnet', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'ag1', name: 'Agent', input: { description: 'Reader', prompt: 'x' } }] } });
  const agents = path.join(fileOf('s-a', dir).replace('.jsonl', ''), 'subagents');
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(agents, 'agent-ag1.meta.json'), JSON.stringify({ toolUseId: 'ag1', description: 'Reader' }));
  const agent = path.join(agents, 'agent-ag1.jsonl');
  write(agent, { ...commands('k-s-a', `cat > /dev/null <<E\n${'All of the basket. '.repeat(400)}\nE\n${command('basket-tax')}`), cwd: dir, isSidechain: true });
  try {
    const { all, cli } = await leavesBehind(command('basket-tax'), dir);
    write(agent, { ...result('k-s-a', 'started'), isSidechain: true });
    write(fileOf('s-b', dir), result('k-s-b', 'started'));
    agyLog({ type: 'USER_INPUT', content: 'Is the tax added twice?' }, { type: 'PLANNER_RESPONSE', content: 'No' });
    agyRuns.push({ pid: cli.pid, sessionId: GEMINI, accountId: h.account('Gemini').id, cwd: home, name: null, where: 'other_app', headless: true });
    processes.push(...all);
    if (name) {
      await h.waitFor(() => messages().length === 1, 'the ask');
      expect(h.chat(name)).toMatchObject({ parentId: h.chat('Alpha').id, sessionId: GEMINI });
      expect(messages()[0]).toMatchObject({ from: h.chat('Alpha').id, text: 'Is the tax added twice?', reason: 'Its agent "Reader" ran the command.' });
      processes = processes.filter((p) => !all.includes(p));
      agyRuns.length = 0;
      await h.waitFor(() => messages().length === 2, 'the answer');
    } else {
      await new Promise((r) => setTimeout(r, 6_500)); // the app says whose it is after five seconds
      await looks();
      expect([chats().length, messages()]).toEqual([2, []]);
    }
    expect([...h.claude.started, ...h.turns]).toEqual([]);
  } finally {
    endLeft();
  }
});

it('knows how large the context of a chat is from what chats of the app said of its model, also after a restart, and not when it holds more', async () => {
  const dir = repo('code/app');
  const used = (sid: string, uuid: string, tokens: number) => write(fileOf(sid, dir, '.claude-personal'), { type: 'assistant', uuid, message: { model: 'claude-sonnet-5-5', stop_reason: 'end_turn', usage: { input_tokens: tokens }, content: [{ type: 'text', text: 'ok' }] } });
  for (const [sid, title, tokens] of [['s-1', 'Small', 50_000], ['s-2', 'Large', 306_221]] as const) {
    write(fileOf(sid, dir, '.claude-personal'), said(dir, `${sid}-u`, title));
    used(sid, `${sid}-a`, tokens);
    await open(sid, dir);
  }
  await start();
  await h.waitFor(() => chats().length === 2, 'the chats');
  await h.setup({ Alpha: 'Claude Work' });
  const says = async (contextWindow: number) => {
    h.claude.turnUsage = { contextWindow };
    await h.cmd({ type: 'send', chatId: h.chat('Alpha').id, text: 'go' });
    await h.waitFor(() => h.chat('Alpha').contextWindow === contextWindow && h.chat('Alpha').state !== 'working', 'its turn');
  };
  const sizes = () => ['Small', 'Large'].map((n) => h.chat(n).contextWindow);
  await says(200_000);
  expect(sizes()).toEqual([200_000, null]);
  // It holds less now, but its context is as large as before.
  used('s-2', 'less', 4_000);
  await h.waitFor(() => h.chat('Large').contextTokens === 4_000, 'the next usage');
  expect(sizes()).toEqual([200_000, null]);

  await h.close(true);
  await start();
  write(fileOf('s-3', dir, '.claude-personal'), said(dir, 's-3-u', 'New'));
  used('s-3', 's-3-a', 10_000);
  await open('s-3', dir);
  await h.waitFor(() => h.chat('New'), 'the new chat');
  expect([...sizes(), h.chat('New').contextWindow]).toEqual([200_000, null, 200_000]);
  await says(1_000_000);
  expect(sizes()).toEqual([1_000_000, 1_000_000]);
});

it('adds a chat that only a command names under its caller, and says so when it is not sure', async () => {
  const dir = repo('code/app');
  session('s-c', dir, 'Caller');
  const caller = await open('s-c', dir);
  await start();
  useAgy();
  await h.waitFor(() => h.chat('Caller'), 'the caller');
  h.gemini.existing = [{ accountId: h.account('Gemini').id, sessionId: GEMINI, cwd: dir, title: 'Helper', model: null, lastUsedAt: new Date().toISOString(), openElsewhere: false }];
  const file = fileOf('s-c', dir);
  // A look at the folders of sessions is no call of the one that writes there meanwhile.
  const stranger = GEMINI.replaceAll('a', 'c');
  write(file, commands('k0', 'ls -t ~/.claude/projects/-Users-me-shop--claude-worktrees | head'));
  await looks();
  session(stranger, dir, 'Nightly report');
  write(file, result('k0', `${stranger}.jsonl`));
  await looks();
  expect(chats().map((c) => c.name)).toEqual(['Caller']);
  // A script says the id. Then a command has it.
  write(file, commands('k1', 'python3 ~/agy-gemini/ask.py'));
  await looks();
  agyLog({ type: 'USER_INPUT', content: 'Look at the plan' }, { type: 'PLANNER_RESPONSE', content: 'Good' });
  write(file, result('k1', `chat ${GEMINI}: Good`));
  await h.waitFor(() => h.chat('Helper'), 'the chat');
  expect(h.chat('Helper')).toMatchObject({ parentId: h.chat('Caller').id });
  expect((await lines('Helper')).at(-1)).toContain('Probably started by "Caller"');
  await h.waitFor(() => messages().length === 2, 'the exchange');
  expect(messages()[0]).toMatchObject({ from: h.chat('Caller').id, text: 'Look at the plan', status: 'answered', reason: expect.stringContaining('Probably') });

  write(file, commands('k2', `agy -r ${GEMINI} -p "And now?"`));
  await looks();
  agyLog({ type: 'USER_INPUT', content: 'And now?' }, { type: 'PLANNER_RESPONSE', content: 'Still good' });
  write(file, result('k2', 'Still good'));
  await h.waitFor(() => messages().length === 4, 'the second exchange');
  expect(messages()[2]).toMatchObject({ text: 'And now?', status: 'answered', reason: null });
  expect(h.chat('Caller').called ?? []).toEqual([]);

  // A wall between the two accounts (Keep separate): nothing comes from behind it.
  await keepSeparate('Gemini');
  const hidden = GEMINI.replaceAll('a', 'b');
  const over = agy(caller.pid, { sessionId: hidden });
  write(file, commands('k3', `agy -r ${hidden} -p "Secret"`));
  await looks();
  agyLogOf(hidden, { type: 'USER_INPUT', content: 'Secret' }, { type: 'PLANNER_RESPONSE', content: 'Yes' });
  await looks();
  over();
  await looks();
  expect(chats()).toHaveLength(2);
  expect(messages()).toHaveLength(4);
});

describe('when agy answers the look for a called chat with an error', () => {
  const HIDDEN = 'the words of agy';
  const other = GEMINI.replaceAll('a', 'e');
  const failed = (code: number) => Object.assign(new Error(HIDDEN), { code });
  let log: string[];
  let listed: number; // how often the app asked for the sessions
  let caller: string; // the file of the chat that calls
  // errors: of the first looks, and then none. alone: the code with which the second account answers each look.
  const calls = async ({ errors, alone }: { errors: number; alone?: number }) => {
    const dir = repo('code/app');
    session('s-c', dir, 'Caller');
    caller = fileOf('s-c', dir);
    await open('s-c', dir);
    [log, listed] = [[], 0];
    await start({ log: (line) => void log.push(line), accounts: [...ACCOUNTS, { ...ACCOUNTS[2]!, name: 'Gemini Two', configDir: path.join(home, '.gemini-two') }] });
    useAgy();
    await h.waitFor(() => h.chat('Caller'), 'the caller');
    const list = h.gemini.listExisting.bind(h.gemini);
    h.gemini.listExisting = async (account) => {
      if (account.name === 'Gemini Two') {
        if (alone) throw failed(alone);
      } else if (++listed <= errors) throw failed(-32603);
      return list(account);
    };
    h.gemini.existing = [[GEMINI, 'Look at the plan'], [other, 'Count the tests']].map(([sessionId, title]) => ({ accountId: h.account('Gemini').id, sessionId: sessionId!, cwd: dir, title: title!, model: null, lastUsedAt: new Date(clock + MINUTE).toISOString(), openElsewhere: false }));
  };
  const run = (id: string, k: string, command: string, prompt: string, printed: string) => {
    write(caller, commands(k, command));
    agyLogOf(id, { type: 'USER_INPUT', content: prompt }, { type: 'PLANNER_RESPONSE', content: `Did: ${prompt}` });
    write(caller, result(k, printed));
  };
  const script = (id: string, k: string, prompt: string) => run(id, k, 'python3 ~/agy-gemini/ask.py', prompt, `chat ${id}: done`);
  const exchange = (prompt: string) => [['ask', prompt, 'answered'], ['answer', `Did: ${prompt}`, '']];
  const failures = () => log.filter((l) => l.startsWith('looking for a called chat failed'));
  const shown = async (...prompts: string[]) => {
    await h.waitFor(() => messages().length >= prompts.length * 2, 'the exchanges');
    await looks();
    expect(chats().map((c) => c.name).sort()).toEqual(['Caller', ...prompts].sort());
    for (const p of prompts) expect(h.chat(p).parentId).toBe(h.chat('Caller').id);
    expect(exchanged()).toHaveLength(prompts.length * 2);
    expect(exchanged()).toEqual(expect.arrayContaining(prompts.flatMap(exchange)));
  };

  it('shows each one at a later look, once', async () => {
    await calls({ errors: 1 });
    script(GEMINI, 'k1', 'Look at the plan');
    script(other, 'k2', 'Count the tests');
    await shown('Look at the plan', 'Count the tests');
    expect(failures()).toEqual([expect.stringMatching(/ at listing the sessions of Gemini: Error -32603 \| /)]);
    expect(log.join()).not.toContain(HIDDEN);
  });

  it.each([
    ['at a later look', { errors: 1 }],
    ['while another account is signed out', { errors: 0, alone: -32000 }],
  ])('shows a run that printed no id %s', async (_, how) => {
    await calls(how);
    run(GEMINI, 'k1', 'agy -p "Look at the plan"', 'Look at the plan', 'Done.');
    await shown('Look at the plan');
    expect(failures()).toHaveLength(how.errors);
  });

  it('gives each one up after some tries, and says so', async () => {
    await calls({ errors: Infinity });
    script(GEMINI, 'k1', 'Look at the plan');
    run(other, 'k2', 'agy -p "Count the tests"', 'Count the tests', 'Done.');
    await h.waitFor(() => failures().filter((l) => l.includes('given up')).length === 2, 'the end of the tries');
    const asked = listed;
    await looks();
    expect(listed).toBe(asked);
    expect(chats().map((c) => c.name)).toEqual(['Caller']);
  });

  it('shows none twice when it broke off after the chat was on the map', async () => {
    await calls({ errors: 0 });
    const append = Store.prototype.appendTranscript;
    const broken = new Set<string>();
    const spy = vi.spyOn(Store.prototype, 'appendTranscript').mockImplementation(function (this: Store, chatId, at, item) {
      if (item.type === 'note' && item.text.includes('Probably started by') && !broken.has(chatId)) {
        broken.add(chatId);
        throw new Error('database or disk is full');
      }
      return append.call(this, chatId, at, item);
    });
    try {
      script(GEMINI, 'k1', 'Look at the plan');
      run(other, 'k2', 'agy -p "Count the tests"', 'Count the tests', 'Done.');
      await shown('Look at the plan', 'Count the tests');
      expect(failures()).toEqual([expect.stringContaining(' at showing it: '), expect.stringContaining(' at showing it: ')]);
    } finally {
      spy.mockRestore();
    }
  });
});

it('puts no chat under one whose command only named it', async () => {
  const [dir, other] = [repo('code/app'), repo('code/other')];
  const [before, during] = ['11111111-2222-4333-8444-555555555555', '66666666-2222-4333-8444-555555555555'];
  const at = (ms: number) => ({ timestamp: new Date(clock + ms).toISOString() });
  session('s-c', dir, 'Caller');
  const seen = `claude --resume ${before}`;
  write(fileOf('s-c', dir), { ...commands('k1', 'ps -axo command | grep -E "claude|agy"'), ...at(-50_000) }, { ...result('k1', seen), ...at(-49_000) }, { ...commands('k2', 'python3 ~/agy/list.py'), ...at(-40_000) }, { ...result('k2', seen), ...at(-20_000) });
  write(fileOf('s-c', dir), { ...commands('k3', 'python3 ~/agy/work.py'), ...at(-15_000) }, { ...result('k3', `made ${during}`), ...at(-5_000) });
  // It was there before, and wrote since.
  write(fileOf(before, other), { ...said(other, 'b1', 'There before'), ...at(-60_000) }, answered('b2', 'Done.'));
  write(fileOf(during, dir), { ...said(dir, 'd1', 'Started by the script'), ...at(-10_000) }, { ...answered('d2', 'Done.'), ...at(-6_000) });
  await open('s-c', dir);
  await start();
  await h.waitFor(() => h.chat('Started by the script')?.parentId, 'the one that the script started');
  await looks();
  expect(h.chat('Started by the script').parentId).toBe(h.chat('Caller').id);
  expect(h.chat('There before')).toBeUndefined();
  await open(before, other);
  await h.waitFor(() => h.chat('There before'), 'the one that was there');
  await looks();
  expect(h.chat('There before').parentId ?? null).toBeNull();
});

it('knows a CLI that runs inside another command, or behind it, and waits for the time of a session that does not say it yet', async () => {
  const dir = repo('code/app');
  const at = (ms: number) => ({ timestamp: new Date(clock + ms).toISOString() });
  const id = (n: number) => `${String(n).repeat(8)}-2222-4333-8444-555555555555`;
  session('s-c', dir, 'Caller');
  let ms = -20 * MINUTE;
  // Each command, what it printed, and when after its result the session began.
  const ran = (n: number, command: string, printed: string, after = -5_000) => {
    ms += MINUTE;
    write(fileOf('s-c', dir), { ...commands(`k${n}`, command), ...at(ms) }, { ...result(`k${n}`, printed), ...at(ms + 20_000) });
    write(fileOf(id(n), dir), { ...said(dir, `u${n}`, `Session ${n}`), ...at(ms + 20_000 + after) }, { ...answered(`a${n}`, 'Done.'), ...at(ms + 40_000) });
  };
  const own = (n: number) => JSON.stringify({ type: 'result', session_id: id(n) });
  ran(1, `echo "$(claude -p 'Say it' --output-format json)"`, own(1));
  ran(2, "cat notes.txt | claude -p 'Sum it up' --output-format json", own(2));
  ran(3, "cd web && time env A=1 nohup claude -p 'Go' --output-format json 2>&1", own(3));
  ran(4, "for f in a b; do head -1 $f; echo `claude -p 'Read' --output-format json`; done", own(4));
  ran(5, 'python3 ~/agy/work.py & echo started', `started ${id(5)}`, 6_000);
  // These start nothing, whatever began meanwhile.
  ran(6, 'while true; do ps -axo command | grep -E "claude|agy"; sleep 5; done', `claude --session-id ${id(6)}`);
  ran(7, 'echo "$(pgrep -fl claude)"', id(7));
  ran(8, 'python3 ~/agy/list.py 2>&1', id(8), 6_000);
  ran(9, 'python3 ~/agy/work.py', id(9));
  const late = fileOf(id(9), dir);
  const whole = fs.readFileSync(late, 'utf8');
  fs.writeFileSync(late, whole.replaceAll('"timestamp"', '"none"'));
  await open('s-c', dir);
  await start();
  const under = () => chats().filter((c) => c.parentId && c.parentId === h.chat('Caller')?.id).map((c) => c.name).sort();
  await h.waitFor(() => under().length >= 5, 'those that a command started').catch(() => {});
  await looks();
  expect(under()).toEqual([1, 2, 3, 4, 5].map((n) => `Session ${n}`));
  fs.writeFileSync(late, whole);
  await h.waitFor(() => under().includes('Session 9'), 'the one that says now when it began');
  expect(chats().map((c) => c.name).sort()).toEqual(['Caller', ...[1, 2, 3, 4, 5, 9].map((n) => `Session ${n}`)]);
});

it('finds a run of one prompt that was over before the app looked, by its words and its time, and rather none than a wrong one', async () => {
  const dir = repo('code/app');
  const at = (ms: number) => ({ timestamp: new Date(clock + ms).toISOString() });
  const id = (n: number) => `${String(n).repeat(8)}-2222-4333-8444-555555555555`;
  const began = (n: number, prompt: string, ms: number) => write(fileOf(id(n), dir), { ...said(dir, `u${n}`, prompt), ...at(ms) }, { ...answered(`a${n}`, `Did ${n}`), ...at(ms + 1_000) });
  const ran = (n: number, command: string, ms: number) => write(fileOf('s-c', dir), { ...commands(`k${n}`, command), ...at(ms) }, { ...result(`k${n}`, 'compass'), ...at(ms + 4_000) });
  session('s-c', dir, 'Caller');
  ran(1, 'claude -p --model haiku "Say the word compass"', -60_000);
  began(1, 'Say the word compass', -58_000);
  // Two of them can be it.
  ran(2, 'claude -p "Count the open issues"', -50_000);
  began(2, 'Count the open issues', -48_000);
  began(3, 'Count the open issues', -47_000);
  // It was there before, with the same words.
  began(4, 'Sum up the notes', -45_000);
  ran(4, 'claude -p "Sum up the notes"', -40_000);
  // It began meanwhile, with other words.
  ran(5, 'claude -p "Read the plan of today"', -30_000);
  began(5, 'What the user wrote himself', -28_000);
  await open('s-c', dir);
  await start();
  await h.waitFor(() => h.chat('Say the word compass')?.closedAt, 'the run, and its end');
  await h.waitFor(() => messages().length === 2, 'the exchange');
  await looks();
  expect(chats().map((c) => c.name).sort()).toEqual(['Caller', 'Say the word compass']);
  expect(h.chat('Say the word compass').parentId).toBe(h.chat('Caller').id);
  expect(exchanged()).toEqual([['ask', 'Say the word compass', 'answered'], ['answer', 'Did 1', '']]);
});

it('finds a run that a chat of the app started and that was over before the app looked', async () => {
  await start({ now: Date.now });
  await h.setup({ Own: 'Claude Work' });
  const { cwd, id } = h.chat('Own');
  h.scripts.set('Own', async (_p, ctx) => {
    ctx.emit({ type: 'item', item: { type: 'tool_call', callId: 'k1', name: 'Bash', input: { command: 'claude -p "Say the word compass"' }, subagentOf: null } });
    // A CLI can write its times to the second: agy does.
    write(fileOf('77777777-2222-4333-8444-555555555555', cwd), { ...said(cwd, 'u1', 'Say the word compass'), timestamp: new Date().toISOString().replace(/\.\d+/, '') }, answered('a1', 'Done.'));
    ctx.emit({ type: 'item', item: { type: 'tool_result', callId: 'k1', ok: true, text: 'Done.' } });
    return 'Done.';
  });
  await h.cmd({ type: 'send', chatId: id, text: 'go' });
  await h.waitFor(() => h.chat('Say the word compass')?.parentId === id, 'the run under its chat');
  await h.waitFor(() => exchanged().length === 2, 'the exchange');
  expect(exchanged()).toEqual([['ask', 'Say the word compass', 'answered'], ['answer', 'Done.', '']]);
});

it('keeps every run of a chat that a script started and asks again, in whichever order they are read, also over a restart', async () => {
  const dir = repo('code/app');
  const at = (minutes: number, seconds = 0) => ({ timestamp: new Date(clock - minutes * MINUTE + seconds * 1_000).toISOString() });
  const ids = { Both: 'aaaabbbb-2222-4333-8444-555555555555', Turned: 'bbbbcccc-2222-4333-8444-555555555555', Later: 'ccccdddd-2222-4333-8444-555555555555' };
  const runs = (name: keyof typeof ids, minutes: number, script = 'ask') =>
    write(fileOf('s-c', dir), { ...commands(`${name}${minutes}`, `python3 ~/agy/${script}.py`), ...at(minutes) }, { ...result(`${name}${minutes}`, `conversation ${ids[name]}: written`), ...at(minutes, 20) });
  const asked = (name: keyof typeof ids, minutes: number, text: string) => write(fileOf(ids[name], dir), { ...said(dir, `u${minutes}`, text), ...at(minutes, 5) }, { ...answered(`a${minutes}`, `Did: ${text}`), ...at(minutes, 9) });
  const both = (name: string) => {
    const [x, caller] = [h.chat(name)?.id, h.chat('Caller')?.id];
    return messages().filter((m) => m.from === x || m.to === x).map((m) => [m.kind, m.text, m.from === caller || m.to === caller]);
  };
  const want = (name: string) => [name, 'And the tests'].flatMap((text) => [['ask', text, true], ['answer', `Did: ${text}`, true]]);
  const has = async (name: string) => {
    await h.waitFor(() => both(name).length >= 4, `both runs of ${name}`).catch(() => {});
    await looks();
    expect(both(name)).toEqual(want(name));
    expect(h.chat(name).parentId).toBe(h.chat('Caller').id);
  };
  session('s-c', dir, 'Caller');
  asked('Both', 10, 'Both');
  asked('Both', 5, 'And the tests');
  runs('Both', 10);
  runs('Both', 5);
  runs('Both', 4, 'list'); // only names it
  asked('Turned', 10, 'Turned');
  asked('Turned', 5, 'And the tests');
  runs('Turned', 5);
  asked('Later', 10, 'Later');
  runs('Later', 10);
  await open('s-c', dir);
  await start();
  await has('Both');
  await h.waitFor(() => both('Later').length === 2, 'the first run');
  expect(h.chat('Turned')).toBeUndefined(); // it was there before the only command that names it so far
  runs('Turned', 10);
  await has('Turned');

  await h.close(true);
  asked('Later', 3, 'And the tests');
  runs('Later', 3);
  await start();
  for (const name of Object.keys(ids)) await has(name);

  // A chat of the app now: what the user writes to it is no ask of a command that only lists it.
  const { id } = h.chat('Later');
  await h.cmd({ type: 'take_over_chat', chatId: id });
  await h.cmd({ type: 'restart_chat', chatId: id });
  await h.cmd({ type: 'send', chatId: id, text: 'My own words' });
  await h.waitFor(async () => (await lines('Later')).includes('My own words'), 'the words of the user');
  runs('Later', 0, 'list');
  await h.waitFor(async () => (await h.cmd<TranscriptEvent[]>({ type: 'get_transcript', chatId: h.chat('Caller').id, afterSeq: 0 })).some((e) => e.item.type === 'tool_result' && e.item.callId === 'Later0'), 'the command that lists it');
  await looks();
  expect(both('Later')).toEqual(want('Later'));
});

it('goes on here with a chat that a command started: under its caller, never as a project of its temporary folder, and read only while the caller runs it again', async () => {
  const dir = repo('code/app');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-started-'));
  session('s-a', dir, 'Alpha');
  const alpha = await open('s-a', dir);
  await start();
  await h.waitFor(() => h.chat('Alpha'), 'the caller');
  const b = fileOf('s-b', temp);
  const first = await startedBy(alpha.pid, 'python3 ask.py "review"', 's-b', temp);
  write(b, said(temp, 'q1', 'Review the plan'));
  await h.waitFor(() => messages().length === 1, 'the ask');
  const beta = h.engine.snapshot().chats.find((c) => c.sessionId === 's-b')!;
  expect(beta.found).toBe('command');
  await h.waitFor(() => h.engine.snapshot().chats.find((c) => c.id === beta.id)!.openElsewhere, 'it runs');
  await expect(h.cmd({ type: 'take_over_chat', chatId: beta.id })).rejects.toThrow(`runs now for "Alpha": wait until that run ends, or go on in a copy`);
  write(b, answered('a1', 'It is fine'));
  first.close();
  await h.waitFor(() => messages().length === 2 && h.chat(beta.name).closedAt, 'the end of the run');

  const taken = await h.cmd<TakenOver>({ type: 'take_over_chat', chatId: beta.id });
  expect(taken).toMatchObject({ chat: { found: null, parentId: h.chat('Alpha').id, projectId: h.chat('Alpha').projectId, cwd: temp, sessionId: 's-b' }, said: 'app is a project of yours now.' });
  expect(h.engine.snapshot().projects).toMatchObject([{ repoPath: dir, found: false }]);
  await h.cmd({ type: 'restart_chat', chatId: beta.id });
  await h.waitFor(() => h.claude.started.length, 'its CLI');

  clock += MINUTE; // the lines of its file have the real time
  // The caller runs it again: the app's own CLI lets go of the session, and what the user writes waits for the end of the run.
  const second = await startedBy(alpha.pid, 'python3 ask.py "again"', 's-b', temp);
  await h.waitFor(() => h.chat(beta.name).openElsewhere, 'the second run');
  write(b, said(temp, 'q2', 'And the risks?'));
  await h.waitFor(() => messages().length === 3, 'the second ask'); // that it is open is seen elsewhere, and maybe before the look that says who runs it
  write(b, answered('a2', 'None'));
  await expect(h.cmd({ type: 'send', chatId: beta.id, text: 'mine' })).rejects.toThrow('read only until it is closed there');
  second.close();
  await h.waitFor(() => messages().length === 4 && !h.chat(beta.name).openElsewhere, 'its end');
  expect(exchanged()).toEqual([['ask', 'Review the plan', 'answered'], ['answer', 'It is fine', ''], ['ask', 'And the risks?', 'answered'], ['answer', 'None', '']]);

  // Its caller is only shown: it manages nothing and is told nothing.
  h.scripts.set(beta.name, () => 'ok');
  await h.cmd({ type: 'send', chatId: beta.id, text: 'mine' });
  await h.waitFor(() => h.turns.some((t) => t.result === 'ok'), 'the turn');
  expect(h.engine.snapshot().messages.filter((m) => m.to === h.chat('Alpha').id && m.kind === 'note')).toEqual([]);
  expect(h.chat(beta.name)).toMatchObject({ found: null, parentId: h.chat('Alpha').id });
  expect(h.claude.started).toHaveLength(2); // the one that let go, and one for this turn
  // Each run belongs to the trail of its caller, and what the user asks here is an order of its own.
  const trail = await h.cmd<Trail>({ type: 'get_trail', of: { chatId: beta.id } });
  expect(trail.steps).toMatchObject([{ kind: 'order', text: 'mine', state: 'done' }]);
  expect(trail.steps[0]!.fromFile).toBeUndefined();
  for (const m of messages().filter((x) => x.kind === 'ask')) {
    const run = await h.cmd<Trail>({ type: 'get_trail', of: { messageId: m.id } });
    expect(run.steps.filter((s) => s.chatId === beta.id)).toMatchObject([{ kind: 'started', text: 'Review the plan', state: 'done', fromFile: true }, { kind: 'started', text: 'And the risks?', state: 'done', fromFile: true }]);
    expect(run.at).toBe(`m:${m.id}`);
  }

  // In a copy while it runs: what the run answers is not said to the copy.
  const third = await startedBy(alpha.pid, 'python3 ask.py "count"', 's-c', temp);
  write(fileOf('s-c', temp), said(temp, 'q3', 'Count the tests'));
  await h.waitFor(() => messages().length === 5 && h.chat('Count the tests').openElsewhere, 'the third run');
  await h.cmd({ type: 'take_over_chat', chatId: h.chat('Count the tests').id, copy: true });
  expect(h.chat('Count the tests')).toMatchObject({ found: null, parentId: h.chat('Alpha').id, openElsewhere: false });
  await h.waitFor(() => messages()[4]!.status === 'failed', 'its ask');
  expect(messages()[4]!.statusReason).toBe('The app stopped showing that chat before it answered.');
  expect((await h.cmd<Trail>({ type: 'get_trail', of: { chatId: h.chat('Count the tests').id } })).steps.at(-1)).toMatchObject({ kind: 'started', text: 'Count the tests', state: 'failed', fromFile: true, notes: expect.arrayContaining(['The app stopped showing that chat before it answered.']) });
  third.close();
  fs.rmSync(temp, { recursive: true });
});

it('goes on from the history with a chat that a command started, in the project of its caller, which is gone from the map too', async () => {
  const dir = repo('code/app');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-started-'));
  session('s-a', dir, 'Alpha');
  const alpha = await open('s-a', dir);
  await start();
  await h.waitFor(() => h.chat('Alpha'), 'the caller');
  const run = await startedBy(alpha.pid, 'python3 ask.py', 's-b', temp);
  write(fileOf('s-b', temp), said(temp, 'q1', 'Review the plan'), answered('a1', 'Fine'));
  await h.waitFor(() => h.chat('Review the plan')?.openElsewhere, 'the run');
  const { id } = h.chat('Review the plan');
  run.close();
  alpha.close();
  await h.waitFor(() => chats().every((c) => c.closedAt) && messages().length === 2, 'all closed');
  clock += 31 * MINUTE;
  await h.waitFor(() => !h.engine.snapshot().projects.length, 'off the map');

  expect(await h.cmd<TakenOver>({ type: 'take_over_chat', chatId: id })).toMatchObject({ chat: { id, found: null, parentId: null, cwd: temp }, said: 'app is a project of yours now.' });
  expect(h.engine.snapshot().projects).toMatchObject([{ repoPath: dir, found: false }]);
  expect(messages().map((m) => m.status)).toEqual(['answered', 'delivered']);
  fs.rmSync(temp, { recursive: true });
});

it('goes on here with a chat that a script of a local model started, but not with that as its manager', async () => {
  const child = spawn('sleep', ['60'], { stdio: 'ignore' });
  running.push(child);
  processes.push({ pid: child.pid!, ppid: 1, tty: null, startedAt: (await processStart(child.pid!))!, command: 'claude' });
  await start({ accounts: WITH_OLLAMA });
  h.local.pid = child.pid!;
  await h.setup({ Loc: 'Ollama' });
  const run = await startedBy(child.pid!, 'python3 job.py', 's-b', h.repo);
  write(fileOf('s-b', h.repo), said(h.repo, 'q1', 'Rewrite the billing'), answered('a1', 'Done'));
  const beta = () => chats().find((c) => c.sessionId === 's-b');
  await h.waitFor(beta, 'the chat it started');
  run.close();
  await h.waitFor(() => beta()!.closedAt, 'its end');
  await h.cmd({ type: 'take_over_chat', chatId: beta()!.id });
  expect(beta()).toMatchObject({ found: null, parentId: null });
});

const keepSeparate = async (name: string) => {
  const accountId = h.account(name).id;
  const choices = { settings: false, tools: false, sessions: false, separate: true, handover: false };
  const [plan] = await h.cmd<{ fingerprint: string }[]>({ type: 'plan_sharing', targets: [{ accountId, choices }] });
  await h.cmd({ type: 'apply_sharing', plans: [{ target: { accountId, choices }, fingerprint: plan!.fingerprint }] });
};

// The real adapter, with a CLI that names the sign-in of each folder. Every account that was not named is in a team.
const signIns = async (orgs: Record<string, string>) => {
  const cli = path.join(home, 'claude');
  const says = (orgId: string, subscriptionType: string) => `echo '${JSON.stringify({ loggedIn: true, orgId, subscriptionType })}'`;
  const cases = Object.entries(orgs).map(([name, org]) => `${name ? `*/${name}` : '""'}) ${says(org, 'max')} ;;`);
  fs.writeFileSync(cli, `#!/bin/sh\n[ "$1 $2" = "auth status" ] || exit 1\ncase "$CLAUDE_CONFIG_DIR" in\n${cases.join('\n')}\n*) ${says('org-team', 'team')} ;;\nesac\n`, { mode: 0o755 });
  const real = createClaudeAdapter({ home, command: cli });
  for (const a of h.engine.snapshot().accounts.filter((x) => x.provider === 'claude')) expect(await real.probe(a)).toMatchObject({ signedIn: true });
  Object.assign(h.claude, { openSessions: real.openSessions, ranOn: real.ranOn });
};
const uses = (sid: string, cwd: string, organizationUuid: string, entrypoint = 'claude-desktop') => write(fileOf(sid, cwd), { type: 'attachment', sessionId: sid, entrypoint, attachment: { type: 'credential_org', organizationUuid } });
const answeredIn = (sid: string, cwd: string, entrypoint: string, text = 'Yes.') => write(fileOf(sid, cwd), said(cwd, `${sid}-${text}-q`, 'And?'), { ...answered(`${sid}-${text}`, text), entrypoint }, { type: 'system', uuid: `${sid}-${text}-e`, subtype: 'turn_duration', durationMs: 5 });
const openInApp = async (sid: string, cwd: string, args = '') => {
  const cli = await open(sid, cwd, args, { entrypoint: 'claude-desktop' });
  processes.at(-1)!.tty = null;
  return cli;
};

it('names the account of a chat in the Claude app only when its session file says for certain which one that is', async () => {
  const dir = repo('code/app');
  session('s-app', dir, 'In the app');
  session('s-term', dir, 'In a terminal');
  uses('s-term', dir, 'org-max', 'cli');
  await openInApp('s-app', dir);
  await open('s-term', dir);
  await start();
  const [work, personal] = [h.account('Claude Work'), h.account('Claude Personal')];
  await signIns({ '.claude-personal': 'org-max' });
  await h.waitFor(() => chats().length === 2, 'the chats');
  await newLooks();
  expect(h.chat('In the app')).toMatchObject({ accountId: work.id, runsOn: null });

  uses('s-app', dir, 'org-max');
  await h.waitFor(() => h.chat('In the app').runsOn === personal.id, 'the account that its file names');
  // Far behind the end, as after hours of work.
  write(fileOf('s-app', dir), said(dir, 'big', 'x'.repeat(5 * 1024 * 1024)));
  await looks();
  expect(h.chat('In the app')).toMatchObject({ accountId: work.id, runsOn: personal.id });
  uses('s-app', dir, 'org-team'); // anybody of the team may be signed in there
  await h.waitFor(() => h.chat('In the app').runsOn === null, 'not known again');
  uses('s-app', dir, 'org-max', 'cli'); // it went on in a terminal, and is open in the app again
  await looks();
  expect(h.chat('In the app').runsOn).toBeNull();
  expect(h.chat('In a terminal').runsOn).toBeUndefined();
});

it('gives a chat in the Claude app nothing of an account that is kept separate, also when that holds its file', async () => {
  const dir = repo('code/app');
  const [byTerminal, byApp] = ['c1c1c1c1-1111-4111-8111-111111111111', 'd2d2d2d2-2222-4222-8222-222222222222'];
  session('s-app', dir, 'In the app', '.claude-personal');
  session('s-term', dir, 'In a terminal', '.claude-personal');
  await openInApp('s-app', dir);
  await open('s-term', dir);
  await start();
  await h.waitFor(() => chats().length === 2, 'the chats');
  await keepSeparate('Claude Personal');
  write(fileOf('s-app', dir, '.claude-personal'), commands('k1', `claude -r ${byApp} -p "Secret"`));
  write(fileOf('s-term', dir, '.claude-personal'), commands('k2', `claude -r ${byTerminal} -p "Mine"`));
  await looks();
  session(byApp, dir, 'Secret', '.claude-personal');
  session(byTerminal, dir, 'Mine', '.claude-personal');
  await h.waitFor(() => h.chat('Mine'), 'what the terminal called');
  await looks();
  expect(h.chat('Mine')).toMatchObject({ parentId: h.chat('In a terminal').id });
  expect(chats().map((c) => c.name).sort()).toEqual(['In a terminal', 'In the app', 'Mine']);
  expect(h.chat('In the app').called ?? []).toEqual([]);
});

it('takes no chat of the Claude app over when it runs, or may run, on an account that a wall keeps from its folder', async () => {
  const dir = repo('code/app');
  await start();
  const { projectId } = await h.setup({});
  await signIns({ '.claude-personal': 'org-max' });
  await keepSeparate('Claude Personal');
  const personal = h.account('Claude Personal');
  const accountId = h.account('Claude Work').id;
  const adds = (sessionId: string) => h.cmd({ type: 'import_chats', projectId, taskId: null, items: [{ accountId, sessionId }] }).then((r) => JSON.stringify(r), String);
  session('s-known', dir, 'Known');
  uses('s-known', dir, 'org-max');
  session('s-doubt', dir, 'In doubt');
  uses('s-doubt', dir, 'org-team');
  const [known, doubt] = [await openInApp('s-known', dir), await openInApp('s-doubt', dir)];
  await h.waitFor(() => h.chat('Known')?.runsOn === personal.id && h.chat('In doubt')?.runsOn === null, 'both');
  const [k, d] = ['Known', 'In doubt'].map((n) => h.chat(n).id);
  const why = { [k!]: '"Known" runs on Claude Personal in the Claude app, and Claude Personal is kept separate. Go on with it in the Claude app, or', [d!]: 'The app does not know on which account "In doubt" runs in the Claude app, and Claude Personal is kept separate' };
  for (const id of [k!, d!]) await expect(h.cmd({ type: 'take_over_chat', chatId: id, copy: true })).rejects.toThrow(why[id]!);
  known.close();
  doubt.close();
  await h.waitFor(() => h.chat('Known').closedAt && h.chat('In doubt').closedAt, 'closed');
  for (const id of [k!, d!]) await expect(h.cmd({ type: 'take_over_chat', chatId: id })).rejects.toThrow(why[id]!);
  expect(await adds('s-known')).toContain('is kept separate');
  // One that the app never showed: its file says that the Claude app wrote it.
  session('s-old', dir, 'Older');
  uses('s-old', dir, 'org-max');
  answeredIn('s-old', dir, 'claude-desktop');
  write(fileOf('s-old', dir), { type: 'attachment', sessionId: 's-old', entrypoint: 'cli', attachment: { type: 'hook_success' } }); // only opened in a terminal
  expect(await adds('s-old')).toContain('is kept separate');
  // What a terminal wrote is on the account of its folder.
  session('s-term', dir, 'By terminal');
  uses('s-term', dir, 'org-max');
  uses('s-term', dir, 'org-team', 'cli');
  answeredIn('s-term', dir, 'cli');
  expect(await adds('s-term')).not.toContain('is kept separate');
  expect(h.chat('By terminal').found).toBeFalsy();

  // An account that left the app is still kept separate.
  await h.cmd({ type: 'remove_account', accountId: personal.id });
  await expect(h.cmd({ type: 'take_over_chat', chatId: k! })).rejects.toThrow('add Claude Personal back');
  expect(h.chat('Known').found).toBe('claude_app');
});

it('starts no chat of the app again that went on in the Claude app on an account behind a wall, moves it nowhere and sums it up for none', async () => {
  const dir = repo('code/app');
  await start();
  const { projectId } = await h.setup({});
  await signIns({ '': 'org-work', '.claude-personal': 'org-max' });
  await keepSeparate('Claude Personal');
  session('s-own', dir, 'Own');
  await h.cmd({ type: 'import_chats', projectId, taskId: null, items: [{ accountId: h.account('Claude Work').id, sessionId: 's-own', name: 'Own' }] });
  const chatId = h.chat('Own').id;
  const cli = await openInApp('s-own', dir);
  uses('s-own', dir, 'org-max');
  answeredIn('s-own', dir, 'claude-desktop', 'SECRET');
  await h.waitFor(() => h.chat('Own').openElsewhere, 'open there');
  cli.close();
  await h.waitFor(() => !h.chat('Own').openElsewhere, 'closed there');
  const why = '"Own" runs on Claude Personal in the Claude app, and Claude Personal is kept separate';
  await h.cmd({ type: 'send', chatId, text: 'go on' });
  await until(async () => h.claude.started.length > 0 || (await lines('Own')).some((l) => l?.includes(why)), 'a start, or why there is none');
  expect(h.claude.started).toEqual([]);
  expect(h.engine.snapshot().messages.find((m) => m.text === 'go on')).toMatchObject({ status: 'queued' });
  await expect(h.cmd({ type: 'move_chat_account', chatId, accountId: h.account('Gemini').id })).rejects.toThrow(why);
  await expect(h.cmd({ type: 'start_fresh_chat', chatId })).rejects.toThrow(why);
});

it('goes on with a chat that was closed before its account was known, once its file says that it is that of its folder', async () => {
  const dir = repo('code/app');
  await start();
  session('s-app', dir, 'In the app');
  uses('s-app', dir, 'org-work');
  answeredIn('s-app', dir, 'claude-desktop');
  const cli = await openInApp('s-app', dir);
  await h.waitFor(() => h.chat('In the app'), 'the chat');
  cli.close();
  await h.waitFor(() => h.chat('In the app').closedAt, 'closed');
  await signIns({ '': 'org-work', '.claude-personal': 'org-max' });
  await keepSeparate('Claude Personal');
  expect(h.chat('In the app').runsOn).toBeNull();
  expect(await h.cmd<TakenOver>({ type: 'take_over_chat', chatId: h.chat('In the app').id })).toMatchObject({ chat: { found: null } });
});

it('names neither of two accounts that have the same sign-in', async () => {
  const dir = repo('code/app');
  const third = { name: 'Third', provider: 'claude' as const, configDir: folder('.claude-third'), look: ACCOUNTS[0]!.look };
  await start({ accounts: [...ACCOUNTS.map((a) => (a.name === 'Claude Personal' ? { ...a, configDir: path.join(home, '.claude-personal') } : a)), third] });
  await signIns({ '.claude-personal': 'org-max', '.claude-third': 'org-max' });
  session('s-app', dir, 'In the app');
  uses('s-app', dir, 'org-max');
  await openInApp('s-app', dir);
  await h.waitFor(() => h.chat('In the app'), 'the chat');
  expect(h.chat('In the app').runsOn).toBeNull();
});

it('shows what a chat in the Claude app starts under it, also while chats do not talk across accounts', async () => {
  const dir = repo('code/app');
  await start();
  await h.cmd({ type: 'set_chats_cross_account', on: false });
  session('s-app', dir, 'In the app');
  const app = await openInApp('s-app', dir);
  await h.waitFor(() => h.chat('In the app'), 'the chat');
  session('s-kid', dir, 'Its run');
  await openInApp('s-kid', dir, '-p "Its run"');
  processes.at(-1)!.ppid = app.pid;
  await h.waitFor(() => h.chat('Its run'), 'what it started');
  expect(h.chat('Its run')).toMatchObject({ parentId: h.chat('In the app').id, found: 'command', runsOn: null });
});

it('looks at a branch that an agent of a chat in a terminal pushed without naming it, with the whole of an order that its own copy cuts', async () => {
  const dir = repo('code/app');
  git(home, 'init', '-q', '--bare', 'origin.git');
  git(dir, 'remote', 'add', 'origin', path.join(home, 'origin.git'));
  git(dir, 'push', '-q', 'origin', 'main');
  const chat = (...l: Record<string, unknown>[]) => write(fileOf('s-1', dir), ...l);
  chat(said(dir, 'u-1', 'Build the refunds'));
  await openLong('s-1', dir);
  await start({ unheardMs: 20 });
  const asked: string[] = [];
  h.claude.askAlone = async (_account, q) => (asked.push(q.text), { text: '{"unheard": [], "silent": []}', usage: { input: 1, output: 1, cached: 0, costUsd: 0 } });
  await h.waitFor(() => h.chat('Build the refunds'), 'the chat');
  const { id: projectId } = await h.cmd<{ id: string }>({ type: 'create_project', name: 'App', repoPath: dir, baseBranch: 'main' });
  await h.trust(projectId);

  chat(calls('a-1', 'Agent', { description: 'Refunds', prompt: `${'Keep every field. '.repeat(400)}Branch: refund-cards. The last line of the order.` }));
  const agent = agentOf('s-1', dir, 'x1', { toolUseId: 'a-1' });
  chat(launched('a-1'));
  for (const branch of ['refund-cards', 'by-hand']) {
    git(dir, 'checkout', '-q', '-b', branch, 'main');
    git(dir, 'commit', '-q', '--allow-empty', '-m', branch);
    fs.writeFileSync(path.join(dir, 'pay.ts'), `export const ${branch.replace('-', '')} = 1;\n`);
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', branch);
    if (branch === 'refund-cards') agent.does({ ...runs('p-1', 'git push -q'), gitBranch: branch });
    git(dir, 'push', '-q', 'origin', branch);
  }
  agent.does(gave('p-1', ''), answered('x1-end', 'It was never tried for real.'));
  chat(over('x1', 'completed', 'It was never tried for real.'), answered('u-2', 'The refunds are ready.'), { type: 'system', uuid: 'u-3', subtype: 'turn_duration', durationMs: 5 });
  await h.waitFor(() => ((clock = Date.now()), h.engine.snapshot().branchLooks![0]?.state === 'looked'), 'the look');
  expect(h.engine.snapshot().branchLooks).toMatchObject([{ chatId: h.chat('Build the refunds').id, branch: 'refund-cards', told: [{ text: 'The refunds are ready.' }] }]);
  expect(asked.some((t) => t.includes('It was never tried for real.'))).toBe(true);
  expect(asked.some((t) => t.includes('The last line of the order.'))).toBe(true);
});

it('says of a chat in a terminal which command runs for more than an hour, also after a restart, until its CLI says that it ended', async () => {
  const dir = repo('app');
  session('s-1', dir, 'Train');
  await open('s-1', dir);
  await start({ watchTickMs: 20 });
  await h.waitFor(() => h.chat('Train'), 'the chat');
  await looks();
  write(fileOf('s-1', dir), said(dir, 'u1', 'Train it'), runs('c-1', 'python train.py'), gave('c-1', 'Command running in background with ID: b1. Output is being written to: /tmp/b1.output'));
  await h.waitFor(async () => (await lines('Train')).some((l) => l?.includes('ID: b1')), 'the lines');
  clock += 61 * MINUTE;
  const runsLong = (n: number) => h.waitFor(() => (h.chat('Train')?.watched ?? []).length === n, `${n} that run for long`);
  await runsLong(1);
  expect(h.chat('Train').watched).toMatchObject([{ kind: 'long', what: 'python train.py' }]);
  const { dataDir } = h;
  await h.close(true);
  await start({ dataDir, watchTickMs: 20 });
  await runsLong(1);
  write(fileOf('s-1', dir), over('b1', 'completed', ''));
  await runsLong(0);
});

it('puts a new chat into the group of the one that started it, of its worktree or of its pull request: once, and never against the user', async () => {
  const dir = repo('code/shop');
  const side = path.join(home, 'code/shop-side');
  git(dir, 'worktree', 'add', '--quiet', '-b', 'side', side);
  const link = (sid: string, number: number) => ({ type: 'pr-link', sessionId: sid, prNumber: number, prUrl: `https://github.com/acme/shop/pull/${number}`, prRepository: 'acme/shop' });
  const begin = async (sid: string, cwd: string, name: string, pulls: number[] = [], record = {}) => {
    session(sid, cwd, name);
    for (const n of pulls) write(fileOf(sid, cwd), link(sid, n));
    const its = await open(sid, cwd, '', record);
    if ('entrypoint' in record) processes.at(-1)!.tty = null;
    return its;
  };
  const app = { entrypoint: 'claude-desktop' };
  await begin('s-refunds', side, 'Refunds', [8], app);
  appRecord('refunds', 's-refunds');
  await begin('s-search', dir, 'Search', [7, 9]);
  await begin('s-early', side, 'Early');
  await start();
  await h.waitFor(() => ['Refunds', 'Search', 'Early'].every((n) => h.chat(n)), 'the first chats');
  const key = (name: string) => `chat:${h.chat(name).id}`;
  const { id: projectId } = projectOf('Search')!;
  const map = (what: object) => h.cmd({ type: 'arrange_map', projectId, ...what });
  const groups = () => Object.fromEntries(chats().map((c) => [c.name, projectOf(c.name)!.inGroup?.[`chat:${c.id}`] ?? null]));
  await map({ names: { a: 'Refunds', b: 'Search' }, tasks: { [key('Refunds')]: 'a', [key('Search')]: 'b' } });

  appRecord('kid', 's-kid', { spawnedFrom: { sessionId: 'local_refunds', title: 'Refunds' } });
  await begin('s-kid', dir, 'Started by it', [9], app); // who started it counts more than the pull request
  const same = await begin('s-same', side, 'Same worktree');
  const pull = await begin('s-pull', dir, 'Same pull request', [7]);
  await begin('s-two', dir, 'Of both', [7, 8]);
  await begin('s-main', dir, 'Same main folder');
  const stands = { Refunds: 'a', Search: 'b', Early: null, 'Started by it': 'a', 'Same worktree': 'a', 'Same pull request': 'b', 'Of both': null, 'Same main folder': null };
  await h.waitFor(() => Object.keys(stands).every((n) => h.chat(n)), 'all of them');
  await looks();
  expect(groups()).toEqual(stands);

  // While the app looks who started it he puts one somewhere himself, in no group.
  const { links } = h.engine as unknown as { links: { looked(): Promise<void> } };
  let go = () => {};
  vi.spyOn(links, 'looked').mockReturnValue(new Promise((r) => (go = r)));
  await begin('s-moved', side, 'Moved by him', [], app);
  await h.waitFor(() => h.chat('Moved by him') && vi.mocked(links.looked).mock.calls.length, 'the look');
  await map({ free: { cards: { [key('Moved by him')]: { x: 3, y: 3, of: 'other' } } } });
  go();
  await looks();
  Object.assign(stands, { 'Moved by him': null });
  expect(groups()).toEqual(stands);

  // He takes one out. Closed for long both leave the map, and he goes on arranging: they come back as they were.
  await map({ tasks: { [key('Same worktree')]: null } });
  same.close();
  pull.close();
  await h.waitFor(() => h.chat('Same worktree').closedAt && h.chat('Same pull request').closedAt, 'their end');
  clock += 31 * MINUTE;
  await h.waitFor(() => !chats().some((c) => c.name.startsWith('Same worktree') || c.name === 'Same pull request'), 'they leave');
  await map({ places: { [key('Search')]: { x: 1, y: 1 } } });
  await h.close(true);
  await start();
  await open('s-same', side);
  await open('s-pull', dir);
  await h.waitFor(() => h.chat('Same worktree') && h.chat('Same pull request'), 'they come back');
  await looks();
  expect(groups()).toEqual({ ...stands, 'Same worktree': null });
});

// The companion of a chat in the user's own terminal shows that terminal at the door (src/orch/companion.cts). holder: what its CLI runs under.
describe('the real terminal of a chat that the user started', () => {
  const bytes = (text: string) => Buffer.from(text).toString('base64');
  async function companion(holder: number, refused: string | null = null) {
    const door = await openDoor({ engine: h.engine, dataDir: h.dataDir, home, showing: async (_, pid) => (pid === holder ? refused : 'another') });
    const socket = net.connect(doorPath(h.dataDir));
    let heard = '';
    let closed = false;
    socket.on('data', (d) => (heard += String(d))).on('close', () => (closed = true)).on('error', () => {});
    const say = (...all: FromCompanion[]) => socket.write(all.map((m) => `${JSON.stringify(m)}\n`).join(''));
    say({ type: 'shows', form: 1, pid: holder });
    await h.waitFor(() => heard, 'the answer');
    return { say, socket, heard: () => heard, close: async () => (socket.destroy(), await door!.close()), closed: () => h.waitFor(() => closed, 'the end') };
  }
  // A window that opened its screen.
  function view() {
    const got: Extract<EngineEvent, { type: 'screen' }>[] = [];
    const viewer = { send: (e: EngineEvent) => void (e.type === 'screen' && got.push(e)), waiting: () => 0 };
    const says = (cmd: Record<string, unknown>) => h.engine.handleCommand({ id: '', ...cmd } as never, viewer);
    return { got, says, text: () => got.map((e) => e.data).join('') };
  }

  it('is found by its process, with every size it was drawn at, and nothing goes into it', async () => {
    const dir = repo('app');
    session('s-1', dir, 'First');
    session('s-2', dir, 'Second');
    const [a, b] = [await open('s-1', dir), await open('s-2', dir)];
    const under = (pid: number, ppid: number) => (processes = processes.map((p) => (p.pid === pid ? { ...p, ppid } : p)));
    processes.push({ pid: 900, ppid: 1, tty: 'ttys009', startedAt: 'x', command: '/bin/dash' });
    under(a.pid, 900);
    under(b.pid, a.pid); // a chat that the first one started in the same terminal is not what stands there
    await start();
    await h.waitFor(() => h.chat('First') && h.chat('Second'), 'both');
    const it = await companion(900);
    expect(it.heard()).toBe('{"type":"watching"}\n');
    const whole = Buffer.from('ş wide');
    it.say({ type: 'size', cols: 185, rows: 60 }, { type: 'data', data: whole.subarray(0, 1).toString('base64') }, { type: 'data', data: whole.subarray(1).toString('base64') }, { type: 'size', cols: 70, rows: 20 }, { type: 'data', data: bytes('narrow \x1b[6n') });
    await h.waitFor(() => h.engine.terminals.of(h.chat('First').id)?.text.includes('narrow'), 'its screen');
    expect(h.engine.terminals.of(h.chat('Second').id)).toBeUndefined();

    const w = view();
    const chatId = h.chat('First').id;
    await w.says({ type: 'open_screen', chatId });
    expect(w.got).toEqual([
      { type: 'screen', chatId, data: 'ş wide', start: { cols: 185, rows: 60 } },
      { type: 'screen', chatId, data: '', size: { cols: 70, rows: 20 } },
      { type: 'screen', chatId, data: 'narrow ' }, // what it asks its terminal is answered there
    ]);
    const { size } = h.engine.screens;
    await w.says({ type: 'resize_screen', chatId, cols: 40, rows: 10, focus: true });
    await expect(w.says({ type: 'type_screen', chatId, data: 'rm -rf /\r' })).rejects.toThrow('open in a terminal window');
    expect(() => h.engine.screens.type(chatId, 'x')).toThrow('in your own terminal');
    expect(h.engine.screens.size).toBe(size); // nor for the next chat
    it.say({ type: 'data', data: bytes('live') }, { type: 'size', cols: 100, rows: 30 }, { type: 'data', data: bytes('wider') });
    await h.waitFor(() => w.text().endsWith('livewider'), 'what is drawn');
    expect(w.got.slice(3)).toEqual([{ type: 'screen', chatId, data: 'live' }, { type: 'screen', chatId, data: '', size: { cols: 100, rows: 30 } }, { type: 'screen', chatId, data: 'wider' }]);

    expect(h.chat('First').terminal).toBe('live');
    it.say({ type: 'suspended', on: true });
    await h.waitFor(() => h.chat('First').terminal === 'suspended', 'Ctrl+Z');
    it.say({ type: 'suspended', on: false });

    // /clear: the terminal goes on with another chat.
    session('s-3', dir, 'Third');
    a.goTo('s-3');
    await h.waitFor(() => h.chat('Third') && h.engine.terminals.of(h.chat('Third').id), 'the next chat');
    expect(h.engine.terminals.of(chatId)).toBeUndefined();
    expect([h.engine.snapshot().chats.find((c) => c.id === chatId)?.terminal, h.chat('Third').terminal]).toEqual([undefined, 'live']);
    await it.close();
    await h.waitFor(() => !h.engine.terminals.of(h.chat('Third').id), 'the end of its companion');
    for (const f of fs.readdirSync(h.dataDir, { recursive: true, withFileTypes: true })) if (f.isFile()) expect(fs.readFileSync(path.join(f.parentPath, f.name)).includes('narrow'), f.name).toBe(false);
  });

  it('is refused when the caller does not run what it shows', async () => {
    await start();
    const it = await companion(900, 'That process does not run in this terminal.');
    await it.closed();
    expect(JSON.parse(it.heard())).toEqual({ type: 'end', ok: false, text: 'That process does not run in this terminal.' });
    await it.close();
  });
});
