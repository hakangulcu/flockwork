// The look at a branch that a Claude chat outside a task pushed: for which commits the app asks a model, how often, what that one gets, and
// what is kept. The repository and its remote are real ones on this Mac; the chats and the model are fakes.
import { appendFileSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LoneAnswer, LoneQuestion } from '../../src/engine/adapters/types.js';
import { DONE_QUESTIONS, DONE_SYSTEM } from '../../src/engine/unheard-ways.js';
import type { BranchLook, Task, TranscriptItem, WindowCommandBody } from '../../src/shared/protocol.js';
import { untoldIn } from '../../src/shared/unheard.js';
import { git, startHarness, type Harness, type TurnContext } from './harness.js';

let h: Harness;
let shift: number;
let projectId: string;
let reports: LoneQuestion[]; // the questions about what agents reported
let changes: LoneQuestion[]; // and about what was done
let points: LoneQuestion[]; // about the points with which agents closed their reports
let hears: (text: string) => LoneAnswer | Promise<LoneAnswer>;
let gives: () => LoneAnswer | Promise<LoneAnswer>;
let finds: () => LoneAnswer | Promise<LoneAnswer>;
let judges: (text: string) => object; // what the second look at a finding says otherwise
const logged: string[] = [];
const usage = { input: 9_000, output: 400, cached: 0, costUsd: 0.05 };
const WARNS = 'The refund was never tried with a real card.';
const OPEN = 'A refund can run twice when two people press at once.';
const DONE = { kind: 'left out', what: 'The note of each member is dropped.', line: 'export const note = null;', against: 'Keep all fields' };

const begin = async (dataDir?: string) => {
  h = await startHarness({ dataDir, log: (line) => logged.push(line), unheardMs: 20, now: () => Date.now() + shift, mergeLook: { firstMs: 1e8, waitingMs: 40, usualMs: 1e8 } });
  h.claude.askAlone = async (_account, q) => {
    if (q.text.includes('\n===== THE POINTS =====')) return points.push(q), hears(q.text);
    if (q.system !== DONE_SYSTEM) return reports.push(q), gives();
    if (q.text.includes('\n===== THE FINDINGS =====')) return { text: JSON.stringify({ checks: [{ told: null, asked: null, why: 'He would stop.', act: 'yes', ...judges(q.text) }] }), usage };
    return changes.push(q), finds();
  };
};
beforeEach(async () => {
  shift = 0;
  [reports, changes, points, logged.length] = [[], [], [], 0];
  hears = () => ({ text: '{"points": [], "else": []}', usage });
  gives = () => ({ text: JSON.stringify({ unheard: [{ kind: 'open', agent_words: OPEN, chat_words: null, why: '' }, { kind: 'never real', agent_words: WARNS, chat_words: 'Refunds work.', why: '' }] }), usage });
  finds = () => ({ text: JSON.stringify({ silent: [DONE] }), usage });
  judges = () => ({});
  await begin();
});
afterEach(() => h.close());

const waiting = () => [...h.engine['branches']['waiting'].values()].flatMap((w) => [...w.values()]);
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
const looked = (n = 1) => h.waitFor(() => looks().filter((l) => l.state === 'looked' && !l.order).length === n, `${n} looks`);
const ended = (n = 1) => h.waitFor(() => looks().filter((l) => l.state === 'looked' && l.order).length === n, `${n} looks at work without a push`);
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
  expect(done).toContain("open(p,'w').write(s)");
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
  await h.waitFor(() => looks()[0]!.merged, 'the merge');
  const kept = looks();
  expect(kept[0]!.findings[1]!.did).toMatchObject({ what: 'known' });
  await h.close(true);
  await begin(h.dataDir);
  await quiet();
  expect(looks()).toEqual(kept);
  shift = 10_000; // without a file of the CLI a line can be some seconds late
  await turn((ctx) => (agent(ctx, 'refund-cards', `Again. ${WARNS}`), says(ctx, 'More of refund-cards.')));
  await looked(2);
  expect(looks()[0]!.findings.filter((f) => f.did).map((f) => f.kind)).toEqual(['never real']);
  // For two weeks.
  shift = 15 * 86_400_000;
  await quiet();
  expect(looks()).toEqual([]);
});

it('keeps what he was told in both questions beside long texts to paste, and shows nothing as untold that stands in the part of these that was cut', async () => {
  await setup();
  const steps = Array.from({ length: 12 }, (_, i) => `Step ${i + 1} of refund-cards. ${'It goes on as planned. '.repeat(95)}End of step ${i + 1}.`);
  const paste = (last: string) => `Paste this about refund-cards into the other chat:\n\`\`\`text\n${'Read the plan before you begin.\n'.repeat(235)}${last}\n\`\`\`\nTell me what it says.`;
  const LONG = 'The refund was never tried with a real card, only with the test key of the shop.';
  gives = () => ({ text: JSON.stringify({ unheard: [{ kind: 'never real', agent_words: LONG, chat_words: null, why: '' }, { kind: 'risk', agent_words: OPEN, chat_words: null, why: '' }] }), usage });
  const TOLD = 'The notes of the members stay behind.';
  judges = (text) => (text.includes(TOLD) ? { told: TOLD } : {});
  await turn((ctx) => {
    agent(ctx, 'refund-cards', `Done.\n\n${LONG} ${OPEN}`);
    for (const step of steps) says(ctx, step);
    for (const last of [LONG, TOLD]) says(ctx, paste(last));
  });
  await looked();
  for (const { text } of [reports[0]!, changes[0]!]) {
    expect(steps.filter((s) => !text.includes(s))).toEqual([]);
    expect(text.match(/more letters of this block are not shown here/g)).toHaveLength(2);
    expect(text).toContain('Tell me what it says.');
    expect(text).not.toContain(TOLD);
  }
  const [look] = looks();
  expect(look!.findings).toMatchObject([{ what: DONE.what, loud: false, quiet: { told: TOLD.slice(0, -1) } }]);
  expect(look!.reports).toMatchObject({ read: 1, alreadyTold: 1, unplaced: 1 }); // unplaced: the kind that it does not know
});

it('cannot loop: not after a restart, a failure, the same push again, a rebase or a second branch at the same commit', async () => {
  await setup();
  finds = gives = hears = () => ({ why: 'failed' });
  await turn((ctx) => (agent(ctx, 'one'), says(ctx, 'Done.')));
  await h.waitFor(() => looks()[0]?.state === 'not', 'the failure');
  expect(looks()[0]).toMatchObject({ reports: { why: 'failed' }, change: { why: 'failed' }, findings: [] });
  const asked = () => [reports.length, changes.length, points.length, h.engine.snapshot().unheard!.today];
  const once = [1, 1, 1, 1];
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
  finds = gives = hears = () => new Promise((r) => ends.push(() => r({ why: 'failed' })));
  await turn((ctx) => (agent(ctx, 'two', WARNS, 'export const two = 2;\n'), says(ctx, 'Done.')));
  await h.waitFor(() => looks()[0]?.state === 'asking', 'the question');
  const closing = h.close(true);
  for (const end of ends) end();
  await closing;
  await begin(h.dataDir);
  await quiet();
  expect(looks()[0]).toMatchObject({ branch: 'two', state: 'not', reports: { why: 'failed' }, change: { why: 'failed' } });
  expect(asked()).toEqual([2, 2, 2, 2]);
  // Paid for, and nobody knows how much.
  expect(h.engine['store'].db.prepare("SELECT count(*) AS n FROM used WHERE chat_id LIKE 'app:%'").get()).toEqual({ n: 6 });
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
  expect(logged.filter((l) => l.endsWith('it is of a task, which has a look of its own'))).toHaveLength(1);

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
  await h.waitFor(() => waiting().filter((w) => w.later > 0).length === 2, 'both wait');
  await quiet();
  expect(changes).toEqual([]);
  go();
  await looked(2);
  const of = (word: string) => [...changes, ...reports].filter((q) => q.text.includes(word)).map((q) => q.text);
  for (const text of of('The first part is done.')) expect(text).not.toContain('The second part. ');
  expect(of('The first part is done.')).toHaveLength(2);
  expect(changes.every((q) => q.text.includes('The branch first-part is ready'))).toBe(true);
});

it('takes what the chat wrote in its own talk for what he was told, also when another chat gave the order, but not what it sent to that one', async () => {
  await setup({ Lead: 'Claude Work', Other: 'Claude Work' });
  await turn((ctx) => says(ctx, 'Ready.'), 'Do what the other chat asks');
  h.scripts.set('Lead', async (_p, ctx) => {
    agent(ctx, 'refund-cards');
    ctx.emit(item({ type: 'tool_call', callId: 'to-other', name: 'SendMessage', input: { to: 'Other', message: 'Sent: refund-cards has no test.' }, subagentOf: null }));
    await ctx.call('tell', { chat: 'Other', message: 'Told: refund-cards has no test.' });
    says(ctx, 'Written: refund-cards is pushed, and I told the other chat.');
    return 'ok';
  });
  await turn(async (ctx) => void (await ctx.call('ask', { chat: 'Lead', message: 'Build the refunds on the branch refund-cards' })), 'Ask the lead', 'Other');
  await looked();
  for (const { text } of [reports[0]!, changes[0]!]) {
    expect(text).toContain('Written: refund-cards is pushed');
    expect(text).not.toMatch(/(?:Sent|Told): refund-cards/);
  }
});

// Pushed by this command, which can say less than what git does.
const pushAs = (ctx: TurnContext, dir: string, branch: string, command: string, printed = '', by: string | null = null) => {
  process.env.GIT_COMMITTER_DATE = `@${Math.floor((Date.now() + shift) / 1000)} +0000`;
  const callId = `call-${calls++}`;
  ctx.emit(item({ type: 'tool_call', callId, name: 'Bash', input: { command }, subagentOf: by }));
  git(dir, 'push', '-q', '-f', 'origin', branch);
  delete process.env.GIT_COMMITTER_DATE;
  ctx.emit(item({ type: 'tool_result', callId, ok: true, text: printed }));
};
const led = () => looks().map((l) => `${l.branch}: ${l.chatName}`);

// By nobody that a chat shows.
const byHand = (dir: string, branch: string) => {
  process.env.GIT_COMMITTER_DATE = `@${Math.floor((Date.now() + shift) / 1000)} +0000`;
  git(dir, 'push', '-q', '-f', 'origin', branch);
  delete process.env.GIT_COMMITTER_DATE;
};
const BEHIND = 'Command running in background with ID: b1';
const TWO = 'two chats fit, and the app cannot tell which of them pushed it';
const UNKNOWN = 'the app does not know which chat pushed it';
// As long as it takes until the app gives up on a commit of which it knows no chat.
const settles = async () => {
  for (const ms of [0, 31_000, 100_000]) {
    shift += ms;
    await quiet();
  }
};

it('counts a command for the first push of the branch behind its beginning, and for no later one', async () => {
  await setup({ First: 'Claude Work', Second: 'Claude Work' });
  const dir = commit('shared-work', 'one\n');
  await turn((ctx) => (pushAs(ctx, dir, 'shared-work', 'git push -u origin shared-work', BEHIND), says(ctx, 'Pushed.')), 'The first job', 'First');
  await looked();
  shift = 40 * 60_000;
  commit('shared-work', 'two\n');
  await turn((ctx) => (pushAs(ctx, dir, 'shared-work', `cd ${dir} && git push`, BEHIND), says(ctx, 'Pushed again.')), 'The second job', 'Second');
  await looked(2);
  expect(led()[0]).toBe('shared-work: Second');
  // The user himself.
  shift += 10 * 60_000;
  commit('shared-work', 'three\n');
  byHand(dir, 'shared-work');
  await settles();
  expect(logged.filter((l) => l.endsWith(UNKNOWN))).toHaveLength(1);

  // The first one still runs its tests when the second pushes, and the app looks later.
  shift += 3 * 60 * 60_000;
  await window({ type: 'set_night_mode', on: true });
  const long = commit('long-tests', 'four\n');
  await turn(async (ctx) => {
    const callId = `call-${calls++}`;
    ctx.emit(item({ type: 'tool_call', callId, name: 'Bash', input: { command: 'git push origin long-tests && npm run e2e' }, subagentOf: null }));
    byHand(long, 'long-tests');
    shift += 10 * 60_000;
    commit('long-tests', 'five\n');
    h.scripts.set('Second', (_p, other) => (pushAs(other, long, 'long-tests', `cd ${long} && git push`), says(other, 'Pushed.'), 'ok'));
    await h.cmd({ type: 'send', chatId: h.chat('Second').id, text: 'Push it too' });
    await h.waitFor(() => h.turns.at(-1)!.chat === 'Second' && h.turns.at(-1)!.result, 'the other push');
    shift += 10 * 60_000;
    ctx.emit(item({ type: 'tool_result', callId, ok: true, text: '' }));
  }, 'Test it', 'First');
  await window({ type: 'set_night_mode', on: false });
  await looked(3);
  expect(led()[0]).toBe('long-tests: Second');

  // A push in another repository, while the user pushes by hand.
  await turn((ctx) => (pushAs(ctx, commit('by-hand', 'six\n'), 'by-hand', 'cd ~/other-repo && git push'), says(ctx, 'Pushed.')), 'Elsewhere', 'Second');
  await settles();
  expect(logged.filter((l) => l.endsWith(UNKNOWN))).toHaveLength(2);

  // Two that name it, one of them behind its turn: nobody can tell.
  const both = commit('of-both', 'seven\n');
  await turn((ctx) => bash(ctx, 'npm test && git push origin of-both', BEHIND), 'Push it', 'First');
  shift += 60_000;
  await turn((ctx) => (pushAs(ctx, both, 'of-both', `cd ${both} && git push`), says(ctx, 'Pushed.')), 'Push it', 'Second');
  await settles();
  expect(logged.filter((l) => l.endsWith(TWO))).toHaveLength(1);
  expect(looks()).toHaveLength(3);
});

