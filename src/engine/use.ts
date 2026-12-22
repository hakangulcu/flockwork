// What the chats used: tokens and time at work, by chat and by account, for each ten minutes of the last days. It answers
// which task eats a limit. Pure: rows go in and are kept by `rows` (tally.ts puts them on the disk).
// - A reply of a model counts once, wherever it is read again: its id is the same in a copied, resumed or imported session.
// - A turn that the app ran is one row with its total, and takes the ids of its replies: a file read later adds nothing.
// - What a CLI does not report stays "not reported". It never counts as zero, and no share is told of an account with a gap.
// - A CLI says how full its account is, not who filled it. So a share is an estimate: how much fuller the account got since
//   the app looks, split by what the app saw each chat use since. What runs elsewhere on the account is not known here.
import type { AccountLimits, Id, LimitWindow, UseShare, UseState, UseSum } from '../shared/protocol.js';

export const SLOT_MS = 10 * 60_000;
export const KEPT_MS = 8 * 86_400_000; // the week since Monday and an account's own week both fit
const HOUR_MS = 3_600_000;
const LENGTHS = { week: 7 * 24 * HOUR_MS, fiveHours: 5 * HOUR_MS };
const SAME_RESET_MS = 30 * 60_000; // a CLI does not give the end of one window to the second each time
const SLEPT_MS = 150_000; // no tick for so long: the Mac slept, and nobody worked
const MANY_SUMS = 20; // of one chat
// About how much more a written token takes from a limit than a read one, and how much less one read from the cache.
const OUTPUT = 5;
const CACHED = 0.1;

export type Window = keyof typeof LENGTHS;

export interface UseRow {
  id: string; // of the reply, or of the turn
  chatId: Id;
  taskId: Id | null; // that the chat worked in then: it keeps what was used in it when the chat goes on elsewhere
  accountId: Id;
  at: number;
  input: number | null; // null: the CLI did not say
  output: number | null;
  cached: number | null; // read from the cache
  cost: number | null; // 0: another row has it
  fixed: boolean; // whatever is read of it later is in here already
  agent?: string | null; // the agent of the chat that used it
}

// How full an account was when the app began to look at this window of its limits, and how full it is now.
export interface Mark {
  accountId: Id;
  window: Window;
  since: number; // the app knows this account from here on
  from: number; // what was used from here on made it fuller by pct - start
  start: number;
  pct: number;
  resetsAt: number;
}

// A chat in one of its tasks, or in none.
export interface Part {
  chatId: Id;
  taskId: Id | null;
}

export interface UseRows {
  get(id: string): UseRow | undefined;
  put(row: UseRow): void;
  mark(mark: Mark): void;
  work(of: Part, accountId: Id, slot: number, ms: number): void; // more of it
}

// What one chat used on one account, in one slot or in a longer time.
export interface Cell {
  told: boolean; // some tokens were reported
  input: number;
  output: number;
  cached: number | null;
  cost: number;
  unpriced: boolean; // some of it has no cost
  gaps: boolean; // some turns were not reported
  agents: ReadonlySet<string> | null;
  ms: number;
}

// Of a chat whose account nobody knows (usedAccount): it counts for the chat and its task, and for no account.
export const NO_ACCOUNT = '';
export const bookedOn = (accountId: Id | null): Id => accountId ?? NO_ACCOUNT;

const cell = (): Cell => ({ told: false, input: 0, output: 0, cached: null, cost: 0, unpriced: false, gaps: false, agents: null, ms: 0 });
const plus = (a: number | null, b: number | null): number | null => (b === null ? a : (a ?? 0) + b);
const tenth = (n: number | null) => n && Math.round(n * 10) / 10;
const partKey = (p: Part): string => `${p.chatId} ${p.taskId ?? ''}`;
const slotOf = (at: number): number => Math.floor(at / SLOT_MS);

function add(to: Cell, c: Cell): void {
  to.told ||= c.told;
  to.input += c.input;
  to.output += c.output;
  to.cached = plus(to.cached, c.cached);
  to.cost += c.cost;
  to.unpriced ||= c.unpriced;
  to.gaps ||= c.gaps;
  if (c.agents && c.agents !== to.agents) to.agents = to.agents ? new Set([...to.agents, ...c.agents]) : c.agents;
  to.ms += c.ms;
}

const sumOf = (c: Cell): UseSum => ({ tokens: c.told ? { input: c.input, output: c.output, cached: c.cached } : null, ...(c.agents ? { agents: c.agents.size } : {}), ...(c.gaps ? { gaps: true as const } : {}), workMs: c.ms });

export function dayStart(now: number): number {
  return new Date(now).setHours(0, 0, 0, 0);
}
// Monday.
export function weekStart(now: number): number {
  const d = new Date(dayStart(now));
  return d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
}

export class UseBook {
  private readonly cells = new Map<string, { of: Part; accounts: Map<Id, Map<number, Cell>> }>(); // by part, account, slot
  private readonly sums = new Map<string, Map<string, { accountId: Id | null; first: number; sum: Cell }>>(); // of these, since a time: they grow with them
  private readonly marks = new Map<string, Mark>();
  private readonly working = new Map<Id, { of: Part; accountId: Id; at: number }>();
  private ticked: number;

