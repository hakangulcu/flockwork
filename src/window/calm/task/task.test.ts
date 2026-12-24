import { expect, it, vi } from 'vitest';
import type { Chat, MergeState, Task, TrailStep, TrailSummary } from '../../../shared/protocol';
import { cameOf, claimOf, leadOf, takerOf, testsOf, wayOf } from './words';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MergeBox } from '../../components/MergeBox';
import { makeDemo } from '../../demo/data';
import { Model, clock, resetTime } from '../../model';
import { initialState, reduce } from '../../state/reducer';
import { End, type EndProps } from './End';
import type { Merging } from './useMerge';
import { commentOn, picked, rowsOf } from './comments';
import { setDraft } from '../../state/drafts';

const merging = vi.hoisted(() => ({ m: null, error: '', doing: null, cancelling: false, changed: false }) as unknown as Merging);
vi.mock('./useMerge', async (real) => ({ ...(await real<typeof import('./useMerge')>()), useMerge: () => merging }));

const at = '2026-12-22T10:00:00Z';
const summary: TrailSummary = { checks: [], files: [], changed: { files: 0, added: 0, removed: 0 }, problems: [], counts: { open: 0, maybe: 0, settled: 0 }, decisions: [] };
type Check = TrailSummary['checks'][number];
const check = (x: Partial<Check> = {}): Check => ({ kind: 'test', name: '', text: 'npm test', chatId: 'c', by: 'c', at, end: 'passed', after: { files: 0, commands: 0 }, step: 's', ...x });
const says = (checks: Check[], more: Partial<TrailSummary> = {}) => testsOf({ ...summary, ...more, checks });

it('says beside the merge that the tests passed only when all of them did and nothing speaks against it', () => {
  expect(says([check()])).toEqual({ text: 'Tests passed', is: 'good', step: 's' });
  // For a pull request, which others read: no folder of this Mac, and nothing without the tick.
  expect([check({ folder: '/Users/demo/code/shop' }), check({ folder: 'web' }), check({ end: 'unknown' })].map((c) => claimOf(says([c])))).toEqual(['Tests passed.', 'Tests passed in web.', '']);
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
  const m: MergeState = { way: 'push', branch: 'task/b', base: 'origin/task/a', at: { head: 'h', base: '' }, step: 'ready', commits: 2, behind: false, conflicts: [], unfinished: false, blocker: null, link: null, running: null, waitsFor: [], looked: [] };
  merging.m = m;
  const run = async () => {};
  const end = { model: { app: { tasks: [t], chats: [] }, project() {} }, run, t, merging, pulling: {}, finishing: {}, summary: null } as unknown as EndProps;
  for (const box of [createElement(End, end), createElement(MergeBox, { model: end.model, t, coder: undefined, run, same: [], onChat: () => {} })]) {
    const html = renderToStaticMarkup(box);
    expect(html).toContain('task/a is gone on origin; it may have been merged.');
    expect(html).toContain('Push branch');
    expect(html).not.toContain('Reading what it changes'); // there is no base to compare with
  }
});

