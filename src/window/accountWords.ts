// An account in the words of Settings: how it stands, in a few of them.
import { paceNow } from '../engine/pace';
import { claudeModelKey } from '../shared/models';
import { accountProblem, usedAccount, type Account, type AccountLimits, type Chat, type Id, type LimitHandoverRule, type LimitPace, type ModelLimit } from '../shared/protocol';
import { modelOn, usedUp } from '../shared/says';
import { counted, fullUntil } from './home';
import { IN_CLAUDE_APP, LOW_LEFT, Model, clock, effectiveRules, isWorking, limitsText, modelLimitLabel, resetTime, span, until } from './model';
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

/* ---------- used up ---------- */

// When what refused a turn has room again. Null: it did not, or nobody has said so.
export const blockEnds = (l: AccountLimits | ModelLimit | undefined): string | null => (l?.blockedGuess ? null : (l?.blockedUntil ?? null));
// "used up until 5:34 PM", of another day "used up until Fri 5:34 PM"; until: '' or null when nobody knows.
export const usedUpUntil = (until: string | null, now: number): string => usedUp(until ? resetTime(until, now).replace(/^at /, '') : '');
// The same of an account as it is now; null: it has room.
export function usedUpNow(model: Model, a: Account): string | null {
  const until = fullUntil(model, a);
  return until === null ? null : usedUpUntil(until, model.now);
}

// The same of a model on it that is used up.
export function modelUsedUp(model: Model, a: Account, key: string): { until: string | null; says: string } {
  const l = model.limits(a.id)?.models?.[key];
  const until = [blockEnds(l), l && l.usedPct! >= 100 ? l.resetsAt : null].filter((x): x is string => !!x && Date.parse(x) > model.now).sort().at(-1) ?? null;
  return { until, says: `${modelOn(key, a.name)} is ${usedUpUntil(until, model.now)}.` };
}

// A limit whose end nobody knows, without a rule: the app tries what he wrote again (engine/limits.ts, limitOver), but no cut turn.
const TRIED = 'is tried every 5 minutes; a turn that was cut off waits for you to write.';

type Place = { projectId: Id | null; taskId?: Id | null };
// Does this rule let a chat at its limit go on by itself?
const alone = (rule: LimitHandoverRule | null | undefined): boolean => !!rule && rule.mode !== 'off' && rule.accounts.length > 0;
const goesOnAlone = (model: Model, { projectId, taskId = null }: Place): boolean => alone(effectiveRules(model.app.rules, projectId, taskId).handover);

// The state of a chat at its limit, in the words of the map and the list: "Used up until 5:34 PM", or USED_UP alone when nobody knows.
export const USED_UP = capital(usedUp(''));
export const limitEnds = (model: Model, c: Chat): string | null => {
  const at = model.limitReset(c);
  return at && Date.parse(at) > model.now ? at : null;
};
export const limitSays = (model: Model, c: Chat): string => capital(usedUpUntil(limitEnds(model, c), model.now));

// Of a chat at its limit: what is used up, and what happens then. At its start the app starts nothing by itself (engine/limits.ts,
// roomAgain), so it must be open.
export function limitWords(model: Model, c: Chat): { says: string; next: string } {
  const until = limitEnds(model, c);
  const tries = !until && c.limitResetsAt && Date.parse(c.limitResetsAt) > model.now ? ` The app tries again ${resetTime(c.limitResetsAt, model.now)}.` : '';
  const says = `${modelOn(c.limitModel, model.accountOf(c).name)} is ${usedUpUntil(until, model.now)}.`;
  if (c.found || c.openElsewhere) return { says, next: until ? 'It can go on then.' : 'It can go on once its account has room again.' };
  if (goesOnAlone(model, c)) return { says, next: `It goes on by itself ${until ? 'then, or sooner if another account has room' : 'as soon as an account has room'}.${tries} The app must be open then.` };
  if (model.goesOnAtNight(c)) return { says, next: `It goes on by itself ${until ? 'then' : 'as soon as its account has room'}.${tries} The app must be open then.` };
  if (until) return { says, next: 'Write to it then: it does not start by itself.' };
  return { says, next: `It is not known when it can go on. ${c.limitGuess ? 'It does not start by itself.' : `What you wrote to it ${TRIED}`}` }; // a guess: another chat wrote to it, and it was not refused itself
}

