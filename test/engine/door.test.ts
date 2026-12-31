// The door of the `flockwork` command: what a terminal may ask for, and that it gets its own chat and nothing else.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { openDoor, type Door } from '../../src/engine/door.js';
import { lineReader, ORCH_VERSION, doorDir, doorPath, placesPath, type FromDoor, type OrchStart, type ToDoor } from '../../src/shared/orch.js';
import type { ChatScreen } from '../../src/engine/adapters/types.js';
import type { Task } from '../../src/shared/protocol.js';
import { emptyRuleSet } from '../../src/engine/rules.js';
import { git, makeRepo, startHarness, type FakeProcess, type Harness } from './harness.js';

let h: Harness;
let door: Door | null;
let terminals: net.Socket[];
const logs: string[] = [];
let refusal: string | null;
let caller: string | null; // in which chat's shell `flockwork unheard` runs
afterEach(async () => {
  for (const t of terminals) t.destroy();
  await door?.close();
  await h.close();
});

// Every chat's fake CLI has a screen; what is typed on it is echoed.
async function begin(dataDir?: string): Promise<void> {
  [terminals, refusal, caller] = [[], null, null];
  logs.length = 0;
  h = await startHarness({ dataDir });
  for (const adapter of [h.claude, h.gemini]) {
    const start = adapter.start.bind(adapter);
    adapter.start = async (o) => {
      const proc = (await start(o)) as FakeProcess & { screen?: ChatScreen };
      if (!o.screen) return proc;
      let listener = (_: string): void => {};
      const screen = {
        size: o.screen,
        text: `${proc.name}'s picture`,
        onData: (l: typeof listener) => (listener = l),
        type: (data: string) => listener(`[${data}]`),
        resize: (cols: number, rows: number) => (screen.size = { cols, rows }),
        repaint: () => {},
      };
      return Object.assign(proc, { screen, setPermissionMode: async () => 'restart' as const });
    };
  }
  door = await openDoor({ engine: h.engine, dataDir: h.dataDir, home: h.dataDir, log: (l) => logs.push(l), refusal: async () => refusal, caller: async () => caller });
}

async function terminal(start: Partial<OrchStart> | null = {}) {
  const got: FromDoor[] = [];
  let closed = false;
  const socket = net.connect(doorPath(h.dataDir));
  terminals.push(socket);
  const read = lineReader((l) => got.push(JSON.parse(l)), () => Infinity);
  socket.on('data', (d) => read(String(d)));
  socket.on('error', () => {});
  socket.on('close', () => (closed = true));
  const raw = (line: string) => socket.write(`${line}\n`);
  const send = (m: ToDoor) => raw(JSON.stringify(m));
  const first = { type: 'start', version: ORCH_VERSION, cli: 'claude', cwd: h.repo, configDir: null, account: null, model: null, effort: null, message: null, cols: 90, rows: 30 } as const;
  if (start) send({ ...first, ...start });
  const until = <T extends FromDoor['type']>(type: T) => h.waitFor(() => got.find((m) => m.type === type), type) as Promise<Extract<FromDoor, { type: T }>>;
  const shown = () => got.flatMap((m) => (m.type === 'screen' ? [m.data] : [])).join('');
  return { got, socket, raw, send, until, shown, closed: () => h.waitFor(() => closed, 'closed') };
}
const ended = async (start: Partial<OrchStart>) => (await (await terminal(start)).until('end')).text;
const chats = () => h.engine.snapshot().chats;