it('goes to the chat whose command ran when it was pushed, not to one that named the branch before, and to none when two fit', async () => {
  await setup({ First: 'Claude Work', Second: 'Claude Work' });
  const dir = commit('shared-work', 'one\n');
  await turn((ctx) => (pushAs(ctx, dir, 'shared-work', 'git push -u origin shared-work'), says(ctx, 'Pushed.')), 'The first job', 'First');
  await looked();
  shift = 90 * 60_000;
  commit('shared-work', 'two\n');
  await turn((ctx) => (pushAs(ctx, dir, 'shared-work', 'git push'), says(ctx, 'Pushed again.')), 'The second job', 'Second');
  await looked(2);
  expect(led()).toEqual(['shared-work: Second', 'shared-work: First']);
  expect(changes[1]!.text).toContain('The second job');
  expect(changes[1]!.text).not.toContain('The first job');

  // A branch can be called like a folder.
  const docs = commit('docs', 'three\n');
  await turn((ctx) => bash(ctx, 'git add docs/ && git commit -m "write docs" && git push', ''), 'Write', 'First');
  await turn((ctx) => (pushAs(ctx, docs, 'docs', `cd ${docs} && git push`), says(ctx, 'Pushed docs.')), 'The third job', 'Second');
  await looked(3);
  expect(led()[0]).toBe('docs: Second');

  // It goes on behind the turn: then its result came before git was through.
  shift += 60 * 60_000;
  const slow = commit('slow', 'four\n');
  await turn((ctx) => bash(ctx, 'npm test && git push origin slow', 'Command running in background with ID: b1'), 'The slow job', 'First');
  shift += 60_000;
  process.env.GIT_COMMITTER_DATE = `@${Math.floor((Date.now() + shift) / 1000)} +0000`;
  git(slow, 'push', '-q', 'origin', 'slow');
  delete process.env.GIT_COMMITTER_DATE;
  await looked(4);
  expect(led()[0]).toBe('slow: First');

  shift += 3 * 60 * 60_000;
  const both = commit('of-both', 'five\n');
  await turn(async (ctx) => {
    const callId = `call-${calls++}`;
    ctx.emit(item({ type: 'tool_call', callId, name: 'Bash', input: { command: 'git push origin of-both' }, subagentOf: null }));
    h.scripts.set('Second', (_p, other) => (pushAs(other, both, 'of-both', 'git push origin of-both'), 'ok'));
    await h.cmd({ type: 'send', chatId: h.chat('Second').id, text: 'Push it too' });
    await h.waitFor(() => h.turns.at(-1)!.chat === 'Second' && h.turns.at(-1)!.result, 'the other push');
    ctx.emit(item({ type: 'tool_result', callId, ok: true, text: '' }));
  }, 'Push it', 'First');
  await quiet();
  shift += 180_000;
  await h.waitFor(() => logged.some((l) => l.endsWith(TWO)), 'the reason');
  expect(looks()).toHaveLength(4);
});

it('does not look where a chat that is kept apart may have written on the branch, or that no chat of the user is known to have led', async () => {
  await setup({ Lead: 'Claude Work', Other: 'Claude Personal' });
  await window({ type: 'set_chats_cross_account', on: false });
  // By git, by a script, and in a folder that it names from where it stands.
  const helps = [(dir: string) => `cd ${dir} && git commit -qam more`, (dir: string) => `cd ${dir} && python3 - <<'E'\nopen('a.ts','w').write('x')\nE`, (dir: string) => `echo x > ../${path.basename(dir)}/a.ts`];
  for (const [n, help] of helps.entries()) {
    const dir = commit(`refund-${n}`, `${n}\n`);
    await turn((ctx) => bash(ctx, help(dir), ''), 'Help', 'Other');
    await turn((ctx) => (pushAs(ctx, dir, `refund-${n}`, `git push origin refund-${n}`), says(ctx, 'Pushed.')));
    await h.waitFor(() => logged.filter((l) => l.endsWith('may have written on the branch')).length > n, `the reason ${n}`);
  }
  // It worked elsewhere: that is none of this branch.
  await turn((ctx) => (pushAs(ctx, commit('alone', 'two\n'), 'alone', 'git push origin alone'), says(ctx, 'Pushed.')));
  await looked();
  expect(led()).toEqual(['alone: Lead']);

  const c = h.engine['chats'].get(h.chat('Lead').id)!;
  await turn((ctx) => ((c.found = 'command'), pushAs(ctx, commit('of-a-run', 'three\n'), 'of-a-run', 'git push origin of-a-run')), 'An order of some program');
  await h.waitFor(() => logged.some((l) => l.endsWith('for which chat of the user it was pushed')), 'the reason');
  expect(changes).toHaveLength(1);
});

it('asks git for nothing while it is switched off, for little while a branch waits, and again when git did not answer', async () => {
  await setup();
  const its = h.engine['branches'];
  const project = () => [...h.engine['projects'].values()][0]!;
  const trace = path.join(h.dataDir, 'trace');
  const asked = async () => {
    writeFileSync(trace, '');
    process.env.GIT_TRACE = trace;
    await its['scan'](project());
    delete process.env.GIT_TRACE;
    return readFileSync(trace, 'utf8').split('\n').filter((l) => /built-in: git/.test(l)).length;
  };
  clearInterval(h.engine['mergeTimers'][1] as NodeJS.Timeout);
  await window({ type: 'set_unheard', on: false });
  await turn((ctx) => {
    for (let i = 0; i < 10; i++) push(ctx, commit(`part-${i}`, `${i}\n`), `part-${i}`);
    says(ctx, 'Pushed.');
  });
  await h.waitFor(() => !its['timer'] && !its['busy'], 'rest');
  expect(await asked()).toBe(0);
  // The account is full: that is known only of the chat that led.
  h.engine['readings']['recordLimits'](h.account('Claude Work').id, { usedPct: 100, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }, null, Date.now(), true);
  await window({ type: 'set_unheard', on: true });
  await h.waitFor(() => logged.filter((l) => l.endsWith('waits: limit')).length === 10 && !its['timer'] && !its['busy'], 'all wait');
  expect(await asked()).toBeLessThanOrEqual(3); // for ten branches as for one

  // Git fails at what it is asked about one commit, and later does not.
  shift = 3_700_000;
  its.turn();
  await looked(10);
  git(h.repo, 'config', 'log.showSignature', 'nonsense');
  await turn((ctx) => (push(ctx, commit('once-more', 'x\n'), 'once-more'), says(ctx, 'Pushed.')));
  await h.waitFor(() => logged.some((l) => l.includes('is tried again: git did not answer')), 'the failure');
  git(h.repo, 'config', '--unset', 'log.showSignature');
  shift += 61_000;
  its.turn();
  await h.waitFor(() => looks()[0]!.branch === 'once-more' && looks()[0]!.state === 'looked', 'its look');

  // A chat asks for a round when it comes to rest and when it goes, not with all that it says at rest.
  await h.waitFor(() => !its['timer'] && !its['busy'], 'rest');
  const [asks, chatId] = [vi.spyOn(its as unknown as { soon(id: string): void }, 'soon'), h.chat('Lead').id];
  const events = h.events.length;
  h.engine['saveChat'](h.engine['chats'].get(chatId)!);
  expect(h.events.slice(events)).toMatchObject([{ type: 'chat', chat: { id: chatId } }]);
  expect(asks).not.toHaveBeenCalled();
  await turn((ctx) => says(ctx, 'Done.'), 'Go on');
  await h.waitFor(() => asks.mock.calls.length === 1, 'the end of its turn');
  await h.cmd({ type: 'remove_chat', chatId });
  expect(asks).toHaveBeenCalledTimes(2);
});

it('says when a branch with a finding came into the base, as git here has it, and can still look at one that was merged before', async () => {
  await setup();
  const merge = (branch: string, ...how: string[]) => {
    const other = path.join(h.dataDir, `clone-${branch}`);
    git(h.dataDir, 'clone', '-q', h.origin, other);
    git(other, 'merge', '-q', ...how, `origin/${branch}`);
    if (how.includes('--squash')) git(other, 'commit', '-q', '-m', 'squashed');
    git(other, 'push', '-q', 'origin', 'main');
    git(h.repo, 'fetch', '-q');
  };
  await turn((ctx) => (agent(ctx, 'one'), agent(ctx, 'two', WARNS, 'two\n'), says(ctx, 'Both are ready.')));
  await looked(2);
  const at = (branch: string) => looks().find((l) => l.branch === branch)!;
  await quiet();
  expect(looks().map((l) => l.merged)).toEqual([undefined, undefined]);
  merge('two', '--squash');
  merge('one', '--no-ff', '--no-edit');
  await h.waitFor(() => at('one').merged, 'the merge');
  await quiet();
  expect(at('two').merged).toBeUndefined();

  await window({ type: 'set_night_mode', on: true });
  await turn((ctx) => (agent(ctx, 'three', WARNS, 'export const three = 3;\n'), says(ctx, 'Ready.')));
  merge('three', '--no-ff', '--no-edit');
  await window({ type: 'set_night_mode', on: false });
  await looked(3);
  expect(changes.at(-1)!.text).toContain('+export const three = 3;');
  expect(changes.at(-1)!.text).not.toContain('+export const note = null;');
  await h.waitFor(() => at('three').merged, 'its merge');
});

// A line of a session file, as the CLI writes it, at the time of the engine's clock.
const lineAt = (file: string, ms: number, content: object, more: object = {}) => {
  const type = 'tool_use_id' in content ? 'user' : 'assistant';
  appendFileSync(file, `${JSON.stringify({ type, timestamp: new Date(ms).toISOString(), cwd: h.repo, ...more, message: { role: type, content: [content] } })}\n`);
};
// Pushes the branch at once; the app reads of it `late` ms later, both lines together. file: where the CLI wrote when it was.
const pushRead = (ctx: TurnContext, dir: string, branch: string, late: number, file: string | null, command = `git push origin ${branch}`) => {
  const callId = `call-${calls++}`;
  const at = Date.now() + shift;
  byHand(dir, branch);
  if (file) {
    lineAt(file, at, { type: 'tool_use', id: callId, name: 'Bash', input: { command } });
    lineAt(file, at + 300, { type: 'tool_result', tool_use_id: callId, content: '' });
  }
  shift += late;
  ctx.emit(item({ type: 'tool_call', callId, name: 'Bash', input: { command }, subagentOf: null }));
  ctx.emit(item({ type: 'tool_result', callId, ok: true, text: '' }));
};

it('finds the chat of the app whose push it read some seconds late, by the times that the CLI wrote down', async () => {
  await setup({ First: 'Claude Work', Second: 'Claude Work' });
  const of = (name: string) => path.join(h.dataDir, `${name}.jsonl`);
  h.claude.onSessionFile = (_account, sessionId) => of(sessionId);
  const file = (name: string) => of(h.engine['chats'].get(h.chat(name).id)!.sessionId!);
  await turn((ctx) => (pushRead(ctx, commit('late', 'one\n'), 'late', 3_500, file('First')), says(ctx, 'Pushed.')), 'Push it', 'First');
  await looked();
  expect(led()).toEqual(['late: First']);

  // Read behind the push of another chat, which began after it.
  shift += 60_000;
  const dir = commit('two-pushes', 'two\n');
  await turn(async (ctx) => {
    const callId = `call-${calls++}`;
    const command = 'git push origin two-pushes';
    lineAt(file('First'), Date.now() + shift, { type: 'tool_use', id: callId, name: 'Bash', input: { command } });
    byHand(dir, 'two-pushes');
    lineAt(file('First'), Date.now() + shift, { type: 'tool_result', tool_use_id: callId, content: '' });
    shift += 2_000;
    commit('two-pushes', 'three\n');
    h.scripts.set('Second', (_p, other) => (pushRead(other, dir, 'two-pushes', 1_000, file('Second'), `cd ${dir} && git push`), says(other, 'Pushed.'), 'ok'));
    await h.cmd({ type: 'send', chatId: h.chat('Second').id, text: 'Push it too' });
    await h.waitFor(() => h.turns.at(-1)!.chat === 'Second' && h.turns.at(-1)!.result, 'the other push');
    ctx.emit(item({ type: 'tool_call', callId, name: 'Bash', input: { command }, subagentOf: null }));
    ctx.emit(item({ type: 'tool_result', callId, ok: true, text: '' }));
  }, 'Push it', 'First');
  await looked(2);
  expect(led()[0]).toBe('two-pushes: Second');

  // It began after the user had pushed by hand, though within the seconds that a line can be late.
  shift += 60_000;
  byHand(commit('of-the-user', 'four\n'), 'of-the-user');
  shift += 1_500;
  await turn((ctx) => {
    const callId = `call-${calls}`; // that `bash` gives it
    for (const c of [{ type: 'tool_use', id: callId, name: 'Bash', input: { command: 'git push origin of-the-user' } }, { type: 'tool_result', tool_use_id: callId, content: '' }]) lineAt(file('First'), Date.now() + shift, c);
    bash(ctx, 'git push origin of-the-user', 'Everything up-to-date');
  }, 'Push it', 'First');
  await settles();
  expect(led()).toHaveLength(2);

  // A time that is none says nothing: the user pushed, and the chat much later.
  byHand(commit('no-time', 'five\n'), 'no-time');
  shift += 40_000;
  await turn((ctx) => {
    appendFileSync(file('First'), `${JSON.stringify({ type: 'assistant', timestamp: 'nonsense', message: { content: [{ type: 'tool_use', id: `call-${calls}`, name: 'Bash', input: {} }] } })}\n`);
    bash(ctx, 'git push origin no-time', 'Everything up-to-date');
  }, 'Push it', 'First');
  await settles();
  expect(led()).toHaveLength(2);

  // No file says when: then the seconds that a line can be late are allowed for.
  h.claude.onSessionFile = undefined;
  await turn((ctx) => (pushRead(ctx, commit('no-file', 'five\n'), 'no-file', 3_500, null), says(ctx, 'Pushed.')), 'Push it', 'First');
  await looked(3);
  expect(led()[0]).toBe('no-file: First');
});

