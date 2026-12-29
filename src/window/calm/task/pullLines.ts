// What a task says of its open pull request, from what GitHub said of it. A tick only for what is certain now. Pure.
import type { PullComment, PullLate, PullReview, PullSaid } from '../../../shared/protocol';
import { literal } from '../../../shared/literal';
import { cutTo, named } from '../../../shared/text';
import { clock } from '../../model';
import type { Is } from './words';

export interface Line {
  text: string;
  is?: Is;
  asks?: true; // somebody asked for changes
}

const many = (n: number, one: string, more: string) => (n === 1 ? `1 ${one}` : `${n} ${more}`);
const who = (by: readonly string[]): string => named(by.map(literal));

const WHEN = { last: '', before: ', before the last push', elsewhere: ', for a commit that is not here' };

export function checksLine({ checks: c, is }: Pick<PullSaid, 'checks' | 'is'>): Line {
  const line = (text: string, sign: Is): Line => ({ text: text + WHEN[is], is: sign === 'good' && is !== 'last' ? 'open' : sign });
  const n = c.failed.length;
  if (n && c.running) return line(`${many(n, 'check', 'checks')} failed on GitHub, ${c.running} still ${c.running === 1 ? 'runs' : 'run'}`, 'bad');
  if (n) return line(c.count === 1 ? '1 check failed on GitHub' : `${n} of ${c.count} checks failed on GitHub`, 'bad');
  if (!c.count) return { text: `GitHub ${c.unread ? 'did not show the' : 'has no'} checks for ${{ last: 'this commit', before: 'the commit before the last push', elsewhere: 'its last commit, which is not here' }[is]}` };
  if (c.running) return line(`Checks run on GitHub: ${c.count - c.running} of ${c.count} are done`, 'open');
  if (c.unread) return line(`None of the ${c.count} checks that the app read failed on GitHub, but there are more`, 'open');
  if (c.passed === c.count) return line(c.count === 1 ? 'The check passed on GitHub' : `All ${c.count} checks passed on GitHub`, 'good');
  if (c.skipped === c.count) return line(c.count === 1 ? 'The check was skipped on GitHub' : `All ${c.count} checks were skipped on GitHub`, 'open');
  const rest = [
    c.skipped && many(c.skipped, 'was skipped', 'were skipped'),
    c.cancelled && many(c.cancelled, 'was cancelled', 'were cancelled'),
    c.asks && many(c.asks, 'waits for somebody there', 'wait for somebody there'),
    c.unclear && many(c.unclear, 'has no result', 'have no result'),
  ].filter(Boolean);
  return line([`${c.passed ? many(c.passed, 'check', 'checks') : 'No check'} passed on GitHub`, ...rest].join(', '), c.passed && c.passed + c.skipped === c.count ? 'good' : 'open');
}

// The same with the names, where some failed: how many of how many stands behind it (checksLine).
export const failedLine = ({ checks: c, is }: Pick<PullSaid, 'checks' | 'is'>): string => `${named(c.failed.map((x) => literal(x.name)))} failed on GitHub${c.running ? `, ${c.running} still ${c.running === 1 ? 'runs' : 'run'}` : ''}${WHEN[is]}`;

export function reviewLines({ reviews, needsReview, is: at, hidden }: Pick<PullSaid, 'reviews' | 'needsReview' | 'is' | 'hidden'>): Line[] {
  const of = (is: PullReview['is'], before: boolean) => reviews.filter((r) => r.is === is && (r.before || at === 'before') === before).map((r) => r.by);
  const lines = [false, true].flatMap((before): Line[] => {
    const [asks, approved] = [of('changes', before), of('approved', before)];
    const when = WHEN[before ? 'before' : at];
    return [...(asks.length ? [{ text: `${who(asks)} asked for changes${when}`, is: 'open' as const, ...(when ? {} : { asks: true as const }) }] : []), ...(approved.length ? [{ text: `Approved by ${who(approved)}${when}`, is: when ? ('open' as const) : ('good' as const) }] : [])];
  });
  if (!lines.length && needsReview) lines.push({ text: 'It still needs a review', is: 'open' });
  return hidden.includes('reviews') ? [...lines, { text: `GitHub did not show ${reviews.length ? 'all' : 'the'} reviews` }] : lines;
}

export function commentsLine({ comments, more, hidden }: Pick<PullSaid, 'comments' | 'more' | 'hidden'>): string {
  const unknown = hidden.includes('comments');
  if (comments.length) return `${more || unknown ? 'At least ' : ''}${many(comments.length, 'open comment', 'open comments')}`;
  return unknown ? 'GitHub did not show the comments' : 'No open comment among the newest ones, which the app read';
}

// The first words of a comment that say something: many begin with marks that only a machine reads. In the box all of it stands.
export function gistOf(c: PullComment): string {
  const words = cutTo(c.said[0]!.text, 2_000).replace(/<!--[^]*?(?:-->|$)/g, ' ').replace(/<[^>\n]*>/g, ' ').replace(/[*_#`|]+/g, '');
  return literal(cutTo(words.split('\n').map((l) => l.trim()).find((l) => /[\p{L}\p{N}]/u.test(l)) ?? '…', 300));
}

// why: what he can do so that GitHub is asked again.
export function whenLine(at: string | undefined, late: PullLate | null, why: string | null = null): string {
  if (!late) return at ? `As GitHub said at ${clock(at)}.` : '';
  const from = at ? ` This is from ${clock(at)}.` : '';
  if (why) return why + from;
  if (!late.limit) return `GitHub did not answer at ${clock(late.at)}.${from}`;
  return `GitHub's limit for your account is used up${late.limit.until ? ` until ${clock(late.limit.until)}` : ''}.${from}`;
}
