// The plan that a chat keeps for its work, read from the calls it writes it with: how far each step is. These are the chat's own
// words, not measured. Each call changes the plan before it, so one that the app cannot read, that was refused, or whose answer
// says another thing leaves no plan at all, until the chat gives a whole one again. Beside it stands when its turns ended and began
// since, as a plan holds only for the stretch of work in which it was touched (planNow in says.ts). Pure.
// Not read: TaskCreate and TaskUpdate of Claude Code, as nothing says there when a new plan begins, so the number of steps
// would be a guess; and `agy`, whose log has no steps.
import { cutOf, OTHER_SESSION } from '../shared/cuts.js';
import type { ChatPlan, IsoTime, PlanStep, TranscriptItem } from '../shared/protocol.js';
import { toolArgs } from '../shared/request.js';
import { FROM_CHAT } from '../shared/says.js';
import { plain, short } from '../shared/sentence.js';

const UPDATE = 'mcp__ccd_turn__update_plan'; // of the Claude app: a whole plan (items), or a change of the one before (advance, done, start)
const TODOS = 'TodoWrite'; // of Claude Code: always the whole list
export const PLAN_TOOLS: readonly string[] = [UPDATE, TODOS];

const LIST_MAX = 50; // sanitizeValue cuts longer lists and does not say so
const PAUSES_MAX = 50;
const LEFT_OUT = /^Earlier messages from this outside chat were left out/;
const RUNS = /\bsteps? (\d+(?:, \d+)*) of (\d+) (?:is|are) in progress/; // how UPDATE answers
const STATES = new Map<unknown, PlanStep['state']>([['pending', 'open'], ['in_progress', 'now'], ['completed', 'done']]);

// After one more line of its transcript: the same object when that changed nothing. Undefined: none, or not known. outside: the
// line is of a time outside the app.
export function planAfter(was: ChatPlan | undefined, item: TranscriptItem, at: IsoTime, outside = false): ChatPlan | undefined {
  const plan = touched(was, item, at);
  return plan && plan === was ? turned(plan, item, at, outside) : plan;
}

function touched(was: ChatPlan | undefined, item: TranscriptItem, at: IsoTime): ChatPlan | undefined {
  if (item.type === 'note') return LEFT_OUT.test(item.text) || item.text === OTHER_SESSION ? undefined : was;
  if (item.type === 'tool_result') return item.callId === was?.callId && !(item.ok && agrees(was, item.text)) ? undefined : was;
  // An agent has a plan of its own, and the same call can stand twice in a session file.
  if (item.type !== 'tool_call' || item.subagentOf || !PLAN_TOOLS.includes(item.name) || item.callId === was?.callId) return was;
  const input = toolArgs(item.input);
  const steps = item.name === TODOS ? whole(input.todos, was, at) : changed(input, was, at);
  return steps ? { steps, at, callId: item.callId } : undefined;
}

// Outside no line says that a turn ended: its last text does, or what broke it off.
function turned(plan: ChatPlan, item: TranscriptItem, at: IsoTime, outside: boolean): ChatPlan {
  const { ended, ...rest } = plan;
  const byChat = item.type === 'note' && FROM_CHAT.test(item.text);
  if (item.type === 'turn_end' || (outside && ((item.type === 'assistant_text' && !item.goesOn) || item.type === 'error' || (item.type === 'note' && cutOf(item.text))))) return { ...plan, ended: at };
  if (byChat || (item.type === 'user_text' && !item.within && item.from !== 'app')) {
    // A prompt outside always begins a turn, also when nothing told of the end of the one before.
    const from = ended ?? (outside && !byChat ? plan.at : null);
    if (!from) return plan;
    const pauses = [...(plan.pauses ?? [])];
    const last = pauses.length >= PAUSES_MAX ? pauses.pop()![0] : from; // two as one, with the work between them: rather no plan than an old one
    return { ...rest, pauses: [...pauses, [last, at]] };
  }
  const goesOn = item.type === 'user_text' || item.type === 'assistant_text' || (item.type === 'tool_call' && !item.subagentOf);
  return ended && goesOn ? rest : plan;
}

function changed({ intro: _intro, scope: _scope, ...input }: Record<string, unknown>, was: ChatPlan | undefined, at: IsoTime): PlanStep[] | null {
  const { items, advance, done = [], start, ...unknown } = input;
  if (Object.keys(unknown).length) return null;
  if (items !== undefined) return Object.keys(input).length === 1 ? whole(items, was, at) : null;
  if (!was || !Array.isArray(done)) return null;
  const steps = was.steps.map((s) => ({ ...s }));
  if (advance !== undefined) {
    if (advance !== true || Object.keys(input).length > 1) return null;
    const last = steps.findLastIndex((s) => s.state === 'now');
    steps.forEach((s, i) => s.state === 'now' && (steps[i] = { text: s.text, state: 'done' }));
    const next = steps.findIndex((s, i) => i > last && s.state === 'open');
    begin(steps, next >= 0 ? next : steps.findIndex((s) => s.state === 'open'), at);
    return steps;
  }
  // They count from 1.
  const numbers = [...done, ...(start === undefined ? [] : [start])];
  if (!numbers.length || !numbers.every((n) => Number.isInteger(n) && n >= 1 && n <= steps.length)) return null;
  for (const n of done) steps[n - 1] = { text: steps[n - 1]!.text, state: 'done' };
  if (start !== undefined) begin(steps, Number(start) - 1, at);
  return steps;
}

function begin(steps: PlanStep[], i: number, at: IsoTime): void {
  const s = steps[i];
  if (s && s.state !== 'now') steps[i] = { text: s.text, state: 'now', since: at };
}

// Of a step that runs on, `since` stays.
function whole(items: unknown, was: ChatPlan | undefined, at: IsoTime): PlanStep[] | null {
  if (!Array.isArray(items) || !items.length || items.length >= LIST_MAX) return null;
  const steps: PlanStep[] = [];
  for (const x of items as ({ content?: unknown; status?: unknown } | null)[]) {
    const state = STATES.get(x?.status);
    const text = typeof x?.content === 'string' ? short(plain(x.content)) : '';
    if (!state || !text) return null;
    steps.push({ text, state, ...(state === 'now' ? { since: was?.steps.find((s) => s.text === text && s.since)?.since ?? at } : {}) });
  }
  return steps;
}

function agrees({ steps }: ChatPlan, answer: string): boolean {
  const [, now, of] = RUNS.exec(answer) ?? [];
  return !now || (Number(of) === steps.length && now === steps.flatMap((s, i) => (s.state === 'now' ? [i + 1] : [])).join(', '));
}