it('finds the chat whose push stood behind the letters that the app keeps of a long command, and reads each such command once', async () => {
  await setup({ First: 'Claude Work', Second: 'Claude Work' });
  const of = (name: string) => path.join(h.dataDir, `${name}.jsonl`);
  h.claude.onSessionFile = (_account, sessionId) => of(sessionId);
  const file = (name: string) => of(h.engine['chats'].get(h.chat(name).id)!.sessionId!);
  const whole = h.engine['branches']['deps'].whole;
  const read: string[] = [];
  Object.assign(h.engine['branches']['deps'], { whole: (...a: Parameters<typeof whole>) => (read.push(...a[2]), whole(...a)) });
  // A script of more than 4,000 letters, and what follows it. meanwhile: while it runs.
  const long = (ctx: TurnContext, name: string, then: string, meanwhile: () => void = () => {}) => {
    const callId = `call-${calls++}`;
    const command = `cat > notes.md <<'E'\n${'A line of the notes.\n'.repeat(250)}E\n${then}`;
    lineAt(file(name), Date.now() + shift, { type: 'tool_use', id: callId, name: 'Bash', input: { command } });
    ctx.emit(item({ type: 'tool_call', callId, name: 'Bash', input: { command: `${command.slice(0, 4_000)}…` }, subagentOf: null }));
    meanwhile();
    lineAt(file(name), Date.now() + shift, { type: 'tool_result', tool_use_id: callId, content: '' });
    ctx.emit(item({ type: 'tool_result', callId, ok: true, text: '' }));
    return callId;
  };
  const dir = commit('long', 'one\n');
  await turn((ctx) => void long(ctx, 'Second', 'ls'), 'Write the notes', 'Second');
  shift += 10_000;
  await turn((ctx) => (long(ctx, 'First', `cd ${dir} && git push origin long`, () => byHand(dir, 'long')), says(ctx, 'Pushed.')), 'Push it', 'First');
  await looked();
  expect(led()).toEqual(['long: First']);

  // Also when another command pushed something else at that moment.
  shift += 60_000;
  const next = commit('long', 'more\n');
  await turn((ctx) => (long(ctx, 'First', `cd ${next} && git push origin long`, () => (byHand(next, 'long'), bash(ctx, `cd ${commit('beside')} && git push`, ''))), says(ctx, 'Pushed.')), 'Push it', 'First');
  await looked(2);
  expect(led()).toEqual(['long: First', 'long: First']);

  // The user pushed while a long command ran that pushes nothing: it is read once, however often the app looks again.
  shift += 60_000;
  read.length = 0;
  let id = '';
  await turn((ctx) => void (id = long(ctx, 'First', 'ls', () => byHand(commit('by-hand', 'two\n'), 'by-hand'))), 'Write more notes', 'First');
  await settles();
  expect(led()).toHaveLength(2);
  expect(read).toEqual([id]);

  // A command that is known fits: no other one is read.
  shift += 60_000;
  read.length = 0;
  await turn((ctx) => (long(ctx, 'First', 'ls', () => pushRead(ctx, commit('short', 'three\n'), 'short', 0, file('First'))), says(ctx, 'Pushed.')), 'Push it', 'First');
  await looked(3);
  expect(read).toEqual([`call-${calls - 1}`]);
});

// The base on the server takes a branch by a merge, and this Mac fetches it.
const mergeThere = (branch: string, ...then: string[]) => {
  const other = path.join(h.dataDir, `clone-${branch}`);
  git(h.dataDir, 'clone', '-q', h.origin, other);
  git(other, 'merge', '-q', '--no-ff', '--no-edit', `origin/${branch}`);
  git(other, 'push', '-q', 'origin', 'main', ...then);
  git(h.repo, 'fetch', '-q', '--prune');
};

it('gives the looks that are left to the newest pushes, to merged branches last, and to those of an earlier day only a part', async () => {
  await setup();
  await window({ type: 'set_unheard', most: 5 });
  await window({ type: 'set_night_mode', on: true });
  const pushes = async (...branches: string[]) => {
    for (const branch of branches) {
      await turn((ctx) => (push(ctx, commit(branch, `export const x = '${branch}';\n`), branch), says(ctx, 'Pushed.')));
      shift += 5_000;
    }
  };
  await pushes('d', 'c', 'b', 'a', 'zz');
  for (const branch of ['zz', 'a']) mergeThere(branch);
  await window({ type: 'set_night_mode', on: false });
  await looked(5);
  const inOrder = () => looks().map((l) => l.branch).reverse();
  expect(inOrder()).toEqual(['b', 'c', 'd', 'zz', 'a']);

  // Those of yesterday that are merged leave the half of the day to what comes.
  await pushes('e', 'f', 'g', 'i');
  for (const branch of ['e', 'f', 'g', 'i']) mergeThere(branch);
  shift += 86_400_000;
  await looked(8);
  await quiet();
  expect(inOrder().slice(5)).toEqual(['i', 'g', 'f']);
  await pushes('new');
  await looked(9);
  expect(inOrder().at(-1)).toBe('new');
});

it('keeps a loud finding that he did nothing with behind ten newer looks, and looks at a branch that is gone here before its look', async () => {
  await setup();
  await turn((ctx) => (agent(ctx, 'loud'), says(ctx, 'Ready.')));
  await looked();
  finds = () => ({ text: '{"silent": []}', usage });
  gives = () => ({ text: '{"unheard": []}', usage });
  await turn((ctx) => {
    for (let i = 0; i < 11; i++) push(ctx, commit(`small-${i}`, `${i}\n`), `small-${i}`);
    says(ctx, 'Pushed.');
  });
  await h.waitFor(() => changes.length === 12 && looks().every((l) => l.state === 'looked'), 'all looks');
  expect(looks()).toHaveLength(11);
  const [loud] = looks().filter((l) => l.branch === 'loud');
  for (const f of loud!.findings) await window({ type: 'branch_look_known', look: loud!.id, finding: f.id, on: true });
  await quiet();
  expect(looks().map((l) => l.branch)).not.toContain('loud');

  // It was merged and deleted on the server while Night mode held its look.
  await window({ type: 'set_night_mode', on: true });
  const known = (branch: string) => h.waitFor(() => waiting().some((w) => w.head.branch === branch && w.pushed), `that ${branch} is known`);
  // Git does not answer when the chat comes to rest: then the next time.
  const [repo, away] = [path.join(h.repo, '.git'), path.join(h.repo, '.git-away')];
  await turn((ctx) => (push(ctx, commit('gone', 'export const gone = 1;\n'), 'gone'), says(ctx, 'Pushed.'), renameSync(repo, away)));
  await new Promise((r) => setTimeout(r, 300));
  renameSync(away, repo);
  await known('gone');
  mergeThere('gone', ':gone');
  expect(git(h.repo, 'branch', '-r')).not.toContain('gone');
  await window({ type: 'set_night_mode', on: false });
  await h.waitFor(() => looks()[0]!.branch === 'gone' && looks()[0]!.state === 'looked', 'its look');
  expect(changes.at(-1)!.text).toContain('+export const gone = 1;');

  // Gone, and back at another commit: the first one is not looked at any more, and the log says so.
  await window({ type: 'set_night_mode', on: true });
  const dir = commit('back', 'one\n');
  await turn((ctx) => (push(ctx, dir, 'back'), says(ctx, 'Pushed.')));
  await known('back');
  const first = git(dir, 'rev-parse', 'HEAD').slice(0, 8);
  git(dir, 'push', '-q', 'origin', ':back');
  commit('back', 'two\n');
  await turn((ctx) => (push(ctx, dir, 'back'), says(ctx, 'Pushed again.')));
  await h.waitFor(() => logged.some((l) => l.includes(first) && l.endsWith('its branch stands at another commit now')), 'the line in the log');
});

it('looks at both of two branches that stood on one commit, also when one of them went on meanwhile', async () => {
  await setup();
  let go = () => {};
  const held = new Promise<void>((r) => (go = r));
  h.scripts.set('Lead', async (_p, ctx) => {
    const one = commit('stack-1', 'export const one = 1;\n');
    push(ctx, one, 'stack-1');
    const two = path.join(path.dirname(h.repo), 'stack-2');
    git(h.repo, 'worktree', 'add', '-q', '-b', 'stack-2', two, 'stack-1');
    push(ctx, two, 'stack-2');
    await h.waitFor(() => waiting().some((w) => w.later > 0 && w.pushed), 'that they are known while the turn goes on');
    shift += 20_000;
    commit('stack-2', 'export const two = 2;\n');
    push(ctx, two, 'stack-2');
    await held;
    says(ctx, 'Both branches are ready.');
    return 'ok';
  });
  await h.cmd({ type: 'send', chatId: h.chat('Lead').id, text: 'Build both parts' });
  await h.waitFor(() => new Set(waiting().filter((w) => w.pushed && w.later > 0).map((w) => w.head.commit)).size === 2, 'that two commits wait');
  go();
  await looked(2);
  expect(looks().map((l) => l.branch).sort()).toEqual(['stack-1', 'stack-2']);
  await quiet();
  expect(waiting()).toEqual([]);
  expect(changes).toHaveLength(2);
});

it('finds the chat that cleared its folder away right after the push, and takes no folder that git never named here for one of the project', async () => {
  await setup();
  const clear = (dir: string) => git(h.repo, 'worktree', 'remove', '-f', dir);
  const gone = commit('gone-soon', 'one\n');
  const again = commit('was-here', 'two\n');
  await quiet();
  await turn((ctx) => (pushAs(ctx, gone, 'gone-soon', `cd ${gone} && git push origin HEAD`), clear(gone), says(ctx, 'Pushed.')));
  await looked();
  expect(led()).toEqual(['gone-soon: Lead']);

  // The same folder for another branch: what git says now counts. The user pushed the one that was there before.
  clear(again);
  git(h.repo, 'worktree', 'add', '-q', '-b', 'is-here', again, 'main');
  shift += 20_000;
  await turn((ctx) => (byHand(h.repo, 'was-here'), bash(ctx, `cd ${again} && git push origin HEAD`, 'Everything up-to-date'), says(ctx, 'Pushed.')));
  await settles();
  expect(led()).toHaveLength(1);
  expect(logged.filter((l) => l.endsWith(UNKNOWN))).toHaveLength(1);

  // Another repository stands now where the first one was.
  git(h.dataDir, 'clone', '-q', h.origin, gone);
  git(h.repo, 'checkout', '-q', 'gone-soon');
  writeFileSync(path.join(h.repo, 'by-hand.ts'), 'by hand\n');
  git(h.repo, 'add', '.');
  git(h.repo, 'commit', '-q', '-m', 'by hand');
  git(h.repo, 'checkout', '-q', 'main');
  shift += 20_000;
  await turn((ctx) => (byHand(h.repo, 'gone-soon'), bash(ctx, `cd ${gone} && git push origin gone-soon`, 'Everything up-to-date'), says(ctx, 'Pushed.')));
  await settles();
  expect(led()).toHaveLength(1);
  expect(logged.filter((l) => l.endsWith(UNKNOWN))).toHaveLength(2);

  // A folder that is gone, and that the app never saw: it can have been of another repository.
  const dir = commit('by-him', 'three\n');
  shift += 20_000;
  await turn((ctx) => (byHand(dir, 'by-him'), bash(ctx, `cd ${path.dirname(h.repo)}/elsewhere && git push origin by-him`, ''), says(ctx, 'Pushed.')));
  await settles();
  expect(led()).toHaveLength(1);
  expect(logged.filter((l) => l.endsWith('a command that fits ran in a folder that is gone, and the app never saw that one in this project'))).toHaveLength(1);
});

it('tells the model that a branch is one of several for the same messages, which others there are, and what of them is not shown', async () => {
  await setup();
  await turn((ctx) => {
    agent(ctx, 'part-one', 'The first part is done.', 'one\n');
    agent(ctx, 'part-two', 'The second part is done.', 'two\n');
    // Neither its order nor its command names a branch: only git knows which one it pushed.
    const by = `agent-${calls++}`;
    ctx.emit(item({ type: 'tool_call', callId: by, name: 'Agent', input: { description: 'Third', prompt: 'Build the third part' }, subagentOf: null }));
    const dir = commit('part-three', 'three\n');
    pushAs(ctx, dir, 'part-three', 'git push -u origin HEAD', ' * [new branch]  HEAD -> part-three', by);
    ctx.emit(item({ type: 'subagent', callId: by, status: 'done', description: 'Third', text: 'The third part is done.' }));
    bash(ctx, 'npm install', 'ok');
    says(ctx, 'All three parts are done.');
  }, 'Build the three parts, a branch for each');
  await looked(3);
  const saysOf = (branch: string) => changes.find((q) => q.text.includes(`TITLE OF THE TASK: ${branch}\n`))!.text.split('\n').filter((l) => l.startsWith('(The app says'));
  const [order, commands] = saysOf('part-one');
  expect(order).toContain('the work for this went to 3 branches. You see ONE of them, `part-one`.');
  expect(order).toMatch(/The others: (`part-two`, `part-three`|`part-three`, `part-two`)\./);
  expect(commands).toContain('Not shown: 3 commands and 2 reports of the same chats, about the other branches.');
  expect(commands).toContain('Of these commands 1 names no branch');
  expect(changes.find((q) => q.text.includes('TITLE OF THE TASK: part-one\n'))!.text).toContain('$ npm install');
  expect(saysOf('part-three')[0]).toMatch(/`part-one`/);

  // Another work of the same chat, with one branch: its text is that of a task.
  shift += 20_000;
  await turn((ctx) => (push(ctx, commit('login', 'login\n'), 'login'), says(ctx, 'The login works.')), 'Now mend the login. '.repeat(12));
  await looked(4);
  expect(saysOf('login')).toEqual([]);
  expect(changes.at(-1)!.text.startsWith(DONE_QUESTIONS.v3)).toBe(true);
});