it('opens a chat in the folder\'s project, shows its screen, and takes keys for it and for nothing else', async () => {
  await begin();
  await h.setup({ Other: 'Claude Work' });
  expect(statSync(doorDir(h.dataDir)).mode & 0o777).toBe(0o700);
  expect(statSync(doorPath(h.dataDir)).mode & 0o777).toBe(0o600);
  mkdirSync(path.join(h.repo, 'deep', 'er'), { recursive: true });
  const t = await terminal({ cwd: path.join(h.repo, 'deep', 'er') });
  const { text } = await t.until('opened');
  expect(text).toContain('"Terminal" on Claude Work');
  const chat = h.chat('Terminal');
  expect(chat).toMatchObject({ taskId: null, isCoder: false, permissionMode: 'manual', cwd: h.repo, model: 'sonnet', effort: 'high' });
  await h.waitFor(() => t.shown().includes("Terminal's picture"), 'the picture');
  expect(t.got.findLast((m) => m.type === 'screen' && m.start)).toMatchObject({ start: { cols: 90, rows: 30 } });
  t.send({ type: 'keys', data: 'hi' });
  await h.waitFor(() => t.shown().includes('[hi]'), 'the echo');
  // Another chat's id in a message changes nothing.
  t.raw(JSON.stringify({ type: 'keys', data: 'mine', chatId: h.chat('Other').id }));
  await h.waitFor(() => t.shown().includes('[mine]'), 'the echo');
  h.engine.screens.type(h.chat('Other').id, 'secret');
  await h.cmd({ type: 'send', chatId: h.chat('Other').id, text: 'secret' });
  await h.waitFor(() => h.chat('Other').state === 'finished_unread', 'the other chat\'s turn');
  expect(JSON.stringify(t.got)).not.toMatch(/secret|Other/);
  // A command of a window is not one of the door, and the second start on a connection is none either.
  t.raw(JSON.stringify({ type: 'open_screen', id: '1', chatId: h.chat('Other').id }));
  expect(await t.until('end')).toMatchObject({ ok: false, text: 'The app did not understand the flockwork command.' });
  await t.closed();
  expect(h.chat('Terminal').runs).toBe('screen'); // it goes on in the app
  expect(logs.join()).not.toMatch(/hi|mine|repo|Terminal|picture/);
});

it('a terminal that goes away leaves the chat running; one whose CLI ends is told, but not when it only starts again', async () => {
  await begin();
  await h.setup({});
  const a = await terminal();
  await h.waitFor(() => a.shown(), 'the picture');
  a.socket.destroy();
  const b = await terminal({ message: 'look at this' });
  await h.waitFor(() => b.shown(), 'the picture');
  expect(chats().map((c) => [c.name, c.runs])).toEqual([['Terminal', 'screen'], ['Terminal: look at this', 'screen']]);
  const chat = h.chat('Terminal: look at this');
  await h.waitFor(() => h.chat(chat.name).state === 'finished_unread', 'its answer');
  expect(h.turns.map((t) => t.prompt)).toEqual([expect.stringContaining('look at this')]);
  await h.cmd({ type: 'set_permission_mode', chatId: chat.id, mode: 'auto' });
  await h.waitFor(() => b.got.filter((m) => m.type === 'screen' && m.start).length > 1, 'the new picture');
  expect(b.got.some((m) => m.type === 'end')).toBe(false);
  await h.cmd({ type: 'stop_chat', chatId: chat.id });
  expect(await b.until('end')).toMatchObject({ ok: true, text: expect.stringContaining('ended') });
  const c = await terminal();
  await h.waitFor(() => c.shown(), 'the picture');
  h.proc('Terminal 2').emit({ type: 'exit', code: 1, error: 'boom' });
  expect(await c.until('end')).toMatchObject({ ok: false, text: expect.stringMatching(/ended with an error.*: .*boom/) });
  const d = await terminal();
  await h.waitFor(() => d.shown(), 'the picture');
  await door!.close();
  door = null;
  expect((await d.until('end')).text).toContain('Flockwork closed');
  expect(existsSync(doorPath(h.dataDir))).toBe(false);
});

it('adds a repository as a project only after a yes, and only the one it asked about', async () => {
  await begin();
  makeRepo(path.dirname(h.repo));
  const t = await terminal({ cwd: h.repo });
  expect(await t.until('ask_project')).toEqual({ type: 'ask_project', folder: expect.stringMatching(/git\/repo$/) });
  expect(h.engine.snapshot().projects).toEqual([]);
  t.raw(JSON.stringify({ type: 'add_project', folder: '/etc' }));
  await t.until('opened');
  expect(h.engine.snapshot().projects).toMatchObject([{ name: 'repo', baseBranch: 'main', repoPath: expect.stringMatching(/git\/repo$/) }]);
  // Removed in the app and opened again here: it is the one it was.
  const { id } = h.engine.snapshot().projects[0]!;
  await h.cmd({ type: 'remove_project', projectId: id });
  expect((await t.until('end')).ok).toBe(true);
  const again = await terminal({ cwd: h.repo });
  await again.until('ask_project');
  again.send({ type: 'add_project' });
  await again.until('opened');
  expect(h.engine.snapshot().projects).toMatchObject([{ id, name: 'repo' }]);
});

