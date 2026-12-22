// How much of an account is used, in sentences: Settings, and wherever an account is shown by itself.
import { limitsText, clock, resetTime, type Model } from '../../model';
import { paceWords } from '../../accountWords';
import { fullUntil } from '../../home';
import type { Account } from '../../../shared/protocol';

const OF: Record<string, string> = { week: 'the week', '5h': 'these 5 hours' };

// "60% of the week used, free again Tue 17:00". The week first, so that two accounts can be compared; what is used up before it.
export function useWords(model: Model, a: Account): string[] {
  if (a.provider === 'local' || a.signedIn === false || a.installed === false) return [];
  const { parts, asOf, none } = limitsText(a, model.limits(a.id), model.now);
  const full = fullUntil(model, a);
  const now = parts.filter((p) => !p.resetsAt || Date.parse(p.resetsAt) > model.now); // a window that is over says nothing about the next one
  const said = [...now]
    .sort((x, y) => Number(y.left === 0) - Number(x.left === 0) || Number(y.label === 'week') - Number(x.label === 'week'))
    .map((p) => {
      const of = OF[p.label] ?? p.label;
      const again = p.resetsAt ? `, free again ${resetTime(p.resetsAt, model.now)}` : '';
      return p.left === 0 ? `${of[0]!.toUpperCase()}${of.slice(1)} ${p.label === 'week' ? 'is' : 'are'} used up${again}` : `${100 - p.left}% of ${of} used${again}`;
    });
  // Refused by its vendor, though no limit says that it is used up.
  if (full !== null && !now.some((p) => p.left === 0)) said.unshift(full ? `Full, free again ${resetTime(full, model.now)}` : 'Full');
  if (full === null) said.push(...paceWords(model, a).map((p) => `At this pace ${p.limit.model ? `${p.label} is ` : ''}${p.short}`));
  if (!said.length) return [none === 'limits not reported' ? 'Its use is not reported' : 'Its use is not known yet'];
  return asOf ? [...said, `As of ${clock(asOf)}`] : said;
}
