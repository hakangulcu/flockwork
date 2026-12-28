// When two chats work on the same files: which cases count, and who hears of it, on real git repositories.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sameWork, type Changed, type Copy, type Together } from '../../src/engine/overlap.js';
import type { Id, Message, SameWork, Task } from '../../src/shared/protocol.js';
import { gate, git, startHarness, type Harness, type Script } from './harness.js';

vi.setConfig({ testTimeout: 30_000 }); // many git commands, slow ones on a busy machine

describe('which work is the same', () => {
  const at = (minute: number) => `2026-12-22T10:${String(minute).padStart(2, '0')}:00.000Z`;
  const wrote = (by: Id | null, minute: number, commits: string[] = [], byTask: Id | null = null): Changed => ({ by, byTask, since: at(minute), commits, dirty: !commits.length });
  const task = (id: string, files: Record<string, Changed>, baseBranch = 'main', repo = 'r', dir = `/w/${id}`): Copy => ({ repo, dir, task: { id, branch: `task/${id}`, baseBranch }, files: new Map(Object.entries(files)) });
  const main = (files: Record<string, Changed>): Copy => ({ repo: 'r', dir: '/r', task: null, files: new Map(Object.entries(files)) });
  const both = (a: string[], b: string[]): Together => ({ dir: '/r', chats: ['x', 'y'], files: [new Set(a), new Set(b)], since: at(3) });

  const paired = (id: string, other: string): Copy => {
    const copy = task(id, { p: wrote(id, 1) });
    return { ...copy, task: { ...copy.task!, pair: { other } as Task['pair'] } };
  };

  const cases: [string, Copy[], Together[], string[]][] = [
    ['two tasks changed a file, one committed it', [task('a', { 'src/x.ts': wrote('x', 1) }), task('b', { 'src/x.ts': wrote('y', 5, ['c1']) })], [], ['tasks a b: src/x.ts since 5']],
    ['of several files, since the first that both had', [task('b', { p: wrote('y', 9), q: wrote('y', 2), r: wrote('y', 1) }), task('a', { p: wrote('x', 1), q: wrote('x', 4) })], [], ['tasks a b: p,q since 4']],
    ['different files', [task('a', { p: wrote('x', 1) }), task('b', { q: wrote('y', 1) })], [], []],
    ['the same name in another repository', [task('a', { p: wrote('x', 1) }), task('b', { p: wrote('y', 1) }, 'main', 'other')], [], []],
    ['lock files and generated files', [task('a', { 'package-lock.json': wrote('x', 1), 'web/yarn.lock': wrote('x', 1), 'dist/app.js': wrote('x', 1), 'src/api.gen.ts': wrote('x', 1) }), task('b', { 'package-lock.json': wrote('y', 1), 'web/yarn.lock': wrote('y', 1), 'dist/app.js': wrote('y', 1), 'src/api.gen.ts': wrote('y', 1) })], [], []],
    ['one that began on the branch of the other', [task('a', { p: wrote('x', 1, ['c1']) }), task('b', { p: wrote('y', 2, ['c2']) }, 'task/a'), task('c', { p: wrote('z', 2, ['c3']) }, 'task/b')], [], []],
    ['one that merged the other and went on with the file', [task('a', { p: wrote('x', 1, ['c1']) }), task('b', { p: wrote('y', 2, ['c2', 'c1']) })], [], []],
    ['the same, but then the other went on too', [task('a', { p: wrote('x', 1, ['c3', 'c1']) }), task('b', { p: wrote('y', 2, ['c2', 'c1']) })], [], ['tasks a b: p since 2']],
    ['a chat in the main folder, on what a task changed', [task('a', { p: wrote('x', 1, ['c1']) }), main({ p: wrote('m', 6), q: wrote('m', 6) })], [], ['main m a: p since 6']],
    ["the task's own chat in the main folder", [task('a', { p: wrote('x', 1, ['c1']) }), main({ p: wrote('x', 6, [], 'a') })], [], []],
    ['two tasks that build both answers of a question', [paired('a', 'b'), paired('b', 'a')], [], []],
    ['two tasks whose code is in one folder', [task('a', { p: wrote('x', 1) }, 'main', 'r', '/w/one'), task('b', { p: wrote('x', 1) }, 'main', 'r', '/w/one')], [], []],
    ['two chats that wrote in one folder at the same time', [main({ p: wrote('x', 1), q: wrote('y', 3) })], [both(['p'], ['q'])], ['folder x y: p,q since 3']],
    ['the same, once one of them took its part back', [main({ p: wrote('x', 1) })], [both(['p'], ['q'])], []],
  ];
  it.each(cases)('%s', (_name, copies, together, said) => {
    const found = sameWork(copies, together, () => null);
    expect(found.map((s) => `${s.id}: ${s.files.join()} since ${new Date(s.since).getUTCMinutes()}`)).toEqual(said);
    // In whatever order they are looked at.
    expect(sameWork([...copies].reverse(), together, () => null)).toEqual(found);
  });

  it('a file that every task changes is told apart from one that two of them change', () => {
    const copies = ['a', 'b', 'c', 'd'].map((id) => task(id, { 'routes.ts': wrote(id, 1), ...(id < 'c' ? { 'login.ts': wrote(id, 1) } : {}) }));
    expect(sameWork(copies, [], () => null).map((s) => [s.id, !!s.usual])).toEqual([['tasks a b', false], ['tasks a c', true], ['tasks a d', true], ['tasks b c', true], ['tasks b d', true], ['tasks c d', true]]);
  });
});

