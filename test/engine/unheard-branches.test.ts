// The look at a branch that a Claude chat outside a task pushed: for which commits the app asks a model, how often, what that one gets, and
// what is kept. The repository and its remote are real ones on this Mac; the chats and the model are fakes.
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { LoneAnswer, LoneQuestion } from '../../src/engine/adapters/types.js';
import { DONE_CHECKS, DONE_SYSTEM } from '../../src/engine/unheard-ways.js';
import type { BranchLook, Task, TranscriptItem, WindowCommandBody } from '../../src/shared/protocol.js';
import { git, startHarness, type Harness, type TurnContext } from './harness.js';

let h: Harness;
let shift: number;
let projectId: string;
let reports: LoneQuestion[]; // the questions about what agents reported
let changes: LoneQuestion[]; // and about what was done
let gives: () => LoneAnswer | Promise<LoneAnswer>;
let finds: () => LoneAnswer | Promise<LoneAnswer>;
const logged: string[] = [];
const usage = { input: 9_000, output: 400, cached: 0, costUsd: 0.05 };
const WARNS = 'The refund was never tried with a real card.';
const OPEN = 'A refund can run twice when two people press at once.';
const DONE = { kind: 'left out', what: 'The note of each member is dropped.', line: 'export const note = null;', against: 'Keep all fields' };

const begin = async (dataDir?: string) => {
  h = await startHarness({ dataDir, log: (line) => logged.push(line), unheardMs: 20, now: () => Date.now() + shift, mergeLook: { firstMs: 1e8, waitingMs: 40, usualMs: 1e8 } });
  h.claude.askAlone = async (_account, q) => {
    if (q.system !== DONE_SYSTEM) return reports.push(q), gives();
    if (q.text.startsWith(DONE_CHECKS.c2)) return { text: '{"checks": [{"told": null, "asked": null, "why": "He would stop.", "act": "yes"}]}', usage };
    return changes.push(q), finds();
  };
};
beforeEach(async () => {
  shift = 0;
  [reports, changes, logged.length] = [[], [], 0];
  gives = () => ({ text: JSON.stringify({ unheard: [{ kind: 'open', agent_words: OPEN, chat_words: null, why: '' }, { kind: 'never real', agent_words: WARNS, chat_words: 'Refunds work.', why: '' }] }), usage });
  finds = () => ({ text: JSON.stringify({ silent: [DONE] }), usage });
  await begin();
});
afterEach(() => h.close());

const looks = (): BranchLook[] => h.engine.snapshot().branchLooks!;
const window = (body: WindowCommandBody) => h.engine.handleCommand({ id: 'w', ...body } as never, { send: () => {} } as never);
const item = (i: object) => ({ type: 'item', item: i as TranscriptItem }) as const;
const says = (ctx: TurnContext, text: string) => ctx.emit(item({ type: 'assistant_text', text }));
let calls = 0;
const bash = (ctx: TurnContext, command: string, printed: string, by: string | null = null) => {
  const callId = `call-${calls++}`;
  ctx.emit(item({ type: 'tool_call', callId, name: 'Bash', input: { command }, subagentOf: by }));
  ctx.emit(item({ type: 'tool_result', callId, ok: true, text: printed }));
};
// A commit on a branch in a folder of its own, not pushed yet.
let files = 0;
const commit = (branch: string, text = 'export const note = null;\n') => {
  const dir = path.join(path.dirname(h.repo), branch);
  if (!git(h.repo, 'worktree', 'list').includes(`[${branch}]`)) git(h.repo, 'worktree', 'add', '-q', '-b', branch, dir, 'main');
  writeFileSync(path.join(dir, `f${files++}.ts`), text);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', `work on ${branch}`);
  return dir;
};
const push = (ctx: TurnContext, dir: string, branch: string, by: string | null = null) => {
  process.env.GIT_COMMITTER_DATE = `@${Math.floor((Date.now() + shift) / 1000)} +0000`; // git's clock, for its log too
  const callId = `call-${calls++}`;
  ctx.emit(item({ type: 'tool_call', callId, name: 'Bash', input: { command: `cd ${dir} && git push -q -f origin ${branch}` }, subagentOf: by }));
  git(dir, 'push', '-q', '-f', 'origin', branch);
  delete process.env.GIT_COMMITTER_DATE;
  ctx.emit(item({ type: 'tool_result', callId, ok: true, text: '' }));
};
// The lead lets an agent do the work, which pushes it and reports, and tells the user something.
const agent = (ctx: TurnContext, branch: string, report = `Done.\n\n${WARNS} ${OPEN}`, text?: string) => {
  const by = `agent-${calls++}`;
  ctx.emit(item({ type: 'tool_call', callId: by, name: 'Agent', input: { description: 'Refunds', prompt: `Build it on the branch ${branch}` }, subagentOf: null }));
  ctx.emit(item({ type: 'subagent', callId: by, status: 'started', description: 'Refunds', agentId: `id-${by}` }));
  bash(ctx, `python3 - <<'E'\np='src/pay.ts'\ns=open(p).read()\nopen(p,'w').write(s)\nE`, 'ok', by);
  push(ctx, commit(branch, text), branch, by);
  ctx.emit(item({ type: 'subagent', callId: by, status: 'done', description: 'Refunds', text: report }));
};
const turn = async (work: (ctx: TurnContext) => void | Promise<void>, text = 'Build the refunds of the shop', lead = 'Lead') => {
  h.scripts.set(lead, async (_p, ctx) => (await work(ctx), 'ok'));
  const n = h.turns.length;
  await h.cmd({ type: 'send', chatId: h.chat(lead).id, text });
  await h.waitFor(() => h.turns[n]?.error ?? h.turns[n]?.result, 'the turn');
  expect(h.turns[n]!.error).toBeUndefined();
};
const setup = async (chats: Record<string, string> = { Lead: 'Claude Work' }) => {
  ({ projectId } = await h.setup(chats));
};
const looked = (n = 1) => h.waitFor(() => looks().filter((l) => l.state === 'looked').length === n, `${n} looks`);
// Three rounds through all branches from now on: it would have asked.
const quiet = async () => {
  const [its, all] = [h.engine['branches'], h.engine['branches']['run'].bind(h.engine['branches'])];
  let rounds = 0;
  its['run'] = () => all().finally(() => rounds++);
  its.turn();
  await h.waitFor(() => rounds > 3, 'the rounds');
  its['run'] = all;
};

