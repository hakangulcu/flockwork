// Who waits for the user shows it, and a merge the user made on the remote is noticed and told.
import { mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Id, MergeState, Task } from '../../src/shared/protocol.js';
import { git, startHarness, type Harness, type Script } from './harness.js';

vi.setConfig({ testTimeout: 30_000 }); // many git commands, slow ones on a busy machine

const OFTEN = { firstMs: 50, waitingMs: 50, usualMs: 50 };
const NEVER = { firstMs: 1e8, waitingMs: 1e8, usualMs: 1e8 };

let h: Harness;
afterEach(async () => {
  await h?.close();
});

const task = (id: Id): Task => h.engine.snapshot().tasks.find((t) => t.id === id)!;
const needs = (name: string) => (h.chat(name).needs ?? []).map((n) => n.what);
const turnsOf = (name: string) => h.turns.filter((t) => t.chat === name);
const waits = (what: string, mergeOf?: string): Script => async (_p, ctx) => (await ctx.call('need_user', { what, ...(mergeOf ? { mergeOf } : {}) })).text;

async function turn(chat: string, script: Script): Promise<string> {
  h.scripts.set(chat, script);
  const before = h.turns.length;
  await h.cmd({ type: 'send', chatId: h.chat(chat).id, text: 'go' });
  const t = await h.waitFor(() => h.turns.slice(before).find((x) => x.chat === chat && x.result !== null), `${chat} turn`);
  await h.waitFor(() => ['idle', 'finished_unread'].includes(h.chat(chat).state), `${chat} is done`);
  return t.result!;
}

const commitIn = (dir: string, file: string) => {
  writeFileSync(path.join(dir, file), `${file}\n`);
  git(dir, 'add', file);
  git(dir, 'commit', '--quiet', '-m', `add ${file}`);
};

// A task with a lead, its coder, and a chat of another job; the coder's work is pushed.
async function pushedTask(opts: Parameters<typeof startHarness>[0] = {}) {
  h = await startHarness(opts);
  const { projectId, taskId } = await h.setup({}, { task: true });
  const open = (name: string, inTask: boolean, parentId: Id | null, coder: boolean) =>
    h.cmd({ type: 'open_chat', projectId, taskId: inTask ? taskId : null, parentId, name, accountId: h.account('Claude Work').id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null, coder });
  await open('Other', false, null, false);
  await open('Lead', true, null, false);
  await open('Coder', true, h.chat('Lead').id, true);
  await h.waitFor(() => ['Other', 'Lead', 'Coder'].every((n) => h.chat(n)?.state === 'idle'), 'chats started');
  const { worktreePath, branch } = task(taskId!);
  commitIn(worktreePath!, 'work.txt');
  git(worktreePath!, 'push', '--quiet', 'origin', branch!);
  return { projectId, id: taskId!, dir: worktreePath!, branch: branch! };
}

// What the user does on GitHub: in a clone of its own, as the repository here hears nothing of it.
function mergeThere(branch: string, how: 'merge' | 'squash') {
  const there = mkdtempSync(path.join(h.dataDir, 'github-'));
  git(there, 'clone', '--quiet', h.origin, '.');
  commitIn(there, `before-${how}-${path.basename(there)}.txt`);
  if (how === 'merge') git(there, 'merge', '--quiet', '--no-ff', '-m', 'Merge pull request #1', `origin/${branch}`);
  else {
    git(there, 'merge', '--quiet', '--squash', `origin/${branch}`);
    git(there, 'commit', '--quiet', '-m', 'the task (#1)');
  }
  git(there, 'push', '--quiet', 'origin', 'HEAD:main');
}

