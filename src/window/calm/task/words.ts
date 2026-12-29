// What a task says of itself, for the one who judges it: the claim about its tests, and what happened on the way. Pure.
import { hisOwn } from '../../../shared/app-requests';
import { cutByHim } from '../../../shared/cuts';
import { span } from '../../../shared/describe';
import type { Chat, Id, MergeLook, MergeState, TrailStep, TrailSummary, Trail } from '../../../shared/protocol';
import { chatSays, nameOf, onlyReady, silentFor } from '../../../shared/says';
import { orderOf } from '../../../shared/sentence';
import { usedUpUntil } from '../../accountWords';
import { workingAgents } from '../../agents';
import { answerTo } from '../../chatNow';
import { awaitsAnswer, clock, isQuiet, stepText, type ChatInfo, type Model } from '../../model';
import { checkRows, isHisNo, noTest, type CheckRow } from '../../trail';

export type Is = 'good' | 'bad' | 'open' | 'unknown' | 'waits'; // open: nothing proves it. unknown: it ran, and nobody can say how it ended

// The one sentence about the tests that stands beside the merge. good: every test ran, passed, and nothing changed since.
export function testsOf(s: TrailSummary): { text: string; is: Is; step?: string } {
  const of = (c: TrailSummary['checks'][number]) => ({ ...checkRows({ ...s, checks: [c] })[0]!, step: c.step });
  const tests = s.checks.filter((c) => c.kind === 'test');
  const bad = s.checks.filter((c) => c.end === 'failed' && !c.covered);
  const failed = bad.find((c) => c.kind === 'test') ?? bad[0];
  if (failed) return { text: `${but(of(failed))}${bad.length > 1 ? `, and ${bad.length - 1} more failed` : ''}`, is: 'bad', step: failed.step };
  const running = tests.find((c) => c.end === 'running');
  if (running) return { text: of(running).words, is: 'open', step: running.step };
  const whole = tests.filter((c) => !c.name);
  // One folder's tests say nothing of another's: the weakest one is what stands here.
  const last = whole.find((c) => c.end !== 'passed') ?? whole.find((c) => of(c).after) ?? whole[0];
  if (last) {
    const row = of(last);
    if (last.end === 'passed' && !row.after && s.partial) return { text: `${row.words}, but not all of the work was read`, is: 'open', step: last.step };
    return { text: but(row), is: last.end === 'unknown' ? 'unknown' : last.end === 'passed' && !row.after ? 'good' : 'open', step: last.step };
  }
  const part = tests[0];
  return part ? { text: `${of(part).words}, but no run of all tests was seen`, is: 'open', step: part.step } : { text: noTest(s), is: 'open' };
}

// The state of its branch, which does not say "ready" alone when something failed.
export function readyTo(way: MergeState['way'], s: TrailSummary | null): string {
  const failed = s?.checks.filter((c) => c.end === 'failed' && !c.covered) ?? [];
  return `Ready to ${way}${failed.some((c) => c.kind === 'test') ? ', but tests failed' : failed.length ? `, but ${failed.length === 1 ? 'a check' : 'checks'} failed` : ''}`;
}

// The same for others to read, when there is a tick beside it: without a folder of this Mac.
export const claimOf = (tests: ReturnType<typeof testsOf> | null): string => (tests?.is === 'good' ? `${tests.text.replace(/ in [~/].*$/, '')}.` : '');

const but = ({ words, after }: CheckRow) => (after ? `${words}, but ${after[0]!.toLowerCase()}${after.slice(1)}` : words);

const timed = (steps: readonly TrailStep[]) => steps.filter((s) => Date.parse(s.at) > 0).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

// What a task is for, oldest first. own: his orders with words of his own, without what the app wrote for him; a bare "yes" says
// nothing of the task and is not among them. given: what the chat that first gave its implementer work asked of it.
export function wantedOf(steps: readonly TrailStep[], coder: Id | null): { own: { step: TrailStep; text: string }[]; given: TrailStep[] } {
  const all = timed(steps);
  const own = all.flatMap((step) => {
    const text = step.kind === 'order' && step.by === 'user' ? hisOwn(step.text) : '';
    return text && orderOf(text)?.kind === 'tells' ? [{ step, text }] : [];
  });
  const asked = all.filter((s) => (s.kind === 'ask' || s.kind === 'tell') && s.by !== 'user' && s.by !== 'app' && s.chatId === coder);
  return { own, given: asked.filter((s) => s.by === asked[0]!.by) };
}

// The work whose end came last: an order of his, or what a chat from outside the task gave its implementer. newer: other work
// began after it and goes on, so what came of this one is not the newest any more.
export function lastWork(steps: readonly TrailStep[], coder: Id | null, inTask: (id: Id) => boolean): { last: TrailStep; newer: boolean } | null {
  const work = timed(steps).filter((s) => !s.parentId && (s.kind === 'order' || ((s.kind === 'ask' || s.kind === 'tell') && s.chatId === coder && !inTask(s.by))));
  const over = (s: TrailStep) => ['done', 'failed', 'stopped'].includes(s.state);
  const end = (s: TrailStep) => Date.parse(s.at) + (s.ms ?? 0);
  // What another chat sent has no time when the implementer never began it, or read it in the middle of other work.
  const last = work.filter((s) => over(s) && (s.kind === 'order' || s.ms !== null)).reduce<TrailStep | null>((a, b) => (a && end(a) > end(b) ? a : b), null);
  return last && { last, newer: work.some((s) => !over(s) && s.at > last.at) };
}

// What came out: the answer of the lead, and that of the one who wrote the code. Home shows the same (taskSays).
export const cameOf = (lead: string, coder: string): { lead: string; coder: string } => ({ lead: coder && onlyReady(lead) ? '' : lead, coder });

