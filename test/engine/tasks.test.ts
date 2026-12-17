import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FinishResult, Id, Task } from '../../src/shared/protocol.js';
import { git, pushFromElsewhere, startHarness, type Harness, type Script } from './harness.js';

let h: Harness;
afterEach(async () => {
  await h?.close();
});

const task = (id: Id): Task => h.engine.snapshot().tasks.find((t) => t.id === id)!;
const create = (projectId: Id, name: string, baseBranch?: string) => h.cmd<Task>({ type: 'create_task', projectId, name, baseBranch });
const openChat = (projectId: Id, taskId: Id | null, name: string, coder?: boolean) =>
  h.cmd({
    type: 'open_chat',
    projectId,
    taskId,
    parentId: null,
    name,
    accountId: h.account('Claude Work').id,
    model: 'sonnet',
    effort: null,
    permissionMode: 'auto',
    firstMessage: null,
    coder,
  });
const startedWith = (name: string) => h.claude.started.find((s) => s.name === name)?.options;

// One turn of `chat` running `script`; resolves with its result.
async function turn(chat: string, script: Script): Promise<string> {
  h.scripts.set(chat, script);
  const before = h.turns.length;
  await h.cmd({ type: 'send', chatId: h.chat(chat).id, text: 'go' });
  const t = await h.waitFor(() => h.turns.slice(before).find((x) => x.chat === chat && x.result !== null), `${chat} turn`);
  return t.result!;
}

const commitIn = (dir: string, file: string) => {
  writeFileSync(path.join(dir, file), `${file}\n`);
  git(dir, 'add', file);
  git(dir, 'commit', '--quiet', '-m', `add ${file}`);
};

