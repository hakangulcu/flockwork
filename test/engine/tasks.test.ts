import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { emptyRuleSet } from '../../src/engine/rules.js';
import { Store } from '../../src/engine/store.js';
import { runSetup } from '../../src/engine/worktrees.js';
import { hisOwn } from '../../src/shared/app-requests.js';
import type { FinishResult, Id, MergeChanges, MergeState, Task } from '../../src/shared/protocol.js';
import { gate, git, killedNow, pushFromElsewhere, startHarness, type Harness, type Script } from './harness.js';


let h: Harness;
afterEach(async () => {
  await h?.close();
});

const task = (id: Id): Task => h.engine.snapshot().tasks.find((t) => t.id === id)!;
const create = (projectId: Id, name: string, baseBranch?: string) => h.cmd<Task>({ type: 'create_task', projectId, name, baseBranch });
const openChat = (projectId: Id, taskId: Id | null, name: string, coder?: boolean, account = 'Claude Work', parentId: Id | null = null) =>
  h.cmd({
    type: 'open_chat',
    projectId,
    taskId,
    parentId,
    name,
    accountId: h.account(account).id,
    model: 'sonnet',
    effort: null,
    permissionMode: 'auto',
    firstMessage: null,
    coder,
  });
// "Keep it separate from the other accounts" in Settings.
async function keepSeparate(account: string): Promise<void> {
  const target = { accountId: h.account(account).id, choices: { settings: false, tools: false, sessions: false, separate: true, handover: false } };
  const [plan] = await h.cmd<{ fingerprint: string }[]>({ type: 'plan_sharing', targets: [target] });
  await h.cmd({ type: 'apply_sharing', plans: [{ target, fingerprint: plan!.fingerprint }] });
}
const startedWith = (name: string) => h.claude.started.find((s) => s.name === name)?.options;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// One turn of `chat` running `script`; resolves with its result.
async function turn(chat: string, script: Script): Promise<string> {
  h.scripts.set(chat, script);
  const before = h.turns.length;
  await h.cmd({ type: 'send', chatId: h.chat(chat).id, text: 'go' });
  const t = await h.waitFor(() => h.turns.slice(before).find((x) => x.chat === chat && x.result !== null), `${chat} turn`);
  return t.result!;
}

