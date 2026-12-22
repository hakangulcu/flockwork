// What the load test (docs/load-test.md) found, each in a run of its own.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gate, git, startHarness, type Harness } from './harness.js';

let h: Harness;
afterEach(async () => {
  vi.unstubAllEnvs();
  await h?.close();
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
    h = await startHarness({ mergeLook: { firstMs: 200, waitingMs: 200, usualMs: 200 } });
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