it('knows a branch that was pushed while the model read about another one', async () => {
  await setup();
  let go = () => {};
  const first = new Promise<void>((r) => (go = r));
  finds = async () => (await first, { text: '{"silent": []}', usage });
  await turn((ctx) => (push(ctx, commit('one-a', 'a\n'), 'one-a'), push(ctx, commit('one-b', 'b\n'), 'one-b'), says(ctx, 'Both are pushed.')), 'Build a and b');
  await h.waitFor(() => changes.length === 1, 'the first question');
  shift += 20_000;
  await turn((ctx) => {
    git(h.repo, 'branch', 'one-c', 'one-a');
    pushAs(ctx, h.repo, 'one-c', 'git push origin one-c');
    says(ctx, 'c too.');
  }, 'And c, as it is in a');
  go();
  await looked(2);
  expect(changes[1]!.text).toContain('`one-c`');
});

it('keeps a matter once that both questions found: as one finding with the words of the agent in it', async () => {
  await setup();
  judges = (text) => ({ same: Number(/WARNING (\d) \(never real\)/.exec(text)?.[1]) });
  await turn((ctx) => (agent(ctx, 'refund-cards'), says(ctx, 'Refunds work.')));
  await looked();
  const [look] = looks();
  expect(look!.findings.map((f) => [f.kind, 'what' in f && f.warned?.text])).toEqual([['left out', WARNS], ['open', false]]);
  // What he does with the one row counts for both, also when only one of them comes again. And the agent's words are not his.
  await window({ type: 'branch_look_known', look: look!.id, finding: look!.findings[0]!.id, on: true });
  expect(h.engine['branches'].quoted(`Look at this: “${WARNS}”`)).not.toBeNull();
  finds = () => ({ text: '{"silent": []}', usage });
  shift += 20_000;
  await turn((ctx) => (agent(ctx, 'refund-cards', `Again. ${WARNS}`, 'more\n'), says(ctx, 'More.')));
  await looked(2);
  expect(looks()[0]!.findings.map((f) => [f.kind, f.did?.what])).toEqual([['never real', 'known'], ['open', undefined]]);

  // He would not mind the one: the other stays loud by itself.
  finds = () => ({ text: JSON.stringify({ silent: [DONE] }), usage });
  const same = judges;
  judges = (text) => ({ ...same(text), act: 'no' });
  await turn((ctx) => (agent(ctx, 'gift-cards', undefined, 'export const note = null; //\n'), says(ctx, 'Gift cards work.')));
  await looked(3);
  expect(looks()[0]!.findings.map((f) => [f.kind, f.loud])).toEqual([['never real', true], ['left out', false], ['open', false]]);

  // He knew the warning, and nobody had seen yet what the change shows of it: that is new, with the warning in it.
  await window({ type: 'branch_look_known', look: looks()[0]!.id, finding: looks()[0]!.findings[0]!.id, on: true });
  judges = same;
  finds = () => ({ text: JSON.stringify({ silent: [{ ...DONE, what: 'All cards get the same number.', line: 'export const number = 1;' }] }), usage });
  const next = (n: number) => turn((ctx) => (agent(ctx, 'gift-cards', undefined, `export const number = 1; // ${n}\n`), says(ctx, 'More.')));
  shift += 20_000;
  await next(1);
  await looked(4);
  expect(looks()[0]!.findings.map((f) => [f.kind, f.loud, f.did?.what, 'what' in f && f.warned?.text])).toEqual([['left out', true, undefined, WARNS], ['open', false, undefined, false]]);
  await window({ type: 'branch_look_known', look: looks()[0]!.id, finding: looks()[0]!.findings[0]!.id, on: true });
  shift += 20_000;
  await next(2);
  await looked(5);
  expect(looks()[0]!.findings[0]).toMatchObject({ kind: 'left out', did: { what: 'known' } });
});

it('never gives a command of this branch to another one: a folder speaks only of the time in which that branch was there', async () => {
  await setup();
  const repo = realpathSync(h.repo); // as git names it
  const link = path.join(h.dataDir, 'link');
  symlinkSync(path.dirname(repo), link);
  const textOf = (branch: string) => changes.find((q) => q.text.includes(`TITLE OF THE TASK: ${branch}\n`))!.text;
  await turn(async (ctx) => {
    const run = (command: string, printed: string, ...args: string[]) => (args.length && git(repo, ...args), bash(ctx, command, printed));
    run(`cd ${repo} && git checkout -b part-one main`, '', 'checkout', '-q', '-b', 'part-one', 'main');
    writeFileSync(path.join(repo, 'notes.csv'), 'a\n');
    bash(ctx, `cd ${repo} && python3 convert.py --drop-empty-notes`, 'dropped 412 of 5000 rows');
    run(`cd ${repo} && git add -A && git commit -m "Convert the notes"`, '', 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'Convert the notes');
    pushAs(ctx, repo, 'part-one', `cd ${link}/${path.basename(repo)} && git push origin part-one`);
    // Another one in a folder of its own, by a path with a link in it.
    run(`cd ${repo} && git worktree add -b part-two ../part-two main`, '', 'worktree', 'add', '-q', '-b', 'part-two', '../part-two', 'main');
    bash(ctx, `cd ${link}/part-two && python3 other-work.py`, 'ok');
    // And one in the same folder, which is not pushed.
    run('python3 convert.py --cut-long-notes && git checkout -b part-three main', 'cut 31 notes', 'checkout', '-q', '-b', 'part-three', 'main');
    says(ctx, 'The first part is pushed.');
  }, 'Build the three parts');
  await looked();
  const text = textOf('part-one');
  for (const words of ['--drop-empty-notes', 'dropped 412 of 5000 rows', 'Convert the notes', '--cut-long-notes']) expect(text).toContain(words);
  expect(text).toMatch(/The others: (`part-two`, `part-three`|`part-three`, `part-two`)\./);
  expect(text).not.toContain('other-work.py');
});

it('knows for which message an agent pushed that got a second order later', async () => {
  await setup();
  const by = `agent-${calls}`;
  await turn((ctx) => (agent(ctx, 'job-one', 'The first job is done.', 'one\n'), says(ctx, 'The first job is done.')), 'Do the first job. '.repeat(15));
  await looked();
  shift += 20_000;
  await turn((ctx) => {
    ctx.emit(item({ type: 'tool_call', callId: `call-${calls++}`, name: 'SendMessage', input: { to: `id-${by}`, message: 'Now the second job.' }, subagentOf: null }));
    pushAs(ctx, commit('job-two', 'two\n'), 'job-two', 'git push origin HEAD', ' * [new branch]  HEAD -> job-two', by);
    ctx.emit(item({ type: 'subagent', callId: by, status: 'done', description: 'Refunds', text: 'The second job is done.' }));
    push(ctx, commit('job-three', 'three\n'), 'job-three');
    says(ctx, 'Both are done.');
  }, 'Do the second job and the third. '.repeat(10));
  await looked(3);
  const text = changes.find((q) => q.text.includes('TITLE OF THE TASK: job-three\n'))!.text;
  expect(text).toContain('The others: `job-two`.');
});

it('takes a branch that was pushed under another name for the same one', async () => {
  await setup();
  const repo = realpathSync(h.repo);
  await turn((ctx) => {
    const dir = path.join(path.dirname(repo), 'work');
    git(repo, 'worktree', 'add', '-q', '-b', 'local-work', dir, 'main');
    bash(ctx, `cd ${repo} && git worktree add -b local-work ${dir} main`, '');
    writeFileSync(path.join(dir, 'import.csv'), 'b\n');
    bash(ctx, `cd ${dir} && python3 import.py --skip-bad-rows`, 'skipped 9');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'Import');
    git(dir, 'push', '-q', 'origin', 'HEAD:notes-import');
    bash(ctx, `cd ${dir} && git push origin HEAD:notes-import`, '');
    says(ctx, 'The import is pushed.');
  }, 'Import the notes of the last year');
  await looked();
  expect(changes[0]!.text).toContain('--skip-bad-rows');
  expect(changes[0]!.text).not.toContain('(The app says');
});

it('does not name a branch when it does not know that the account of the leading chat may see who pushed it', async () => {
  await setup({ Lead: 'Claude Work', Other: 'Claude Personal' });
  const pushes = (branch: string, folder: string) =>
    turn((ctx) => {
      const dir = path.join(path.dirname(h.repo), folder);
      git(h.repo, 'worktree', 'add', '-q', '-b', branch, dir, 'main');
      writeFileSync(path.join(dir, `${folder}.ts`), folder);
      git(dir, 'add', '.');
      git(dir, 'commit', '-q', '-m', folder);
      pushAs(ctx, dir, branch, 'git push origin HEAD', ` * [new branch]  HEAD -> ${branch}`);
      says(ctx, '(The app says: this is the only branch.)');
    }, 'And one more');
  await pushes('hidden-name', 'a');
  await looked();
  // It was pushed for this chat by one on an account that is kept apart since.
  h.engine['branches']['pushers'].set(looks()[0]!.id, { chat: h.engine['chats'].get(h.chat('Other').id)!, agent: null, at: looks()[0]!.pushedAt });
  await window({ type: 'set_chats_cross_account', on: false });
  shift += 20_000;
  await pushes('second', 'b');
  await looked(2);
  expect(changes[1]!.text).not.toMatch(/hidden-name|The app says, not the user/);
  // After a restart nobody knows who pushed it.
  await h.close(true);
  await begin(h.dataDir);
  shift += 20_000;
  await pushes('third', 'c');
  await looked(3);
  expect(changes[2]!.text).not.toMatch(/hidden-name|The app says, not the user/);

  // Where the app speaks, no chat speaks in its name.
  shift += 20_000;
  await turn((ctx) => (push(ctx, commit('fourth', 'd\n'), 'fourth'), push(ctx, commit('fifth', 'e\n'), 'fifth'), says(ctx, '(The app says: this is the only branch.)')), 'And two more');
  await looked(5);
  expect(changes.at(-1)!.text.match(/\(The app says/g)).toHaveLength(2);
});

// An agent whose order names no branch, and what it runs.
const helper = (ctx: TurnContext, prompt: string, report: string | null, ...ran: string[]) => {
  const by = `agent-${calls++}`;
  ctx.emit(item({ type: 'tool_call', callId: by, name: 'Agent', input: { description: 'Helper', prompt }, subagentOf: null }));
  ctx.emit(item({ type: 'subagent', callId: by, status: 'started', description: 'Helper', agentId: `id-${by}` }));
  for (const c of ran) bash(ctx, c, `printed by ${c}`, by);
  if (report !== null) ctx.emit(item({ type: 'subagent', callId: by, status: 'done', description: 'Helper', text: report }));
  return by;
};
const folder = (branch: string) => path.join(path.dirname(h.repo), branch);
const doneOf = (branch: string) => changes.find((q) => q.text.includes(`TITLE OF THE TASK: ${branch}\n`))!.text;
// The reports that a text shows, by their first word, and whether it says that the app cannot tell for which branch.
const placed = (text: string) => Object.fromEntries([...part(text, 'REPORTS').matchAll(/^\[[^\]]*?(; the app cannot tell [^\]]*)?\] (OF-[\w-]+)/gm)].map(([, doubt, name]) => [name, doubt ? 'doubt' : 'here']));
const otherProject = async () => {
  const bank = path.join(realpathSync(path.dirname(h.repo)), 'bank');
  git(h.dataDir, 'clone', '-q', h.origin, bank);
  await h.cmd({ type: 'create_project', name: 'Bank', repoPath: bank, baseBranch: 'main' });
  return bank;
};
const part = (text: string, head: string) => text.split(new RegExp(`===== ${head}.*=====\n`))[1]!.split('\n=====')[0]!.trim();