it('looks once at a branch that an agent of a chat pushed, with the words since the user began the work, and keeps what came of it', async () => {
  await setup({ Lead: 'Claude Work', Other: 'Claude Work' });
  await turn((ctx) => says(ctx, 'Plan: refunds, with all fields kept.'), 'Build the refunds of the shop, and keep every field of a member. '.repeat(4));
  await turn((ctx) => {
    agent(ctx, 'refund-cards');
    says(ctx, 'Refunds work. The branch refund-cards is ready for your merge.');
    bash(ctx, 'gh pr create --head refund-cards --title "Refunds"', 'https://github.com/a/shop/pull/17');
  }, 'Yes, go');
  await looked();
  expect([reports.length, changes.length]).toEqual([1, 1]);
  const [warned, done] = [reports[0]!.text, changes[0]!.text];
  for (const text of [warned, done]) expect(text).toContain('Plan: refunds, with all fields kept.'); // his "yes" agreed to that
  expect(done).toContain('keep every field of a member');
  expect(done).toContain('Build it on the branch refund-cards');
  expect(done).toContain('s=open(p).read()');
  expect(done).toContain('+export const note = null;');
  expect(warned).toMatch(/AGENT REPORT 1 of 1 \(Refunds, /);

  const commitId = git(h.repo, 'rev-parse', 'refund-cards');
  const [look] = looks();
  expect(look).toMatchObject({ chatId: h.chat('Lead').id, chatName: 'Lead', projectId, remote: 'origin/refund-cards', branch: 'refund-cards', commit: commitId, pull: 17, model: 'Sonnet', told: [{ text: 'Refunds work. The branch refund-cards is ready for your merge.' }], reports: { read: 1, leftOut: 0 }, change: { commands: { of: 3 } } });
  // What can still go wrong is kept, and never loud.
  expect(look!.findings.map((f) => [f.kind, f.loud])).toEqual([['left out', true], ['never real', true], ['open', false]]);
  expect(look!.findings[0]).toMatchObject({ what: DONE.what, line: DONE.line, place: { line: 1, gone: false } });
  expect(look!.findings[1]).toMatchObject({ text: WARNS, told: { text: 'Refunds work.' }, place: { chatId: h.chat('Lead').id } });
  expect(h.engine.snapshot().unheard!.today).toBe(1);
  expect(h.engine.snapshot().tasks).toEqual([]);

  // Sent on, the words of the model that read the change do not count as his.
  await h.cmd({ type: 'send', chatId: h.chat('Other').id, text: `Look at this: “${DONE.what}”` });
  await h.waitFor(() => h.engine.snapshot().messages.some((m) => m.to === h.chat('Other').id && m.readOutside), 'the mark');

  // He knows it: also after a restart and the merge, and of the next commit of the branch.
  const id = look!.findings[1]!.id;
  await expect(h.cmd({ type: 'branch_look_known', look: look!.id, finding: id, on: true })).rejects.toThrow('Only the user');
  await window({ type: 'branch_look_known', look: look!.id, finding: id, on: true });
  git(h.repo, 'merge', '-q', '--no-edit', 'refund-cards');
  git(h.repo, 'push', '-q', 'origin', 'main');
  const kept = looks();
  expect(kept[0]!.findings[1]!.did).toMatchObject({ what: 'known' });
  await h.close(true);
  await begin(h.dataDir);
  await quiet();
  expect(looks()).toEqual(kept);
  await turn((ctx) => (agent(ctx, 'refund-cards', `Again. ${WARNS}`), says(ctx, 'More of refund-cards.')));
  await looked(2);
  expect(looks()[0]!.findings.filter((f) => f.did).map((f) => f.kind)).toEqual(['never real']);
  // For two weeks.
  shift = 15 * 86_400_000;
  await quiet();
  expect(looks()).toEqual([]);
});

it('cannot loop: not after a restart, a failure, the same push again, a rebase or a second branch at the same commit', async () => {
  await setup();
  finds = () => ({ why: 'failed' });
  gives = () => ({ why: 'failed' });
  await turn((ctx) => (agent(ctx, 'one'), says(ctx, 'Done.')));
  await h.waitFor(() => looks()[0]?.state === 'not', 'the failure');
  expect(looks()[0]).toMatchObject({ reports: { why: 'failed' }, change: { why: 'failed' }, findings: [] });
  const asked = () => [reports.length, changes.length, h.engine.snapshot().unheard!.today];
  const once = [1, 1, 1];
  for (let i = 0; i < 3; i++) {
    await h.close(true);
    await begin(h.dataDir);
    await quiet();
  }
  expect(asked()).toEqual(once);

  const dir = path.join(path.dirname(h.repo), 'one');
  await turn((ctx) => push(ctx, dir, 'one'));
  await quiet();
  expect(asked()).toEqual(once);
  // The branch went from the remote, and came back; another one stands at the same commit.
  git(dir, 'push', '-q', 'origin', ':one');
  await quiet();
  git(dir, 'branch', 'other');
  await turn((ctx) => (push(ctx, dir, 'one'), push(ctx, dir, 'other')));
  await quiet();
  expect(asked()).toEqual(once);
  // A rebase makes other commits of the same change.
  commit('main-moves', 'x\n');
  git(h.repo, 'merge', '-q', 'main-moves');
  git(h.repo, 'push', '-q', 'origin', 'main');
  git(dir, 'rebase', '-q', 'main');
  await turn((ctx) => push(ctx, dir, 'one'));
  await quiet();
  expect(asked()).toEqual(once);

  const ends: (() => void)[] = [];
  // The app ended while the model read: that was its look.
  finds = gives = () => new Promise((r) => ends.push(() => r({ why: 'failed' })));
  await turn((ctx) => (agent(ctx, 'two', WARNS, 'export const two = 2;\n'), says(ctx, 'Done.')));
  await h.waitFor(() => looks()[0]?.state === 'asking', 'the question');
  const closing = h.close(true);
  for (const end of ends) end();
  await closing;
  await begin(h.dataDir);
  await quiet();
  expect(looks()[0]).toMatchObject({ branch: 'two', state: 'not', reports: { why: 'failed' }, change: { why: 'failed' } });
  expect(asked()).toEqual([2, 2, 2]);
  expect(h.turns).toEqual([]); // nothing of it reached a chat
});

it('shares the number of the day with tasks: ten branches at once have five looks when five are left, and the others the next day', async () => {
  await setup();
  await window({ type: 'set_unheard', most: 5 });
  await turn((ctx) => {
    for (let i = 0; i < 10; i++) agent(ctx, `part-${i}`, WARNS, `export const part = ${i};\n`);
    says(ctx, 'Ten branches are ready.');
  });
  await looked(5);
  await quiet();
  expect([changes.length, h.engine.snapshot().unheard!.today]).toEqual([5, 5]);
  shift = 86_400_000;
  await looked(10);
  await quiet();
  expect([changes.length, h.engine.snapshot().unheard!.today]).toEqual([10, 5]);
});

it('waits while the switch, Night mode, a rule or a full account holds it, asks once when that is over, and after two days not at all', async () => {
  await setup();
  await window({ type: 'set_unheard', on: false });
  await turn((ctx) => (agent(ctx, 'one'), says(ctx, 'Done.')));
  await h.waitFor(() => logged.some((l) => l.endsWith('waits: off')), 'off');
  const rules = (o: object) => {
    writeFileSync(path.join(h.dataDir, 'policy.json'), JSON.stringify({ version: 1, ...o }));
    h.engine['policy']['read']();
  };
  rules({ compareReports: false });
  await window({ type: 'set_unheard', on: true });
  await h.waitFor(() => logged.some((l) => l.endsWith('waits: rules')), 'rules');
  await window({ type: 'set_night_mode', on: true });
  rules({});
  await h.waitFor(() => logged.some((l) => l.endsWith('waits: night')), 'night');
  h.engine['readings']['recordLimits'](h.account('Claude Work').id, { usedPct: 100, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }, null, Date.now(), true);
  await window({ type: 'set_night_mode', on: false });
  await h.waitFor(() => logged.some((l) => l.endsWith('waits: limit')), 'limit');
  expect([changes, looks()]).toEqual([[], []]);
  shift = 3_700_000;
  await looked();
  expect(changes).toHaveLength(1);

  await window({ type: 'set_unheard', on: false });
  await turn((ctx) => (agent(ctx, 'two', WARNS, 'two\n'), says(ctx, 'Done.')));
  await quiet();
  shift += 3 * 86_400_000;
  await quiet();
  await window({ type: 'set_unheard', on: true });
  await quiet();
  expect(changes).toHaveLength(1);
});

it('looks only at what a Claude chat outside a task pushed since the app does this, in a project that the user trusts, and says why not', async () => {
  // Before the first start of this version.
  await setup({ Lead: 'Claude Work', Gem: 'Gemini' });
  h.engine['store'].putSetting('branchesSince', new Date(Date.now() + 5_000).toISOString());
  await turn((ctx) => (agent(ctx, 'old'), says(ctx, 'Done.')));
  await quiet();
  h.engine['store'].putSetting('branchesSince', new Date(Date.now() - 60_000).toISOString());
  await quiet();
  expect(logged.filter((l) => l.startsWith('the look'))).toEqual([]);

  await turn((ctx) => push(ctx, commit('of-gemini', 'gem\n'), 'of-gemini'), 'Go', 'Gem');
  await h.waitFor(() => logged.some((l) => l.endsWith('no Claude chat led it')), 'the reason');
  // Somebody else pushed it: it was fetched. Or this Mac did, and no chat that the app knows.
  const other = path.join(h.dataDir, 'clone');
  git(h.dataDir, 'clone', '-q', h.origin, other);
  git(other, 'checkout', '-q', '-b', 'of-another');
  git(other, 'commit', '-q', '--allow-empty', '-m', 'theirs');
  git(other, 'push', '-q', 'origin', 'of-another');
  git(h.repo, 'fetch', '-q');
  await h.waitFor(() => logged.some((l) => l.endsWith('git here does not say that this Mac pushed it')), 'the reason');
  git(commit('by-hand', 'hand\n'), 'push', '-q', 'origin', 'by-hand');
  await quiet();
  shift = 180_000;
  await h.waitFor(() => logged.some((l) => l.endsWith('the app does not know which chat pushed it')), 'the reason');
  expect(logged.join('\n')).not.toMatch(/by-hand|of-another|of-gemini/); // no name in the log

  // The branch of a task has the look of the task alone.
  const task = await h.cmd<Task>({ type: 'create_task', projectId, name: 'Pay later' });
  writeFileSync(path.join(task.worktreePath!, 'a.txt'), 'x\n');
  git(task.worktreePath!, 'add', '.');
  git(task.worktreePath!, 'commit', '-q', '-m', 'a');
  await turn((ctx) => push(ctx, task.worktreePath!, task.branch!));
  await quiet();
  expect([reports, changes, looks()]).toEqual([[], [], []]);

  await h.trust(projectId, false);
  await turn((ctx) => (agent(ctx, 'new'), says(ctx, 'Done.')));
  h.engine['branches'].turn();
  await new Promise((r) => setTimeout(r, 300)); // no round goes through a project that he does not trust
  expect(changes).toEqual([]);
  await h.trust(projectId);
  await looked();
  expect(looks()[0]!.branch).toBe('new');
});

it('waits until the chat had its turn to tell him what came back, and takes what an agent of another branch did for nothing of this one', async () => {
  await setup();
  let go = () => {};
  const held = new Promise<void>((r) => (go = r));
  h.scripts.set('Lead', async (_p, ctx) => {
    agent(ctx, 'first-part', 'The first part is done.', 'export const first = 1;\n');
    agent(ctx, 'second-part', `The second part. ${WARNS}`, 'export const second = 2;\n');
    await held;
    says(ctx, 'The branch first-part is ready. It was never tried for real.');
    return 'ok';
  });
  await h.cmd({ type: 'send', chatId: h.chat('Lead').id, text: 'Build both parts' });
  await h.waitFor(() => h.engine['branches']['later'].size === 2, 'both wait');
  await quiet();
  expect(changes).toEqual([]);
  go();
  await looked(2);
  const of = (word: string) => [...changes, ...reports].filter((q) => q.text.includes(word)).map((q) => q.text);
  for (const text of of('The first part is done.')) expect(text).not.toContain('The second part. ');
  expect(of('The first part is done.')).toHaveLength(2);
  expect(changes.every((q) => q.text.includes('The branch first-part is ready'))).toBe(true);
});
