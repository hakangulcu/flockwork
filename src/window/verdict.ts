// What the window knows of a task, for its one verdict (shared/verdict.ts): Home, the page of the task, All projects, the map and the
// small window all take it from here, and add nothing to its words.
import { useRef } from 'react';
import { leadOf } from '../shared/lead';
import { asksHim } from '../shared/map-data';
import type { Chat, IsoTime, Task, Unheard } from '../shared/protocol';
import { failedSinceOrder, nameOf, silentFor } from '../shared/says';
import { verdictOf, type Facts, type Verdict } from '../shared/verdict';
import { limitSays } from './accountWords';
import { openOf, uncheckedLine } from './calm/task/unheardLines';
import { isSilent } from './counts';
import { clock, freeMoveAccount, isWorking, span, type Model } from './model';
import { dayOf } from './projects/columns';
import { taskAsk } from './trust';
import { haltedAt, waitsSince } from './waitsSince';

// Not where he switched the look off, a rule forbids it, or there was no report.
function uncheckedOf(u: Unheard | undefined, never: boolean): string | null {
  const says = uncheckedLine(u, never);
  return !says || (u && ['off', 'rules', 'none'].includes(u.why ?? '')) ? null : says === 'The reports were not checked' ? 'the reports were not checked' : 'not all reports were checked';
}

export function verdictIn(model: Model, t: Task, merge: Facts['merge']): Verdict {
  const { now } = model;
  const own = model.chats.filter((c) => c.taskId === t.id);
  const coder = own.find((c) => c.id === t.coderChatId);
  const oldest = (of: (c: Chat) => number | null) => own.flatMap((c) => of(c) ?? []).sort((a, b) => a - b)[0] ?? null;
  const asks = own.filter((c) => asksHim(c) && !model.cutOff(c));
  const broke = own.find((c) => c.state === 'crashed' && model.needsYou(c));
  const cut = own.find((c) => model.cutOff(c));
  const limit = own.find((c) => c.state === 'account_limit' && !c.closedAt);
  const silent = own.find((c) => isSilent(c) && !c.closedAt);
  const halted = coder && haltedAt(coder);
  const { unheard: looks } = model.app;
  return verdictOf({
    task: t,
    coder: coder ? nameOf(coder) : null,
    asks: { names: asks.map(nameOf), since: oldest((c) => (asks.includes(c) ? waitsSince(c, false, model.transcripts[c.id]) : null)) },
    failed: broke ? { name: nameOf(broke), at: broke.words?.failed?.at ?? broke.lastTurnAt, outside: !!broke.found || broke.openElsewhere } : null,
    cut: cut ? { name: nameOf(cut), at: cut.words?.cutAt ?? null } : null,
    untrusted: taskAsk(model, model.project(t.projectId)) ? (model.project(t.projectId)?.name ?? '') : null,
    works: own.some((c) => (isWorking(c) || c.state === 'starting' || c.state === 'waiting_for_chat') && !isSilent(c)),
    held: limit ? { is: 'limit', says: limitSays(model, limit), move: freeMoveAccount(model, limit)?.name ?? null } : silent ? { is: 'silent', says: silentFor(span(now - Date.parse(silent.quietSince!))), move: null } : null,
    agentsFailed: failedSinceOrder(own).length,
    unread: !!model.app.readsOpenChats, // one that ended in a terminal while the app was closed is not here yet
    stopped: halted ? { name: nameOf(coder), at: halted } : null,
    unheard: openOf(t.unheard).length,
    unchecked: uncheckedOf(t.unheard, !leadOf(own) && !!looks && (looks.on || !!looks.fixed)),
    restedAt: coder?.lastTurnAt ?? null,
    merge,
    clock: (at: IsoTime) => dayOf(at, now, (x) => clock(x, now)).replace('Yesterday', 'yesterday'),
    span,
    now,
  });
}

// What counts as ready, wherever a number of them stands: also with a reason behind it, as each row says it.
export const isReady = ({ verdict }: { verdict: Verdict }): boolean => verdict.kind === 'ready';

// Did only what is known of its checks change? That is read after the work, and is no reason to ask git again.
export function onlyChecks(was: Task | undefined, t: Task | undefined): boolean {
  const said = (x: Task | undefined) => JSON.stringify(x && { ...x, checks: undefined });
  return !!was && !!t && JSON.stringify(was.checks) !== JSON.stringify(t.checks) && said(was) === said(t);
}
// The task as it was, until something else of it changes.
export function useWork<T extends Task | undefined>(t: T): T {
  const was = useRef(t);
  if (was.current !== t && !onlyChecks(was.current, t)) was.current = t;
  return was.current;
}