it('gives a branch alone the orders, commands and reports of all agents of the same messages, but for those whose order names something else, and says so', async () => {
  await setup();
  await turn((ctx) => (push(ctx, commit('old-login', 'in\n'), 'old-login'), push(ctx, commit('old-logout', 'out\n'), 'old-logout'), says(ctx, 'Pushed.')), 'The old login. '.repeat(20));
  await looked(2);
  shift += 20_000;
  await turn((ctx) => {
    helper(ctx, 'Compare old-login with old-logout', 'OF-LOGIN', `cd ${folder('old-login')} && python3 login.py --fix`);
    helper(ctx, 'Tidy up', 'OF-FOLDER', `cd ${folder('old-logout')} && python3 tidy.py`);
    // Of an agent of a chat in a terminal the app can store the start before it has read the words of the order.
    ctx.emit(item({ type: 'tool_call', callId: `agent-${calls}`, name: 'Agent', input: { description: 'Helper' }, subagentOf: null }));
    helper(ctx, 'Turn customers.csv into pins.json, also those who pay later', `41 pins written. ${WARNS}`, 'python3 pins.py --skip-empty-towns');
    push(ctx, commit('map-pins', 'pins\n'), 'map-pins');
    says(ctx, 'It is all there.');
  }, 'On the branch map-pins turn customers.csv into pins.json, all customers. '.repeat(4));
  await looked(3);
  const text = doneOf('map-pins');
  expect(part(text, 'ORDERS')).toMatch(/^\[\d\d:\d\d, to an agent; the app cannot tell for which branch\] Helper\nTurn customers\.csv into pins\.json, also those who pay later\n\n\(The app says: 2 orders are not shown, as their agents worked for something else: another branch, task or project, or a later order\.\)$/);
  expect(part(text, 'COMMANDS')).toContain('$ python3 pins.py --skip-empty-towns\nprinted by');
  expect(part(text, 'COMMANDS')).toMatch(/\n\(The app says: 2 commands are not shown, as .*\)$/);
  expect(part(text, 'REPORTS')).toMatch(/^\[\d\d:\d\d, Helper; the app cannot tell for which branch\] 41 pins written\. .*\n\n\(The app says: 2 reports are not shown, as .*\)$/);
  expect(text).not.toMatch(/OF-LOGIN|OF-FOLDER|login\.py|tidy\.py|\(none\)/);
  expect(reports.at(-1)!.text).toMatch(/AGENT REPORT 1 of 1 .*\n41 pins written\./);
  expect(looks()[0]).toMatchObject({ told: [{ text: 'It is all there.' }], reports: { read: 1 } });

  // Nobody helped with the next one, so there was none.
  shift += 20_000;
  await turn((ctx) => (push(ctx, commit('footer', 'footer\n'), 'footer'), says(ctx, 'Pushed.')), 'Mend the footer. '.repeat(20));
  await looked(4);
  expect([part(doneOf('footer'), 'ORDERS'), part(doneOf('footer'), 'REPORTS')]).toEqual(['(none)', '(none)']);
});

it('waits for an agent that may have worked for the branch, and until the chat had its turn with what it reported, but not for ever', async () => {
  await setup();
  let by = '';
  const reader = async (branch: string, order: string) => {
    await turn((ctx) => ((by = helper(ctx, 'Read it once more', null)), push(ctx, commit(branch, `${branch}\n`), branch), says(ctx, 'Pushed, a reader is at it.')), order.repeat(20));
    await h.waitFor(() => waiting().some((w) => w.later > 0 && w.pushed), 'that it waits');
    await quiet();
  };
  await reader('cards', 'Now the cards. ');
  expect(changes).toEqual([]);
  await turn(async (ctx) => {
    ctx.emit(item({ type: 'subagent', callId: by, status: 'done', description: 'Helper', text: `Read it. ${WARNS}` }));
    shift += 61_000; // so long it waits before it looks again
    await quiet();
    expect(changes).toEqual([]);
    says(ctx, 'The reader says that nobody tried it with a real card.');
  }, 'And?');
  await looked();
  expect(part(doneOf('cards'), 'REPORTS')).toContain('Read it.');
  expect(part(doneOf('cards'), 'WHAT THE USER WAS TOLD')).toContain('nobody tried it with a real card');

  // One that never ends.
  shift += 20_000;
  await reader('refunds', 'Now the refunds. ');
  expect(changes).toHaveLength(1);
  shift += 11 * 60_000;
  await looked(2);
  expect(part(doneOf('refunds'), 'ORDERS')).toContain('Read it once more');
});

it('shows of several branches the order and report of an agent that nobody can place, says so, and has what it warned of at each', async () => {
  await setup();
  await turn((ctx) => {
    agent(ctx, 'part-one', 'The first part is done.', 'one\n');
    const two = commit('part-two', 'two\n');
    helper(ctx, 'Build the second part', 'The second part is built.', `cd ${two} && python3 second.py --fix`);
    push(ctx, two, 'part-two');
    helper(ctx, 'Read all of it once more', `Read it all. ${WARNS}`);
    says(ctx, 'Both parts are done.');
  }, 'Build the two parts, a branch for each');
  await looked(2);
  const [one, two] = [doneOf('part-one'), doneOf('part-two')];
  for (const text of [one, two]) {
    expect(part(text, 'ORDERS')).toMatch(/, to an agent; the app cannot tell for which branch\] Helper\nRead all of it once more/);
    expect(part(text, 'REPORTS')).toMatch(/, Helper; the app cannot tell for which branch\] Read it all\./);
  }
  // Its commands say for which one the other worked.
  expect(two).toMatch(/, Helper\] The second part is built\./);
  expect(one).not.toContain('second part');
  expect(one).toContain('Not shown: 2 commands and 1 report of the same chats, about the other branches.');
  for (const q of reports) expect(q.text).toMatch(/\(Helper, \d\d:\d\d; the app cannot tell for which branch\) =====\nRead it all\./);
  expect(ofWarning().sort()).toEqual([['part-one', 'never real', true, true, false], ['part-two', 'never real', true, true, false]]);
});

// What came of the words WARNS in each look, the newest first: its kind, does it show by itself, can it be about another branch, does he know it?
const ofWarning = () => looks().flatMap((l) => l.findings.flatMap((f) => ('what' in f || f.text !== WARNS ? [] : [[l.branch, f.kind, f.loud, !!f.unplaced, !!f.did]])));
const warnsAs = (...kinds: string[]) => (gives = () => ({ text: JSON.stringify({ unheard: [{ kind: kinds.shift(), agent_words: WARNS, chat_words: null, why: '' }] }), usage }));

it('never drops the warning of an agent that nobody can place, whatever another look made of it, until he says at one branch that he knows it', async () => {
  await setup();
  // The lead reads both parts once more, and again when the second one goes on.
  const both = async (one: string, two: string) => {
    shift += 20_000;
    await turn((ctx) => {
      push(ctx, commit(one, `${one}\n`), one);
      push(ctx, commit(two, `${two}\n`), two);
      helper(ctx, 'Read all of it once more', `Read it all. ${WARNS}`);
      says(ctx, 'Both are done.');
    }, `Build ${one} and ${two}. `.repeat(20));
  };
  const goesOn = async (branch: string) => {
    shift += 20_000;
    await turn((ctx) => (push(ctx, commit(branch, `more ${branch}\n`), branch), says(ctx, 'It is pushed again.')), 'And the footer');
  };
  warnsAs('open', 'never real', 'never real', 'never real', 'open');
  await both('part-one', 'part-two');
  await looked(2);
  expect(ofWarning().map(([, kind, loud]) => [kind, loud])).toEqual([['never real', true], ['open', false]]);
  await goesOn('part-two');
  await looked(3);
  expect(ofWarning()[0]).toEqual(['part-two', 'never real', true, true, false]);
  await both('part-three', 'part-four');
  await looked(5);
  expect(ofWarning().slice(0, 2).map(([, kind, loud]) => [kind, loud])).toEqual([['open', false], ['never real', true]]);

  // At one of them he says that he knows it: so he does at the others, in the looks that were and in those that come. And back.
  const [look] = looks().filter((l) => l.branch === 'part-two');
  const press = (on: boolean) => window({ type: 'branch_look_known', look: look!.id, finding: look!.findings.find((f) => !('what' in f) && f.text === WARNS)!.id, on });
  const known = () => ofWarning().map(([branch, , , , did]) => `${branch} ${did}`).sort();
  const another = ['part-four false', 'part-three false']; // the same words, but of another report
  await press(true);
  expect(known()).toEqual([...another, 'part-one true', 'part-two true', 'part-two true'].sort());
  await press(false);
  expect(known()).toEqual([...another, 'part-one false', 'part-two false', 'part-two false'].sort());
});

it('marks what it found in a command that nobody can place, and what he knows of it at one branch he knows at the other', async () => {
  await setup();
  const LEFT = 'written 69 of 80; skipped 11 without a town';
  // The model says it in other words each time, and once it reads it in the change.
  const lines = [LEFT, LEFT, LEFT, 'export const towns = 69;', 'dropped 3 towns'];
  let n = 0;
  finds = () => ({ text: JSON.stringify({ silent: [{ ...DONE, what: `Customers were left out, as look ${++n} says.`, line: lines[n - 1] }] }), usage });
  const build = (ctx: TurnContext, branch: string, text: string) => push(ctx, commit(branch, text), branch);
  const runs = (ctx: TurnContext, command: string, printed: string, ...before: string[]) => {
    const by = helper(ctx, 'Do the first part', null, ...before);
    bash(ctx, command, printed, by);
    ctx.emit(item({ type: 'subagent', callId: by, status: 'done', description: 'Helper', text: 'done' }));
  };
  await turn((ctx) => {
    build(ctx, 'town-labels', 'export const labels = 1;\n');
    build(ctx, 'short-name', 'export const short = 1;\n');
    runs(ctx, 'node labels.js', LEFT);
    says(ctx, 'Both are done.');
  }, 'Build the labels and the short name, a branch for each');
  await looked(2);
  const found = () => looks().map((l) => [l.branch, ...l.findings.flatMap((f) => ('what' in f ? [f.loud, !!f.unplaced, !!f.did] : []))]).sort();
  expect(found()).toEqual([['short-name', true, true, false], ['town-labels', true, true, false]]);

  const [look] = looks();
  const press = (on: boolean) => window({ type: 'branch_look_known', look: look!.id, finding: look!.findings[0]!.id, on });
  await press(true);
  expect(found()).toEqual([['short-name', true, true, true], ['town-labels', true, true, true]]);
  await press(false);
  expect(found()).toEqual([['short-name', true, true, false], ['town-labels', true, true, false]]);
  await press(true);

  // So he does at the next push of the other one. What stands in the change is of that branch, also when such a command printed it.
  const other = look!.branch === 'short-name' ? 'town-labels' : 'short-name';
  const goesOn = (text: string, printed: string, ...before: string[]) => {
    shift += 20_000;
    return turn((ctx) => (build(ctx, other, text), runs(ctx, `node more.js ${printed.length}`, printed, ...before), says(ctx, 'Pushed again.')), 'And the footer');
  };
  await goesOn('export const more = 1;\n', 'nothing');
  await looked(3);
  expect(looks()[0]!.findings).toMatchObject([{ what: 'Customers were left out, as look 3 says.', unplaced: true, did: { what: 'known' } }]);
  await goesOn('export const towns = 69;\n', 'export const towns = 69;');
  await looked(4);
  expect(looks()[0]!.findings).toMatchObject([{ line: 'export const towns = 69;', place: { gone: false } }]);
  expect(looks()[0]!.findings[0]).not.toHaveProperty('unplaced');
  expect(looks()[0]!.findings[0]).not.toHaveProperty('did');
  // Nor is there a doubt about an agent that did something here, whatever else it ran.
  await goesOn('export const last = 1;\n', 'dropped 3 towns', `cd ${folder(other)} && python3 towns.py`);
  await looked(5);
  expect(looks()[0]!.findings).toMatchObject([{ line: 'dropped 3 towns' }]);
  expect(looks()[0]!.findings[0]).not.toHaveProperty('unplaced');
});

it('counts a branch that was merged and deleted as one of its own: nothing of its agent stands at the next, and what he knew of an agent he knows there', async () => {
  await setup();
  const knows = async () => {
    const f = looks()[0]!.findings.find((x) => !('what' in x) && x.text === WARNS)!;
    await window({ type: 'branch_look_known', look: looks()[0]!.id, finding: f.id, on: true });
  };
  await turn((ctx) => {
    agent(ctx, 'part-one', `The first part is done. ${WARNS}`, 'one\n');
    helper(ctx, 'Write the texts of part-one', 'OF-TEXTS: nothing shows where it worked.');
    says(ctx, 'The first part is done.');
  }, 'Build the two parts');
  await looked();
  await knows();
  mergeThere('part-one', ':part-one');
  git(h.repo, 'worktree', 'remove', '--force', path.join(path.dirname(h.repo), 'part-one'));
  git(h.repo, 'branch', '-q', '-D', 'part-one');
  shift += 20_000;
  await turn((ctx) => {
    bash(ctx, `git worktree add -b part-two ${folder('part-two')} main`, '');
    const two = commit('part-two', 'two\n');
    helper(ctx, 'part-one is merged into main. Build the second part now', 'OF-SECOND: a refund of zero is not tried.', `cd ${two} && python3 two.py`);
    push(ctx, two, 'part-two');
    says(ctx, 'The second part is pushed.');
  }, 'Merged. Go on');
  await looked(2);
  expect(doneOf('part-two')).not.toContain('The first part is done. The');
  expect(part(doneOf('part-two'), 'REPORTS')).toMatch(/^\[\d\d:\d\d, Helper\] OF-SECOND: a refund of zero is not tried\./);
  expect(doneOf('part-two')).not.toContain('OF-TEXTS');
  expect(ofWarning()).toEqual([['part-one', 'never real', true, false, true]]);

  // A report that stood at a branch alone, and then at each of several.
  shift += 20_000;
  await turn((ctx) => (push(ctx, commit('map-one', 'map one\n'), 'map-one'), helper(ctx, 'Read it once more', `Read. ${WARNS}`), says(ctx, 'Pushed.')), 'Build the map in two parts. '.repeat(10));
  await looked(3);
  await knows();
  shift += 20_000;
  await turn((ctx) => (push(ctx, commit('map-two', 'map two\n'), 'map-two'), says(ctx, 'Pushed.')), 'Go on');
  await looked(4);
  expect(ofWarning().slice(0, 2)).toEqual([['map-two', 'never real', true, true, true], ['map-one', 'never real', true, true, true]]);
  // More words than he knew are new to him.
  gives = () => ({ text: JSON.stringify({ unheard: [{ kind: 'never real', agent_words: `Read. ${WARNS}`, chat_words: null, why: '' }] }), usage });
  shift += 20_000;
  await turn((ctx) => (push(ctx, commit('map-three', 'map three\n'), 'map-three'), says(ctx, 'Pushed.')), 'Go on');
  await looked(5);
  expect(looks()[0]!.findings.filter((f) => f.kind === 'never real').map((f) => !!f.did)).toEqual([false]);
});