it('works in the folder of a task, where the task\'s rules count, and in no other git worktree', async () => {
  await begin();
  const { taskId } = await h.setup({}, { task: true });
  const task = h.engine.snapshot().tasks[0]!;
  const t = await terminal({ cwd: task.worktreePath! });
  await t.until('opened');
  expect(h.chat('Terminal')).toMatchObject({ taskId, isCoder: false, cwd: task.worktreePath });
  expect(await ended({ cwd: task.worktreePath!, cli: 'agy' })).toContain('run without a screen');
  const other = path.join(h.dataDir, 'other');
  git(h.repo, 'worktree', 'add', '-q', '--detach', other);
  expect(await ended({ cwd: other })).toContain('belongs to no branch of the app');
});

it('takes the account by name, by CLAUDE_CONFIG_DIR, else the main one, and keeps to the rules', async () => {
  await begin();
  const { projectId } = await h.setup({});
  const opened = async (start: Partial<OrchStart>) => (await (await terminal(start)).until('opened')).text;
  expect(await opened({ account: 'claude personal' })).toContain('on Claude Personal,');
  expect(await opened({ configDir: '/fake/.claude-personal' })).toContain('on Claude Personal,');
  expect(await opened({ configDir: '/fake/elsewhere' })).toContain('on Claude Work (the folder claude would use here is of no account of the app),');
  expect(await opened({ cli: 'agy', configDir: realpathSync(h.dataDir) })).toContain('on Gemini,');
  const before = chats().length;
  await h.cmd({ type: 'set_rules', rules: { ...emptyRuleSet({ level: 'project', projectId }), allowedAccounts: [h.account('Claude Work').id] } });
  const refused = await ended({ account: 'Claude Personal' });
  await expect(
    h.cmd({ type: 'open_chat', projectId, taskId: null, parentId: null, name: 'X', accountId: h.account('Claude Personal').id, model: 'sonnet', effort: null, permissionMode: 'manual', firstMessage: null }),
  ).rejects.toThrow(refused);
  expect(chats()).toHaveLength(before);
});

it('says at once whether a plain claude could open here, and says no more', async () => {
  await begin();
  const { taskId } = await h.setup({}, { task: true });
  const task = h.engine.snapshot().tasks[0]!;
  refusal = 'not from a chat';
  const could = async (start: Partial<OrchStart>) => {
    const t = await terminal({ ...start, type: 'could' });
    return h.waitFor(() => t.got[0], 'the answer');
  };
  const [yes, no] = [{ type: 'could' }, { type: 'end', ok: false, text: 'No chat can open here.' }];
  expect(await could({ message: 'hi there' })).toEqual(yes);
  expect(await could({ cwd: task.worktreePath! })).toEqual(yes);
  expect(await could({ configDir: '/fake/.claude-personal' })).toEqual(yes);
  for (const start of [{ cwd: '/usr' }, { model: 'gpt' }, { effort: 'max' }, { configDir: '/fake/elsewhere' }, { cwd: task.worktreePath!, cli: 'agy' as const }, { version: 1 }]) expect(await could(start)).toEqual(no);
  await h.cmd({ type: 'set_rules', rules: { ...emptyRuleSet({ level: 'task', taskId: taskId! }), allowedAccounts: [h.account('Claude Personal').id] } });
  expect(await could({ cwd: task.worktreePath! })).toEqual(no);
  expect(chats()).toEqual([]);
  // Its models are not known: it starts on the default, and what cannot be checked is no yes.
  await h.cmd({ type: 'set_rules', rules: emptyRuleSet({ level: 'task', taskId: taskId! }) });
  for (const signedIn of [false, true]) {
    h.claude.probeAs['Claude Work'] = { signedIn, models: [] };
    await h.cmd({ type: 'rescan_accounts' });
  }
  expect([await could({}), await could({ model: 'sonnet' })]).toEqual([yes, no]);
  // The start is checked as ever, also on the connection that heard a yes.
  const t = await terminal({ type: 'could' });
  await t.until('could');
  t.send({ type: 'start', version: ORCH_VERSION, cli: 'claude', cwd: h.repo, configDir: null, account: null, model: null, effort: null, message: null, cols: 90, rows: 30 });
  expect((await t.until('end')).text).toBe('not from a chat');
});

