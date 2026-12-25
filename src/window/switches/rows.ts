// Which row stands where, and what he pressed. While the page is open no row changes its place or its group, so that no switch
// moves under the pointer; and the presses go one after the other, as the engine takes them.
import type { Id, MixState, MixTask } from '../../shared/protocol';

export interface Places {
  ready: readonly Id[];
  not: readonly Id[];
}
// What is new comes at the end of its group. What is gone keeps its row until the page opens anew. Nothing new: the same object.
export function placesOf(was: Places | null, tasks: readonly MixTask[], isReady: (t: MixTask) => boolean): Places {
  const known = new Set([...(was?.ready ?? []), ...(was?.not ?? [])]);
  const come = tasks.filter((t) => !known.has(t.taskId));
  if (was && !come.length) return was;
  const of = (not: boolean) => come.filter((t) => isReady(t) !== not).map((t) => t.taskId);
  return { ready: [...(was?.ready ?? []), ...of(false)], not: [...(was?.not ?? []), ...of(true)] };
}

// Whether git has said that it does not go in with what is on now: "Switch all on" does not try it again.
export function staysOut({ unfit }: MixTask, { tasks, changed }: Pick<MixState, 'tasks' | 'changed'>): boolean {
  if (!unfit) return false;
  if (unfit.with === 'base') return true;
  if (unfit.with === 'files') return changed.length > 0;
  const on = unfit.others.filter((o) => tasks.some((t) => t.on && t.taskId === o.taskId)).length;
  return unfit.with === 'together' ? on === unfit.others.length : on > 0;
}

// He comes from one of two to see it running: that one goes on alone, in the place of the other one. When anything else lies in the
// folder nothing changes by itself.
export function seesAlone({ tasks, gone, problem, doing }: Pick<MixState, 'tasks' | 'gone' | 'problem' | 'doing'>, id: Id, other: Id): Pick<Press, 'ids' | 'on'>[] {
  const on = tasks.flatMap((t) => (t.on ? [t.taskId] : []));
  if (problem || doing || gone.length || !tasks.some((t) => t.taskId === id) || on.some((x) => x !== id && x !== other)) return [];
  return [...(on.includes(other) ? [{ ids: [other], on: false }] : []), ...(on.includes(id) ? [] : [{ ids: [id], on: true }])];
}

const FIRST = 3;
// Of the ones that are not ready: the first three, and whatever is on.
export const foldedTo = (not: readonly Id[], shows: (id: Id) => boolean): readonly Id[] => (not.length > FIRST ? not.filter((id, i) => i < FIRST || shows(id)) : not);

export interface Press {
  ids: readonly Id[];
  on: boolean;
  at: number;
}
// One goes, the others wait for their turn. One that waits is taken out by a second press; one that goes is not.
export class Presses {
  goes: Press | null = null;
  waits: Press[] = [];
  private held = false;
  constructor(
    private readonly send: (p: Press) => Promise<unknown>,
    private readonly changed: () => void,
  ) {}

  of(id: Id): Press | undefined {
    return [this.goes, ...this.waits].find((p) => p?.ids.includes(id)) ?? undefined;
  }
  get any(): boolean {
    return !!this.goes || this.waits.length > 0;
  }
  press(ids: readonly Id[], on: boolean, at: number): void {
    const own = ids.length === 1 ? this.of(ids[0]!) : undefined;
    if (own && own === this.goes) return;
    if (own) this.waits = this.waits.map((p) => (p === own ? { ...p, ids: p.ids.filter((id) => id !== ids[0]) } : p)).filter((p) => p.ids.length);
    else {
      const free = ids.filter((id) => !this.of(id));
      if (free.length) this.waits.push({ ids: free, on, at });
    }
    this.next();
    this.changed();
  }
  // held: the app is at something else in the folder, and would refuse a switch.
  hold(held: boolean): void {
    this.held = held;
    if (!held && this.next()) this.changed();
  }
  private next(): boolean {
    if (this.goes || this.held || !this.waits.length) return false;
    const now = (this.goes = this.waits.shift()!);
    const over = (failed: boolean) => {
      this.goes = null;
      if (failed) this.waits = []; // he was told why, and the others would fare no better
      this.next();
      this.changed();
    };
    this.send(now).then(() => over(false), () => over(true));
    return true;
  }
}