describe('need_user', () => {
  it('shows what a chat waits for after a turn another chat started, until the user writes to it', async () => {
    h = await startHarness();
    await h.setup({ Lead: 'Claude Work', Helper: 'Gemini' });
    const said: string[] = [];
    h.scripts.set('Helper', async (_p, ctx) => {
      said.push((await ctx.call('need_user', { what: 'Allow the\n deploy' })).text);
      return "I need the user's own word for that.";
    });
    const ask = { chat: 'Helper', message: 'Deploy it', reason: 'r', summary: 's' };
    const answer = await turn('Lead', async (_p, ctx) => (await ctx.call('ask', ask)).text);

    expect(needs('Helper')).toEqual(['Allow the deploy']);
    expect(answer).toContain("I need the user's own word for that.");
    expect(answer).toContain('[From the app] The user is shown already that "Helper" waits for them: "Allow the deploy".');
    const notes = () => h.events.filter((e) => e.type === 'notify' && e.chatId === h.chat('Helper').id);
    expect(notes()).toEqual([{ type: 'notify', chatId: h.chat('Helper').id, title: 'Helper needs you', body: 'Allow the deploy' }]);
    const listed = JSON.parse(await turn('Lead', async (_p, ctx) => (await ctx.call('list_chats')).text)) as { chats: { name: string; needsUser?: string[] }[] };
    expect(listed.chats.map((c) => [c.name, c.needsUser])).toEqual([['Lead', undefined], ['Helper', ['Allow the deploy']]]);

    // Another chat's message leaves it open, the same words again replace it, and it outlives a restart.
    await turn('Lead', async (_p, ctx) => (await ctx.call('ask', ask)).text);
    expect([needs('Helper'), notes().length]).toEqual([['Allow the deploy'], 1]);
    await h.close(true);
    h = await startHarness({ dataDir: h.dataDir });
    expect(needs('Helper')).toEqual(['Allow the deploy']);

    await turn('Helper', () => 'deployed');
    expect(needs('Helper')).toEqual([]);

    // Several at once; the user closes one by hand, which tells the chat nothing, and a stop closes the rest.
    await turn('Helper', async (_p, ctx) => {
      await Promise.all([ctx.call('need_user', { what: 'Sign in' }), ctx.call('need_user', { what: 'Pick a name' })]);
      return 'waiting';
    });
    expect(needs('Helper').sort()).toEqual(['Pick a name', 'Sign in']);
    const turns = turnsOf('Helper').length;
    await h.cmd({ type: 'close_need', chatId: h.chat('Helper').id, needId: h.chat('Helper').needs!.find((n) => n.what === 'Sign in')!.id });
    expect([needs('Helper'), turnsOf('Helper').length]).toEqual([['Pick a name'], turns]);
    await h.cmd({ type: 'stop_chat', chatId: h.chat('Helper').id });
    expect(needs('Helper')).toEqual([]);
  });
});

