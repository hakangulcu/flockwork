import { expect, it } from 'vitest';
import { OTHER_SESSION } from '../shared/cuts.js';
import type { Chat, ChatAgent, ChatPlan, TranscriptItem } from '../shared/protocol.js';
import { planNow, planSays } from '../shared/says.js';
import { planAfter } from './plan.js';

const UPDATE = 'mcp__ccd_turn__update_plan';
const at = (min: number) => `2026-12-17T12:${String(min).padStart(2, '0')}:00.000Z`;
const call = (input: unknown, name = UPDATE, subagentOf: string | null = null) => (n: number): TranscriptItem => ({ type: 'tool_call', callId: `c${n}`, name, input, subagentOf });
const answer = (text: string, ok = true) => (n: number): TranscriptItem => ({ type: 'tool_result', callId: `c${n - 1}`, ok, text });
const item = (x: TranscriptItem) => () => x;
// Each line a minute after the one before it.
const plan = (...lines: ((n: number) => TranscriptItem)[]) => lines.reduce<ChatPlan | undefined>((was, line, n) => planAfter(was, line(n), at(n)), undefined);
const says = (p: ChatPlan | undefined) => p && `${p.steps.map((s) => `${s.text}:${s.state}`).join(' ')} ${p.steps.flatMap((s) => (s.since ? [s.since.slice(14, 16)] : []))} ${p.at.slice(14, 16)}`;
const items = (...states: string[]) => states.map((status, i) => ({ content: 'ABCDE'[i], status }));
const FIRST = call({ intro: 'x', scope: 'first_task', items: items('in_progress', 'pending', 'pending') });

it('follows the plan of a chat call by call: how far each step is, since when it runs, and when the plan was last touched', () => {
  expect(says(plan(FIRST))).toBe('A:now B:open C:open 00 00');
  expect(says(plan(FIRST, answer('Plan shown (3 steps).'), call({ advance: true }), answer('Plan updated: step 2 of 3 is in progress.')))).toBe('A:done B:now C:open 02 02');
  expect(says(plan(FIRST, call({ done: [1, 2], start: 3 })))).toBe('A:done B:done C:now 01 01');
  expect(says(plan(FIRST, call({ start: 2 })))).toBe('A:now B:now C:open 00,01 01');
  expect(says(plan(FIRST, call({ advance: true }), call({ advance: true }), call({ advance: true })))).toBe('A:done B:done C:done  03');
  // Sent anew as a whole: the step that still runs has run since then.
  expect(says(plan(FIRST, call({ items: items('in_progress', 'pending') })))).toBe('A:now B:open 00 01');
  expect(says(plan(call({ todos: items('completed', 'in_progress') }, 'TodoWrite')))).toBe('A:done B:now 00 00');
  // The same call can stand twice in the file, and an agent has a plan of its own.
  const twice = call({ advance: true })(1);
  expect(says(plan(FIRST, item(twice), item(twice)))).toBe('A:done B:now C:open 01 01');
  expect(says(plan(FIRST, call({ advance: true }, UPDATE, 'agent')))).toBe('A:now B:open C:open 00 00');
});

it('knows no plan when it did not see the beginning, cannot read the call, or the answer says another thing', () => {
  const lost: Record<string, ReturnType<typeof plan>> = {
    'only the change of one': plan(call({ advance: true })),
    'a field nobody knows': plan(FIRST, call({ skip: 2 })),
    'a state nobody knows': plan(FIRST, call({ items: items('in_progress', 'blocked') })),
    'a step that is not there': plan(FIRST, call({ done: [4] })),
    'so many steps that the list may be cut': plan(call({ items: Array(50).fill({ content: 'A', status: 'pending' }) })),
    'no steps': plan(FIRST, call({ items: [] })),
    'a refused call': plan(FIRST, call({ advance: true }), answer('No such step.', false)),
    'another step in the answer': plan(FIRST, call({ advance: true }), answer('Plan updated: step 3 of 3 is in progress.')),
    'lines left out': plan(FIRST, item({ type: 'note', text: 'Earlier messages from this outside chat were left out.' })),
    'another session': plan(FIRST, item({ type: 'note', text: OTHER_SESSION })),
  };
  expect(Object.entries(lost).filter(([, p]) => p)).toEqual([]);
  expect(says(plan(call({ skip: 2 }), FIRST))).toBe('A:now B:open C:open 01 01'); // a whole one is known again
});

// A plan holds for the stretch of work in which it was last touched: that ends when the chat and all its agents rest.
const order = (from = 'lead') => item({ type: 'user_text', text: 'Now this', from });
const report = item({ type: 'note', text: 'Message from "Reader": Done.' });
const step = (n: number): TranscriptItem => ({ type: 'tool_call', callId: `s${n}`, name: 'Bash', input: {}, subagentOf: null });
const text = item({ type: 'assistant_text', text: 'I wait for the readers.' });
const end = item({ type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null });
const agent = (from: number, to: number | null, more: Partial<ChatAgent> = {}) => ({ id: `a${from}`, state: to === null ? 'working' : 'done', startedAt: at(from), endedAt: to === null ? null : at(to), ...more }) as ChatAgent;
const said = (outside: boolean, lines: ((n: number) => TranscriptItem)[], agents: ChatAgent[] = []) => {
  const c = { state: 'working', agents, plan: lines.reduce<ChatPlan | undefined>((was, line, n) => planAfter(was, line(n), at(n), outside), undefined) } as Chat;
  expect(planNow(c) === null).toBe(planSays(c) === null);
  return planSays(c);
};
const ONE = 'Step 1 of 3: A';

it('says no plan from before a rest, whoever gave the new order, until the chat touches it again', () => {
  expect(said(false, [FIRST, text, end, order()])).toBeNull();
  expect(said(true, [FIRST, text, report])).toBeNull();
  expect(said(true, [FIRST, step, order()])).toBeNull(); // its CLI was closed in the middle: a prompt begins a turn all the same
  expect(said(false, [FIRST, text, end, order()], [agent(0, 2)])).toBeNull(); // its agent had ended a minute before the order
  expect(said(false, [FIRST, end, order()], [agent(0, null, { wokenAt: at(2) })])).toBeNull(); // called again since
  expect(said(false, [FIRST, end, order(), call({ advance: true })])).toBe('Step 2 of 3: B');
});

it('keeps saying the plan of a lead that gets twenty reports while it or its agents work', () => {
  const reports = (...lines: ((n: number) => TranscriptItem)[]) => Array.from({ length: 20 }, () => lines).flat();
  expect(said(true, [FIRST, ...reports(report, step)])).toBe(ONE); // in the middle of its turn
  expect(said(true, [FIRST, text, ...reports(report, text)], [agent(0, 25), agent(20, null)])).toBe(ONE); // between its turns: one agent or the other works
  expect(said(false, [FIRST, end, ...reports(order('reader'), end)], [agent(0, null)])).toBe(ONE);
  // One that waited for the end of its turn goes in right behind it.
  const plan = [FIRST(0), end(), order()()].reduce<ChatPlan | undefined>((was, line, n) => planAfter(was, line, n < 2 ? at(n) : '2026-12-17T12:01:02.000Z'), undefined);
  expect(planSays({ state: 'working', plan } as Chat)).toBe(ONE);
});
