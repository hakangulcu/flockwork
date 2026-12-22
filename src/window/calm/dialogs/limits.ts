// What is left of an account, in a few words, where one is chosen for a chat. The limit of which the least is left counts: the
// others stand in `all`.
import { accountWords, leftWords, modelUsedUp, nextThere, paceWords, triesAgain, usedUpNow } from '../../accountWords';
import { fullUntil } from '../../home';
import { LOW_LEFT, Model, clock, limitsText, modelLimitLabel, resetTime } from '../../model';
import { claudeModelKey } from '../../../shared/models';
import type { Account, Id } from '../../../shared/protocol';

export interface Left {
  text: string; // "60% of the week left"
  is: 'room' | 'low' | 'full' | 'unknown';
  left: number; // in percent, -1: nobody knows
  all: string;
}

const until = (iso: string, now: number) => resetTime(iso, now).replace(/^at /, '');

export function leftOf(model: Model, a: Account): Left {
  const all = leftWords(model, a).map((x) => x.text).join(', ');
  if (a.provider === 'local') return { text: accountWords(model, a).text, is: 'room', left: 100, all };
  const out = usedUpNow(model, a);
  if (out) return { text: `U${out.slice(1)}`, is: 'full', left: 0, all };
  const { parts, asOf, none } = limitsText(a, model.limits(a.id), model.now);
  const least = parts.filter((x) => !x.resetsAt || Date.parse(x.resetsAt) > model.now).sort((x, y) => x.left - y.left)[0];
  if (!least) return { text: none ? none[0]!.toUpperCase() + none.slice(1) : 'Limit not known now', is: 'unknown', left: -1, all };
  const pace = paceWords(model, a).find((p) => !p.limit.model);
  if (pace) return { text: `${least.left}% left, ${pace.short} at this pace`, is: 'low', left: least.left, all };
  const low = least.left < LOW_LEFT;
  const text = `${least.left}% of ${least.label === 'week' ? 'the week' : '5 hours'} left${low && least.resetsAt ? `, until ${until(least.resetsAt, model.now)}` : ''}`; // when it is little, one wants to know for how long
  return { text: asOf ? `${text}, as of ${clock(asOf)}` : text, is: low ? 'low' : 'room', left: least.left, all };
}

// The one with the most left, but not `not`; null when none has any for certain.
export function roomiest(model: Model, accounts: readonly Account[], not?: string): Account | null {
  const free = accounts.filter((a) => a.id !== not && a.provider !== 'local').map((a) => ({ a, l: leftOf(model, a) }));
  return free.filter(({ l }) => l.is === 'room').sort((x, y) => y.l.left - x.l.left)[0]?.a ?? null;
}

// What one should know before work goes to this account with this model; null: nothing. at: the project and the task of that work.
export function warningOf(model: Model, a: Account, modelId?: string, at: { projectId: Id | null; taskId?: Id | null } = { projectId: null }): { text: string; full: boolean } | null {
  const l = leftOf(model, a);
  const out = usedUpNow(model, a);
  if (out) return { text: `${a.name} is ${out}. ${nextThere(model, !!fullUntil(model, a), at, triesAgain(model, a, null, at))}`, full: true };
  const key = modelId && a.provider === 'claude' ? claudeModelKey(modelId, a.models) : null;
  const own = key ? model.limits(a.id)?.models?.[key] : undefined;
  if (own && (!own.resetsAt || Date.parse(own.resetsAt) > model.now)) {
    const left = own.blockedUntil && Date.parse(own.blockedUntil) > model.now ? 0 : 100 - Math.round(own.usedPct ?? 0);
    const ends = own.resetsAt ? ` until ${until(own.resetsAt, model.now)}` : '';
    if (left <= 0) {
      const { says, until: ends } = modelUsedUp(model, a, key!);
      return { text: `${says} ${nextThere(model, !!ends, at, triesAgain(model, a, key, at))}`, full: true };
    }
    if (left < LOW_LEFT) return { text: `${modelLimitLabel(key!)} has ${left}% left on ${a.name}${ends}.`, full: false };
  }
  const pace = paceWords(model, a).find((p) => !p.limit.model || p.limit.model === key);
  if (pace) return { text: pace.says, full: false };
  return l.is === 'low' ? { text: `${a.name} has only ${l.text}.`, full: false } : null;
}