describe('a merge on the remote', () => {
  it.each(['merge commit', 'squash', 'deleted branch'])('is noticed by itself (%s), marks the task, and wakes only the chat that waits for it, once', async (how) => {
    const { id, dir, branch } = await pushedTask({ mergeLook: OFTEN });
    const result = await turn('Other', waits('Merge the import fix', 'fix-import'));
    expect(result).toContain(`When ${branch} is merged into main`);
    writeFileSync(path.join(dir, 'README.md'), 'not committed\n');
    const before = { Lead: turnsOf('Lead').length, Coder: turnsOf('Coder').length };
    h.scripts.set('Other', () => 'going on');
    mergeThere(branch, how === 'merge commit' ? 'merge' : 'squash');
    if (how === 'deleted branch') {
      git(h.origin, 'branch', '-D', branch);
      git(h.repo, 'remote', 'prune', 'origin');
    }

    const woken = await h.waitFor(() => turnsOf('Other')[1], 'the chat that waits goes on');
    expect(woken.prompt).toBe(`[From the app] ${branch} was merged into main. "Merge the import fix" is done: go on.`);
    expect(needs('Other')).toEqual([]);
    expect(task(id)).toMatchObject({ status: 'open', merged: { head: git(dir, 'rev-parse', 'HEAD') } });
    expect(task(id).log.filter((l) => l.text === `${branch} was merged into main.`)).toHaveLength(1);
    await h.waitFor(() => h.chat('Other').state !== 'working', 'it went on');

    // Told once, over a restart too; the coder and its lead read it with their next turn.
    await h.close(true);
    h = await startHarness({ dataDir: h.dataDir, mergeLook: OFTEN });
    const note = `[Note from the app] ${branch} was merged into main.`;
    await turn('Coder', () => 'ok');
    expect(turnsOf('Coder')[0]!.prompt).toContain(note);
    await turn('Lead', async (_p, ctx) => (await ctx.call('list_chats')).text);
    expect(turnsOf('Lead')[0]!.prompt).toContain(note);
    expect(JSON.parse(turnsOf('Lead')[0]!.result!).tasks).toMatchObject([{ name: 'fix-import', merged: true }]);
    expect([before, turnsOf('Other')]).toEqual([{ Lead: 0, Coder: 0 }, []]);

    // Work after the merge is not merged, until it is in too.
    git(dir, 'commit', '--quiet', '-am', 'more');
    await h.waitFor(() => !task(id).merged, 'the task went on');
    git(dir, 'push', '--quiet', 'origin', branch);
    mergeThere(branch, 'merge');
    await h.waitFor(() => task(id).merged, 'merged again');
  });

  it('is not seen in a branch without work of its own, or in one whose work was dropped', async () => {
    const { projectId, id, dir } = await pushedTask({ mergeLook: OFTEN });
    const follow = await h.cmd<Task>({ type: 'create_task', projectId, name: 'follows' });
    mergeThere(task(id).branch!, 'merge');
    await h.waitFor(() => task(id).merged, 'the other task is merged');
    const push = (cwd: string, branch: string) => git(cwd, 'push', '--quiet', '--force', 'origin', branch);
    git(follow.worktreePath!, 'merge', '--quiet', '--ff-only', 'origin/main');
    push(follow.worktreePath!, follow.branch!);
    const step = async (t: Id) => (await h.cmd<MergeState>({ type: 'get_merge', taskId: t })).step;
    expect([await step(follow.id), task(follow.id).merged ?? null]).toEqual(['empty', null]);
    commitIn(dir, 'dropped.txt');
    expect([await step(id), task(id).merged]).toEqual(['ready', null]);
    git(dir, 'reset', '--quiet', '--hard', 'origin/main');
    expect([await step(id), task(id).merged]).toEqual(['empty', null]);
  });

  it('that is there already is said at once, and nothing waits for it', async () => {
    const { id, branch } = await pushedTask({ mergeLook: NEVER });
    mergeThere(branch, 'squash');
    git(h.repo, 'fetch', '--quiet', 'origin');
    expect(await turn('Other', waits('Merge it', id))).toContain(`${branch} is in main already`);
    expect([needs('Other'), !!task(id).merged]).toEqual([[], true]);
    expect(await turn('Other', waits('Merge it', 'nope'))).toContain('No task "nope" in your project');
  });

  it('wakes the chat that waits also when the user finishes the task before the app has looked', async () => {
    const { id, branch } = await pushedTask({ mergeLook: NEVER });
    await turn('Other', waits('Merge it', 'fix-import'));
    mergeThere(branch, 'merge');
    await h.cmd({ type: 'finish_task', taskId: id });
    expect(task(id)).toMatchObject({ status: 'done', merged: {} });
    expect((await h.waitFor(() => turnsOf('Other')[1], 'it goes on')).prompt).toContain(`${branch} was merged into main.`);
  });

  it('is still noticed after the remote could not be asked for a while, which the log says once', async () => {
    const log: string[] = [];
    const { id, branch } = await pushedTask({ mergeLook: OFTEN, log: (l) => log.push(l) });
    const failed = () => log.filter((l) => l.includes('could not be asked'));
    renameSync(h.origin, `${h.origin}-away`);
    await h.waitFor(() => failed().length, 'a look failed');
    await new Promise((r) => setTimeout(r, 400));
    renameSync(`${h.origin}-away`, h.origin);
    mergeThere(branch, 'merge');
    await h.waitFor(() => task(id).merged, 'the merge is seen');
    expect(failed()).toHaveLength(1);
  });

  it('that the app makes itself ends in the same place', async () => {
    const { id, branch } = await pushedTask({ mergeLook: NEVER });
    git(h.repo, 'remote', 'remove', 'origin');
    await turn('Other', waits('Merge it', 'fix-import'));
    const { at } = await h.cmd<MergeState>({ type: 'get_merge', taskId: id });
    await h.cmd({ type: 'merge_task', taskId: id, at });
    expect(task(id).merged).toMatchObject({ head: at.head });
    expect((await h.waitFor(() => turnsOf('Other')[1], 'it goes on')).prompt).toContain(`${branch} was merged into main. "Merge it" is done: go on.`);
  });
});