  constructor(
    private readonly rows: UseRows,
    now: number,
  ) {
    this.ticked = now;
  }

  // As it was kept. What comes in before all of it was loaded adds up with it.
  loadMark(m: Mark): void {
    this.marks.set(`${m.accountId} ${m.window}`, m);
  }

  loadWork(of: Part, accountId: Id, slot: number, ms: number): void {
    this.grow(of, accountId, slot, { ms });
  }

  load(row: UseRow): void {
    if (!(row.fixed && row.input === 0 && row.output === 0)) this.count(row); // a reply that a turn has claimed says nothing of its own
  }

  // One reply, or one turn. False: it was known already.
  add(row: UseRow, now: number): boolean {
    if (row.at < now - KEPT_MS) return false;
    const old = this.rows.get(row.id);
    if (!old) {
      this.rows.put(row);
      this.count(row);
      return true;
    }
    if (old.fixed) return false;
    // The file of a session has a reply once for each of its parts, and only the last one says all of its output.
    const more = (was: number | null, is: number | null) => (is === null ? 0 : Math.max(0, is - (was ?? 0)));
    const [input, output, cached] = [more(old.input, row.input), more(old.output, row.output), more(old.cached, row.cached)];
    if (!input && !output && !cached) return false;
    this.rows.put({ ...old, input: (old.input ?? 0) + input, output: (old.output ?? 0) + output, cached: plus(old.cached, cached || null) });
    this.count({ ...old, input, output, cached: cached || null });
    return true;
  }

  // These replies are in a turn that counts already. An agent that began with a copy of the chat has them in its file too.
  claim(ids: readonly string[], of: Pick<UseRow, 'chatId' | 'taskId' | 'accountId' | 'at'>): void {
    for (const id of ids) {
      const old = this.rows.get(id);
      if (old && (old.fixed || old.chatId !== of.chatId)) continue;
      const less = (n: number | null) => (n === null ? null : -n);
      if (old) this.count({ ...old, input: less(old.input), output: less(old.output), cached: less(old.cached), agent: null });
      this.rows.put({ ...of, id, input: 0, output: 0, cached: null, cost: 0, fixed: true });
    }
  }

  private count(r: UseRow): void {
    const none = r.input === null && r.output === null;
    this.grow(r, r.accountId, slotOf(r.at), none ? { gaps: true } : { told: true, input: r.input ?? 0, output: r.output ?? 0, cached: r.cached, cost: r.cost ?? 0, unpriced: r.cost === null, agents: r.agent ? new Set([r.agent]) : null });
  }

  private grow({ chatId, taskId }: Part, accountId: Id, slot: number, by: Partial<Cell>): void {
    const more = { ...cell(), ...by };
    const key = partKey({ chatId, taskId });
    let part = this.cells.get(key);
    if (!part) this.cells.set(key, (part = { of: { chatId, taskId }, accounts: new Map() }));
    const { accounts } = part;
    const slots = accounts.get(accountId) ?? new Map<number, Cell>();
    accounts.set(accountId, slots);
    const was = slots.get(slot);
    if (was) add(was, more);
    else slots.set(slot, more);
    for (const s of this.sums.get(key)?.values() ?? []) if (slot >= s.first && (!s.accountId || s.accountId === accountId)) add(s.sum, more);
  }

  /* ---------- time at work ---------- */

  // A chat works from here on, or does not any more. True: that is new.
  sees(of: Part, accountId: Id, works: boolean, now: number): boolean {
    const was = this.working.get(of.chatId);
    if (was && works && was.accountId === accountId && was.of.taskId === of.taskId) return false;
    if (was) this.worked(was, now);
    if (works) this.working.set(of.chatId, { of, accountId, at: now });
    else this.working.delete(of.chatId);
    return works || !!was;
  }

  // About once a minute.
  tick(now: number): void {
    for (const w of this.working.values()) {
      this.worked(w, now);
      w.at = now;
    }
    if (slotOf(now) !== slotOf(this.ticked)) {
      const first = slotOf(now - KEPT_MS);
      for (const { accounts } of this.cells.values()) for (const slots of accounts.values()) for (const slot of slots.keys()) if (slot < first) slots.delete(slot);
    }
    this.ticked = now;
  }

  private worked({ of, accountId, at }: { of: Part; accountId: Id; at: number }, now: number): void {
    const to = now - this.ticked > SLEPT_MS ? Math.max(at, this.ticked) : now;
    for (let from = at; from < to; ) {
      const slot = slotOf(from);
      const ms = Math.min(to, (slot + 1) * SLOT_MS) - from;
      this.grow(of, accountId, slot, { ms });
      this.rows.work(of, accountId, slot, ms);
      from += ms;
    }
  }

  /* ---------- limits ---------- */

  limits(l: AccountLimits, now: number): void {
    this.window(l.accountId, 'week', l.weekly, now);
    this.window(l.accountId, 'fiveHours', l.fiveHour, now);
  }