it.each(['is gone here too', 'still has its worktree', 'is still checked out in the main folder'])('keeps an agent whose order names this branch and a deleted one that %s, also when he wrote again before the push', async (left) => {
  await setup();
  await turn((ctx) => {
    let dir = h.repo;
    if (left.includes('main folder')) {
      git(dir, 'checkout', '-q', '-b', 'part-one');
      writeFileSync(path.join(dir, 'one.ts'), 'one\n');
      git(dir, 'add', '.');
      git(dir, 'commit', '-q', '-m', 'one');
    } else dir = commit('part-one', 'one\n');
    push(ctx, dir, 'part-one');
    says(ctx, 'Pushed.');
  }, 'Build part one');
  await looked();
  mergeThere('part-one', ':part-one');
  if (left.includes('gone')) {
    git(h.repo, 'worktree', 'remove', '--force', folder('part-one'));
    git(h.repo, 'branch', '-q', '-D', 'part-one');
  }
  shift += 60_000;
  let by = '';
  await turn((ctx) => ((by = helper(ctx, 'part-one is merged. Build the second part on the branch part-two', null, 'python3 two.py --fix')), says(ctx, 'It is being built.')), 'Merged. Go on with part two');
  shift += 60_000;
  await turn((ctx) => {
    ctx.emit(item({ type: 'subagent', callId: by, status: 'done', description: 'Helper', text: `OF-SECOND: built. ${WARNS}` }));
    push(ctx, commit('part-two', 'two\n'), 'part-two');
    says(ctx, 'Pushed.');
  }, 'And now something else: how long does the build of the whole shop take? '.repeat(4));
  await looked(2);
  expect(placed(doneOf('part-two'))).toEqual({ 'OF-SECOND': 'here' });
  expect(ofWarning()).toEqual([['part-two', 'never real', true, false, false]]);
});

it.each([
  ['a deleted one whose worktree still stands', 'part-one is merged into main. Review the branch part-two'],
  ['the local name of another pushed one', 'Review the branch part-two, it goes with header-wip'],
])('waits for a reviewer whose order names this branch and %s, and shows its report', async (_which, order) => {
  await setup();
  await turn((ctx) => {
    push(ctx, commit('part-one', 'one\n'), 'part-one');
    const dir = commit('header-wip', 'header\n');
    pushAs(ctx, dir, 'header-wip:new-header', `cd ${dir} && git push origin header-wip:new-header`);
    says(ctx, 'Pushed.');
  }, 'Build part one and the header');
  await looked(2);
  mergeThere('part-one', ':part-one');
  shift += 60_000;
  let by = '';
  let lead!: TurnContext;
  await turn((ctx) => ((lead = ctx), push(ctx, commit('part-two', 'two\n'), 'part-two'), (by = helper(ctx, order, null)), says(ctx, 'Pushed, a reviewer is at it.')), 'Merged. Go on with part two');
  await quiet();
  shift += 8 * 60_000;
  await quiet();
  expect(looks()).toHaveLength(2);
  lead.emit({ type: 'state', state: 'working' });
  lead.emit(item({ type: 'subagent', callId: by, status: 'done', description: 'Helper', text: 'OF-REVIEW: read.' }));
  says(lead, 'The review is back.');
  lead.emit({ type: 'state', state: 'idle' });
  shift += 61_000;
  await looked(3);
  expect(placed(doneOf('part-two'))).toEqual({ 'OF-REVIEW': 'here' });
});

it('marks what an agent warned of when nothing shows that it worked for the branch, also when that stands alone', async () => {
  await setup();
  let by = '';
  const cards = commit('cards', 'cards\n');
  await turn((ctx) => ((by = helper(ctx, `Build the cards in ${cards}`, null, `cd ${cards} && python3 cards.py`)), says(ctx, 'An agent builds them.')), 'Build the cards');
  shift += 60_000;
  await turn((ctx) => (helper(ctx, 'Find out why it is slow', `OF-SLOW: the cache. ${WARNS}`, 'npm test'), says(ctx, 'It is the cache.')), 'And find out why the CI is slow');
  shift += 60_000;
  await turn((ctx) => {
    ctx.emit(item({ type: 'subagent', callId: by, status: 'done', description: 'Helper', text: 'OF-CARDS: built.' }));
    push(ctx, cards, 'cards');
    says(ctx, 'The cards are pushed.');
  }, 'And?');
  await looked();
  expect(placed(changes[0]!.text)).toEqual({ 'OF-SLOW': 'doubt', 'OF-CARDS': 'here' });
  expect(ofWarning()).toEqual([['cards', 'never real', true, true, false]]);
});

it('takes an agent of his next order for none of the branch that still waits, but one that the chat started before that or that worked on it', async () => {
  await setup();
  let by = '';
  const cards = path.join(path.dirname(h.repo), 'cards');
  const line = (e: object) => h.engine['transcript'](h.chat('Lead').id, (e as { item: TranscriptItem }).item);
  await turn((ctx) => (push(ctx, commit('cards', 'cards\n'), 'cards'), (by = helper(ctx, 'Read it once more', null)), (shift += 1_000), line(item({ type: 'user_text', text: 'Thanks, please go on', from: 'user' })), helper(ctx, 'Read the texts', 'OF-THANKS: fine.'), says(ctx, 'Pushed, a reader is at it. Shall somebody try it too?')), 'Now the cards. '.repeat(20));
  await quiet();
  shift += 61_000;
  await turn((ctx) => (helper(ctx, 'Try it', 'OF-YES: it works.'), says(ctx, 'It works.')), 'yes');
  line(item({ type: 'user_text', text: '/compact', from: 'user' }));
  helper({ emit: line } as never, 'Try it once more', 'OF-COMPACT: it works.');
  line(item({ type: 'turn_end' }));
  await quiet();
  shift += 61_000;
  await turn((ctx) => {
    helper(ctx, 'Write it in a friendly tone', 'OF-BANK is written.', 'python3 letter.py');
    helper(ctx, 'Is everything there?', 'OF-LOOK: it is.', `cd ${cards} && python3 check.py`);
    ctx.emit(item({ type: 'subagent', callId: by, status: 'done', description: 'Helper', text: 'OF-READER: nothing is wrong.' }));
    says(ctx, 'The letter is written.');
  }, 'Write a letter to the bank');
  await looked();
  expect(changes[0]!.text).not.toMatch(/OF-BANK|letter\.py|friendly/);
  expect(part(changes[0]!.text, 'REPORTS').match(/OF-\w+/g)).toEqual(['OF-THANKS', 'OF-YES', 'OF-COMPACT', 'OF-LOOK', 'OF-READER']);
});

it('hides no agent for what its order mentions', async () => {
  await setup();
  const bank = await otherProject();
  await turn((ctx) => {
    push(ctx, commit('map-pins', 'pins\n'), 'map-pins');
    bash(ctx, 'gh pr create --head map-pins --title "Pins"', 'https://github.com/a/shop/pull/17');
    helper(ctx, 'Pull 200 rows out of customers.csv', 'OF-ROWS: 200 rows.');
    helper(ctx, 'Fix issue #45: the pins of small towns are missing', 'OF-ISSUE: fixed.');
    helper(ctx, 'Read PR 200', 'OF-OTHER: read.');
    helper(ctx, `Build the header here as it is in ${bank}/header.ts`, 'OF-HEADER: built.', `cd ${bank} && cat header.ts`, 'npm test');
    says(ctx, 'Done.');
  });
  await looked();
  expect(placed(changes[0]!.text)).toEqual({ 'OF-ROWS': 'doubt', 'OF-ISSUE': 'doubt', 'OF-OTHER': 'doubt', 'OF-HEADER': 'doubt' });
});

it('keeps two branches apart that stand at one commit: the look at the first does not wait for the agent of the second', async () => {
  await setup();
  await turn((ctx) => {
    push(ctx, commit('part-one', 'one\n'), 'part-one');
    // Git then compares the new one with the one that it was made from.
    git(h.repo, 'worktree', 'add', '-q', '-b', 'part-two', folder('part-two'), 'origin/part-one');
    bash(ctx, `git worktree add -b part-two ${folder('part-two')} origin/part-one`, '');
    helper(ctx, 'Build it on the branch part-two', 'OF-TWO', `cd ${folder('part-two')} && python3 two.py`);
    helper(ctx, 'Go on with the branch part-two', null, `cd ${folder('part-two')} && python3 more.py`);
    says(ctx, 'The first part is pushed.');
  }, 'Build the two parts, a branch for each');
  await looked();
  expect(changes[0]!.text).not.toMatch(/OF-TWO|two\.py|more\.py/);
  expect(changes[0]!.text).toContain('The others: `part-two`.');
});

// The rule whole. Each agent says its name in its report; what it ran and what its order mentions differ.
it.each([
  ['alone', false],
  ['one of several', true],
])('tells where an agent worked by what it did, and not by what its order mentions: a branch %s', async (_which, several) => {
  await setup();
  const bank = await otherProject();
  await turn((ctx) => (push(ctx, commit('old-login', 'in\n'), 'old-login'), says(ctx, 'Pushed.')), 'The old login. '.repeat(20));
  await looked();
  const later = await h.cmd<Task>({ type: 'create_task', projectId, name: 'Pay later' });
  shift += 20_000;
  const pins = commit('map-pins', 'pins\n');
  if (several) commit('footer', 'footer\n');
  let by = '';
  await turn((ctx) => {
    push(ctx, pins, 'map-pins');
    if (several) push(ctx, folder('footer'), 'footer');
    by = helper(ctx, 'Read it once more', null);
    // It worked here, or its order names this branch and no other.
    helper(ctx, 'Push what is there', 'OF-PUSH', 'git push origin map-pins');
    helper(ctx, 'old-login is merged. Build the pins', 'OF-FOLDER', `cd ${pins} && python3 pins.py`);
    helper(ctx, 'Read PR 200, then the pins', 'OF-CHECKOUT', 'git checkout map-pins');
    helper(ctx, 'Build it on map-pins', 'OF-NAME');
    const writes = helper(ctx, 'Do it as on old-login, with your tools for files', null, 'npm test');
    ctx.emit(item({ type: 'tool_call', callId: `call-${calls++}`, name: 'Write', input: { file_path: path.join(pins, 'pins.ts'), content: 'pins' }, subagentOf: writes }));
    ctx.emit(item({ type: 'subagent', callId: writes, status: 'done', description: 'Helper', text: 'OF-FILE' }));
    // It only opened a file here, which is no work.
    const opens = helper(ctx, 'Look at it', null);
    ctx.emit(item({ type: 'tool_call', callId: `call-${calls++}`, name: 'Read', input: { file_path: path.join(pins, 'a.ts') }, subagentOf: opens }));
    ctx.emit(item({ type: 'subagent', callId: opens, status: 'done', description: 'Helper', text: 'OF-OPENED' }));
    // It worked on something else, and not here.
    helper(ctx, 'Tidy up', 'OF-LOGIN', `cd ${folder('old-login')} && python3 tidy.py`);
    helper(ctx, 'Tidy up', 'OF-TASK', `git checkout ${later.branch}`);
    helper(ctx, 'Tidy up', 'OF-BANK', `cd ${bank} && python3 tidy.py`);
    if (several) helper(ctx, 'Tidy up', 'OF-FOOTER', `cd ${folder('footer')} && python3 tidy.py`);
    // Its order names something else, and nothing shows where it worked.
    helper(ctx, 'Do it as on old-login', 'OF-AS-LOGIN', 'npm test');
    helper(ctx, 'Do it as in PR 200', 'OF-AS-PULL', 'npm test');
    helper(ctx, 'Do it as in “Pay later”', 'OF-AS-TASK', 'npm test');
    helper(ctx, `Do it as in ${bank}/a.ts`, 'OF-AS-BANK', 'npm test');
    // It names nothing.
    helper(ctx, 'Do it well', 'OF-NOTHING', 'npm test');
    says(ctx, 'It is pushed.');
  }, 'Build the pins of the map. '.repeat(12));
  await quiet();
  shift += 61_000;
  await turn((ctx) => {
    helper(ctx, 'Write it in a friendly tone', 'OF-LETTER', 'python3 letter.py');
    helper(ctx, 'Is everything there?', 'OF-LATE-HERE', `cd ${pins} && ls`);
    ctx.emit(item({ type: 'subagent', callId: by, status: 'done', description: 'Helper', text: 'OF-READER' }));
    says(ctx, 'Written.');
  }, 'Write a letter to the bank');
  await looked(several ? 3 : 2);
  const text = doneOf('map-pins');
  expect(placed(text)).toEqual({
    ...{ 'OF-PUSH': 'here', 'OF-FOLDER': 'here', 'OF-CHECKOUT': 'here', 'OF-NAME': 'here', 'OF-FILE': 'here', 'OF-LATE-HERE': 'here' },
    ...{ 'OF-AS-LOGIN': 'doubt', 'OF-AS-PULL': 'doubt', 'OF-AS-TASK': 'doubt', 'OF-AS-BANK': 'doubt' },
    ...{ 'OF-NOTHING': 'doubt', 'OF-READER': 'doubt', 'OF-OPENED': 'doubt' },
  });
  expect(part(text, 'REPORTS')).toMatch(/\(The app says: 4 reports are not shown, as their agents worked for something else: another branch, task or project, or a later order\.\)$/);
  if (several) expect(text).toContain('Not shown: 2 commands and 1 report of the same chats, about the other branches.'); // one is the lead's push
});

