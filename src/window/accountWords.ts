// An account in the words of Settings: how it stands, in a few of them.
import { accountProblem, usedAccount, type Account, type Chat } from '../shared/protocol';
import { fullUntil } from './home';
import { IN_CLAUDE_APP, LOW_LEFT, Model, clock, limitsText, resetTime, until } from './model';
import { asSettings } from './settingsName';

export function problemOf(a: Parameters<typeof accountProblem>[0]): { what: string; fix: string } | null {
  const p = accountProblem(a);
  return p && { what: p.what, fix: asSettings(p.fix) };
}

export const EXPIRY_WARN_MS = 24 * 60 * 60_000;
const capital = (s: string) => s[0]!.toUpperCase() + s.slice(1);

export const signInExpired = (a: Account, now: number): boolean => a.provider !== 'local' && !!(a.signedIn && a.loginExpiresAt && Date.parse(a.loginExpiresAt) <= now);

// Can the user sign it in now? Not while its CLI is missing or it already does so.
export const canSignIn = (a: Account, now: number): boolean =>
  a.provider !== 'local' && a.installed !== false && !a.auth && (a.signedIn !== true || signInExpired(a, now));

const fullWords = (until: string, now: number) => (until ? `Full until ${resetTime(until, now).replace(/^at /, '')}` : 'Full');

// tone: it cannot be used as it is (stuck), or there is something to look at (needs).
export function accountWords(model: Model, a: Account): { text: string; tone?: 'needs' | 'stuck' } {
  if (a.auth) return { text: a.auth.kind === 'signing_in' ? 'Signing in…' : 'Signing out…' };
  const local = a.provider === 'local';
  if (a.installed === null && (local ? !a.localStatus : a.signedIn === null)) return { text: 'Checking…' };
  const problem = problemOf(a);
  if (problem) return { text: capital(problem.what.replace(`${a.name} is `, '').replace(`${a.name} `, '')), tone: 'stuck' };
  if (signInExpired(a, model.now)) return { text: 'Sign-in expired', tone: 'stuck' };
  const sharing = model.app.setup?.accounts[a.id];
  const warning = a.securityWarning ?? sharing?.warning;
  if (warning) return { text: warning, tone: 'needs' };
  if (sharing?.needsReview) return { text: 'Choose what it shares', tone: 'needs' };
  if (sharing?.unansweredCapabilities.length) return { text: 'There is a new sharing option', tone: 'needs' };
  const full = fullUntil(model, a);
  if (full !== null) return { text: fullWords(full, model.now), tone: 'stuck' };
  if (local) return { text: a.localStatus?.activeTurns ? `Ready, ${a.localStatus.activeTurns} of ${a.local?.maxConcurrent ?? 1} turns at work` : 'Ready' };
  const left = a.loginExpiresAt ? Date.parse(a.loginExpiresAt) - model.now : null;
  if (left !== null && left > 0 && left <= EXPIRY_WARN_MS) return { text: `Sign-in expires in ${until(a.loginExpiresAt!, model.now)}`, tone: 'needs' };
  if (a.signedIn === null) return { text: 'Could not check its sign-in', tone: 'needs' };
  if (sharing?.separate) return { text: 'Signed in, kept separate' };
  const shares = (x: Account) => {
    const s = model.app.setup?.accounts[x.id];
    return !!s?.isSecondary && !s.separate && (s.settings.on || s.tools.on);
  };
  if (shares(a)) {
    const main = model.accounts.find((x) => x.provider === a.provider && x.configDir === null);
    return { text: `Signed in, uses the settings of ${main?.name ?? sharing!.primaryFolder}` };
  }
  if (a.configDir === null && model.accounts.some((x) => x.provider === a.provider && shares(x))) return { text: 'Signed in, shares its settings' };
  return { text: 'Signed in' };
}

// What is left of one limit, as the bottom line says it. tone: the class of its colour.
export const howMuch = (left: number): { says: string; tone?: 'low' | 'out' } =>
  left === 0 ? { says: 'full', tone: 'out' } : left < LOW_LEFT ? { says: `${left}% left`, tone: 'low' } : { says: `${left}%` };

// The same for all of an account, where one is chosen: the limit of which the least is left first. Until when it is full
// stands in place of the limits that are used up.
export function leftWords(model: Model, a: Account): { text: string; tone?: 'low' | 'out' }[] {
  if (a.provider === 'local') return [{ text: accountWords(model, a).text }];
  const { parts, asOf, none } = limitsText(a, model.limits(a.id), model.now);
  const full = fullUntil(model, a);
  return [
    ...(full !== null ? [{ text: fullWords(full, model.now), tone: 'out' as const }] : []),
    ...parts
      .filter((x) => full === null || x.left > 0)
      .sort((x, y) => x.left - y.left)
      .map((x) => ({ text: `${x.label} ${howMuch(x.left).says}`, tone: howMuch(x.left).tone })),
    ...(none && full === null ? [{ text: none }] : []),
    ...(asOf ? [{ text: `as of ${clock(asOf)}` }] : []),
  ];
}

// Whose limits a chat uses, where that matters.
export const accountText = (model: Model, c: Chat): string => (usedAccount(c) ? model.accountOf(c).name : `${IN_CLAUDE_APP.name}, may run on another account`);