  private window(accountId: Id, window: Window, w: LimitWindow | null, now: number): void {
    const resetsAt = Date.parse(w?.resetsAt ?? '');
    if (!w || !(resetsAt > now)) return;
    const key = `${accountId} ${window}`;
    const was = this.marks.get(key);
    const same = was && Math.abs(was.resetsAt - resetsAt) < SAME_RESET_MS;
    if (same && was.pct === w.usedPct) return;
    const since = was?.since ?? now;
    const began = resetsAt - LENGTHS[window];
    const mark: Mark =
      same && w.usedPct >= was.start
        ? { ...was, pct: w.usedPct }
        : // A window that began while the app knew the account began empty.
          { accountId, window, since, resetsAt, pct: w.usedPct, ...(!same && since <= began ? { from: began, start: 0 } : { from: now, start: w.usedPct }) };
    this.marks.set(key, mark);
    this.rows.mark(mark);
  }

  /* ---------- the answer ---------- */

  private sum(part: string, accountId: Id | null, from: number): Cell {
    let sums = this.sums.get(part);
    if (!sums) this.sums.set(part, (sums = new Map()));
    const key = `${accountId ?? ''} ${from}`;
    const known = sums.get(key);
    if (known) return known.sum;
    if (sums.size > MANY_SUMS) sums.clear(); // of days and windows that are over
    const out = cell();
    const first = slotOf(from);
    for (const [account, slots] of this.cells.get(part)?.accounts ?? []) if (!accountId || account === accountId) for (const [slot, c] of slots) if (slot >= first) add(out, c);
    sums.set(key, { accountId, first, sum: out });
    return out;
  }

  // How many percent of the whole limit each part took of the account, for those windows where that can be said.
  private shares(now: number): Map<string, Map<Id, UseShare>> {
    const out = new Map<string, Map<Id, UseShare>>();
    for (const m of this.marks.values()) {
      if (m.resetsAt <= now) continue;
      const parts = [...this.cells].flatMap(([id, { accounts }]) => (accounts.has(m.accountId) ? [[id, this.sum(id, m.accountId, m.from)] as const] : []));
      if (parts.some(([, c]) => c.gaps)) continue;
      // What it cost says best how much of a limit something takes, but only when all of it is known.
      const priced = parts.every(([, c]) => !c.unpriced);
      const weight = (c: Cell) => (priced ? c.cost : c.input + OUTPUT * c.output + CACHED * (c.cached ?? 0));
      const all = parts.reduce((n, [, c]) => n + weight(c), 0);
      if (!all) continue;
      for (const [id, c] of parts) {
        if (!weight(c)) continue;
        const of = out.get(id) ?? new Map<Id, UseShare>();
        out.set(id, of);
        const share = of.get(m.accountId) ?? { accountId: m.accountId, week: null, fiveHours: null };
        share[m.window] = ((m.pct - m.start) * weight(c)) / all;
        of.set(m.accountId, share);
      }
    }
    return out;
  }

  state(now: number): UseState {
    const [day, week] = [dayStart(now), weekStart(now)];
    const shares = this.shares(now);
    const group = () => {
      const all = new Map<Id, { today: Cell; week: Cell; shares: Map<Id, UseShare> }>();
      return {
        add(id: Id, today: Cell, sinceMonday: Cell, share: Iterable<UseShare> = []) {
          const g = all.get(id) ?? { today: cell(), week: cell(), shares: new Map<Id, UseShare>() };
          all.set(id, g);
          add(g.today, today);
          add(g.week, sinceMonday);
          for (const s of share) {
            const was = g.shares.get(s.accountId);
            g.shares.set(s.accountId, { accountId: s.accountId, week: plus(was?.week ?? null, s.week), fiveHours: plus(was?.fiveHours ?? null, s.fiveHours) });
          }
        },
        list: () => [...all].map(([id, g]) => ({ id, today: sumOf(g.today), week: sumOf(g.week), shares: [...g.shares.values()].map((x) => ({ ...x, week: tenth(x.week), fiveHours: tenth(x.fiveHours) })) })),
      };
    };
    const [chats, tasks, accounts] = [group(), group(), group()];
    for (const [key, { of, accounts: on }] of this.cells) {
      const mine = [this.sum(key, null, day), this.sum(key, null, week)] as const;
      const share = shares.get(key);
      if (!mine[1].told && !mine[1].gaps && !mine[1].ms && !share) continue;
      chats.add(of.chatId, ...mine, share?.values());
      if (of.taskId) tasks.add(of.taskId, ...mine, share?.values());
      for (const accountId of on.keys()) if (accountId !== NO_ACCOUNT) accounts.add(accountId, this.sum(key, accountId, day), this.sum(key, accountId, week));
    }
    return {
      chats: chats.list().map(({ id, ...x }) => ({ chatId: id, ...x })),
      tasks: tasks.list().map(({ id, ...x }) => ({ taskId: id, ...x })),
      accounts: accounts.list().map(({ id, today, week: w }) => ({ accountId: id, today, week: w })),
    };
  }
}