// A setup whose child ignores SIGTERM: Finish takes its 3 s grace, so the task stays "finishing" meanwhile.
async function stubbornSetupFor(projectId: Id, name: string): Promise<{ t: Task }> {
  const pidFile = path.join(h.dataDir, `${name.replace(/\W+/g, '-')}.pid`);
  await h.cmd({ type: 'update_project', projectId, baseBranch: 'main', setupCommand: `(trap '' TERM; sleep 30) & echo $! > '${pidFile}'; wait`, copyFiles: [] });
  const t = await create(projectId, name);
  await h.waitFor(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim(), 'setup child started');
  await h.cmd({ type: 'update_project', projectId, baseBranch: 'main', setupCommand: null, copyFiles: [] });
  return { t };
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
    await expect(openChat(projectId, t.id, 'Second coder', true)).rejects.toThrow('Refused: "Coder" already answers for the code in branch "Fix the import!"');
    await openChat(projectId, t.id, 'Reader');
    await openChat(projectId, null, 'Shared');
    // An empty task id is a mistake, not a shared chat: it would open in the project's main checkout.
    for (const blank of ['', '  ']) await expect(openChat(projectId, blank, 'Blank')).rejects.toThrow('The branch id is empty: name a branch, or none for a shared chat.');
    await h.waitFor(() => startedWith('Coder') && startedWith('Reader') && startedWith('Shared'), 'chats started');
    expect(startedWith('Coder')).toMatchObject({ cwd: t.worktreePath, readOnly: false });
    expect(startedWith('Reader')).toMatchObject({ cwd: t.worktreePath, readOnly: true });
    expect(startedWith('Shared')).toMatchObject({ cwd: h.repo, readOnly: true });
    expect(task(t.id).coderChatId).toBe(h.chat('Coder').id);
    expect(h.engine.snapshot().chats.filter((c) => c.name === 'Second coder' || c.name === 'Blank')).toEqual([]);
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

  it('starts from a branch only the remote has, also in a clone of one branch, once the project is there and trusted', async () => {
    h = await startHarness();
    await h.setup({});
    git(h.origin, 'branch', 'release', 'main');
    const clone = path.join(h.dataDir, 'clone');
    git(h.dataDir, 'clone', '--quiet', '--single-branch', h.origin, clone);
    const add = (baseBranch: string) => h.cmd<{ id: Id }>({ type: 'create_project', name: 'Clone', repoPath: clone, baseBranch });
    await expect(add('release')).rejects.toThrow('The branch "release" is not on this Mac, and the app asks the remote only once you trust the project.');
    const p = await add('main');
    await h.cmd({ type: 'update_project', projectId: p.id, baseBranch: 'release', setupCommand: null, copyFiles: [] });
    const t = await create(p.id, 'On the release');
    expect(t.log.map((l) => l.text)).toContain('Fetched origin; started from origin/release.');
    expect(git(t.worktreePath!, 'rev-parse', 'HEAD')).toBe(git(h.origin, 'rev-parse', 'release'));
  });

  it("copies the project's files and runs its setup command in a new worktree, with the output in the task's log", async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    writeFileSync(path.join(h.repo, '.env'), 'KEY=made-up\n');
    await h.cmd({ type: 'update_project', projectId, baseBranch: 'main', setupCommand: 'echo ready > setup-done.txt && echo set up', copyFiles: ['.env', 'missing.txt'] });

    const t = await create(projectId, 'With setup');
    const done = await h.waitFor(() => task(t.id).log.find((l) => l.text.startsWith('Setup command')), 'setup');
    expect(done.text).toMatch(/^Setup command "echo ready > setup-done.txt && echo set up" finished\.\n(.|\n)*set up$/);
    expect(readFileSync(path.join(t.worktreePath!, '.env'), 'utf8')).toBe('KEY=made-up\n');
    expect(readFileSync(path.join(t.worktreePath!, 'setup-done.txt'), 'utf8')).toBe('ready\n');
    expect(task(t.id).log.filter((l) => l.level === 'warning').map((l) => l.text)).toEqual([`Did not copy missing.txt: it is not in ${h.repo}.`]);
  });

  it('refuses branch names git could read as options, and files to copy outside the repository or in .git', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    const marker = path.join(h.dataDir, 'injected');
    const evil = `--upload-pack=touch ${marker}`;
    const project = { type: 'update_project', projectId, baseBranch: 'main', setupCommand: null, copyFiles: [] as string[] } as const;
    await expect(h.cmd({ type: 'create_project', name: 'Evil', repoPath: h.repo, baseBranch: evil })).rejects.toThrow(`"${evil}" is not a valid branch name.`);
    await expect(h.cmd({ ...project, baseBranch: evil })).rejects.toThrow('is not a valid branch name.');
    await expect(h.cmd({ ...project, baseBranch: 'two..dots' })).rejects.toThrow('"two..dots" is not a valid branch name.');
    await expect(create(projectId, 'Evil', evil)).rejects.toThrow('is not a valid branch name.');
    expect(existsSync(marker)).toBe(false);
    // A base branch the repository does not have, and a second project on the same folder, are refused at once.
    const clone = path.join(path.dirname(h.repo), 'clone');
    git(path.dirname(h.repo), 'clone', '--quiet', h.origin, 'clone');
    git(clone, 'remote', 'remove', 'origin'); // with one, it says that this is not asked yet (trust.test.ts)
    await expect(h.cmd({ type: 'create_project', name: 'Staging', repoPath: clone, baseBranch: 'staging' })).rejects.toThrow(
      `${clone} has no branch "staging". Branches found: main.`,
    );
    // Many branches: the likely ones first (the usual bases, then names close to the one given), at most 10.
    for (const b of ['develop', 'staging-old', ...Array.from({ length: 12 }, (_, i) => `aa-${String(i).padStart(2, '0')}`)]) git(clone, 'branch', b);
    await expect(h.cmd({ type: 'create_project', name: 'Staging', repoPath: clone, baseBranch: 'staging' })).rejects.toThrow(
      `${clone} has no branch "staging". Branches found: main, develop, staging-old, aa-00, aa-01, aa-02, aa-03, aa-04, aa-05, aa-06, and 5 more.`,
    );
    await expect(h.cmd({ type: 'create_project', name: 'Again', repoPath: h.repo + '/', baseBranch: 'main' })).rejects.toThrow(
      `Project "Demo" already uses ${h.repo}/: open it, or pick another folder.`,
    );
    // A folder that can hold no project is refused at once, with the reason.
    const [plain, gone, sub] = ['plain', 'gone', 'repo/pkg'].map((d) => path.join(path.dirname(h.repo), d)) as [string, string, string];
    mkdirSync(plain);
    mkdirSync(sub);
    const add = (repoPath: string) => h.cmd({ type: 'create_project', name: 'New', repoPath, baseBranch: 'main' });
    await expect(add(plain)).rejects.toThrow(`${plain} is not a git repository`);
    await expect(add(gone)).rejects.toThrow(`There is no folder ${gone}.`);
    await expect(add(sub)).rejects.toThrow(`${sub} is a folder inside the repository ${realpathSync(h.repo)}. Add that folder instead: branches work in the whole repository.`);
    for (const noFiles of [h.origin, path.join(h.repo, '.git')]) await expect(add(noFiles)).rejects.toThrow(`${noFiles} holds git's own data and no working files`);
    const { PATH } = process.env;
    process.env.PATH = plain;
    try {
      await expect(add(clone)).rejects.toThrow('git does not run on this Mac');
    } finally {
      process.env.PATH = PATH;
    }
    // Two calls for one new folder at the same time: one project.
    const both = await Promise.allSettled(['One', 'Two'].map((name) => h.cmd({ type: 'create_project', name, repoPath: clone, baseBranch: 'main' })));
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(h.engine.snapshot().projects.map((p) => p.baseBranch)).toEqual(['main', 'main']);
    expect(h.engine.snapshot().tasks).toEqual([]);

    mkdirSync(path.join(h.dataDir, 'outside'));
    symlinkSync(path.join(h.dataDir, 'outside'), path.join(h.repo, 'link'));
    for (const [file, why] of [
      ['.', 'that is the whole repository'],
      ['.git', "git's own files are never copied"],
      ['sub/../.git/config', "git's own files are never copied"],
      ['.GIT/config', "git's own files are never copied"],
      ['/etc/hosts', 'only paths inside the repository can be copied'],
      ['../outside', 'only paths inside the repository can be copied'],
      ['link', 'only paths inside the repository can be copied'],
    ]) {
      await expect(h.cmd({ ...project, copyFiles: [file!] })).rejects.toThrow(`Refused to copy "${file}": ${why}.`);
    }
    expect(h.engine.snapshot().projects[0]!.copyFiles).toEqual([]);
  });

  it('a setup command that runs too long is stopped with everything it started', async () => {
    const dir = path.join((h = await startHarness()).dataDir, 'setup');
    mkdirSync(dir);
    const pid = path.join(dir, 'child.pid');
    // On a busy Mac the shell can take longer than that to come this far.
    for (let ms = 300; !existsSync(pid) && ms < 10_000; ms *= 2) {
      const out = await runSetup('sleep 30 & echo $! > child.pid; wait', dir, ms).done;
      expect(out.ok).toBe(false);
      expect(out.text).toMatch(/^Setup command ".*" timed out after \d s and was stopped\./);
    }
    const child = Number(readFileSync(pid, 'utf8'));
    await h.waitFor(() => !alive(child), 'the background child stopped');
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

    // A reader's turns never move it, not even with a worktree the reader made; nor the coder's next turn.
    await turn('Coder', edit(path.join(wt, 'README.md'), null));
    await h.waitFor(() => task(t.id).codeBranch === 'task/code-moves', 'code on the task branch again');
    await openChat(projectId, t.id, 'Reader');
    await h.waitFor(() => h.chat('Reader')?.state === 'idle', 'reader started');
    await turn('Reader', () => {
      git(wt, 'worktree', 'add', '--quiet', '-b', 'reader/own', path.join(wt, '.claude', 'worktrees', 'reader'));
      return 'made a worktree';
    });
    await turn('Coder', () => 'read only');
    await new Promise((r) => setTimeout(r, 200));
    expect(task(t.id).codeBranch).toBe('task/code-moves');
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
    expect(r1.text).toMatch(
      new RegExp(`^Kept the worktree at ${kept.worktreePath}: the worktree has uncommitted changes \\(1 file\\): b\\.txt; task/unpushed is not pushed to origin or merged into origin/main: \\w+ add a\\.txt\\. Nothing was deleted\\.`),
    );
    expect(r1.blockers.map((b) => b.items.map((i) => i.replace(/^\w{7,} /, '')))).toEqual([['b.txt'], ['add a.txt']]);
    expect(existsSync(path.join(kept.worktreePath!, 'b.txt'))).toBe(true);
    expect(r1.ignored).toEqual([]); // other problems than ignored files: no delete offer
    expect(task(kept.id).log.at(-1)?.text).toBe(r1.text);
    // The task is still open and its coder untouched: it can go on at once.
    expect(r1.task).toMatchObject({ status: 'open', worktreePath: kept.worktreePath });
    expect(h.proc('Coder').stopCalls).toBe(0);
    expect(await turn('Coder', () => 'still here')).toBe('still here');

    // "Finish anyway" closes it and keeps everything; Reopen takes it up again, with its coder.
    const anyway = await h.cmd<FinishResult>({ type: 'finish_task', taskId: kept.id, anyway: true });
    expect(anyway).toMatchObject({ removed: false, blockers: [], task: { status: 'done', worktreePath: kept.worktreePath } });
    expect(readFileSync(path.join(kept.worktreePath!, 'b.txt'), 'utf8')).toBe('not committed\n');
    expect(h.chat('Coder').state).toBe('stopped');
    // A done task's chats do not start again; asks to them are answered at once.
    await expect(h.cmd({ type: 'send', chatId: h.chat('Coder').id, text: 'more' })).rejects.toThrow('Branch "Unpushed" is done.');
    await expect(h.cmd({ type: 'restart_chat', chatId: h.chat('Coder').id })).rejects.toThrow('Branch "Unpushed" is done.');
    await openChat(projectId, null, 'Asker');
    expect(await turn('Asker', async (_p, ctx) => (await ctx.call('ask', { chat: 'Coder', message: 'status?' })).text)).toBe('Task "Unpushed" is done.');
    expect(h.chat('Coder').state).toBe('stopped');
    expect(await h.cmd<Task>({ type: 'reopen_task', taskId: kept.id })).toMatchObject({ status: 'open', coderChatId: h.chat('Coder').id });
    expect(await turn('Coder', () => 'back')).toBe('back');
    // After the user saves the work, Finish again cleans the kept worktree up, also in a task that is done.
    await h.cmd({ type: 'finish_task', taskId: kept.id, anyway: true });
    git(kept.worktreePath!, 'add', 'b.txt');
    git(kept.worktreePath!, 'commit', '--quiet', '-m', 'b');
    git(kept.worktreePath!, 'push', '--quiet', 'origin', 'task/unpushed');
    const again = await h.cmd<FinishResult>({ type: 'finish_task', taskId: kept.id });
    expect(again).toMatchObject({ removed: true, task: { status: 'done', worktreePath: null } });
    await expect(h.cmd({ type: 'finish_task', taskId: kept.id })).rejects.toThrow('already done');
    await expect(h.cmd({ type: 'reopen_task', taskId: kept.id })).rejects.toThrow('its worktree or its branch in git is gone. Start a new branch from task/unpushed instead.');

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

  it('Finish keeps a worktree with files git ignores, unless they are unchanged copies of the files to copy', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    writeFileSync(path.join(h.repo, '.git', 'info', 'exclude'), '.env\nconf/\nscratch.txt\n');
    writeFileSync(path.join(h.repo, '.env'), 'KEY=made-up\n');
    mkdirSync(path.join(h.repo, 'conf'));
    writeFileSync(path.join(h.repo, 'conf', 'a.txt'), 'a\n');
    await h.cmd({ type: 'update_project', projectId, baseBranch: 'main', setupCommand: null, copyFiles: ['.env', 'conf'] });

    const clean = await create(projectId, 'Only copies');
    const r1 = await h.cmd<FinishResult>({ type: 'finish_task', taskId: clean.id });
    expect(r1.removed).toBe(true);

    const edited = await create(projectId, 'Edited copy');
    writeFileSync(path.join(edited.worktreePath!, '.env'), 'KEY=changed\n');
    writeFileSync(path.join(edited.worktreePath!, 'scratch.txt'), 'notes\n');
    const r2 = await h.cmd<FinishResult>({ type: 'finish_task', taskId: edited.id });
    expect(r2.removed).toBe(false);
    expect(r2.text).toBe(`Kept the worktree at ${edited.worktreePath}: the worktree has files git ignores that removing it would delete: .env, scratch.txt. Nothing was deleted. The branch stays open. Its chats go on.`);
    expect(readFileSync(path.join(edited.worktreePath!, '.env'), 'utf8')).toBe('KEY=changed\n');

    // Caches and dependency folders are made again by tools: they do not keep a worktree; anything else ignored does.
    writeFileSync(path.join(h.repo, '.git', 'info', 'exclude'), '.venv/\n__pycache__/\nnotes.local\nvenv\n');
    const made = (wt: string, ...files: string[]) =>
      files.forEach((f) => {
        mkdirSync(path.dirname(path.join(wt, f)), { recursive: true });
        writeFileSync(path.join(wt, f), 'x\n');
      });
    const cached = await create(projectId, 'Caches');
    made(cached.worktreePath!, '.venv/bin/python', '__pycache__/a.pyc', 'src/x/__pycache__/b.pyc', 'src/y/__pycache__/c.pyc');
    const r3 = await h.cmd<FinishResult>({ type: 'finish_task', taskId: cached.id });
    expect(r3.removed).toBe(true);
    expect(r3.text).toMatch(/ Also removed: \.venv, __pycache__ \(3\)\.$/);
    const notes = await create(projectId, 'Notes');
    made(notes.worktreePath!, '.venv/bin/python', 'notes.local', 'venv'); // a file named venv is no cache folder
    const r4 = await h.cmd<FinishResult>({ type: 'finish_task', taskId: notes.id });
    expect(r4.text).toBe(`Kept the worktree at ${notes.worktreePath}: the worktree has files git ignores that removing it would delete: notes.local, venv. Nothing was deleted. The branch stays open. Its chats go on.`);
    // Only ignored files are left: the user may delete exactly those, with one click, and finish.
    expect(r4.ignored).toEqual(['notes.local', 'venv']);
    const partly = await h.cmd<FinishResult>({ type: 'finish_task', taskId: notes.id, deleteIgnored: { entries: ['notes.local'], listedAt: r4.checkedAt } });
    expect(partly).toMatchObject({ removed: false, ignored: ['notes.local', 'venv'] });
    expect(existsSync(path.join(notes.worktreePath!, 'notes.local'))).toBe(true);
    const r5 = await h.cmd<FinishResult>({ type: 'finish_task', taskId: notes.id, deleteIgnored: { entries: ['notes.local', 'venv'], listedAt: r4.checkedAt } });
    expect(r5.removed).toBe(true);
    expect(r5.text).toMatch(/ Deleted as you asked: notes\.local, venv\. Also removed: \.venv\.$/);
    expect(existsSync(notes.worktreePath!)).toBe(false);
  });

  it('Finish sees untracked work even where git is set to hide untracked files', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    git(h.repo, 'config', 'status.showUntrackedFiles', 'no');
    const t = await create(projectId, 'Hidden work');
    writeFileSync(path.join(t.worktreePath!, 'work.txt'), 'mine\n');
    const r = await h.cmd<FinishResult>({ type: 'finish_task', taskId: t.id });
    expect(r.removed).toBe(false);
    expect(r.text).toContain('the worktree has uncommitted changes (1 file)');
    expect(readFileSync(path.join(t.worktreePath!, 'work.txt'), 'utf8')).toBe('mine\n');
  });

  it('an agreed delete takes nothing written into the folder after the list was shown', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    writeFileSync(path.join(h.repo, '.git', 'info', 'exclude'), 'build/\n');
    const t = await create(projectId, 'Build');
    mkdirSync(path.join(t.worktreePath!, 'build'));
    writeFileSync(path.join(t.worktreePath!, 'build', 'out'), 'x\n');
    const finish = (r?: FinishResult) => h.cmd<FinishResult>({ type: 'finish_task', taskId: t.id, ...(r ? { deleteIgnored: { entries: r.ignored, listedAt: r.checkedAt } } : {}) });
    const r1 = await finish();
    await new Promise((r) => setTimeout(r, 5));
    writeFileSync(path.join(t.worktreePath!, 'build', 'report.md'), 'work\n');
    const r2 = await finish(r1);
    expect(r2).toMatchObject({ removed: false, ignored: ['build/'] });
    expect(r2.text).toContain('some of them were written after you saw the list: build/report.md');
    expect(readdirSync(path.join(t.worktreePath!, 'build'))).toEqual(['out', 'report.md']);
    expect((await finish(r2)).removed).toBe(true);
  });

  it('Finish looks again after the chats stopped, and keeps what one wrote until then', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    const t = await create(projectId, 'Last words');
    await openChat(projectId, t.id, 'Coder', true);
    await h.waitFor(() => h.chat('Coder')?.state === 'idle', 'coder started');
    const proc = h.proc('Coder');
    const stop = proc.stop.bind(proc);
    proc.stop = async () => {
      writeFileSync(path.join(t.worktreePath!, 'late.txt'), 'mine\n');
      await stop();
    };
    const r = await h.cmd<FinishResult>({ type: 'finish_task', taskId: t.id });
    expect(r).toMatchObject({ removed: false, blockers: [{ items: ['late.txt'] }], task: { status: 'open' } });
    expect(r.text).toMatch(/The branch stays open\. Its chats were stopped; write to one to go on\.$/);
    expect(await turn('Coder', () => 'back')).toBe('back');
  });

  it('quitting takes back a worktree that is still being made', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    const marker = path.join(h.dataDir, 'hook-runs');
    writeFileSync(path.join(h.repo, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\ntouch '${marker}'\nsleep 30\n`, { mode: 0o755 });
    const made = create(projectId, 'Cut short').catch((e: Error) => e.message);
    await h.waitFor(() => existsSync(marker), 'the hook runs');
    await h.engine.shutdown();
    expect(await made).toContain('the app is closing');
    expect(readdirSync(path.join(h.worktrees, 'demo'))).toEqual([]);
    expect(git(h.repo, 'branch', '--list', 'task/*')).toBe('');
  });

  it('quitting while files are copied starts no setup command, and the log says so', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    mkdirSync(path.join(h.repo, 'data'));
    for (let i = 0; i < 4_000; i++) writeFileSync(path.join(h.repo, 'data', `${i}`), 'x');
    const ran = path.join(h.dataDir, 'setup-ran');
    await h.cmd({ type: 'update_project', projectId, baseBranch: 'main', setupCommand: `touch '${ran}'; sleep 30`, copyFiles: ['data'] });
    const made = create(projectId, 'Copy');
    await h.waitFor(() => existsSync(path.join(h.worktrees, 'demo', 'copy', 'data')), 'copying');
    await h.engine.shutdown();
    const t = await made;
    expect(t.log.slice(-2).map((l) => [l.level, l.text])).toEqual([
      ['warning', expect.stringMatching(/^Could not copy data: the app is closing/i)],
      ['warning', `The app closed while this worktree was made: the setup command "touch '${ran}'; sleep 30" did not run. Run it in ${t.worktreePath} if it is needed.`],
    ]);
    expect(existsSync(ran)).toBe(false);
  });

  it('while Finish runs, nothing starts in the task and a second Finish is refused', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    const t = await create(projectId, 'Racing');
    await openChat(projectId, t.id, 'Coder', true);
    await h.waitFor(() => h.chat('Coder')?.state === 'idle', 'coder started');
    const finished = h.cmd<FinishResult>({ type: 'finish_task', taskId: t.id });
    await h.waitFor(() => h.chat('Coder').state === 'stopped', 'Finish stopped the coder');
    const [first, send, second, restart] = await Promise.allSettled([
      finished,
      h.cmd({ type: 'send', chatId: h.chat('Coder').id, text: 'one more thing' }),
      h.cmd({ type: 'finish_task', taskId: t.id }),
      h.cmd({ type: 'restart_chat', chatId: h.chat('Coder').id }),
    ]);
    expect(first).toMatchObject({ status: 'fulfilled', value: { removed: true } });
    expect((send as PromiseRejectedResult).reason.message).toBe('Branch "Racing" is finishing.');
    expect((restart as PromiseRejectedResult).reason.message).toBe('Branch "Racing" is finishing.');
    expect((second as PromiseRejectedResult).reason.message).toBe('Branch "Racing" is already finishing.');
    await new Promise((r) => setTimeout(r, 100));
    expect(h.claude.started.filter((s) => s.name === 'Coder')).toHaveLength(1);
    expect(h.chat('Coder').state).toBe('stopped');
  });

  it('unchanged copies git does not ignore go with the worktree, and stay in one that is locked', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    writeFileSync(path.join(h.repo, '.env'), 'KEY=made-up\n'); // not ignored: untracked in the worktree
    await h.cmd({ type: 'update_project', projectId, baseBranch: 'main', setupCommand: null, copyFiles: ['.env'] });
    const plain = await create(projectId, 'Plain copy');
    expect((await h.cmd<FinishResult>({ type: 'finish_task', taskId: plain.id })).removed).toBe(true);
    expect(existsSync(plain.worktreePath!)).toBe(false);

    const locked = await create(projectId, 'Locked');
    git(h.repo, 'worktree', 'lock', locked.worktreePath!);
    const r = await h.cmd<FinishResult>({ type: 'finish_task', taskId: locked.id });
    expect(r.removed).toBe(false);
    expect(r.text).toContain('the worktree is locked in git');
    expect(readFileSync(path.join(locked.worktreePath!, '.env'), 'utf8')).toBe('KEY=made-up\n');
  });

  it('a code worktree outside the task worktree is checked for unsaved work only, and never removed', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    const t = await create(projectId, 'Code in main');
    await openChat(projectId, t.id, 'Coder', true);
    await h.waitFor(() => h.chat('Coder')?.state === 'idle', 'coder started');
    writeFileSync(path.join(h.repo, '.git', 'info', 'exclude'), 'local.cfg\n');
    writeFileSync(path.join(h.repo, 'local.cfg'), 'mine\n');
    await turn('Coder', (_p, ctx) => {
      ctx.emit({ type: 'item', item: { type: 'tool_call', callId: 'e', name: 'Edit', input: { file_path: path.join(h.repo, 'README.md') }, subagentOf: null } });
      return 'edited in the main checkout';
    });
    await h.waitFor(() => task(t.id).codeBranch === 'main', 'code on main');
    const r = await h.cmd<FinishResult>({ type: 'finish_task', taskId: t.id });
    expect(r.removed).toBe(true);
    expect(readFileSync(path.join(h.repo, 'local.cfg'), 'utf8')).toBe('mine\n');
  });

  // A setup whose child ignores SIGTERM and outlives the shell; the child's pid is written outside the worktree.
  const stubbornSetup = async (projectId: Id, name: string, began = () => {}) => {
    const pidFile = path.join(h.dataDir, `${slugOf(name)}.pid`);
    await h.cmd({ type: 'update_project', projectId, baseBranch: 'main', setupCommand: `(trap '' TERM; sleep 30) & echo $! > '${pidFile}'; wait`, copyFiles: [] });
    const t = await create(projectId, name);
    began();
    await h.waitFor(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim(), 'setup child started');
    return { t, child: Number(readFileSync(pidFile, 'utf8')) };
  };
  const slugOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-');

  it('closing the app stops a setup command with everything it started, also children that ignore SIGTERM, while chats stop', async () => {
    h = await startHarness({ stopTimeoutMs: 3_000 });
    const { projectId } = await h.setup({ Hung: 'Claude Work' });
    const { child } = await stubbornSetup(projectId, 'Stubborn setup');
    await turn('Hung', () => 'started');
    h.proc('Hung').stop = () => new Promise(() => {}); // a chat whose stop never ends
    const closing = h;
    h = undefined as unknown as Harness;
    const began = Date.now();
    await closing.close();
    // The setup's grace and the hung chat's stop, 3 s each, run side by side, inside the app's 8 s.
    expect(Date.now() - began).toBeLessThan(5_700);
    expect(alive(child)).toBe(false);
  });

  it.each(['at once', 'a second later', 'while its number is of another program'])('the next engine ends a setup command that one that died left running, before a chat of the task starts, and the log says so (it died %s)', async (when) => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    let left = '';
    const { t, child } = await stubbornSetup(projectId, 'Cut setup', () => (left = when === 'a second later' ? '' : killedNow(h)));
    if (!left) await new Promise((r) => setTimeout(r, 1_000)); // when it started is kept too by now
    const died = h;
    const dataDir = left || killedNow(died);
    const other = when === 'while its number is of another program';
    if (other) {
      const store = new Store(dataDir);
      for (const p of store.listProcesses()) store.putProcess({ ...p, startedAt: new Date(Date.now() - 3_600_000).toISOString() }); // the program there began after that
      store.close();
    }
    h = await startHarness({ dataDir });
    try {
      const start = h.claude.start.bind(h.claude);
      let ranOn: boolean | null = null;
      h.claude.start = (o) => ((ranOn = alive(child)), start(o));
      await openChat(projectId, t.id, 'Coder', true);
      await h.waitFor(() => h.chat('Coder').state === 'idle', 'the coder started');
      expect(ranOn).toBe(other);
      expect(task(t.id).log.at(-1)).toMatchObject({ level: 'warning', text: expect.stringMatching(/^The app ended while the setup command ".+" ran: it may not have finished\. Run it again in .+ if it is needed\.$/s) });
    } finally {
      await died.close();
    }
  });

  it('Finish removes the worktree only after everything its setup started is gone', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    const { t, child } = await stubbornSetup(projectId, 'Stubborn finish');
    const r = await h.cmd<FinishResult>({ type: 'finish_task', taskId: t.id });
    expect(alive(child)).toBe(false);
    expect(r.removed).toBe(true);
  });

  it('a chat in a done task cannot open chats with its tools', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    const t = await create(projectId, 'Closed');
    await openChat(projectId, t.id, 'Coder', true);
    await h.waitFor(() => h.chat('Coder')?.state === 'idle', 'coder started');
    writeFileSync(path.join(t.worktreePath!, 'keep.txt'), 'kept\n');
    await h.cmd({ type: 'finish_task', taskId: t.id, anyway: true });
    expect(() => h.engine.toolOpenChat(h.chat('Coder').id, { name: 'Late helper', account: 'Claude Work', purpose: 'help', reason: 'late' })).toThrow(
      'Task "Closed" is done.',
    );
    expect(h.engine.snapshot().chats.map((c) => c.name)).toEqual(['Coder']);
  });

  it('Finish stops a setup command that still runs instead of waiting for it', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    await h.cmd({ type: 'update_project', projectId, baseBranch: 'main', setupCommand: 'sleep 30', copyFiles: [] });
    const t = await create(projectId, 'Slow setup');
    const r = await h.cmd<FinishResult>({ type: 'finish_task', taskId: t.id });
    expect(r.removed).toBe(true);
    expect(task(t.id).log.map((l) => l.text)).toContain('Stopped the setup command "sleep 30": the branch was finished.');
  });
});

describe("a task's branch on its way into the base", () => {
  it('waits for the coder, starts a stopped one on the click, holds its next turn during the merge, and Finish then sees the branch as landed', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    git(h.repo, 'remote', 'remove', 'origin');
    git(h.repo, 'config', 'user.name', 'Test'); // the app's own merge uses the repository's identity
    git(h.repo, 'config', 'user.email', 'test@example.com');
    const t = await create(projectId, 'Local');
    await openChat(projectId, t.id, 'Coder', true);
    const look = () => h.cmd<MergeState>({ type: 'get_merge', taskId: t.id });

    const work = gate();
    const writing = turn('Coder', async () => {
      writeFileSync(path.join(t.worktreePath!, 'README.md'), 'task\n');
      await work.promise;
      return 'written';
    });
    await h.waitFor(() => h.chat('Coder').state === 'working', 'coder at work');
    expect(await look()).toMatchObject({ step: 'blocked', blocker: { text: '"Coder" is still at work', ask: null } });
    await expect(h.cmd({ type: 'ask_coder', taskId: t.id, job: 'commit' })).rejects.toThrow('"Coder" is still at work');
    work.open();
    await writing;
    const agent = (status: 'started' | 'done') => h.proc('Coder').emit({ type: 'item', item: { type: 'subagent', callId: 'a1', status, description: 'writes on' } });
    agent('started'); // in the background, after the turn
    expect(await look()).toMatchObject({ step: 'blocked', blocker: { text: '"Coder" is still at work', ask: null } });
    agent('done');
    await h.waitFor(() => h.chat('Coder').state !== 'working', 'its agent ended');
    expect(await look()).toMatchObject({ step: 'blocked', blocker: { items: ['README.md'], ask: 'commit' } });

    await h.cmd({ type: 'stop_chat', chatId: h.chat('Coder').id });
    const prompts: string[] = [];
    h.scripts.set('Coder', (p) => {
      prompts.push(p);
      git(t.worktreePath!, 'commit', '-qam', 'done');
      return 'committed';
    });
    await h.cmd({ type: 'ask_coder', taskId: t.id, job: 'commit' });
    await h.waitFor(() => prompts.length && ['idle', 'finished_unread'].includes(h.chat('Coder').state), 'the stopped coder committed');
    // Its own work that lies elsewhere comes along; that of another task never does.
    expect(prompts[0]).toContain(`Commit what belongs to this task and is not committed yet on branch task/local in ${t.worktreePath}`);
    expect(prompts[0]).toMatch(/If you wrote a part of it yourself on another branch or in another worktree, bring that part here too, and nothing else from there\. Never take over the branch or commits of another task.*not sure.*leave it where it is and tell me where it lies/);
    h.scripts.set('Coder', (p) => (prompts.push(p), 'there was nothing to do'));
    for (const job of ['merge', 'pull'] as const) {
      const before = prompts.length;
      await h.cmd({ type: 'ask_coder', taskId: t.id, job });
      await h.waitFor(() => prompts.length > before && ['idle', 'finished_unread'].includes(h.chat('Coder').state), 'the coder answered');
    }
    expect(prompts.map(hisOwn)).toEqual(['', '', '']); // the app wrote them, so none of it stands anywhere as what he wanted
    commitIn(h.repo, 'base.txt');
    const shown = await look();
    expect(shown).toMatchObject({ way: 'merge', step: 'ready', behind: true });
    const changes = () => h.cmd<MergeChanges | null>({ type: 'get_merge_changes', taskId: t.id, at: shown.at });
    expect(await changes()).toMatchObject({ commits: ['done'], files: [{ path: 'README.md' }] });
    expect(await h.cmd({ type: 'get_merge_diff', taskId: t.id, at: shown.at, path: 'README.md' })).toMatchObject({ hunks: [{ lines: ['-demo', '+task'] }] });

    // Only what the panel showed is merged.
    commitIn(t.worktreePath!, 'unseen.txt');
    expect(await changes()).toBeNull();
    const fresh = await h.cmd<MergeState>({ type: 'merge_task', taskId: t.id, at: shown.at });
    expect(fresh).toMatchObject({ step: 'ready', commits: 2, at: { head: git(t.worktreePath!, 'rev-parse', 'HEAD'), base: shown.at.base } });
    expect(git(h.repo, 'rev-parse', 'main')).toBe(shown.at.base);
    expect(task(t.id).log.at(-1)!.text).toBe('task/local was not merged: task/local changed after the panel showed it. Look at it again.');

    // A hook keeps the merge going while another chat writes to the coder.
    const marker = path.join(h.dataDir, 'hook-runs');
    const go = path.join(h.dataDir, 'go');
    writeFileSync(path.join(h.repo, '.git', 'hooks', 'post-merge'), `#!/bin/sh\ntouch '${marker}'\ni=0; while [ ! -e '${go}' ] && [ $((i+=1)) -lt 1200 ]; do sleep 0.1; done\n`, { mode: 0o755 });
    await openChat(projectId, null, 'Lead');
    const merging = h.cmd<MergeState>({ type: 'merge_task', taskId: t.id, at: fresh.at });
    await h.waitFor(() => existsSync(marker), 'the merge runs');
    const before = h.turns.filter((x) => x.chat === 'Coder').length;
    h.scripts.set('Coder', () => `base is ${git(h.repo, 'log', '-1', '--format=%s', 'main')}`);
    await turn('Lead', async (_p, ctx) => (await ctx.call('tell', { chat: 'Coder', message: 'news', reason: 'r', summary: 's' })).text);
    await expect(h.cmd({ type: 'send', chatId: h.chat('Coder').id, text: 'hi' })).rejects.toThrow('is being merged');
    await expect(h.cmd({ type: 'finish_task', taskId: t.id })).rejects.toThrow('is being merged');
    expect(h.turns.filter((x) => x.chat === 'Coder')).toHaveLength(before);
    writeFileSync(go, '');
    expect((await merging).running).toBeNull();
    const held = await h.waitFor(() => h.turns.filter((x) => x.chat === 'Coder')[before]?.result, 'the coder got the message after the merge');
    expect(held).toBe("base is Merge branch 'task/local' into main");
    expect(readFileSync(path.join(h.repo, 'README.md'), 'utf8')).toBe('task\n');
    expect((await look()).step).toBe('landed');
    expect(await h.cmd<FinishResult>({ type: 'finish_task', taskId: t.id })).toMatchObject({ removed: true, blockers: [] });
  });

  it('a push can be cancelled and done again, and the chats go on', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    const t = await create(projectId, 'Remote');
    await openChat(projectId, t.id, 'Coder', true);
    await h.waitFor(() => h.chat('Coder')?.state === 'idle', 'coder started');
    commitIn(t.worktreePath!, 'a.txt');
    const marker = path.join(h.dataDir, 'hook-runs');
    const hook = path.join(h.repo, '.git', 'hooks', 'pre-push');
    writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\nsleep 30\n`, { mode: 0o755 });
    const pushing = h.cmd<MergeState>({ type: 'push_task', taskId: t.id, at: (await h.cmd<MergeState>({ type: 'get_merge', taskId: t.id })).at });
    await h.waitFor(() => existsSync(marker), 'the push runs');
    expect((await h.cmd<MergeState>({ type: 'get_merge', taskId: t.id })).running).toBe('push');
    expect(await h.cmd({ type: 'cancel_merge', taskId: t.id })).toMatchObject({ step: 'ready', running: null });
    expect((await pushing).step).toBe('ready');
    expect(task(t.id).log.at(-1)).toMatchObject({ level: 'info', text: expect.stringContaining('The push was cancelled.') });
    writeFileSync(hook, '#!/bin/sh\n', { mode: 0o755 });
    expect(await h.cmd({ type: 'push_task', taskId: t.id, at: (await h.cmd<MergeState>({ type: 'get_merge', taskId: t.id })).at })).toMatchObject({ step: 'pushed', commits: 0 });
    expect(git(h.origin, 'rev-parse', 'task/remote')).toBe(git(t.worktreePath!, 'rev-parse', 'HEAD'));
    expect(h.chat('Coder').state).toBe('idle');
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
    h.scripts.set('Master', () => 'staffing it');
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

    // Start pressed twice, or Dismiss while it starts: one worktree, the rest refused.
    const again = await Promise.allSettled([
      h.cmd({ type: 'start_suggested_task', taskId: rename!.id }),
      h.cmd({ type: 'start_suggested_task', taskId: rename!.id }),
      h.cmd({ type: 'dismiss_task', taskId: rename!.id }),
    ]);
    expect(again.map((x) => x.status)).toEqual(['fulfilled', 'rejected', 'rejected']);
    expect(again.slice(1).map((x) => (x as PromiseRejectedResult).reason.message)).toEqual([
      'Branch "Rename helpers" is already starting.',
      'Branch "Rename helpers" is starting; it cannot be dismissed now.',
    ]);
    expect(readdirSync(path.join(h.worktrees, 'demo'))).toEqual(['rename-helpers', 'split-the-parser']);
    expect(task(rename!.id).status).toBe('open');
    // Each Start gives the master a turn to staff its task.
    const told = () => h.turns.filter((t) => t.chat === 'Master' && t.prompt.includes('The user started the task you suggested') && t.result);
    await h.waitFor(() => told().length === 2, 'Master told of both starts');

    await turn('Master', async (_p, ctx) => {
      await ctx.call('new_task', { name: 'Not wanted', reason: 'Not now' });
      return 'suggested';
    });
    const unwanted = h.engine.snapshot().tasks.find((x) => x.name === 'Not wanted')!;
    await h.cmd({ type: 'dismiss_task', taskId: unwanted.id });
    expect(task(unwanted.id).status).toBe('dismissed');
    await expect(h.cmd({ type: 'start_suggested_task', taskId: unwanted.id })).rejects.toThrow('not a suggestion');
    const next = await turn('Master', (p) => p);
    expect(next).toContain('The user dismissed the task you suggested, "Not wanted".');

    // Started while the master is at its account limit: it reads the news once the limit resets.
    await turn('Master', async (_p, ctx) => {
      await ctx.call('new_task', { name: 'While limited', reason: 'Later' });
      return 'suggested';
    });
    h.proc('Master').emit({ type: 'account_limit', resetsAt: new Date(Date.now() + 3_600_000).toISOString() });
    await h.waitFor(() => h.chat('Master').state === 'account_limit', 'Master at its limit');
    const limited = h.engine.snapshot().tasks.find((x) => x.name === 'While limited')!;
    await h.cmd({ type: 'start_suggested_task', taskId: limited.id });
    const notes = h.engine.snapshot().messages.filter((m) => m.to === h.chat('Master').id && m.text.includes('"While limited"'));
    expect(notes.map((m) => [m.kind, m.status])).toEqual([['note', 'queued']]);
  });

  it('what a chat behind "Keep separate" suggested stays there, also once that chat is off the map', async () => {
    h = await startHarness();
    await h.setup({ Sep: 'Gemini', Mine: 'Claude Work' });
    await keepSeparate('Gemini');
    await turn('Sep', async (_p, ctx) => (await ctx.call('new_task', { name: 'Acme layoffs', reason: 'x' })).text);
    const listed = () => turn('Mine', async (_p, ctx) => (await ctx.call('list_chats')).text);
    expect(JSON.parse(await listed()).tasks).toEqual([]);
    await h.cmd({ type: 'remove_chat', chatId: h.chat('Sep').id });
    expect(JSON.parse(await listed()).tasks).toEqual([]);
  });

  // What a chat gets to know of a task by its tools.
  const listed = (by: string) => JSON.parse(h.engine.toolListChats(h.chat(by).id).text) as { chats: { name: string; task: string | null }[]; tasks: { name: string }[] };
  const said = async (does: () => unknown) => {
    try {
      return ((await does()) as { text: string }).text;
    } catch (err) {
      return (err as Error).message;
    }
  };
  let helpers = 0;
  const opens = (by: string, taskId?: string) => said(() => h.engine.toolOpenChat(h.chat(by).id, { name: `Helper ${++helpers}`, purpose: 'p', reason: 'r', taskId }));
  const waitsFor = (by: string, mergeOf: string) => said(() => h.engine.toolNeedUser(h.chat(by).id, { what: 'Merge it', mergeOf }));

  it('a task with a chat behind "Keep separate" is not there for the other side, in both directions, unless the chat is in it', async () => {
    h = await startHarness({ stopTimeoutMs: 1_000 });
    const { projectId } = await h.setup({ Mine: 'Claude Work', Heir: 'Claude Work', Sep: 'Gemini' });
    const [ours, theirs] = [await create(projectId, 'Our parser'), await create(projectId, 'Acme layoffs')];
    await openChat(projectId, ours.id, 'Our coder', true);
    await openChat(projectId, theirs.id, 'Sep coder', true, 'Gemini');
    await keepSeparate('Gemini');
    const none = (ref: string) => `No task "${ref}" in your project. list_chats lists the tasks.`;
    const only = async (by: string, own: Task, other: Task) => {
      expect(listed(by).tasks.map((t) => t.name)).toEqual([own.name]);
      for (const ref of [other.id, other.name, 'never was']) expect([await opens(by, ref), await waitsFor(by, ref)]).toEqual([none(ref), none(ref)]);
    };
    await only('Mine', ours, theirs);
    await only('Sep', theirs, ours);
    expect(await opens('Sep', theirs.name)).toContain('in task "Acme layoffs"');

    // The user's own hand is free. The chat that he put there sees the task and works in it; the others of its account do not.
    await openChat(projectId, theirs.id, 'Guest', false, 'Claude Work', h.chat('Mine').id);
    expect(listed('Guest').tasks.map((t) => t.name)).toEqual(['Our parser', 'Acme layoffs']);
    expect(await opens('Guest')).toContain('in task "Acme layoffs"');
    expect(listed('Mine').chats.find((c) => c.name === 'Guest')).toMatchObject({ task: 'unknown' });
    await h.cmd({ type: 'hand_over_master', fromChatId: h.chat('Mine').id, toChatId: h.chat('Heir').id });
    expect(h.engine.snapshot().messages.find((m) => m.to === h.chat('Heir').id && m.kind === 'note')!.text).toMatch(/\n- "Guest" \(Claude Work, \w+\)/);

    // Nor once those chats are off the map, or the task is done.
    await h.cmd({ type: 'remove_chat', chatId: h.chat('Sep coder').id });
    await h.cmd({ type: 'finish_task', taskId: theirs.id, anyway: true });
    await only('Mine', ours, theirs);
    expect(await said(() => h.engine.toolTell(h.chat('Mine').id, { chat: 'Guest', message: 'hi', reason: 'r' }))).toBe('Its task is done.');
  });

  it('without a wall chats of several accounts see, open and wait for one task, and hear of its merge', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({ Work: 'Claude Work', Private: 'Claude Personal', Gem: 'Gemini' });
    const t = await create(projectId, 'Together');
    await openChat(projectId, t.id, 'Coder', true);
    await openChat(projectId, t.id, 'Reader', false, 'Claude Personal');
    await openChat(projectId, t.id, 'Gem reader', false, 'Gemini');
    await h.waitFor(() => h.chats().every((c) => c.state !== 'starting'), 'chats started');
    for (const by of ['Work', 'Private', 'Gem']) {
      const { chats, tasks } = listed(by);
      expect(tasks).toEqual([{ id: t.id, name: 'Together', status: 'open', branch: t.branch, coder: 'Coder' }]);
      expect(chats.filter((c) => c.task === 'Together').map((c) => c.name)).toEqual(expect.arrayContaining(['Coder', 'Reader', 'Gem reader']));
      expect(await opens(by, 'Together')).toContain('in task "Together"');
      expect(await waitsFor(by, t.id)).toContain(`When ${t.branch} is merged into main, the app starts your next turn`);
    }
    commitIn(t.worktreePath!, 'a.txt');
    git(t.worktreePath!, 'push', '--quiet', 'origin', `${t.branch}:main`); // merged on the remote
    await h.cmd({ type: 'get_merge', taskId: t.id });
    for (const by of ['Work', 'Private', 'Gem']) await h.waitFor(() => h.turns.some((x) => x.chat === by && x.prompt.includes(`${t.branch} was merged into main. "Merge it" is done: go on.`)), `${by} goes on`);
  });

  it('while Night mode is on one starts by itself, once, and nothing ever shows it as waiting; one from before, and all once it is off, wait', async () => {
    h = await startHarness();
    await h.setup({ Master: 'Claude Work' });
    const night = (on: boolean) => h.engine.handleCommand({ id: 'n', type: 'set_night_mode', on }, {} as never);
    const suggest = (name: string) => turn('Master', async (_p, ctx) => (await ctx.call('new_task', { name, reason: 'A separate job' })).text);
    const now = () => h.engine.snapshot().tasks.map((t) => [t.name, t.status, t.night?.did]);
    await suggest('Before');
    await night(true);
    const at = h.events.length;
    expect(await suggest('By night')).toMatch(/^Night mode, which the user turned on, started the task you suggested, "By night" \(task id [\w-]+, branch task\/by-night\)\. Open chats in it with open_chat/);
    const byNight = h.engine.snapshot().tasks.find((x) => x.name === 'By night')!;
    expect(git(byNight.worktreePath!, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('task/by-night');
    expect(byNight.log.map((l) => l.text)).toContain('Night mode, which you turned on, started it.');
    const told = h.events.slice(at);
    expect(told.flatMap((e) => (e.type === 'task' && e.task.status === 'suggested' ? [e.task.name] : []))).toEqual([]);
    expect(told.filter((e) => e.type === 'notify' && e.title.includes('suggests'))).toEqual([]);
    expect(now()).toEqual([['Before', 'suggested', undefined], ['By night', 'open', 'started']]);
    await night(false);
    expect(await suggest('After')).toContain('The user starts it from the map.');
    const all = [['Before', 'suggested', undefined], ['By night', 'open', 'started'], ['After', 'suggested', undefined]];
    expect(now()).toEqual(all);

    // Turned on again and started again, it takes up none that waits.
    await night(true);
    await h.close(true);
    h = await startHarness({ dataDir: h.dataDir });
    await turn('Master', () => 'ok');
    expect(now()).toEqual(all);
    expect(readdirSync(path.join(h.worktrees, 'demo'))).toEqual(['by-night']);
    expect(h.turns.some((t) => t.prompt.includes('The user started the task'))).toBe(false);
  });

  it('one that Night mode cannot start waits with the reason, and is not tried again; the Start of the user counts as his', async () => {
    h = await startHarness();
    await h.setup({ Master: 'Claude Work' });
    await h.engine.handleCommand({ id: 'n', type: 'set_night_mode', on: true }, {} as never);
    const suggest = (name: string) => turn('Master', async (_p, ctx) => (await ctx.call('new_task', { name, reason: 'A separate job' })).text);
    renameSync(h.repo, `${h.repo}-away`);
    expect(await suggest('Fails')).toMatch(/^Suggested the task "Fails" .*Night mode could not start it \(.+\), so it waits for the user's Start/s);
    const failed = h.engine.snapshot().tasks.find((x) => x.name === 'Fails')!;
    expect(failed).toMatchObject({ status: 'suggested', worktreePath: null, night: { did: 'failed', why: expect.stringMatching(/\w/) } });
    renameSync(`${h.repo}-away`, h.repo);
    await suggest('Works');
    expect(h.engine.snapshot().tasks.map((t) => [t.name, t.status])).toEqual([['Fails', 'suggested'], ['Works', 'open']]);
    h.scripts.set('Master', () => 'ok');
    expect((await h.cmd<Task>({ type: 'start_suggested_task', taskId: failed.id })).night).toBeUndefined();
    await h.waitFor(() => h.turns.some((t) => t.prompt.includes('The user started the task you suggested, "Fails"')), 'told');
  });

  it('one whose turn to start comes when Night mode is off, or its chat stopped or removed, waits, and nothing is made for it', async () => {
    h = await startHarness();
    await h.setup({ Master: 'Claude Work', Stopped: 'Claude Work', Gone: 'Claude Work' });
    const night = (on: boolean) => h.engine.handleCommand({ id: 'n', type: 'set_night_mode', on }, {} as never);
    const suggest = (by: string, name: string) => h.engine.toolNewTask(h.chat(by).id, { name, reason: 'A separate job' }).then((r) => r.text);
    await night(true);
    const off = [suggest('Master', 'One'), suggest('Master', 'Two')];
    void night(false);
    void night(true); // another night: these were not suggested in it
    for (const said of await Promise.all(off)) expect(said).toContain("Night mode did not start it: it was turned off before its turn came, so it waits for the user's Start");
    const others = [suggest('Stopped', 'Three'), suggest('Gone', 'Four')];
    void h.cmd({ type: 'stop_chat', chatId: h.chat('Stopped').id });
    void h.cmd({ type: 'remove_chat', chatId: h.chat('Gone').id });
    await Promise.all(others);
    const why = ['it was turned off before its turn came', 'it was turned off before its turn came', 'the chat that suggested it was stopped before its turn came', 'the chat that suggested it was removed before its turn came'];
    expect(h.engine.snapshot().tasks.map((t) => [t.name, t.status, t.night?.did, t.night?.why])).toEqual(['One', 'Two', 'Three', 'Four'].map((name, i) => [name, 'suggested', 'held', why[i]]));
    expect(existsSync(path.join(h.worktrees, 'demo'))).toBe(false);
  });

  it('Night mode starts 20 and no more: 30 of one turn, or a chain in which each new chat suggests the next one; on again it begins at zero', async () => {
    h = await startHarness();
    await h.setup({ Master: 'Claude Work' });
    const night = (on: boolean) => h.engine.handleCommand({ id: 'n', type: 'set_night_mode', on }, {} as never);
    const of = (status: string) => h.engine.snapshot().tasks.filter((t) => t.status === status);
    await night(true);
    renameSync(h.repo, `${h.repo}-away`);
    await turn('Master', async (_p, ctx) => (await ctx.call('new_task', { name: 'Fails', reason: 'x' })).text);
    renameSync(`${h.repo}-away`, h.repo);
    const said: string[] = [];
    await turn('Master', async (_p, ctx) => {
      said.push(...(await Promise.all(Array.from({ length: 30 }, (_, i) => ctx.call('new_task', { name: `Part ${i}`, reason: 'x' })))).map((r) => r.text));
      return 'ok';
    });
    expect([of('open').length, of('suggested').length]).toEqual([19, 12]); // the one that failed counts
    const enough = "Night mode did not start it: it had started 20 already, so it waits for the user's Start on the map.";
    expect(said.filter((t) => t.includes(enough))).toHaveLength(11);
    await h.close(true);
    h = await startHarness({ dataDir: h.dataDir });
    expect(await turn('Master', async (_p, ctx) => (await ctx.call('new_task', { name: 'Later', reason: 'x' })).text)).toContain(enough);

    await night(false);
    await night(true);
    const next = (n: number): Script => async (p, ctx) => {
      if (p.startsWith('[') && !p.startsWith('[From chat')) return 'ok';
      const text = (await ctx.call('new_task', { name: `Step ${n}`, reason: 'x' })).text;
      const taskId = /task id ([\w-]+)/.exec(text)?.[1];
      if (!taskId) return text;
      await ctx.call('open_chat', { name: `Chat ${n}`, purpose: 'go on', reason: 'x', taskId, coder: true });
      return (await ctx.call('tell', { chat: `Chat ${n}`, message: 'go on', reason: 'x' })).text;
    };
    for (let n = 1; n < 30; n++) h.scripts.set(`Chat ${n}`, next(n + 1));
    await turn('Master', next(1));
    await h.waitFor(() => h.engine.snapshot().tasks.some((t) => t.name.startsWith('Step') && t.status === 'suggested'), 'its end');
    expect([of('open').length, of('suggested').at(-1)]).toEqual([39, expect.objectContaining({ name: 'Step 21', night: expect.objectContaining({ did: 'held', why: 'it had started 20 already' }) })]);
  }, 60_000);

  it("new_task with startNow starts the task only on the user's word; asked by another chat it stays a suggestion", async () => {
    h = await startHarness();
    await h.setup({ Master: 'Claude Work', Boss: 'Claude Personal', Other: 'Claude Personal' });
    const now = await turn('Master', async (_p, ctx) => (await ctx.call('new_task', { name: 'Both one', reason: 'The user asked for two tasks', startNow: true })).text);
    expect(now).toMatch(/^Started the task "Both one" \(id [\w-]+, branch task\/both-one\)/);
    const one = h.engine.snapshot().tasks.find((x) => x.name === 'Both one')!;
    expect(git(one.worktreePath!, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('task/both-one');

    h.scripts.set('Master', async (_p, ctx) => (await ctx.call('new_task', { name: 'Not now', reason: 'Boss wants it', startNow: true })).text);
    const asked = await turn('Boss', async (_p, ctx) => (await ctx.call('ask', { chat: 'Master', message: 'start a task' })).text);
    expect(asked).toMatch(/^Suggested the task "Not now" .* not started: startNow counts only when the last message you got is the user's own/);
    expect(task(h.engine.snapshot().tasks.find((x) => x.name === 'Not now')!.id).status).toBe('suggested');

    // The user's word counts in a turn another chat started, until another chat writes again.
    const [hold, again] = [gate(), gate()];
    h.scripts.set('Master', async (_p, ctx) => {
      const first = await ctx.call('new_task', { name: 'Still not', reason: 'Boss wants it', startNow: true });
      await hold.promise;
      const second = await ctx.call('new_task', { name: 'Go ahead', reason: 'The user said so', startNow: true });
      await again.promise;
      const third = await ctx.call('new_task', { name: 'Not any more', reason: 'Other wants it', startNow: true });
      return [first, second, third].map((r) => r.text).join('\n');
    });
    const boss = turn('Boss', async (_p, ctx) => (await ctx.call('ask', { chat: 'Master', message: 'start a task' })).text);
    await h.waitFor(() => h.chat('Boss').waitingFor === h.chat('Master').id, 'Boss waits on Master');
    const made = (name: string) => h.waitFor(() => h.engine.snapshot().tasks.find((x) => x.name === name), name);
    await made('Still not');
    await h.cmd({ type: 'send', chatId: h.chat('Master').id, text: 'start it now' });
    hold.open();
    await made('Go ahead');
    await turn('Other', async (_p, ctx) => (await ctx.call('tell', { chat: 'Master', message: 'start one more' })).text);
    again.open();
    const [first, second, third] = (await boss).split('\n');
    expect(first).toMatch(/^Suggested the task "Still not" .*not started/);
    expect(second).toMatch(/^Started the task "Go ahead"/);
    expect(third).toMatch(/^Suggested the task "Not any more" .*not started/);

    // The app's own note (a Start click on the map) is not the user's message either.
    await turn('Master', async (_p, ctx) => {
      await ctx.call('new_task', { name: 'Clicked', reason: 'Later' });
      return 'suggested';
    });
    h.scripts.set('Master', async (p, ctx) => (p.startsWith('[From the app]') ? (await ctx.call('new_task', { name: 'From note', reason: 'x', startNow: true })).text : p));
    await h.cmd({ type: 'start_suggested_task', taskId: h.engine.snapshot().tasks.find((x) => x.name === 'Clicked')!.id });
    const noted = await h.waitFor(() => h.turns.find((t) => t.chat === 'Master' && t.prompt.startsWith('[From the app]') && t.result), 'the note turn');
    expect(noted.result).toMatch(/not started: startNow counts only/);

    // A blank name is refused before anything is recorded.
    const blank = await turn('Master', async (_p, ctx) => (await ctx.call('new_task', { name: '  ', reason: 'x', startNow: true })).text);
    expect(blank).toMatch(/needs a name/);
    expect(h.engine.snapshot().messages.filter((m) => m.kind === 'new_task' && !m.text.trim())).toEqual([]);
  });
});

describe('a shared master staffs a task', () => {
  it('open_chat opens only in an open task of the caller\'s project, under that task\'s rules', async () => {
    h = await startHarness({ stopTimeoutMs: 1_000 });
    const { projectId } = await h.setup({ Master: 'Claude Work' });
    const master = h.chat('Master').id;
    const open = (name: string, taskId: string, account = 'Claude Personal') => () =>
      h.engine.toolOpenChat(master, { name, account, purpose: 'p', reason: 'r', taskId });
    git(path.dirname(h.repo), 'clone', '--quiet', h.origin, 'other');
    const other = await h.cmd<{ id: string }>({ type: 'create_project', name: 'Other', repoPath: path.join(path.dirname(h.repo), 'other'), baseBranch: 'main' });
    const elsewhere = await create(other.id, 'Elsewhere');
    expect(open('A', elsewhere.id)).toThrow('No task "' + elsewhere.id + '" in your project. list_chats lists the tasks.');
    h.engine.toolNewTask(master, { name: 'Later', reason: 'r' });
    expect(open('B', 'Later')).toThrow('Task "Later" is not started yet: the user starts it from the map.');
    const done = await create(projectId, 'Done one');
    await h.cmd({ type: 'finish_task', taskId: done.id });
    expect(open('C', done.id)).toThrow('Task "Done one" is done: open chats in an open task.');
    const banned = await create(projectId, 'Claude only');
    await h.cmd({ type: 'set_rules', rules: { ...emptyRuleSet({ level: 'task', taskId: banned.id }), allowedProviders: ['claude'] } });
    expect(open('D', banned.id, 'Gemini')).toThrow('Refused: the task rules allow only claude providers, not gemini.');
    await expect(openChat(projectId, banned.id, 'By the user', false, 'Gemini')).rejects.toThrow('Refused: the branch rules allow only claude providers, not gemini.');
    expect(open('D', banned.id, 'Claude Personal')).not.toThrow();
    const { t: slow } = await stubbornSetupFor(projectId, 'Slow finish');
    const finishing = h.cmd({ type: 'finish_task', taskId: slow.id });
    await h.waitFor(() => h.engine.toolListChats(master).text.includes('"finishing"'), 'its checks passed');
    expect(open('E', slow.id)).toThrow('Task "Slow finish" is finishing.');
    await finishing;
    expect(h.engine.snapshot().chats.map((c) => c.name).sort()).toEqual(['D', 'Master']);
  });

  it('a chat opened outside a task works in the project folder, not where its opener works', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    h.claude.existing = [{ accountId: h.account('Claude Work').id, sessionId: 'outside-5', cwd: h.dataDir, title: 'Elsewhere', model: 'sonnet', lastUsedAt: '2026-12-17T00:00:00Z', openElsewhere: false, inAppChat: null }];
    await h.cmd({ type: 'continue_chat', projectId, taskId: null, accountId: h.account('Claude Work').id, sessionId: 'outside-5' });
    await turn('Elsewhere', async (_p, ctx) => (await ctx.call('open_chat', { name: 'Helper', account: 'Claude Personal', purpose: 'p', reason: 'r' })).text);
    await h.waitFor(() => startedWith('Helper'), 'Helper started');
    expect(startedWith('Elsewhere')!.cwd).toBe(h.dataDir);
    expect(startedWith('Helper')!.cwd).toBe(h.repo);
  });

  it('suggests it, hears that it started, and opens a coder and a reviewer in it', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({ Master: 'Claude Work' });
    const replies: Record<string, { text: string; isError: boolean }> = {};
    const master: Script = async (p, ctx) => {
      if (!p.includes('started the task you suggested')) {
        await ctx.call('new_task', { name: 'Small fix', reason: 'A coding job' });
        return 'suggested; waiting for the user to start it';
      }
      const id = /task id ([0-9a-f-]{36})/.exec(p)![1]!;
      const tasks = (JSON.parse((await ctx.call('list_chats')).text) as { tasks: { id: string; name: string; status: string; coder: string | null }[] }).tasks;
      replies.listed = { text: JSON.stringify(tasks), isError: false };
      replies.coder = await ctx.call('open_chat', { name: 'Coder', account: 'Claude Personal', model: 'sonnet', effort: 'low', purpose: 'writes the fix', reason: 'the task needs its coder', coder: true, taskId: id });
      replies.reviewer = await ctx.call('open_chat', { name: 'Reviewer', account: 'Claude Personal', model: 'haiku', purpose: 'reviews', reason: 'fresh eyes', taskId: id });
      replies.other = await ctx.call('open_chat', { name: 'Elsewhere', account: 'Claude Personal', purpose: 'x', reason: 'y', taskId: 'no-such-task' });
      return 'staffed';
    };
    await turn('Master', master);
    const suggested = h.engine.snapshot().tasks[0]!;
    // The user's Start alone gives the master its turn: no "Go on" needed.
    const started = await h.cmd<Task>({ type: 'start_suggested_task', taskId: suggested.id });
    await h.waitFor(() => h.turns.filter((t) => t.chat === 'Master')[1]?.result, 'Master staffed it');

    expect(h.turns.filter((t) => t.chat === 'Master')[1]!.prompt).toContain(
      `[From the app] The user started the task you suggested, "Small fix" (task id ${started.id}, branch task/small-fix).`,
    );
    expect(JSON.parse(replies.listed!.text)).toEqual([{ id: started.id, name: 'Small fix', status: 'open', branch: 'task/small-fix', coder: null }]);
    expect(replies.coder!.isError).toBe(false);
    expect(replies.reviewer!.isError).toBe(false);
    expect(replies.other).toMatchObject({ isError: true, text: 'No task "no-such-task" in your project. list_chats lists the tasks.' });
    await h.waitFor(() => startedWith('Coder') && startedWith('Reviewer'), 'team started');
    expect(startedWith('Coder')).toMatchObject({ cwd: started.worktreePath, readOnly: false });
    expect(startedWith('Reviewer')).toMatchObject({ cwd: started.worktreePath, readOnly: true });
    expect(h.chat('Coder')).toMatchObject({ taskId: started.id, parentId: h.chat('Master').id, isCoder: true });
    expect(task(started.id).coderChatId).toBe(h.chat('Coder').id);
  });
});

it('"Stop everyone" stops the chats of the task, and neither one outside it nor one that is open in a terminal', async () => {
  h = await startHarness({ openElsewhereCheckMs: 20 });
  const { projectId, taskId } = await h.setup({ One: 'Claude Work', Two: 'Gemini' }, { task: true });
  await openChat(projectId, null, 'Outside');
  const accountId = h.account('Claude Work').id;
  h.claude.existing = [{ accountId, sessionId: 'held', cwd: task(taskId!).worktreePath!, title: 'Held', model: 'sonnet', lastUsedAt: '2026-12-17T00:00:00Z', openElsewhere: true, inAppChat: null }];
  await h.cmd({ type: 'import_chats', projectId, taskId, items: [{ accountId, sessionId: 'held' }] });
  const names = ['One', 'Two', 'Outside'];
  const busy = gate();
  for (const name of names) {
    h.scripts.set(name, async () => (await busy.promise, 'done'));
    await h.cmd({ type: 'send', chatId: h.chat(name).id, text: 'work' });
  }
  await h.waitFor(() => names.every((n) => h.chat(n).state === 'working'), 'three at work');
  expect(h.chat('Held')).toMatchObject({ taskId, openElsewhere: true, state: 'idle' });
  await h.cmd({ type: 'stop_task', taskId: taskId! });
  expect([...names, 'Held'].map((n) => h.chat(n).state)).toEqual(['stopped', 'stopped', 'working', 'idle']);
  busy.open();
});

describe('New chat', () => {
  const FAR = '2099-01-01T00:00:00Z';
  const first = (projectId: Id, taskId: Id | null, account: string, model: string, firstMessage: string) =>
    h.cmd({ type: 'open_chat', projectId, taskId, parentId: null, name: 'New', accountId: h.account(account).id, model, effort: 'high', permissionMode: 'auto', firstMessage, ...(taskId ? { coder: true } : {}) });

  it('opens no chat when its first message is refused, so the text stays with who wrote it and a retry makes one chat', async () => {
    h = await startHarness();
    const { projectId, taskId } = await h.setup({}, { task: true });
    await expect(first(projectId, taskId, 'Claude Work', 'sonnet', '/plan the payments')).rejects.toThrow('/plan does not run in the app');
    h.claude.readLimits = async () => ({ fiveHour: { usedPct: 100, resetsAt: FAR }, weekly: { usedPct: 100, resetsAt: FAR } }) as never;
    await h.cmd({ type: 'set_rules', rules: { ...emptyRuleSet({ level: 'app' }), handover: { mode: 'order', accounts: ['Claude Work', 'Claude Personal'].map((n) => h.account(n).id) } } });
    await h.cmd({ type: 'rescan_accounts' });
    await h.waitFor(() => h.engine.snapshot().limits.length >= 2, 'the limits');
    await expect(first(projectId, taskId, 'Claude Work', 'sonnet', 'Fix the payments')).rejects.toThrow('No allowed account has limit left');
    expect([h.engine.snapshot().chats, task(taskId!).coderChatId, h.turns]).toEqual([[], null, []]);
  });

  it('starts on an account whose last look listed no models, with those it had or with the default', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    const had = h.account('Claude Work').models;
    h.claude.probeAs['Claude Work'] = { models: [] }; // signed in, and the list did not come
    await h.cmd({ type: 'rescan_accounts' });
    expect([had.length, h.account('Claude Work').models]).toEqual([2, had]);
    h.claude.probeAs['Claude Work'] = { models: [], signedIn: false };
    await h.cmd({ type: 'rescan_accounts' });
    h.claude.probeAs['Claude Work'] = { models: [] };
    await h.cmd({ type: 'rescan_accounts' });
    expect(h.account('Claude Work').models).toEqual([]);
    await first(projectId, null, 'Claude Work', '', 'Hello');
    await h.waitFor(() => h.turns.find((t) => t.chat === 'New' && t.result !== null), 'its turn');
    expect(h.chat('New')).toMatchObject({ model: 'default', effort: null });
  });
});
