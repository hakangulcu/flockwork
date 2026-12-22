// When a limit is used up at the pace of the last readings, if that is likely to come before it resets. All of it is pure but
// Paces, at the end, which keeps the readings of each account. What cannot be known is not said.
import { span } from '../shared/describe.js';
import { claudeModelKey, modelLimitLabel } from '../shared/models.js';
import type { Account, AccountLimits, Chat, Id, LimitPace, LimitWindow } from '../shared/protocol.js';
import { isMap, isNumber, mapOf, saved } from './saved.js';
import type { Store } from './store.js';

const MIN = 60_000;

interface Shape {
  looks: readonly [short: number, long: number]; // how far back the pace is measured
  every: number; // of readings closer together than this one is kept
  old: number; // after so long without a reading nothing is said
}
// A burst shows in the short look, a day with its pauses only in the long one. The week of a model is read less often than the
// rest, as chats do not report it.
const SHAPES: Record<LimitPace['window'], Shape> = {
  fiveHour: { looks: [20 * MIN, 60 * MIN], every: 2 * MIN, old: 20 * MIN },
  weekly: { looks: [180 * MIN, 24 * 60 * MIN], every: 15 * MIN, old: 120 * MIN },
};
const HOLDS = [2, 3] as const; // a pace seen in the short or the long look is taken to go on for so many times as long
const RISES = 3; // fewer steps up are no pace
const SURE = 0.15; // of the time to the reset has to be left once it is full, before that is said
const STEADY = 0.25; // of the time to go: a time that moves by less stays as it was said
const STEP = 5 * MIN; // the time is said in steps of this
const SAME_RESET = 15 * MIN; // two readings of one reset may differ by this
const ROUNDING = 2; // and two of one level by so many points
const SETTLES = 10 * MIN; // a lower level that all chats report for so long is the truth, not what one heard a while ago

interface Reading {
  at: number; // ms
  used: number; // 0-100
}

// One limit of an account since it last reset.
export interface Track {
  resetsAt: number;
  seen: Reading[]; // never goes down
  lowerSince: number | null;
  said: LimitPace | null;
  told: boolean; // the user had a notification
}

// The track with one more reading. asked: the CLI was asked just now; what a chat reports may be from a while ago.
export function follow(t: Track | null, window: LimitPace['window'], w: LimitWindow, at: number, asked: boolean): Track | null {
  const { looks, every } = SHAPES[window];
  if (t && (t.resetsAt <= at || t.seen.at(-1)!.at > at)) t = null; // it has reset, or the clock of the Mac went back
  const resetsAt = w.resetsAt ? Date.parse(w.resetsAt) : 0;
  if (!(resetsAt > at)) return asked ? null : t; // no window runs, or it is one that is over
  const told = !!t?.told && Math.abs(resetsAt - t.resetsAt) <= SAME_RESET;
  const anew: Track = { resetsAt, seen: [{ at, used: w.usedPct }], lowerSince: null, said: null, told };
  if (!t || resetsAt - t.resetsAt > SAME_RESET) return anew;
  const { used } = t.seen.at(-1)!;
  if (used - w.usedPct > ROUNDING || t.resetsAt - resetsAt > SAME_RESET) {
    const lowerSince = t.lowerSince ?? at;
    return asked || at - lowerSince >= SETTLES ? anew : { ...t, lowerSince };
  }
  const close = t.seen.length > 1 && at - t.seen.at(-2)!.at < every;
  const seen = (close ? t.seen.slice(0, -1) : t.seen).filter((r) => at - r.at <= looks[1] * 1.25);
  return { ...t, resetsAt, lowerSince: null, seen: [...seen, { at, used: Math.max(used, w.usedPct) }] };
}

// How long until it is full at the pace of its short or its long look; null when these readings do not say.
function toFull({ seen, said }: Track, looks: Shape['looks'], which: 0 | 1): number | null {
  const look = looks[which];
  const { at, used } = seen.at(-1)!;
  const steps = seen.filter((r) => at - r.at <= look * 1.25).flatMap((r, i, all) => (i ? [{ up: r.used - all[i - 1]!.used, took: r.at - all[i - 1]!.at }] : []));
  let up = steps.reduce((sum, s) => sum + s.up, 0);
  let took = steps.reduce((sum, s) => sum + s.took, 0);
  if (!up || (!said && steps.filter((s) => s.up > 0).length < RISES)) return null;
  // One step that stands out is a jump, as when another machine used the account too: the level counts, the pace is that of the rest.
  const [most, next] = steps.sort((a, b) => b.up - a.up);
  if (most!.up > 3 * (next?.up ?? 0)) [up, took] = [up - most!.up, took - most!.took];
  if (up <= 0 || took < looks[0] * 0.75) return null;
  const left = ((100 - used) / up) * took;
  return left <= took * HOLDS[which] * (said ? 1.5 : 1) ? left : null;
}

// What to say of it now. What was said stays until the pace is clearly another one.
export function forecast(t: Track, window: LimitPace['window'], model: string | null, now: number): LimitPace | null {
  const { looks, old } = SHAPES[window];
  const { at, used } = t.seen.at(-1)!;
  if (used >= 100 || now - at > old || t.resetsAt <= now || (t.lowerSince !== null && !t.said)) return null;
  const left = toFull(t, looks, 0) ?? toFull(t, looks, 1);
  if (left === null) return null;
  const early = t.resetsAt - at - left;
  if (early <= (t.said ? 0 : Math.max(STEP, (t.resetsAt - at) * SURE))) return null;
  const was = t.said ? Date.parse(t.said.fullAt) : 0;
  const steady = was > now && Math.abs(at + left - was) <= Math.max(STEP, (was - now) * STEADY);
  const fullAt = Math.min(steady ? was : Math.max(Math.floor((at + left) / STEP) * STEP, now + MIN), t.resetsAt);
  return { window, model, fullAt: new Date(fullAt).toISOString(), resetsAt: new Date(t.resetsAt).toISOString(), goodUntil: new Date(Math.min(at + old, fullAt)).toISOString() };
}