export interface WayLine {
  key: string;
  step: TrailStep; // the first one; it is where a press leads
  agents: TrailStep[]; // several that one chat called one after the other
  is?: Is;
}
const TOLD: TrailStep['kind'][] = ['order', 'ask', 'tell', 'started', 'agent', 'task', 'interrupt', 'said', 'question', 'refused', 'commit', 'error'];

// What happened on the way, oldest first: who gave work to whom, what he was asked and said, what was committed, moved, or
// failed for good. What only read, changed and ran, and what worked later, is not in it.
export function wayOf({ steps, summary }: Pick<Trail, 'steps' | 'summary'>): WayLine[] {
  const open = new Set(summary.problems.filter((p) => !p.settled && !p.maybe).map((p) => p.step));
  const said = new Set(summary.decisions.filter((d) => d.kind === 'refused' || d.kind === 'unanswered' || d.kind === 'waiting').map((d) => d.step));
  const out: WayLine[] = [];
  const told = steps.filter((s) => Date.parse(s.at) > 0 && (TOLD.includes(s.kind) || open.has(s.id) || said.has(s.id) || (s.kind === 'note' && (!!s.tags?.includes('decision') || cutByHim(s.text)))));
  for (const step of told.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    const last = out.at(-1);
    const is: Is | undefined = open.has(step.id) || (step.kind === 'refused' && !isHisNo(step)) ? 'bad' : step.state === 'waiting' && (step.kind === 'question' || step.kind === 'permission') ? 'waits' : undefined;
    if (step.kind === 'agent' && !is && last?.agents.length && !last.is && last.step.parentId === step.parentId) last.agents.push(step);
    else out.push({ key: step.id, step, agents: step.kind === 'agent' ? [step] : [], ...(is ? { is } : {}) });
  }
  return out;
}

/* ---------- who else is at it ---------- */

export const stillAt = (n: number): string => (n === 1 ? '1 chat still works on this' : `${n} chats still work on this`);

export interface LookRow {
  id: Id;
  chat: Chat | undefined; // also one that is closed
  says: string;
  under: string;
  asks: boolean; // it waits for him
}
const SHOWN = 2;

// While chats are at it, those; afterwards the ones that were asked.
export function lookRows(model: Model, m: MergeState, coderId: Id | null): { rows: LookRow[]; more: number } {
  const all = m.step === 'waits' ? m.waitsFor : m.step === 'ready' ? m.looked : [];
  return { rows: all.slice(0, SHOWN).map((l) => lookRow(model, l, coderId)), more: Math.max(0, all.length - SHOWN) };
}

function lookRow(model: Model, l: MergeLook, coderId: Id | null): LookRow {
  const c = model.named(l.chatId);
  const row = (says: string, under = l.text, asks = false): LookRow => ({ id: l.chatId, chat: c, says, under, asks });
  if (c && ['asked', 'reads', 'agents', 'works'].includes(l.is) && (awaitsAnswer(c) || c.screenWaits)) return row('waits for you', chatSays(c)?.text ?? '', true);
  switch (l.is) {
    case 'asked':
      return row(`was asked at ${clock(l.at)}`);
    case 'reads': {
      const by = l.of === coderId ? undefined : model.named(l.of ?? null);
      return row(by ? `reads the answer of ${nameOf(by)}` : "reads the implementer's answer");
    }
    case 'agents': {
      const n = c ? workingAgents(c).length : 0;
      return row(n ? `has ${n} ${n === 1 ? 'agent' : 'agents'} at work` : 'is at work');
    }
    case 'works':
      return row('is at work', (c && stepText(c)) ?? '');
    case 'answered':
      return row(`answered at ${clock(l.at)}`);
    case 'silent':
      return row('ended its turn without an answer', '');
    case 'stopped':
    case 'failed':
      return row(`${l.is} before it answered`, '');
    case 'limit':
      return row(`is ${usedUpUntil(c?.limitResetsAt && !c.limitGuess ? c.limitResetsAt : null, model.now)} and has not answered`);
    case 'elsewhere':
      return row('is open outside the app and has not answered');
  }
}

// Why no button stands there, and what he can do about one that gives no sign.
export function comesBack(model: Model, m: MergeState): string {
  if (m.step !== 'waits') return '';
  const one = m.waitsFor.length === 1;
  const silent = m.waitsFor.flatMap((l) => model.chat(l.chatId) ?? []).find((c) => isQuiet(c) && !awaitsAnswer(c));
  const hangs = silent && silentFor(span(model.now - Date.parse(silent.quietSince!)));
  if (hangs && one) return `${hangs}. If it hangs, open it and press Stop: then you can ${m.way}.`;
  return `The ${m.way} button comes back by itself when ${one ? 'it is' : 'they are'} done.${hangs ? ` ${nameOf(silent)}: ${hangs.toLowerCase()}. If it hangs, open it and press Stop.` : ''}`;
}

export { leadOf } from '../../../shared/lead';

// The field at the foot of a task. Words begun for one chat never go to another.
export const backDraft = (taskId: Id, to: Id): string => `task:back:${taskId}:${to}`;

// Who goes on with it when he sends it back; null and why, when nobody can take words now.
export function takerOf(c: Chat | undefined, info: Pick<ChatInfo, 'open' | 'asks'> | null): { to: Chat } | { to: null; why: string } {
  if (!c || !info) return { to: null, why: '' };
  if (c.closedAt) return { to: null, why: `${c.name} is closed. Open it to go on with it.` };
  if (c.found || c.openElsewhere) return { to: null, why: `${c.name} is open outside the app: write to it there.` };
  if (info.open.length || answerTo(info)) return { to: null, why: `${c.name} asks you something first.` }; // words would go in as the answer
  return { to: c };
}