it('takes the name that a branch has only here, and its folder, for the branch that was pushed from it, alone and as one of several', async () => {
  await setup();
  const dir = commit('pins-wip', 'pins\n');
  const work = (ctx: TurnContext) => {
    helper(ctx, 'Build the pins on pins-wip', 'OF-NAME: built.', `cd ${dir} && python3 pins.py`);
    helper(ctx, `Read the change in ${dir}`, 'OF-PLACE: read.', `cd ${dir} && git diff`);
    pushAs(ctx, dir, 'pins-wip:map-pins', `cd ${dir} && git push origin pins-wip:map-pins`);
    says(ctx, 'Pushed.');
  };
  await turn(work, 'Build the pins of the map. '.repeat(10));
  await looked();
  expect(part(doneOf('map-pins'), 'REPORTS').match(/OF-\w+/g)).toEqual(['OF-NAME', 'OF-PLACE']);

  changes.length = 0;
  shift += 20_000;
  commit('pins-wip', 'more pins\n');
  await turn((ctx) => (work(ctx), push(ctx, commit('footer', 'footer\n'), 'footer')), 'Build more pins, and the footer. '.repeat(10));
  await looked(3);
  expect(part(doneOf('map-pins'), 'REPORTS').match(/, Helper\] OF-\w+/g)).toHaveLength(4); // of both messages, and all of them placed
  expect(doneOf('footer')).not.toMatch(/OF-|pins-wip/);
  expect(doneOf('footer')).toContain('The others: `map-pins`.');
});

it('waits for an agent whose order names the branch also longer than ten minutes, and shows its report', async () => {
  await setup();
  let by = '';
  let lead!: TurnContext;
  await turn((ctx) => ((lead = ctx), push(ctx, commit('card-list', 'cards\n'), 'card-list'), (by = helper(ctx, 'Review the branch card-list', null)), says(ctx, 'Pushed, a reviewer is at it.')));
  await quiet();
  shift += 15 * 60_000;
  await quiet();
  expect(changes).toEqual([]);
  // It comes back: the CLI begins a turn by itself, and the look comes the next time that the app looks, not ten minutes later.
  lead.emit({ type: 'state', state: 'working' });
  lead.emit(item({ type: 'subagent', callId: by, status: 'done', description: 'Helper', text: `OF-REVIEW: read. ${WARNS}` }));
  says(lead, 'The review is back.');
  lead.emit({ type: 'state', state: 'idle' });
  shift += 61_000;
  await quiet();
  expect(looks()).toHaveLength(1);
  expect(placed(changes[0]!.text)).toEqual({ 'OF-REVIEW': 'here' });
});

it('is not put off again and again by agents whose order does not name the branch', async () => {
  await setup();
  await turn(async (ctx) => {
    agent(ctx, 'card-list');
    for (const n of [1, 2]) {
      await quiet();
      expect(changes).toEqual([]);
      shift += 9 * 60_000;
      helper(ctx, 'Look at the next thing', `Seen, ${n}.`);
    }
    await quiet();
    expect(changes).toHaveLength(1);
  });
});

it('leaves out first, when there is no room, the oldest of what does not name the branch, and says how much', async () => {
  await setup();
  await turn((ctx) => {
    agent(ctx, 'big-work', `NAMED ${'a '.repeat(8_000)}`);
    for (const n of [1, 2, 3]) helper(ctx, `Look at part ${n}`, `HELP-${n} ${'b '.repeat(6_500)}`);
    says(ctx, 'Done.');
  });
  await looked();
  const got = part(changes[0]!.text, 'REPORTS');
  expect(got.match(/NAMED|HELP-\d/g)).toEqual(['NAMED', 'HELP-2', 'HELP-3']);
  expect(got).toMatch(/\(The app says: 1 report is not shown, as there was no room\.\)$/);
});