// What still stands of what the last reading said, the first to be full in front.
export const paceNow = (l: AccountLimits | undefined, now: number): LimitPace[] => (l?.pace ?? []).filter((p) => Date.parse(p.goodUntil) > now);

// The same in one line for the chats, which read times as list_chats gives them.
export const paceLine = (l: AccountLimits | undefined, now: number): string =>
  paceNow(l, now)
    .map((p) => `${p.model ? `${modelLimitLabel(p.model)} (weekly)` : p.window} at ${p.fullAt}, in ${span(Date.parse(p.fullAt) - now)}`)
    .join('; ');

const KEPT = 'limitPace';
const isReading = (v: unknown): v is Reading => isMap(v) && isNumber(v.at) && isNumber(v.used);
const isTrack = (v: unknown): v is Track => isMap(v) && isNumber(v.resetsAt) && Array.isArray(v.seen) && v.seen.length > 0 && v.seen.every(isReading) && (v.lowerSince === null || isNumber(v.lowerSince));
const trackKey = (window: LimitPace['window'], model: string | null): string => (model ? `model:${model}` : window);

// The tracks of all accounts, kept over restarts: a week is not known anew within minutes.
export class Paces {
  private readonly all: Record<Id, Record<string, Track>>;

  constructor(private readonly store: Pick<Store, 'setting' | 'putSetting'>) {
    const all = Object.entries(mapOf(saved(store, KEPT), isMap));
    this.all = Object.fromEntries(all.map(([id, tracks]) => [id, mapOf(tracks, isTrack)]));
  }

  // limits: with the new reading in it. models: those that it names itself; what limits has of the others is older.
  read(limits: AccountLimits, models: Record<string, LimitWindow>, now: number, asked: boolean): LimitPace[] {
    const tracks = (this.all[limits.accountId] ??= {});
    const before = Object.keys(tracks).length;
    let news = false; // a reading that stays, not one that the next takes the place of
    const limitsRead: [LimitPace['window'], string | null, LimitWindow | null][] = [
      ['fiveHour', null, limits.fiveHour],
      ['weekly', null, limits.weekly],
      ...Object.keys({ ...limits.models, ...models }).map((m): [LimitPace['window'], string, LimitWindow | null] => ['weekly', m, models[m] ?? null]),
    ];
    const out = limitsRead.flatMap(([window, model, w]) => {
      const key = trackKey(window, model);
      const was = tracks[key];
      const t = w ? follow(was ?? null, window, w, now, asked) : was;
      if (!t) {
        delete tracks[key];
        return [];
      }
      news ||= t.seen.at(-2)?.at !== was?.seen.at(-2)?.at || t.resetsAt !== was?.resetsAt;
      t.said = forecast(t, window, model, now);
      tracks[key] = t;
      return t.said ? [t.said] : [];
    });
    if (news || Object.keys(tracks).length !== before) this.keep();
    return out.sort((a, b) => a.fullAt.localeCompare(b.fullAt));
  }

  // Once per limit and reset: true the first time.
  tell(accountId: Id, p: LimitPace): boolean {
    const t = this.all[accountId]?.[trackKey(p.window, p.model)];
    if (!t || t.told) return false;
    t.told = true;
    this.keep();
    return true;
  }

  forget(accountId: Id): void {
    delete this.all[accountId];
    this.keep();
  }

  private keep(): void {
    this.store.putSetting(KEPT, JSON.stringify(this.all));
  }
}

const NEAR = 180 * MIN; // a chat at work now is hardly still at it later than that

// A notification for a limit that will cut chats at work now. stops: this chat would stop there, as no rule takes it to another
// account. elsewhere: whether new work like its own has room on another account, and whether the user can move it to one. The
// rest hear of it in the window only.
export function paceNews(l: AccountLimits, account: Account, chats: Iterable<Chat>, now: number, stops: (chat: Chat, model: string | null) => boolean, elsewhere: (chat: Chat, model: string | null) => { opens: boolean; moves: boolean }): { p: LimitPace; chat: Chat; title: string; body: string }[] {
  return paceNow(l, now).flatMap((p) => {
    if (Date.parse(p.fullAt) - now > NEAR) return [];
    const cut = [...chats].filter(
      (c) => c.accountId === account.id && (c.state === 'working' || c.state === 'waiting_for_chat') && (!p.model || claudeModelKey(c.model, account.models) === p.model) && stops(c, p.model),
    );
    if (!cut.length) return [];
    const what = p.model ? `${modelLimitLabel(p.model)} on ${account.name}` : account.name;
    const at = new Date(p.fullAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const who = cut.length > 1 ? `${cut[0]!.name} and ${cut.length - 1} more work` : `${cut[0]!.name} works`;
    const can = cut.map((c) => elsewhere(c, p.model));
    const advice = !can.some((c) => c.opens) ? '' : ` Start new chats on another account${can.some((c) => c.moves) ? ', or move one between two turns' : ''}.`;
    const early = span(Date.parse(p.resetsAt) - Date.parse(p.fullAt));
    return [{ p, chat: cut[0]!, title: `${what} will be full at ${at}`, body: `At this pace, ${early} before it resets. ${who} on it.${advice}` }];
  });
}
