// The chats that are open outside the app show by themselves (src/engine/finder.ts): fake session records and files in a
// temporary home, read by the real Claude adapter, and a list of processes that is given, not asked.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { encodeClaudeFolder } from '../../src/engine/adapters/claude-common.js';
import { processStart, type Process } from '../../src/engine/adapters/common.js';
import type { TranscriptEvent } from '../../src/shared/protocol.js';
import { ACCOUNTS, git, startHarness, type Harness, type ToolReply } from './harness.js';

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

const start = async () => {
  const accounts = ACCOUNTS.map((a) => (a.name === 'Claude Personal' ? { ...a, configDir: path.join(home, '.claude-personal') } : a));
  h = await startHarness({ home, dataDir: path.join(home, 'data'), accounts, processes: () => processes, openElsewhereCheckMs: 20, followPollMs: 20, now: () => clock });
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
const said = (cwd: string, uuid: string, content: string) => ({ type: 'user', uuid, cwd, message: { role: 'user', content } });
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
    goTo: (next: string) => says({ sessionId: next }),
    close: () => {
      processes = processes.filter((p) => p.pid !== pid);
      fs.rmSync(file, { force: true });
      child.kill('SIGKILL');
    },
  };
}
const chats = () => h.engine.snapshot().chats;
const projectOf = (name: string) => h.engine.snapshot().projects.find((p) => p.id === h.chat(name)?.projectId);
const looks = () => new Promise((r) => setTimeout(r, 250)); // a dozen looks
const lines = async (name: string) => (await h.cmd<TranscriptEvent[]>({ type: 'get_transcript', chatId: h.chat(name).id, afterSeq: 0 })).flatMap(({ item }) => ('text' in item ? [item.text] : []));