it('lists the folders and accounts for the command while it is open', async () => {
  await begin();
  await h.setup({}, { task: true });
  const repo = realpathSync(h.repo);
  const worktree = realpathSync(h.engine.snapshot().tasks[0]!.worktreePath!);
  const text = () => readFileSync(placesPath(h.dataDir), 'utf8').split('\n').sort().join('\n').trim();
  await h.waitFor(() => text().includes(worktree), 'the task');
  expect(text()).toBe([`agy ${realpathSync(h.dataDir)}`, 'claude /fake/.claude-personal', `claude ${realpathSync(h.dataDir)}/.claude`, `folder ${repo}`, `folder ${worktree}`].sort().join('\n'));
  // Another task needs no whole snapshot, which reads the messages from the disk.
  const projectId = h.engine.snapshot().projects[0]!.id;
  const whole = vi.spyOn(h.engine, 'snapshot');
  const { worktreePath } = await h.cmd<Task>({ type: 'create_task', projectId, name: 'second' });
  await h.waitFor(() => text().includes(`folder ${realpathSync(worktreePath!)}`), 'the second task');
  expect(whole).not.toHaveBeenCalled();
  await h.cmd({ type: 'remove_project', projectId });
  await h.waitFor(() => !/^folder/m.test(text()), 'the removal');
  await door!.close();
  expect(existsSync(placesPath(h.dataDir))).toBe(false);
});

it('takes the account whose folder or home the terminal has', async () => {
  terminals = [];
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'door-home-')));
  const second = path.join(home, '.gemini-two');
  mkdirSync(second);
  h = await startHarness({ home, accounts: [null, second].map((configDir, i) => ({ name: `Gemini ${i + 1}`, provider: 'gemini' as const, configDir, look: { color: 'green' as const, icon: 'star' as const } })) });
  door = await openDoor({ engine: h.engine, dataDir: h.dataDir, home, refusal: async () => null });
  await h.setup({});
  for (const [configDir, name] of [[second, 'Gemini 2'], [home, 'Gemini 1']]) {
    const t = await terminal({ cli: 'agy', configDir });
    expect((await t.until('opened')).text).toContain(`on ${name},`);
  }
});

it.each<[string, Partial<OrchStart>, string]>([
  ['an account the app does not have', { account: 'Gemini' }, 'No Claude account of the app is called "Gemini". Settings shows their names.'],
  ['a model the account does not have', { model: 'gpt' }, 'has no model "gpt". It has: sonnet, haiku.'],
  ['an effort the model does not have', { effort: 'max' }, 'has no effort "max"'],
  ['a folder that is not a git repository', { cwd: '/usr/share' }, 'git'],
  ['another version of the command', { version: 99 }, 'not of the same version'],
  ['a value of the wrong kind', { account: { a: 1 } as never }, 'did not understand'],
  ['a relative folder', { cwd: 'x' }, 'did not understand'],
  ['a size no terminal has', { cols: 1e9, rows: -7 }, 'did not understand'],
  ['a size of nothing', { cols: 0, rows: 24 }, 'did not understand'],
])('refuses %s and opens nothing', async (_, start, why) => {
  await begin();
  await h.setup({});
  expect(await ended(start)).toContain(why);
  expect(chats()).toEqual([]);
  expect(h.engine.screens.size).toEqual({ cols: 120, rows: 36 });
});

it("keeps to the company's rules: what is named is refused, and what is not named is one that may be", async () => {
  await begin();
  await h.close(true); // the file is there when the app starts
  const { dataDir } = h;
  writeFileSync(path.join(dataDir, 'policy.json'), JSON.stringify({ version: 1, vendors: ['claude'], models: ['haiku'] }));
  await door?.close();
  await begin(dataDir);
  await h.setup({});
  expect(await ended({ cli: 'agy' })).toContain("the company's rules allow only Claude, not Gemini");
  expect(await ended({ model: 'sonnet' })).toContain('the company\'s rules allow only the models haiku, not "sonnet"');
  await (await terminal()).until('opened');
  expect(chats()).toMatchObject([{ model: 'haiku', permissionMode: 'manual' }]);
});