it('shows no button while another chat is at it, says who and what he can do, and then what came of it', () => {
  const now = Date.parse(at) + 20 * 60_000;
  const state = makeDemo(now).events.reduce(reduce, initialState);
  const [a, b, c] = state.app!.chats.filter((x) => !x.found && !x.removedAt && !x.openElsewhere).map((x, i) => ({ ...x, name: ['Reviewer', 'Boss', 'Planner'][i] ?? x.name, state: 'working' as Chat['state'], quietSince: null, screenWaits: null, asksTrust: undefined, agents: [], step: { text: 'Running npm test', since: at } })) as Chat[] as [Chat, Chat, Chat];
  const t = { id: 't', status: 'open', worktreePath: '/wt', branch: 'task/b', baseBranch: 'main', coderChatId: 'coder', log: [] } as unknown as Task;
  const base: MergeState = { way: 'merge', branch: 'task/b', base: 'main', at: { head: 'h', base: 'b' }, step: 'waits', commits: 2, behind: false, conflicts: [], unfinished: false, blocker: null, link: null, running: null, waitsFor: [], looked: [] };
  const asked = { chatId: a.id, is: 'asked' as const, at, text: 'Check the fix' };
  const run = async () => {};
  // Both panels, as text; of the foot alone, whose field to send it back stays.
  const words = (html: string) => html.replaceAll('&#x27;', "'").replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const drawn = (m: Partial<MergeState>, reviewer: Partial<Chat> = {}, task: Partial<Task> = {}) => {
    merging.m = { ...base, ...m };
    const model = new Model({ ...state.app!, tasks: [t], chats: [{ ...a, ...reviewer }, b, c] }, {}, new Set(), now, state.answered);
    const end = renderToStaticMarkup(createElement(End, { model, run, t: { ...t, ...task }, lead: b, merging, pulling: { mine: true, pull: { repo: 'me/app', number: 7 } }, finishing: {}, summary: null, onChat: () => {} } as unknown as EndProps));
    const box = renderToStaticMarkup(createElement(MergeBox, { model, t: { ...t, ...task }, coder: undefined, run, same: [], onChat: () => {} }));
    return [words(end), words(box), end] as const;
  };
  const one = drawn({ waitsFor: [asked] });
  for (const text of one.slice(0, 2)) {
    expect(text).toContain('1 chat still works on this');
    expect(text).toContain(`Reviewer was asked at ${clock(at)} Open the chat`);
    expect(text).toContain('The merge button comes back by itself when it is done.');
    expect(text).not.toMatch(/Merge into|Ready to/);
  }
  expect(one[0]).toContain('Check the fix');
  const push = drawn({ way: 'push', conflicts: ['a.ts'], waitsFor: [asked, { ...asked, chatId: b.id, is: 'reads', of: 'coder' }, { ...asked, chatId: c.id, is: 'works' }] });
  for (const text of push.slice(0, 2)) {
    expect(text).toContain('3 chats still work on this');
    expect(text).toContain("Boss reads the implementer's answer");
    expect(text).toContain('and 1 more');
    expect(text).toContain('The push button comes back by itself when they are done.');
    expect(text).not.toMatch(/Push branch|resolve it/);
  }
  expect(drawn({ waitsFor: [asked] }, { quietSince: new Date(now - 12 * 60_000).toISOString() })[0]).toContain('Silent for 12 min. If it hangs, open it and press Stop: then you can merge.');
  expect(drawn({ waitsFor: [asked] }, { state: 'asked_you', words: { asks: { text: 'Which price?', at } } as Chat['words'] })[0]).toMatch(/Reviewer waits for you Open the chat Which price\?/);
  // Told by the engine before git was asked again.
  for (const text of drawn({ step: 'ready' }, {}, { waitsFor: [a.id] }).slice(0, 2)) expect(text).not.toContain('Merge into');

  for (const [is, says] of [['answered', `Reviewer answered at ${clock(at)}`], ['stopped', 'Reviewer stopped before it answered'], ['failed', 'Reviewer failed before it answered'], ['limit', `Reviewer is at its limit until ${resetTime(at, now).replace('at ', '')} and has not answered`]] as const) {
    for (const text of drawn({ step: 'ready', looked: [{ ...asked, is, text: 'All cases hold.' }] }, { state: 'account_limit', limitResetsAt: at, limitGuess: undefined }).slice(0, 2)) {
      expect(text).toContain('Ready to merge');
      expect(text).toContain(says);
      expect(text).toContain('Merge into main');
    }
  }
  expect(one[2]).toContain('Not right yet?');
  // While he has comments that are not sent, sending them is the first thing to do, and Merge stands there all the same.
  const button = (html: string, text: string) => html.match(/<button.*?<\/button>/g)?.find((x) => x.includes(text)) ?? '';
  const ready = () => drawn({ step: 'ready' })[2];
  expect(button(ready(), 'Merge into main')).toContain('filled');
  const rows = rowsOf({ path: 'a.ts', created: false, truncated: false, hunks: [{ oldStart: 1, newStart: 1, lines: ['+a'] }] });
  setDraft('task:comments:t', [{ ...commentOn(rows, picked(rows, 0, 0), { path: 'a.ts', from: null }, { head: 'h', base: 'b' }), id: '1', text: 'Why?' }]);
  expect(button(ready(), 'Merge into main')).toMatch(/^(?!.*(filled| disabled=))./);
  expect(button(ready(), 'Send 1 comment to Boss')).toMatch(/^(?=.*filled)(?!.* disabled=)/);
  const pushed = drawn({ step: 'pushed', way: 'push', link: 'x' })[2];
  expect(button(pushed, 'Open on GitHub')).toMatch(/^(?!.*(filled| disabled=))./);
  expect(button(pushed, 'Send 1 comment to Boss')).toMatch(/^(?=.*filled)(?!.* disabled=)/);
  setDraft('task:comments:t', null);
  expect(button(drawn({ step: 'pushed', way: 'push', link: 'x' })[2], 'Open on GitHub')).toContain('filled');
  expect(drawn({ step: 'landed' })[2]).toContain('More to change?');
});