// An account, or a model on it, is used up and nobody has said until when: when the app tries it again. Only where a chat stands
// at that limit, or would (at), and the rules or Night mode let it go on: nothing else is tried.
export function triesAgain(model: Model, a: Account, key: string | null = null, at?: Place): string | null {
  const l = key ? model.limits(a.id)?.models?.[key] : model.limits(a.id);
  if (!l?.blockedGuess || !l.blockedUntil || Date.parse(l.blockedUntil) <= model.now || (key ? modelUsedUp(model, a, key).until : fullUntil(model, a))) return null;
  const night = !!model.app.night?.since;
  const waits = (c: Chat) => c.state === 'account_limit' && c.accountId === a.id && (c.limitModel ?? null) === key && model.live(c) && !c.found && !c.openElsewhere && (goesOnAlone(model, c) || model.goesOnAtNight(c));
  return (at ? goesOnAlone(model, at) || night : model.chats.some(waits)) ? `The app tries again ${resetTime(l.blockedUntil, model.now)}.` : null;
}

// The same for the chats of an account that is used up. at: one place, for a chat that would start there; else all of them,
// for which the rules can differ. In Night mode all go on, but only by the rules on another account. known: is it known until when. tries: triesAgain.
export function nextThere(model: Model, known: boolean, at?: Place, tries?: string | null): string {
  const then = known ? 'then' : 'once it has room';
  const open = `${tries ? `${tries} ` : ''}The app must be open then.`;
  const night = !!model.app.night?.since;
  if (at && (night || goesOnAlone(model, at))) return `A chat there goes on by itself ${then}${goesOnAlone(model, at) ? ', or sooner if another account has room' : ''}. ${open}`;
  if (at) return known ? 'A chat there does not start by itself: write to it then.' : 'What you write to a chat there is tried at once, and then every 5 minutes.';
  const all = [goesOnAlone(model, { projectId: null }), ...model.app.rules.flatMap((r) => (r.scope.level !== 'app' && r.handover ? [alone(r.handover)] : []))];
  if (all.every(Boolean)) return `Its chats go on by themselves ${then}, or sooner if another account has room. ${open}`;
  if (night) return `Its chats go on by themselves ${then}. ${open}`;
  if (all.some(Boolean)) return `Some of its chats go on by themselves ${then}, as your rules for limits say.${tries ? ` ${tries}` : ''}`;
  return known ? 'Write to its chats then: they do not start by themselves.' : `What you wrote to its chats ${TRIED}`;
}

/* ---------- how it stands ---------- */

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
  const out = usedUpNow(model, a);
  if (out) return { text: capital(out), tone: 'stuck' };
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
  left === 0 ? { says: usedUp(''), tone: 'out' } : left < LOW_LEFT ? { says: `${left}% left`, tone: 'low' } : { says: `${left}%` };

// The limits of an account that will be used up before they reset, the first one in front. short: "used up by 15:40"; says: all
// of it.
export function paceWords(model: Model, a: Account): { limit: LimitPace; label: string; short: string; says: string }[] {
  return paceNow(model.limits(a.id), model.now).map((limit) => {
    const label = limit.model ? modelLimitLabel(limit.model) : limit.window === 'weekly' ? 'week' : '5h';
    const short = `${usedUp('')} by ${resetTime(limit.fullAt, model.now).replace(/^at /, '')}`;
    const n = model.chats.filter((c) => usedAccount(c) === a.id && isWorking(c) && (!limit.model || claudeModelKey(c.model, a.models) === limit.model)).length;
    const early = span(Date.parse(limit.resetsAt) - Date.parse(limit.fullAt)).replace(/ min$/, ' minutes');
    const says = `At this pace ${limit.model ? `${label} on ` : ''}${a.name} is ${short}, ${early} before ${limit.model || limit.window === 'weekly' ? 'its week' : 'it'} resets.${n ? ` ${counted(n, 'chat')} ${n === 1 ? 'works' : 'work'} on it.` : ''}`;
    return { limit, label, short, says };
  });
}

// The same for all of an account, where one is chosen: the limit of which the least is left first. Until when it is used up
// stands in place of the limits that are used up.
export function leftWords(model: Model, a: Account): { text: string; tone?: 'low' | 'out' }[] {
  if (a.provider === 'local') return [{ text: accountWords(model, a).text }];
  const { parts, asOf, none } = limitsText(a, model.limits(a.id), model.now);
  const out = usedUpNow(model, a);
  return [
    ...(out ? [{ text: capital(out), tone: 'out' as const }] : []),
    ...parts
      .filter((x) => !out || x.left > 0)
      .sort((x, y) => x.left - y.left)
      .map((x) => ({ text: `${x.label} ${howMuch(x.left).says}`, tone: howMuch(x.left).tone })),
    ...paceWords(model, a).map((p) => ({ text: `${p.limit.model ? `${p.label} ` : ''}${p.short} at this pace`, tone: 'low' as const })),
    ...(none && !out ? [{ text: none }] : []),
    ...(asOf ? [{ text: `as of ${clock(asOf, model.now)}` }] : []),
  ];
}

// Whose limits a chat uses, where that matters.
export const accountText = (model: Model, c: Chat): string => (usedAccount(c) ? model.accountOf(c).name : `${IN_CLAUDE_APP.name}, may run on another account`);