it('refuses a chat that calls, also before it reads what it wants, and everything before a start', async () => {
  await begin();
  await h.setup({});
  refusal = 'not from a chat';
  expect(await ended({ account: 'nobody' })).toBe('not from a chat');
  refusal = null;
  for (const line of ['{"type":"keys","data":"x"}', '{"type":"add_project"}', 'GET / HTTP/1.1', 'null']) {
    const t = await terminal(null);
    t.raw(line);
    expect((await t.until('end')).ok).toBe(false);
  }
  const t = await terminal(null);
  const sent = Date.now();
  t.socket.write('x'.repeat(300_000)); // more than a start with the longest first message
  await t.closed();
  expect(Date.now() - sent).toBeLessThan(5_000); // at once, not when the time to start is over
  expect(chats()).toEqual([]);
});

it('answers a chat that asks what the user was not told with one text about itself, and lets nothing else through by that', async () => {
  await begin();
  await h.setup({ Lead: 'Claude Work' });
  refusal = 'not from a chat';
  const asks = async (m: object = {}) => {
    const t = await terminal(null);
    t.raw(JSON.stringify({ type: 'unheard', version: ORCH_VERSION, branches: [], all: false, ...m }));
    return t;
  };
  const seen: unknown[] = [];
  let got = 0;
  h.engine.unheardOf = async (chatId, branches, all) => (seen.push([chatId, branches, all]), chatId ? { ok: true, text: 'one\ntwo', got: () => got++ } : { ok: false, text: 'nobody', got: () => {} });
  // What it says of itself counts for nothing.
  const none = await asks({ chatId: h.chat('Lead').id });
  expect(await none.until('end')).toEqual({ type: 'end', ok: false, text: 'nobody' });
  caller = h.chat('Lead').id;
  const t = await asks({ branches: ['fix'], all: true });
  expect(await t.until('unheard')).toEqual({ type: 'unheard', text: 'one\ntwo' });
  await t.closed();
  expect(t.got).toHaveLength(1);
  expect([seen, got]).toEqual([[[null, [], false], [caller, ['fix'], true]], 1]);

  for (const m of [{ branches: 'fix' }, { branches: [7] }, { branches: Array(51).fill('x') }, { all: 'yes' }]) expect((await (await asks(m)).until('end')).text).toContain('did not understand');
  expect((await (await asks({ version: 2 })).until('end')).text).toContain('not of the same version');
  // In a chat the rest is refused as ever, also on a connection that asked.
  expect(await ended({})).toBe('not from a chat');
  h.engine.unheardOf = () => new Promise(() => {});
  const both = await asks();
  both.raw(JSON.stringify({ type: 'keys', data: 'x' }));
  expect((await both.until('end')).text).toContain('did not understand');
  expect(chats()).toHaveLength(1);
});

it('knows the chat of a process by what the CLI there has open, also when it is open outside the app', async () => {
  await begin();
  h.claude.pid = process.pid;
  await h.setup({ Own: 'Claude Work', Out: 'Claude Work' });
  const [own, out] = ['Own', 'Out'].map((n) => h.engine['chats'].get(h.chat(n).id)!) as [ReturnType<Harness['chat']>, ReturnType<Harness['chat']>];
  h.engine['runtimes'].get(out.id)!.proc = null;
  Object.assign(out, { sessionId: 'session-1' });
  const open = (pid: number, sessionId: string | null, accountId: string | null) => ({ pid, sessionId, accountId, cwd: h.repo, name: null, where: 'claude_app' as const, headless: false });
  const openSessions = async () => [open(7, 'session-1', out.accountId), open(8, 'session-2', out.accountId), open(9, 'session-1', h.account('Claude Personal').id), open(10, null, null)];
  Object.assign(h.claude, { openSessions });
  expect([...(await h.engine.chatsIn([]))].map(([pid, ids]) => [pid, [...ids]])).toEqual([[7, [out.id]], [8, [null]], [9, [null]], [10, [null]], [process.pid, [own.id]]]);
});