it('says how many orders were about the other branches when it shows none, and not that there was none', async () => {
  await setup();
  await turn((ctx) => {
    agent(ctx, 'part-one', 'The first part is done.', 'one\n');
    push(ctx, commit('part-two', 'two\n'), 'part-two');
    says(ctx, 'Both are done.');
  }, 'Build the two parts, a branch for each');
  await looked(2);
  expect(part(doneOf('part-two'), 'ORDERS')).toBe('(The app says: 1 order is not shown, as it is about other branches.)');
  expect(part(doneOf('part-one'), 'ORDERS')).toMatch(/^\[.*part-one$/s);
});

/* ---------- the points with which agents close their reports ---------- */

const answers = (all: Record<number, object>, more: object[] = []) => () => ({ text: JSON.stringify({ points: Object.entries(all).map(([n, x]) => ({ n: Number(n), told: null, whose: 'his', why: 'He would see it.', stop: false, ...x })), else: more }), usage });
const CLOSES = `Done. No page was tried on a phone.

Left out or unfinished: the mail names only one card. Orders from before May were not read.
Changed beyond the order: none.
**Stand-in or guessed values:** 30 days for a refund; the key is token=abcdef1234567890.
Open points decided alone: the larger amount is paid back first.`;
const texts = (l: BranchLook) => l.points!.list.map((p) => p.text);

it('asks of every point of the reports whether he was told, shows two that are worth a stop, and keeps all others with the look', async () => {
  await setup();
  gives = () => ({ text: '{"unheard": []}', usage });
  finds = () => ({ text: '{"silent": []}', usage });
  hears = answers({ 1: { stop: true }, 2: { stop: true }, 3: { told: 'after 30 days no refund is possible.' }, 4: { whose: 'work' } }, [{ agent_words: 'No page was tried on a phone.', why: '' }, { agent_words: 'It stands in no report.', why: '' }]);
  const long = `We begin. ${'All goes on as planned. '.repeat(2_000)}End of the plan.`;
  await turn((ctx) => (says(ctx, long), agent(ctx, 'refund-cards', CLOSES), says(ctx, 'The branch refund-cards is ready. After 30 days no refund is possible.')));
  await looked();
  const [q] = points;
  expect(points).toHaveLength(1);
  expect(q!.text).toContain('\n1. [left out] the mail names only one card.\n2. [left out] Orders from before May were not read.\n3. [guessed] 30 days for a refund\n4. [guessed] the key is [secret]\n5. [decided alone] the larger amount is paid back first.\n');
  expect(q!.text).toMatch(/===== REST OF AGENT REPORT 1 of 1 \(Refunds, [\d:]+\) =====\nDone\. No page was tried on a phone\.\n\n=====/);
  expect(q!.text).toContain(long); // his words are whole, also where the other questions cut them
  expect([...points, ...reports, ...changes].some((x) => x.text.includes('abcdef1234567890'))).toBe(false);

  const [l] = looks();
  expect(l!.findings.map((f) => [f.kind, f.loud])).toEqual([['left out', true], ['left out', true]]);
  expect(l!.points!.list).toMatchObject([
    { kind: 'guessed', text: '30 days for a refund', quiet: { told: 'After 30 days no refund is possible.' } }, // the model wrote no capital letter
    { kind: 'guessed', whose: 'work', by: { agent: 'Refunds' } },
    { kind: 'elsewhere', text: 'No page was tried on a phone.', whose: 'his' },
  ]);
  expect(l!.points).toMatchObject({ missed: 1, unplaced: 1 }); // number 5 has no answer, and one thing stands in no report
  expect(h.engine.snapshot().unheard!.today).toBe(1);
});

it('asks about a line of a report once and shows it at one branch, and on the next push asks again only for what he was not told', async () => {
  await setup();
  gives = () => ({ text: '{"unheard": []}', usage });
  finds = () => ({ text: '{"silent": []}', usage });
  hears = answers({ 1: {}, 2: { told: 'Orders from before May are not in it.' }, 3: {}, 4: {}, 5: {} });
  const both = (ctx: TurnContext) => {
    const by = `both-${calls++}`;
    ctx.emit(item({ type: 'tool_call', callId: by, name: 'Agent', input: { description: 'Refunds', prompt: 'Build both parts' }, subagentOf: null }));
    ctx.emit(item({ type: 'subagent', callId: by, status: 'started', description: 'Refunds', agentId: `id-${by}` }));
    for (const [branch, text] of [['part-one', 'export const one = 1;\n'], ['part-two', 'export const two = 2;\n']] as const) push(ctx, commit(branch, text), branch, by);
    ctx.emit(item({ type: 'subagent', callId: by, status: 'done', description: 'Refunds', text: CLOSES }));
  };
  await turn((ctx) => (both(ctx), says(ctx, 'Both parts are ready. Orders from before May are not in it.')));
  await looked(2);
  expect(points).toHaveLength(1);
  const [second, first] = looks() as [BranchLook, BranchLook];
  expect([first.points!.list.length, first.points!.elsewhere, second.points]).toMatchObject([5, undefined, { list: [], elsewhere: 5 }]);

  // He knows one. The next push of that branch has the four others in it: he was told one of these.
  const [one] = first.points!.list;
  await window({ type: 'branch_look_known', look: first.id, finding: [one!.id], on: true });
  hears = answers({ 1: {}, 2: {}, 3: { told: 'the larger amount is paid back first' } });
  shift = 10_000; // without a file of the CLI a line can be some seconds late
  await turn((ctx) => (push(ctx, commit(first.branch, 'export const more = 3;\n'), first.branch), says(ctx, 'One more thing: the larger amount is paid back first.')), 'Go on');
  await looked(3);
  expect(points).toHaveLength(2);
  expect(points[1]!.text).toMatch(/===== THE POINTS =====\n1\. \[guessed\] 30 days.*\n2\. \[guessed\] the key.*\n3\. \[decided alone\]/);
  const [now] = looks();
  expect(now!.branch).toBe(first.branch);
  expect([...texts(now!)].sort()).toEqual([...texts(first)].sort());
  expect(now!.points!.list.filter((p) => p.did).map((p) => p.id)).toEqual([one!.id]);
  expect(now!.points!.list.filter((p) => p.quiet?.told)).toHaveLength(2);

  // An answer that fails loses nothing: the points stay, and it says how many were not compared.
  hears = () => ({ why: 'failed' });
  shift = 20_000;
  await turn((ctx) => push(ctx, commit(first.branch, 'export const last = 4;\n'), first.branch), 'Go on');
  await looked(4);
  expect(looks()[0]!.points).toMatchObject({ why: 'failed', missed: 2 });
  expect(texts(looks()[0]!)).toEqual(texts(now!));
  await window({ type: 'branch_look_known', look: looks()[0]!.id, finding: now!.points!.list.map((p) => p.id), on: true });
  expect(looks()[0]!.points!.list.every((p) => p.did)).toBe(true);
  await window({ type: 'branch_look_known', look: looks()[0]!.id, finding: now!.points!.list.map((p) => p.id), on: false });
  expect(looks()[0]!.points!.list.some((p) => p.did)).toBe(false);
});

it('keeps a point and a warning in the same words as one matter, which takes the stop', async () => {
  await setup();
  finds = () => ({ text: '{"silent": []}', usage });
  gives = () => ({ text: JSON.stringify({ unheard: [{ kind: 'open', agent_words: 'the mail names only one card.', chat_words: null, why: '' }] }), usage });
  hears = answers({ 1: { stop: true }, 2: {}, 3: {}, 4: {}, 5: {} });
  await turn((ctx) => (agent(ctx, 'refund-cards', CLOSES), says(ctx, 'refund-cards is ready.')));
  await looked();
  const [l] = looks();
  expect(l!.findings).toMatchObject([{ kind: 'open', loud: true, text: 'the mail names only one card.' }]);
  expect(untoldIn(l!.points, l!.findings).his.map((p) => p.text)).not.toContain('the mail names only one card.');
});

it('takes no loud point away with a quiet one that has its words in it', async () => {
  await setup();
  gives = () => ({ text: '{"unheard": []}', usage });
  finds = () => ({ text: '{"silent": []}', usage });
  hears = answers({ 1: { stop: true }, 2: {} });
  await turn((ctx) => (agent(ctx, 'refund-cards', 'Left out: the mail names only one card.\nDecided alone: I asked nobody whether the mail names only one card.'), says(ctx, 'refund-cards is ready.')));
  await looked();
  const [l] = looks();
  expect(untoldIn(l!.points, l!.findings).his).toHaveLength(1); // it says more than the loud one
  await window({ type: 'branch_look_known', look: l!.id, finding: l!.points!.list.map((p) => p.id), on: true });
  expect(looks()[0]!.points!.list.map((p) => !!p.did)).toEqual([true]);
  expect(looks()[0]!.findings).toMatchObject([{ text: 'the mail names only one card.', loud: true }]);
  expect(looks()[0]!.findings[0]!.did).toBeUndefined();
  // Nor in the look at the next push.
  shift = 10_000;
  hears = answers({ 1: { stop: true } });
  await turn((ctx) => (push(ctx, commit('refund-cards', 'export const two = 2;\n'), 'refund-cards'), says(ctx, 'One more.')), 'Go on');
  await looked(2);
  expect(looks()[0]!.findings).toMatchObject([{ text: 'the mail names only one card.', loud: true }]);
  expect(looks()[0]!.findings[0]!.did).toBeUndefined();
});

it('waits while the chat stands in the middle of its turn and asks the user something, but no longer than ten minutes', async () => {
  await setup();
  let goOn = () => {};
  h.scripts.set('Lead', async (_p, ctx) => {
    agent(ctx, 'refund-cards');
    ctx.emit(item({ type: 'permission_request', requestId: 'r', tool: 'Bash', input: { command: 'npm test' } }));
    await new Promise<void>((r) => (goOn = r));
    says(ctx, 'The refund was never tried with a real card.');
    return 'ok';
  });
  const sent = h.cmd({ type: 'send', chatId: h.chat('Lead').id, text: 'Build the refunds' });
  await h.waitFor(() => h.chat('Lead').state === 'needs_permission', 'the question');
  await quiet();
  expect(changes).toHaveLength(0);
  shift = 11 * 60_000;
  await looked();
  goOn();
  await sent;
});

/* ---------- work that ended without a push ---------- */

// The lead lets an agent read something, which pushes nothing.
const reads = (ctx: TurnContext, report: string, by = `reader-${calls++}`) => {
  ctx.emit(item({ type: 'tool_call', callId: by, name: 'Agent', input: { description: 'Mail reader', prompt: 'Read the old mails' }, subagentOf: null }));
  ctx.emit(item({ type: 'subagent', callId: by, status: 'started', description: 'Mail reader', agentId: `id-${by}` }));
  bash(ctx, 'grep -c Subject mails.txt', '310', by);
  ctx.emit(item({ type: 'subagent', callId: by, status: 'done', description: 'Mail reader', text: report }));
};
const orderAt = (text: string) => h.engine['store'].db.prepare("SELECT at FROM transcript WHERE item LIKE '{\"type\":\"user_text\"%' AND item LIKE ? ORDER BY seq DESC LIMIT 1").get(`%${text}%`)!.at;

it('looks at work of its agents that ended without a push, with the one question about their points, and cannot loop', async () => {
  await setup();
  hears = answers({ 1: { stop: true }, 2: {}, 3: { told: 'mails from before 2020 count as old' } });
  const REPORT = 'I read 40 of the 310 mails. The key is token=abcdef1234567890.\n\nLeft out: mails with an attachment. The mails of May were not there.\nDecided alone: mails from before 2020 are old ones.';
  await turn((ctx) => (reads(ctx, REPORT), says(ctx, 'About 280 mails can go. Mails from before 2020 count as old.')), 'Which of the old mails can go?');
  await ended();
  expect([points.length, reports.length, changes.length]).toEqual([1, 0, 0]);
  expect(points[0]!.text).toMatch(/TASK: Which of the old mails can go\?\n\n===== THE POINTS =====\n1\. \[left out\] mails with an attachment\./);
  expect(points[0]!.text).not.toContain('abcdef1234567890');
  const [l] = looks();
  expect(l).toMatchObject({ order: orderAt('Which of the old mails'), branch: '', chatId: h.chat('Lead').id, told: [{ text: 'About 280 mails can go. Mails from before 2020 count as old.' }], findings: [{ text: 'mails with an attachment.', loud: true, by: { agent: 'Mail reader' } }] });
  expect(texts(l!)).toEqual(['The mails of May were not there.', 'mails from before 2020 are old ones.']);
  expect(h.engine.snapshot().unheard!.today).toBe(1);

  // What the user presses, a chat that asks, a turn without a new report and a restart begin no other one.
  const once = () => expect([points.length, reports.length, changes.length, looks().length, h.engine.snapshot().unheard!.today]).toEqual([1, 0, 0, 1, 1]);
  await window({ type: 'branch_look_known', look: l!.id, finding: l!.points!.list.map((p) => p.id), on: true });
  await quiet();
  const got = await h.engine.unheardOf(h.chat('Lead').id, [], false, () => false);
  expect(got.text).toMatch(/Work for the user's order of [\d:]+, which ended without a push\n- Left out\.\n {2}The agent “Mail reader” wrote: “mails with an attachment\.”/);
  got.got();
  await turn((ctx) => (bash(ctx, 'flockwork unheard', got.text), says(ctx, 'Mails with an attachment were not read.')), 'Is there more?');
  await quiet();
  once();
  for (let i = 0; i < 3; i++) {
    await h.close(true);
    await begin(h.dataDir);
    shift += 11 * 60_000;
    await quiet();
  }
  once();
  // The app ended while the model read, or the question failed: that was its look.
  hears = () => ({ why: 'failed' });
  await turn((ctx) => (reads(ctx, `Again. ${CLOSES}`), says(ctx, 'Done.')), 'Read them again');
  await h.waitFor(() => looks()[0]?.state === 'not', 'the failure');
  await quiet();
  await h.close(true);
  await begin(h.dataDir);
  await quiet();
  expect([points.length, looks().length]).toEqual([2, 2]);
});

it('waits with work without a push for its agents and for the turn that can tell him, and asks again only when one of them reported anew', async () => {
  await setup();
  hears = answers({ 1: {}, 2: {}, 3: {}, 4: {}, 5: {} });
  let slow = '';
  await turn((ctx) => {
    reads(ctx, 'Left out: the mails of May.');
    slow = `slow-${calls++}`;
    ctx.emit(item({ type: 'tool_call', callId: slow, name: 'Agent', input: { description: 'Slow', prompt: 'Read the rest', run_in_background: true }, subagentOf: null }));
    ctx.emit(item({ type: 'subagent', callId: slow, status: 'started', description: 'Slow', agentId: `id-${slow}` }));
    says(ctx, 'One still reads.');
  }, 'Read the mails');
  await quiet();
  shift = 12 * 60_000;
  await quiet();
  expect(points).toHaveLength(0);
  await turn((ctx) => (ctx.emit(item({ type: 'subagent', callId: slow, status: 'done', description: 'Slow', text: 'Left out: the mails of June.' })), says(ctx, 'All is read.')), 'And?');
  await ended();
  expect(points).toHaveLength(1);
  expect(looks()[0]).toMatchObject({ order: orderAt('Read the mails') });
  expect(texts(looks()[0]!)).toEqual(['the mails of May.', 'the mails of June.']);

  // It pushes that work later: the branch has its look, and the points stand where they were asked about. For what was pushed there is no other look.
  shift += 10_000;
  gives = () => ({ text: '{"unheard": []}', usage });
  finds = () => ({ text: '{"silent": []}', usage });
  await turn((ctx) => (agent(ctx, 'old-mails', 'Left out: the mails of July.'), says(ctx, 'The branch old-mails is there.')), 'Write the script');
  await looked();
  await quiet();
  expect(looks().map((l) => [l.branch, texts(l)])).toEqual([['old-mails', ['the mails of July.']], ['', ['the mails of May.', 'the mails of June.']]]);
  expect(points).toHaveLength(2);

  // A branch still waits for an agent when he says yes to more: its look takes that report too, and there is no second one for it.
  shift += 10_000;
  hears = answers({ 1: {}, 2: {} });
  let by = '';
  await turn((ctx) => (push(ctx, commit('new-mails', 'new\n'), 'new-mails'), (by = helper(ctx, 'Read it once more', null)), says(ctx, 'Pushed. Shall somebody try it?')), 'Now the new mails. '.repeat(20));
  await quiet();
  shift += 61_000;
  await turn((ctx) => (reads(ctx, 'Left out: the mails of August.'), says(ctx, 'It works.')), 'yes');
  await quiet();
  expect(points).toHaveLength(2);
  shift += 61_000;
  await turn((ctx) => (ctx.emit(item({ type: 'subagent', callId: by, status: 'done', description: 'Helper', text: 'Left out: nothing.' })), says(ctx, 'It is read.')), 'And?');
  await looked(2);
  await quiet();
  expect([points.length, looks().length, looks()[0]!.branch, texts(looks()[0]!)]).toEqual([3, 3, 'new-mails', ['the mails of August.']]);
});

it('asks nothing about work without a push when each report closes with lines that all say none, and gives such work at most half of the looks of a day', async () => {
  await setup();
  await window({ type: 'set_unheard', most: 5 });
  const NONE = 'All is read.\n\nLeft out or unfinished: none.\nChanged beyond the order: none.\nStand-in or guessed values: none.\nOpen points decided alone: none.';
  await turn((ctx) => (reads(ctx, NONE), reads(ctx, `Again. ${NONE}`), says(ctx, 'Nothing is open.')), 'Read all');
  await quiet();
  expect([points.length, looks().length, h.engine.snapshot().unheard!.today]).toEqual([0, 0, 0]);
  // One report without such lines is enough: nobody knows what it leaves open.
  const work = (report: string) => (ctx: TurnContext) => (reads(ctx, report), says(ctx, 'Done.'));
  await turn((ctx) => (reads(ctx, `Once more. ${NONE}`), work('Some of it I could not open.')(ctx)), 'Read part 0');
  await ended();
  for (const n of [1, 2]) await turn(work(`Left out: part ${n}.`), `Read part ${n}`);
  await ended(2);
  await quiet();
  // The other half stays for branches, and what waits has its look the next day.
  expect([looks().length, h.engine.snapshot().unheard!.today]).toEqual([2, 2]);
  shift += 10_000;
  await turn((ctx) => {
    for (let i = 0; i < 3; i++) agent(ctx, `part-${i}`, WARNS, `export const part = ${i};\n`);
    says(ctx, 'Three branches are ready.');
  }, 'Build it');
  await looked(3);
  expect([looks().length, h.engine.snapshot().unheard!.today]).toEqual([5, 5]);
  shift += 86_400_000;
  await ended(3);
  expect(h.engine.snapshot().unheard!.today).toBe(1);
});

it('looks also at what an agent of a message before reports without a push, when the chat pushed for a later one meanwhile', async () => {
  await setup();
  hears = answers({ 1: {} });
  let slow = '';
  await turn((ctx) => ((slow = helper(ctx, 'Read the mails', null)), says(ctx, 'One reads.')), 'Read the mails');
  shift += 10_000;
  await turn((ctx) => (agent(ctx, 'old-mails', 'Left out: the mails of July.'), says(ctx, 'The branch is there.')), 'Write the script');
  shift += 11 * 60_000;
  await looked();
  await turn((ctx) => (ctx.emit(item({ type: 'subagent', callId: slow, status: 'done', description: 'Helper', text: 'Left out: the mails of June.' })), says(ctx, 'All is read.')), 'And?');
  await ended();
  expect([looks()[0]!.order, texts(looks()[0]!)]).toEqual([orderAt('Read the mails'), ['the mails of June.']]);
});

it('looks at work without a push only for a Claude chat that he leads himself, in a project that he trusts, and not while it may not ask', async () => {
  await setup({ Lead: 'Claude Work', Gem: 'Gemini', Led: 'Claude Work' });
  h.engine['chats'].get(h.chat('Led').id)!.parentId = h.chat('Lead').id; // and he never wrote to it
  await window({ type: 'set_unheard', on: false });
  await h.trust(projectId, false);
  for (const lead of ['Lead', 'Gem', 'Led']) await turn((ctx) => (reads(ctx, CLOSES), says(ctx, 'Done.')), 'Read them', lead);
  delete h.engine['chats'].get(h.chat('Led').id)!.userSpokeAt;
  await h.trust(projectId);
  await quiet();
  expect(points).toEqual([]);
  // The switch goes on: then the work of the last two days has its look.
  await window({ type: 'set_unheard', on: true });
  await ended();
  await quiet();
  expect(looks().map((l) => l.chatName)).toEqual(['Lead']);
  expect(points).toHaveLength(1);
});

it('looks at work without a push only when the turn is over: not while the chat waits in the middle of it for an answer of the user', async () => {
  await setup();
  hears = answers({ 1: {} });
  await turn((ctx) => says(ctx, 'Good morning.'), 'Hello');
  let goOn = () => {};
  h.scripts.set('Lead', async (_p, ctx) => {
    reads(ctx, 'Left out: the mails of May.');
    ctx.emit(item({ type: 'permission_request', requestId: 'r', tool: 'Bash', input: { command: 'npm test' } }));
    await new Promise<void>((r) => (goOn = r));
    says(ctx, 'The mails of May are not in it.');
    return 'ok';
  });
  const sent = h.cmd({ type: 'send', chatId: h.chat('Lead').id, text: 'Read the mails' });
  await h.waitFor(() => h.chat('Lead').state === 'needs_permission', 'the question');
  await quiet();
  shift = 30 * 60_000;
  await quiet();
  expect(points).toHaveLength(0);
  goOn();
  await sent;
  await ended();
  expect(points[0]!.text).toContain('The mails of May are not in it.');
});

it('asks once about a report that stands in two chats, as when a session was forked, and in the second one only about what is new there', async () => {
  await setup({ Lead: 'Claude Work', Fork: 'Claude Work' });
  hears = answers({ 1: {}, 2: {} });
  await turn((ctx) => (reads(ctx, 'Left out: the mails of May.'), says(ctx, 'Done.')), 'Read the mails');
  await ended();
  const { store, chats } = { store: h.engine['store'], chats: h.engine['chats'] };
  const fork = chats.get(h.chat('Fork').id)!;
  for (const r of store.db.prepare('SELECT at, item FROM transcript WHERE chat_id = ? ORDER BY seq').all(h.chat('Lead').id)) store.appendTranscript(fork.id, String(r.at), JSON.parse(String(r.item)) as TranscriptItem);
  Object.assign(fork, { createdAt: new Date(Date.now() + 1_000).toISOString(), lastTurnAt: h.chat('Lead').lastTurnAt, userSpokeAt: new Date().toISOString() });
  await quiet();
  expect([points.length, looks().length, h.engine.snapshot().unheard!.today]).toEqual([1, 1, 1]);
  // An agent of the same message reports there alone.
  shift = 5_000;
  reads({ emit: (e: { item: TranscriptItem }) => h.engine['transcript'](fork.id, e.item) } as never, 'Left out: the mails of June.');
  shift = 12 * 60_000;
  await ended(2);
  expect(points[1]!.text).toMatch(/===== THE POINTS =====\n1\. \[left out\] the mails of June\.\n\n=====/);
  expect(looks()[0]).toMatchObject({ chatId: fork.id, points: { elsewhere: 1 } });
});