describe('task worktrees', () => {
  it('a task worktree starts from the newest origin/<base>, and a second coder chat is refused', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    const newest = pushFromElsewhere(h.origin, h.dataDir, 'fresh.txt');
    expect(git(h.repo, 'rev-parse', 'origin/main')).not.toBe(newest); // the clone has not fetched it

    const t = await create(projectId, 'Fix the import!');
    expect(t).toMatchObject({ status: 'open', branch: 'task/fix-the-import', codeBranch: 'task/fix-the-import', baseBranch: 'main' });
    expect(t.worktreePath).toBe(path.join(h.worktrees, 'demo', 'fix-the-import'));
    expect(git(t.worktreePath!, 'rev-parse', 'HEAD')).toBe(newest);
    expect(git(t.worktreePath!, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('task/fix-the-import');

    await openChat(projectId, t.id, 'Coder', true);
    await expect(openChat(projectId, t.id, 'Second coder', true)).rejects.toThrow('Refused: "Coder" already answers for the code in task "Fix the import!"');
    await openChat(projectId, t.id, 'Reader');
    await openChat(projectId, null, 'Shared');
    await h.waitFor(() => startedWith('Coder') && startedWith('Reader') && startedWith('Shared'), 'chats started');
    expect(startedWith('Coder')).toMatchObject({ cwd: t.worktreePath, readOnly: false });
    expect(startedWith('Reader')).toMatchObject({ cwd: t.worktreePath, readOnly: true });
    expect(startedWith('Shared')).toMatchObject({ cwd: h.repo, readOnly: true });
    expect(task(t.id).coderChatId).toBe(h.chat('Coder').id);
    expect(h.engine.snapshot().chats.filter((c) => c.name === 'Second coder')).toEqual([]);
  });

  it('works offline from the last fetched base, suffixes taken names, and makes nothing for a missing base', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    const first = await create(projectId, 'Same name');
    git(h.repo, 'remote', 'set-url', 'origin', path.join(h.dataDir, 'gone.git'));

    const second = await create(projectId, 'Same name');
    expect(second.branch).toBe('task/same-name-2');
    expect(second.worktreePath).toBe(path.join(h.worktrees, 'demo', 'same-name-2'));
    expect(git(second.worktreePath!, 'rev-parse', 'HEAD')).toBe(git(first.worktreePath!, 'rev-parse', 'HEAD'));
    expect(second.log.find((l) => l.level === 'warning')?.text).toMatch(/^Could not fetch origin .*started from the last fetched origin\/main/);

    const folders = readdirSync(path.join(h.worktrees, 'demo'));
    await expect(create(projectId, 'Other', 'nope')).rejects.toThrow('The base branch "nope" does not exist');
    expect(readdirSync(path.join(h.worktrees, 'demo'))).toEqual(folders);
    expect(h.engine.snapshot().tasks.map((t) => t.name)).toEqual(['Same name', 'Same name']);
  });

  it("copies the project's files and runs its setup command in a new worktree, with the output in the task's log", async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    writeFileSync(path.join(h.repo, '.env'), 'KEY=made-up\n');
    await h.cmd({ type: 'update_project', projectId, baseBranch: 'main', setupCommand: 'echo ready > setup-done.txt && echo set up', copyFiles: ['.env', 'missing.txt', '../outside'] });

    const t = await create(projectId, 'With setup');
    const done = await h.waitFor(() => task(t.id).log.find((l) => l.text.startsWith('Setup command')), 'setup');
    expect(done.text).toMatch(/^Setup command "echo ready > setup-done.txt && echo set up" finished\.\n(.|\n)*set up$/);
    expect(readFileSync(path.join(t.worktreePath!, '.env'), 'utf8')).toBe('KEY=made-up\n');
    expect(readFileSync(path.join(t.worktreePath!, 'setup-done.txt'), 'utf8')).toBe('ready\n');
    expect(task(t.id).log.filter((l) => l.level === 'warning').map((l) => l.text)).toEqual([
      `Did not copy missing.txt: it is not in ${h.repo}.`,
      'Did not copy ../outside: only paths inside the repository are copied.',
    ]);
  });

  it('the task shows the branch the code is really on, also in a worktree the coder made inside it', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    const t = await create(projectId, 'Code moves');
    await openChat(projectId, t.id, 'Coder', true);
    await h.waitFor(() => h.chat('Coder')?.state === 'idle', 'coder started');
    const wt = t.worktreePath!;
    const sub = path.join(wt, '.claude', 'worktrees', 'sub');
    const edit = (file: string, subagentOf: string | null): Script => (_p, ctx) => {
      ctx.emit({ type: 'item', item: { type: 'tool_call', callId: file, name: 'Edit', input: { file_path: file }, subagentOf } });
      return 'edited';
    };

    // A subagent makes its own worktree under the task worktree: the task shows its branch.
    await turn('Coder', () => {
      git(wt, 'worktree', 'add', '--quiet', '-b', 'feature/sub', sub);
      return 'made a worktree';
    });
    await h.waitFor(() => task(t.id).codeBranch === 'feature/sub', 'code on the subagent branch');
    // An edit in the task worktree itself: back to the task branch.
    await turn('Coder', edit(path.join(wt, 'README.md'), null));
    await h.waitFor(() => task(t.id).codeBranch === 'task/code-moves', 'code on the task branch');
    // A turn without edits leaves it there.
    await turn('Coder', () => 'read only');
    await new Promise((r) => setTimeout(r, 100));
    expect(task(t.id).codeBranch).toBe('task/code-moves');
    // A subagent edits a new file in its worktree.
    await turn('Coder', edit(path.join(sub, 'src', 'new.ts'), 'agent-1'));
    await h.waitFor(() => task(t.id).codeBranch === 'feature/sub', 'code on the subagent branch again');
    expect(task(t.id).branch).toBe('task/code-moves');
  });

  it('Finish keeps a worktree with unsaved work and says why, and removes one whose work is pushed; branches stay', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    const kept = await create(projectId, 'Unpushed');
    const coded = await create(projectId, 'Code elsewhere');
    const gone = await create(projectId, 'Pushed');
    await openChat(projectId, kept.id, 'Coder', true);
    await h.waitFor(() => h.chat('Coder')?.state === 'idle', 'coder started');

    commitIn(kept.worktreePath!, 'a.txt');
    writeFileSync(path.join(kept.worktreePath!, 'b.txt'), 'not committed\n');
    const r1 = await h.cmd<FinishResult>({ type: 'finish_task', taskId: kept.id });
    expect(r1.removed).toBe(false);
    expect(r1.text).toBe(
      `Kept the worktree at ${kept.worktreePath}: the worktree has uncommitted changes (1 file); task/unpushed is not pushed to origin or merged into origin/main. Nothing was deleted.`,
    );
    expect(existsSync(path.join(kept.worktreePath!, 'b.txt'))).toBe(true);
    expect(r1.task).toMatchObject({ status: 'done', worktreePath: kept.worktreePath });
    expect(task(kept.id).log.at(-1)?.text).toBe(r1.text);
    expect(h.chat('Coder').state).toBe('stopped');

    // The task branch is clean and on origin/main, but the code is on an unpushed branch in a worktree inside it.
    const sub = path.join(coded.worktreePath!, '.claude', 'worktrees', 'sub');
    git(coded.worktreePath!, 'worktree', 'add', '--quiet', '-b', 'feature/sub', sub);
    commitIn(sub, 'c.txt');
    const r2 = await h.cmd<FinishResult>({ type: 'finish_task', taskId: coded.id });
    expect(r2.removed).toBe(false);
    expect(r2.text).toContain('feature/sub is not pushed to origin');
    expect(existsSync(sub)).toBe(true);

    commitIn(gone.worktreePath!, 'd.txt');
    git(gone.worktreePath!, 'push', '--quiet', 'origin', 'task/pushed');
    const r3 = await h.cmd<FinishResult>({ type: 'finish_task', taskId: gone.id });
    expect(r3).toMatchObject({ removed: true, task: { status: 'done', worktreePath: null } });
    expect(r3.text).toBe(`Removed the worktree at ${gone.worktreePath}; nothing in it was unsaved. The branch task/pushed stays.`);
    expect(existsSync(gone.worktreePath!)).toBe(false);
    expect(git(h.repo, 'branch', '--list', '--format=%(refname:short)', 'task/*').split('\n').map((b) => b.trim())).toEqual(['task/code-elsewhere', 'task/pushed', 'task/unpushed']);
  });
});

