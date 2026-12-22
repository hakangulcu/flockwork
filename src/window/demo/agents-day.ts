// The quiet day, on which one chat in a terminal runs many agents (open the window with ?agents=41): thirteen of them are the
// first phase of a workflow, some stand under another agent, a few failed or were stopped, one gives no sign, and the first
// have ended with an answer. Every name here is made up.
import type { ChatAgent, EngineEvent, Id } from '../../shared/protocol';
import type { DemoData } from './data';

const MIN = 60_000;
const CHAT: Id = 'q-plan';
const AREAS = ['orders', 'refunds', 'search', 'sign-in', 'prices', 'stock', 'mail', 'invoices', 'taxes', 'imports', 'reports', 'limits', 'access'];
const JOBS = [
  'Research, review and redesign the search page',
  'Move the order numbers to one table',
  'Find out why the nightly import takes two hours',
  'Write the tests for partial refunds',
  'Review the change of the price rounding',
  'List every place that still reads the old config',
  'Make the invoice readable on a phone',
  'Check the numbers in the monthly report',
  'Remove the second copy of the customer search',
  'Read how other shops show deleted orders',
];
const STEPS = ['Running npm test', 'Editing search.ts', 'Reading orders.ts', 'Thinking', 'Searching the code', 'Running git diff main', 'Running npx vitest run src/refunds.test.ts', 'Editing invoice.css'];
const FOUND = ['Three places still read the old config, all of them in the import.', 'All 48 tests pass, and the branch is pushed.', 'The import reads each file two times.', 'Nothing to change here.'];

const agentAt = (i: number, now: number): ChatAgent => {
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const run = i >= 3 && i < 3 + AREAS.length;
  const under = i >= 20 && i % 10 < 3 && i % 10 > 0; // two or three under one of the chat's own
  const started = 48 - Math.min(44, i * 0.9);
  const state = i === 18 ? 'failed' : i === 19 ? 'stopped' : (run && i % 5 === 0) || (!run && i % 6 === 2) ? 'done' : 'working';
  const over = state !== 'working';
  return {
    id: `${CHAT}-${i}`,
    parentId: under ? `${CHAT}-${i - (i % 10)}` : null,
    callId: `${CHAT}-${i}`,
    name: run ? `find:${AREAS[i - 3]}` : `${JOBS[i % JOBS.length]}${i < 20 ? '' : `, part ${Math.floor(i / 10)}`}`,
    kind: run ? 'workflow-subagent' : i % 3 ? 'general-purpose' : 'Explore',
    model: i % 4 ? 'claude-opus-5-5' : 'claude-sonnet-5-5',
    state,
    step: over ? null : STEPS[i % STEPS.length]!,
    startedAt: ago(started),
    endedAt: over ? ago(started / 3) : null,
    lastAt: ago(over ? started / 3 : i === 7 ? Math.min(started, 14) : (i % 4) * 0.3),
    ...(state === 'done' ? { result: FOUND[i % FOUND.length]! } : state === 'failed' ? { result: 'The connection to the registry was lost.' } : {}),
    ...(run ? { run: { id: 'wf_demo', name: 'hunt-faults', phase: 'Find' } } : {}),
  };
};

// data: the quiet day.
export function withAgents(data: DemoData, count: number, now = Date.now()): DemoData {
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  const agents = Array.from({ length: count }, (_, i) => agentAt(i, now));
  const chats = snap.state.chats.map((c) => (c.id === CHAT ? { ...c, step: { text: 'Reading the notes of the day', since: new Date(now - MIN / 2).toISOString() }, agents } : c));
  const events: EngineEvent[] = [{ type: 'snapshot', state: { ...snap.state, chats } }, ...data.events.slice(1)];
  // One moment later: one of them does something else, and now and then one ends.
  const tick: DemoData['tick'] = (all, n) => {
    const c = all.find((x) => x.id === CHAT);
    const works = c?.agents?.filter((a) => a.state === 'working') ?? [];
    const next = works[(n * 7) % Math.max(1, works.length)];
    if (!c || !next || next.id === `${CHAT}-7`) return [];
    const at = new Date().toISOString();
    const is: Partial<ChatAgent> = n % 6 === 5 ? { state: 'done', step: null, endedAt: at, result: FOUND[n % FOUND.length]! } : { step: STEPS[n % STEPS.length]! };
    return [{ ...c, agents: c.agents!.map((a) => (a === next ? { ...a, ...is, lastAt: at } : a)) }];
  };
  return { ...data, events, tick };
}
