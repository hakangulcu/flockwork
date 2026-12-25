// The window opens where he was, also after a restart. What is gone by then is not looked for: Home shows. A project or a chat of
// a terminal is found again only after a while: until then Home shows too, and his place comes back unless he went on by himself.
import { useEffect, useRef } from 'react';
import type { AppState } from '../../shared/protocol';

export interface Spot {
  page: 'home' | 'map' | 'switches';
  view: string | null; // a project, or 'all'
}
export interface Way {
  to: Spot | null; // null: he is there, or somewhere else by his own will
  atHome: boolean; // until it is found
}

const DONE: Way = { to: null, atHome: false };

// opens: something shows beside the page. gone: what showed there is no more.
export function further(way: Way, app: Pick<AppState, 'projects' | 'readsOpenChats'>, now: Spot, { opens, gone }: { opens: boolean; gone: boolean }): { way: Way; go: 'home' | 'back' | null } {
  const { to, atHome } = way;
  if (!to) return { way, go: null };
  const there = to.page === 'home' || !to.view || to.view === 'all' || app.projects.some((p) => p.id === to.view);
  const comes = !!app.readsOpenChats;
  if (atHome) {
    if (now.page !== 'home' || opens) return { way: DONE, go: null };
    return there ? { way: DONE, go: 'back' } : { way: comes ? way : DONE, go: null };
  }
  if (now.page !== to.page || now.view !== to.view) return { way: DONE, go: null };
  if (!there) return { way: comes ? { to, atHome: true } : DONE, go: 'home' };
  if (gone) return { way: DONE, go: 'home' };
  return { way: opens || !comes ? DONE : way, go: null };
}

export function useArrival<S extends Spot>(app: AppState | null, now: S, { onHome, onBack, ...shows }: { opens: boolean; gone: boolean; onHome(): void; onBack(at: S): void }): void {
  const way = useRef<Way>({ to: now, atHome: false });
  useEffect(() => {
    if (!app || !way.current.to) return;
    const to = way.current.to as S;
    const next = further(way.current, app, now, shows);
    way.current = next.way;
    if (next.go === 'home') onHome();
    else if (next.go === 'back') onBack(to);
  });
}
