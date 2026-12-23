// What a task used and whether it moves, in words: the line in its panel, and what Home and All projects can show of it.
import type { Id, IsoTime, ProgressKind, Task, TaskProgress, UseState, UseSum } from '../shared/protocol';
import { clock, tok, type Model } from './model';

export const useOf = (model: Model, taskId: Id): UseState['tasks'][number] | undefined => model.app.use?.tasks.find((t) => t.taskId === taskId);
export const progressOf = (model: Model, taskId: Id): TaskProgress | undefined => model.app.progress?.find((p) => p.taskId === taskId);
// The tasks that are busy without progress, with the reason. Not known while the window is not connected.
export function stalledOf(model: Model): { task: Task; since: IsoTime; why: string }[] {
  if (model.offline) return [];
  return (model.app.progress ?? []).flatMap(({ taskId, stalled }) => {
    const task = model.task(taskId);
    return stalled && task ? [{ task, ...stalled }] : [];
  });
}

const tokens = (n: number) => (n < 1000 ? String(n) : tok(n));
const MIN = 60_000;
const worked = (ms: number) => (ms < 60 * MIN ? `${Math.round(ms / MIN)} min` : `${Math.floor(ms / (60 * MIN))} h ${Math.round((ms % (60 * MIN)) / MIN)} min`);

function sumText(s: UseSum, cache = false): string {
  const t = s.tokens;
  const used = !t ? 'tokens not reported' : `${s.gaps ? 'at least ' : ''}${tokens(t.input)} tokens in, ${tokens(t.output)} out${cache && t.cached !== null ? `, ${tokens(t.cached)} read from the cache` : ''}`;
  return `${used}${s.agents ? ` with ${s.agents} ${s.agents === 1 ? 'agent' : 'agents'}` : ''}${s.workMs >= MIN ? `, ${worked(s.workMs)} at work` : ''}`;
}

// Always an estimate, and it says so.
export const shareText = (pct: number): string => (pct < 1 ? 'under 1%' : `about ${Math.round(pct)}%`);

// What it used today, with the largest share of an account. more: the week, the cache and every share. Null: nothing yet.
export function useText(model: Model, taskId: Id): { text: string; more: string } | null {
  const u = useOf(model, taskId);
  if (!u) return null;
  const shares = u.shares
    .flatMap((s) => [
      { pct: s.week, of: `the week of ${model.account(s.accountId).name}` },
      { pct: s.fiveHours, of: `the 5 hours of ${model.account(s.accountId).name}` },
    ])
    .flatMap((s) => (s.pct === null ? [] : [{ pct: s.pct, text: `${shareText(s.pct)} of ${s.of}` }]))
    .sort((a, b) => b.pct - a.pct);
  const more = [`Today: ${sumText(u.today, true)}`, `Since Monday: ${sumText(u.week, true)}`, ...shares.map((s) => `Took ${s.text}`)];
  return { text: `Today ${sumText(u.today)}${shares[0] ? `; ${shares[0].text}` : ''}`, more: more.join('\n') };
}

const KINDS: Record<ProgressKind, string> = { commit: 'a commit', file: 'a changed file', check: 'a check with a new result', answer: 'an answer to another chat', decision: 'a decision of yours' };

// The last thing that moved it, or why it is busy without progress. Null: nothing is known.
export function progressText(model: Model, taskId: Id): { text: string; more: string; stalled: boolean } | null {
  const p = progressOf(model, taskId);
  if (!model.offline && p?.stalled) return { text: `Busy without progress since ${clock(p.stalled.since, model.now)}: ${p.stalled.why}`, more: p.last ? `Last progress: ${KINDS[p.last.kind]}, ${p.last.text}` : '', stalled: true };
  if (!p?.last) return null;
  return { text: `Last progress ${clock(p.last.at, model.now)}: ${KINDS[p.last.kind]}`, more: p.last.text, stalled: false };
}
