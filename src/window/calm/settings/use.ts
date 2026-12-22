// How much of an account is left, in sentences: Settings, and wherever an account is shown by itself.
import { limitsText, clock, resetTime, type Model } from '../../model';
import { nextThere, paceWords, triesAgain, usedUpNow, usedUpUntil } from '../../accountWords';
import { fullUntil } from '../../home';
import type { Account } from '../../../shared/protocol';

const OF: Record<string, string> = { week: 'the week', '5h': 'these 5 hours' };

// "40% of the week left, resets Tue 17:00". The week first, so that two accounts can be compared; what is used up before it,
// and what its chats do then.
export function useWords(model: Model, a: Account): string[] {
  if (a.provider === 'local' || a.signedIn === false || a.installed === false) return [];
  const { parts, asOf, none } = limitsText(a, model.limits(a.id), model.now);
  const out = usedUpNow(model, a);
  const now = parts.filter((p) => !p.resetsAt || Date.parse(p.resetsAt) > model.now); // a window that is over says nothing about the next one
  const said = [...now]
    .sort((x, y) => Number(y.left === 0) - Number(x.left === 0) || (x.left === 0 ? (x.resetsAt ?? '').localeCompare(y.resetsAt ?? '') : 0) || Number(y.label === 'week') - Number(x.label === 'week'))
    .map((p) => {
      const of = OF[p.label] ?? p.label;
      const resets = p.resetsAt ? `, resets ${resetTime(p.resetsAt, model.now)}` : '';
      return p.left === 0 ? `${of[0]!.toUpperCase()}${of.slice(1)} ${p.label === '5h' ? 'are' : 'is'} ${usedUpUntil(p.resetsAt, model.now)}` : `${p.left}% of ${of} left${resets}`;
    });
  if (out) {
    const until = fullUntil(model, a);
    const none = now.filter((p) => p.left === 0);
    // Refused by its vendor, though no limit says that it is used up, or not for so long.
    const refused = none.some((p) => (p.resetsAt ?? '') === until) ? [] : [`U${out.slice(1)}`];
    said.splice(none.length, 0, ...refused, nextThere(model, !!until, undefined, triesAgain(model, a)).replace(/\.$/, ''));
  }
  if (!out) said.push(...paceWords(model, a).map((p) => `At this pace ${p.limit.model ? `${p.label} is ` : ''}${p.short}`));
  if (!said.length) return [none === 'limits not reported' ? 'It does not say how much is left' : 'What is left is not known yet'];
  return asOf ? [...said, `As of ${clock(asOf)}`] : said;
}