const until = async (done: () => Promise<boolean>, what: string) => {
  for (const end = Date.now() + 5_000; !(await done()); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw new Error(`waited for ${what}`);
};

it('shows what is open in terminals by itself, on its account and in the place of its folder, and follows it', async () => {
  const mine = repo('code/mine');
  const other = repo('code/other');
  git(other, 'worktree', 'add', '--quiet', '-b', 'side', path.join(home, 'code/other-side'));
  const notes = folder('notes');
  const temp = fs.mkdtempSync('/tmp/orch-finder-');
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
  const { taskId } = await h.setup({}, { task: true });
  const tree = h.engine.snapshot().tasks[0]!.worktreePath!;
  session('s-task', tree, 'Look around');
  await open('s-task', tree);
  await h.waitFor(() => h.chat('Look around'), 'the chat');
  expect(h.chat('Look around')).toMatchObject({ taskId, isCoder: false });
  expect(h.engine.snapshot().tasks[0]!.coderChatId).toBeNull();
  await h.cmd({ type: 'finish_task', taskId: taskId! });
  expect(h.chat('Look around')).toMatchObject({ taskId: null, state: 'idle', openElsewhere: true });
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
  clock += 2 * DAY;
  await h.waitFor(() => !h.engine.snapshot().removedChats.length, 'the copy dropped');
  expect(fs.existsSync(fileOf('s-1', dir))).toBe(true);
});

it('lets the chat of a terminal go at once when that goes on with another session', async () => {
  const dir = repo('code/app');
  session('s-1', dir, 'Fix the login');
  await start();
  const cli = await open('s-1', dir);
  await h.waitFor(() => h.chat('Fix the login'), 'the chat');
  cli.goTo('s-2'); // /clear: it has no file yet
  await h.waitFor(() => !chats().length, 'gone at once');
  session('s-2', dir, 'Write the docs');
  await h.waitFor(() => h.chat('Write the docs'), 'the new one');
  expect(chats()).toHaveLength(1);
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
  agentOf('s-1', dir, 'bad', { toolUseId: 'c-bad', finished: true });
  chat(over('bad', 'failed', 'no network'), answered('u3', 'They work on it.'), { type: 'system', uuid: 'u4', subtype: 'turn_duration', durationMs: 5 });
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
  const w = agentOf('s-1', dir, 'w', { workflowPhase: 'Test' }, 'workflows/wf_1');
  await saw(name, ['- > slow: failed', '- > a: working, Thinking', '- > bad: failed', 'a > b: done', '- > w: working, Thinking']);
  w.does(runs('w-1', 'ls'));
  write(path.join(fileOf('s-1', dir).replace('.jsonl', ''), 'subagents/workflows/wf_1/journal.jsonl'), { type: 'started', agentId: 'w' }, { type: 'result', agentId: 'w', result: 'fine' });
  await saw(name, ['- > slow: failed', '- > a: working, Thinking', '- > bad: failed', 'a > b: done', '- > w: done']);
  b.is(); // written to again
  b.does(runs('b-3', 'git diff'));
  await saw(name, ['- > slow: failed', '- > a: working, Thinking', '- > bad: failed', 'a > b: working, Running git diff', '- > w: done']);

  // The next order: what has ended leaves, but for the one that another still works under.
  a.is({ finished: true });
  chat(over('a', 'completed', 'Lint is clean'));
  await h.waitFor(() => agents(name).includes('- > a: done'), 'the end of a');
  chat(said(dir, 'u5', 'Now the docs'), answered('u6', 'Fine.'));
  await saw(name, ['- > a: done', 'a > b: working, Running git diff']);

  const all = await steps(name);
  expect([...all].sort()).toEqual([...new Set(all), 'c-b started'].sort()); // the one that was woken
  expect(all).toEqual(expect.arrayContaining(['- calls c-a', 'c-a started', 'c-a calls a-1', 'a-1 gave', 'c-a calls c-b', 'c-b calls b-1', 'c-b calls b-3', 'c-b done: All of <b> is fine', 'c-a done: Lint is clean', 'c-bad failed: no network', 'c-slow calls slow-1', 'w calls w-1', 'w done: fine']));
  expect(all.join()).not.toContain('c-old started');

  // The same after the app was closed for a while, with what they did meanwhile, once.
  await h.close(true);
  b.does(gave('b-3', 'ok'), runs('b-4', 'npm run docs'));
  await start();
  await saw(name, ['- > a: done', 'a > b: working, Running npm run docs']);
  await until(async () => (await steps(name)).includes('c-b calls b-4'), 'its steps');
  await looks();
  expect(await steps(name)).toEqual([...all, 'b-3 gave', 'c-b calls b-4']);
});

it('ends the agents of a chat with its terminal, and takes none of them for alive when it is opened again', async () => {
  const dir = repo('code/app');
  session('s-1', dir, 'Fix the login');
  write(fileOf('s-1', dir), said(dir, 'u1', 'Again'), calls('c-a', 'Agent', { description: 'x' }));
  const a = agentOf('s-1', dir, 'a', { toolUseId: 'c-a' });
  a.does(runs('a-1', 'npm test'));
  const cli = await open('s-1', dir);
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
  await h.cmd({ type: 'set_show_open_chats', on: true });
  await h.waitFor(() => chats().length === 1, 'back on the map');
  await looks();
  expect(chats()).toMatchObject([{ id, name: 'Second' }]);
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

it('shows what two chats wrote each other in the last day, each message once', async () => {
  const dir = repo('code/app');
  const old = new Date(Date.now() - 2 * DAY).toISOString();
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
  for (const sid of ['s-a', 's-b']) fs.appendFileSync(fileOf(sid, dir), (JSON.stringify({ type: 'progress', timestamp: new Date().toISOString(), pad: 'p'.repeat(1_000) }) + '\n').repeat(6_000));
  await open('s-a', dir);
  await open('s-b', dir);
  await start();
  const tells = () => h.engine.snapshot().messages.filter((m) => m.kind === 'tell');
  await h.waitFor(() => tells().length, 'the message');
  await h.close(true);
  await start();
  await looks();
  expect(tells()).toHaveLength(1);
  expect(tells()[0]).toMatchObject({ from: h.chat('Planner').id, to: h.chat('Builder').id, text: 'The plan is ready', summary: 'S1' });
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
  await h.cmd({ type: 'import_chats', projectId, taskId: null, items: [{ accountId, sessionId: 's-1' }] });
  clock += DAY;
  await looks();
  expect(h.chat('Fix the login')).toMatchObject({ id, projectId, found: null, model: 'sonnet' });
  expect((await lines('Fix the login')).slice(0, 2)).toEqual(['Fix the login', 'Done.']);
  h.scripts.set('Fix the login', () => 'on it');
  await h.cmd({ type: 'send', chatId: id, text: 'go on' });
  await h.waitFor(() => h.turns.find((t) => t.result === 'on it'), 'it goes on in the app');
});
