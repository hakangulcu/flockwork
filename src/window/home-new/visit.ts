// When he was on Home, and what he put away there: kept across restarts.
import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { Id } from '../../shared/protocol';
import type { Model } from '../model';
import { useInFront } from '../state/looks';
import { MOST_OPENED, openedLooks } from '../state/opened';
import { read, write } from '../state/sizes';
import { forgets, putAway, type Away, type Noticed } from './noticed';

const texts = (key: string): string[] => {
  const was = read(key);
  return Array.isArray(was) ? was.filter((x) => typeof x === 'string') : [];
};

// What he put away of what the app noticed. The app goes through it with each piece of news, whatever page shows: what is over
// while he is elsewhere is over too.
const AWAY = 'home:away';
let away: Away | null = null;
const listeners = new Set<() => void>();
const awayNow = (): Away => (away ??= texts(AWAY));
const onAway = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
function changeAway(f: (was: Away) => Away): void {
  const next = f(awayNow());
  if (next === away) return;
  write(AWAY, (away = next.slice(-MOST_OPENED)));
  listeners.forEach((x) => x());
}
export const useAway = (): Away => useSyncExternalStore(onAway, awayNow, awayNow);
export const awayFromHome = (x: Pick<Noticed, 'key' | 'matter'>): void => changeAway((was) => putAway(was, x));
export const useForgets = (model: Model | null): void => useEffect(() => void (model && changeAway((was) => forgets(was, model))), [model]);

// He comes to Home when it opens, and when he is back at the window after a while (since). came: when. been: when he was there last
// before that. opened, looks: what he had opened by then. What he opens or answers from now on keeps its place until he comes again.
export interface Visit {
  since: string;
  came: number;
  been: number;
  opened: ReadonlySet<string>;
  looks: ReadonlySet<Id>;
}
const BEEN = 'home:been';
export function useVisit(since: string, opened: ReadonlySet<string>, now: number): Visit {
  const visit = useRef<Visit | null>(null);
  if (visit.current?.since !== since) {
    const at = Number(read(BEEN));
    visit.current = { since, came: now, been: at > 0 ? Math.min(at, now) : Date.parse(since), opened, looks: openedLooks() };
  }
  const minute = Math.floor(now / 60_000);
  const front = useInFront('home'); // a chat in full size or Settings can lie over it
  useEffect(() => {
    if (front && document.hasFocus()) write(BEEN, Date.now());
  }, [minute, since, front]);
  return visit.current;
}