describe('suggested tasks', () => {
  it('a new_task call becomes a suggested task that starts with its worktree in one step, or is dismissed', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({ Master: 'Claude Work' });
    await turn('Master', async (_p, ctx) => {
      await ctx.call('new_task', { name: 'Split the parser', reason: 'A separate coding job' });
      await ctx.call('new_task', { name: 'Rename helpers', reason: 'Not now' });
      return 'suggested two';
    });
    const [split, rename] = h.engine.snapshot().tasks;
    expect(split).toMatchObject({ status: 'suggested', suggestedBy: h.chat('Master').id, reason: 'A separate coding job', worktreePath: null });
    expect(h.engine.snapshot().messages.filter((m) => m.kind === 'new_task').map((m) => [m.from, m.to, m.text])).toEqual([
      [h.chat('Master').id, 'user', 'Split the parser'],
      [h.chat('Master').id, 'user', 'Rename helpers'],
    ]);
    await expect(openChat(projectId, split!.id, 'Too early')).rejects.toThrow('not started yet');

    const started = await h.cmd<Task>({ type: 'start_suggested_task', taskId: split!.id });
    expect(started).toMatchObject({ status: 'open', branch: 'task/split-the-parser' });
    expect(git(started.worktreePath!, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('task/split-the-parser');

    await h.cmd({ type: 'dismiss_task', taskId: rename!.id });
    expect(task(rename!.id).status).toBe('dismissed');
    await expect(h.cmd({ type: 'start_suggested_task', taskId: rename!.id })).rejects.toThrow('not a suggestion');
    const next = await turn('Master', (p) => p);
    expect(next).toContain('The user dismissed the task you suggested, "Rename helpers".');
  });
});
