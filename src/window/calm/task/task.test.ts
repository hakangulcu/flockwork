import { expect, it, vi } from 'vitest';
import type { Chat, MergeState, Task, TrailStep, TrailSummary } from '../../../shared/protocol';
import { cameOf, leadOf, takerOf, testsOf, wayOf } from './words';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MergeBox } from '../../components/MergeBox';
import { End, type EndProps } from './End';
import type { Merging } from './useMerge';

const merging = vi.hoisted(() => ({ m: null, error: '', doing: null, cancelling: false, changed: false }) as unknown as Merging);
vi.mock('./useMerge', async (real) => ({ ...(await real<typeof import('./useMerge')>()), useMerge: () => merging }));

const at = '2026-12-22T10:00:00Z';
const summary: TrailSummary = { checks: [], files: [], changed: { files: 0, added: 0, removed: 0 }, problems: [], counts: { open: 0, maybe: 0, settled: 0 }, decisions: [] };
type Check = TrailSummary['checks'][number];
const check = (x: Partial<Check> = {}): Check => ({ kind: 'test', name: '', text: 'npm test', chatId: 'c', by: 'c', at, end: 'passed', after: { files: 0, commands: 0 }, step: 's', ...x });
const says = (checks: Check[], more: Partial<TrailSummary> = {}) => testsOf({ ...summary, ...more, checks });

it('says beside the merge that the tests passed only when all of them did and nothing speaks against it', () => {
  expect(says([check()])).toEqual({ text: 'Tests passed', is: 'good', step: 's' });
  expect(says([check({ after: { files: 1, commands: 0 } })])).toMatchObject({ text: 'Tests passed, but 1 file changed after it', is: 'open' });
  expect(says([check()], { partial: true })).toMatchObject({ text: 'Tests passed, but not all of the work was read', is: 'open' });
  expect(says([check({ name: 'src/a.test.ts' })])).toMatchObject({ text: 'src/a.test.ts passed, but no run of all tests was seen', is: 'open' });
  expect(says([check({ end: 'unknown' })])).toMatchObject({ is: 'unknown' });
  expect(says([])).toEqual({ text: 'No test was run', is: 'open' });
  // What failed counts more than what passed elsewhere, unless all tests of its folder passed later.
  const part = check({ name: 'src/a.test.ts', end: 'failed', step: 'a' });
  expect(says([check(), part])).toMatchObject({ is: 'bad', step: 'a' });
  expect(says([check(), part, { ...part, step: 'b' }]).text).toBe('src/a.test.ts failed, and 1 more failed');
  expect(says([check(), { ...part, covered: true }])).toMatchObject({ is: 'good' });
  expect(says([check(), check({ kind: 'build', end: 'failed', step: 'b' })])).toMatchObject({ text: 'Build failed', is: 'bad', step: 'b' });
  expect(says([check(), check({ folder: 'web', end: 'unknown' })])).toMatchObject({ is: 'unknown' });
});

it('tells what happened on the way by time: agents called together are one line, and work that went well is none', () => {
  const step = (id: string, min: number, x: Partial<TrailStep>): TrailStep => ({ id, parentId: 'root', kind: 'command', chatId: 'c', by: 'c', text: id, state: 'done', at: `2026-12-22T10:${10 + min}:00Z`, ms: null, ...x });
  const steps = [step('commit', 9, { kind: 'commit' }), step('root', 0, { parentId: null, kind: 'order', by: 'user' }), step('a1', 1, { kind: 'agent' }), step('a2', 2, { kind: 'agent' }), step('edit', 3, { kind: 'file' }), step('asked', 4, { kind: 'question', state: 'waiting' }), step('a3', 5, { kind: 'agent' }), step('went well', 6, {}), step('broke', 7, { state: 'failed' }), step('never', 8, { kind: 'order', at: '' })];
  const lines = wayOf({ steps, summary: { ...summary, problems: [{ kind: 'command', text: 'broke', chatId: 'c', at, step: 'broke' }] } });
  expect(lines.map((l) => [l.key, l.agents.length, l.is])).toEqual([['root', 0, undefined], ['a1', 2, undefined], ['asked', 0, 'waits'], ['a3', 1, undefined], ['broke', 0, 'bad'], ['commit', 0, undefined]]);
});

it('shows the words of the coder alone when the lead only says that it is ready', () => {
  const his = 'A refund now goes back over all cards of an order.';
  expect(cameOf('It is ready for you.', his)).toEqual({ lead: '', coder: his });
  expect(cameOf('**Done.**', his)).toEqual({ lead: '', coder: his });
  expect(cameOf('It is ready, but two tests fail.', his)).toEqual({ lead: 'It is ready, but two tests fail.', coder: his });
  expect(cameOf('It is ready for you.', '')).toEqual({ lead: 'It is ready for you.', coder: '' });
});

it('sends a task back only to a chat that takes the words as an order, not as the answer to its question', () => {
  const c = { id: 'c', name: 'Coder' } as Chat;
  const none = { open: [], asks: [] };
  expect(takerOf(c, none).to).toBe(c);
  expect(takerOf(c, { open: [], asks: [{ requestId: 'q', questions: [], raw: null }] } as never).to).toBeNull();
  expect(takerOf({ ...c, openElsewhere: true }, none).to).toBeNull();
});

it('takes the same chat for the lead whatever its chats do now, so that a sentence does not change its reader', () => {
  const c = (id: string, createdAt: string, x: Partial<Chat> = {}) => ({ id, createdAt, parentId: null, closedAt: null, ...x }) as Chat;
  const [planner, reviewer, coder] = [c('planner', '2026-12-22T09:00:00Z'), c('reviewer', '2026-12-22T10:00:00Z'), c('coder', '2026-12-22T08:00:00Z', { parentId: 'planner' })];
  expect(leadOf([planner, reviewer, coder])).toBe(planner);
  expect(leadOf([reviewer, coder, planner])).toBe(planner); // sorted by who needs him most
  expect(leadOf([reviewer, coder, { ...planner, closedAt: '2026-12-22T11:00:00Z' }])).toBe(reviewer);
});

it('offers the push of a task whose base is gone on the remote, and says so', () => {
  const t = { id: 't', status: 'open', worktreePath: '/wt', branch: 'task/b', baseBranch: 'task/a', log: [] } as unknown as Task;
  const m: MergeState = { way: 'push', branch: 'task/b', base: 'origin/task/a', at: { head: 'h', base: '' }, step: 'ready', commits: 2, behind: false, conflicts: [], unfinished: false, blocker: null, link: null, running: null };
  merging.m = m;
  const run = async () => {};
  const end = { model: { app: { tasks: [t], chats: [] } }, run, t, merging, finishing: {}, summary: null } as unknown as EndProps;
  for (const box of [createElement(End, end), createElement(MergeBox, { t, coder: undefined, run, same: [] })]) {
    const html = renderToStaticMarkup(box);
    expect(html).toContain('task/a is gone on origin; it may have been merged.');
    expect(html).toContain('Push branch');
    expect(html).not.toContain('Reading what it changes'); // there is no base to compare with
  }
});
