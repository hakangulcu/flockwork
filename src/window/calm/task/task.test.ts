import { describe, expect, it, vi } from 'vitest';
import type { Chat, MergeState, Message, Task, TaskPair, Trail, TrailOf, TrailStep, TrailSummary, TranscriptItem } from '../../../shared/protocol';
import { cameOf, claimOf, leadOf, takerOf, testsOf, wayOf } from './words';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MergeBox } from '../../components/MergeBox';
import { makeDemo } from '../../demo/data';
import { demoTrail } from '../../demo/trail';
import { Model, clock, resetTime } from '../../model';
import { initialState, reduce, type ClientState } from '../../state/reducer';
import type { SideProps } from '../../side/parts';
import { End, type EndProps } from './End';
import { TaskSide } from './TaskSide';
import type { Merging } from './useMerge';
import { commentOn, picked, rowsOf } from './comments';
import { setDraft } from '../../state/drafts';
import { onlyChecks } from '../../verdict';

const merging = vi.hoisted(() => ({ m: null, error: '', doing: null, cancelling: false, changed: false }) as unknown as Merging);
vi.mock('./useMerge', async (real) => ({ ...(await real<typeof import('./useMerge')>()), useMerge: () => merging }));
// The trail and each step in full, made at once from the lines in `read`: a page that is only drawn asks nobody.
const read = vi.hoisted(() => ({}) as { state: ClientState });
vi.mock('../../components/Trail', async (real) => ({ ...(await real<typeof import('../../components/Trail')>()), useTrail: (_: unknown, of: TrailOf) => ({ trail: demoTrail(read.state, of, {}), error: '', now: 0 }) }));
vi.mock('./Proof', async (real) => ({
  ...(await real<typeof import('./Proof')>()),
  useDetail: (_: unknown, of: TrailOf, trail: Trail | null, step?: string) => {
    const rows = trail?.steps.find((x) => x.id === step)?.rows;
    return { got: rows ? demoTrail(read.state, of, { rows }) : null, error: '' };
  },
}));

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
  expect(says([])).toEqual({ text: 'No test run was seen', is: 'open' });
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
  const steps = [step('commit', 9, { kind: 'commit' }), step('root', 0, { parentId: null, kind: 'order', by: 'user' }), step('a1', 1, { kind: 'agent' }), step('a2', 2, { kind: 'agent' }), step('edit', 3, { kind: 'file' }), step('asked', 4, { kind: 'question', state: 'waiting' }), step('a3', 5, { kind: 'agent' }), step('went well', 6, {}), step('broke', 7, { state: 'failed' }), step('never', 8, { kind: 'order', at: '' }), step('his No', 10, { kind: 'refused', by: 'user', state: 'failed' }), step('his Esc', 11, { kind: 'note', by: 'app', text: 'Interrupted in its terminal.' }), step('rule', 12, { kind: 'refused', state: 'failed' })];
  const lines = wayOf({ steps, summary: { ...summary, problems: [{ kind: 'command', text: 'broke', chatId: 'c', at, step: 'broke' }] } });
  expect(lines.map((l) => [l.key, l.agents.length, l.is])).toEqual([['root', 0, undefined], ['a1', 2, undefined], ['asked', 0, 'waits'], ['a3', 1, undefined], ['broke', 0, 'bad'], ['commit', 0, undefined], ['his No', 0, undefined], ['his Esc', 0, undefined], ['rule', 0, 'bad']]);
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
  const { app } = makeDemo().events.reduce(reduce, initialState);
  const end = { model: new Model({ ...app!, tasks: [t], chats: [] }, {}, new Set(), Date.now()), run, t, merging, pulling: {}, finishing: {}, summary: null } as unknown as EndProps;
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
  const t = { id: 't', status: 'open', worktreePath: '/wt', branch: 'task/b', baseBranch: 'main', coderChatId: 'coder', log: [], checks: { failed: 0, kinds: [{ kind: 'test', is: 'passed', at, files: 0 }] } } as unknown as Task;
  const base: MergeState = { way: 'merge', branch: 'task/b', base: 'main', at: { head: 'h', base: 'b' }, step: 'waits', commits: 2, behind: false, conflicts: [], unfinished: false, blocker: null, link: null, running: null, waitsFor: [], looked: [] };
  const asked = { chatId: a.id, is: 'asked' as const, at, text: 'Check the fix' };
  const run = async () => {};
  // Both panels, as text; of the foot alone, whose field to send it back stays.
  const words = (html: string) => html.replaceAll('&#x27;', "'").replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const drawn = (m: Partial<MergeState>, reviewer: Partial<Chat> = {}, task: Partial<Task> = {}) => {
    merging.m = { ...base, ...m };
    const model = new Model({ ...state.app!, unheard: undefined, tasks: [t], chats: [{ ...a, ...reviewer }, b, c] }, {}, new Set(), now, state.answered);
    const end = renderToStaticMarkup(createElement(End, { model, run, t: { ...t, ...task }, lead: b, merging, pulling: { mine: true, pull: { repo: 'me/app', number: 7 } }, finishing: {}, summary: null, onChat: () => {} } as unknown as EndProps));
    const box = renderToStaticMarkup(createElement(MergeBox, { model, t: { ...t, ...task }, coder: undefined, run, same: [], onChat: () => {} }));
    return [words(end), words(box), end] as const;
  };
  const one = drawn({ waitsFor: [asked] });
  expect([one[0], one[1]]).toEqual([expect.stringContaining('At work'), expect.stringContaining('1 chat still works on this')]);
  for (const text of one.slice(0, 2)) {
    expect(text).toContain(`Reviewer was asked at ${clock(at)} Open the chat`);
    expect(text).toContain('The merge button comes back by itself when it is done.');
    expect(text).not.toMatch(/Merge into|Ready to/);
  }
  expect(one[0]).toContain('Check the fix');
  const push = drawn({ way: 'push', conflicts: ['a.ts'], waitsFor: [asked, { ...asked, chatId: b.id, is: 'reads', of: 'coder' }, { ...asked, chatId: c.id, is: 'works' }] });
  for (const text of push.slice(0, 2)) {
    expect(text).toContain("Boss reads the implementer's answer");
    expect(text).toContain('and 1 more');
    expect(text).toContain('The push button comes back by itself when they are done.');
    expect(text).not.toMatch(/Push branch|resolve it/);
  }
  expect(drawn({ waitsFor: [asked] }, { quietSince: new Date(now - 12 * 60_000).toISOString() })[0]).toContain('Silent for 12 min. If it hangs, open it and press Stop: then you can merge.');
  expect(drawn({ waitsFor: [asked] }, { state: 'asked_you', words: { asks: { text: 'Which price?', at } } as Chat['words'] })[0]).toMatch(/Reviewer waits for you Open the chat Which price\?/);
  // Told by the engine before git was asked again.
  for (const text of drawn({ step: 'ready' }, {}, { waitsFor: [a.id] }).slice(0, 2)) expect(text).not.toContain('Merge into');

  for (const [is, says] of [['answered', `Reviewer answered at ${clock(at)}`], ['stopped', 'Reviewer stopped before it answered'], ['failed', 'Reviewer failed before it answered'], ['limit', `Reviewer is used up until ${resetTime(at, now).replace('at ', '')} and has not answered`]] as const) {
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

describe('what was wanted and what came of it, at the top of a task', () => {
  const T0 = new Date().setHours(0, 0, 0, 0) - 12 * 3_600_000;
  const time = (min: number) => new Date(T0 + min * 60_000).toISOString();
  const MERGE = 'main went on since this task started. Merge it on branch task/gift, resolve each conflict in keeping with what both sides wanted, and run the tests.';
  // [when it came, who gave it, its words, when it ended, the answer]: all to the implementer. The lead is a chat outside the task.
  type Given = [at: number, by: 'user' | 'lead', text: string, ended?: number, answer?: string];
  const page = (...all: Given[]) => drawn(all);
  // twin: he let both answers to a question be built then, and this is the page of the second task. What stands in `all` is of the first.
  // others: more chats of the task.
  const drawn = (all: Given[], twin?: number, others: Partial<Chat>[] = []) => {
    const demo = makeDemo(T0).events.reduce(reduce, initialState);
    const goes = all.some((x) => x[3] === undefined);
    const base = { ...demo.app!.chats[0]!, agents: [], step: null, openRequests: undefined, quietSince: null, parentId: null, words: undefined, state: 'idle' as const, cwd: '/shop' };
    const lead: Chat = { ...base, id: 'lead', name: 'Shop lead', taskId: null, isCoder: false };
    const coder: Chat = { ...base, id: 'coder', name: 'Builder', taskId: 'gift', isCoder: true, cwd: '/wt', state: goes ? 'working' : 'idle' };
    const task = { id: 'gift', projectId: base.projectId, name: 'Gift cards', status: 'open', worktreePath: '/wt', branch: 'task/gift', codeBranch: 'task/gift', codeWorktreePath: '/wt', baseBranch: 'main', coderChatId: 'coder', suggestedBy: null, reason: null, log: [], createdAt: time(0) } as unknown as Task;
    const messages: Message[] = [];
    const lines = { lead: [] as [number, TranscriptItem][], coder: [] as [number, TranscriptItem][] };
    all.forEach(([at, by, text, ended, answer], i) => {
      const id = `m${i}`;
      if (by === 'lead') {
        const m = { id, from: 'lead', to: 'coder', kind: 'ask', text, replyTo: null, reason: null, status: answer ? 'answered' : 'delivered', at: time(at) } as Message;
        messages.push(m, ...(answer ? [{ ...m, id: `${id}-answer`, from: 'coder', to: 'lead', kind: 'answer', text: answer, replyTo: id, status: 'delivered', at: time(ended!) } as Message] : []));
        lines.lead.push([at, { type: 'user_text', text: 'Get the shop ready.', from: 'user' }], [at, { type: 'tool_call', callId: id, name: 'mcp__orchestrator__ask', input: { chat: 'Builder', message: text }, subagentOf: null }]);
      }
      lines.coder.push([at, by === 'lead' ? { type: 'user_text', text: `[From chat "Shop lead"]\n${text}`, from: 'lead', messageId: id } : { type: 'user_text', text, from: 'user' }]);
      if (ended !== undefined) lines.coder.push([ended, { type: 'assistant_text', text: answer! }], [ended, { type: 'turn_end', costUsd: null, inputTokens: 1, outputTokens: 1 }]);
    });
    const transcripts = Object.fromEntries(Object.entries(lines).map(([chatId, list]) => [chatId, list.map(([min, item], i) => ({ chatId, seq: i + 1, at: time(min), item }))]));
    const pair: TaskPair = { other: 'both', question: 'How?', here: 'Dialog', there: 'Side panel', about: { here: '', there: '' }, since: time(twin ?? 0), made: false };
    const both: Task = { ...task, id: 'both', name: 'Gift cards: Side panel', worktreePath: '/wt2', codeWorktreePath: '/wt2', coderChatId: 'copy', pair: { ...pair, other: 'gift', here: 'Side panel', there: 'Dialog', made: true } };
    if (twin !== undefined) {
      const told: [number, TranscriptItem][] = [[twin, { type: 'user_text', text: 'You are a copy of that chat now.', from: 'app' }], [twin + 6, { type: 'assistant_text', text: 'The panel is built.' }], [twin + 6, { type: 'turn_end', costUsd: null, inputTokens: 1, outputTokens: 1 }]];
      transcripts.copy = told.map(([min, item], i) => ({ chatId: 'copy', seq: i + 1, at: time(min), item }));
    }
    const chats = [lead, coder, ...(twin === undefined ? [] : [{ ...coder, id: 'copy', name: 'Builder 2', taskId: 'both', cwd: '/wt2', state: 'idle' as const }]), ...others.map((x) => ({ ...coder, isCoder: false, state: 'idle' as const, ...x }))];
    const app = { ...demo.app!, chats, tasks: twin === undefined ? [task] : [{ ...task, pair }, both], messages, removedChats: [] };
    read.state = { ...demo, app, transcripts };
    merging.m = null;
    const model = new Model(app, {}, new Set(), T0 + 3_600_000, demo.answered);
    const s = { model, run: async () => {}, conn: {}, whole: false, width: 400, room: { min: 300, max: 800 }, far: null, tasks: { starting: new Set() } } as unknown as SideProps;
    const html = renderToStaticMarkup(createElement(TaskSide, twin === undefined ? { s, thing: { kind: 'task', id: 'gift' }, t: task } : { s, thing: { kind: 'task', id: 'both' }, t: both }));
    const parts = html.split('<section>').slice(1).map((x) => x.replace(/<\/section>.*$/s, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    return { asked: parts.find((x) => / asked, /.test(x)) ?? '', came: parts.find((x) => x.startsWith('What came out')) ?? '', now: parts.some((x) => x.startsWith('Now ')), html };
  };

  it('is the answer to what a lead outside the task asked last, not to his own order before', () => {
    const { asked, came } = page([1, 'user', 'Sell gift cards.', 5, 'Gift cards are for sale.'], [10, 'lead', 'Let people choose the amount.', 14, 'The amount is free now.'], [20, 'lead', 'Print them too.', 23, 'They can be printed.']);
    expect(came).toBe('What came out, after 3 min Builder They can be printed.');
    expect(asked).toBe(`You asked, ${clock(time(1))} Sell gift cards.`);
  });

  it('is for what the lead asked first when the app wrote all that he ordered', () => {
    const { asked } = page([2, 'lead', 'Sell gift cards.', 5, 'Gift cards are for sale.'], [8, 'user', MERGE, 9, 'Merged.'], [10, 'lead', 'Let people choose the amount.', 14, 'The amount is free now.'], [20, 'lead', 'Print them too.', 23, 'They can be printed.']);
    expect(asked).toBe(`Shop lead asked, ${clock(time(2))} Sell gift cards. and 2 more, the last at ${clock(time(20))}`);
    // Pressed before he wrote anything himself: his own words are what it is for.
    expect(page([1, 'user', MERGE, 2, 'Merged.'], [3, 'user', 'Sell gift cards.', 5, 'Gift cards are for sale.']).asked).toBe(`You asked, ${clock(time(3))} Sell gift cards.`);
  });

  it('is the answer to his own order when that ended after the one of the lead', () => {
    const { asked, came } = page([2, 'lead', 'Sell gift cards.', 5, 'Gift cards are for sale.'], [10, 'user', 'Make the button larger.', 12, 'It is larger.']);
    expect(came).toBe('What came out, after 2 min It is larger.');
    expect(asked).toBe(`You asked, ${clock(time(10))} Make the button larger.`);
  });

  it('names who has stopped below who asks, with the sign and the words of the list, in no yellow and with nothing to answer', () => {
    const [name, until] = ['Reviewer', time(107)];
    const { html, now } = drawn([[1, 'user', 'Sell gift cards.', 5, 'Gift cards are for sale.']], undefined, [
      { id: 'u', name, state: 'account_limit', limitResetsAt: until },
      { id: 'q', name: 'Tester', state: 'working', quietSince: time(46), step: { text: 'Running npm test', since: time(45) } },
      { id: 'a', name: 'Asker', state: 'needs_permission', screenWaits: undefined },
    ]);
    const cards = [...html.matchAll(/<(button|div) class="c-card"( data-asks="true")?.*?<\/\1>/gs)].map((m) => [!!m[2], /class="ui-sign (\w+)"/.exec(m[0])?.[1], m[0].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()]);
    expect(cards).toEqual([
      [true, undefined, expect.stringMatching(/^Asker .*Press to answer it\.$/)],
      [false, 'new', 'Tester Silent for 14 min Last: npm test'],
      [false, 'new', `Reviewer Used up until ${clock(until).replace(/^[A-Z][a-z]+ /, '')} Write to it then: it does not start by itself. Move to Claude Personal`],
    ]);
    expect(now).toBe(false); // the silent one is not said to be at work below
  });

  it('has its time while newer work goes on, for it is not the newest any more', () => {
    const { came, now } = page([1, 'user', 'Sell gift cards.', 5, 'Gift cards are for sale.'], [10, 'lead', 'Let people choose the amount.']);
    expect(came).toBe(`What came out, ${clock(time(5))}, after 4 min Gift cards are for sale.`);
    expect(now).toBe(true);
  });

  it('says no time when the work took less than a second', () => {
    expect(page([1, 'user', 'Sell gift cards.', 1.005, 'They are for sale already.']).came).toBe('What came out They are for sale already.');
  });

  it('is what the first of two that build both answers is for, on the page of the second too, with its own result', () => {
    const { asked, came } = drawn([[1, 'user', MERGE, 2, 'Merged.'], [3, 'lead', 'Sell gift cards.', 5, 'Dialog or side panel?'], [20, 'user', 'Make the dialog wider.', 22, 'It is wider.']], 6);
    expect(asked).toBe(`Shop lead asked, ${clock(time(3))} Sell gift cards. At ${clock(time(6))} you let both be built. This one got the answer “Side panel”.`);
    expect(came).toBe('What came out, after 6 min The panel is built.');
  });
});

it('asks git again for any change of a task, but not when only its checks were read', () => {
  const t = { id: 't', status: 'open', log: [], checks: undefined } as unknown as Task;
  const checks = { failed: 1, kinds: [] };
  expect([{ ...t }, { ...t, checks }, { ...t, checks, codeBranch: 'b' }, undefined].map((x) => onlyChecks(t, x))).toEqual([false, true, false, false]);
});