describe('in the engine', () => {
  let h: Harness;
  afterEach(async () => {
    await h?.close();
  });
  const list = (): SameWork[] => h.engine.snapshot().sameWork!;
  const now = () => list().map((s) => `${s.kind}: ${s.files.join()}`);
  const settled = () => new Promise((r) => setTimeout(r, 700)); // many looks at 5 ms each
  const notes = (chat: string): Message[] =>
    h.engine.snapshot().messages.filter((m) => m.from === 'app' && m.kind === 'note' && m.to === h.chat(chat).id && /changed|writing/.test(m.text));
  const open = (projectId: Id, taskId: Id | null, name: string, account = 'Claude Work', parentId: Id | null = null) =>
    h.cmd({ type: 'open_chat', projectId, taskId, parentId, name, accountId: h.account(account).id, model: account === 'Gemini' ? 'gemini-neon' : 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null, coder: !!taskId });
  async function turn(chat: string, script: Script): Promise<string> {
    h.scripts.set(chat, script);
    const before = h.turns.length;
    await h.cmd({ type: 'send', chatId: h.chat(chat).id, text: 'go' });
    const t = await h.waitFor(() => h.turns.slice(before).find((x) => x.chat === chat && x.result !== null), `${chat} turn`);
    return t.prompt;
  }
  let calls = 0;
  const edit = (file: string, text = `${++calls}\n`): Script => (_p, ctx) => {
    const callId = `e${++calls}`;
    const at = path.resolve(ctx.cwd, file);
    ctx.emit({ type: 'item', item: { type: 'tool_call', callId, ...(h.chat(ctx.chat).accountId === h.account('Gemini').id ? { name: 'write_file', input: { Path: at, Content: text, Overwrite: true } } : { name: 'Write', input: { file_path: at } }), subagentOf: null } });
    mkdirSync(path.dirname(at), { recursive: true });
    writeFileSync(at, text);
    ctx.emit({ type: 'item', item: { type: 'tool_result', callId, ok: true, text: '' } });
    return 'written';
  };
  const run = (command: string, does: (cwd: string) => void): Script => (_p, ctx) => {
    const callId = `r${++calls}`;
    ctx.emit({ type: 'item', item: { type: 'tool_call', callId, name: 'Bash', input: { command }, subagentOf: null } });
    does(ctx.cwd);
    ctx.emit({ type: 'item', item: { type: 'tool_result', callId, ok: true, text: '' } });
    return 'ran';
  };
  const commit = run('git commit', (cwd) => (git(cwd, 'add', '-A'), git(cwd, 'commit', '-qm', 'work')));

  // A project with two tasks, a coder in each, under one lead or none.
  async function two(accounts = ['Claude Work', 'Claude Work'], opts: Parameters<typeof startHarness>[0] = {}, lead = false): Promise<[Task, Task]> {
    h = await startHarness({ sameWorkMs: 5, ...opts });
    const { projectId } = await h.setup(lead ? { Lead: 'Claude Work' } : {});
    const tasks: Task[] = [];
    for (const [i, name] of ['Login', 'Signup'].entries()) {
      tasks.push(await h.cmd<Task>({ type: 'create_task', projectId, name }));
      await open(projectId, tasks[i]!.id, `${name} coder`, accounts[i], lead ? h.chat('Lead').id : null);
    }
    await h.waitFor(() => h.chats().every((c) => c.state === 'idle'), 'coders started');
    return tasks as [Task, Task];
  }

  it.each([['Claude Work', 'Claude Work'], ['Claude Work', 'Gemini']])('two tasks at the same file, on %s and %s: the user sees it, each coder reads it once with its next turn, and no turn starts by it', async (...accounts) => {
    const [login, signup] = await two(accounts);
    await turn('Login coder', edit('src/form.ts'));
    await turn('Login coder', edit('only-here.ts'));
    await turn('Signup coder', edit('src/form.ts'));
    await h.waitFor(() => list().length, 'said');
    expect(list()).toMatchObject([{ kind: 'tasks', files: ['src/form.ts'], fileCount: 1 }]);
    expect(list()[0]!.sides).toHaveLength(2);
    expect(list()[0]!.sides).toEqual(expect.arrayContaining([{ chatId: h.chat('Login coder').id, taskId: login.id }, { chatId: h.chat('Signup coder').id, taskId: signup.id }]));

    await h.waitFor(() => notes('Login coder').length && notes('Signup coder').length, 'both notes');
    await settled();
    expect(h.turns).toHaveLength(3);
    const read = await turn('Login coder', () => 'fine');
    expect(read).toContain('"Signup coder" (task "Signup")');
    expect(read).toContain('src/form.ts');
    // One more file is no news to who has heard of it.
    await turn('Login coder', edit('src/more.ts'));
    await turn('Signup coder', edit('src/more.ts'));
    await h.waitFor(() => now()[0] === 'tasks: src/form.ts,src/more.ts', 'the second file');
    await settled();
    expect(await turn('Login coder', () => 'fine')).not.toContain('src/more.ts');
    expect(notes('Login coder')).toHaveLength(1);
    expect(h.turns).toHaveLength(7);
  });

  it('it goes by itself: when one takes its change back, and when one has landed; a note that nobody read goes with it', async () => {
    const [login, signup] = await two();
    git(h.repo, 'remote', 'remove', 'origin');
    await turn('Login coder', edit('README.md'));
    await turn('Signup coder', edit('README.md'));
    await h.waitFor(() => list().length, 'said');
    await turn('Signup coder', run('git checkout README.md', (cwd) => git(cwd, 'checkout', 'README.md')));
    await h.waitFor(() => !list().length, 'taken back');
    expect(await turn('Login coder', commit)).not.toContain('Signup');

    await turn('Signup coder', edit('README.md'));
    await turn('Signup coder', commit);
    await h.waitFor(() => list().length, 'said again');
    // Squashed into the base, which then goes on at the same file.
    git(h.repo, 'merge', '-q', '--squash', login.branch!);
    git(h.repo, 'commit', '-qm', 'login');
    writeFileSync(path.join(h.repo, 'README.md'), 'later\n');
    git(h.repo, 'commit', '-qam', 'later');
    await h.cmd({ type: 'get_merge', taskId: login.id });
    await h.waitFor(() => !list().length, 'landed');
    expect(existsSync(signup.worktreePath!)).toBe(true);
  });

  it('closing one of the tasks ends it, and what was seen outlives a restart of the app', async () => {
    const [login] = await two();
    await turn('Login coder', edit('src/form.ts'));
    await turn('Signup coder', edit('src/form.ts'));
    await h.waitFor(() => list().length, 'said');
    expect(await turn('Login coder', () => 'fine')).toContain('src/form.ts');
    const was = list();
    const { dataDir } = h;
    await h.waitFor(() => h.chats().every((c) => ['idle', 'finished_unread'].includes(c.state)), 'at rest');
    await h.close(true);
    h = await startHarness({ dataDir, sameWorkMs: 5 });
    expect(await h.waitFor(() => list().length && list(), 'said after the restart')).toEqual(was);
    await settled();
    expect(await turn('Login coder', () => 'fine')).not.toContain('src/form.ts');
    await h.cmd({ type: 'finish_task', taskId: login.id, anyway: true });
    await h.waitFor(() => !list().length, 'closed');
  });

  it('a lead of both hears it once, for its coders; across a wall no chat hears of the other, and the user does', async () => {
    await two(undefined, {}, true);
    await turn('Login coder', edit('src/form.ts'));
    await turn('Signup coder', edit('src/form.ts'));
    await h.waitFor(() => notes('Lead').length, 'the lead has a note');
    await settled();
    expect([notes('Lead'), notes('Login coder'), notes('Signup coder')].map((n) => n.length)).toEqual([1, 0, 0]);
    await h.close();

    await two(['Claude Work', 'Claude Personal']);
    await h.cmd({ type: 'set_chats_cross_account', on: false });
    await turn('Login coder', edit('src/form.ts'));
    await turn('Signup coder', edit('src/form.ts'));
    await h.waitFor(() => list().length, 'the user sees it');
    await settled();
    expect(h.engine.snapshot().messages.filter((m) => m.from === 'app')).toEqual([]);
  });

  it('across a wall it names no task of the other side, also when the chat that wrote there is gone or is one of its own', async () => {
    const [login, signup] = await two(['Claude Work', 'Claude Personal']);
    await h.cmd({ type: 'set_chats_cross_account', on: false });
    await turn('Signup coder', edit('src/form.ts'));
    await h.cmd({ type: 'remove_chat', chatId: h.chat('Signup coder').id });
    await turn('Login coder', edit('src/form.ts'));
    await h.waitFor(() => list().length, 'the user sees it');
    await settled();
    expect(notes('Login coder')).toEqual([]);

    // The user puts a chat of this side into that task, and it writes there.
    await open(signup.projectId, signup.id, 'Guest');
    await h.waitFor(() => h.chat('Guest').state === 'idle', 'started');
    await turn('Guest', edit('src/other.ts'));
    await turn('Login coder', edit('src/other.ts'));
    await h.waitFor(() => list()[0]?.fileCount === 2, 'the user sees that too');
    await settled();
    expect(list()[0]!.sides).toContainEqual({ chatId: h.chat('Login coder').id, taskId: login.id });
    expect(notes('Login coder')).toEqual([]);

    // Without the wall it is told, with the name.
    await h.cmd({ type: 'set_chats_cross_account', on: true });
    await turn('Login coder', edit('src/other.ts'));
    await h.waitFor(() => notes('Login coder').some((m) => m.text.includes('(task "Signup")') || m.text.includes('Task "Signup"')), 'told');
  });

  it('in the main folder: two chats that write there at the same time, and one that changes what a task has changed', async () => {
    const [login] = await two();
    await turn('Login coder', edit('src/form.ts'));
    for (const name of ['One', 'Two']) await open(login.projectId, null, name);
    await h.waitFor(() => h.chats().every((c) => c.state !== 'starting'), 'chats started');
    // One after the other is no clash.
    await turn('One', edit('a.ts'));
    await turn('Two', edit('b.ts'));
    await settled();
    expect(list()).toEqual([]);

    const held = gate();
    const first = turn('One', async (p, ctx) => {
      await edit('a.ts')(p, ctx);
      await held.promise;
      return 'done';
    });
    await h.waitFor(() => h.chat('One').state === 'working', 'the first at work');
    await turn('Two', edit('src/form.ts'));
    await h.waitFor(() => list().length === 2, 'both cases');
    expect(now()).toEqual(['folder: a.ts,src/form.ts', 'main: src/form.ts']);
    expect(list()[1]!.sides).toEqual([{ chatId: h.chat('Two').id, taskId: null }, { chatId: h.chat('Login coder').id, taskId: login.id }]);
    held.open();
    await first;
    await turn('Two', async (p, ctx) => {
      git(ctx.cwd, 'add', '-A');
      git(ctx.cwd, 'commit', '-qm', 'all of it');
      return edit('c.ts')(p, ctx);
    });
    await h.waitFor(() => !list().length, 'committed');
  });
});
